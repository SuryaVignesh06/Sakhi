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
  /^(?:open|launch|start|run|execute|play|put on|listen to|stream|watch|close|quit|exit|kill|stop|pause|resume|mute|unmute|skip|type|write (?:in|into|on|it)|click|press|scroll|switch to|focus|minimi[sz]e|maximi[sz]e|take (?:a )?screen ?shot|screen ?shot|copy|paste|cut|delete|remove|rename|move|save|download|upload|install|uninstall|restart|reboot|shut ?down|sleep|lock|unlock|search(?: for)?|google|look up|find (?:my|the|all|a file|files)|locate|organi[sz]e|clean(?: up)?|tidy(?: up)?|sort (?:my|the|out)|arrange|declutter|analy[sz]e (?:my|the|all|this|these)|scan|check my|show me my|list my|set|turn (?:on|off|up|down)|enable|disable|connect|disconnect|send|email|message|call|remind|schedule|add|create|make (?:a|an|new) (?:note|task|file|folder|document|reminder|event)|go to|navigate|visit|browse|increase|decrease|raise|lower|undo)\b/i;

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
  /\b(latest|newest|recent|recently|current|currently|today|tonight|yesterday|tomorrow|this (?:week|month|year|morning)|last (?:week|month|year|night)|right now|as of|up to date|updated|nowadays|these days|so far|20[2-9]\d)\b/i;

/** The answer is a fact about the world that moves. */
const VOLATILE =
  /\b(news|headline|price|cost|stock|share price|market|weather|forecast|score|result|standings|fixture|schedule|release|released|launch|launched|version|changelog|update|deadline|election|who won|winner|available|in stock|status|outage|trending|viral|review)\b/i;

/** The user is explicitly asking for research, or pointing at a source. */
const WANTS_SOURCES =
  /\b(research|look (?:it |this )?up|find out|dig into|deep dive|sources?|citation|cite|according to|reference|link to|read (?:this|the) (?:page|article|post)|https?:\/\/|www\.)\b/i;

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
  return RECENCY.test(m) || VOLATILE.test(m) || WANTS_SOURCES.test(m);
}

export const _internals = { normalise, PLEASANTRY_WORDS, PLEASANTRY_PHRASES };
