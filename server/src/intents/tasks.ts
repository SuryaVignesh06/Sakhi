import { afterYouTubeOpened } from '../media/adWatch.js';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { RequestHandle } from '../orchestrator/orchestrator.js';
import { tools } from '../tools/registry.js';
import { guarded, GatewayDenied } from '../gateway/gateway.js';
import { routeByKeywords, routeToCustomAgent, _internals as routerInternals } from '../agents/router.js';
import { stripSofteners, isTaskRequest } from '../agents/triage.js';
import {
  listBrowserProfiles, resolveYouTube, SAKHI_BROWSER_ID, type BrowserProfile,
} from '../remote/browserProfiles.js';
import { rememberedProfile } from '../remote/screenContext.js';
import { findInstalledApp } from '../tools/installed.js';
import { parseMusic, knownSpotifyNames } from './music.js';
import { _internals as desktopInternals } from '../tools/desktop.js';
import { typeTextIntoApp, sendShortcut, sendKey } from '../tools/desktopControl.js';
import { listElements } from '../tools/uiAutomation.js';
import { knownFolders, KNOWN_FOLDERS, type KnownFolder } from '../tools/organize.js';
import {
  discoverLaptopFeatures,
  troubleshootLaptopProblem,
  executeTroubleshootFixes,
  type TroubleshootAction,
} from '../tools/laptopFeatures.js';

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
  /** A picture for the option (a browser profile's own account photo), as an /api path. */
  image?: string;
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
  | { kind: 'confirm-organize'; folders: FolderRef[]; choices: Choice[]; at: number; asked: number }
  | { kind: 'troubleshoot'; problemCategory: string; actions: TroubleshootAction[]; at: number; asked: number }
  | { kind: 'confirm-message'; message: OutgoingMessage; choices: Choice[]; at: number; asked: number };

const pending = new Map<string, Pending>();
/** What was looked at last, so "organize it" knows what "it" is. */
const lastFolders = new Map<string, FolderRef[]>();
/** Last proposed troubleshooting actions, so "can you do that for me" executes them. */
const lastTroubleshoot = new Map<string, TroubleshootAction[]>();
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

/* "the twelfth one" / "12th" / "number twelve" — enough for everyone's pile of
   Chrome profiles, not just the first six. */
const ORDINAL_WORDS = ('first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth ' +
  'thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth').split(' ');
const NUMBER_WORDS = ('one two three four five six seven eight nine ten eleven twelve ' +
  'thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty').split(' ');
const nth = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;
const ORDINALS: Record<string, number> = {};
ORDINAL_WORDS.forEach((w, i) => { ORDINALS[w] = i + 1; ORDINALS[nth(i + 1)] = i + 1; });
NUMBER_WORDS.forEach((w, i) => { ORDINALS[w] = i + 1; });
/** An ordinal anywhere in what was said: "go with the third one". */
const ORDINAL_SAID = new RegExp(`\\b(${ORDINAL_WORDS.join('|')}|\\d{1,2}(?:st|nd|rd|th)|last)\\b`);
/** A bare number as the whole answer: "3", "number three", "option 12 please". */
const NUMBER_SAID = new RegExp(`^(?:the\\s+)?(?:number\\s+|option\\s+|no\\.?\\s*)?(\\d{1,2}|${NUMBER_WORDS.join('|')})(?:\\s+please)?$`);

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
 * By the whole label (what a tapped tile sends — "First Year" is that profile,
 * not the first tile), by position ("the second one", "the 12th"), by the
 * email under it, or by a word of it ("college" for "College 2024") — in that
 * order, so a precise answer is never out-voted by a loose one.
 */
export function pickChoice(message: string, choices: Choice[]): { hit?: Choice; ambiguous?: Choice[] } {
  const raw = norm(message);
  if (!raw) return {};

  const exact = choices.filter((c) => norm(c.label) === raw || (c.detail && norm(c.detail) === raw));
  if (exact.length === 1) return { hit: exact[0] };

  /* "the last used one" is the profile marked Last used, not the last tile. */
  if (/\blast\s+used\b/.test(raw)) {
    const used = choices.filter((c) => c.badge === 'Last used');
    if (used.length === 1) return { hit: used[0] };
  }
  if (/\b(?:second|2nd)\s+(?:to\s+|from\s+(?:the\s+)?)?last\b|\blast\s+but\s+one\b/.test(raw) && choices.length >= 2) {
    return { hit: choices[choices.length - 2] };
  }
  const ord = raw.match(ORDINAL_SAID) ?? raw.match(NUMBER_SAID);
  if (ord) {
    const i = ord[1] === 'last' ? choices.length : ORDINALS[ord[1]] ?? parseInt(ord[1], 10);
    if (i >= 1 && i <= choices.length) return { hit: choices[i - 1] };
  }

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
      image: p.picture ? `/api/browser-profiles/${encodeURIComponent(p.id)}/picture` : undefined,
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
  if (action.kind === 'play') afterYouTubeOpened({ resolved: Boolean(title), log: (l) => console.log('[youtube]', l) });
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
  /* Commands acting on the active/current page or tab must not trigger fresh browser opening / profile prompts */
  const ON_PAGE_REF = /(?:^|\b)(?:in|on)\s+(?:the\s+)?(?:current|this|active|already\s+open)\s+(?:page|tab|window|site|youtube|yt|browser)|\b(?:current|active|this)\s+(?:page|tab|window)\b/i;
  if (ON_PAGE_REF.test(message)) return null;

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

  const remembered = rememberedProfile();
  if (remembered) {
    const hit = choices.find((c) => c.id === remembered);
    if (hit) return runBrowserAction(h, action, hit.id);
  }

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

/* ─── FILES: WHERE IS IT, WHAT IS IN IT ────────────────────────────────────
   "What's in the resume folder", "list the resume pdf on this device", "find
   my tax documents". Looking something up by name needs no reasoning: the
   words say what to search for, the file tool searches, and the answer is the
   list. Sent to a model instead, a small local one was seen to call a tool
   that does not exist three turns running and then ask what was wanted.

   Read-only, and through `tools.invoke` like any file access — so the
   security gateway still decides whether the caller may read those folders. */

const LOOKUP_VERB =
  /^(?:(?:hey\s+)?sakhi[,\s]+)?(?:please\s+|can you\s+|could you\s+|will you\s+)*(give(?:\s+me)?|list(?:\s+out)?|show(?:\s+me)?|find(?:\s+me)?|get(?:\s+me)?|tell\s+me|display|locate|search(?:\s+for)?|look\s+for|what(?:'s|\s+is|\s+are)?|which(?:\s+(?:files?|ones?))?(?:\s+(?:is|are))?|where(?:'s|\s+is|\s+are)?)\b/i;
/* The leading `.*` is greedy on purpose: "locations OF the file IN the resume
   folder" has two prepositions, and the folder's name follows the last one. */
const IN_FOLDER = /.*\b(?:in|inside|from|of|under|within)\s+(?:the\s+|my\s+|a\s+)?([\w .&'()-]{1,40}?)\s+(?:folder|directory)\b/i;
const ON_DEVICE = /\b(?:in|on|from|across)\s+(?:the|my|this)\s+(?:device|computer|laptop|pc|system|machine|disk|drive|files)\b/i;
const NOT_A_LOOKUP =
  /\b(repo|repository|codebase|source\s+code|git|npm|website|web\s*page|internet|online|google|youtube|calendar|email|inbox|chat|conversation|memor(?:y|ies)|about|regarding|how\s+to|create|make|generate|write|convert|summari[sz]e|open|delete|remove|move|rename|organi[sz]e|clean)\b/i;

/** What kind of file was asked for, most specific first. `null` means any. */
const FILE_KINDS: [RegExp, string[] | null, string][] = [
  [/\bpdfs?\b/i, ['.pdf'], 'PDF'],
  [/\b(?:word\s+(?:docs?|documents?|files?)|docx?)\b/i, ['.doc', '.docx'], 'Word document'],
  [/\b(?:power\s?points?|pptx?|ppts|presentations?|slides?)\b/i, ['.ppt', '.pptx'], 'presentation'],
  [/\b(?:excel(?:\s+(?:files?|sheets?))?|spreadsheets?|xlsx?|csvs?)\b/i, ['.xls', '.xlsx', '.csv'], 'spreadsheet'],
  [/\b(?:images?|photos?|pictures?|pngs?|jpe?gs?)\b/i, ['.png', '.jpg', '.jpeg', '.webp', '.gif'], 'image'],
  [/\b(?:videos?|mp4s?|movies?)\b/i, ['.mp4', '.mkv', '.mov', '.avi', '.webm'], 'video'],
  [/\b(?:text\s+files?|txt)\b/i, ['.txt', '.md'], 'text file'],
  [/\b(?:zips?|archives?)\b/i, ['.zip', '.rar', '.7z'], 'archive'],
  [/\b(?:docs?|documents?)\b/i, ['.pdf', '.doc', '.docx', '.txt', '.md', '.ppt', '.pptx', '.xls', '.xlsx'], 'document'],
  [/\bfiles?\b/i, null, 'file'],
];
const LOOKUP_FILLER =
  /\b(?:the|my|all|any|every|some|a|an|of|file\s+locations?|locations?|paths?|names?|named|called|with|that|which|there|present|available|stored|saved|kept|me|please|for|is|are|in|on|and|full|exact|whole|list)\b/gi;

interface FoundItem { name: string; location: string; folder?: boolean; bytes?: number }

const MAX_LISTED = 60;
const fileLine = (f: FoundItem) => `- \`${f.location}\`${f.folder ? ' (folder)' : ''}`;
const withExt = (items: FoundItem[], exts: string[] | null) =>
  exts ? items.filter((f) => f.folder || exts.some((e) => f.name.toLowerCase().endsWith(e))) : items;

async function fileLookup(h: RequestHandle, message: string): Promise<TaskTurn | null> {
  const m = stripSofteners(message).replace(/[?.!]+$/, '').trim();
  const verb = m.match(LOOKUP_VERB);
  if (!verb || NOT_A_LOOKUP.test(m)) return null;

  const kind = FILE_KINDS.find(([re]) => re.test(m)) ?? null;
  const exts = kind?.[1] ?? null;
  const refused = (res: any): TaskTurn => ({ text: String(res.error ?? 'I was not able to look at those files.'), intent: 'files.lookup' });

  /* ── "… in the X folder" ───────────────────────────────────────── */
  const inFolder = m.match(IN_FOLDER);
  if (inFolder) {
    const term = inFolder[1].replace(LOOKUP_FILLER, ' ').replace(/\s+/g, ' ').trim();
    if (!term) return null;
    h.emit('planner.stage', { stage: 'Executing', description: `Looking for the “${term}” folder` });

    /* One of the standard folders is listed directly; anything else is
       searched for by name. */
    const standard = FOLDER_NAMES.find(([re]) => re.test(term))?.[1];
    let folders: FoundItem[];
    if (standard) {
      folders = [{ name: standard, location: standard, folder: true }];
    } else {
      const found = parse(await tools.invoke('filesystem', { action: 'find', name: term, kind: 'folder' }, h));
      if (found.denied || found.success === false) return refused(found);
      folders = ((found.matches ?? []) as FoundItem[])
        /* The nearest to the top first: `Desktop\Resume` before a folder of
           the same name four levels down in a backup. */
        .sort((a, b) => a.location.split(/[\\/]/).length - b.location.split(/[\\/]/).length)
        .slice(0, 4);
    }

    if (!folders.length) {
      /* No folder by that name — the files themselves may still be there. */
      const files = parse(await tools.invoke('filesystem', { action: 'find', name: term, kind: 'file' }, h));
      const hits = withExt((files.matches ?? []) as FoundItem[], exts);
      return {
        text: hits.length
          ? `I couldn't find a folder named “${term}”, but these files have it in their name:\n\n${hits.slice(0, MAX_LISTED).map(fileLine).join('\n')}`
          : `I couldn't find a folder or a file with “${term}” in its name in your Desktop, Documents, Downloads, Pictures, Videos, Music or Sakhi folders. ` +
            'If it is somewhere else, tell me the full path, or add that folder under Settings → Privacy & Security → Approved folders.',
        intent: 'files.lookup',
      };
    }

    const sections: string[] = [];
    for (const folder of folders) {
      const listed = parse(await tools.invoke('filesystem', { action: 'list', path: folder.location }, h));
      if (listed.denied) return refused(listed);
      if (listed.success === false) continue;
      const base = String(listed.location ?? folder.location);
      const items = withExt(
        ((listed.entries ?? []) as { name: string; directory?: boolean; bytes?: number }[])
          .map((e) => ({ name: e.name, location: path.join(base, e.name), folder: e.directory, bytes: e.bytes })),
        exts
      ).sort((a, b) => Number(a.folder ?? false) - Number(b.folder ?? false) || a.name.localeCompare(b.name));
      const count = `${items.length} ${exts && kind ? `${kind[2]}${items.length === 1 ? '' : 's'}` : `item${items.length === 1 ? '' : 's'}`}`;
      sections.push(
        `**${path.basename(base) || base}** · \`${base}\` — ${count}\n` +
        (items.length
          ? items.slice(0, MAX_LISTED).map(fileLine).join('\n') + (items.length > MAX_LISTED ? `\n- …and ${items.length - MAX_LISTED} more` : '')
          : '- (nothing in it)')
      );
    }
    if (!sections.length) return { text: `I found the “${term}” folder but couldn't read what is in it.`, intent: 'files.lookup' };
    const lead = folders.length === 1
      ? `Here is what's in the “${term}” folder:`
      : `I found ${folders.length} folders named “${term}”. Here is what's in each:`;
    return { text: `${lead}\n\n${sections.join('\n\n')}`, intent: 'files.lookup' };
  }

  /* ── "find / list the X pdf on this device" ────────────────────── */
  if (!kind) return null;
  const strong = /^(?:find|locate|search|look|list|display)/i.test(verb[1]);
  const explicit = ON_DEVICE.test(m) || /\bmy\b/i.test(m) || /\b(?:named|called)\b/i.test(m);
  const endsWithKind = new RegExp(`${kind[0].source}$`, 'i').test(m);
  if (!explicit && !(strong && endsWithKind)) return null;

  const term = m.slice(verb[0].length).replace(ON_DEVICE, ' ').replace(kind[0], ' ').replace(/\bfiles?\b/gi, ' ')
    .replace(LOOKUP_FILLER, ' ').replace(/["“”'`]/g, '').replace(/\s+/g, ' ').trim();
  /* "List my files" names nothing to look for; that is a question for the model. */
  if (!term && !exts) return null;
  if (term.split(' ').length > 5) return null;

  const what = `${term ? `“${term}” ` : ''}${kind[2]}s`;
  h.emit('planner.stage', { stage: 'Executing', description: `Looking for ${what}` });
  const found = parse(await tools.invoke('filesystem', {
    action: 'find', kind: 'file',
    ...(term ? { name: term } : {}),
    ...(!term && exts?.length === 1 ? { pattern: `*${exts[0]}` } : {}),
  }, h));
  if (found.denied || found.success === false) return refused(found);

  const hits = withExt((found.matches ?? []) as FoundItem[], exts);
  if (!hits.length) {
    return {
      text: `I couldn't find any ${what} in your Desktop, Documents, Downloads, Pictures, Videos, Music or Sakhi folders. ` +
        'If they are somewhere else, tell me the folder, or add it under Settings → Privacy & Security → Approved folders.',
      intent: 'files.lookup',
    };
  }
  return {
    text: `I found ${hits.length}${found.truncated ? '+' : ''} ${term ? `“${term}” ` : ''}${kind[2]}${hits.length === 1 ? '' : 's'} on this computer:\n\n` +
      hits.slice(0, MAX_LISTED).map(fileLine).join('\n') +
      (hits.length > MAX_LISTED ? `\n- …and ${hits.length - MAX_LISTED} more` : ''),
    intent: 'files.lookup',
  };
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
  const hintLower = processHint.toLowerCase().trim();
  const candidateList = [processHint, hintLower];
  if (hintLower.includes('claude')) candidateList.push('claude', 'claude-desktop');
  if (hintLower.includes('code') || hintLower.includes('vscode')) candidateList.push('code');
  if (hintLower.includes('chrome')) candidateList.push('chrome');
  if (hintLower.includes('spotify')) candidateList.push('spotify');
  const candArray = Array.from(new Set(candidateList)).map((c) => `'${esc(c)}'`).join(',');

  const script = `
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public class SkFront {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool EnumDesktopWindows(IntPtr hDesk, EnumWindowsProc lpfn, IntPtr lParam);
  [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);
  [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr hDesk);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte sc, uint f, UIntPtr e);
  public static string T(){ var b=new StringBuilder(512); GetWindowText(GetForegroundWindow(), b, 512); return b.ToString(); }
  public static void Bring(IntPtr h){ if(IsIconic(h)) ShowWindow(h,9); keybd_event(0x12,0,0,UIntPtr.Zero); keybd_event(0x12,0,2,UIntPtr.Zero); SetForegroundWindow(h); }
}
"@
$deadline = (Get-Date).AddMilliseconds(${timeoutMs})
$cands = @(${candArray})
while ((Get-Date) -lt $deadline) {
  # 1. Standard process MainWindowHandle check
  $p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and ($_.MainWindowTitle -like '*${esc(match)}*' -or $cands -contains $_.ProcessName) } | Sort-Object StartTime -Descending -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($p) {
    [SkFront]::Bring($p.MainWindowHandle)
    Start-Sleep -Milliseconds 350
    $t = [SkFront]::T()
    if ($t -like '*${esc(match)}*' -or $t -eq $p.MainWindowTitle -or $t.Length -gt 0) { Write-Output $t; exit 0 }
  }

  # 2. Desktop enumeration for apps whose MainWindowHandle is 0 (Electron, UWP)
  $hDesk = [SkFront]::OpenInputDesktop(0, $false, 0x01FF)
  if ($hDesk -ne [IntPtr]::Zero) {
    $hitHwnd = [IntPtr]::Zero
    $hitTitle = ''
    $proc = [SkFront+EnumWindowsProc]{
      param([IntPtr]$h, [IntPtr]$l)
      if ([SkFront]::IsWindowVisible($h)) {
        $sb = New-Object System.Text.StringBuilder 512
        [SkFront]::GetWindowText($h, $sb, 512) | Out-Null
        $title = $sb.ToString().Trim()
        if ($title.Length -gt 0 -and $title -ne 'Program Manager') {
          if ($title.IndexOf('${esc(match)}', [StringComparison]::OrdinalIgnoreCase) -ge 0) {
            $script:hitHwnd = $h
            $script:hitTitle = $title
            return $false
          }
        }
      }
      return $true
    }
    [SkFront]::EnumDesktopWindows($hDesk, $proc, [IntPtr]::Zero) | Out-Null
    [SkFront]::CloseDesktop($hDesk) | Out-Null

    if ($hitHwnd -ne [IntPtr]::Zero) {
      [SkFront]::Bring($hitHwnd)
      Start-Sleep -Milliseconds 350
      Write-Output $hitTitle
      exit 0
    }
  }

  # 3. WScript.Shell AppActivate fallback for background processes
  $pids = (Get-Process | Where-Object { $cands -contains $_.ProcessName } -ErrorAction SilentlyContinue).Id
  if ($pids) {
    $ws = New-Object -ComObject WScript.Shell
    foreach ($pidVal in $pids) {
      if ($ws.AppActivate([int]$pidVal)) {
        Start-Sleep -Milliseconds 350
        $t = [SkFront]::T()
        Write-Output $(if ($t) { $t } else { '${esc(match)}' })
        exit 0
      }
    }
    foreach ($c in $cands) {
      if ($ws.AppActivate($c)) {
        Start-Sleep -Milliseconds 350
        $t = [SkFront]::T()
        Write-Output $(if ($t) { $t } else { '${esc(match)}' })
        exit 0
      }
    }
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
    .replace(/\s*(?:and\s+)?wait\s+for\s+(?:my\s+)?(?:next|nxt)?\s*(?:command|instruction|message|prompt|order).*$/i, '')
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

/**
 * Runs one step of a task shortcut that acts on the machine directly.
 *
 * These steps drive the keyboard and the filesystem without going through
 * the tool registry, so they name the operation they are — `args` is the
 * equivalent tool call — and the security gateway judges that before `fn`
 * runs. A refusal throws `GatewayDenied`, which `tryTask` turns into the
 * reply: the workflow stops where it was refused.
 */
async function step<T>(
  h: RequestHandle, tool: string, titleText: string, args: Record<string, unknown>, fn: () => Promise<T>
): Promise<T> {
  const started = Date.now();
  h.emit('tool.started', { tool, title: titleText });
  try {
    const out = await guarded({
      tool, args, origin: 'router', channel: h.channel, conversationId: h.conversationId,
      signal: h.signal, emit: h.emit, title: titleText, correlationId: h.id, context: h.security,
    }, fn);
    h.emit('tool.completed', { tool, duration: Date.now() - started, status: 'success' });
    return out;
  } catch (e) {
    h.emit('tool.failed', { tool, error: (e as Error).message });
    throw e;
  }
}

/** Applies troubleshooting fixes, as the gated `execute_laptop_fix` operation they are. */
function applyFixes(h: RequestHandle, actions: TroubleshootAction[]) {
  return step(h, 'desktop', 'Applying fixes', { action: 'execute_laptop_fix', fixes: actions.map((a) => ({ action: a.action })) }, () =>
    executeTroubleshootFixes(actions, (_pct, msg) => h.emit('planner.stage', { stage: 'Executing', description: msg })));
}

/* ─── MESSAGES ──────────────────────────────────────────────────────────
   "Send hi to Amma on WhatsApp", "open WhatsApp and send good night to Ravi",
   "message Priya on Telegram saying I'm on my way". No model is needed to
   understand or to do this, so none is used. A message cannot be unsent, so
   it is read back and confirmed first, every time, and Enter is pressed only
   after the open chat is seen to be the right person's. */

export interface OutgoingMessage { app: 'whatsapp' | 'telegram'; to: string; text: string }
const MSG_APPS: Record<OutgoingMessage['app'], { title: string; process: string; search: string }> = {
  whatsapp: { title: 'WhatsApp', process: 'WhatsApp', search: 'ctrl+f' },
  telegram: { title: 'Telegram', process: 'Telegram', search: 'ctrl+f' },
};
const MSG_APP = String.raw`(whats\s?app|telegram)`;
const MSG_PATTERNS: RegExp[] = [
  /* send <text> to <name> on <app> */
  new RegExp(String.raw`^(?:open\s+${MSG_APP}\s+(?:and\s+)?)?send\s+(?:a\s+message\s+)?["“']?(.+?)["”']?\s+to\s+(.+?)\s+(?:on|in|via|using|through)\s+${MSG_APP}\s*[.!]?$`, 'i'),
  /* (open <app> and) send/message <name> (saying|:) <text> on <app>? */
  new RegExp(String.raw`^(?:open\s+${MSG_APP}\s+(?:and\s+)?)?(?:send\s+(?:a\s+)?message\s+to|message|text|whatsapp)\s+(.+?)(?:\s+on\s+${MSG_APP})?(?:\s+saying|\s+that\s+says|\s+telling\s+(?:them|him|her)|\s*:|\s+-|\s*,)\s*["“']?(.+?)["”']?\s*[.!]?$`, 'i'),
  /* open <app> and send <text> to <name> */
  new RegExp(String.raw`^open\s+${MSG_APP}\s+(?:and\s+)?send\s+["“']?(.+?)["”']?\s+to\s+(.+?)\s*[.!]?$`, 'i'),
];

export function parseOutgoing(message: string): OutgoingMessage | null {
  const m = stripSofteners(message).trim();
  const appOf = (x?: string) => (x && /telegram/i.test(x) ? 'telegram' : x ? 'whatsapp' : null);
  let r = m.match(MSG_PATTERNS[0]);
  if (r) return clean({ app: appOf(r[4] ?? r[1])!, text: r[2], to: r[3] });
  r = m.match(MSG_PATTERNS[1]);
  if (r && (r[1] || r[3] || /^whats\s?app\b/i.test(m))) return clean({ app: appOf(r[1] ?? r[3] ?? 'whatsapp')!, to: r[2], text: r[4] });
  r = m.match(MSG_PATTERNS[2]);
  if (r) return clean({ app: appOf(r[1])!, text: r[2], to: r[3] });
  return null;
  function clean(x: { app: OutgoingMessage['app'] | null; to: string; text: string }): OutgoingMessage | null {
    const to = x.to.replace(/^(?:my\s+)?/i, '').replace(/[.,!]+$/, '').trim();
    const text = x.text.trim();
    if (!x.app || !to || !text || to.split(/\s+/).length > 4 || text.length > 1000) return null;
    return { app: x.app, to, text };
  }
}

async function messageTask(_h: RequestHandle, message: string, opts: TaskOptions): Promise<TaskTurn | null> {
  const out = parseOutgoing(message);
  if (!out) return null;
  const app = MSG_APPS[out.app];
  const question = `Send “${out.text.length > 120 ? `${out.text.slice(0, 120)}…` : out.text}” to ${out.to} on ${app.title}?`;
  const choices: Choice[] = [{ id: 'send', label: 'Send it' }, { id: 'no', label: 'Cancel' }];
  pending.set(opts.conversationId, { kind: 'confirm-message', message: out, choices, at: Date.now(), asked: 1 });
  return { text: question, intent: 'message.confirm', clarify: { question, choices } };
}

async function sendMessage(h: RequestHandle, out: OutgoingMessage): Promise<TaskTurn> {
  const app = MSG_APPS[out.app];
  h.emit('planner.stage', { stage: 'Executing', description: `Messaging ${out.to} on ${app.title}` });
  const launched = parse(await tools.invoke('desktop', { action: 'launch_app', app_name: out.app }, h));
  if (launched.notInstalled) return { text: `${app.title} for Windows isn't installed, so I couldn't send it. Install it from the Microsoft Store and ask again.`, intent: 'message.send' };
  if (launched.success === false) return { text: `I couldn't open ${app.title}. ${launched.error ?? ''}`.trim(), intent: 'message.send' };
  const front = await bringToFront(app.title, app.process);
  if (!front) return { text: `${app.title} opened but didn't come to the front, so I stopped before typing anything.`, intent: 'message.send' };
  await sleep(700);

  await step(h, 'desktop', `Finding ${out.to}`, { action: 'type_text', text: out.to, app_name: out.app }, async () => {
    await sendShortcut(app.search);
    await sleep(400);
    await enterText(out.to);
    await sleep(1400);
    await sendKey('enter');
    await sleep(1100);
  });

  /* The right chat must be open before anything is typed into it: the chat
     header (read through accessibility) has to carry the person's name. */
  const seen = await listElements(app.process, { focus: false, includeText: true, signal: AbortSignal.timeout(15_000) }).catch(() => null);
  const name = out.to.toLowerCase();
  const open = !!seen?.ok && (seen.elements ?? []).some((e) => !/edit|search/i.test(e.type) && e.name.toLowerCase().includes(name));
  if (!open) {
    await sendKey('escape').catch(() => {});
    return { text: `I couldn't confirm that the chat with ${out.to} is open in ${app.title}, so I didn't type or send anything. Open their chat and ask me again.`, intent: 'message.send' };
  }

  await step(h, 'desktop', `Sending to ${out.to}`, { action: 'type_text', text: out.text, app_name: out.app, submit: true }, async () => {
    await enterText(out.text);
    await sleep(300);
    await sendKey('enter');
  });
  return { text: `Sent “${out.text}” to ${out.to} on ${app.title}.`, intent: 'message.send' };
}

export async function appWorkflow(h: RequestHandle, message: string, opts: TaskOptions): Promise<TaskTurn | null> {
  const m = stripSofteners(message).replace(PROFILE_PHRASE, ' ').trim();
  const wf = m.match(WORKFLOW);
  if (!wf) return null;

  /* "Open Notepad. Type hello." — the sentence's full stop is not part of the name. */
  const appName = wf[1].trim().replace(/[.,;:!]+$/, '').replace(/\s+(?:app|application)$/i, '');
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
      const file = target;
      await step(h, 'filesystem', 'Creating the file', { action: 'write', path: file }, async () => {
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, '', 'utf8');
      });
    }

    await step(h, 'desktop', 'Opening Notepad', { action: 'launch_app', app_name: 'notepad' }, async () => {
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

    await step(h, 'desktop', 'Typing', { action: 'type_text', text, app_name: appName }, async () => {
      if (!target) await sendShortcut('ctrl+n'); // a fresh tab, never the end of an old note
      await sleep(300);
      await enterText(text);
    });

    if (!target) {
      return { text: `Opened Notepad and typed it in${text.length > 80 ? '' : `: “${text}”`}. It isn't saved yet — say “save it as …” if you want it kept.`, intent: 'app.workflow' };
    }

    await step(h, 'desktop', 'Saving', { action: 'shortcut', shortcut: 'ctrl+s', app_name: 'notepad' }, async () => {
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

  if (/^(?:microsoft\s+)?word$/i.test(appName) && !wantsSave) {
    const inserted = parse(await tools.invoke('desktop', { action: 'write_document', text }, h));
    return { text: String(inserted.reply || inserted.error || 'Word did not confirm the inserted text.'), intent: 'app.workflow' };
  }

  const shownName = String(launched.app ?? appName);
  const front = await bringToFront(shownName, shownName.split(/\s+/)[0]);
  if (!front) {
    return { text: `${title(shownName)} is open, but it didn't come to the front, so I didn't type anything — I won't type into a window I can't see.`, intent: 'app.workflow' };
  }
  await sleep(800);
  await step(h, 'desktop', 'Typing', { action: 'type_text', text, app_name: appName }, () => enterText(text));

  if (!wantsSave) return { text: `Opened ${title(shownName)} and typed it in.`, intent: 'app.workflow' };

  /* A generic Save dialog: Ctrl+S, the name, Enter. Office apps open their
     backstage on Ctrl+S for a new document, so F12 — Save As — is used there. */
  const office = /\b(word|excel|powerpoint)\b/i.test(shownName);
  const name = (wf[3] ?? '').replace(LOCATION, ' ').replace(/^["“'`]|["”'`]$/g, '').trim() || text.split(/\s+/).slice(0, 4).join(' ');
  await step(h, 'desktop', 'Saving', { action: 'shortcut', shortcut: office ? 'f12' : 'ctrl+s', app_name: shownName }, async () => {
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

  if (p.kind === 'confirm-message') {
    pending.delete(opts.conversationId);
    if (CONFIRM.test(m) || /^send\b/i.test(m) || pickChoice(m, p.choices).hit?.id === 'send') return sendMessage(h, p.message);
    if (CANCEL.test(m) || pickChoice(m, p.choices).hit?.id === 'no') return { text: "Okay — I didn't send it.", intent: 'message.cancel' };
    return null;
  }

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

  if (p.kind === 'troubleshoot') {
    if (DO_FOR_ME.test(m) || CONFIRM.test(m)) {
      pending.delete(opts.conversationId);
      h.emit('planner.stage', { stage: 'Executing', description: 'Applying laptop fixes' });
      const res = await applyFixes(h, p.actions);
      const text = `I've taken care of that for you, boss!\n\n${res.summary}\n\nAnything else I can adjust for you?`;
      return { text, intent: 'laptop.troubleshoot_fix' };
    }
    if (CANCEL.test(m)) {
      pending.delete(opts.conversationId);
      return { text: "Got it, boss. I'll leave the settings as they are. Let me know if you need anything else!", intent: 'clarify.cancel' };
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

/* ─── MUSIC: STRAIGHT TO SPOTIFY ───────────────────────────────────────── */

/**
 * "Can you open Spotify and play my Feel playlist?" — played directly, no
 * model loop. A request that DESCRIBES rather than names ("some rage song
 * from the DC movie") gets one short model call for the best search words;
 * everything else goes straight to Spotify.
 */
async function musicTask(h: RequestHandle, message: string, opts: TaskOptions): Promise<TaskTurn | null> {
  const m = parseMusic(message);
  if (!m) return null;
  let app = m.app;
  /* No app named: music goes to Spotify when it is installed (videos stay on YouTube). */
  if (!app) app = (await findInstalledApp('spotify')) ? 'spotify' : null;
  if (app !== 'spotify') return null; // YouTube and the rest keep their own route
  if (!(await findInstalledApp('spotify'))) return null; // the web player route handles it

  let query = m.query;
  let kind = m.kind;
  if (m.vague && opts.generate) {
    const generate = opts.generate;
    h.emit('planner.stage', { stage: 'Planning', description: 'Working out what to search' });
    const mine = knownSpotifyNames().slice(-80).join(', ');
    const prompt =
      'Turn this music request into the best Spotify search. Use what you know about films, albums, ' +
      'composers and artists (Indian cinema included) to name the actual song, album or soundtrack when you can.\n' +
      (mine ? `Names already in the user's Spotify (their playlists and recent items): ${mine}\n` : '') +
      `Request: "${m.said}"\n` +
      'Reply with JSON only: {"query": "words to search", "kind": "track|playlist|album|artist"}';
    try {
      const out = await Promise.race([
        generate(prompt),
        new Promise<string>((_, rej) => setTimeout(() => rej(new Error('slow')), 4000)),
      ]);
      const j = JSON.parse((out.match(/\{[\s\S]*\}/) ?? ['{}'])[0]);
      if (typeof j.query === 'string' && j.query.trim()) query = j.query.trim().slice(0, 80);
      if (['track', 'playlist', 'album', 'artist'].includes(j.kind)) kind = j.kind;
    } catch { /* the words as said will do */ }
  }

  h.emit('planner.stage', { stage: 'Executing', description: `Playing ${query} on Spotify` });
  const res = parse(await tools.invoke('desktop', { action: 'control_app', app_name: 'spotify', command: 'search_and_play', query, kind }, h));
  return { text: String(res.message ?? res.error ?? `Playing ${query} on Spotify.`), intent: 'music.spotify' };
}

/* ─── LAPTOP FEATURES & TROUBLESHOOTING ───────────────────────────────── */

const DO_FOR_ME =
  /^(?:(?:please\s+|hey\s+|ok(?:ay)?\s+|sakhi[,\s]+)?(?:can\s+you\s+|could\s+you\s+|would\s+you\s+|will\s+you\s+|please\s+)?(?:do|fix|resolve|execute|handle|apply|carry\s+out|take\s+care\s+of)\s+(?:that|this|it)(?:\s+(?:for\s+me|now|please))?|(?:yes|yeah|yep|sure|ok(?:ay)?|please\s+do|go\s+ahead|do\s+it|fix\s+it|resolve\s+it)(?:\s+(?:for\s+me|please|now))?)[.!?]*$/i;

const LAPTOP_FEATURES_ASK =
  /\b(?:what\s+laptop\s+features\s+(?:do\s+you\s+have|are\s+there)|show\s+(?:my\s+)?(?:laptop|desktop|system|machine|pc)\s+(?:status|features|specs|health)|find\s+(?:laptop\s+)?features|check\s+(?:my\s+)?(?:laptop|pc|system)\s+status|laptop\s+features)\b/i;

const LAPTOP_PROBLEM_ASK =
  /\b(?:how\s+(?:can|do|should)\s+i\s+(?:resolve|fix|solve|handle|deal\s+with|troubleshoot)|i\s+have\s+(?:this|a)\s+(?:kind\s+(?:of\s+)?)?(?:problem|issue)|why\s+is\s+my\s+(?:laptop|battery|wifi|internet|sound|audio|screen|disk|storage)\b|battery\s+(?:is\s+)?draining|laptop\s+(?:is\s+)?(?:running\s+)?(?:slow|lagging|freezing|overheating)|wifi\s+(?:is\s+)?(?:not\s+working|disconnecting)|no\s+(?:sound|audio)|(?:storage|disk|drive\s+c)\s+(?:is\s+)?full)\b/i;

async function laptopTask(h: RequestHandle, text: string, opts: TaskOptions): Promise<TaskTurn | null> {
  // 1. Direct follow-up "can you do that for me" when lastTroubleshoot exists
  if (DO_FOR_ME.test(text)) {
    const actions = lastTroubleshoot.get(opts.conversationId);
    if (actions && actions.length > 0) {
      h.emit('planner.stage', { stage: 'Executing', description: 'Applying laptop fixes' });
      const res = await applyFixes(h, actions);
      const reply = `I've done that for you, boss!\n\n${res.summary}\n\nIs there anything else I can adjust for you?`;
      return { text: reply, intent: 'laptop.troubleshoot_fix' };
    }
  }

  // 2. Discovering/listing laptop features
  if (LAPTOP_FEATURES_ASK.test(text)) {
    h.emit('planner.stage', { stage: 'Executing', description: 'Inspecting laptop hardware & features' });
    const status = await discoverLaptopFeatures();
    const batteryLine = status.battery.present
      ? `🔋 **Battery**: ${status.battery.percent}% (${status.battery.status}) — Power Plan: ${status.battery.powerPlan || 'Balanced'}`
      : `⚡ **Power**: Desktop AC Power`;
    const displayLine = `🔆 **Display**: Brightness at ${status.display.brightness}%${status.display.resolution ? ` (${status.display.resolution})` : ''}`;
    const audioLine = `🔊 **Audio**: Volume at ${status.audio.volume}%${status.audio.muted ? ' (Muted)' : ''}`;
    const wifiLine = status.network.connected
      ? `📶 **Wi-Fi**: Connected to "${status.network.ssid}" (${status.network.signalStrength ?? 90}% signal) — Internet Online`
      : `📶 **Wi-Fi**: ${status.network.wifiPresent ? 'Available (Disconnected)' : 'No Wi-Fi adapter detected'}`;
    const btLine = status.bluetooth.connectedDevices.length > 0
      ? `🎧 **Bluetooth**: Connected to ${status.bluetooth.connectedDevices.map((d) => d.name).join(', ')}`
      : `🎧 **Bluetooth**: Radio is active (No devices currently paired/connected)`;
    const driveC = status.storage.drives.find((d) => d.name.toUpperCase().startsWith('C:'));
    const storageLine = driveC
      ? `💾 **Storage (C:)**: ${driveC.freeGb} GB free of ${driveC.totalGb} GB (${driveC.percentFree}% free)`
      : `💾 **Storage**: Available`;
    const perfLine = `⚡ **Performance**: ${status.performance.usedRamGb} GB / ${status.performance.totalRamGb} GB RAM used — System Uptime: ${status.performance.uptimeHours} hrs`;

    const textOut =
      `Here are the features and current hardware status of your machine, boss:\n\n` +
      `- ${batteryLine}\n` +
      `- ${displayLine}\n` +
      `- ${audioLine}\n` +
      `- ${wifiLine}\n` +
      `- ${btLine}\n` +
      `- ${storageLine}\n` +
      `- ${perfLine}\n\n` +
      `I can control any of these directly (adjust brightness or volume, toggle Wi-Fi, clean storage, switch power modes, or open any Windows Settings page), or troubleshoot issues whenever you need. Anything you'd like me to tweak right now?`;

    return { text: textOut, intent: 'laptop.features_status' };
  }

  // 3. Troubleshooting problems and guiding resolution
  if (LAPTOP_PROBLEM_ASK.test(text)) {
    const wantExecuteImmediately =
      /\b(?:can\s+you\s+|please\s+)?(?:do\s+(?:that|this|it)\s+for\s+me|fix\s+(?:it|this)\s+for\s+me|resolve\s+(?:it|this)\s+for\s+me)\b/i.test(text);

    h.emit('planner.stage', { stage: 'Executing', description: 'Diagnosing laptop issue' });
    const diag = await troubleshootLaptopProblem(text);
    lastTroubleshoot.set(opts.conversationId, diag.actions);

    if (wantExecuteImmediately) {
      h.emit('planner.stage', { stage: 'Executing', description: 'Applying laptop fixes' });
      const res = await applyFixes(h, diag.actions);
      const textOut =
        `I've diagnosed the issue and resolved it for you, boss!\n\n` +
        `**Live Diagnostic**: ${diag.diagnostic}\n\n` +
        `**Actions Executed**:\n${res.summary}\n\n` +
        `Let me know if there's anything else you'd like me to look into!`;
      return { text: textOut, intent: 'laptop.troubleshoot_executed' };
    }

    // Guide step-by-step and park the action for when the user says "can you do that for me"
    pending.set(opts.conversationId, {
      kind: 'troubleshoot',
      problemCategory: diag.problemCategory,
      actions: diag.actions,
      at: Date.now(),
      asked: 1,
    });

    const guidanceList = diag.guidance.map((g) => `${g}`).join('\n');
    const textOut =
      `Here is what's going on and how to resolve it, boss:\n\n` +
      `**Diagnostic Check**: ${diag.diagnostic}\n\n` +
      `**How to resolve it step-by-step**:\n${guidanceList}\n\n` +
      `**Settings Location**: \`${diag.settingsPath}\`\n\n` +
      `${diag.offerText}`;

    return { text: textOut, intent: 'laptop.troubleshoot_guide' };
  }

  return null;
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

  try {
    const resumed = await answerPending(h, text, opts);
    if (resumed) return resumed;

    /* Addressed to one of the user's own agents by name: that agent decides
       how to do it, not the built-in shortcuts below. */
    if (routeToCustomAgent(text)) return null;

    return (
      (await laptopTask(h, text, opts)) ??
      (await filesTask(h, text, opts)) ??
      (await fileLookup(h, text)) ??
      (await musicTask(h, text, opts)) ??
      (await messageTask(h, text, opts)) ??
      (await appWorkflow(h, text, opts)) ??
      (await openApp(h, text)) ??
      (await browserTask(h, text, opts))
    );
  } catch (e) {
    /* A step was refused by the security gateway. The task ends there, and
       the reply is the gateway's own account of why — not a claim of success
       and not a silent fall-through to a model that might try another way. */
    if (e instanceof GatewayDenied) {
      return { text: `${e.message} I stopped there, so nothing further was done.`, intent: 'security.denied' };
    }
    throw e;
  }
}

export const _internals = { fileLookup, pickChoice, WORKFLOW, OPEN_APP, ORGANIZE, ANALYZE, PROFILE_PHRASE, cleanTypedText, pending, lastFolders, lastTroubleshoot };
