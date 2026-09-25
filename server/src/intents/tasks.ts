import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { RequestHandle } from '../orchestrator/orchestrator.js';
import { tools } from '../tools/registry.js';
import { routeByKeywords, routeToCustomAgent, _internals as routerInternals } from '../agents/router.js';
import { stripSofteners, isTaskRequest } from '../agents/triage.js';
import {
  listBrowserProfiles, resolveYouTube, SAKHI_BROWSER_ID, type BrowserProfile,
} from '../remote/browserProfiles.js';
import { findInstalledApp } from '../tools/installed.js';
import { _internals as desktopInternals } from '../tools/desktop.js';
import { typeTextIntoApp, sendShortcut, sendKey } from '../tools/desktopControl.js';
import { knownFolders, KNOWN_FOLDERS, type KnownFolder } from '../tools/organize.js';

const run = promisify(execFile);
const IS_WIN = process.platform === 'win32';

/**
 * Tasks the machine can carry out end to end, with a question back when it
 * genuinely needs one.
 *
 * `local.ts` handles one-line commands that need no input at all. This is the
 * next step up: requests that are still unambiguous in WHAT they want, but may
 * need one fact from the user first ("which Chrome profile?", "which
 * folder?"), or take several steps ("open notepad, type this, save it as
 * that"). A model asked to do these either guesses the missing fact — which is
 * how YouTube kept opening in a signed-out guest window — or loses the second
 * half of the sentence.
 *
 * ── Asking back ───────────────────────────────────────────────────────
 * A question is a turn of its own. The answer arrives as the NEXT message, so
 * the question is parked here keyed by conversation, and the next message is
 * checked against it before anything else. An answer that matches a choice
 * resumes the task; a message that is plainly a new request drops the
 * question; anything else asks again, once more clearly.
 */

export interface Choice {
  id: string;
  label: string;
  detail?: string;
  /** A small tag on the option card, e.g. "Last used". */
  badge?: string;
  kind?: 'profile' | 'folder' | 'option';
}

export interface TaskTurn {
  text: string;
  intent: string;
  /** Set when the turn ends on a question the user has to answer. */
  clarify?: { question: string; choices: Choice[]; spoken?: string };
}

export interface TaskOptions {
  conversationId: string;
  /** Writes text with the user's model. Absent when no model is available. */
  generate?: (prompt: string) => Promise<string>;
}

/* ─── PARKED QUESTIONS ─────────────────────────────────────────────────── */

type BrowserAction =
  | { kind: 'open'; url: string; label: string }
  | { kind: 'play'; query: string }
  | { kind: 'search'; query: string };

interface FolderRef { path: string; label: string }

type Pending =
  | { kind: 'profile'; action: BrowserAction; choices: Choice[]; at: number; asked: number }
  | { kind: 'folder'; op: 'analyze' | 'organize'; choices: Choice[]; at: number; asked: number }
  | { kind: 'confirm-organize'; folders: FolderRef[]; choices: Choice[]; at: number; asked: number };

const pending = new Map<string, Pending>();
/** What was looked at last, so "organize it" knows what "it" is. */
const lastFolders = new Map<string, FolderRef[]>();
const PENDING_TTL = 10 * 60_000;

export function pendingQuestion(conversationId: string): Pending | undefined {
  const p = pending.get(conversationId);
  if (p && Date.now() - p.at > PENDING_TTL) {
    pending.delete(conversationId);
    return undefined;
  }
  return p;
}

/* ─── MATCHING AN ANSWER ───────────────────────────────────────────────── */

const ORDINALS: Record<string, number> = {
  first: 1, '1st': 1, one: 1, second: 2, '2nd': 2, two: 2, third: 3, '3rd': 3, three: 3,
  fourth: 4, '4th': 4, four: 4, fifth: 5, '5th': 5, five: 5, sixth: 6, '6th': 6, six: 6,
};

const FILLER = new Set((
  'use using the my in on with open opens it its profile profiles account chrome edge brave browser one ' +
  'please pls that this option choose pick select go lets let\'s ok okay yes yeah number just i want mean ' +
  'say said to a an of for me sakhi folder'
).split(' '));

const norm = (s: string) =>
  s.toLowerCase().replace(/[“”"'`’]/g, '').replace(/[^\p{L}\p{N}@.\s-]/gu, ' ').replace(/\s+/g, ' ').trim();

/**
 * Which of the offered choices the user meant.
 *
 * By position ("the second one"), by the whole label ("Work"), by the email
 * under it, or by a word of it ("college" for "College 2024") — in that order,
 * so a precise answer is never out-voted by a loose one.
 */
export function pickChoice(message: string, choices: Choice[]): { hit?: Choice; ambiguous?: Choice[] } {
  const raw = norm(message);
  if (!raw) return {};

  const ord = raw.match(/\b(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|sixth|6th|last)\b/) ??
    raw.match(/^(?:number\s+|option\s+|no\.?\s*)?(\d{1,2}|one|two|three|four|five|six)$/);
  if (ord) {
    const i = ord[1] === 'last' ? choices.length : ORDINALS[ord[1]] ?? parseInt(ord[1], 10);
    if (i >= 1 && i <= choices.length) return { hit: choices[i - 1] };
  }

  const exact = choices.filter((c) => norm(c.label) === raw || (c.detail && norm(c.detail) === raw));
  if (exact.length === 1) return { hit: exact[0] };

  /* Whole words only: "vishnu.edu.in" must keep its "in". */
  const stripped = raw.split(' ').filter((w) => !FILLER.has(w)).join(' ');
  if (!stripped) return {};

  const whole = choices.filter((c) => norm(c.label) === stripped || (c.detail && norm(c.detail).startsWith(stripped)));
  if (whole.length === 1) return { hit: whole[0] };

  /* The label appears inside what was said: "open it in the Work profile". */
  const inside = choices.filter((c) => {
    const l = norm(c.label);
    return l.length >= 2 && new RegExp(`(^|\\s)${l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`).test(raw);
  });
  if (inside.length === 1) return { hit: inside[0] };

  /* A word of what was said appears in a label or email. */
  const words = stripped.split(/[\s@.()]+/).filter((w) => w.length >= 2 && !FILLER.has(w));
  const loose = choices.filter((c) => {
    const hay = `${norm(c.label)} ${c.detail ? norm(c.detail) : ''}`;
    return words.some((w) => hay.split(/[\s@.]+/).some((h) => h === w || (w.length >= 3 && h.startsWith(w))));
  });
  if (loose.length === 1) return { hit: loose[0] };
  if (loose.length > 1) return { ambiguous: loose };
  if (inside.length > 1) return { ambiguous: inside };
  return {};
}

const CANCEL = /^(?:no|nope|nah|cancel|stop|never ?mind|nvm|forget it|don'?t|leave it|not now|skip)\b/i;
const CONFIRM = /^(?:yes|yeah|yep|yup|sure|ok(?:ay)?|do it|go ahead|please do|organi[sz]e (?:it|them)|yes,? organi[sz]e(?: it| them)?|sounds good|alright)\b/i;

/** Whether an unmatched reply is really a fresh request rather than a bad answer. */
function looksLikeNewRequest(message: string): boolean {
  const m = message.trim();
  return isTaskRequest(m) || /\?$/.test(m) || m.split(/\s+/).length > 7;
}

/* ─── BROWSER PROFILES ─────────────────────────────────────────────────── */

/** "…in my work profile", "…using the college account". */
const PROFILE_PHRASE =
  /\s*,?\s*\b(?:in|on|with|using|from|via|under|through)\s+(?:my\s+|the\s+)?([\p{L}\p{N}@.\-_ ]{1,40}?)\s+(?:(?:chrome|edge|brave)\s+)?(?:profile|account)\b/iu;

function profileChoices(message: string): { profiles: BrowserProfile[]; browserWord: string } {
  const all = listBrowserProfiles();
  const want = /\bedge\b/i.test(message) ? 'edge' : /\bbrave\b/i.test(message) ? 'brave' : 'chrome';
  const mine = all.filter((p) => p.browser === want);
  const profiles = mine.length ? mine : all;
  const browserWord = mine.length ? mine[0].browserName : profiles[0]?.browserName ?? 'browser';
  return { profiles, browserWord };
}

function toChoices(profiles: BrowserProfile[]): Choice[] {
  /* The label is what gets sent back when a choice is tapped, so two
     profiles both called "vishnu.edu.in" must not share one. */
  const seen = new Map<string, number>();
  for (const p of profiles) seen.set(p.name.toLowerCase(), (seen.get(p.name.toLowerCase()) ?? 0) + 1);
  return [
    ...profiles.map((p): Choice => ({
      id: p.id,
      kind: 'profile',
      label: (seen.get(p.name.toLowerCase()) ?? 0) > 1 ? `${p.name} (${p.email?.split('@')[0] ?? p.directory})` : p.name,
      detail: p.email ?? p.accountName ?? `${p.browserName} profile`,
      badge: p.lastUsed ? 'Last used' : undefined,
    })),
    { id: SAKHI_BROWSER_ID, kind: 'profile', label: "Sakhi's browser", detail: 'A separate window Sakhi can drive for you', badge: 'Automated' },
  ];
}

function describe(a: BrowserAction): string {
  if (a.kind === 'play') return `play “${a.query}” on YouTube`;
  if (a.kind === 'search') return `search for “${a.query}”`;
  return `open ${a.label}`;
}

/** Names, spoken the way a person lists them: "A, B, or C". */
function spokenList(names: string[], max = 5): string {
  const shown = names.slice(0, max);
  const more = names.length > max ? ', or another one' : '';
  if (shown.length === 1) return shown[0];
  if (more) return `${shown.join(', ')}${more}`;
  return `${shown.slice(0, -1).join(', ')}, or ${shown[shown.length - 1]}`;
}

function askProfile(conversationId: string, action: BrowserAction, choices: Choice[], browserWord: string, asked = 0): TaskTurn {
  const names = choices.filter((c) => c.id !== SAKHI_BROWSER_ID).map((c) => c.label);
  /* Short on screen, where the options are a card of their own; the names
     are read out only when spoken, where there is no card to look at. */
  const question = asked
    ? `Sorry, I didn't catch that — which ${browserWord} profile?`
    : `Which ${browserWord} profile should I use to ${describe(action)}?`;
  const spoken = asked
    ? `Sorry, I didn't catch that. Which ${browserWord} profile — ${spokenList(names)}?`
    : `Which ${browserWord} profile should I use to ${describe(action)} — ${spokenList(names)}?`;
  pending.set(conversationId, { kind: 'profile', action, choices, at: Date.now(), asked: asked + 1 });
  return { text: question, intent: 'browser.ask_profile', clarify: { question, choices, spoken } };
}

async function runBrowserAction(h: RequestHandle, action: BrowserAction, choiceId: string): Promise<TaskTurn> {
  if (choiceId === SAKHI_BROWSER_ID) {
    const args =
      action.kind === 'play' ? { action: 'play_youtube', query: action.query }
      : action.kind === 'search' ? { action: 'search', query: action.query }
      : { action: 'open', url: action.url };
    const res = parse(await tools.invoke('browser', args, h));
    if (res.success === false) return { text: `I couldn't do that in Sakhi's browser. ${res.error ?? ''}`.trim(), intent: 'browser.sakhi' };
    const title = typeof res.title === 'string' ? res.title : '';
    return {
      text: action.kind === 'play'
        ? `Playing “${title || action.query}” in Sakhi's browser.`
        : action.kind === 'search' ? `Searched for “${action.query}” in Sakhi's browser.`
        : `Opened ${action.label} in Sakhi's browser.`,
      intent: 'browser.sakhi',
    };
  }

  let url = '';
  let title = '';
  if (action.kind === 'play') {
    h.emit('planner.stage', { stage: 'Executing', description: `Finding “${action.query}” on YouTube` });
    const hit = await resolveYouTube(action.query);
    url = hit ? `https://www.youtube.com/watch?v=${hit.videoId}` : `https://www.youtube.com/results?search_query=${encodeURIComponent(action.query)}`;
    title = hit?.title ?? '';
  } else if (action.kind === 'search') {
    url = `https://www.google.com/search?q=${encodeURIComponent(action.query)}`;
  } else {
    url = action.url;
  }

  const res = parse(await tools.invoke('desktop', { action: 'open_in_profile', profile: choiceId, url }, h));
  if (res.success === false) return { text: `I couldn't open it. ${res.error ?? ''}`.trim(), intent: 'browser.profile' };
  const where = `${res.browser ?? 'your browser'} (${res.profile ?? 'your profile'})`;
  return {
    text: action.kind === 'play'
      ? title ? `Playing “${title}” in ${where}.` : `I couldn't pin down one video, so I opened the YouTube results for “${action.query}” in ${where}.`
      : action.kind === 'search' ? `Searched for “${action.query}” in ${where}.`
      : `Opened ${action.label} in ${where}.`,
    intent: 'browser.profile',
  };
}

function browserActionFrom(route: Awaited<ReturnType<typeof routeByKeywords>>): BrowserAction | null {
  const fb = route?.fallback;
  if (!fb || fb.tool !== 'browser') return null;
  const a = fb.args as Record<string, string>;
  if (a.action === 'play_youtube' && a.query) return { kind: 'play', query: a.query };
  if (a.action === 'search' && a.query) return { kind: 'search', query: a.query };
  if (a.action === 'open' && a.url) {
    let label = a.url;
    try { label = new URL(a.url).hostname.replace(/^www\./, ''); } catch { /* keep the raw url */ }
    /* By URL, not by name: "google" is a substring of mail.google.com, and
       reading the name back out of the URL labelled Gmail as "Google". */
    const svc = routerInternals.SERVICES.find((sv) => sv.url.replace(/\/$/, '') === a.url.replace(/\/$/, '')) ?? null;
    return { kind: 'open', url: a.url, label: svc?.key ? title(svc.key) : label };
  }
  return null;
}

const title = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());

async function browserTask(h: RequestHandle, message: string, opts: TaskOptions): Promise<TaskTurn | null> {
  /* The profile named in the sentence, if any, comes out BEFORE routing, or
     "play perfect in my work profile" searches YouTube for "perfect work". */
  const named = message.match(PROFILE_PHRASE);
  const cleaned = named ? message.replace(PROFILE_PHRASE, ' ').replace(/\s+/g, ' ').trim() : message;

  /* "Open YouTube and search cats and click the third" is several steps in a
     page Sakhi has to drive. Only the single-step shapes are taken here. */
  const route = await routeByKeywords(cleaned);
  const action = browserActionFrom(route);
  if (!action) return null;
  if (action.kind === 'open' && /\b(and|then)\b/i.test(cleaned)) return null;

  const { profiles, browserWord } = profileChoices(message);
  if (!profiles.length) return null; // no real browser — the automated one is all there is

  const choices = toChoices(profiles);
  if (named) {
    const { hit } = pickChoice(named[1], choices);
    if (hit) return runBrowserAction(h, action, hit.id);
  }
  if (profiles.length === 1) return runBrowserAction(h, action, profiles[0].id);

  return askProfile(opts.conversationId, action, choices, browserWord);
}

/* ─── FOLDERS: ANALYSE AND ORGANISE ────────────────────────────────────── */

const FOLDER_NAMES: [RegExp, KnownFolder][] = [
  [/\bdownloads?\b/i, 'Downloads'],
  [/\bdesktop\b/i, 'Desktop'],
  [/\b(documents?|docs)\b/i, 'Documents'],
  [/\b(pictures?|photos?|images?)\b/i, 'Pictures'],
  [/\bvideos?\b/i, 'Videos'],
  [/\bmusic|songs\b/i, 'Music'],
];
const ALL_FILES = /\b(all (?:of )?(?:my |the )?(?:files|folders|things|stuff)|everything on my (?:pc|computer|laptop)|every folder|my (?:whole |entire )?(?:pc|computer|laptop|system)|my files|my folders|all folders|all files)\b/i;
const REFERS = /\b(it|them|this|that|these|those|the folder|this folder|that folder)\b/i;

const ANALYZE =
  /\b(analy[sz]e|analysis|scan|check|review|audit|inspect|go through|look (?:at|through|into)|examine|assess|evaluate)\b/i;
const WHY_MESSY =
  /\bwhy\b.*\b(messy|mess|cluttered|clutter|disorgani[sz]ed|unorgani[sz]ed|so full|full|untidy|chaotic)\b/i;
const ORGANIZE =
  /\b(re-?organi[sz]e|organi[sz]e|clean(?:\s+(?:it|them|this|that))?\s+up|tidy(?:\s+(?:it|them))?(?:\s+up)?|sort(?:\s+(?:out|it|them|my|the|these))|arrange|declutter|make\s+(?:it|them|this|that|.{1,30}?)\s+(?:more\s+|much\s+)?(?:organi[sz]ed|neat|clean|tidy|tidier|cleaner))\b/i;
const UNDO_ORGANIZE =
  /\b(undo|revert|reverse)\b.*\b(organi[sz]|clean|tidy|sort|that|it|move|last)|\bput\s+(?:them|it|everything|my files|the files)\s+back\b/i;
const HOW_QUESTION = /^(how|what|which|should|can i|could i|is|are|do|does|when|where)\b/i;

async function foldersIn(message: string, conversationId: string, op: 'analyze' | 'organize'): Promise<FolderRef[] | 'ask'> {
  const known = await knownFolders();
  const pathHit = message.match(/[a-z]:\\[^"'\n]+?(?=\s+(?:and|then|folder)\b|[.?!]?$)/i);
  if (pathHit) return [{ path: pathHit[0].trim(), label: path.basename(pathHit[0].trim()) }];

  const named = FOLDER_NAMES.filter(([re]) => re.test(message)).map(([, k]) => k);
  if (named.length) return [...new Set(named)].map((k) => ({ path: known[k]!, label: k }));
  /* Looking at everything is harmless; moving everything is not. "Organise
     my files" asks which folder unless "all" was actually said. */
  if (ALL_FILES.test(message) && (op === 'analyze' || /\b(all|every|everything|entire|whole)\b/i.test(message))) {
    return KNOWN_FOLDERS.map((k) => ({ path: known[k]!, label: k }));
  }

  const last = lastFolders.get(conversationId);
  if (last?.length && (REFERS.test(message) || !/\b(folder|files?)\b/i.test(message))) return last;
  return 'ask';
}

function askFolder(conversationId: string, op: 'analyze' | 'organize', asked = 0): TaskTurn {
  const choices: Choice[] = [
    { id: 'Downloads', label: 'Downloads', kind: 'folder' },
    { id: 'Desktop', label: 'Desktop', kind: 'folder' },
    { id: 'Documents', label: 'Documents', kind: 'folder' },
    { id: 'Pictures', label: 'Pictures', kind: 'folder' },
    { id: 'all', label: 'All of them', kind: 'folder', detail: 'Downloads, Desktop, Documents and Pictures' },
  ];
  const question = asked
    ? 'Which folder did you mean?'
    : `Which folder should I ${op === 'analyze' ? 'look through' : 'organize'}?`;
  const spoken = asked
    ? 'Which folder did you mean — Downloads, Desktop, Documents, Pictures, or all of them?'
    : `Which folder should I ${op === 'analyze' ? 'look through' : 'organize'} — Downloads, Desktop, Documents, Pictures, or all of them?`;
  pending.set(conversationId, { kind: 'folder', op, choices, at: Date.now(), asked: asked + 1 });
  return { text: question, intent: `files.ask_folder`, clarify: { question, choices, spoken } };
}

async function analyze(h: RequestHandle, folders: FolderRef[], opts: TaskOptions): Promise<TaskTurn> {
  h.emit('planner.stage', { stage: 'Executing', description: `Analyzing ${folders.map((f) => f.label).join(', ')}` });
  const res = parse(await tools.invoke('filesystem', { action: 'analyze', path: folders.map((f) => f.path).join(',') }, h));
  if (res.success === false) return { text: `I couldn't look through that. ${res.error ?? ''}`.trim(), intent: 'files.analyze' };

  const reports = (res.folders as { label: string; score: number; verdict: string; loose: number; files: number }[]) ?? [];
  lastFolders.set(opts.conversationId, folders);

  const messy = reports.filter((r) => r.score >= 20).sort((a, b) => b.score - a.score);
  const lead = reports.length > 1
    ? messy.length
      ? `I went through ${reports.length} folders. ${messy.map((r) => r.label).slice(0, 3).join(' and ')} ${messy.length === 1 ? 'is' : 'are'} the messiest.`
      : `I went through ${reports.length} folders — they're in decent shape.`
    : reports[0]
      ? `I went through ${reports[0].label}: ${reports[0].files.toLocaleString()} files, and it's ${reports[0].verdict.toLowerCase()}.`
      : 'I went through it.';

  const body = String(res.report ?? '');
  if (!messy.length) return { text: `${lead}\n\n${body}`, intent: 'files.analyze' };

  const target = messy.length === reports.length ? folders : folders.filter((f) => messy.some((m) => m.label === f.label));
  const question = `Want me to organize ${target.length === 1 ? target[0].label : 'them'} now? Nothing gets deleted, and I can undo it.`;
  const choices: Choice[] = [
    { id: 'yes', label: target.length === 1 ? `Organize ${target[0].label}` : 'Organize them' },
    { id: 'no', label: 'Not now' },
  ];
  pending.set(opts.conversationId, { kind: 'confirm-organize', folders: target, choices, at: Date.now(), asked: 1 });
  return { text: `${lead}\n\n${body}\n\n${question}`, intent: 'files.analyze', clarify: { question, choices } };
}

async function organize(h: RequestHandle, folders: FolderRef[], opts: TaskOptions): Promise<TaskTurn> {
  h.emit('planner.stage', { stage: 'Executing', description: `Organizing ${folders.map((f) => f.label).join(', ')}` });
  const res = parse(await tools.invoke('filesystem', { action: 'organize', path: folders.map((f) => f.path).join(',') }, h));
  if (res.denied) return { text: "Okay — I didn't move anything.", intent: 'files.organize' };
  if (res.success === false) return { text: `I couldn't organize that. ${res.error ?? ''}`.trim(), intent: 'files.organize' };
  lastFolders.set(opts.conversationId, folders);

  const moved = ((res.folders as { moved: number }[]) ?? []).reduce((s, f) => s + (f.moved ?? 0), 0);
  const lead = moved
    ? `Done — I sorted ${moved} file${moved === 1 ? '' : 's'} into folders by what they are, and grouped related files together.`
    : 'There was nothing loose to sort.';
  const tail = moved ? '\n\nSay “undo the organize” any time to put everything back exactly where it was.' : '';
  return { text: `${lead}\n\n${res.summary ?? ''}${tail}`, intent: 'files.organize' };
}

async function filesTask(h: RequestHandle, message: string, opts: TaskOptions): Promise<TaskTurn | null> {
  const m = stripSofteners(message);

  if (UNDO_ORGANIZE.test(m) && (/organi[sz]|clean|tidy|sort|files|folder/i.test(m) || lastFolders.has(opts.conversationId))) {
    const res = parse(await tools.invoke('filesystem', { action: 'undo_organize' }, h));
    return { text: String(res.message ?? res.error ?? 'Nothing to undo.'), intent: 'files.undo' };
  }

  const why = WHY_MESSY.test(m);
  if (!why && HOW_QUESTION.test(m)) return null;

  /* Code has files too. "Check the files in this repo" is the coding agent's. */
  if (/\b(repo|repository|codebase|code|project|source|git|npm|build)\b/i.test(m)) return null;
  const hasFolderWord =
    FOLDER_NAMES.some(([re]) => re.test(m)) || ALL_FILES.test(m) || /\bmy\s+(?:\w+\s+)?(?:files|folders?)\b/i.test(m);
  const refersBack = lastFolders.has(opts.conversationId) && REFERS.test(m);

  let op: 'analyze' | 'organize' | null = null;
  if (ORGANIZE.test(m) && (hasFolderWord || refersBack)) op = 'organize';
  else if ((why || ANALYZE.test(m)) && hasFolderWord) op = 'analyze';
  if (!op) return null;

  const folders = await foldersIn(m, opts.conversationId, op);
  if (folders === 'ask') return askFolder(opts.conversationId, op);
  return op === 'analyze' ? analyze(h, folders, opts) : organize(h, folders, opts);
}

/* ─── APPS: OPEN, TYPE, SAVE ───────────────────────────────────────────── */

const NOT_AN_APP = /\b(folder|file|tab|window|page|link|site|website|url|door|email|mail|message|chat|conversation|settings page)\b|[a-z]:\\|\.[a-z0-9]{2,4}$/i;

/** "open claude app", "launch the spotify desktop app", "start notepad". */
const OPEN_APP =
  /^(?:open|launch|start|run|fire up|bring up|load)\s+(?:up\s+)?(?:the\s+|my\s+)?(.+?)(\s+(?:desktop\s+)?(?:app|application|program|software))?\s*[.!]?$/i;

/** "open notepad and type X (and save it as Y)". */
const WORKFLOW =
  /^(?:open|launch|start|run)\s+(?:up\s+)?(?:the\s+|a\s+new\s+|a\s+|my\s+)?(.+?)(?:\s+(?:app|application))?\s*(?:,\s*|\s+)(?:and\s+(?:then\s+)?|then\s+|&\s+)?(?:type|write|enter|put|paste)\s+(?:in\s+it\s+|into\s+it\s+|in\s+there\s+|there\s+|down\s+|out\s+)?([\s\S]+?)(?:\s*(?:,\s*|\s+)(?:and\s+(?:then\s+)?|then\s+|&\s+)?save\s*(?:it|this|that|the\s+file|the\s+document|the\s+note|the\s+text)?\s*(?:as|with\s+(?:the\s+)?(?:file\s*)?name|named|called|under(?:\s+the\s+name)?|by\s+the\s+name(?:\s+of)?)?\s*([\s\S]*?))?\s*[.!]?$/i;

const GENERATIVE =
  /^(?:me\s+)?(?:a|an|some|the)\s+(?:(?:short|small|long|brief|simple|nice|funny|beautiful|cute|formal|quick|detailed|professional|sweet|sad|happy|little|few|two|three|four|five)\s+)*(poems?|story|stories|essay|letter|note|notes|summary|list|paragraphs?|email|mail|article|jokes?|haiku|script|code|program|function|message|speech|description|report|to-?do list|shopping list|recipe|bio|introduction|cover letter|application|song|lyrics|quotes?|plan|schedule|outline|lines?|sentences?)\b/i;

const LOCATION =
  /\s*\b(?:on|in|to|inside|into|under)\s+(?:my\s+|the\s+)?(desktop|documents?|downloads?|pictures?|music|videos?)(?:\s+folder)?\b/i;

async function foregroundTitle(): Promise<string> {
  if (!IS_WIN) return '';
  const script = `
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public class SkFg {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  public static string T(){ var b=new StringBuilder(512); GetWindowText(GetForegroundWindow(), b, 512); return b.ToString(); }
}
"@
[SkFg]::T()`;
  try {
    const { stdout } = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 12_000, windowsHide: true });
    return stdout.trim();
  } catch {
    return '';
  }
}

/**
 * Brings a window to the front and CONFIRMS it is there.
 *
 * Windows refuses SetForegroundWindow to a background process unless it has
 * just had input, which is why the Alt tap precedes it. And typing is only
 * safe once the foreground title has been read back: keystrokes sent to the
 * wrong window land in whatever the user was working on.
 */
async function bringToFront(match: string, processHint: string, timeoutMs = 9000): Promise<string | null> {
  if (!IS_WIN) return 'ok';
  const esc = (s: string) => s.replace(/'/g, "''").replace(/[[\]*?]/g, '');
  const script = `
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public class SkFront {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte sc, uint f, UIntPtr e);
  public static string T(){ var b=new StringBuilder(512); GetWindowText(GetForegroundWindow(), b, 512); return b.ToString(); }
  public static void Bring(IntPtr h){ if(IsIconic(h)) ShowWindow(h,9); keybd_event(0x12,0,0,UIntPtr.Zero); keybd_event(0x12,0,2,UIntPtr.Zero); SetForegroundWindow(h); }
}
"@
$deadline = (Get-Date).AddMilliseconds(${timeoutMs})
while ((Get-Date) -lt $deadline) {
  $p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and ($_.MainWindowTitle -like '*${esc(match)}*' -or $_.ProcessName -like '${esc(processHint)}*') } | Sort-Object StartTime -Descending -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($p) {
    [SkFront]::Bring($p.MainWindowHandle)
    Start-Sleep -Milliseconds 350
    $t = [SkFront]::T()
    if ($t -like '*${esc(match)}*' -or $t -eq $p.MainWindowTitle) { Write-Output $t; exit 0 }
  }
  Start-Sleep -Milliseconds 400
}
Write-Output ''`;
  try {
    const { stdout } = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: timeoutMs + 8000, windowsHide: true,
    });
    const t = stdout.trim();
    return t || null;
  } catch {
    return null;
  }
}

/**
 * Puts text into the focused window.
 *
 * Short single lines are typed, so the user sees it happen. Anything longer
 * goes through the clipboard — typing a page character by character takes a
 * minute and one stolen focus ruins it — and the clipboard is put back after.
 */
async function enterText(text: string): Promise<void> {
  if (!IS_WIN || (text.length <= 160 && !text.includes('\n'))) {
    await typeTextIntoApp(text);
    return;
  }
  const b64 = Buffer.from(text, 'utf8').toString('base64');
  const script =
    `$old = Get-Clipboard -Raw -ErrorAction SilentlyContinue;` +
    `Set-Clipboard -Value ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')));` +
    `Start-Sleep -Milliseconds 150;` +
    `$ws = New-Object -ComObject WScript.Shell; $ws.SendKeys('^v');` +
    `Start-Sleep -Milliseconds 700;` +
    `if ($old) { Set-Clipboard -Value $old } else { Set-Clipboard -Value $null }`;
  await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 20_000, windowsHide: true });
}

function cleanTypedText(raw: string): string {
  return raw
    .trim()
    .replace(/\s+(?:in|into|on)\s+(?:it|there|the\s+(?:note|file|document|page|editor))$/i, '')
    .replace(/\s+(?:in|into)\s+(?:the\s+)?notepad$/i, '')
    .replace(/^(?:that|this|the\s+(?:text|words?|line))\s*[:\-]?\s+/i, '')
    .replace(/^["“'`](.*)["”'`]$/s, '$1')
    .replace(/^:\s*/, '')
    .trim();
}

async function savePath(rawName: string, text: string, defaultExt: string): Promise<string> {
  const known = await knownFolders();
  let name = rawName.trim();
  let dir = known.Documents!;
  const loc = name.match(LOCATION);
  if (loc) {
    const k = FOLDER_NAMES.find(([re]) => re.test(loc[1]))?.[1];
    if (k && known[k]) dir = known[k]!;
    name = name.replace(LOCATION, ' ').trim();
  }
  name = name
    .replace(/^(?:a\s+)?(?:new\s+)?(?:text\s+)?(?:file|document|note)\s+(?:named|called)?\s*/i, '')
    .replace(/^["“'`]|["”'`]$/g, '')
    .replace(/[.!]+$/, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .trim();
  if (!name) name = text.split(/\s+/).slice(0, 4).join(' ').replace(/[<>:"/\\|?*.\x00-\x1f]/g, '').trim() || 'Note';
  if (!path.extname(name)) name += defaultExt;

  let target = path.join(dir, name);
  if (existsSync(target)) {
    const ext = path.extname(name);
    const base = path.basename(name, ext);
    for (let i = 2; existsSync(target); i++) target = path.join(dir, `${base} (${i})${ext}`);
  }
  return target;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Emits a tool card for a step that is not a registry tool call. */
async function step<T>(h: RequestHandle, tool: string, titleText: string, fn: () => Promise<T>): Promise<T> {
  const started = Date.now();
  h.emit('tool.started', { tool, title: titleText });
  try {
    const out = await fn();
    h.emit('tool.completed', { tool, duration: Date.now() - started, status: 'success' });
    return out;
  } catch (e) {
    h.emit('tool.failed', { tool, error: (e as Error).message });
    throw e;
  }
}

async function appWorkflow(h: RequestHandle, message: string, opts: TaskOptions): Promise<TaskTurn | null> {
  const m = stripSofteners(message).replace(PROFILE_PHRASE, ' ').trim();
  const wf = m.match(WORKFLOW);
  if (!wf) return null;

  const appName = wf[1].trim().replace(/\s+(?:app|application)$/i, '');
  if (NOT_AN_APP.test(appName) || appName.split(/\s+/).length > 4) return null;
  /* Group 3 is '' for a bare "and save it", undefined when saving was never asked. */
  const wantsSave = wf[3] !== undefined;

  let text = cleanTypedText(wf[2]);
  if (!text) return null;

  /* "type a short poem about rain" is a request for a poem, not for those
     six words. The model writes it; the machine types it. */
  if (GENERATIVE.test(text) || /^(?:about|on)\s+/i.test(text)) {
    if (!opts.generate) return null; // no model — let the agents say so
    h.emit('planner.stage', { stage: 'Generating Response', description: `Writing ${text}` });
    const written = (await opts.generate(
      `Write ${text}. Reply with ONLY the text itself, ready to paste into ${appName} — ` +
      'no preamble, no explanation, no markdown formatting, no surrounding quotes.'
    )).trim().replace(/^```[a-z]*\n?|```$/g, '').trim();
    if (!written) return null;
    text = written;
  }

  const isNotepad = /^(?:notepad|note ?pad|text editor)$/i.test(appName);
  h.emit('planner.stage', { stage: 'Executing', description: `Working in ${title(appName)}` });

  /* ── Notepad: the path that can be made exact ────────────────────
     The file is created first and opened BY NAME, so Ctrl+S saves straight to
     it with no dialog to navigate — and the result can be read back from disk
     to confirm what landed. */
  if (isNotepad && IS_WIN) {
    let target: string | null = null;
    if (wantsSave) {
      target = await savePath(wf[3] ?? '', text, '.txt');
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, '', 'utf8');
    }

    await step(h, 'desktop', 'Opening Notepad', async () => {
      const child = spawn('notepad.exe', target ? [target] : [], { detached: true, stdio: 'ignore' });
      child.unref();
    });

    const front = await bringToFront(target ? path.basename(target) : 'Notepad', 'notepad');
    if (!front) {
      return {
        text: 'I opened Notepad but it never came to the front, so I stopped rather than type into the wrong window. Click on Notepad and ask me again.',
        intent: 'app.workflow',
      };
    }

    if (!target) await sendShortcut('ctrl+n'); // a fresh tab, never the end of an old note
    await sleep(300);

    await step(h, 'desktop', 'Typing', () => enterText(text));

    if (!target) {
      return { text: `Opened Notepad and typed it in${text.length > 80 ? '' : `: “${text}”`}. It isn't saved yet — say “save it as …” if you want it kept.`, intent: 'app.workflow' };
    }

    await step(h, 'desktop', 'Saving', async () => {
      await sendShortcut('ctrl+s');
      await sleep(900);
    });

    const onDisk = await readFile(target, 'utf8').catch(() => '');
    const same = onDisk.replace(/\r\n/g, '\n').trim() === text.replace(/\r\n/g, '\n').trim();
    return {
      text: same
        ? `Done. I opened Notepad, typed it in, and saved it as **${path.basename(target)}** in ${path.dirname(target)}.`
        : onDisk.trim()
          ? `I typed it into Notepad and saved **${path.basename(target)}** in ${path.dirname(target)}, but what's on disk doesn't exactly match what I typed — have a quick look.`
          : `I typed it into Notepad, but the save didn't land — **${path.basename(target)}** is still empty. Press Ctrl+S in Notepad to save it.`,
      intent: 'app.workflow',
    };
  }

  /* ── Any other app: launch, confirm it is in front, type ───────── */
  const launched = parse(await tools.invoke('desktop', { action: 'launch_app', app_name: appName }, h));
  if (launched.notInstalled) return notInstalled(appName);
  if (launched.success === false) return { text: `I couldn't open ${title(appName)}. ${launched.error ?? ''}`.trim(), intent: 'app.workflow' };

  const shownName = String(launched.app ?? appName);
  const front = await bringToFront(shownName, shownName.split(/\s+/)[0]);
  if (!front) {
    return { text: `${title(shownName)} is open, but it didn't come to the front, so I didn't type anything — I won't type into a window I can't see.`, intent: 'app.workflow' };
  }
  await sleep(800);
  await step(h, 'desktop', 'Typing', () => enterText(text));

  if (!wantsSave) return { text: `Opened ${title(shownName)} and typed it in.`, intent: 'app.workflow' };

  /* A generic Save dialog: Ctrl+S, the name, Enter. Office apps open their
     backstage on Ctrl+S for a new document, so F12 — Save As — is used there. */
  const office = /\b(word|excel|powerpoint)\b/i.test(shownName);
  const name = (wf[3] ?? '').replace(LOCATION, ' ').replace(/^["“'`]|["”'`]$/g, '').trim() || text.split(/\s+/).slice(0, 4).join(' ');
  await step(h, 'desktop', 'Saving', async () => {
    if (office) await sendKey('f12');
    else await sendShortcut('ctrl+s');
    await sleep(1500);
    await typeTextIntoApp(name);
    await sleep(200);
    await sendKey('enter');
  });
  const after = await foregroundTitle();
  return {
    text: `Opened ${title(shownName)}, typed it in, and saved it as “${name}”.${after ? ` (The window now reads “${after}”.)` : ''}`,
    intent: 'app.workflow',
  };
}

function notInstalled(appName: string): TaskTurn {
  const svc = routerInternals.findService(appName);
  return {
    text: `${title(appName)} isn't installed on this computer, so there's no app to open.` +
      (svc ? ` I can open ${new URL(svc.url).hostname.replace(/^www\./, '')} in your browser instead — just say “open ${svc.key} website”.` : ''),
    intent: 'app.not_installed',
  };
}

async function openApp(h: RequestHandle, message: string): Promise<TaskTurn | null> {
  const m = stripSofteners(message);
  if (/\b(and|then)\b/i.test(m)) return null;
  const hit = m.match(OPEN_APP);
  if (!hit) return null;

  const name = hit[1].trim();
  const explicitApp = !!hit[2] || /\bapp$/i.test(name);
  const appName = name.replace(/\s+(?:desktop\s+)?(?:app|application)$/i, '').trim();
  if (!appName || NOT_AN_APP.test(appName) || appName.split(/\s+/).length > 4) return null;
  if (FOLDER_NAMES.some(([re]) => re.test(appName)) && !explicitApp) return null;
  if (routerInternals.findUrl(appName)) return null;

  const allowListed = !!desktopInternals.resolve(appName);
  const installed = allowListed ? null : await findInstalledApp(appName);

  /* Said "app" and there is none: say so. Did not say "app" and there is
     none: not ours — a service name goes on to the browser, anything else to
     the agents. */
  if (!allowListed && !installed) return explicitApp ? notInstalled(appName) : null;
  if (!explicitApp && !allowListed && routerInternals.findService(appName) && !installed) return null;

  h.emit('planner.stage', { stage: 'Executing', description: `Opening ${title(appName)}` });
  const res = parse(await tools.invoke('desktop', { action: 'launch_app', app_name: installed?.name ?? appName }, h));
  if (res.notInstalled) return notInstalled(appName);
  if (res.success === false) {
    return { text: `I found ${title(installed?.name ?? appName)} but couldn't open it. ${res.error ?? ''}`.trim(), intent: 'app.launch' };
  }
  return { text: `Opened ${title(String(res.app ?? installed?.name ?? appName))}.`, intent: 'app.launch' };
}

/* ─── ENTRY ────────────────────────────────────────────────────────────── */

function parse(raw: string): Record<string, any> {
  try { return JSON.parse(raw); } catch { return { message: raw }; }
}

/** Resumes a parked question with this message, if it answers it. */
async function answerPending(h: RequestHandle, message: string, opts: TaskOptions): Promise<TaskTurn | null> {
  const p = pendingQuestion(opts.conversationId);
  if (!p) return null;
  const m = message.trim();

  if (p.kind === 'confirm-organize') {
    if (CONFIRM.test(m) || pickChoice(m, p.choices).hit?.id === 'yes') {
      pending.delete(opts.conversationId);
      return organize(h, p.folders, opts);
    }
    if (CANCEL.test(m) || pickChoice(m, p.choices).hit?.id === 'no') {
      pending.delete(opts.conversationId);
      return { text: "Okay, I'll leave them as they are.", intent: 'files.organize' };
    }
    pending.delete(opts.conversationId);
    return null;
  }

  if (CANCEL.test(m) && m.split(/\s+/).length <= 4) {
    pending.delete(opts.conversationId);
    return { text: "Okay, I won't.", intent: 'clarify.cancel' };
  }

  const pick = pickChoice(m, p.choices);

  if (p.kind === 'profile') {
    if (pick.hit) {
      pending.delete(opts.conversationId);
      return runBrowserAction(h, p.action, pick.hit.id);
    }
    if (pick.ambiguous) {
      const question = `Did you mean ${spokenList(pick.ambiguous.map((c) => c.label))}?`;
      pending.set(opts.conversationId, { ...p, choices: pick.ambiguous, at: Date.now() });
      return { text: question, intent: 'browser.ask_profile', clarify: { question, choices: pick.ambiguous } };
    }
    if (looksLikeNewRequest(m) || p.asked >= 3) { pending.delete(opts.conversationId); return null; }
    const { browserWord } = profileChoices('');
    return askProfile(opts.conversationId, p.action, p.choices, browserWord, p.asked);
  }

  /* p.kind === 'folder' */
  if (pick.hit) {
    pending.delete(opts.conversationId);
    const known = await knownFolders();
    const folders: FolderRef[] = pick.hit.id === 'all'
      ? KNOWN_FOLDERS.map((k) => ({ path: known[k]!, label: k }))
      : [{ path: known[pick.hit.id as KnownFolder]!, label: pick.hit.label }];
    return p.op === 'analyze' ? analyze(h, folders, opts) : organize(h, folders, opts);
  }
  if (looksLikeNewRequest(m) || p.asked >= 3) { pending.delete(opts.conversationId); return null; }
  return askFolder(opts.conversationId, p.op, p.asked);
}

/**
 * Runs the message as a task if it is one this module can finish.
 *
 * Null means "not mine" and the caller carries on to the agents exactly as
 * before — this never half-handles a request.
 */
export async function tryTask(h: RequestHandle, message: string, opts: TaskOptions): Promise<TaskTurn | null> {
  const text = message.trim();
  if (!text || text.length > 400) return null;

  const resumed = await answerPending(h, text, opts);
  if (resumed) return resumed;

  /* Addressed to one of the user's own agents by name: that agent decides
     how to do it, not the built-in shortcuts below. */
  if (routeToCustomAgent(text)) return null;

  return (
    (await filesTask(h, text, opts)) ??
    (await appWorkflow(h, text, opts)) ??
    (await openApp(h, text)) ??
    (await browserTask(h, text, opts))
  );
}

export const _internals = { pickChoice, WORKFLOW, OPEN_APP, ORGANIZE, ANALYZE, PROFILE_PHRASE, cleanTypedText, pending, lastFolders };
