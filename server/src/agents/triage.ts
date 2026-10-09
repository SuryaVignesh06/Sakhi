/**
 * What kind of turn is this?
 *
 * Two questions, asked before any model call, because the answer decides how
 * much machinery a turn is allowed to spend:
 *
 *   isSmallTalk      — "hi". Nothing to research, nothing to plan, nothing to
 *                      run. Answer it and stop.
 *   isConversational — a question answerable from what the model knows. No
 *                      planning round-trip, but tools stay within reach.
 *
 * Both live here rather than in the caller because two files ask: the Planner
 * decides whether to go and read the web, and the Supervisor decides whether
 * to spend a planning call. When those two disagreed, the Planner stapled
 * retrieved web context onto "hi" and the Supervisor — seeing a 900-character
 * message full of URLs — concluded it needed a plan.
 */

/* ── Small talk ───────────────────────────────────────────────────────
   Deliberately tight. A false positive here denies a real request its tools,
   which is a much worse failure than a greeting paying for one extra call. So
   this matches only when EVERY word is a pleasantry, or the whole message is
   one of the fixed phrases below. */

/** Words that cannot appear in a request to do something. */
const PLEASANTRY_WORDS = new Set([
  // greetings
  'hi', 'hii', 'hiii', 'hey', 'heyy', 'heya', 'hello', 'helo', 'hiya', 'yo',
  'sup', 'howdy', 'hola', 'namaste', 'greetings', 'morning', 'afternoon',
  'evening', 'goodmorning', 'goodevening',
  // farewells
  'bye', 'byee', 'goodbye', 'cya', 'later', 'goodnight', 'night',
  // thanks
  'thanks', 'thank', 'thankyou', 'thx', 'tysm', 'ty', 'appreciate', 'appreciated',
  // acknowledgement
  'ok', 'okay', 'okey', 'k', 'kk', 'cool', 'nice', 'great', 'awesome', 'perfect',
  'sure', 'alright', 'right', 'fine', 'good', 'gotcha', 'noted', 'understood',
  'yes', 'yeah', 'yep', 'yup', 'no', 'nope', 'nah', 'maybe',
  // apology / politeness
  'sorry', 'please', 'welcome', 'congrats', 'congratulations', 'lol', 'haha',
  // filler that can join any of the above
  'a', 'and', 'so', 'much', 'very', 'you', 'u', 'im', 'me', 'my', 'friend',
  'there', 'again', 'then', 'well', 'too', 'buddy', 'mate', 'bro',
  'lot', 'lots', 'ton', 'tons', 'bunch',
  // the assistant's own name, since people address it
  'sakhi', 'eva', 'assistant',
]);

/** Whole messages that are small talk despite containing ordinary words. */
const PLEASANTRY_PHRASES: RegExp[] = [
  /^how (?:are|r) (?:you|u|ya|things)(?: doing| going)?$/,
  /^how(?:'?s| is| has) (?:it going|your day|life|everything|things)(?: (?:been|going))?$/,
  /^what(?:'?s| is) up$/,
  /^whats up$/,
  /^(?:what(?:'?s| is) your name|who are you|what are you)$/,
  /^what can you do(?: for me)?$/,
  /^(?:are you (?:there|awake|online|ready)|you there)$/,
  /^(?:good )?(?:morning|afternoon|evening|night)(?: sakhi)?$/,
  /^(?:nice to meet you|pleasure to meet you)$/,
  /^(?:i(?:'?m| am) (?:good|fine|ok|okay|well))$/,
  /^(?:no (?:worries|problem|thanks)|np|nvm|never ?mind)$/,
  /^(?:sounds good|got it|makes sense|fair enough|will do)$/,
  /^(?:test|testing|ping|hello world)$/,
];

/** Lowercase, strip punctuation and emoji, collapse whitespace. */
function normalise(message: string): string {
  return message
    .toLowerCase()
    /* Keep apostrophes: "what's up" is a phrase above. Everything else that
       is not a letter, digit or space goes, emoji included. */
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * True when the message is a greeting, a thank-you, or an acknowledgement.
 *
 * These need no research, no retrieval, no planning and no tools. Saying "hi"
 * used to run a DuckDuckGo search for "hi", fetch five result pages, embed
 * them, and then buy a planning round-trip to decide who should say hello.
 */
export function isSmallTalk(message: string): boolean {
  const m = normalise(message);
  if (!m) return true;

  const words = m.split(' ');
  /* Longer than this and it is saying something, whatever the vocabulary. */
  if (words.length > 8) return false;

  if (PLEASANTRY_PHRASES.some((re) => re.test(m))) return true;

  return words.every((w) => PLEASANTRY_WORDS.has(w));
}

/* ── Instant replies ──────────────────────────────────────────────────
   A greeting answered by a model still pays for a connectivity probe, a
   provider resolve, a memory load and a cold round trip — seconds at best,
   and on a local model that is still loading, minutes. None of it changes
   what "hi" should get back. These are answered on the spot.

   Acknowledgements ("ok", "yes", "no") are left out on purpose: they are
   often the answer to a question Sakhi just asked, and that has to reach the
   code that is waiting for it. */

const GREETING_WORDS = ['hi', 'hii', 'hiii', 'hey', 'heyy', 'heya', 'hello', 'helo', 'hiya', 'yo', 'sup', 'howdy', 'hola', 'namaste', 'greetings'];
const THANKS_WORDS = ['thanks', 'thank', 'thankyou', 'thx', 'tysm', 'ty', 'appreciate', 'appreciated'];
const FAREWELL_WORDS = ['bye', 'byee', 'goodbye', 'cya', 'goodnight', 'night'];

const pick = (options: string[]) => options[Math.floor(Math.random() * options.length)];

/**
 * A reply for pure small talk that needs no model at all, or null.
 *
 * Only ever answers what `isSmallTalk` already accepts, so it cannot swallow
 * a request.
 */
export function quickReply(message: string): string | null {
  if (!isSmallTalk(message)) return null;
  const m = normalise(message);
  if (!m) return null;
  const words = new Set(m.split(' '));
  const has = (list: string[]) => list.some((w) => words.has(w));

  if (/^how (?:are|r) (?:you|u|ya)|^how(?:'?s| is| has) (?:it going|your day|life|everything|things)|^what'?s up$|^what is up$/.test(m)) {
    return pick(["Doing great, boss, thanks for asking. How about you — what's on your mind today?", "All good here, boss. What are we working on today?"]);
  }
  if (/^(?:what(?:'?s| is) your name|who are you|what are you)$/.test(m)) {
    return "I'm Sakhi, boss — your personal assistant, running right here on your computer. I can answer questions, research the web, open and control apps and your browser, manage your files, notes and calendar, and do scheduled tasks for you even when you're away.";
  }
  if (/^what can you do(?: for me)?$/.test(m)) {
    return 'Quite a lot. I can answer questions and research the web, open apps and websites and work inside them, play music and videos, organise your files, keep notes, tasks and your calendar, and do things at a set time — like "tomorrow at 9am register me for the hackathon" — even if you\'re away. What would you like to do?';
  }
  if (has(THANKS_WORDS)) return pick(['Anytime, boss.', 'Happy to help, boss. Anything else?', "You're welcome, boss."]);
  if (has(FAREWELL_WORDS)) {
    return words.has('night') || words.has('goodnight') ? "Good night, boss. I'll be right here." : "Bye, boss. Call me when you need me.";
  }
  const part = m.match(/\b(morning|afternoon|evening)\b/)?.[1];
  if (part) return `Good ${part}, boss! What's on your mind today?`;
  if (/^(?:test|testing|ping)$/.test(m)) return "I'm here and working, boss.";
  if (has(GREETING_WORDS)) return pick(["Hey boss! What's on your mind today?", 'Hi boss, what can I do for you?', 'Hello boss! What are we doing today?']);
  return null;
}

/* ── Conversation ─────────────────────────────────────────────────────
   The broader case: no imperative, no app or system noun, short. Anything
   else goes to the planner, because guessing from keywords is what the old
   router did and it could not tell "open the pod bay doors" from "how do I
   open a JAR". */

const ACTION_HINT =
  /\b(open|launch|start|run|play|search|find|look up|browse|go to|create|make|write|add|delete|remove|move|rename|fix|update|change|edit|install|send|post|commit|push|schedule|book|remind|check|read|list|show me|organise|organize|clean|sort|download|upload|close|click|type)\b/i;

const SUBJECT_HINT =
  /\b(file|files|folder|browser|chrome|tab|app|vs ?code|terminal|clipboard|repo|repository|git|github|notion|issue|pr|pull request|task|tasks|calendar|event|meeting|email|note|notes|project|screen|window|disk|battery|memory|song|music|video|youtube|website|page|url|http)\b/i;

/**
 * True when the message can be answered from knowledge, with no plan.
 *
 * Must be given what the user actually typed. Passing the retrieved-context
 * wrapper instead is the bug this module was extracted to prevent: the
 * augmented message is long and full of URLs, so it fails every check here and
 * every greeting bought a planning call.
 */
export function isConversational(message: string): boolean {
  const m = message.trim();
  if (m.length > 180) return false;
  if (ACTION_HINT.test(m) || SUBJECT_HINT.test(m)) return false;
  return true;
}

/* ── Task or question ──────────────────────────────────────────────────
   "Open youtube and play the paradise song" is an instruction to this
   computer. "What is the paradise movie about" is a question. The first wants
   the thing done and nothing else on screen; the second can be answered with
   text, and a video beside it may help. Everything that decorates an answer —
   the video rail most of all — asks this first. */

/** How people soften an instruction. Stripped before the verb is read. */
const SOFTENERS =
  /^(?:(?:hey|hi|ok|okay|yo|so)[,\s]+)?(?:sakhi[,\s]+)?(?:(?:please|pls|kindly|now|just|quickly|also|then|go ahead and|can you|could you|would you|will you|can u|could u|i want you to|i need you to|i'd like you to|i would like you to)[,\s]+)*/i;

/** The verbs that make a sentence something to DO on this machine. */
const TASK_OPENER =
  /^(?:open|launch|start|run|execute|play|put on|listen to|stream|watch|close|quit|exit|kill|stop|pause|resume|mute|unmute|skip|type|enter|fill|write (?:in|into|on|it)|click|press|scroll|switch to|focus|minimi[sz]e|maximi[sz]e|take (?:a )?screen ?shot|screen ?shot|copy|paste|cut|delete|remove|rename|move|save|download|upload|install|uninstall|restart|reboot|shut ?down|sleep|lock|unlock|search(?: for)?|google|look up|find (?:my|the|all|a file|files)|locate|organi[sz]e|clean(?: up)?|tidy(?: up)?|sort (?:my|the|out)|arrange|declutter|analy[sz]e (?:my|the|all|this|these)|scan|check my|show me my|list my|set|turn (?:on|off|up|down)|enable|disable|connect|disconnect|send|email|message|call|remind|schedule|add|create|make (?:a|an|new) (?:note|task|file|folder|document|reminder|event)|go to|navigate|visit|browse|increase|decrease|raise|lower|undo)\b/i;

/** The message with its politeness removed — "can you please open x" → "open x". */
export function stripSofteners(message: string): string {
  return message.trim().replace(SOFTENERS, '').trim();
}

/**
 * True when the user is telling the computer to do something, rather than
 * asking something.
 *
 * Deliberately about the SHAPE of the sentence, not its topic: "play the
 * paradise song" and "who composed the paradise song" share every noun and
 * differ only in the verb that opens them.
 */
export function isTaskRequest(message: string): boolean {
  const m = stripSofteners(message);
  if (!m) return false;
  return TASK_OPENER.test(m);
}

/* ── Fresh sources ────────────────────────────────────────────────────
   Whether this turn should go and READ THE LIVE WEB before answering.

   Distinct from local retrieval, which is a MiniLM embedding and a vector
   search over pages already stored — a few milliseconds, worth doing on any
   question. This gate is about `runAgenticCrawl`: a DuckDuckGo search plus up
   to five page fetches, extraction and embedding, all before the model is
   asked anything. Measured at 5 pages and ~35 seconds.

   That crawl used to run on every online question that was not an action —
   which turned out to be exactly backwards. A genuine research request
   ("latest news about AI regulation") is caught by the router and sent to the
   Research agent, which does its own searching, so the pre-crawl is skipped.
   What was left paying for it was "explain what a closure is in javascript":
   forty seconds of fetching pages to answer a question the model knows cold.

   So the crawl now has to be earned. The markers below are the ones that mean
   an answer from training data would be stale or unfounded. */

/** The answer changes with time. */
const RECENCY =
  /\b(latest|newest|recent|recently|current|currently|today|tonight|yesterday|tomorrow|this (?:week|month|year|morning)|last (?:week|month|year|night)|right now|as of|up to date|updated|nowadays|these days|so far|till (?:now|date|today)|until now|up (?:un)?til now|to date|20[2-9]\d)\b/i;

/** The answer is a fact about the world that moves. */
const VOLATILE =
  /\b(news|headline|price|cost|stock|share price|market|weather|forecast|score|result|standings|fixture|schedule|release|released|launch|launched|version|changelog|update|deadline|election|who won|winner|available|in stock|status|outage|trending|viral|review|reviews|box[- ]office|grossed|net worth|ott|imdb|rating|ratings)\b/i;

/* "Paradise movie total collection" — the words are ordinary on their own
   ("garbage collection", "cast a spell"), so they count only beside a noun
   that makes them a fact about a film, a show or a business. */
const WORLD_THING = /\b(movie|film|cinema|series|show|web ?series|album|song|actor|actress|director|team|match|player|company|startup|brand)\b/i;
const WORLD_FACT = /\b(collections?|gross|earnings?|revenue|budget|profit|cast|crew|verdict|hit or flop|hit|flop|release date|ott|streaming|valuation|funding|ceo|founder)\b/i;

/** The user is explicitly asking for research, or pointing at a source. */
const WANTS_SOURCES =
  /\b(research|look (?:it |this )?up|find out|dig into|deep dive|sources?|citation|cite|according to|reference|link to|read (?:this|the) (?:page|article|post)|https?:\/\/|www\.)\b/i;

/** "Get me all the details about X" — a request for facts about a named thing. */
const WANTS_DETAILS =
  /\b(?:details?|deteils?|info|information|facts|stats|statistics|everything|all about)\s+(?:like\s+)?(?:about|on|of|regarding|for)\b/i;

/**
 * True when answering well needs pages fetched from the live web right now.
 *
 * Conservative in the direction that matters: a missed crawl costs a possibly
 * dated answer, so anything that even hints at currency triggers one. What it
 * excludes is the large class of questions — definitions, explanations,
 * how-does-X-work, code, maths, opinion — where the web adds latency and
 * nothing else.
 */
export function needsFreshSources(message: string): boolean {
  const m = message.trim();
  if (!m || isSmallTalk(m)) return false;
  return (
    RECENCY.test(m) || VOLATILE.test(m) || WANTS_SOURCES.test(m) || WANTS_DETAILS.test(m) ||
    (WORLD_THING.test(m) && WORLD_FACT.test(m))
  );
}

/* ── Punts ────────────────────────────────────────────────────────────
   A model that answers a factual question with "what kind of details? where
   should I look? please specify" — or "I don't have real-time access" — has
   not answered. On a model that cannot call tools that is the ONLY thing it
   can say, because it has no way to go and look. The planner reads the reply
   with this and, on a punt, does the looking itself and asks again. */

const PUNT: RegExp[] = [
  /\bplease (?:specify|clarify|be more specific|provide more (?:details|information|context))\b/i,
  /\b(?:could|can) you (?:please )?(?:specify|clarify|be more specific|provide more (?:details|context))\b/i,
  /\bwhat (?:kind|type|sort) of (?:details|information|info)\b/i,
  /\bwhere (?:are|would) you (?:looking|like me) to (?:find|look|search)\b/i,
  /\b(?:i|I) (?:don'?t|do not|can'?t|cannot|am unable to|am not able to) (?:have )?(?:access(?: to)?|browse|search|look up|retrieve|provide) (?:the )?(?:real[- ]time|live|current|up[- ]to[- ]date|the internet|the web|recent)\b/i,
  /\bmy (?:knowledge|training)(?: data)? (?:cut-?off|only goes|is limited|ends)\b/i,
  /\bas of my (?:last )?(?:knowledge|training)(?: update| cut-?off)?\b/i,
  /\b(?:i recommend|you (?:can|could|should|may want to)) (?:check(?:ing)?|visit(?:ing)?|look(?:ing)? (?:at|up)) (?:reliable |official )?(?:sources|websites|sites|imdb|wikipedia|box office)\b/i,
];

/** True when a reply dodges the question instead of answering it. */
export function isPunt(reply: string): boolean {
  const t = reply.trim();
  if (!t || t.length > 1200) return false;
  return PUNT.some((re) => re.test(t));
}

export const _internals = { normalise, PLEASANTRY_WORDS, PLEASANTRY_PHRASES };
