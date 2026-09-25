import { preferredDomains, type Sector } from './sources.js';

/**
 * Query understanding and research planning (§29–§31, §68).
 *
 * Done without a model call, on purpose. Every research turn used to wait on
 * the network before the model was asked anything; spending another model
 * round trip here to classify the question would buy a slightly better label
 * for several seconds of latency. The patterns below are shallow, but what
 * they decide is only which searches to run in parallel — a wrong guess costs
 * one weak query among five, not a wrong answer.
 */

export type Intent =
  | 'comparison' | 'legal' | 'numeric' | 'news' | 'howto' | 'definition'
  | 'product' | 'academic' | 'troubleshooting' | 'general'
  /** "Should I…", "which market to invest in": a choice the user has to make. */
  | 'decision';

export interface SubQuestion {
  id: string;
  question: string;
  /** The words evidence must mention to count towards this sub-question. */
  terms: string[];
  /** Which class of source should answer it (§30). */
  evidence: string;
}

export interface ResearchPlan {
  original: string;
  /** The question with conversational wrapping removed. */
  core: string;
  intent: Intent;
  sectors: Sector[];
  jurisdiction: string | null;
  timeRange: { recent: boolean; year: number | null; label: string };
  version: string | null;
  entities: string[];
  subQuestions: SubQuestion[];
  /** Search strings, run in parallel. */
  queries: { q: string; purpose: string }[];
  /** Domains searched directly with `site:` because they are primary here. */
  siteTargets: string[];
  /** "Latest / trending / hot / today" — answered from live headline feeds. */
  trending: boolean;
  /** The subject with the time and trend words taken out ("tech"). */
  topic: string;
}

const TRENDING = /\b(hot|trending|top stories|headlines?|latest|today'?s?|tonight|this week|happening|what'?s new|breaking|buzz|going on)\b/i;
const TREND_WORDS = /\b(hot|trending|top|stories|story|headlines?|latest|today'?s?|tonight|this|week|happening|what'?s|whats|new|news|breaking|buzz|going|on|now|current|currently|recent|recently|topics?|updates?|in|the|right|are|is|what|tell|me|about|give|show|list|some)\b/gi;

const SECTOR_RULES: [Sector, RegExp][] = [
  ['law', /\b(law|legal|act|section|statute|regulation|rules?|court|judg(e)?ment|supreme court|high court|compliance|gdpr|dpdp|privacy law|contract|liability|ipc|bns|crpc|constitution|article \d+|legislation|bill|lawsuit|litigation|licen[cs]e)\b/i],
  ['tech', /\b(tech|technology|technologies|ai|artificial intelligence|gadgets?|smartphones?|chips?|semiconductors?|api|sdk|library|framework|react|vue|angular|node|python|javascript|typescript|rust|golang|java|kotlin|swift|docker|kubernetes|database|sql|postgres|mongodb|redis|webrtc|websocket|http|protocol|browser|electron|vite|next\.?js|llm|model|gpu|cuda|linux|windows|android|ios|compiler|git|npm|pip|version|release|deprecat|bug|error|stack trace|code|programming|software|cloud|aws|azure|gcp)\b/i],
  ['security', /\b(cve-\d{4}-\d+|vulnerabilit|exploit|malware|ransomware|phishing|breach|zero[- ]day|patch|owasp|xss|csrf|sql injection|threat|attack|security advisory)\b/i],
  ['academic', /\b(study|studies|paper|papers|research|journal|peer[- ]review|meta-analysis|systematic review|literature|thesis|citation|doi|arxiv|preprint|evidence)\b/i],
  ['education', /\b(syllabus|exam|course|lecture|teach me|learn|study plan|semester|cbse|ncert|jee|neet|gate|upsc|university|college|notes|revision)\b/i],
  ['health', /\b(health|disease|symptom|treatment|drug|medicine|medication|dose|dosage|vaccine|clinical|patient|diagnos|therapy|cancer|diabetes|covid|virus|infection|nutrition|diet|dieting|mental health|side effects?|weight loss|fasting|obesity|exercise|workout|sleep|supplements?|vitamins?|pregnan\w*|blood pressure|cholesterol|allergy|injury)\b/i],
  ['finance', /\b(stock|share price|market cap|revenue|profit|earnings|ipo|mutual fund|interest rate|inflation|gdp|repo rate|tax|gst|income tax|crypto|bitcoin|bond|loan|emi|bank|rbi|sebi|sec filing|10-k|annual report|valuation)\b/i],
  ['government', /\b(government|ministry|scheme|policy|census|statistics|parliament|election|minister|budget|yojana|public data|official data)\b/i],
  ['science', /\b(physics|chemistry|biology|astronomy|space|nasa|isro|planet|quantum|particle|genome|species|experiment|telescope|mission)\b/i],
  ['standards', /\b(iso \d+|iec|ieee \d+|rfc ?\d+|standard|specification|spec)\b/i],
  ['climate', /\b(climate|emissions|carbon|global warming|temperature rise|ipcc|pollution|air quality|aqi)\b/i],
  ['energy', /\b(energy|solar|wind power|electricity|oil price|crude|renewable|grid|battery storage|nuclear power)\b/i],
  ['agriculture', /\b(crop|farming|agricultur|fertili[sz]er|msp|harvest|mandi|irrigation|seed)\b/i],
  ['patents', /\b(patent|trademark|copyright|intellectual property|wipo|uspto)\b/i],
  ['transport', /\b(flight|airline|aviation|dgca|faa|railway|train|metro|traffic|vehicle safety|crash test|ev\b|electric vehicle)\b/i],
  ['sports', /\b(cricket|football|soccer|ipl|world cup|olympics|nba|nfl|f1|formula 1|tennis|match|score|tournament|league|player|team)\b/i],
  ['history', /\b(history|historical|ancient|medieval|empire|dynasty|war of|revolution|century|archive)\b/i],
  ['products', /\b(best|buy|price of|under \d+|review|vs\.?|laptop|phone|smartphone|headphones|camera|tv|specs|specifications)\b/i],
  ['business', /\b(company|startup|funding|acquisition|merger|ceo|founder|competitor|market share|business model)\b/i],
  ['news', /\b(news|latest|today|yesterday|this week|breaking|announced|headline|update)\b/i],
];

const JURISDICTIONS: [string, RegExp][] = [
  ['IN', /\b(india|indian|bharat|delhi|mumbai|bengaluru|bangalore|chennai|hyderabad|kolkata|rbi|sebi|gst|dpdp|ipc|bns|crpc|cbse|ncert|upi|aadhaar|lok sabha|rajya sabha)\b/i],
  ['US', /\b(united states|usa|u\.s\.|american|federal|congress|scotus|ftc|sec\b|irs|california|new york|texas)\b/i],
  ['UK', /\b(united kingdom|uk|britain|british|england|scotland|wales|hmrc|ofcom)\b/i],
  ['EU', /\b(european union|eu\b|gdpr|eu ai act|european commission|brussels)\b/i],
];

const FILLER =
  /^(?:(?:hey|hi|ok|okay)\s+)?(?:sakhi[,\s]+)?(?:(?:can|could|would|will) you\s+|please\s+|pls\s+|i want (?:you )?to\s+|i need (?:you )?to\s+|help me\s+)*(?:do (?:a |some )?(?:deep |proper )?research (?:on|about|into)\s+|research(?: on| about| into)?\s+|look (?:up|into)\s+|find out(?: about)?\s+|tell me(?: about)?\s+|explain\s+|search(?: for| the web for)?\s+|dig into\s+|deep dive (?:on|into)\s+|what(?:'s| is) the latest (?:on|about)\s+)?/i;

const STOP = new Set(
  ('a an the and or of to in on for with about into from by at as is are was were be been being it its this that these those what which who whom whose ' +
   'how why when where do does did can could should would will shall may might must i me my we our you your they them their he she his her ' +
   'please tell explain research find out look up latest current today now recent give show list compare between versus vs than more most best ' +
   'any some all each every there here also just only very really much many get got make made use using used')
    .split(' ')
);

export function termsOf(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9][a-z0-9.+#-]*[a-z0-9+#]|[a-z0-9]/g) ?? [])
    .filter((w) => w.length > 1 && !STOP.has(w))
    .filter((w, i, a) => a.indexOf(w) === i);
}

/**
 * The question as search keywords: "What does India's DPDP Act require for
 * consent" → "India DPDP Act require consent". Engines other than a
 * full-text-QA one match words, and on Bing the question words alone
 * returned dictionary definitions of "require".
 */
export function keywordsOf(core: string): string {
  const words = core.replace(/['’]s\b/g, '').split(/\s+/);
  const kept = words.filter((w) => {
    const bare = w.toLowerCase().replace(/[^a-z0-9.+#-]/g, '');
    return bare && !STOP.has(bare);
  });
  return (kept.length >= 2 ? kept : words).join(' ').replace(/[?,;:!]+/g, '').trim();
}

function cleanCore(q: string): string {
  let s = q.trim().replace(/\s+/g, ' ');
  for (let i = 0; i < 3; i++) {
    const next = s.replace(FILLER, '').trim();
    if (next === s) break;
    s = next;
  }
  s = s.replace(/[?.!]+$/, '').trim();
  return s || q.trim();
}

/** "React 19", "Python 3.12", "v2.4.1" — kept so answers stay version-matched (§73). */
function versionOf(q: string): string | null {
  const m = q.match(/\b([A-Za-z][\w.+#-]{1,20})\s+v?(\d+(?:\.\d+){0,3})\b/);
  if (m && !/^(in|of|for|by|top|under|over|after|before|since|year|the|and|than|page|chapter|section|article|rule|class)$/i.test(m[1]) && !/^(19|20)\d{2}$/.test(m[2])) {
    return `${m[1]} ${m[2]}`;
  }
  const v = q.match(/\bv(\d+(?:\.\d+){1,3})\b/i);
  return v ? `v${v[1]}` : null;
}

/** Capitalised runs and quoted strings — the names the answer is about. */
function entitiesOf(q: string): string[] {
  const out = new Set<string>();
  for (const m of q.matchAll(/"([^"]{2,60})"|'([^']{2,60})'/g)) out.add((m[1] ?? m[2]).trim());
  for (const m of q.matchAll(/\b([A-Z][\w.&+-]*(?:\s+[A-Z][\w.&+-]*){0,3})\b/g)) {
    const e = m[1].trim();
    if (e.length > 1 && !/^(I|What|How|Why|When|Where|Which|Who|Is|Are|Can|Could|Should|Please|Tell|Explain|Research|Compare|The|A|An|Do|Does)$/.test(e)) out.add(e);
  }
  return [...out].slice(0, 6);
}

/** The user is asking what to do, not what is true. */
const DECISION =
  /\b(should i|shall i|do i need to|is it (?:a )?good (?:time|idea)|worth (?:it|buying|investing)|where (?:should i |to )?invest|(?:which|what) .{0,40}(?:invest|buy|choose|pick|avoid)|recommend(?:ed|ation)?|best .{0,25}(?:to buy|to invest|investment|to pick)|not to invest|avoid)\b/i;

function intentOf(q: string, sectors: Sector[]): Intent {
  if (DECISION.test(q)) return 'decision';
  if (/\b(vs\.?|versus|compare|comparison|difference between|better than|or\b.*\bwhich)\b/i.test(q)) return 'comparison';
  if (/\b(error|exception|not working|fails?|failing|crash(es|ing)?|fix|issue|bug|broken|traceback)\b/i.test(q)) return 'troubleshooting';
  if (sectors.includes('law')) return 'legal';
  if (/\b(how many|how much|price|cost|revenue|growth|rate|percentage|statistics|number of|gdp|population|market size|cagr)\b/i.test(q)) return 'numeric';
  if (/\b(news|latest|today|this week|announced|breaking|happened|update on)\b/i.test(q)) return 'news';
  if (/\b(how (?:do|to|can)|steps to|guide|tutorial|set ?up|install|configure)\b/i.test(q)) return 'howto';
  if (/\b(best|top \d+|recommend|should i buy|review|under ₹?\$?\d+)\b/i.test(q)) return 'product';
  if (sectors.includes('academic') || sectors.includes('health')) return 'academic';
  if (/^(what|who) (is|are|was|were)\b|\bdefin(e|ition)\b|\bmeaning of\b/i.test(q)) return 'definition';
  return 'general';
}

/** The two sides of "A vs B" / "compare A and B". */
function comparands(core: string): [string, string] | null {
  const vs = core.match(/^(?:compare\s+)?(.+?)\s+(?:vs\.?|versus|or|compared (?:to|with))\s+(.+?)(?:\s+for\s+.+)?$/i);
  if (vs) return [vs[1].trim(), vs[2].trim()];
  const and = core.match(/^(?:compare|difference between)\s+(.+?)\s+and\s+(.+?)(?:\s+for\s+.+)?$/i);
  if (and) return [and[1].trim(), and[2].trim()];
  return null;
}

let seq = 0;
const sq = (question: string, evidence: string): SubQuestion => ({
  id: `Q${++seq}`,
  question,
  terms: termsOf(question).slice(0, 6),
  evidence,
});

export function understand(question: string, opts: { deep: boolean; now?: Date } = { deep: false }): ResearchPlan {
  seq = 0;
  const now = opts.now ?? new Date();
  const core = cleanCore(question);

  const sectors = SECTOR_RULES.filter(([, re]) => re.test(question)).map(([s]) => s);
  if (!sectors.length) sectors.push('general');

  const jurisdiction = JURISDICTIONS.find(([, re]) => re.test(question))?.[0] ?? null;

  const yearM = question.match(/\b(19[5-9]\d|20[0-4]\d)\b/);
  const year = yearM ? Number(yearM[1]) : null;
  const recent =
    /\b(latest|current|currently|today|now|recent|recently|this (?:week|month|year)|new|newest|upcoming|as of)\b/i.test(question) ||
    (year !== null && year >= now.getFullYear());
  const timeRange = {
    recent,
    year,
    label: year ? String(year) : recent ? `as of ${now.toISOString().slice(0, 10)}` : 'any time',
  };

  const trending = TRENDING.test(question);
  const topic = core.replace(TREND_WORDS, ' ').replace(/[?.,!]/g, ' ').replace(/\s+/g, ' ').trim();
  if (trending && !sectors.includes('news')) sectors.push('news');
  let intent = intentOf(question, sectors);
  if (trending && (intent === 'general' || intent === 'definition' || intent === 'product')) intent = 'news';
  /* A money decision "right now" is answered from today's market: live
     prices (research/data.ts) and today's business headlines. */
  const financeDecision = intent === 'decision' && (sectors.includes('finance') || /\b(invest|market|stocks?|shares|portfolio|mutual funds?|sip)\b/i.test(question));
  if (financeDecision && !sectors.includes('finance')) sectors.push('finance');
  const version = versionOf(question);
  const entities = entitiesOf(question);
  const thisYear = now.getFullYear();

  const kw = keywordsOf(core);
  /* Sub-questions read as sentences about a subject, so a question-shaped
     core ("is fasting effective…") is reduced to its keywords there. */
  const subject = /^(?:is|are|does|do|can|should|will|was|were|how|what|why|when|which|who)\b/i.test(core) ? kw : core;
  const queries: { q: string; purpose: string }[] = [{ q: core, purpose: 'direct answer' }];
  if (kw.toLowerCase() !== core.toLowerCase()) queries.push({ q: kw, purpose: 'keyword search' });
  const subQuestions: SubQuestion[] = [];

  const pair = intent === 'comparison' ? comparands(core) : null;
  if (pair) {
    const [a, b] = pair;
    queries.push({ q: `${a} vs ${b} differences`, purpose: 'head-to-head comparison' });
    if (opts.deep) {
      queries.push({ q: `${a} official documentation overview`, purpose: `what ${a} is` });
      queries.push({ q: `${b} official documentation overview`, purpose: `what ${b} is` });
    }
    subQuestions.push(sq(`What is ${a} and how does it work?`, 'official documentation / specification'));
    subQuestions.push(sq(`What is ${b} and how does it work?`, 'official documentation / specification'));
    subQuestions.push(sq(`How do ${a} and ${b} differ in practice?`, 'independent comparison / benchmarks'));
  } else {
    switch (intent) {
      case 'decision': {
        const y = thisYear;
        const month = now.toLocaleString('en-US', { month: 'long' });
        if (financeDecision) {
          queries.push({ q: `${jurisdiction === 'US' ? 'US' : 'India'} stock market outlook ${month} ${y}`, purpose: 'current outlook' });
          queries.push({ q: `best performing sectors ${jurisdiction === 'US' ? 'US' : 'India'} ${month} ${y}`, purpose: 'sector strength' });
          queries.push({ q: `stock market risks to watch ${month} ${y}`, purpose: 'risks' });
          subQuestions.push(sq('How are the main markets performing right now?', 'live market data'));
          subQuestions.push(sq('Which sectors or assets are strong and which are weak?', 'market data / analysis'));
          subQuestions.push(sq('What risks or upcoming events could change this?', 'news / analysis'));
        } else {
          queries.push({ q: `${kw} pros and cons`, purpose: 'trade-offs' });
          queries.push({ q: `${kw} expert recommendation ${y}`, purpose: 'current advice' });
          subQuestions.push(sq(`What are the realistic options for ${subject}?`, 'reviews / analysis'));
          subQuestions.push(sq(`What are the trade-offs and risks for ${subject}?`, 'independent analysis'));
        }
        break;
      }
      case 'legal':
        queries.push({ q: `${kw} act section rules${jurisdiction === 'IN' ? ' India' : ''}`, purpose: 'primary legal text' });
        queries.push({ q: `${kw} latest amendment notification ${thisYear}`, purpose: 'current status / amendments' });
        subQuestions.push(sq(`Which law or rule governs ${subject}?`, 'statute / regulation'));
        subQuestions.push(sq(`What does it require or provide for ${subject}?`, 'statute text / official guidance'));
        subQuestions.push(sq(`Has ${subject} been amended or interpreted by courts recently?`, 'notifications / judgments'));
        break;
      case 'numeric':
        queries.push({ q: `${kw} official statistics data`, purpose: 'official figures' });
        if (timeRange.recent) queries.push({ q: `${kw} ${thisYear}`, purpose: 'latest figure' });
        subQuestions.push(sq(`What is the figure for ${subject}?`, 'official dataset / filing'));
        subQuestions.push(sq(`What period, unit and methodology apply to ${subject}?`, 'dataset metadata'));
        break;
      case 'news':
        queries.push({ q: `${kw} latest news ${thisYear}`, purpose: 'recent reporting' });
        if (trending) {
          /* "What's hot in tech today" has no event to confirm — it asks for
             the stories themselves, so the sub-questions ask for them. */
          subQuestions.push(sq(`What are the most reported recent developments in ${topic || 'the news'}?`, 'news headlines'));
          subQuestions.push(sq(`Which companies, products or events are behind the ${topic || 'top'} stories?`, 'news reports'));
        } else {
          queries.push({ q: `${kw} official statement announcement`, purpose: 'primary statement' });
          subQuestions.push(sq(`What happened regarding ${subject}?`, 'news reports'));
          subQuestions.push(sq(`What have the parties involved officially said about ${subject}?`, 'press release / official statement'));
        }
        break;
      case 'troubleshooting':
        queries.push({ q: `${kw} fix solution`, purpose: 'known fixes' });
        queries.push({ q: `${kw} github issue`, purpose: 'maintainer discussion' });
        subQuestions.push(sq(`What causes ${subject}?`, 'issue tracker / official docs'));
        subQuestions.push(sq(`How is ${subject} fixed?`, 'maintainer answer / changelog'));
        break;
      case 'howto':
        queries.push({ q: `${kw} official documentation`, purpose: 'official steps' });
        if (opts.deep) queries.push({ q: `${kw} step by step guide`, purpose: 'worked guide' });
        subQuestions.push(sq(`What are the steps to ${subject}?`, 'official documentation'));
        subQuestions.push(sq(`What are the requirements or pitfalls for ${subject}?`, 'docs / community'));
        break;
      case 'product':
        queries.push({ q: `${kw} review comparison ${thisYear}`, purpose: 'independent testing' });
        queries.push({ q: `${kw} specifications price`, purpose: 'specs and price' });
        subQuestions.push(sq(`Which options fit ${subject}?`, 'reviews / manufacturer specs'));
        subQuestions.push(sq(`What are the specs and prices for ${subject}?`, 'manufacturer / retailer, timestamped'));
        break;
      case 'academic':
        queries.push({ q: `${kw} systematic review meta-analysis`, purpose: 'strongest evidence' });
        queries.push({ q: `${kw} study results`, purpose: 'primary studies' });
        subQuestions.push(sq(`What does the strongest evidence say about ${subject}?`, 'systematic review / guideline'));
        subQuestions.push(sq(`What are the limitations or open questions on ${subject}?`, 'primary studies'));
        break;
      case 'definition':
        queries.push({ q: `${kw} explained`, purpose: 'explanation' });
        subQuestions.push(sq(`What is ${subject}?`, 'reference / official docs'));
        subQuestions.push(sq(`Why does ${subject} matter and how is it used?`, 'reference / examples'));
        break;
      default:
        if (timeRange.recent) queries.push({ q: `${kw} ${thisYear}`, purpose: 'current information' });
        queries.push({ q: `${kw} explained overview`, purpose: 'background' });
        subQuestions.push(sq(core.endsWith('?') ? core : `${subject}?`, 'best available sources'));
        subQuestions.push(sq(`What is the current state of ${subject}?`, 'recent authoritative sources'));
    }
  }

  if (version && sectors.includes('tech')) {
    queries.push({ q: `${version} release notes changelog`, purpose: 'version-specific behaviour' });
  }

  /* Primary sources by name. A search for "DPDP consent" on the open web
     returns law-firm blogs; the same search scoped to the Gazette returns
     the rules. Two targets for a quick pass, three for a deep one. */
  const siteTargets = sectors.includes('general') || sectors.every((s) => s === 'news' || s === 'products')
    ? []
    : preferredDomains(sectors, jurisdiction, opts.deep ? 3 : 2);
  for (const d of siteTargets) queries.push({ q: `site:${d} ${kw}`, purpose: `primary source (${d})` });

  const cap = opts.deep ? 8 : 5;
  const seen = new Set<string>();
  const unique = queries.filter((x) => {
    const k = x.q.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  /* Site-scoped queries are what bring primary sources in, so they are kept
     even when the cap bites — the generic reformulations go first. */
  const site = unique.filter((x) => x.q.startsWith('site:'));
  const open = unique.filter((x) => !x.q.startsWith('site:'));
  const openKeep = Math.max(2, cap - site.length);
  const finalQueries = [...open.slice(0, openKeep), ...site].slice(0, cap);

  return {
    original: question,
    core,
    intent,
    sectors,
    jurisdiction,
    timeRange,
    version,
    entities,
    subQuestions,
    queries: finalQueries,
    siteTargets,
    /* A money decision gets today's business headlines as well. */
    trending: trending || financeDecision,
    topic: financeDecision ? 'business' : topic,
  };
}
