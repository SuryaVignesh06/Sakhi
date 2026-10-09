import { providers } from '../providers/manager.js';
import { parseTransport } from '../remote/mediaSession.js';
import type { ChatMessage, ProviderId } from '../providers/types.js';
import { actionCatalogue } from '../remote/registry.js';

/**
 * Turning a sentence into a plan.
 *
 * The rule this file exists to enforce: the model decides WHAT, never HOW.
 * It reads the request and emits a list of named intents with fields. It never
 * emits a command, a path, or anything that is executed as written — the
 * executor looks each intent up in a table and runs the code that was already
 * there. A model that hallucinates gets a rejected plan, not a shell.
 *
 * Classification is semantic rather than keyword-matched, because "I should
 * add OCR to PackCheck" and "create a task to add OCR to PackCheck" are the
 * same request and no keyword table tells you that. But a small keyword layer
 * runs first anyway — see `quickClassify` — because "open chrome" should not
 * cost a round trip to a language model.
 */

export const INTENTS = [
  'CREATE_PROJECT', 'UPDATE_PROJECT', 'DELETE_PROJECT',
  'CREATE_TASK', 'UPDATE_TASK', 'DELETE_TASK', 'COMPLETE_TASK',
  'CREATE_NOTE',
  'CREATE_EVENT',
  'SEARCH_WORKSPACE', 'QUERY_CALENDAR', 'QUERY_TASKS', 'QUERY_PROJECTS',
  'DESKTOP_ACTION',
  'DEVICE_STATUS',
  'GENERAL_CHAT',
] as const;

export type Intent = (typeof INTENTS)[number];

export interface PlannedStep {
  intent: Intent;
  /** Fields for the intent. Shapes are per-intent; the executor validates. */
  fields: Record<string, unknown>;
}

export interface Plan {
  steps: PlannedStep[];
  /** What Sakhi should say, if the model wrote a line worth speaking. */
  speak?: string;
  /** Set when the request was understood but is missing something. */
  clarify?: string;
}

export interface PlannerContext {
  /** Names only — enough to resolve "add it to PackCheck" without a lookup. */
  projects: { id: string; name: string }[];
  /** The project the conversation is inside, if any. */
  currentProjectId?: string | null;
  currentProjectName?: string | null;
  /** The last thing created, so "add a note to it" has a referent. */
  lastEntity?: { type: string; id: string; name: string } | null;
  /** Whether a desktop is reachable, so the plan can say so instead of queueing blind. */
  desktopOnline: boolean;
  /** The user's local now, for relative dates. */
  now: Date;
  timezoneOffsetMinutes?: number;
  /** What is on the desktop right now and what was just done there (screenContext). */
  screen?: string;
  /** The last few turns of this conversation, oldest first. */
  recent?: { role: 'user' | 'assistant'; text: string }[];
}

/** What the fast path may know about the screen without asking anything. */
export interface QuickHint {
  /** Host of the web page in front, e.g. `youtube.com`, or null. */
  site?: string | null;
}

/* ─── FAST PATH ───────────────────────────────────────────────────── */

/**
 * The handful of commands that are unambiguous enough to skip the model.
 *
 * Kept deliberately small. Every pattern here is one the model would also get
 * right; the value is the half-second, not the accuracy. Anything that needs
 * judgement — which project, what date, is this a task or a note — falls
 * through to `planWithModel` untouched.
 */
/**
 * Names people say meaning "the website", which have no desktop application to
 * launch. Anything with a common desktop client (Spotify, WhatsApp, Slack,
 * Discord, Steam) is left out on purpose: there, launching the app is what the
 * person meant.
 */
const WEB_DESTINATIONS: Record<string, string> = {
  youtube: 'https://www.youtube.com',
  yt: 'https://www.youtube.com',
  gmail: 'https://mail.google.com',
  google: 'https://www.google.com',
  'google maps': 'https://maps.google.com',
  maps: 'https://maps.google.com',
  'google drive': 'https://drive.google.com',
  drive: 'https://drive.google.com',
  'google docs': 'https://docs.google.com',
  docs: 'https://docs.google.com',
  github: 'https://github.com',
  chatgpt: 'https://chatgpt.com',
  claude: 'https://claude.ai',
  wikipedia: 'https://www.wikipedia.org',
  reddit: 'https://www.reddit.com',
  twitter: 'https://twitter.com',
  x: 'https://x.com',
  instagram: 'https://www.instagram.com',
  facebook: 'https://www.facebook.com',
  linkedin: 'https://www.linkedin.com',
  netflix: 'https://www.netflix.com',
  amazon: 'https://www.amazon.in',
  flipkart: 'https://www.flipkart.com',
};

/* A search naming any of these is about the user's own workspace, not the web. */
const WORKSPACE_WORDS =
  /\b(my|note|notes|task|tasks|to-?do|to-?dos|project|projects|workspace|calendar|event|events|reminder|reminders|meeting|meetings)\b/;

const ORDINAL: Record<string, number> = {
  first: 1, '1st': 1, top: 1, second: 2, '2nd': 2, third: 3, '3rd': 3, fourth: 4, '4th': 4,
  fifth: 5, '5th': 5, sixth: 6, '6th': 6, seventh: 7, '7th': 7, eighth: 8, '8th': 8,
  ninth: 9, '9th': 9, tenth: 10, '10th': 10, last: -1,
};
const COUNTED: Record<string, string> = {
  video: 'video', song: 'video', track: 'video', clip: 'video', short: 'video', movie: 'video',
  result: 'result', article: 'result', post: 'result', product: 'result', item: 'any', one: 'any', option: 'any',
  link: 'link', button: 'button',
};
const ORD_WORDS = Object.keys(ORDINAL).join('|');
const COUNT_WORDS = Object.keys(COUNTED).join('|');

/**
 * Sentences about what is already on the screen: "open the first video",
 * "play the second one", "click subscribe", "go back", "pause". They name
 * no application, and reading them as "launch an app called 'the first
 * videos'" was the failure these patterns exist to prevent.
 */
function onScreenCommand(m: string, hint: QuickHint, message: string): Plan | null {
  const act = (action: string, fields: Record<string, unknown> = {}): Plan =>
    ({ steps: [{ intent: 'DESKTOP_ACTION', fields: { action, ...fields } }] });

  const raw = message.trim().replace(/^(?:hey\s+|ok\s+|sakhi[,\s]+)+/i, '')
    .replace(/^(?:can|could|would|will)\s+you\s+(?:please\s+)?/i, '').replace(/^please\s+/i, '');
  // Literal writing is parsed before compound commands so "and" in the
  // dictated text, its capitalization, and its punctuation stay intact.
  if (!/^fill\b[\s\S]*\s+(?:and(?:\s+then)?|then)\s+fill\b/i.test(raw)) {
    const submitMatch = raw.match(/\s+and\s+(?:press|hit)\s+enter[.!]?$/i);
    const writing = submitMatch ? raw.slice(0, submitMatch.index) : raw;
    const fill = writing.match(/^fill\s+(?:the\s+)?(.+?)\s+(?:with|as)\s+([\s\S]+)$/i);
    const named = writing.match(/^(?:type|write|enter|put)\s+([\s\S]+?)\s+(?:in|into)\s+(?:the\s+)?(.+?)\s+(?:field|box|input|editor)$/i);
    const focused = writing.match(/^(?:type|enter)\s+([\s\S]+)$/i) ||
      writing.match(/^write\s+["“]([\s\S]+)["”]$/i);
    const text = fill?.[2] ?? named?.[1] ?? focused?.[1];
    if (text !== undefined) {
      const field = (fill?.[1] ?? named?.[2] ?? '').replace(/\s+(?:field|box|input|editor)$/i, '').trim();
      const literal = text.replace(/^(?:"([\s\S]*)"|“([\s\S]*)”)$/, (_all, plain, curly) => plain ?? curly);
      return hint.site
        ? act('page.type', { text: literal, ...(field ? { field } : {}), submit: Boolean(submitMatch) })
        : act('screen.type', { text: literal, ...(field ? { target: `the ${field} field` } : {}), submit: Boolean(submitMatch) });
    }
  }

  /* "Continue the video", "pause the music", "skip ahead 10 seconds": the
     player that is actually playing on the laptop (remote/mediaSession.ts). */
  const tr = parseTransport(message);
  if (tr) return act('media.session', { op: tr.op, hint: tr.hint ?? '', seconds: tr.seconds ?? 0 });

  const ord = m.match(new RegExp(
    `^(?:please\\s+)?(?:open|play|click(?:\\s+on)?|watch|select|tap(?:\\s+on)?|choose|pick|go\\s+to|start|show(?:\\s+me)?)\\s+` +
    `(?:the\\s+)?(${ORD_WORDS})\\s+(${COUNT_WORDS})s?\\b`));
  if (ord) return act('page.click', { nth: ORDINAL[ord[1]], kind: COUNTED[ord[2]] });

  const numbered = m.match(new RegExp(`^(?:please\\s+)?(?:open|play|click(?:\\s+on)?|watch|select)\\s+(?:the\\s+)?(${COUNT_WORDS})\\s+(?:number\\s+|no\\.?\\s*)?(\\d{1,2})$`));
  if (numbered) return act('page.click', { nth: Number(numbered[2]), kind: COUNTED[numbered[1]] });

  if (/^(?:please\s+)?(?:go\s+)?back(?:\s+(?:a\s+)?page)?$/.test(m)) return act('page.back');
  const scroll = m.match(/^(?:please\s+)?scroll\s+(up|down)(?:\s+(?:a\s+(?:bit|little)|more))?$|^(?:please\s+)?scroll\s+to\s+the\s+(top|bottom)$/);
  if (scroll) return act('page.scroll', { direction: scroll[1] ?? scroll[2] });
  const pageScroll = m.match(/^scroll\s+(?:the\s+)?(?:page|screen)\s+(up|down)$|^scroll\s+(up|down)\s+(\d+(?:\.\d+)?)\s+(?:pages?|screens?)$/);
  if (pageScroll) return act('page.scroll', { direction: pageScroll[1] ?? pageScroll[2], amount: pageScroll[3] ? Math.min(10, Math.max(.1, Number(pageScroll[3]))) : 1 });

  if (/^(?:please\s+)?(?:pause|stop)(?:\s+(?:the\s+)?(?:video|music|song|it|this|playback))?$/.test(m)) return act('page.media', { command: 'pause' });
  if (/^(?:please\s+)?(?:resume|continue|unpause|play)(?:\s+(?:the\s+)?(?:video|music|song|it|this))?$/.test(m)) return act('page.media', { command: 'play' });
  if (/^(?:please\s+)?(?:next|skip)(?:\s+(?:the\s+)?(?:video|song|track|this|it|one))?$|^(?:play\s+)?(?:the\s+)?next\s+(?:video|song|track|one)$/.test(m)) return act('page.media', { command: 'next' });
  if (/^(?:please\s+)?(?:previous|go\s+to\s+the\s+previous)(?:\s+(?:video|song|track|one))?$/.test(m)) return act('page.media', { command: 'previous' });
  const mute = m.match(/^(?:please\s+)?(mute|unmute)(?:\s+(?:the\s+)?(?:video|it|this|tab|sound))?$/);
  if (mute) return act('page.media', { command: mute[1] });

  if (/^(?:read|summari[sz]e)\s+(?:me\s+)?(?:this|the)\s+(?:page|article|post)$|^what(?:'s| is)\s+on\s+(?:this|the)\s+page\??$/.test(m)) return act('page.read');

  /* On a site with its own search, "search for X" means search it here. */
  const siteSearch = m.match(/^(?:please\s+)?(?:search|look)\s+(?:for\s+|up\s+)?(.{2,80}?)(?:\s+(?:here|on\s+(?:this|the)\s+(?:site|page)))?$/);
  if (siteSearch && hint.site && /youtube|amazon|flipkart|github|reddit|wikipedia|spotify|netflix/.test(hint.site) && !WORKSPACE_WORDS.test(siteSearch[1])) {
    return act('page.search', { query: siteSearch[1].trim() });
  }

  const click = m.match(/^(?:please\s+)?(?:click|tap|press)(?:\s+on)?\s+(?:the\s+)?(.{2,60})$/);
  if (click) {
    /* A web page matches "Subscribe" against its buttons; the screen reader
       is better told "the Start button" in full. */
    return hint.site
      ? act('page.click', { target: click[1].replace(/\s+button$/, '').trim() })
      : act('screen.click', { target: click[1].trim() });
  }

  /* "open my channel" / "go to my channel" on YouTube */
  if (
    /^(?:in\s+(?:the\s+)?(?:current\s+)?(?:youtube|yt)\s+(?:page|tab|site)\s+)?(?:open|go\s+to|show|navigate\s+to)\s+(?:my\s+channel|your\s+channel|channel)$/i.test(m) ||
    (/^(?:open|go\s+to|show|navigate\s+to)\s+(?:my\s+channel|your\s+channel|channel)$/i.test(m) && hint.site && /youtube/.test(hint.site))
  ) {
    return act('page.navigate', { url: 'https://www.youtube.com/feed/you' });
  }

  return null;
}

/**
 * "Open YouTube and play the first video": a navigation, then something on
 * the page it opened. Each clause is classified on its own, with the site the
 * earlier clauses opened as the hint, and the steps run in order (the queue
 * holds each until the one before has finished). Only used when a later
 * clause acts on the screen — "open spotify and play X" stays one step.
 */
function compoundCommand(m: string, hint: QuickHint): Plan | null {
  if (!/\b(?:and|then)\b/.test(m)) return null;
  const parts = m.split(/\s*,?\s*\b(?:and\s+then|and|then)\b\s*/i).map((x) => x.trim()).filter(Boolean);
  if (parts.length < 2 || parts.length > 4) return null;
  const steps: PlannedStep[] = [];
  let site = hint.site ?? null;
  let acted = false;
  for (const part of parts) {
    const onScreen = onScreenCommand(part.toLowerCase(), { site }, part);
    if (onScreen?.steps[0]?.fields.action === 'screen.type' && steps[0]?.fields.action === 'system.openApplication' && !site) return null;
    const plan = onScreen ?? quickClassify(part, { site });
    if (!plan || plan.steps.length !== 1 || plan.steps[0].intent !== 'DESKTOP_ACTION') return null;
    if (onScreen) acted = true;
    steps.push(plan.steps[0]);
    const url = plan.steps[0].fields.url;
    if (typeof url === 'string') {
      try { site = new URL(url).hostname.replace(/^(www|m)\./, ''); } catch { /* keep */ }
    }
  }
  return acted ? { steps } : null;
}

export function quickClassify(message: string, hint: QuickHint = {}): Plan | null {
  const m = message.trim().toLowerCase().replace(/^(hey |ok |sakhi[,\s]+)+/g, '').trim().replace(/[.!?]+$/, '')
    .replace(/^(?:can|could|would|will)\s+you\s+(?:please\s+)?/, '').replace(/\s+(?:please|for me)$/, '')
    /* Ads are skipped on their own after "play X"; saying so is not part of the song name. */
    .replace(/\s+and\s+(?:also\s+)?skip\s+(?:the\s+|any\s+)?ads?$/, '');
  if (!m) return null;

  if (/^(?:please\s+)?skip\s+(?:the\s+|this\s+)?(?:ad|ads|advert|adverts|advertisement)$/.test(m)) {
    return { steps: [{ intent: 'DESKTOP_ACTION', fields: { action: 'youtube.skipAd' } }] };
  }
  if (/^(?:please\s+)?(?:skip\s+(?:this|the)\s+(?:video|song)|play\s+(?:the\s+)?next(?:\s+(?:video|song))?)$/.test(m)) {
    return { steps: [{ intent: 'DESKTOP_ACTION', fields: { action: 'page.media', command: 'next' } }] };
  }

  /* Compound first: "search for jazz and play the second video" is two
     things, and the site-search pattern would otherwise swallow it whole. A
     compound only stands when every clause parses, so "search for rock and
     roll" still falls through to one search. */
  const writing = /^(?:(?:can|could|would|will)\s+you\s+)?(?:please\s+)?(?:type|enter|write|fill|put)\b/i.test(message.trim())
    ? onScreenCommand(m, hint, message) : null;
  if (writing) return writing;
  const compound = compoundCommand(message.trim(), hint);
  if (compound) return compound;
  const onScreen = onScreenCommand(m, hint, message);
  if (onScreen) return onScreen;

  /* "open notepad and type hello" — open an app and write into it. The
     desktop's own workflow (intents/tasks.ts) does the launching, waiting for
     the window, typing and saving; this only routes the phone to it. It used
     to fall into openApplication as an app called "notepad and type hello". */
  const openAndWrite = m.match(/^(?:please\s+)?(?:open|launch|start)\s+(?:up\s+)?(?:the\s+|a\s+new\s+|my\s+)?([a-z0-9 .+#-]{2,30}?)[.,]?\s+(?:and\s+(?:then\s+)?|then\s+)?(?:type|write|enter)\s+(.+)$/i);
  if (openAndWrite) {
    const original = message.trim().replace(/^(hey |ok |sakhi[,\s]+)+/gi, '').trim();
    const textAt = original.search(/\b(?:type|write|enter)\s+/i);
    const text = textAt >= 0 ? original.slice(textAt).replace(/^(?:type|write|enter)\s+/i, '') : openAndWrite[2];
    return { steps: [{ intent: 'DESKTOP_ACTION', fields: { action: 'app.write', application: openAndWrite[1].trim(), text } }] };
  }

  /* "open spotify and play X" / "open <app> and play <query>" */
  const openAndPlay = m.match(/^(?:please\s+)?(?:open|go to|launch)\s+(spotify|[a-z0-9 .+#-]{2,30}?)\s+(?:and\s+)?(?:play|search)\s+(.+)$/i);
  if (openAndPlay) {
    const app = openAndPlay[1].trim();
    const query = openAndPlay[2].trim();
    /* "open youtube and play X" is a request to play X, not to open YouTube's
       search page: launching "YouTube" as an app with a query only ever
       landed on the results list. */
    if (/^(?:youtube|you tube|yt|youtube music)$/i.test(app) && /\bplay\b/i.test(m)) {
      return { steps: [{ intent: 'DESKTOP_ACTION', fields: { action: 'browser.playVideo', query } }] };
    }
    return { steps: [{ intent: 'DESKTOP_ACTION', fields: { action: 'system.openApplication', application: app, query } }] };
  }

  /* "play X on/in spotify" */
  const playOnSpotify = m.match(/^(?:please\s+)?play (?:me )?(?:some )?(.{2,80}?)\s+(?:on|in|from|via)\s+spotify$/i);
  if (playOnSpotify) {
    return { steps: [{ intent: 'DESKTOP_ACTION', fields: { action: 'system.openApplication', application: 'spotify', query: playOnSpotify[1].trim() } }] };
  }

  /* "play X" / "play X on youtube" — the single most common spoken request, and
     one the model was being asked to route for no reason. Checked before the
     generic `open` so "play …" never falls into application-launching. */
  const play = m.match(/^(?:please\s+)?play (?:me )?(?:some )?(.{2,80}?)(?: (?:on|in) (?:youtube|yt))?$/);
  if (play) {
    return { steps: [{ intent: 'DESKTOP_ACTION', fields: { action: 'browser.playVideo', query: play[1].trim() } }] };
  }

  /* "search youtube for X" / "search for X on youtube" — YouTube search means
     "find and play it", which is what browser.playVideo does. */
  const ytSearch =
    m.match(/^(?:please\s+)?search (?:on )?(?:youtube|yt) for (.{2,80})$/) ||
    m.match(/^(?:please\s+)?search for (.{2,80}?) (?:on|in) (?:youtube|yt)$/);
  if (ytSearch) {
    return { steps: [{ intent: 'DESKTOP_ACTION', fields: { action: 'browser.playVideo', query: ytSearch[1].trim() } }] };
  }

  /* A plain web search: "search for X", "google X", "look up X".
     "google X" is unambiguous. The bare verbs are not: "find my notes about
     packcheck" and "search my workspace for ocr" are workspace searches, and
     sending those to a browser would be a wrong answer delivered confidently.
     So anything naming the workspace falls through to the model, which is the
     thing equipped to tell the two apart. */
  const googled = m.match(/^(?:please\s+)?google (.{2,80})$/);
  if (googled) {
    return { steps: [{ intent: 'DESKTOP_ACTION', fields: { action: 'browser.search', query: googled[1].trim() } }] };
  }
  const webSearch = m.match(/^(?:please\s+)?(?:search|look up|find) (?:for |up )?(.{2,80})$/);
  if (webSearch && !WORKSPACE_WORDS.test(webSearch[1])) {
    return { steps: [{ intent: 'DESKTOP_ACTION', fields: { action: 'browser.search', query: webSearch[1].trim() } }] };
  }

  /* "open/launch <folder/project> in <app>" e.g. "launching portfolio folder in vc code" */
  const openInApp = m.match(/^(?:please\s+)?(?:open|launch|launching|start)\s+(?:the\s+|my\s+)?(.+?)\s+(?:folder\s+|project\s+|directory\s+|file\s+)?in\s+([a-z0-9 .+#-]{2,30})$/i);
  if (openInApp) {
    const target = openInApp[1].trim();
    const app = openInApp[2].trim();
    return { steps: [{ intent: 'DESKTOP_ACTION', fields: { action: 'system.openApplication', application: app, query: target } }] };
  }

  // Split explicit app lists before the single-app matcher. Never send the
  // entire sentence to Windows as one executable name.
  const appList = m.match(/^(?:please\s+)?(?:open|launch|start)\s+(.+?)(?:\s+(?:all\s+)?(?:at once|at the same time|together))?$/);
  if (appList && /,|\band\b/.test(appList[1])) {
    const names = appList[1].split(/\s*,\s*(?:and\s+)?|\s+and\s+/).map(name => name.trim()).filter(Boolean);
    const apps = /^(?:vs\s*code|visual studio code|vscode|code|spotify|whatsapp|chrome|google chrome|notepad|discord|slack|edge|firefox|terminal)$/;
    if (names.length > 1 && names.length <= 10 && names.every(name => apps.test(name))) {
      return { steps: names.map(application => ({ intent: 'DESKTOP_ACTION', fields: { action: 'system.openApplication', application } })) };
    }
  }

  const open = m.match(/^(?:please\s+)?(?:open|launch|launching|start)\s+(?:up\s+)?(?:my\s+)?([a-z0-9 .+#-]{2,30}?)(?: on (?:my )?(?:desktop|computer|pc|laptop))?$/);
  if (open) {
    const what = open[1].trim();
    /* "open the …", "open that …" points at something, not an app by name —
       the model, which can see the screen and the conversation, decides. */
    if (/^(the|a|an|this|that|these|those|it|them)\b/.test(what)) return null;
    /* A bare domain is a page, not an application. Without this, "open
       youtube.com" tried to launch an executable called youtube.com. */
    if (/\.(com|org|net|io|dev|ai|co|in)$/.test(what) || what.startsWith('http')) {
      return { steps: [{ intent: 'DESKTOP_ACTION', fields: { action: 'browser.open', url: what.startsWith('http') ? what : `https://${what}` } }] };
    }
    /* …and a site that has no desktop application is a page too. "Open YouTube"
       was matching the branch below and trying to launch an executable called
       "youtube", which cannot exist — so the request simply failed. These are
       the names people say expecting a website, never an installed app.
       Deliberately excludes things with real desktop clients (Spotify,
       WhatsApp, Slack), where launching the app is the better reading. */
    const site = WEB_DESTINATIONS[what];
    if (site) {
      return { steps: [{ intent: 'DESKTOP_ACTION', fields: { action: 'browser.open', url: site } }] };
    }
    return { steps: [{ intent: 'DESKTOP_ACTION', fields: { action: 'system.openApplication', application: what } }] };
  }

  const close = m.match(/^(?:please\s+)?close (?:my )?([a-z0-9 .+#-]{2,30}?)(?: on (?:my )?(?:desktop|computer|pc|laptop))?$/);
  if (close) {
    return { steps: [{ intent: 'DESKTOP_ACTION', fields: { action: 'system.closeApplication', application: close[1].trim() } }] };
  }

  if (/^take (?:a )?screenshot(?: of (?:my )?(?:desktop|computer|screen|pc))?$/.test(m)) {
    return { steps: [{ intent: 'DESKTOP_ACTION', fields: { action: 'system.screenshot' } }] };
  }

  if (/^(what(?:'s| is) on (?:my )?screen|what am i looking at)\??$/.test(m)) {
    return { steps: [{ intent: 'DESKTOP_ACTION', fields: { action: 'system.readScreen' } }] };
  }

  if (/^(what(?:'s| is| are)?\s*)?(my )?(tasks?|to-?dos?)( for)? today\??$/.test(m) || /^what do i have today\??$/.test(m)) {
    return { steps: [{ intent: 'QUERY_TASKS', fields: { scope: 'today' } }] };
  }

  if (/^what(?:'s| is)? overdue\??$/.test(m)) {
    return { steps: [{ intent: 'QUERY_TASKS', fields: { scope: 'overdue' } }] };
  }

  if (/^(what am i working on|what projects? are active|what('s| is) active)\??$/.test(m)) {
    return { steps: [{ intent: 'QUERY_PROJECTS', fields: {} }] };
  }

  if (/^(is my (desktop|computer) (on|online|connected)|device status|what devices)\??$/.test(m)) {
    return { steps: [{ intent: 'DEVICE_STATUS', fields: {} }] };
  }

  return null;
}

/* ─── MODEL PATH ──────────────────────────────────────────────────── */

function systemPrompt(ctx: PlannerContext): string {
  const projectList = ctx.projects.length
    ? ctx.projects.map((p) => `  - ${p.name}`).join('\n')
    : '  (none yet)';

  return `You are Sakhi's action planner. You convert what a person said into a
structured plan. You do not answer them and you do not execute anything — you
decide what should happen.

Reply with JSON only. No prose, no code fences. The shape is:

{
  "steps": [ { "intent": "...", "fields": { ... } } ],
  "speak": "one short sentence confirming what you are doing, or omit",
  "clarify": "a question, ONLY when you genuinely cannot proceed"
}

## Intents and their fields

CREATE_PROJECT   { name, description? }
UPDATE_PROJECT   { project, name?, description?, instructions? }
DELETE_PROJECT   { project }
CREATE_TASK      { title, project?, dueAt? (ISO 8601), priority? (low|normal|high), description?, subtasks? [string] }
UPDATE_TASK      { task, title?, project?, dueAt?, priority?, description?, addSubtask? }
COMPLETE_TASK    { task }
DELETE_TASK      { task }
CREATE_NOTE      { content, title?, project? }
CREATE_EVENT     { title, startsAt (ISO 8601), endsAt?, project? }
SEARCH_WORKSPACE { query }
QUERY_TASKS      { scope: today|overdue|all, project? }
QUERY_CALENDAR   { from?, to? }
QUERY_PROJECTS   { }
DEVICE_STATUS    { }
DESKTOP_ACTION   { action, ...the action's own parameters }
GENERAL_CHAT     { }

"project" and "task" are names the person said — write them as spoken, and let
the executor match them.

## Desktop actions

A DESKTOP_ACTION step names one of these exactly, with its parameters:

${actionCatalogue()}

## Context

Today is ${ctx.now.toISOString()} (${ctx.now.toDateString()}).
Existing projects:
${projectList}
${ctx.currentProjectName ? `The conversation is inside the project "${ctx.currentProjectName}".` : 'No project is currently open.'}
${ctx.lastEntity ? `The last thing created was the ${ctx.lastEntity.type} "${ctx.lastEntity.name}".` : ''}
The desktop is ${ctx.desktopOnline ? 'online' : 'OFFLINE — desktop actions will be queued'}.
${ctx.screen ? `\n### On the desktop right now\n${ctx.screen}\n` : ''}${ctx.recent?.length ? `\n### This conversation so far\n${ctx.recent.map((r) => `${r.role === 'user' ? 'Person' : 'Sakhi'}: ${r.text}`).join('\n')}\n` : ''}

## Rules

1. One sentence can contain several steps. "Create a project called Smart Waste
   and add a note saying the goal is to redistribute surplus food" is TWO steps,
   CREATE_PROJECT then CREATE_NOTE, and the note's project is "Smart Waste".
   Never make the person do them separately.
2. Resolve "it", "that", "the project" against the context above. If a project
   is open and the person does not name another, use the open one.
3. Turn relative times into absolute ISO timestamps. "tomorrow at 8 PM" with
   today's date above is a specific instant. Assume the person's local time.
4. If the request is conversation rather than an instruction — a question you
   would simply answer, a greeting, a discussion — return exactly one
   GENERAL_CHAT step and nothing else. Do not invent work.
5. Only use "clarify" when proceeding would mean guessing at something the
   person cares about, such as which of two projects they meant. A missing
   detail you can reasonably default — a task with no due date — is not a
   reason to ask.
6. Never invent a desktop action that is not in the list above.
7. Follow-ups act on what is on the screen. After a page was opened, "the first
   video", "the second result", "that link", "click subscribe", "search for X",
   "go back", "pause" are page.* actions on that page — page.click with nth and
   kind for counted things. Things on screen that are not a web page are
   screen.click. system.openApplication is ONLY for an application's name;
   "the first videos" is not an application.
8. Several things in one sentence are several steps in order — "open YouTube
   and play the first video" is browser.open then page.click (nth 1, kind
   video). Each waits for the one before it.
9. "What's on my screen" / "what do you see" is system.readScreen; "read this
   page" is page.read.`;
}

/**
 * How long the planner may take before the request is treated as conversation.
 *
 * This is a stall guard, not a latency target. Planning sits in front of every
 * spoken command, so a provider that never answers would make 'add a task'
 * hang forever; when the budget is spent the message goes down the ordinary
 * chat path instead, where the user already expects to wait.
 *
 * It is deliberately far more generous for a local runtime. A model running on
 * the user's own GPU takes tens of seconds for this prompt where a hosted one
 * takes two, and cutting it off at a cloud-shaped deadline does not make it
 * faster — it just means every command on a local model is quietly demoted to
 * chat and nothing the user asked for actually happens. Measured on this
 * machine, the local path lands around 15s; a minute is the point at which
 * something is genuinely wrong rather than merely slow.
 */
const BUDGET_CLOUD_MS = 15_000;
const BUDGET_LOCAL_MS = 60_000;

/**
 * Asks the model for a plan.
 *
 * Failure here is never fatal. An unparseable answer, a provider that is not
 * configured, or a model that is too slow all become a GENERAL_CHAT plan,
 * which sends the message down the ordinary conversational path. The person
 * gets an answer rather than an error about JSON.
 */
export async function planWithModel(
  message: string,
  ctx: PlannerContext,
  opts: { provider?: ProviderId; model?: string; signal?: AbortSignal } = {}
): Promise<Plan> {
  const conversation: Plan = { steps: [{ intent: 'GENERAL_CHAT', fields: {} }] };

  let resolved;
  try {
    resolved = await providers.resolve({ provider: opts.provider, model: opts.model });
  } catch {
    return conversation;
  }

  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt(ctx) },
    { role: 'user', content: message },
  ];

  /* The caller's signal and the budget both have to be able to abort the
     upstream fetch, so they are combined into one controller rather than the
     timeout merely rejecting the promise and leaving the request running. */
  const ctrl = new AbortController();
  const budget = resolved.provider.isLocal ? BUDGET_LOCAL_MS : BUDGET_CLOUD_MS;
  const timer = setTimeout(() => ctrl.abort(), budget);
  const onOuterAbort = () => ctrl.abort();
  opts.signal?.addEventListener('abort', onOuterAbort, { once: true });

  let text = '';
  try {
    const stream = resolved.provider.stream({
      model: resolved.model,
      messages,
      temperature: 0,
      maxTokens: 900,
      signal: ctrl.signal,
    });
    for await (const delta of stream) {
      if (delta.text) text += delta.text;
    }
  } catch {
    return conversation;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onOuterAbort);
  }

  /* A budget that ran out mid-answer leaves truncated JSON. Parsing it would
     produce half a plan, which is worse than no plan: half of 'create the
     project and add a note' is a project with nothing in it. */
  if (ctrl.signal.aborted) return conversation;

  return parsePlan(text);
}

/**
 * Pulls a plan out of whatever the model returned.
 *
 * Models fence JSON, prefix it with "Here is the plan:", or emit both. The
 * first balanced object is taken rather than the first `{`, so a sentence
 * containing a brace does not truncate the parse.
 */
export function parsePlan(raw: string): Plan {
  const fallback: Plan = { steps: [{ intent: 'GENERAL_CHAT', fields: {} }] };
  if (!raw?.trim()) return fallback;

  const candidate = extractJsonObject(raw);
  if (!candidate) return fallback;

  let parsed: unknown;
  try { parsed = JSON.parse(candidate); } catch { return fallback; }
  if (!parsed || typeof parsed !== 'object') return fallback;

  const obj = parsed as Record<string, unknown>;
  const rawSteps = Array.isArray(obj.steps) ? obj.steps : [];

  const steps: PlannedStep[] = [];
  for (const s of rawSteps) {
    if (!s || typeof s !== 'object') continue;
    const step = s as Record<string, unknown>;
    const intent = String(step.intent ?? '').toUpperCase() as Intent;
    /* An intent outside the enum is dropped, not passed on. This is the point
       where a hallucinated capability stops being a plan. */
    if (!(INTENTS as readonly string[]).includes(intent)) continue;
    const fields = (step.fields && typeof step.fields === 'object')
      ? (step.fields as Record<string, unknown>)
      : {};
    steps.push({ intent, fields });
  }

  const clarify = typeof obj.clarify === 'string' && obj.clarify.trim() ? obj.clarify.trim() : undefined;
  const speak = typeof obj.speak === 'string' && obj.speak.trim() ? obj.speak.trim() : undefined;

  if (!steps.length && !clarify) return fallback;
  return { steps, speak, clarify };
}

function extractJsonObject(raw: string): string | null {
  const text = raw.replace(/```json/gi, '```').trim();
  const fenced = text.match(/```\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;

  const start = body.indexOf('{');
  if (start < 0) return null;

  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < body.length; i++) {
    const c = body[i];
    if (escape) { escape = false; continue; }
    if (c === '\\') { escape = true; continue; }
    if (c === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return body.slice(start, i + 1);
    }
  }
  return null;
}
