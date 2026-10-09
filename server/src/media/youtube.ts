/**
 * YouTube search, and the judgement of when a video is worth offering.
 *
 * ── Why this is a scrape and not the Data API ───────────────────────────
 * The Data API needs a Google Cloud project, an API key the user has to
 * create, and a 10,000-unit daily quota that one search burns 100 of. Sakhi
 * runs on the user's own machine and its whole premise is that it works the
 * moment it is installed. A results page read the way a browser reads it
 * needs no key and no setup, so that is what this does.
 *
 * The cost is that it depends on a page shape Google owns. Every field below
 * is therefore read defensively: a renderer that has moved yields no video
 * rather than an exception, and the rail simply does not appear. A chat answer
 * is never blocked on this.
 */

import { isTaskRequest } from '../agents/triage.js';

/** One video, in the shape the rail renders. */
export interface VideoHit {
  id: string;
  title: string;
  url: string;
  thumbnail: string;
  channel: string;
  /** "12:04". Absent on a live stream, which has no length yet. */
  duration?: string;
  /** "1.2M views", as YouTube itself phrases it. */
  views?: string;
  /** "3 years ago". Absent on a live stream. */
  published?: string;
  live: boolean;
}

export interface VideoSuggestion {
  /** False when the question is not one a video answers. `videos` is then empty. */
  suggestable: boolean;
  /** What was actually searched for, which is rarely the raw message. */
  query: string;
  /** Why it was or was not offered. Shown nowhere; useful in the log. */
  reason: string;
  videos: VideoHit[];
}

/* ─── WHEN A VIDEO IS WORTH OFFERING ──────────────────────────────────── */

/**
 * Asking a desktop assistant to open Chrome is not a request for a tutorial.
 *
 * These are the imperative shapes — the user is telling the machine to DO
 * something, and a rail of videos beside the result is noise. Checked first
 * and as a prefix, because "open the docs for React hooks" is an instruction
 * even though it contains a topic.
 */
const COMMAND_OPENERS =
  /^(open|close|launch|start|stop|run|execute|kill|quit|pause|resume|mute|unmute|click|type|press|scroll|screenshot|screen ?shot|copy|paste|cut|delete|remove|rename|move|save|download|upload|install|uninstall|update|restart|reboot|shut ?down|sleep|lock|unlock|search for|google|look up|find|locate|list|show me my|check my|set|turn|enable|disable|connect|disconnect|send|email|message|call|remind|schedule|add|create|make a (note|task|file|folder)|note|remember|forget)\b/i;

/**
 * Subjects nobody wants a stranger's video about.
 *
 * Personal and machine-local questions ("what's my disk usage", "read my
 * notes") are answered from this computer. A YouTube result there is not just
 * unhelpful, it is faintly absurd.
 */
const PERSONAL = /\b(my|mine|our|this (file|folder|project|repo|codebase|machine|computer|pc|laptop))\b/i;

/**
 * The shapes that a video genuinely answers well.
 *
 * Two families. The first is procedural or explanatory — how something works,
 * how to do it, why it happens. The second is media — a song, a trailer, a
 * match, a talk — where the video IS the thing being asked for rather than a
 * commentary on it.
 */
const LEARNING =
  /\b(how (to|do|does|did|can|would)|what is|what are|what's|explain|explanation|tutorial|guide|walkthrough|walk ?through|learn|teach|teaches|course|lesson|lessons|beginners?|introduction|intro to|getting started|step by step|demo|demonstration|example of|difference between|vs\.?|versus|compare|comparison|review|unboxing|why (is|are|does|do|did)|history of|overview of|deep dive|explained|crash course|masterclass|best practices?|workflow|setup|set up|build a|make a|cook|recipe|workout|exercise|yoga|stretch|tips? for)\b/i;

const MEDIA =
  /\b(song|songs|music|music video|album|lyrics?|soundtrack|playlist|trailer|teaser|movie clip|scene from|episode|series|anime|podcast|interview|documentary|speech|keynote|ted ?talk|talk|lecture|concert|live performance|cover of|remix|karaoke|highlights?|match|game ?play|gameplay|walkthrough|full movie|full episode)\b/i;

/** Naming a video site at all is an explicit request for one. */
const EXPLICIT = /\b(youtube|video|videos|watch|clip|clips|footage)\b/i;

/**
 * The one imperative that still wants the rail: asking for suggestions.
 * "Suggest some videos on sourdough" is answered BY the rail; "play the
 * paradise song" is answered by the song playing, and nothing else.
 */
const ASKS_FOR_SUGGESTIONS =
  /\b(suggest|recommend)\b.*\b(videos?|tutorials?|clips?|songs?)\b|\b(show|find|give|get)\s+me\s+(some\s+|a\s+few\s+|good\s+|the\s+best\s+)?(videos?|tutorials?|clips?)\b/i;

/**
 * Should the rail appear next to the answer to this message?
 *
 * Deliberately conservative. A missing rail costs the user nothing — they can
 * still ask — while a rail beside "copy this to my clipboard" is clutter on
 * every single turn. So an imperative, a personal question, or a message with
 * no learning or media signal in it gets nothing.
 */
export function videoWorthOffering(message: string): { ok: boolean; reason: string } {
  const text = message.trim();

  if (text.length < 6) return { ok: false, reason: 'too short to search on' };
  if (text.length > 300) return { ok: false, reason: 'long message, not a lookup' };

  /* Code and paths in the message mean the user is working, not browsing. */
  if (/```|\bfunction\b\s*\(|[A-Za-z]:\\|\/[a-z]+\/[a-z]+\.[a-z]{2,4}\b/.test(text)) {
    return { ok: false, reason: 'contains code or a file path' };
  }

  /* A task is a task even when it names YouTube. "Open youtube and play the
     paradise song" used to pass here because the word "youtube" counted as
     asking for videos — and a rail of alternatives appeared beside a song the
     user had asked to have played, not recommended. */
  if (isTaskRequest(text) && !ASKS_FOR_SUGGESTIONS.test(text)) {
    return { ok: false, reason: 'a task for this computer, not a question' };
  }

  const explicit = EXPLICIT.test(text);

  if (!explicit && COMMAND_OPENERS.test(text)) {
    return { ok: false, reason: 'an instruction to this computer, not a question' };
  }
  if (!explicit && PERSONAL.test(text)) {
    return { ok: false, reason: 'about this machine or this user' };
  }

  if (explicit) return { ok: true, reason: 'video was asked for by name' };
  if (LEARNING.test(text)) return { ok: true, reason: 'a how or why question' };
  if (MEDIA.test(text)) return { ok: true, reason: 'about something watchable' };

  return { ok: false, reason: 'no signal that a video would help' };
}

/**
 * The message, trimmed down to what is worth searching for.
 *
 * Conversational scaffolding ("can you tell me", "i want to know") is how
 * people talk to an assistant and is dead weight in a search box. Stripping it
 * is the difference between results about the topic and results about the
 * phrasing.
 */
export function searchQueryFor(message: string): string {
  let q = message
    .trim()
    .replace(/\s+/g, ' ')
    .replace(
      /^(hey |hi |ok |okay |please |pls |can you |could you |would you |will you |i want to know |i'd like to know |i wanna know |tell me |show me |find me |give me |help me |do you know )+/gi,
      '',
    )
    .replace(/\s+(please|pls|thanks|thank you)[.!?]*$/i, '')
    .replace(/^(play|watch|listen to|put on)\s+/i, '')
    .replace(/^(a |an |the )/i, '')
    .replace(/[?!.]+$/, '')
    .trim();

  /* Ten words is about where YouTube's own matching stops improving and
     starts narrowing to nothing. */
  const words = q.split(' ');
  if (words.length > 10) q = words.slice(0, 10).join(' ');

  return q;
}

/* ─── WHAT THE CONVERSATION IS ABOUT ──────────────────────────────────── */

/**
 * A follow-up refers to something already said rather than naming it.
 *
 * "i want them in order" is a perfectly clear request to a reader who saw the
 * message before it, and meaningless on its own — searched literally it
 * returns whatever YouTube makes of the words "them" and "order", which is
 * how a question about Marvel films produced a Doraemon compilation.
 */
const REFERS_BACK =
  /\b(them|they|those|these|it|its|that one|the same|the first|the rest|more of|both|all of)\b/i;

const VAGUE_OPENER =
  /^(i want|i need|i'd like|give me|show me|list|make|order|sort|rank|and|also|plus|what about|how about|ok|okay|yes|no|sure|then|next|now)\b/i;

/** Words that carry no topic and only dilute a search. */
const STOP =
  new Set(('a an the i me my we you your it its them they those these this that of to in on at for with ' +
    'and or but if is are was were be been being do does did done have has had can could would should ' +
    'will shall may might must want need like just so very really please tell show give make let know ' +
    'about from as by into out up down over under again more most some any each which what who how why')
    .split(' '));

/** The distinguishing words of a follow-up — what it ADDS to the topic. */
function refinement(text: string, limit = 3): string {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w));

  /* Order preserved and de-duplicated: "in order list which movie first"
     reduces to "order movie first", which is the part worth adding. */
  return [...new Set(words)].slice(0, limit).join(' ');
}

/**
 * What to search for, given the latest message and the ones before it.
 *
 * The rule is deliberately one-directional: a message that stands on its own
 * is used as-is, and only a message that cannot is joined to the topic behind
 * it. Merging every turn would let an old subject contaminate a genuinely new
 * question, which is the opposite failure and just as visible.
 */
export function conversationTopic(latest: string, prior: string[] = []): string {
  const text = latest.trim();
  if (!text) return '';

  const standsAlone =
    !REFERS_BACK.test(text) && !VAGUE_OPENER.test(text) && text.split(/\s+/).length > 5;

  if (standsAlone || !prior.length) return text;

  /* The most recent earlier message that reads like a topic in its own right.
     Falling back to the newest prior message keeps this useful even in a
     conversation where nothing scored. */
  const topic =
    [...prior].reverse().find((m) => videoWorthOffering(m).ok) ?? prior[prior.length - 1];

  const base = searchQueryFor(topic);
  const add = refinement(text);

  /* Both halves, base first: YouTube weights leading terms, and the subject
     is what must not be lost. */
  return add ? `${base} ${add}`.trim() : base;
}

/* ─── THE SEARCH ──────────────────────────────────────────────────────── */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/126.0.0.0 Safari/537.36';

/**
 * Pulls the JSON the results page bootstraps itself from.
 *
 * Braces are counted rather than regex-matched to the first `};` — titles
 * routinely contain both characters, and a lazy match truncates the document
 * somewhere in the middle of the first result.
 */
function extractInitialData(html: string): unknown | null {
  const marker = 'ytInitialData';
  let at = html.indexOf(marker);
  while (at !== -1) {
    const open = html.indexOf('{', at);
    if (open === -1) return null;

    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = open; i < html.length; i++) {
      const c = html[i];

      if (escaped) { escaped = false; continue; }
      if (c === '\\') { escaped = true; continue; }
      if (c === '"') { inString = !inString; continue; }
      if (inString) continue;

      if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(html.slice(open, i + 1));
          } catch {
            break; // Malformed; fall through and try the next occurrence.
          }
        }
      }
    }

    at = html.indexOf(marker, at + marker.length);
  }
  return null;
}

/** Every `videoRenderer` anywhere in the tree, however the page is shaped. */
function collectRenderers(node: unknown, out: Record<string, any>[] = []): Record<string, any>[] {
  if (!node || typeof node !== 'object') return out;

  if (Array.isArray(node)) {
    for (const child of node) collectRenderers(child, out);
    return out;
  }

  const obj = node as Record<string, unknown>;
  if (obj.videoRenderer && typeof obj.videoRenderer === 'object') {
    out.push(obj.videoRenderer as Record<string, any>);
  }
  for (const key of Object.keys(obj)) {
    if (key === 'videoRenderer') continue;
    collectRenderers(obj[key], out);
  }
  return out;
}

/** YouTube writes text as `{simpleText}` or as `{runs:[{text}]}`, never both. */
function readText(v: unknown): string {
  if (!v || typeof v !== 'object') return '';
  const o = v as Record<string, any>;
  if (typeof o.simpleText === 'string') return o.simpleText;
  if (Array.isArray(o.runs)) return o.runs.map((r: any) => r?.text ?? '').join('');
  return '';
}

function toHit(r: Record<string, any>): VideoHit | null {
  const id = typeof r.videoId === 'string' ? r.videoId : '';
  const title = readText(r.title);
  if (!id || !title) return null;

  const badges: string[] = Array.isArray(r.badges)
    ? r.badges.map((b: any) => readText(b?.metadataBadgeRenderer?.label) || b?.metadataBadgeRenderer?.label || '')
    : [];
  const live =
    badges.some((b) => /live/i.test(String(b))) ||
    r?.thumbnailOverlays?.some?.((o: any) =>
      /LIVE/i.test(readText(o?.thumbnailOverlayTimeStatusRenderer?.text)),
    ) === true;

  const duration = readText(r.lengthText) || undefined;
  const views = readText(r.shortViewCountText) || readText(r.viewCountText) || undefined;
  const published = readText(r.publishedTimeText) || undefined;
  const channel =
    readText(r.ownerText) ||
    readText(r.longBylineText) ||
    readText(r.shortBylineText) ||
    'YouTube';

  /* mqdefault is 320x180 and always present. The renderer's own thumbnail
     array is a CDN URL that expires; this one does not. */
  const thumbnail = `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

  return {
    id,
    title,
    url: `https://www.youtube.com/watch?v=${id}`,
    thumbnail,
    channel,
    ...(duration ? { duration } : {}),
    ...(views ? { views } : {}),
    ...(published ? { published } : {}),
    live,
  };
}

/**
 * Results for a query, newest-relevance order as YouTube returns them.
 *
 * `sp=EgIQAQ%3D%3D` is the "Type: Video" filter. Without it the first two
 * results are routinely a channel and a playlist, neither of which can be
 * played in the rail.
 */
export async function searchYouTube(query: string, limit = 4): Promise<VideoHit[]> {
  const url =
    `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=EgIQAQ%253D%253D`;

  const control = AbortSignal.timeout(7000);
  const res = await fetch(url, {
    signal: control,
    headers: {
      'User-Agent': UA,
      'Accept-Language': 'en-US,en;q=0.9',
      Accept: 'text/html,application/xhtml+xml',
    },
  });
  if (!res.ok) throw new Error(`YouTube answered ${res.status}`);

  const html = await res.text();
  const data = extractInitialData(html);
  if (!data) throw new Error('The results page did not carry its data.');

  const hits: VideoHit[] = [];
  const seen = new Set<string>();

  for (const r of collectRenderers(data)) {
    const hit = toHit(r);
    if (!hit || seen.has(hit.id)) continue;
    seen.add(hit.id);
    hits.push(hit);
    if (hits.length >= limit) break;
  }

  return hits;
}

/* ─── THINKING ABOUT IT ───────────────────────────────────────────────── */

/**
 * Asks a model whether a video would genuinely help, and what to search.
 *
 * The keyword rules above are good at saying NO — a task, a file path, a
 * question about this machine — and poor at saying yes: they searched the
 * user's own phrasing, and they offered a rail for anything containing
 * "what is". A model reads the question the way a person would: "all about
 * quantum time" wants a good explainer, searched as an explainer; "what is
 * 2+2" wants no video at all.
 *
 * Null when no model answered in time; the caller falls back to the rules.
 */
async function judgeWithModel(subject: string): Promise<{ ok: boolean; query: string; reason: string } | null> {
  try {
    const { providers } = await import('../providers/manager.js');
    const { provider, model } = await providers.resolve({});
    const signal = AbortSignal.timeout(8000);
    const it = provider.stream({
      model,
      signal,
      temperature: 0,
      messages: [
        {
          role: 'system',
          content:
            'You decide whether a YouTube video would genuinely help someone who asked an assistant a question. ' +
            'Say yes only when watching adds real value over a written answer: a skill or procedure to see done, ' +
            'a concept that is far easier to grasp visually, or something that IS a video (a song, trailer, talk, match). ' +
            'Say no for simple facts, definitions answerable in a sentence, maths, opinions, chit-chat, personal or ' +
            'computer tasks, and anything a video would only repeat.\n' +
            'If yes, write the search query an expert would type into YouTube to find the single best video — ' +
            'the topic in its usual name plus a word like "explained", "tutorial" or "official" where it fits. ' +
            'Not the user\'s phrasing. At most 8 words.\n' +
            'Reply with JSON only: {"video": true|false, "query": "...", "why": "few words"}',
        },
        { role: 'user', content: subject },
      ],
    });
    let out = '';
    for (;;) {
      const { value, done } = await it.next();
      if (done) break;
      if (value?.text) out += value.text;
    }
    const json = out.match(/\{[\s\S]*\}/)?.[0];
    if (!json) return null;
    const r = JSON.parse(json) as { video?: unknown; query?: unknown; why?: unknown };
    const query = typeof r.query === 'string' ? r.query.replace(/["\n]/g, ' ').trim().slice(0, 100) : '';
    const ok = r.video === true && query.length > 1;
    return { ok, query, reason: `model: ${typeof r.why === 'string' ? r.why : ok ? 'worth a video' : 'no video needed'}` };
  } catch {
    return null;
  }
}

/**
 * Drops results that do not share a real word with what was searched.
 *
 * YouTube always returns something — ask for an obscure topic and the page
 * fills with whatever is popular and loosely adjacent. An unrelated video is
 * worse than none.
 */
function relevant(hits: VideoHit[], query: string): VideoHit[] {
  const words = query
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w) && !/^(?:explained|tutorial|official|video|guide|beginners?|full|how)$/.test(w));
  if (!words.length) return hits;
  return hits.filter((h) => {
    const title = h.title.toLowerCase();
    return words.some((w) => title.includes(w));
  });
}

/* ─── CACHE ───────────────────────────────────────────────────────────── */

/**
 * The same question asked twice should not cost two page loads.
 *
 * Small and in-memory: this is a suggestion rail, not a search engine, and a
 * process restart losing it is fine. Fifteen minutes is long enough to cover
 * a user re-reading a thread and short enough that a day-old answer never
 * shows yesterday's uploads as new.
 */
const TTL_MS = 15 * 60_000;
const MAX_ENTRIES = 80;
const cache = new Map<string, { at: number; value: VideoSuggestion }>();

function cached(key: string): VideoSuggestion | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > TTL_MS) { cache.delete(key); return null; }
  return hit.value;
}

function remember(key: string, value: VideoSuggestion) {
  if (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, { at: Date.now(), value });
}

/**
 * The one call the route makes: decide, search, and cache.
 *
 * A failed search returns `suggestable: false` rather than throwing. The rail
 * is an extra; it must never turn into an error the user has to read.
 */
export async function suggestVideos(
  message: string,
  limit = 4,
  /** Earlier user messages, oldest first. Used only when `message` cannot
      stand on its own — see conversationTopic. */
  prior: string[] = [],
): Promise<VideoSuggestion> {
  /* Resolve what the conversation is about FIRST, then judge that. Judging
     the raw follow-up would reject "i want them in order" as topicless and
     the rail would vanish mid-conversation — or, worse, accept it and search
     for the pronoun. */
  /* ...but a short instruction must not borrow the topic of the question
     before it. "play it" after a question about a song is the user acting on
     the answer, and the rail would be offering what they just asked to have
     played. */
  if (isTaskRequest(message) && !ASKS_FOR_SUGGESTIONS.test(message)) {
    return { suggestable: false, query: '', reason: 'a task for this computer, not a question', videos: [] };
  }

  const subject = conversationTopic(message, prior);

  /* The rules veto first: they are instant and right about what is NOT a
     video question. "No signal" is not a veto — it is the rules not knowing,
     which is exactly what the model is asked next. */
  const rules = videoWorthOffering(subject);
  const noSignal = !rules.ok && rules.reason === 'no signal that a video would help';
  if (!rules.ok && !noSignal) {
    return { suggestable: false, query: '', reason: rules.reason, videos: [] };
  }

  /* Cached by subject, so the model is asked once per question, not per render. */
  const key = `${subject.toLowerCase()}::${limit}`;
  const hit = cached(key);
  if (hit) return hit;

  const judged = await judgeWithModel(subject);
  const verdict = judged ?? (noSignal ? rules : { ok: true, reason: rules.reason, query: searchQueryFor(subject) });
  const query = judged ? judged.query : searchQueryFor(subject);
  if (!verdict.ok || !query) {
    const value: VideoSuggestion = { suggestable: false, query: '', reason: verdict.reason, videos: [] };
    if (judged) remember(key, value);
    return value;
  }

  try {
    /* A few extra, because the relevance check below may drop some. */
    const videos = relevant(await searchYouTube(query, limit + 3), query).slice(0, limit);
    const value: VideoSuggestion = {
      suggestable: videos.length > 0,
      query,
      reason: videos.length ? verdict.reason : 'no results',
      videos,
    };
    remember(key, value);
    return value;
  } catch (e) {
    /* Not cached: a network blip should not suppress the rail for 15 minutes. */
    return {
      suggestable: false,
      query,
      reason: (e as Error).message,
      videos: [],
    };
  }
}
