import type { AgentName } from '../events/protocol.js';
import { stripCourtesy } from '../intents/music.js';
import type { ToolName } from '../tools/registry.js';
import { findInstalledApp } from '../tools/installed.js';
import { listAgents, listCustomAgents } from './registry.js';
import { quickClassify } from '../intents/workspaceIntent.js';
import { currentSite } from '../remote/screenContext.js';

/**
 * Keyword routing — the fast path in front of the Supervisor's planning call.
 *
 * The Supervisor decides who does the work by asking a model to emit routing
 * JSON. That is the right default: it can tell "open the pod bay doors" from
 * "how do I open a JAR file", which no keyword table can.
 *
 * It also assumes a model that reliably emits JSON on demand. A 2B local model
 * does not. Asked to "open youtube and play perfect", gemma3n:e2b returned
 * prose, the plan came back unparseable, `makePlan` fell through to
 * `{mode:'direct'}`, and the generalist summarised whatever happened to be in
 * context instead of opening anything. The specialists were never reached, so
 * their briefs — the instructions that tell the Browser agent to use
 * `play_youtube` — never applied.
 *
 * So: the phrasings that genuinely admit one answer are matched here, before
 * any model call. "Open youtube" is a browser job on every machine and in every
 * language model's opinion; spending a planning round-trip to discover that is
 * a cost with no corresponding benefit. Everything ambiguous still falls
 * through to `makePlan` untouched, which is where the judgement belongs.
 *
 * Two rules keep this honest:
 *   1. Only route what is unambiguous. A wrong confident route is worse than
 *      no route, because it skips the thing that could have caught it.
 *   2. Never answer here. This picks an agent; the agent does the work, with
 *      its own tools and its own brief.
 */

export interface RouteHint {
  agent: AgentName;
  /** Restated as an outcome, the way the Supervisor states objectives. */
  objective: string;
  /** Named in the transcript so a route is never silent. */
  why: string;
  /**
   * The action to run verbatim when the chosen model cannot call tools at all.
   *
   * Small local models are routinely tool-incapable — `gemma3n:e2b` has no
   * tools capability, so handing it the Browser agent's schemas achieves
   * nothing. Where the phrasing already determines the whole call, the router
   * carries it, and the turn does the thing rather than describing it.
   */
  fallback?: { tool: ToolName; args: Record<string, unknown> };
  /**
   * Run `fallback` directly even when the model could call tools. For
   * commands whose wording already fixes the whole call ("type hello in
   * Claude"), a model round trip adds seconds and nothing else.
   */
  direct?: boolean;
}

/* ── Guards ───────────────────────────────────────────────────────────
   Two families of sentence mention an action without requesting it, and both
   used to be the failure mode of the keyword router this replaces. */

/** "Write a script that opens YouTube" — the object is a script, not a browser. */
const DESCRIBES_RATHER_THAN_ASKS =
  /\b(write|generate|explain|describe|summari[sz]e|compare|translate|draft|teach|show me how|what does|what is the difference|how (?:do|would|can|should) (?:i|you|we)|example of|tutorial|documentation|pros and cons)\b/i;

const IMAGE_NOUN =
  '(?:image|picture|pic|photo|photograph|illustration|logo|poster|wallpaper|artwork|art|drawing|painting|icon|banner|thumbnail|avatar|sticker|render|portrait|mockup)s?';

const IMAGE_ASK = new RegExp(
  `^(?:please\\s+|hey\\s+|sakhi[,\\s]+|can you\\s+|could you\\s+|would you\\s+|i want\\s+(?:you\\s+to\\s+)?|i need\\s+)*` +
  `(?:generate|create|make|draw|design|paint|render|imagine|sketch|produce|give me)\\s+(?:me\\s+)?` +
  `(?:an?\\s+|the\\s+|some\\s+|one\\s+|\\d+\\s+)?(?:[\\w-]+\\s+){0,3}?${IMAGE_NOUN}\\b\\s*(?:of|for|showing|with|about|that shows|where)?\\s*(.*)$`,
  'i'
);

/** "draw a cat", "paint a sunset over Goa" — the verb alone means a picture. */
const DRAW_ASK = /^(?:please\s+|hey\s+|can you\s+|could you\s+)*(draw|paint|sketch|illustrate)\s+(?:me\s+)?(.{3,})$/i;

export function matchImageRequest(text: string): { prompt: string; aspect: 'square' | 'portrait' | 'landscape' | 'wide' } | null {
  const t = text.trim().replace(/[.!?]+$/, '');
  const m = t.match(IMAGE_ASK) ?? t.match(DRAW_ASK);
  if (!m) return null;
  /* "make a logo for my app in Python" is code, not a picture. */
  if (/\b(code|script|function|program|css|svg code|html|react component|in python|in javascript)\b/i.test(t)) return null;
  const aspect = /\b(wallpaper|desktop background|banner|landscape|wide|16:9|thumbnail|youtube)\b/i.test(t)
    ? (/\b(phone|mobile|portrait|9:16|story|stories|reel)\b/i.test(t) ? 'portrait' : 'wide')
    : /\b(portrait|poster|phone wallpaper|9:16|story|stories|reel)\b/i.test(t) ? 'portrait' : 'square';
  /* The request minus its verb: "generate an image of a fox" → "image of a fox". */
  const prompt = t
    .replace(/^(?:please\s+|hey\s+|sakhi[,\s]+|can you\s+|could you\s+|would you\s+|i want\s+(?:you\s+to\s+)?|i need\s+)*/i, '')
    .replace(/^(?:generate|create|make|design|render|imagine|produce|give me)\s+(?:me\s+)?(?:an?\s+|the\s+|some\s+|one\s+)?/i, '')
    .trim();
  return { prompt: prompt || t, aspect };
}

/** The app the user last worked inside, for follow-ups that do not name one. */
let lastApp: string | null = null;

/* Browsers are left to the browser agent: their page content is not
   reachable this way, and "search X in chrome" is a web search. */
const BROWSERS = /^(chrome|google chrome|edge|microsoft edge|brave|firefox|opera|browser|the browser)$/i;
const APP_WORD = '([a-z][\\w .+-]{1,30}?)';

/**
 * Commands that act inside an app:
 *   type/write/enter "<text>" in|on|into <app> [and send]
 *   go to|open|click|switch to|navigate to <target> [page|tab|section] in|on <app>
 *   click <target>                      (in the app used last)
 */
export function matchInAppCommand(raw: string):
  | { kind: 'type'; text: string; app: string | null; submit: boolean }
  | { kind: 'click'; target: string; app: string | null }
  | null {
  const t = raw.trim().replace(/[.!?]+$/, '').replace(/^(?:please\s+|hey\s+|sakhi[,\s]+|can you\s+|could you\s+|now\s+|then\s+|and\s+)+/i, '');

  const typed = t.match(new RegExp(`^(?:type|write|enter|put)\\s+(?:out\\s+)?["“]?(.+?)["”]?\\s+(?:in|on|into)\\s+(?:the\\s+)?${APP_WORD}(?:'s)?(?:\\s+(?:app|chat ?box|chat|message box|text box|search box|window|input))?(\\s+and\\s+(?:send|submit|enter|press enter)(?:\\s+it)?)?$`, 'i'));
  /* "write an email in Word" asks for writing, not for these exact words. */
  const generative = /^(?:write|put)\b/i.test(t) && /^(?:a|an|me|some|my|the)\b/i.test(typed?.[1] ?? '');
  if (typed && /\b(?:field|box|editor)$/.test(typed[2].trim())) return null;
  if (typed && !generative && !BROWSERS.test(typed[2].trim())) {
    return { kind: 'type', text: typed[1].trim(), app: typed[2].trim().toLowerCase(), submit: Boolean(typed[3]) };
  }
  /* "type hello and send it" / "type thanks" — the app used last. */
  const bare = t.match(/^(?:type|write|enter)\s+["“]?(.+?)["”]?(\s+and\s+(?:send|submit|press enter)(?:\s+it)?)?$/i);
  if (bare && lastApp && !/\b(in|on|into)\s+\w+$/i.test(bare[1])) {
    return { kind: 'type', text: bare[1].trim(), app: null, submit: Boolean(bare[2]) };
  }

  /* "open" only with a page-like word ("open the projects page in Claude"):
     "open report.docx in Word" is opening a file, not clicking something. */
  const nav =
    t.match(new RegExp(`^(?:go\\s+to|goto|click(?:\\s+on)?|press|tap|switch\\s+to|navigate\\s+to|show(?:\\s+me)?)\\s+(?:the\\s+|my\\s+)?(.+?)(?:\\s+(?:page|tab|section|screen|button|menu|option|view))?\\s+(?:in|on|inside)\\s+(?:the\\s+)?${APP_WORD}(?:\\s+app)?$`, 'i')) ??
    t.match(new RegExp(`^open\\s+(?:the\\s+|my\\s+)?(.+?)\\s+(?:page|tab|section|screen|menu|view|settings)\\s+(?:in|on|inside)\\s+(?:the\\s+)?${APP_WORD}(?:\\s+app)?$`, 'i'));
  if (nav && !BROWSERS.test(nav[2].trim()) && !/^(a|an|new)\s+(tab|window)$/i.test(nav[1])) {
    return { kind: 'click', target: nav[1].trim(), app: nav[2].trim().toLowerCase() };
  }
  /* "click New chat" — only the explicit click verbs, and only with an app in play. */
  const click = t.match(/^(?:click(?:\s+on)?|press|tap)\s+(?:the\s+)?(.+?)(?:\s+button)?$/i);
  if (click && lastApp) return { kind: 'click', target: click[1].trim(), app: null };
  return null;
}

const FILE_FORMAT =
  /\b(pdf|docx|word (?:doc|document|file)|ms word|excel|xlsx|spreadsheet|pptx|powerpoint|slide ?deck|presentation|csv|markdown file|\.md\b|html (?:file|page)|json file)\b/i;
const FILE_VERB =
  /\b(create|make|generate|write|export|save|convert|give me|prepare|build|draft|produce|turn .+ into)\b/i;

/** "This", "the research", "the above" — the content already on screen. */
const REFERS_BACK =
  /\b(this|that|it|above|previous|last (?:answer|reply|response|one)|(?:the|your|our|this)\s+(?:whole\s+|entire\s+|full\s+|above\s+)?(?:research|answer|reply|response|report|result|results|summary|findings|info|information|details|chat|conversation|discussion|above|output|table|list))\b/i;

/** Wording that brings its own subject: "a pdf about solar panels". */
const NEW_SUBJECT =
  /\b(?:about|on|regarding|explaining|covering|for)\s+(?!(?:this|that|it|the above|above|the (?:research|answer|report|results?|summary|findings|chat|conversation)|me|us)\b)\w/i;

/**
 * "Make a PDF of the research", "export this to Word" — a request to package
 * what the conversation already produced, not to go and find something new.
 *
 * Sending these anywhere near the research agent searched the web for the
 * literal words "create a pdf of the research" and filled the file with
 * whatever PubMed returned for them.
 */
export function wantsFileOfPrevious(message: string): boolean {
  const t = message.trim();
  if (!t || t.length > 160) return false;
  if (!FILE_FORMAT.test(t) && !/\b(?:pdf|docx|word|excel|ppt|pptx|slides|markdown|md)\b/i.test(t)) return false;
  if (!FILE_VERB.test(t) && !/\b(?:into|to|as) (?:a |an )?(?:pdf|word|docx|excel|xlsx|pptx|slides|markdown)\b/i.test(t)) return false;
  return REFERS_BACK.test(t) && !NEW_SUBJECT.test(t);
}

/** A question about a thing, not an instruction to open it. */
const IS_QUESTION = /^(?:what|who|when|where|why|how|which|is|are|was|were|can|could|should|does|do|did)\b/i;

/** The verbs that make a sentence an instruction. */
const IMPERATIVE =
  /\b(open|launch|start|run|play|put on|listen to|watch|stream|go to|navigate|visit|browse|search|look up|google|find|show|pull up|bring up|fire up|close|quit)\b/i;

/* ── Web services ─────────────────────────────────────────────────────
   Names that mean a website unless this machine says otherwise. Aliases are
   the spellings people actually type, including the ones a speech-to-text
   engine produces. */

interface Service {
  key: string;
  url: string;
  aliases: string[];
}

const SERVICES: Service[] = [
  { key: 'youtube', url: 'https://www.youtube.com', aliases: ['youtube', 'you tube', 'yt'] },
  { key: 'gmail', url: 'https://mail.google.com', aliases: ['gmail', 'g mail', 'google mail'] },
  { key: 'google', url: 'https://www.google.com', aliases: ['google'] },
  { key: 'google drive', url: 'https://drive.google.com', aliases: ['google drive', 'gdrive', 'drive'] },
  { key: 'google docs', url: 'https://docs.google.com', aliases: ['google docs', 'gdocs'] },
  { key: 'google sheets', url: 'https://sheets.google.com', aliases: ['google sheets', 'gsheets'] },
  { key: 'google maps', url: 'https://maps.google.com', aliases: ['google maps', 'maps'] },
  { key: 'google calendar', url: 'https://calendar.google.com', aliases: ['google calendar', 'gcal'] },
  { key: 'chatgpt', url: 'https://chat.openai.com', aliases: ['chatgpt', 'chat gpt', 'openai'] },
  { key: 'claude', url: 'https://claude.ai', aliases: ['claude', 'claude ai'] },
  { key: 'github', url: 'https://github.com', aliases: ['github', 'git hub'] },
  { key: 'stack overflow', url: 'https://stackoverflow.com', aliases: ['stack overflow', 'stackoverflow'] },
  { key: 'wikipedia', url: 'https://www.wikipedia.org', aliases: ['wikipedia', 'wiki'] },
  { key: 'twitter', url: 'https://x.com', aliases: ['twitter', 'x.com'] },
  { key: 'instagram', url: 'https://www.instagram.com', aliases: ['instagram', 'insta', 'ig'] },
  { key: 'facebook', url: 'https://www.facebook.com', aliases: ['facebook', 'fb'] },
  { key: 'linkedin', url: 'https://www.linkedin.com', aliases: ['linkedin', 'linked in'] },
  { key: 'reddit', url: 'https://www.reddit.com', aliases: ['reddit'] },
  { key: 'whatsapp', url: 'https://web.whatsapp.com', aliases: ['whatsapp', 'whats app', 'whatsapp web'] },
  { key: 'telegram', url: 'https://web.telegram.org', aliases: ['telegram'] },
  { key: 'discord', url: 'https://discord.com/app', aliases: ['discord'] },
  { key: 'slack', url: 'https://app.slack.com', aliases: ['slack'] },
  { key: 'notion', url: 'https://www.notion.so', aliases: ['notion'] },
  { key: 'figma', url: 'https://www.figma.com', aliases: ['figma'] },
  { key: 'canva', url: 'https://www.canva.com', aliases: ['canva'] },
  { key: 'zoom', url: 'https://zoom.us', aliases: ['zoom'] },
  { key: 'teams', url: 'https://teams.microsoft.com', aliases: ['teams', 'microsoft teams', 'ms teams'] },
  { key: 'outlook', url: 'https://outlook.live.com', aliases: ['outlook', 'hotmail'] },
  { key: 'netflix', url: 'https://www.netflix.com', aliases: ['netflix'] },
  { key: 'spotify', url: 'https://open.spotify.com', aliases: ['spotify'] },
  { key: 'prime video', url: 'https://www.primevideo.com', aliases: ['prime video', 'amazon prime'] },
  { key: 'hotstar', url: 'https://www.hotstar.com', aliases: ['hotstar', 'jiohotstar', 'disney hotstar'] },
  { key: 'amazon', url: 'https://www.amazon.com', aliases: ['amazon'] },
  { key: 'flipkart', url: 'https://www.flipkart.com', aliases: ['flipkart'] },
  { key: 'leetcode', url: 'https://leetcode.com', aliases: ['leetcode', 'leet code'] },
  { key: 'twitch', url: 'https://www.twitch.tv', aliases: ['twitch'] },
  { key: 'pinterest', url: 'https://www.pinterest.com', aliases: ['pinterest'] },
];

/** Longest alias first, so "google drive" wins over "google". */
const SERVICE_ALIASES: { alias: string; service: Service }[] = SERVICES.flatMap((s) =>
  s.aliases.map((alias) => ({ alias, service: s }))
).sort((a, b) => b.alias.length - a.alias.length);

/* ── Local applications ───────────────────────────────────────────────
   Names that mean a program on this machine and never a website. */

const LOCAL_APPS = [
  'notepad', 'wordpad', 'calculator', 'calc', 'paint', 'file explorer', 'explorer',
  'finder', 'task manager', 'control panel', 'settings', 'command prompt', 'cmd',
  'powershell', 'terminal', 'vs code', 'vscode', 'visual studio code',
  'visual studio', 'android studio', 'intellij', 'pycharm', 'sublime',
  'word', 'excel', 'powerpoint', 'onenote', 'outlook app', 'vlc', 'media player',
  'photos', 'camera', 'snipping tool', 'device manager', 'registry editor',
  'system preferences', 'activity monitor', 'disk utility',
];

/** Words that override the installed-app check in favour of the browser. */
const WEB_OVERRIDE = /\b(website|web site|in (?:the |my )?browser|on the web|web version|online|\.com|\.org|\.net|\.io|\.in|\.co)\b/i;

/** Words that override it in favour of the desktop application. */
const APP_OVERRIDE = /\b(app|application|desktop (?:app|version|client)|installed|program|software|exe|web app|web application)\b/i;

/* ── Files and folders ────────────────────────────────────────────────
   A filename is the least ambiguous thing a person can say: it names one
   object on one disk. */

/* Spaces are allowed because real filenames have them ("Q3 report.pdf"), which
   means the match runs backwards over the sentence too — `filename()` below
   trims the words that are grammar rather than name. */
const FILE_EXT =
  /\b[\w\-.]+(?: [\w\-.]+){0,4}\.(?:pdf|docx?|xlsx?|pptx?|txt|md|csv|json|xml|zip|rar|7z|png|jpe?g|gif|svg|webp|mp4|mkv|mov|avi|mp3|wav|flac|epub|psd|ai|fig|exe|msi|iso)\b/i;

/** Drops the leading words that belong to the request, not to the file. */
function filename(match: string): string {
  return match
    .replace(
      /^(?:(?:please|could you|can you|hey|open|launch|start|run|show|display|read|view|find|get|pull up|bring up|the|a|an|my|our|that|this|file|document|attachment)\s+)+/i,
      ''
    )
    .trim();
}

const PATH_LIKE = /(?:^|\s)(?:[a-z]:[\\/]|~[\\/]|\.{1,2}[\\/]|\/[a-z])/i;

const USER_FOLDERS =
  /\b(downloads?|documents?|desktop|pictures?|videos?|music|screenshots?|home ?folder|my (?:files|folder|documents|downloads))\b/i;

/* ── Coding ───────────────────────────────────────────────────────────── */

const CODING =
  /\b(repo|repository|git|commit|branch|merge|pull request|refactor|compile|build the|npm|yarn|pnpm|package\.json|typescript|eslint|unit test|stack trace|debug this|codebase|source code|code for|write code|prime number|vs code|vscode|html|css|javascript|react)\b/i;

/* ── Memory ───────────────────────────────────────────────────────────── */

const MEMORY =
  /^\s*(?:please\s+)?(?:remember|note|memorise|memorize|keep in mind|don'?t forget)\b|^\s*what do you (?:know|remember) about\b|\bforget (?:that|what)\b/i;

/* ── Research ─────────────────────────────────────────────────────────── */

const RESEARCH =
  /\b(research|latest news|current price|who won|what happened|recent developments|compare .+ (?:vs|versus)|find out about|look into|deep dive)\b/i;

/* ── Media ────────────────────────────────────────────────────────────── */

const PLAY_VERB = /\b(play|put on|listen to|stream)\b/i;
const MEDIA_NOUN = /\b(song|songs|music|track|album|playlist|video|movie|trailer|episode|podcast|audio|tune)\b/i;

/** "Play" that is not about media. Short, because the list of games is not. */
const NOT_MEDIA = /\bplay(?:ing)?\s+(?:a\s+|the\s+)?(?:game|games|chess|cards|with|around|nice|it safe|along)\b/i;

/** Everything that decorates a request but is not part of the thing wanted. */
function songQuery(message: string): string {
  return message
    .replace(/\b(?:and|then|also|please|could you|can you|would you|hey|ok|okay)\b/gi, ' ')
    .replace(/\b(?:open|launch|start|go to|navigate to|visit)\s+(?:the\s+)?(?:youtube|yt|you tube|spotify|browser|chrome)\b/gi, ' ')
    .replace(PLAY_VERB, ' ')
    .replace(/\b(?:on|in|from|using|via)\s+(?:youtube|yt|spotify|browser|chrome)\b/gi, ' ')
    .replace(/\b(?:the|a|an|some|my|for me|right now|now)\b/gi, ' ')
    .replace(/[.?!,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    /* Only a LEADING media noun is grammar ("play the song Perfect"). Inside
       the name it is the most useful word there is: stripping it turned
       "paradise movie song" into "paradise", and YouTube's first hit for that
       is not a song from the film. */
    .replace(/^(?:song|songs|music|track|video|audio|tune)\s+(?:called\s+|named\s+)?(?=\S)/i, '')
    .trim();
}

/** A bare URL or bare domain anywhere in the message. */
function findUrl(message: string): string | null {
  const explicit = message.match(/https?:\/\/[^\s<>"']+/i);
  if (explicit) return explicit[0];

  const bare = message.match(
    /\b((?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|app|ai|co|in|uk|edu|gov|me|tv|so|xyz)(?:\/[^\s<>"']*)?)\b/i
  );
  return bare ? `https://${bare[1]}` : null;
}

/** The service named in the message, longest alias first, or null. */
function findService(message: string): Service | null {
  const m = ` ${message.toLowerCase()} `;
  for (const { alias, service } of SERVICE_ALIASES) {
    /* Word-bounded so "x.com" does not match inside "box.com" and "yt" does
       not match inside "myth". */
    const re = new RegExp(`(?:^|[^a-z0-9])${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[^a-z0-9]|$)`, 'i');
    if (re.test(m)) return service;
  }
  return null;
}

function findLocalApp(message: string): string | null {
  const m = message.toLowerCase();
  const hit = [...LOCAL_APPS]
    .sort((a, b) => b.length - a.length)
    .find((app) => new RegExp(`(?:^|[^a-z])${app.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[^a-z]|$)`, 'i').test(m));
  return hit ?? null;
}

/**
 * Generic keyword scoring over the roster.
 *
 * The rules above cover the phrasings worth being certain about. This is the
 * loose second pass: an agent whose declared keywords appear in an imperative
 * sentence, and whose lead over every other agent is decisive, takes it. A tie
 * is not a route — it goes to the planner, which is what a tie means.
 */
function scoreByAgentKeywords(message: string): { agent: AgentName; hits: string[] } | null {
  const m = ` ${message.toLowerCase()} `;
  const scored: { agent: AgentName; hits: string[] }[] = [];

  for (const agent of listAgents()) {
    if (agent.name === 'planner' || !agent.keywords?.length) continue;
    const hits = agent.keywords.filter((k) =>
      new RegExp(`(?:^|[^a-z0-9])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[^a-z0-9]|$)`, 'i').test(m)
    );
    if (hits.length) scored.push({ agent: agent.name, hits });
  }

  if (!scored.length) return null;
  scored.sort((a, b) => b.hits.length - a.hits.length);
  /* A one-keyword win over another one-keyword agent is a coin toss wearing a
     score. Only a clear lead routes. */
  if (scored.length > 1 && scored[1].hits.length >= scored[0].hits.length) return null;
  return scored[0];
}

/**
 * Picks a specialist from the wording alone, or returns null.
 *
 * Null is the common and correct answer: it means the request needs judgement,
 * and the Supervisor's planning call is where judgement lives.
 */

/**
 * Transport commands, matched as whole sentences.
 *
 * Anchored deliberately: "pause the video" is a command, but "how do I pause
 * the video" is a question about one, and answering it by pausing would be
 * both wrong and rude.
 */
const TRANSPORT: { re: RegExp; action: string; why: string }[] = [
  { re: /^(?:please\s+|hey\s+|ok(?:ay)?\s+)?(?:sakhi[,\s]+)?(pause|hold on|stop)(?:\s+(?:the\s+)?(video|music|song|playback|it|this|that))?\s*[.!]?$/i,
    action: 'play_pause', why: 'Pausing playback' },
  { re: /^(?:please\s+|hey\s+|ok(?:ay)?\s+)?(?:sakhi[,\s]+)?(resume|unpause|continue|carry on|keep playing)(?:\s+(?:the\s+)?(video|music|song|playback|it|this|that))?\s*[.!]?$/i,
    action: 'play_pause', why: 'Resuming playback' },
  { re: /^(?:please\s+|hey\s+|ok(?:ay)?\s+)?(?:sakhi[,\s]+)?(?:skip|next)(?:\s+(?:the\s+)?(?:track|song|video|one))?\s*[.!]?$/i,
    action: 'next', why: 'Skipping to the next track' },
  { re: /^(?:please\s+|hey\s+|ok(?:ay)?\s+)?(?:sakhi[,\s]+)?(?:previous|go back|last)(?:\s+(?:the\s+)?(?:track|song|video|one))?\s*[.!]?$/i,
    action: 'previous', why: 'Going back a track' },
  { re: /^(?:please\s+|hey\s+|ok(?:ay)?\s+)?(?:sakhi[,\s]+)?(?:mute|unmute|silence)(?:\s+(?:the\s+)?(?:sound|audio|volume|it))?\s*[.!]?$/i,
    action: 'mute', why: 'Toggling mute' },
  { re: /^(?:please\s+|hey\s+|ok(?:ay)?\s+)?(?:sakhi[,\s]+)?(?:turn\s+(?:it\s+)?up|volume\s+up|louder)\s*[.!]?$/i,
    action: 'volume_up', why: 'Turning the volume up' },
  { re: /^(?:please\s+|hey\s+|ok(?:ay)?\s+)?(?:sakhi[,\s]+)?(?:turn\s+(?:it\s+)?down|volume\s+down|quieter|lower)\s*[.!]?$/i,
    action: 'volume_down', why: 'Turning the volume down' },
];

function matchTransport(text: string): { action: string; why: string } | null {
  const t = text.trim();
  for (const { re, action, why } of TRANSPORT) {
    if (re.test(t)) return { action, why };
  }
  return null;
}

/**
 * A request addressed to one of the user's own agents by name.
 *
 *   "@Email Writer draft a reply to Sam"
 *   "ask email writer to draft a reply to Sam"
 *   "Email Writer, draft a reply to Sam"
 *
 * Checked before every other rule: when the user names the agent, that is
 * the routing decision, whatever the rest of the sentence contains.
 */
export function routeToCustomAgent(
  message: string,
  roster: { id: string; title: string }[] = listCustomAgents(),
): RouteHint | null {
  const text = message.trim();
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /* Longest names first, so "Email Writer Pro" is not taken for "Email Writer". */
  const agents = [...roster].sort((a, b) => b.title.length - a.title.length);
  for (const a of agents) {
    const name = esc(a.title).replace(/\s+/g, '\\s+');
    const patterns = [
      new RegExp(`^@${name}\\b[\\s,:-]*(.*)$`, 'is'),
      new RegExp(`^(?:hey\\s+|ok\\s+)?${name}(?:\\s+agent)?\\s*[,:]\\s*(.+)$`, 'is'),
      new RegExp(`^(?:please\\s+)?(?:ask|use|tell|have|get|let)\\s+(?:my\\s+|the\\s+)?${name}(?:\\s+agent)?\\s+(?:to\\s+)?(.+)$`, 'is'),
    ];
    for (const re of patterns) {
      const m = text.match(re);
      if (m) {
        const objective = (m[1] ?? '').trim() || text;
        return { agent: a.id as AgentName, objective, why: `Handing this to ${a.title}` };
      }
    }
  }
  return null;
}

/* ── Asking Sakhi to look at the screen ──────────────────────────────
   A request about what is VISIBLE: the screen as a whole, or the app, page,
   sheet or chat in front. A message carrying an attachment is about the
   attachment ("read this" + a PDF), never the screen. */
const LEAD = String.raw`^(?:(?:please|hey|ok(?:ay)?|sakhi|so|now|just|can\s+you|could\s+you|would\s+you|will\s+you)[\s,]+)*`;
const SCREEN_THING = String.raw`(?:screen|display|monitor|desktop|window|app|application|page|tab|website|site|sheet|spreadsheet|excel|table|chart|graph|dashboard|form|chat|conversation|email|mail|inbox|document|doc|slide|video)`;
const READ_SCREEN: RegExp[] = [
  // what's on my screen / what is in this app / what's on the page
  new RegExp(LEAD + String.raw`(?:what(?:'s|’s|\s+is|s)|whats)\s+(?:on|in)\s+(?:my|the|this|that)\s+` + SCREEN_THING + String.raw`\b`, 'i'),
  // what do you see / what can you see on my screen
  new RegExp(LEAD + String.raw`what\s+(?:do|can)\s+you\s+see\b`, 'i'),
  // what am I looking at
  new RegExp(LEAD + String.raw`what\s+am\s+i\s+(?:looking\s+at|seeing|watching|reading)\b`, 'i'),
  // can you see my screen
  new RegExp(LEAD + String.raw`(?:can|do)\s+you\s+see\s+(?:my|the|this|that)\s+` + SCREEN_THING + String.raw`\b`, 'i'),
  // read / look at / check / describe / summarise my screen, this app, that page…
  new RegExp(LEAD + String.raw`(?:read|see|look\s+at|look\s+into|check|scan|describe|summari[sz]e|analy[sz]e|explain|go\s+through)\s+(?:out\s+)?(?:my|the|this|that|what(?:'s|\s+is)\s+on\s+(?:my|the))\s+` + SCREEN_THING + String.raw`\b`, 'i'),
  // read this / read that out
  new RegExp(LEAD + String.raw`read\s+(?:this|that|it)(?:\s+(?:out|for\s+me|aloud|to\s+me))?[.?!]*$`, 'i'),
  // get / extract / copy the data, table, numbers… from this app / my screen
  new RegExp(LEAD + String.raw`(?:get|extract|copy|grab|pull|take|fetch|scrape|collect|list)\s+(?:out\s+)?(?:all\s+)?(?:of\s+)?(?:the\s+|this\s+|that\s+)?(?:data|text|table|tables|numbers|figures|details|info(?:rmation)?|content|contents|values|rows|columns|messages|emails?|names|prices|items|entries)\b.{0,60}?\b(?:from|on|in|off|of)\s+(?:my|the|this|that)\s+` + SCREEN_THING + String.raw`\b`, 'i'),
];
/* Any request or question ABOUT the screen ("can you tell me what is on my
   screen?", "anything interesting on my screen?") — not the screen as a
   setting or a recording. */
const SCREEN_REF = /\b(?:(?:my|the|this|that)\s+(?:screen|display|monitor)|on[\s-]screen|on\s+(?:my|the)\s+(?:screen|display|monitor))\b/i;
const NOT_THE_PICTURE = /\b(?:screen\s?shots?|screen\s?record\w*|share\s+(?:my\s+)?screen|lock\s?screen|screen\s?saver|screen\s?time|full\s?screen|split\s?screen|brightness|resolution|turn\s+(?:on|off)|wallpaper)\b/i;
const ABOUT_IT = /\b(?:what|which|who|read|see|look|tell|describe|explain|summari[sz]e|check|anything|say|says|written|showing|shown|happening|going\s+on|understand)\b/i;
const OPENER = /^(?:(?:tell|show)\s+me|let\s+me\s+know)\s+/i;

export function asksToReadScreen(text: string): boolean {
  const raw = text.trim();
  if (!raw || raw.length > 240 || /\bAttached by the user\b/i.test(raw)) return false;
  if (asksToPointOnScreen(raw)) return false;
  if (asksToManipulateScreen(raw)) return false;
  const t = stripCourtesy(raw).replace(OPENER, '');
  if (READ_SCREEN.some((re) => re.test(raw) || re.test(t))) return true;
  return SCREEN_REF.test(t) && ABOUT_IT.test(t) && !NOT_THE_PICTURE.test(t);
}

export function asksToManipulateScreen(text: string): boolean {
  const t = stripCourtesy(text.trim());
  if (!t || /\bAttached by the user\b/i.test(t)) return false;
  // Descriptions and instructions about building a form stay conversational.
  if (/^(?:how\b|what\b|why\b|explain\b|describe\b|tell\s+me\s+how\b)/i.test(t)) return false;
  const subject = /\b(?:forms?|quiz(?:zes)?|questionnaire|survey|mcqs?|multiple[ -]choice|application\s+fields?|questions?|problems?|tests?|exams?)\b/i;
  const verb = /\b(?:fill(?:\s+(?:in|out|up))?|complete|answer|solve|attempt|take|write|do|select|check|choose|tick|enter|click)\b/i;
  if (subject.test(t) && verb.test(t) && !/\b(?:create|build|design|generate)\b.{0,20}\b(?:form|quiz)\b/i.test(t)) return true;
  return /\b(?:fill|type|enter|select|check|uncheck|tick|untick|choose|answer|solve|click)\b/i.test(t) &&
    /\b(?:on[ -]screen|on\s+(?:my|the|this)\s+screen|this\s+(?:field|checkbox|dropdown|input|option)|the\s+(?:checkbox|radio\s+button|dropdown))\b/i.test(t);
}

/* ── Pointing at something on the screen ─────────────────────────────
   "Where is the save button?", "find the login box on my screen", "point to
   the settings icon", "where do I click to share?" — Sakhi looks, and marks
   the spot on the screen itself. Returns what to look for, or null. */
const UI_NOUN = String.raw`(?:button|icon|link|option|menu|tab|setting|settings|field|box|bar|toggle|switch|checkbox|dropdown|search\s+bar|logo|image|picture|row|column|cell|entry|item|message|notification)`;
export function asksToPointOnScreen(text: string): string | null {
  const raw = text.trim();
  if (!raw || raw.length > 240 || /\bAttached by the user\b/i.test(raw)) return null;
  const t = stripCourtesy(raw).replace(OPENER, '').replace(/[?.!]+$/, '').trim();
  const pats: RegExp[] = [
    /^(?:point(?:\s+(?:to|at|out))?|highlight|pinpoint|mark|circle)\s+(?:me\s+)?(?:to\s+|at\s+)?(.+)$/i,
    /^(?:show\s+me\s+where|where(?:'s|\s+is|\s+are|\s+can\s+i\s+find|\s+do\s+i\s+find|\s+would\s+i\s+find)|help\s+me\s+find|find|locate|show\s+me|spot)\s+(?:the\s+|a\s+|an\s+|my\s+)?(.+?)(?:\s+(?:is|are))?\s+(?:on|in)\s+(?:my|the|this)\s+(?:screen|page|window|app|display|monitor)$/i,
    /^where\s+(?:do|should|can|would)\s+i\s+(?:click|tap|press|go|look)(?:\s+(?:to|for|on))?\s+(.+)$/i,
    new RegExp(String.raw`^(?:show\s+me\s+where(?:\s+is|\s+are)?|where(?:'s|\s+is|\s+are)|help\s+me\s+find|find|locate|show\s+me)\s+(?:the\s+|a\s+|an\s+|my\s+)?(.{1,60}?\b${UI_NOUN})(?:\s+(?:is|are))?$`, 'i'),
  ];
  for (const re of pats) {
    const m = t.match(re);
    if (m && m[1] && m[1].trim().length >= 2) return m[1].trim().replace(/\s+(?:on|in)\s+(?:my|the|this)\s+screen$/i, '');
  }
  return null;
}

export async function routeByKeywords(message: string): Promise<RouteHint | null> {
  const text = message.trim();

  const named = routeToCustomAgent(text);
  if (named) return named;

  /* "@Research what changed in DPDP?" — the built-in agents answer to the
     names the Agents page shows. Only the explicit @ form: a sentence that
     merely starts with "research" is left to the rules below. */
  if (text.startsWith('@')) {
    const builtIn = listAgents().filter((a) => !a.name.startsWith('custom-'));
    const hit = routeToCustomAgent(text, builtIn.map((a) => ({ id: a.name, title: a.title })));
    if (hit && /^@/.test(text)) return hit;
  }

  if (asksToManipulateScreen(text)) {
    return {
      agent: 'desktop', objective: `Act on the form or quiz on screen: ${text}`,
      why: 'Filling the form on your screen', direct: true,
      fallback: { tool: 'desktop', args: { action: 'screen_task', goal: text } },
    };
  }

  // Compose into an existing Word document, rather than typing "about ..."
  // literally or creating a separate downloadable file.
  if (/\b(?:write|draft|compose)\b/i.test(text) && /\b(?:in|into|on|inside)\s+(?:the\s+|my\s+|this\s+|open\s+)?(?:microsoft\s+)?word(?:\s+document)?\b/i.test(text)
    && /\b(?:about|on|topic|essay|article|report|letter|poem|story|paragraph|notes?|summary)\b/i.test(text)) {
    return { agent: 'desktop', objective: text, why: 'Writing into your Word document', direct: true,
      fallback: { tool: 'desktop', args: { action: 'write_document', goal: text } } };
  }
  if (/\b(?:write|draft|compose)\b/i.test(text) && /\b(?:in|into|on)\s+(?:this|the\s+open|the\s+current|my\s+open)\s+(?:document|page|editor)\b/i.test(text)) {
    return { agent: 'desktop', objective: text, why: 'Writing in the editor on your screen', direct: true,
      fallback: { tool: 'desktop', args: { action: 'screen_do', goal: `${text}\nGenerate the requested content, locate and click the visible document editor, then type the content there. Preserve existing content unless the user asked to replace it. Verify that the text appeared; do not create a separate file or merely answer in chat.` } } };
  }

  /* ── The screen: point at something, or read it ─────────────────
     First, so "find the save button on my screen" is never taken for a file
     search and "can you tell me what's on my screen" never for research. */
  {
    const target = asksToPointOnScreen(text);
    if (target) {
      return {
        agent: 'desktop',
        objective: `Find "${target}" on the screen and show the user where it is.`,
        why: 'Finding it on your screen',
        fallback: { tool: 'desktop', args: { action: 'point_screen', target, question: text } },
        direct: true,
      };
    }
    if (asksToReadScreen(text)) {
      return {
        agent: 'desktop',
        objective: `Look at the screen and do what the user asked: "${text}"`,
        why: 'Reading your screen',
        fallback: { tool: 'desktop', args: { action: 'read_screen', question: text } },
        direct: true,
      };
    }
  }

  /* ── Images ─────────────────────────────────────────────────────
     Checked before the "describes rather than asks" guard, because the way
     people ask for a picture — "generate an image of…", "draw a…" — is
     exactly the wording that guard exists to catch for everything else. The
     fallback means a model that cannot call tools still produces the image. */
  const image = matchImageRequest(text);
  if (image) {
    return {
      agent: 'planner',
      objective: `${text}\n\nCreate this with the image tool. Write a rich, specific prompt (subject, composition, lighting, style).`,
      why: 'Generating an image',
      fallback: { tool: 'image', args: { prompt: image.prompt, aspect: image.aspect } },
    };
  }

  /* ── Inside an app ───────────────────────────────────────────────
     "Type hello in Claude", "go to projects in Claude", "click New chat".
     These act on another app's own buttons and text boxes (desktop
     click_element / type_into), so they work mid-task and by voice without a
     model deciding anything. An app named once is remembered, so "now type
     thanks" goes to the same place. */
  const inApp = matchInAppCommand(text);

  /* ── The page or screen in front ─────────────────────────────────
     "Open the first video", "play the second one", "pause", "go back",
     "search for lofi" on an open site — a follow-up to what is on screen.
     Run straight away through the desktop tool's page action, which uses the
     browser helper, Sakhi's own browser, or a look at the screen. An app
     named explicitly ("click Projects in Claude") is left to the in-app
     route below. */
  if (!inApp?.app) {
    const onPageMatch = text.match(/^(?:in|on)\s+(?:the\s+)?(?:current\s+)?([a-z0-9 .+#-]+?)\s+(?:page|tab|window|site)\s*(?:,\s*|\s+)?(.+)$/i);
    const siteHint = onPageMatch ? onPageMatch[1].trim() : currentSite();
    const commandText = onPageMatch ? onPageMatch[2].trim() : text;

    const plan = quickClassify(commandText, { site: siteHint }) ?? quickClassify(text, { site: currentSite() });
    const step = plan?.steps.length === 1 ? plan.steps[0] : null;
    const action = typeof step?.fields.action === 'string' ? step.fields.action : '';
    /* Play / pause / next stay with the transport route below: the media
       keys reach whatever is playing, in a page or not. */
    if (step && /^(page\.|screen\.(?:click|type)$)/.test(action) && action !== 'page.media') {
      const f = step.fields as Record<string, unknown>;
      const op = action.slice(5);
      const args: Record<string, unknown> = action === 'screen.click'
        ? { action: 'screen_click', target: f.target }
        : action === 'screen.type' ? { action: 'screen_type', target: f.target, text: f.text, submit: f.submit }
        : { action: 'page', command: op, index: f.nth, kind: f.kind, target: f.target, field: f.field, text: f.text, submit: f.submit, append: f.append, query: f.query, direction: f.direction, steps: f.amount, url: f.url };
      for (const k of Object.keys(args)) if (args[k] === undefined) delete args[k];
      return {
        agent: 'desktop',
        objective: text,
        why: 'Acting on the page in front',
        direct: true,
        fallback: { tool: 'desktop', args },
      };
    }
  }

  if (inApp) {
    if (inApp.app) lastApp = inApp.app;
    const app = inApp.app ?? lastApp;
    if (app) {
      return inApp.kind === 'type'
        ? {
            agent: 'desktop',
            objective: `Type "${inApp.text}" into ${app}${inApp.submit ? ' and send it' : ''}.`,
            why: `Typing into ${app}`,
            direct: true,
            fallback: { tool: 'desktop', args: { action: 'type_into', app_name: app, text: inApp.text, submit: inApp.submit } },
          }
        : {
            agent: 'desktop',
            objective: `In ${app}, click "${inApp.target}".`,
            why: `Opening ${inApp.target} in ${app}`,
            direct: true,
            fallback: { tool: 'desktop', args: { action: 'click_element', app_name: app, target: inApp.target } },
          };
    }
  }

  /* ── Files in a named format ─────────────────────────────────────
     "Make my resume as a PDF", "export this table to Excel". Content has to
     come from a model, so there is no fallback — but routing here means the
     generalist, which holds create_file, does it rather than a chat reply. */
  if (
    FILE_FORMAT.test(text) && FILE_VERB.test(text) &&
    !/^(?:what|how|why|which|where|when|is|are|does|do)\b/i.test(text) &&
    (!/\b(research|latest|news)\b/i.test(text) || wantsFileOfPrevious(text))
  ) {
    return {
      agent: 'planner',
      objective:
        `${text}\n\nDeliver this as a real file using the create_file tool, with complete, polished content ` +
        '(no placeholders). Then reply with one short line about what was created.',
      why: 'Creating a file',
    };
  }

  /* ── Laptop features & status ─────────────────────────────────── */
  if (/\b(?:what\s+laptop\s+features\s+(?:do\s+you\s+have|are\s+there)|show\s+(?:my\s+)?(?:laptop|desktop|system|machine|pc)\s+(?:status|features|specs|health)|find\s+(?:laptop\s+)?features|check\s+(?:my\s+)?(?:laptop|pc|system)\s+status|laptop\s+features)\b/i.test(text)) {
    return {
      agent: 'desktop',
      objective: 'Inspect and report all laptop hardware and OS features (battery, display brightness, wifi, bluetooth, volume, storage, performance).',
      why: 'Inspecting laptop features',
      fallback: { tool: 'desktop', args: { action: 'laptop_status' } },
    };
  }

  /* ── Laptop problem troubleshooting ───────────────────────────── */
  if (/\b(?:how\s+(?:can|do|should)\s+i\s+(?:resolve|fix|solve|handle|deal\s+with|troubleshoot)|i\s+have\s+(?:this|a)\s+(?:kind\s+(?:of\s+)?)?(?:problem|issue)|why\s+is\s+my\s+(?:laptop|battery|wifi|internet|sound|audio|screen|disk|storage)\b|battery\s+(?:is\s+)?draining|laptop\s+(?:is\s+)?(?:running\s+)?(?:slow|lagging|freezing|overheating)|wifi\s+(?:is\s+)?(?:not\s+working|disconnecting)|no\s+(?:sound|audio)|(?:storage|disk|drive\s+c)\s+(?:is\s+)?full)\b/i.test(text)) {
    return {
      agent: 'desktop',
      objective: `Diagnose the laptop issue ("${text}"), provide live diagnostic checks, clear step-by-step resolution guidance, and proactively offer to carry out the fix for the user.`,
      why: 'Troubleshooting laptop issue',
      fallback: { tool: 'desktop', args: { action: 'troubleshoot_laptop', issue: text } },
    };
  }

  /* ── Execute fix: "can you do that for me" ────────────────────── */
  if (/^(?:(?:please\s+|hey\s+|ok(?:ay)?\s+|sakhi[,\s]+)?(?:can\s+you\s+|could\s+you\s+|would\s+you\s+|will\s+you\s+|please\s+)?(?:do|fix|resolve|execute|handle|apply|carry\s+out|take\s+care\s+of)\s+(?:that|this|it)(?:\s+(?:for\s+me|now|please))?|(?:yes|yeah|yep|sure|ok(?:ay)?|please\s+do|go\s+ahead|do\s+it|fix\s+it|resolve\s+it)(?:\s+(?:for\s+me|please|now))?)[.!?]*$/i.test(text)) {
    return {
      agent: 'desktop',
      objective: 'Execute the recommended laptop fixes immediately and confirm the outcome to the user.',
      why: 'Executing requested laptop fixes',
      fallback: { tool: 'desktop', args: { action: 'execute_laptop_fix' } },
    };
  }

  /* Prose is prose however many keywords it contains. A request long enough to
     be a paragraph is not "open youtube". */
  if (!text || text.length > 200) return null;
  if (DESCRIBES_RATHER_THAN_ASKS.test(text)) return null;

  const imperative = IMPERATIVE.test(text);

  /* ── Memory ─────────────────────────────────────────────────────── */
  if (MEMORY.test(text)) {
    return {
      agent: 'memory',
      objective: text,
      why: 'Recalling or recording something about the user',
    };
  }

  /* ── Transport control ──────────────────────────────────────────
     "Pause", "resume", "next track", "turn it up". These are the shortest
     commands anyone gives and the ones where a delay is most obvious — the
     video is still playing while a model decides what to do about it. They
     are unambiguous, so they route straight to the media keys with no model
     call at all, which makes them effectively instant.

     Checked BEFORE the play rule, because "pause the video" contains a media
     noun and would otherwise be read as a request to start playing one. */
  const transport = matchTransport(text);
  if (transport) {
    return {
      agent: 'desktop',
      objective: text,
      why: transport.why,
      fallback: { tool: 'media', args: { action: transport.action } },
    };
  }

  /* ── Track selection ─────────────────────────────────────────── */
  const selectMatch = text.match(/\b(?:select|play|choose|pick)\s+(?:the\s+)?(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|\d+)(?:st|nd|rd|th)?\s+(?:track|song|result|item|one)\b/i);
  if (selectMatch) {
    const wordMap: Record<string, number> = {
      first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3,
      fourth: 4, '4th': 4, fifth: 5, '5th': 5,
    };
    const idx = wordMap[selectMatch[1].toLowerCase()] ?? parseInt(selectMatch[1], 10) ?? 1;
    return {
      agent: 'desktop',
      objective: `Select and play track #${idx} in Spotify.`,
      why: `Selecting track #${idx}`,
      fallback: { tool: 'desktop', args: { action: 'control_app', app_name: 'spotify', command: 'select', index: idx } },
    };
  }

  /* ── Switch / Focus Window ─────────────────────────────────────── */
  const switchMatch = text.match(/^(?:please\s+|hey\s+|ok(?:ay)?\s+)?(?:switch\s+to|focus|bring\s+up|show)\s+(?:the\s+)?([a-z0-9\s]+?)(?:\s+(?:app|application|window))?[.!]?$/i);
  if (switchMatch && !DESCRIBES_RATHER_THAN_ASKS.test(text)) {
    const target = switchMatch[1].trim();
    if (target && !/^(here|there|this|that|it)$/i.test(target)) {
      return {
        agent: 'desktop',
        objective: `Switch to and bring ${target} into focus.`,
        why: `Focusing ${target}`,
        fallback: { tool: 'desktop', args: { action: 'focus_window', app_name: target } },
      };
    }
  }

  /* ── Close Application / Window ───────────────────────────────── */
  const closeMatch = text.match(/^(?:please\s+|hey\s+|ok(?:ay)?\s+)?(?:close|quit|exit)\s+(?:the\s+)?([a-z0-9\s]+?)(?:\s+(?:app|application|window))?[.!]?$/i);
  if (closeMatch && !DESCRIBES_RATHER_THAN_ASKS.test(text)) {
    const target = closeMatch[1].trim();
    if (target && !/^(down|here|there|this|that|it|tab)$/i.test(target)) {
      return {
        agent: 'desktop',
        objective: `Close the ${target} application window.`,
        why: `Closing ${target}`,
        fallback: { tool: 'desktop', args: { action: 'close_window', app_name: target } },
      };
    }
  }

  /* ── Reading the screen ──────────────────────────────────────────
     "What's on my screen", "read this", "get the data from this app": a photo
     of the screen and the request itself go to the vision model, which writes
     the answer. Direct, because the wording already says what to do. This used
     to list window titles, which is not reading anything. */
  const pointAt = asksToPointOnScreen(text);
  if (pointAt) {
    return {
      agent: 'desktop',
      objective: `Find "${pointAt}" on the screen and show the user where it is.`,
      why: 'Finding it on your screen',
      fallback: { tool: 'desktop', args: { action: 'point_screen', target: pointAt, question: text } },
      direct: true,
    };
  }
  if (asksToReadScreen(text)) {
    return {
      agent: 'desktop',
      objective: `Look at the screen and do what the user asked: "${text}"`,
      why: 'Reading your screen',
      fallback: { tool: 'desktop', args: { action: 'read_screen', question: text } },
      direct: true,
    };
  }

  /* ── Which windows are open ───────────────────────────────────── */
  if (/^(?:please\s+|hey\s+|ok(?:ay)?\s+)?what\s+(?:apps?|applications?|windows?|programs?)\s+(?:are\s+)?(?:open|running)(?:\s+(?:right\s+)?now)?[.?!]?$/i.test(text)) {
    return {
      agent: 'desktop',
      objective: 'List the windows and applications that are open on the desktop.',
      why: 'Checking what is open',
      fallback: { tool: 'desktop', args: { action: 'inspect_screen' } },
    };
  }

  /* ── Play a song or video ───────────────────────────────────────
     Checked before the service rule, because "open youtube and play perfect"
     names YouTube but is not a request to look at YouTube's home page. */
  /* "Can you play..." / "Hey Sakhi, play..." is a request, not a question. */
  const asked = stripCourtesy(text);
  if (PLAY_VERB.test(asked) && !IS_QUESTION.test(asked) && !NOT_MEDIA.test(asked)) {
    const query = songQuery(asked);
    /* Either the sentence names the medium, or it opens with the verb —
       "play perfect by ed sheeran" says neither "song" nor "youtube", and it
       is still unmistakably a request to play a song. */
    const namesSpotify = /\b(spotify)\b/i.test(asked);
    const namesMedia =
      MEDIA_NOUN.test(asked) ||
      /\b(youtube|yt)\b/i.test(asked) ||
      namesSpotify ||
      /^\s*(?:please\s+|hey\s+|ok(?:ay)?\s+)?(?:play|put on|listen to|stream)\b/i.test(asked);

    if (query.length >= 3 && namesMedia) {
      if (namesSpotify) {
        const local = await findInstalledApp('spotify');
        if (local) {
          return {
            agent: 'desktop',
            objective: `Launch the installed Spotify application on this machine and play "${query}".`,
            why: `Spotify is installed on this desktop, so opening the app and playing`,
            fallback: { tool: 'desktop', args: { action: 'control_app', app_name: 'spotify', command: 'search_and_play', query } },
          };
        }
        const spotifyUrl = `https://open.spotify.com/search/${encodeURIComponent(query)}`;
        return {
          agent: 'browser',
          objective: `Open ${spotifyUrl} in the browser and play "${query}".`,
          why: `Spotify desktop app is not installed, so opening in browser`,
          fallback: { tool: 'browser', args: { action: 'open', url: spotifyUrl } },
        };
      }

      return {
        agent: 'browser',
        objective: `Play "${query}" — search for it and start playback, do not merely open a page.`,
        why: `Playing "${query}"`,
        fallback: { tool: 'browser', args: { action: 'play_youtube', query } },
      };
    }
  }

  /* ── An explicit URL ────────────────────────────────────────────── */
  const url = findUrl(text);
  if (url && imperative) {
    return {
      agent: 'browser',
      objective: `Open ${url} and report what is on the page.`,
      why: `Opening ${url}`,
      fallback: { tool: 'browser', args: { action: 'open', url } },
    };
  }

  /* ── A file, a folder, or a path ────────────────────────────────
     Before the service rule: "open my resume.pdf" must not be diverted by the
     word "open". */
  const file = text.match(FILE_EXT);
  if (file && imperative && filename(file[0])) {
    const target = filename(file[0]);
    return {
      agent: 'desktop',
      objective: `Open "${target}" on this machine. Search the user's folders for it if the path is not given.`,
      why: `Opening ${target}`,
      fallback: { tool: 'desktop', args: { action: 'open_file', file_path: target } },
    };
  }

  if (imperative && (PATH_LIKE.test(text) || (USER_FOLDERS.test(text) && /\b(folder|directory|open|show)\b/i.test(text)))) {
    return {
      agent: 'desktop',
      objective: text,
      why: 'Working with local files',
    };
  }

  /* ── A named service: website or installed app? ──────────────────
     This is the branch the user asked for. A name like Spotify or WhatsApp is
     both a site and an app; which one it means is a fact about this machine,
     so we ask the machine rather than deciding in advance. */
  const ON_PAGE_REF = /(?:^|\b)(?:in|on)\s+(?:the\s+)?(?:current|this|active|already\s+open)\s+(?:page|tab|window|site|youtube|yt|browser)|\b(?:current|active|this)\s+(?:page|tab|window)\b/i;
  const service = ON_PAGE_REF.test(text) ? null : findService(text);
  if (service && imperative) {
    const forcedWeb = WEB_OVERRIDE.test(text);
    const forcedApp = APP_OVERRIDE.test(text);

    /* The check costs a cached directory read, and only runs when the wording
       has not already settled it. */
    const local = forcedWeb ? null : await findInstalledApp(service.key);

    if (local && (forcedApp || !forcedWeb)) {
      return {
        agent: 'desktop',
        objective: `Launch the installed ${local.name} application on this machine.`,
        why: `${local.name} is installed here, so opening the app`,
        fallback: { tool: 'desktop', args: { action: 'launch_app', app_name: local.name } },
      };
    }

    return {
      agent: 'browser',
      objective: `Open ${service.url} in the browser and report what is on the page.`,
      why: `Opening ${service.key}`,
      fallback: { tool: 'browser', args: { action: 'open', url: service.url } },
    };
  }

  /* ── Code ────────────────────────────────────────────────────────
     Code work has its own verbs — "commit", "refactor", "rebase" — none of
     which appear in IMPERATIVE, so this asks for either. */
  if (CODING.test(text) && (imperative || /\b(commit|refactor|rebase|merge|push|pull|stage|lint|compile|build|test|write|create|provide|code)\b/i.test(text))) {
    return { agent: 'coding', objective: text, why: 'Working on code' };
  }

  /* ── A local application by name ─────────────────────────────────── */
  const localApp = findLocalApp(text);
  if (localApp && imperative) {
    return {
      agent: 'desktop',
      objective: `Launch ${localApp} on this machine.`,
      why: `Launching ${localApp}`,
      fallback: { tool: 'desktop', args: { action: 'launch_app', app_name: localApp } },
    };
  }

  /* ── A web search ────────────────────────────────────────────────── */
  const search = text.match(/\b(?:search(?: for| the web for)?|google|look up)\s+(.{2,})$/i);
  if (search && !IS_QUESTION.test(text)) {
    const query = search[1].replace(/\b(?:on|in)\s+(?:google|the web|the internet)\b/gi, '').trim();
    if (query) {
      return {
        agent: 'browser',
        objective: `Search the web for "${query}" and report what the results say.`,
        why: `Searching for "${query}"`,
        fallback: { tool: 'browser', args: { action: 'search', query } },
      };
    }
  }

  /* ── Research ────────────────────────────────────────────────────── */
  if (RESEARCH.test(text)) {
    return { agent: 'research', objective: text, why: 'Researching this' };
  }



  /* ── The loose pass ──────────────────────────────────────────────── */
  if (imperative) {
    const scored = scoreByAgentKeywords(text);
    if (scored) {
      return {
        agent: scored.agent,
        objective: text,
        why: `Matched ${scored.agent} on "${scored.hits.join('", "')}"`,
      };
    }
  }

  return null;
}

export const _internals = { findService, findUrl, findLocalApp, songQuery, scoreByAgentKeywords, SERVICES };
