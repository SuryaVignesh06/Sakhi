import crypto from 'node:crypto';
import { guardedFetch } from '../security/netGuard.js';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import { Readability } from '@mozilla/readability';
import { hub } from '../events/emitter.js';
import { searchWide as webSearch, type SearchHit } from '../tools/research.js';
import { FILES_ROOT } from '../tools/files.js';
import { termsOf, understand, type ResearchPlan } from './query.js';
import { datasetTable, marketSnapshot, wantsMarketData, type Dataset } from './data.js';
import {
  authorityLabel, hostOf, isAvoided, pageTypeOf, profileSource, PRIMARY_TYPES,
  type SourceProfile,
} from './sources.js';

/**
 * Sakhi's research engine.
 *
 * The old path was: one DuckDuckGo query → open the first N links → follow
 * ten outbound links from each (mostly navigation) → embed every chunk with a
 * local model → only then ask the model anything. It was slow because it did
 * the expensive work on the least relevant material, and weak because a
 * cookie banner and a primary statute arrived with equal standing.
 *
 * This follows the spec's loop instead (§90), on a fixed time budget:
 *
 *   understand → plan sub-questions → search every angle IN PARALLEL
 *   → rank candidates by relevance × authority × jurisdiction × freshness
 *   → read only the best, in parallel, with a reader fallback for blocked or
 *     JavaScript-only pages → pull the passages that actually answer
 *   → check independence (one press release ≠ five confirmations)
 *   → flag numeric conflicts → measure coverage per sub-question
 *   → hand the model an evidence brief with stable [S#] ids
 *
 * Everything is written to ~/Sakhi/Research/<id>/ as the research package
 * (§50), and embedding for long-term memory happens after the answer, never
 * in front of it.
 */

export type ResearchMode = 'quick' | 'deep';

export interface ResearchSource {
  id: string;
  url: string;
  title: string;
  domain: string;
  favicon: string;
  type: string;
  typeLabel: string;
  authority: number;
  primary: boolean;
  jurisdiction?: string;
  pageType: string;
  published?: string;
  retrieval: 'direct' | 'reader' | 'snippet' | 'headline' | 'failed';
  status?: number;
  error?: string;
  /** Set when this source repeats another's text (§44). */
  derivedFrom?: string;
  independence: 'independent' | 'derived' | 'unknown';
  score: number;
  priority: 'P0' | 'P1' | 'P2' | 'P3';
  foundBy: string[];
  chars: number;
}

export interface EvidenceItem {
  id: string;
  sourceId: string;
  text: string;
  score: number;
  supports: string[];
}

export interface Coverage {
  id: string;
  question: string;
  evidence: string;
  status: 'SUPPORTED' | 'PARTIALLY_SUPPORTED' | 'INSUFFICIENT_EVIDENCE' | 'CONFLICTED';
  sources: string[];
}

export interface Conflict {
  id: string;
  topic: string;
  values: { sourceId: string; value: string }[];
  possibleReasons: string[];
}

export interface ResearchPackage {
  schema: 'sakhi.research.v1';
  id: string;
  mode: ResearchMode;
  question: string;
  plan: Pick<ResearchPlan, 'core' | 'intent' | 'sectors' | 'jurisdiction' | 'timeRange' | 'version' | 'entities' | 'siteTargets' | 'trending' | 'topic'> & {
    queries: { q: string; purpose: string; hits: number }[];
  };
  sources: ResearchSource[];
  evidence: EvidenceItem[];
  coverage: Coverage[];
  conflicts: Conflict[];
  gaps: string[];
  /** Live numeric data (market prices…), rendered as tables by code. */
  datasets: Dataset[];
  manifest: {
    startedAt: string;
    completedAt: string;
    elapsedMs: number;
    candidates: number;
    selected: number;
    retrieved: number;
    failed: number;
    readerFallbacks: number;
    skipped: Record<string, number>;
    budgetMs: number;
    stoppedEarly: boolean;
  };
  dir?: string;
}

export interface ResearchOptions {
  mode?: ResearchMode;
  channel?: string;
  signal?: AbortSignal;
  /** A named step, for the planner's stage timeline. */
  stage?: (stage: 'Planning research' | 'Searching' | 'Reading sources' | 'Cross-checking', description?: string) => void;
  /** Percent + message, for a tool's progress bar. */
  progress?: (percent: number, message: string) => void;
  projectId?: string;
}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36';

const BUDGET: Record<ResearchMode, {
  totalMs: number; searchMs: number; fetchMs: number; sources: number; perDomain: number;
  passagesPerSource: number; passageChars: number; maxEvidence: number;
}> = {
  /* `sources` is a ceiling, not a target: reading goes on in waves while
     there is time and relevant sites left (see the reading loop). */
  quick: { totalMs: 15_000, searchMs: 5_000, fetchMs: 6_000, sources: 12, perDomain: 2, passagesPerSource: 2, passageChars: 650, maxEvidence: 14 },
  deep: { totalMs: 45_000, searchMs: 8_000, fetchMs: 9_000, sources: 24, perDomain: 3, passagesPerSource: 3, passageChars: 800, maxEvidence: 30 },
};

const favicon = (d: string) => `https://www.google.com/s2/favicons?domain=${d}&sz=64`;

/* ─── URL hygiene ───────────────────────────────────────────────────── */

function canonical(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|mc_|ref$|ref_src|igshid|si$|cmpid|ocid)/i.test(k)) u.searchParams.delete(k);
    }
    u.hostname = u.hostname.toLowerCase().replace(/^(?:m|amp)\./, '').replace(/\.m\./, '.');
    u.pathname = u.pathname.replace(/\/amp\/?$/, '/').replace(/\/+$/, '') || '/';
    return u.toString();
  } catch {
    return url;
  }
}

function isPublicHttp(url: string): boolean {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return false;
    return !/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[?::1\]?)/.test(u.hostname);
  } catch {
    return false;
  }
}

/* ─── Abort plumbing ────────────────────────────────────────────────── */

function anySignal(signals: (AbortSignal | undefined)[]): AbortSignal {
  const list = signals.filter(Boolean) as AbortSignal[];
  const any = (AbortSignal as any).any as ((s: AbortSignal[]) => AbortSignal) | undefined;
  if (any) return any(list);
  const c = new AbortController();
  for (const s of list) {
    if (s.aborted) { c.abort(); break; }
    s.addEventListener('abort', () => c.abort(), { once: true });
  }
  return c.signal;
}

function limitConcurrency<T>(n: number, jobs: (() => Promise<T>)[]): Promise<T>[] {
  let active = 0;
  const queue: (() => void)[] = [];
  const next = () => { active--; queue.shift()?.(); };
  return jobs.map((job) => new Promise<T>((resolve, reject) => {
    const run = () => { active++; job().then(resolve, reject).finally(next); };
    if (active < n) run(); else queue.push(run);
  }));
}

/* ─── Discovery ─────────────────────────────────────────────────────── */

interface Candidate {
  url: string;
  title: string;
  snippet: string;
  foundBy: string[];
  rank: number;
}

/** OpenAlex: scholarly works with abstracts, no key needed (§9.1). */
async function searchOpenAlex(q: string, signal: AbortSignal): Promise<SearchHit[]> {
  try {
    const r = await fetch(
      `https://api.openalex.org/works?search=${encodeURIComponent(q)}&per-page=5&sort=relevance_score:desc&filter=has_abstract:true`,
      { headers: { 'User-Agent': 'Sakhi-Research/1.0 (mailto:research@sakhi.local)' }, signal }
    );
    if (!r.ok) return [];
    const j: any = await r.json();
    return (j.results ?? []).map((w: any) => {
      const inv = w.abstract_inverted_index as Record<string, number[]> | undefined;
      let abstract = '';
      if (inv) {
        const words: string[] = [];
        for (const [word, pos] of Object.entries(inv)) for (const p of pos) words[p] = word;
        abstract = words.filter(Boolean).join(' ');
      }
      const url = w.primary_location?.landing_page_url || w.doi || w.id;
      return { title: `${w.title ?? 'Untitled'} (${w.publication_year ?? 'n.d.'})`, url, snippet: abstract.slice(0, 600) };
    }).filter((h: SearchHit) => h.url && /^https?:/.test(h.url));
  } catch {
    return [];
  }
}

/* ─── Live headlines ─────────────────────────────────────────────────
   "What's hot in tech today" is not answered by an article about trends; it
   is answered by today's stories. Google News (by topic and region) and the
   Hacker News front page give dated headlines from many publishers in one
   request each, with no page to fetch — fast, and independent by publisher. */

interface Headline {
  title: string;
  publisher: string;
  publisherUrl: string;
  link: string;
  published?: string;
  feed: 'Google News' | 'Hacker News';
}

const GN_TOPIC: [RegExp, string][] = [
  [/^(tech|technology|technologies|gadgets?|ai|artificial intelligence|tech news)$/i, 'TECHNOLOGY'],
  [/^(business|finance|markets?|economy|stock market)$/i, 'BUSINESS'],
  [/^science$/i, 'SCIENCE'],
  [/^health$/i, 'HEALTH'],
  [/^(sports?|cricket)$/i, 'SPORTS'],
  [/^(entertainment|movies|bollywood|cinema)$/i, 'ENTERTAINMENT'],
  [/^(world|international|global)$/i, 'WORLD'],
  [/^(india|national|nation)$/i, 'NATION'],
];

const xmlText = (s: string) =>
  s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, ' ').trim();

async function googleNews(topic: string, jurisdiction: string | null, signal: AbortSignal): Promise<Headline[]> {
  const loc = jurisdiction === 'US' ? 'hl=en-US&gl=US&ceid=US:en'
    : jurisdiction === 'UK' ? 'hl=en-GB&gl=GB&ceid=GB:en'
    : 'hl=en-IN&gl=IN&ceid=IN:en';
  const q = topic.trim();
  const section = GN_TOPIC.find(([re]) => re.test(q))?.[1];
  const url = !q ? `https://news.google.com/rss?${loc}`
    : section ? `https://news.google.com/rss/headlines/section/topic/${section}?${loc}`
    : `https://news.google.com/rss/search?q=${encodeURIComponent(`${q} when:3d`)}&${loc}`;
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/rss+xml,text/xml' }, signal });
    if (!r.ok) return [];
    const xml = await r.text();
    const out: Headline[] = [];
    for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
      const it = m[1];
      const source = it.match(/<source url="([^"]*)">([\s\S]*?)<\/source>/);
      const publisher = source ? xmlText(source[2]) : '';
      let title = xmlText(it.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '');
      if (publisher && title.endsWith(` - ${publisher}`)) title = title.slice(0, -(publisher.length + 3));
      const link = xmlText(it.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? '');
      const date = it.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1];
      if (!title || !link) continue;
      out.push({
        title, publisher: publisher || 'Google News', publisherUrl: source?.[1] ?? 'https://news.google.com',
        link, published: date ? new Date(date).toISOString() : undefined, feed: 'Google News',
      });
      if (out.length >= 14) break;
    }
    return out;
  } catch {
    return [];
  }
}

async function hackerNews(signal: AbortSignal): Promise<Headline[]> {
  try {
    const r = await fetch('https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=12', { signal });
    if (!r.ok) return [];
    const j: any = await r.json();
    return (j.hits ?? [])
      .filter((h: any) => h.title && h.url)
      .map((h: any): Headline => ({
        title: `${h.title}${h.points ? ` (${h.points} points on Hacker News)` : ''}`,
        publisher: hostOf(h.url).replace(/^www\./, ''),
        publisherUrl: h.url,
        link: h.url,
        published: h.created_at,
        feed: 'Hacker News',
      }));
  } catch {
    return [];
  }
}

/* ─── Retrieval ─────────────────────────────────────────────────────── */

interface Doc {
  title: string;
  text: string;
  published?: string;
  method: 'direct' | 'reader';
  status?: number;
  /** Links in the page body, with their text, for following up. */
  links?: { url: string; text: string }[];
}

const quietConsole = new VirtualConsole();

function readHtml(html: string, url: string): { title: string; text: string; published?: string; links: { url: string; text: string }[] } {
  /* Scripts are never run: JSDOM without `runScripts` only parses. The
     page is truncated first because Readability is O(nodes) and a 3 MB news
     front page is mostly markup we would throw away anyway. */
  const dom = new JSDOM(html.slice(0, 1_500_000), { url, virtualConsole: quietConsole });
  const doc = dom.window.document;

  const meta = (sel: string) => doc.querySelector(sel)?.getAttribute('content') ?? undefined;
  let published =
    meta('meta[property="article:published_time"]') ??
    meta('meta[name="article:published_time"]') ??
    meta('meta[property="og:updated_time"]') ??
    meta('meta[name="date"]') ??
    meta('meta[name="publish-date"]') ??
    meta('meta[itemprop="datePublished"]') ??
    doc.querySelector('time[datetime]')?.getAttribute('datetime') ??
    undefined;
  if (!published) {
    const ld = html.match(/"datePublished"\s*:\s*"([^"]+)"/) ?? html.match(/"dateModified"\s*:\s*"([^"]+)"/);
    if (ld) published = ld[1];
  }

  /* Links worth following: in the body, not the navigation, with enough
     text to judge what they are about. Collected before Readability, which
     rewrites the document. */
  const links: { url: string; text: string }[] = [];
  const seenHref = new Set<string>();
  for (const a of Array.from(doc.querySelectorAll('main a[href], article a[href], body a[href]')) as HTMLAnchorElement[]) {
    if (links.length >= 80) break;
    if (a.closest('nav, header, footer, aside, [role="navigation"], [class*="menu"], [class*="nav"], [class*="footer"]')) continue;
    const label = (a.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (label.length < 12 || label.length > 160) continue;
    let href: string;
    try { href = new URL(a.getAttribute('href') ?? '', url).toString(); } catch { continue; }
    if (!/^https?:/.test(href) || href.split('#')[0] === url.split('#')[0] || seenHref.has(href)) continue;
    seenHref.add(href);
    links.push({ url: href, text: label });
  }

  let title = doc.title ?? '';
  let text = '';
  try {
    const art = new Readability(doc, { charThreshold: 300 }).parse();
    if (art) {
      title = art.title || title;
      text = art.textContent ?? '';
    }
  } catch { /* fall through to raw text */ }
  if (text.trim().length < 400) {
    doc.querySelectorAll('script,style,noscript,nav,footer,header,aside,form,svg').forEach((n) => n.remove());
    text = doc.body?.textContent ?? '';
  }
  dom.window.close();

  return { title: title.trim(), text: normaliseText(text), published: published ? published.slice(0, 25) : undefined, links };
}

function normaliseText(t: string): string {
  return t
    .replace(/\r/g, '')
    .replace(/[ \t ]+/g, ' ')
    .replace(/\n\s*\n\s*(\n\s*)+/g, '\n\n')
    .split('\n')
    .map((l) => l.trim())
    .join('\n')
    .trim();
}

/**
 * A reader service for pages that refuse a plain fetch.
 *
 * Reuters, Bloomberg and most single-page apps answer a script-less GET with
 * 401/403 or an empty shell. r.jina.ai renders the page and returns its text,
 * and it reads PDFs too. Only public URLs are ever sent (isPublicHttp), and
 * the fallback is recorded per source so the dossier says which pages came
 * through it (§28).
 */
async function viaReader(url: string, signal: AbortSignal): Promise<Doc | null> {
  try {
    const r = await fetch(`https://r.jina.ai/${url}`, {
      /* An honest client name, not the browser UA: the reader sits behind
         Cloudflare, which challenges a "browser" that runs no JavaScript. */
      headers: { Accept: 'text/plain', 'X-Return-Format': 'text', 'User-Agent': 'Sakhi-Research/1.0' },
      signal,
    });
    if (!r.ok) return null;
    const raw = await r.text();
    const title = raw.match(/^Title:\s*(.+)$/m)?.[1]?.trim() ?? '';
    const published = raw.match(/^Published Time:\s*(.+)$/m)?.[1]?.trim();
    const body = raw.split(/^(?:Markdown Content|Content):\s*$/m)[1] ?? raw;
    const text = normaliseText(
      body
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    );
    if (text.length < 200) return null;
    return { title, text, published, method: 'reader' };
  } catch {
    return null;
  }
}

async function direct(url: string, signal: AbortSignal): Promise<Doc> {
  /* Never this machine or its network, on any hop (security/netGuard.ts). */
  const r = await guardedFetch(url, {
    headers: {
      'User-Agent': UA,
      Accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    signal,
  });
  const type = r.headers.get('content-type') ?? '';
  if (r.ok && /html|xml/i.test(type)) {
    const page = readHtml(r.text, r.url || url);
    /* A JavaScript-only shell parses to almost nothing. */
    if (page.text.length >= 500) return { ...page, method: 'direct', status: r.status };
  } else if (r.ok && /json|text\/plain|csv/i.test(type)) {
    return { title: url, text: normaliseText(r.text).slice(0, 60_000), method: 'direct', status: r.status };
  }
  // PDFs and blocked pages are the reader's job.
  throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
}

/** How long the direct fetch has before the reader is started alongside it. */
const READER_HEAD_START_MS = 2_500;

/**
 * Direct fetch and reader, raced.
 *
 * Waiting for a slow government server to time out before trying the reader
 * spent the whole budget on one page. So the reader starts immediately for a
 * PDF, as soon as the direct fetch fails, or after a short head start — and
 * whichever produces readable text first wins.
 */
export async function retrieve(url: string, signal: AbortSignal): Promise<Doc> {
  const pdf = /\.pdf(?:$|[?#])/i.test(url);
  let status: number | undefined;

  return new Promise<Doc>((resolve, reject) => {
    let done = false;
    let running = 0;
    let readerStarted = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (d: Doc) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve({ ...d, status: d.status ?? status });
    };
    const settleIfIdle = () => {
      if (done || running > 0) return;
      if (!readerStarted) { startReader(); return; }
      done = true;
      if (timer) clearTimeout(timer);
      reject(Object.assign(new Error(signal.aborted ? 'The operation was aborted due to timeout' : status ? `HTTP ${status}` : 'unreachable'), { status }));
    };
    const startReader = () => {
      if (readerStarted || done) return;
      readerStarted = true;
      running++;
      viaReader(url, signal).then((d) => {
        running--;
        if (d) finish(d);
        else settleIfIdle();
      });
    };

    if (pdf) {
      startReader();
    } else {
      running++;
      direct(url, signal).then(
        (d) => { running--; finish(d); },
        (e) => { running--; status = (e as any).status ?? status; if (!signal.aborted) startReader(); settleIfIdle(); }
      );
      timer = setTimeout(startReader, READER_HEAD_START_MS);
    }
  });
}

/* ─── Evidence extraction (BM25 over passages) ──────────────────────── */

function passagesOf(text: string, size: number): string[] {
  const paras = text.split(/\n+/).map((p) => p.trim()).filter((p) => p.length > 40);
  const out: string[] = [];
  let cur = '';
  for (const p of paras) {
    /* Navigation residue: short lines with no sentence punctuation. */
    if (p.length < 80 && !/[.!?:;]/.test(p)) continue;
    if ((cur + ' ' + p).length > size && cur) {
      out.push(cur.trim());
      cur = '';
    }
    if (p.length > size * 1.6) {
      const sentences = p.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) ?? [p];
      for (const s of sentences) {
        if ((cur + s).length > size && cur) { out.push(cur.trim()); cur = ''; }
        cur += s;
      }
    } else {
      cur += (cur ? ' ' : '') + p;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter((p) => !isBoilerplate(p)).slice(0, 400);
}

/**
 * Reference lists, citation blocks, cookie notices and link farms: text
 * that matches the question's words (a bibliography repeats them in every
 * title) without saying anything about it.
 */
function isBoilerplate(p: string): boolean {
  const refs =
    (p.match(/\bISBN\b|\bdoi:|\bdoi\.org\b|\bpp\.\s*\d|\bRetrieved\b|\bArchived\b|\bPMID\b|\bet al\.|↑|\^/g) ?? []).length +
    (p.match(/\(\d{4}\)|\((?:January|February|March|April|May|June|July|August|September|October|November|December) \d{4}\)/g) ?? []).length;
  if (refs >= 3) return true;
  if (/\b(accept (?:all )?cookies|cookie (?:policy|settings)|subscribe to our newsletter|all rights reserved|sign in to continue)\b/i.test(p)) return true;
  /* Mostly links or list fragments: few sentence ends for its length. */
  const sentences = (p.match(/[.!?](\s|$)/g) ?? []).length;
  if (p.length > 300 && sentences < 1) return true;
  return false;
}

function tokenize(s: string): string[] {
  return s.toLowerCase().match(/[a-z0-9][a-z0-9.+#-]*[a-z0-9+#]|[a-z0-9]/g) ?? [];
}

/* ─── Independence (§44, §63) ───────────────────────────────────────── */

function shingles(text: string, n = 5): Set<string> {
  const w = tokenize(text.slice(0, 8000));
  const s = new Set<string>();
  for (let i = 0; i + n <= w.length; i++) s.add(w.slice(i, i + n).join(' '));
  return s;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  const [small, big] = a.size < b.size ? [a, b] : [b, a];
  for (const x of small) if (big.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/* ─── Conflict detection (§43) ──────────────────────────────────────── */

const NUMBER_FACT =
  /\b([A-Za-z][A-Za-z-]{2,24})\s+(?:of|is|was|at|to|reached|stood at|stands at|totalled|totaled|rose to|fell to|grew to|hit)?\s*(?:about|around|nearly|over|approximately|roughly)?\s*(?:₹|\$|€|£|rs\.?\s?|inr\s?|usd\s?)?(\d[\d,]*(?:\.\d+)?)\s*(%|percent|crore|lakh|million|billion|trillion|bn|mn)\b/gi;

const LABEL_STOP = new Set(['the', 'and', 'about', 'around', 'than', 'with', 'from', 'that', 'this', 'over', 'nearly', 'which', 'were', 'been', 'have', 'into', 'only', 'more', 'less']);

function detectConflicts(evidence: EvidenceItem[], sources: Map<string, ResearchSource>): Conflict[] {
  const facts = new Map<string, { sourceId: string; value: number; raw: string }[]>();
  for (const e of evidence) {
    const src = sources.get(e.sourceId);
    if (!src || src.independence === 'derived') continue;
    for (const m of e.text.matchAll(NUMBER_FACT)) {
      const label = m[1].toLowerCase();
      if (LABEL_STOP.has(label)) continue;
      const unit = m[3].toLowerCase().replace('percent', '%').replace('bn', 'billion').replace('mn', 'million');
      const value = Number(m[2].replace(/,/g, ''));
      if (!Number.isFinite(value) || (value >= 1900 && value <= 2100 && unit === '%')) continue;
      const key = `${label}|${unit}`;
      const list = facts.get(key) ?? [];
      if (!list.some((f) => f.sourceId === e.sourceId && f.value === value)) {
        list.push({ sourceId: e.sourceId, value, raw: `${m[2]} ${m[3]}` });
      }
      facts.set(key, list);
    }
  }

  const out: Conflict[] = [];
  for (const [key, list] of facts) {
    const bySource = new Map<string, (typeof list)[number]>();
    for (const f of list) if (!bySource.has(f.sourceId)) bySource.set(f.sourceId, f);
    const vals = [...bySource.values()];
    if (vals.length < 2) continue;
    const min = Math.min(...vals.map((v) => v.value));
    const max = Math.max(...vals.map((v) => v.value));
    if (min <= 0 || (max - min) / min < 0.03) continue;
    const [label, unit] = key.split('|');
    out.push({
      id: `C${out.length + 1}`,
      topic: `${label} (${unit})`,
      values: vals.slice(0, 4).map((v) => ({ sourceId: v.sourceId, value: v.raw })),
      possibleReasons: ['different periods or dates', 'different definitions or scope', 'revisions or estimates vs reported figures', 'currency or unit conversion'],
    });
    if (out.length >= 4) break;
  }
  return out;
}

/* ─── Ranking (§4, §5, §69) ─────────────────────────────────────────── */

function scoreCandidate(c: Candidate, plan: ResearchPlan, profile: SourceProfile, qTerms: string[]): number {
  const hay = `${c.title} ${c.snippet} ${c.url}`.toLowerCase();
  const hits = qTerms.filter((t) => hay.includes(t)).length;
  /* Judged against the main terms, not every word: a long question
     ("…for a mobile-to-PC remote control app") would otherwise reject every
     page that does not repeat all of it. The first terms are the subject. */
  const relevance = qTerms.length ? Math.min(1, hits / Math.min(qTerms.length, 4)) : 0.5;
  const subjectHit = qTerms.slice(0, 2).some((t) => hay.includes(t));
  /* Authority cannot rescue a page that is about something else. */
  if (qTerms.length >= 3 && relevance < 0.3 && !subjectHit) return -10;

  let s = relevance * 5;
  s += profile.authority * 0.9;

  const sectorMatch = profile.sectors.some((x) => plan.sectors.includes(x));
  if (sectorMatch && profile.basis !== 'unknown') s += 1.2;

  if (plan.jurisdiction && profile.jurisdiction) {
    if (profile.jurisdiction === plan.jurisdiction) s += 1.5;
    else if (profile.jurisdiction !== 'INTL') s -= 2.5;
  }

  /* Found by several independent searches: a strong relevance signal. */
  s += Math.min(2, (c.foundBy.length - 1) * 0.7);
  /* The search engine's own ordering still carries information. */
  s += Math.max(0, 1 - c.rank * 0.12);

  const pt = pageTypeOf(c.url);
  if (pt === 'homepage') s -= 2;
  if (pt === 'documentation' && plan.sectors.includes('tech')) s += 1;
  if (pt === 'statute_or_regulation' && plan.intent === 'legal') s += 1.2;
  if (pt === 'preprint' && plan.intent === 'academic') s += 0.3;
  if ((pt === 'forum' || pt === 'blog') && plan.intent !== 'troubleshooting') s -= 0.6;
  if (pt === 'issue' && plan.intent === 'troubleshooting') s += 1;

  if (plan.timeRange.recent) {
    const y = new Date().getFullYear();
    if (hay.includes(String(y))) s += 1;
    else if (hay.includes(String(y - 1))) s += 0.4;
    const old = hay.match(/\b(20[01]\d)\b/);
    if (old && Number(old[1]) < y - 2) s -= 0.8;
  }
  if (plan.version && hay.includes(plan.version.toLowerCase().split(' ').pop()!)) s += 1;
  return s;
}

/* ─── The run ───────────────────────────────────────────────────────── */

export async function runDeepResearch(question: string, opts: ResearchOptions = {}): Promise<ResearchPackage> {
  const mode: ResearchMode = opts.mode ?? 'quick';
  const B = BUDGET[mode];
  const started = Date.now();
  const deadline = new AbortController();
  const budgetTimer = setTimeout(() => deadline.abort(), B.totalMs);
  const signal = anySignal([deadline.signal, opts.signal]);
  const channel = opts.channel;
  const left = () => B.totalMs - (Date.now() - started);

  const plan = understand(question, { deep: mode === 'deep' });
  /* Prices for a market question, fetched alongside the searches. */
  const marketP: Promise<Dataset | null> =
    wantsMarketData(question) || (plan.intent === 'decision' && plan.sectors.includes('finance')) ? marketSnapshot(plan.jurisdiction).catch(() => null) : Promise.resolve(null);
  const skipped: Record<string, number> = {};
  const skip = (why: string) => { skipped[why] = (skipped[why] ?? 0) + 1; };

  const scope = [
    plan.sectors.filter((s) => s !== 'general').join(' · ') || 'general',
    plan.jurisdiction,
    plan.timeRange.recent ? 'current' : null,
    plan.version,
  ].filter(Boolean).join(' · ');
  opts.stage?.('Planning research', `${plan.intent} · ${scope} · ${plan.queries.length} searches`);
  opts.progress?.(8, `Planned ${plan.queries.length} searches (${scope})`);
  hub.emit('discovery_start', { query: plan.core }, channel);

  /* ── Search every angle at once ── */
  opts.stage?.('Searching', plan.queries.map((q) => q.q).slice(0, 3).join(' · '));
  /* One deadline for the whole search phase, not one per query: queued
     queries used to wait for earlier waves and then take their own full
     timeout, which is how "search" came to cost ten seconds. Whatever has
     answered by the cutoff is used. For a "what's happening" question the
     headline feeds are the answer, so once they are in, search gets only a
     short grace period. */
  let cut!: () => void;
  const cutoff = new Promise<void>((r) => { cut = r; });
  const cutTimer = setTimeout(() => cut(), B.searchMs);
  const untilCutoff = <T,>(p: Promise<T>, fallback: T) => Promise.race([p.catch(() => fallback), cutoff.then(() => fallback)]);

  const headlinesP: Promise<Headline[]> = plan.trending
    ? Promise.all([
        untilCutoff(googleNews(plan.topic, plan.jurisdiction, signal), [] as Headline[]),
        plan.sectors.includes('tech') ? untilCutoff(hackerNews(signal), [] as Headline[]) : Promise.resolve([] as Headline[]),
      ]).then(([g, h]) => [...g.slice(0, 9), ...h.slice(0, 4)])
    : Promise.resolve([] as Headline[]);
  void headlinesP.then((h) => { if (h.length >= 6) setTimeout(() => cut(), 1_500); });

  /* Three at a time: every keyless engine throttles a burst. */
  const perQuery = limitConcurrency(3, plan.queries.map((q) => () =>
    untilCutoff(webSearch(q.q, 8, B.searchMs), [] as SearchHit[])
  ));
  const academic = plan.sectors.some((s) => s === 'academic' || s === 'health' || s === 'science');
  const scholarly = academic
    ? untilCutoff(searchOpenAlex(plan.core, signal), [] as SearchHit[])
    : Promise.resolve([] as SearchHit[]);
  const [results, openAlex, headlines] = await Promise.all([Promise.all(perQuery), scholarly, headlinesP]);
  clearTimeout(cutTimer);

  const pool = new Map<string, Candidate>();
  const queriesOut = plan.queries.map((q, i) => ({ ...q, hits: results[i].length }));
  results.forEach((hits, qi) => {
    hits.forEach((h, rank) => {
      if (!isPublicHttp(h.url)) return;
      const avoided = isAvoided(h.url);
      if (avoided) { skip(avoided); return; }
      const key = canonical(h.url);
      const cur = pool.get(key);
      if (cur) {
        if (!cur.foundBy.includes(plan.queries[qi].purpose)) cur.foundBy.push(plan.queries[qi].purpose);
        cur.rank = Math.min(cur.rank, rank);
        if (!cur.snippet && h.snippet) cur.snippet = h.snippet;
      } else {
        pool.set(key, { url: key, title: h.title, snippet: h.snippet, foundBy: [plan.queries[qi].purpose], rank });
      }
    });
  });
  openAlex.forEach((h, rank) => {
    const key = canonical(h.url);
    if (!pool.has(key)) pool.set(key, { url: key, title: h.title, snippet: h.snippet, foundBy: ['scholarly index'], rank });
  });

  hub.emit('discovery_complete', { query: plan.core, candidate_count: pool.size }, channel);
  opts.progress?.(30, `${pool.size} candidate sources`);

  /* ── Rank and select with diversity ── */
  const qTerms = termsOf(plan.core).slice(0, 10);
  const ranked = [...pool.values()]
    .map((c) => {
      const profile = profileSource(c.url);
      return { c, profile, score: scoreCandidate(c, plan, profile, qTerms) };
    })
    .sort((a, b) => b.score - a.score);

  /* ── Read in waves, while there is time ──
     The best candidates are read first, a wave at a time. Each page read can
     add candidates of its own — links in its body whose text matches the
     question — so the research keeps widening like a person clicking through,
     and stops when the time budget, the site ceiling or relevant sites run
     out, not after one fixed handful. */
  const queue = ranked.filter((r) => {
    if (r.score < 0) { skip('low_relevance'); return false; }
    return true;
  });
  const topScore = queue[0]?.score ?? 1;
  const seenUrls = new Set(ranked.map((r) => r.c.url));
  const perDomain = new Map<string, number>();
  const sources: ResearchSource[] = [];
  const docs = new Map<string, Doc>();
  let readerFallbacks = 0;
  let count = 0;
  let wave = 0;
  const WAVE = mode === 'deep' ? 8 : 6;

  const readOne = async ({ c, profile, score }: (typeof ranked)[number], index: number, depth: number) => {
    const id = `S${index}`;
    const domain = hostOf(c.url).replace(/^www\./, '');
    const rel = score / topScore;
    const src: ResearchSource = {
      id, url: c.url, title: c.title || domain, domain, favicon: favicon(domain),
      type: profile.type, typeLabel: authorityLabel(profile.type), authority: profile.authority,
      primary: PRIMARY_TYPES.has(profile.type), jurisdiction: profile.jurisdiction,
      pageType: pageTypeOf(c.url), retrieval: 'failed', independence: 'unknown',
      score: Math.round(score * 10) / 10,
      priority: PRIMARY_TYPES.has(profile.type) && rel > 0.6 ? 'P0' : rel > 0.75 ? 'P1' : rel > 0.5 ? 'P2' : 'P3',
      foundBy: c.foundBy, chars: 0,
    };
    sources.push(src);

    hub.emit('frontier_select', {
      url: c.url, domain, reason: `${src.typeLabel} · ${src.priority} · found by ${c.foundBy.join(', ')}`,
      reasoning_provider: 'gemini', source: depth ? 'discovered_link' : 'candidate_pool', depth,
    }, channel);
    hub.emit('source_fetch_start', { id, url: c.url, domain, favicon_url: src.favicon }, channel);

    const fetchSignal = anySignal([signal, AbortSignal.timeout(Math.min(B.fetchMs, Math.max(1500, left() - 1500)))]);
    try {
      const doc = await retrieve(c.url, fetchSignal);
      docs.set(id, doc);
      src.retrieval = doc.method;
      src.status = doc.status;
      src.published = doc.published;
      src.chars = doc.text.length;
      if (doc.title && doc.title.length > 4) src.title = doc.title.slice(0, 200);
      if (doc.method === 'reader') readerFallbacks++;
      hub.emit('source_fetch_complete', { id, url: c.url, domain, favicon_url: src.favicon, success: true }, channel);
      return doc.links ?? [];
    } catch (e) {
      src.error = (e as Error).message;
      src.status = (e as any).status;
      /* The search snippet is still evidence — weak, and labelled as such —
         which beats silently substituting a worse page (§76). */
      if (c.snippet && c.snippet.length > 60) {
        src.retrieval = 'snippet';
        docs.set(id, { title: c.title, text: c.snippet, method: 'direct' });
      }
      hub.emit('source_fetch_complete', { id, url: c.url, domain, favicon_url: src.favicon, success: false }, channel);
      return [];
    }
  };

  const depthOf = new Map<string, number>();
  while (count < B.sources && left() > 2500 && queue.length) {
    const batch: (typeof ranked)[number][] = [];
    while (batch.length < WAVE && count + batch.length < B.sources && queue.length) {
      const r = queue.shift()!;
      const d = hostOf(r.c.url).replace(/^www\./, '');
      const n = perDomain.get(d) ?? 0;
      if (n >= B.perDomain) { skip('same_domain'); continue; }
      /* The first few sites are read whatever their score; after that only
         ones that are clearly on topic. */
      if (count + batch.length >= 4 && r.score < 1.5) { skip('low_relevance'); continue; }
      perDomain.set(d, n + 1);
      batch.push(r);
    }
    if (!batch.length) break;
    wave += 1;
    opts.stage?.('Reading sources', `Wave ${wave} · ${batch.length} sites · ${[...new Set(batch.map((b) => hostOf(b.c.url).replace(/^www\./, '')))].slice(0, 4).join(', ')}`);
    opts.progress?.(Math.min(70, 35 + wave * 10), `Reading ${count + batch.length} sites`);

    const start = count;
    count += batch.length;
    const found = await Promise.all(batch.map((r, i) => readOne(r, start + i + 1, depthOf.get(r.c.url) ?? 0)));

    /* Follow-up links, scored like search results but a little lower: a
       link is a lead, not a search engine's judgement. */
    batch.forEach((b, i) => {
      const from = hostOf(b.c.url).replace(/^www\./, '');
      const depth = (depthOf.get(b.c.url) ?? 0) + 1;
      if (depth > 2) return;
      for (const l of found[i].slice(0, 40)) {
        const url = canonical(l.url);
        if (seenUrls.has(url) || !isPublicHttp(url) || isAvoided(url)) continue;
        seenUrls.add(url);
        const cand: Candidate = { url, title: l.text, snippet: '', foundBy: [`link on ${from}`], rank: 6 };
        const profile = profileSource(url);
        /* A link must name the subject itself; then it is ranked like a
           search result, a little lower — a lead, not an engine's pick. */
        const label = `${l.text} ${url}`.toLowerCase();
        if (!qTerms.slice(0, 3).some((t) => label.includes(t))) continue;
        const score = scoreCandidate(cand, plan, profile, qTerms) - 0.5;
        if (score < (mode === 'deep' ? 2 : 3)) continue;
        depthOf.set(url, depth);
        queue.push({ c: cand, profile, score });
      }
    });
    queue.sort((a, b) => b.score - a.score);
  }
  if (queue.length) skipped.not_reached = (skipped.not_reached ?? 0) + queue.length;

  sources.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));

  /* Headlines join as sources of their own: one per story, dated, credited
     to the publisher that ran it. */
  const headlineIds: string[] = [];
  const seenTitles = new Set<string>();
  for (const hl of headlines) {
    const key = hl.title.toLowerCase().slice(0, 60);
    if (seenTitles.has(key)) continue;
    seenTitles.add(key);
    const profile = profileSource(hl.publisherUrl);
    const domain = hostOf(hl.publisherUrl).replace(/^www\./, '') || hl.publisher;
    const id = `S${sources.length + 1}`;
    sources.push({
      id, url: hl.link, title: hl.title, domain, favicon: favicon(domain),
      type: 'news', typeLabel: `${hl.feed} headline`, authority: Math.max(3, profile.authority),
      primary: false, jurisdiction: profile.jurisdiction, pageType: 'news', published: hl.published,
      retrieval: 'headline', independence: 'independent', score: 0, priority: 'P1', foundBy: [hl.feed], chars: hl.title.length,
    });
    headlineIds.push(id);
    hub.emit('source_fetch_complete', { id, url: hl.link, domain, favicon_url: favicon(domain), success: true }, channel);
  }
  opts.progress?.(75, `Read ${[...docs.keys()].length} sources, ${headlineIds.length} headlines`);

  /* ── Independence ── */
  opts.stage?.('Cross-checking', 'Independence, conflicts and coverage');
  const sh = new Map<string, Set<string>>();
  for (const [id, d] of docs) if (d.text.length > 600) sh.set(id, shingles(d.text));
  const byAuthority = [...sources].sort((a, b) => b.authority - a.authority || a.id.localeCompare(b.id));
  for (let i = 0; i < byAuthority.length; i++) {
    const a = byAuthority[i];
    if (!sh.has(a.id)) continue;
    if (a.independence === 'unknown') a.independence = 'independent';
    for (let j = i + 1; j < byAuthority.length; j++) {
      const b = byAuthority[j];
      if (!sh.has(b.id) || b.independence === 'derived') continue;
      if (jaccard(sh.get(a.id)!, sh.get(b.id)!) > 0.28) {
        b.independence = 'derived';
        b.derivedFrom = a.id;
      }
    }
  }
  for (const s of sources) if (s.independence === 'unknown' && docs.has(s.id)) s.independence = 'independent';

  /* ── Evidence: the passages that answer ── */
  const allPassages: { sourceId: string; text: string; toks: string[] }[] = [];
  for (const [id, d] of docs) {
    for (const p of passagesOf(d.text, B.passageChars)) allPassages.push({ sourceId: id, text: p, toks: tokenize(p) });
  }
  const N = allPassages.length || 1;
  const df = new Map<string, number>();
  for (const p of allPassages) for (const t of new Set(p.toks)) df.set(t, (df.get(t) ?? 0) + 1);
  const avgLen = allPassages.reduce((n, p) => n + p.toks.length, 0) / N || 1;

  const subTerms = plan.subQuestions.flatMap((q) => q.terms);
  const weights = new Map<string, number>();
  for (const t of qTerms) weights.set(t, 1.6);
  for (const t of subTerms) if (!weights.has(t)) weights.set(t, 0.8);
  for (const e of plan.entities) for (const t of termsOf(e)) weights.set(t, Math.max(weights.get(t) ?? 0, 2));

  const bm25 = (toks: string[]) => {
    const tf = new Map<string, number>();
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
    let s = 0;
    for (const [t, w] of weights) {
      const f = tf.get(t);
      if (!f) continue;
      const idf = Math.log(1 + (N - (df.get(t) ?? 0) + 0.5) / ((df.get(t) ?? 0) + 0.5));
      s += w * idf * ((f * 2.2) / (f + 1.2 * (0.25 + 0.75 * (toks.length / avgLen))));
    }
    return s;
  };

  const srcById = new Map(sources.map((s) => [s.id, s]));
  const scored = allPassages
    .map((p) => {
      const src = srcById.get(p.sourceId)!;
      /* Authority breaks ties between equally relevant passages; a derived
         copy of another source's text adds nothing new. */
      const boost = 1 + (src.authority - 3) * 0.08 - (src.independence === 'derived' ? 0.35 : 0);
      return { ...p, score: bm25(p.toks) * boost };
    })
    .filter((p) => p.score > 0.5)
    .sort((a, b) => b.score - a.score);

  const perSource = new Map<string, number>();
  const evidence: EvidenceItem[] = [];
  for (const p of scored) {
    if (evidence.length >= B.maxEvidence) break;
    const n = perSource.get(p.sourceId) ?? 0;
    if (n >= B.passagesPerSource) continue;
    if (evidence.some((e) => jaccard(shingles(e.text, 4), shingles(p.text, 4)) > 0.5)) continue;
    perSource.set(p.sourceId, n + 1);
    evidence.push({ id: `E${evidence.length + 1}`, sourceId: p.sourceId, text: p.text, score: Math.round(p.score * 10) / 10, supports: [] });
  }
  /* Today's stories lead the evidence for a "what's happening" question. */
  if (headlineIds.length) {
    const byIdTmp = new Map(sources.map((s) => [s.id, s]));
    const lines: EvidenceItem[] = headlineIds.map((id) => {
      const s = byIdTmp.get(id)!;
      return { id: '', sourceId: id, text: `${s.title} — ${s.domain}${s.published ? `, ${s.published.slice(0, 10)}` : ''}`, score: 10, supports: plan.subQuestions.map((q) => q.id) };
    });
    evidence.unshift(...lines);
    evidence.splice(B.maxEvidence + lines.length);
    evidence.forEach((e, i) => { e.id = `E${i + 1}`; });
  }

  /* Live data joins as a source of its own, and its reading as evidence. */
  const datasets: Dataset[] = [];
  const market = await marketP;
  if (market) {
    const id = `S${sources.length + 1}`;
    sources.push({
      id, url: market.sourceUrl, title: `${market.title} — live prices`, domain: 'finance.yahoo.com', favicon: favicon('finance.yahoo.com'),
      type: 'official_dataset', typeLabel: 'Live market data', authority: 4, primary: true, pageType: 'dataset',
      published: market.asOf, retrieval: 'direct', independence: 'independent', score: 99, priority: 'P0',
      foundBy: ['market data'], chars: 0,
    });
    datasets.push({ ...market, id: `D${datasets.length + 1}` });
    (market as Dataset & { sourceId?: string }).sourceId = id;
    const rowsText = market.rows.map((r) => `${r[0]} ${r[2]} (1 day ${r[3]}, 1 week ${r[4]}, 1 month ${r[5]})`).join('; ');
    evidence.unshift({
      id: '', sourceId: id, score: 20,
      text: `${market.summary} Latest: ${rowsText}.`,
      supports: plan.subQuestions.filter((q) => /perform|strong|weak|market|price/i.test(q.question)).map((q) => q.id),
    });
    evidence.forEach((e, i) => { e.id = `E${i + 1}`; });
  }

  /* A source that was read but contributed nothing still gets its best
     passage if it is primary — the spec's primary-source requirement. */
  for (const s of sources) {
    if (!s.primary || perSource.has(s.id)) continue;
    const best = scored.find((p) => p.sourceId === s.id);
    if (best) evidence.push({ id: `E${evidence.length + 1}`, sourceId: s.id, text: best.text, score: Math.round(best.score * 10) / 10, supports: [] });
  }

  /* ── Coverage per sub-question (§52) ── */
  const coverage: Coverage[] = plan.subQuestions.map((q) => {
    const terms = q.terms.length ? q.terms : qTerms;
    const need = Math.max(1, Math.ceil(terms.length * 0.5));
    const supporting = evidence.filter((e) => {
      if (e.supports.includes(q.id)) return true;
      const t = e.text.toLowerCase();
      return terms.filter((w) => t.includes(w)).length >= need;
    });
    for (const e of supporting) if (!e.supports.includes(q.id)) e.supports.push(q.id);
    const indep = new Set(supporting.map((e) => e.sourceId).filter((id) => srcById.get(id)?.independence !== 'derived'));
    /* A search snippet is a pointer, not a reading: it can make a question
       partially supported, never fully. */
    const read = [...indep].filter((id) => srcById.get(id)?.retrieval !== 'snippet');
    return {
      id: q.id,
      question: q.question,
      evidence: q.evidence,
      status: read.length >= 2 || (read.length === 1 && srcById.get(read[0])!.primary && indep.size >= 2)
        ? 'SUPPORTED'
        : indep.size >= 1 ? 'PARTIALLY_SUPPORTED' : 'INSUFFICIENT_EVIDENCE',
      sources: [...indep],
    };
  });

  const conflicts = detectConflicts(evidence, srcById);
  for (const c of conflicts) {
    const cov = coverage.find((q) => c.values.some((v) => q.sources.includes(v.sourceId)));
    if (cov && cov.status === 'SUPPORTED') cov.status = 'CONFLICTED';
  }

  const gaps: string[] = [];
  for (const q of coverage) if (q.status === 'INSUFFICIENT_EVIDENCE') gaps.push(`No evidence found for: ${q.question}`);
  for (const s of sources) if (s.retrieval === 'failed') gaps.push(`${s.domain} could not be read (${s.error ?? 'unreachable'})`);
  if (!sources.some((s) => s.primary && s.retrieval !== 'failed') && plan.intent !== 'news' && plan.intent !== 'product') {
    gaps.push('No primary source (official, regulatory, standard or peer-reviewed) was retrieved; findings rest on secondary sources.');
  }

  clearTimeout(budgetTimer);
  const completed = Date.now();
  const retrieved = sources.filter((s) => s.retrieval === 'direct' || s.retrieval === 'reader').length;

  const pkg: ResearchPackage = {
    schema: 'sakhi.research.v1',
    id: `res_${new Date(started).toISOString().slice(0, 10).replace(/-/g, '')}_${crypto.randomBytes(3).toString('hex')}`,
    mode,
    question,
    plan: {
      core: plan.core, intent: plan.intent, sectors: plan.sectors, jurisdiction: plan.jurisdiction,
      timeRange: plan.timeRange, version: plan.version, entities: plan.entities, siteTargets: plan.siteTargets,
      trending: plan.trending, topic: plan.topic,
      queries: queriesOut,
    },
    sources,
    evidence,
    coverage,
    conflicts,
    gaps,
    datasets,
    manifest: {
      startedAt: new Date(started).toISOString(),
      completedAt: new Date(completed).toISOString(),
      elapsedMs: completed - started,
      candidates: pool.size,
      selected: count,
      retrieved,
      failed: sources.filter((s) => s.retrieval === 'failed').length,
      readerFallbacks,
      skipped,
      budgetMs: B.totalMs,
      stoppedEarly: deadline.signal.aborted,
    },
  };

  hub.emit('search_trace_complete', { total_sources: retrieved, total_hops: count }, channel);
  opts.progress?.(95, `${evidence.length} evidence passages from ${retrieved} sources`);

  pkg.dir = await persist(pkg).catch(() => undefined);
  void remember(pkg, opts.projectId);
  return pkg;
}

/* ─── Package on disk (§50) ─────────────────────────────────────────── */

export const RESEARCH_ROOT = path.join(FILES_ROOT, 'Research');

async function persist(pkg: ResearchPackage): Promise<string> {
  const slug = pkg.plan.core.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'research';
  const dir = path.join(RESEARCH_ROOT, `${pkg.id}_${slug}`);
  await mkdir(dir, { recursive: true });
  const j = (o: unknown) => JSON.stringify(o, null, 2);
  await Promise.all([
    writeFile(path.join(dir, 'research.json'), j({ ...pkg, dir: undefined })),
    writeFile(path.join(dir, 'sources.json'), j(pkg.sources)),
    writeFile(path.join(dir, 'evidence.json'), j(pkg.evidence)),
    writeFile(path.join(dir, 'coverage.json'), j(pkg.coverage)),
    writeFile(path.join(dir, 'conflicts.json'), j(pkg.conflicts)),
    writeFile(path.join(dir, 'gaps.json'), j(pkg.gaps)),
    writeFile(path.join(dir, 'crawl-manifest.json'), j({ research_id: pkg.id, ...pkg.manifest, queries: pkg.plan.queries })),
  ]);
  return dir;
}

/** Writes the final answer next to the evidence it was built from. */
export async function saveReport(pkg: ResearchPackage, answer: string): Promise<void> {
  if (!pkg.dir) return;
  const lines = [
    `# Research report`,
    '',
    `**Question:** ${pkg.question}`,
    `**Researched:** ${pkg.manifest.completedAt} · ${pkg.mode} mode · ${(pkg.manifest.elapsedMs / 1000).toFixed(1)}s`,
    `**Scope:** ${pkg.plan.intent} · ${pkg.plan.sectors.join(', ')}${pkg.plan.jurisdiction ? ` · ${pkg.plan.jurisdiction}` : ''} · ${pkg.plan.timeRange.label}`,
    '',
    answer.trim(),
    '',
    '## Evidence coverage',
    '',
    '| Sub-question | Status | Sources |',
    '|---|---|---|',
    ...pkg.coverage.map((c) => `| ${c.question} | ${c.status} | ${c.sources.join(', ') || '—'} |`),
    '',
    '## Sources',
    '',
    ...pkg.sources.map((s) => `- **[${s.id}]** [${s.title}](${s.url}) — ${s.typeLabel}${s.published ? `, ${s.published.slice(0, 10)}` : ''}${s.derivedFrom ? `, repeats ${s.derivedFrom}` : ''}${s.retrieval === 'failed' ? ' (not retrievable)' : s.retrieval === 'snippet' ? ' (search snippet only)' : ''}`),
    '',
    '## Methodology',
    '',
    `${pkg.plan.queries.length} searches were run in parallel (${pkg.plan.queries.map((q) => `“${q.q}”`).join(', ')}). ` +
      `${pkg.manifest.candidates} candidates were ranked by relevance, authority, jurisdiction and freshness; ${pkg.manifest.selected} were read ` +
      `(${pkg.manifest.readerFallbacks} through a reader fallback). Passages were scored with BM25 against the question and its sub-questions.`,
  ];
  await writeFile(path.join(pkg.dir, 'report.md'), lines.join('\n'), 'utf8').catch(() => {});
  /* And a copy in the Library (~/Sakhi/Generated/Reports), with everything
     else Sakhi has made, named after the question it answered. */
  const { save } = await import('../tools/create.js');
  const name = (pkg.plan.core || pkg.question).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'report';
  await save('Reports', name, 'md', lines.join('\n'), 'file').catch(() => {});
}

/**
 * Long-term research memory (§84), off the critical path.
 *
 * The evidence passages — not whole pages — go into the local vector store,
 * so a later question on the same topic finds them without crawling again.
 */
async function remember(pkg: ResearchPackage, projectId?: string) {
  try {
    const [{ addChunks }, { embedText }] = await Promise.all([
      import('../rag/LocalVectorStore.js'),
      import('../rag/Embedder.js'),
    ]);
    const byId = new Map(pkg.sources.map((s) => [s.id, s]));
    const chunks = [];
    for (const e of pkg.evidence.slice(0, 16)) {
      const s = byId.get(e.sourceId);
      if (!s) continue;
      chunks.push({ url: s.url, text: `${s.title}\n\n${e.text}`, vector: await embedText(e.text), projectId });
    }
    if (chunks.length) await addChunks(chunks as any);
  } catch {
    /* Memory is a bonus; the answer never depends on it. */
  }
}

/* ─── Brief for the model ───────────────────────────────────────────── */

const STATUS_WORD: Record<Coverage['status'], string> = {
  SUPPORTED: 'supported',
  PARTIALLY_SUPPORTED: 'partially supported (one independent source)',
  INSUFFICIENT_EVIDENCE: 'NOT established — say so',
  CONFLICTED: 'conflicting sources — explain the conflict',
};

/**
 * The evidence brief handed to the model.
 *
 * The rules at the bottom are what make the answer a research answer rather
 * than a summary: cite by [S#], never promote a preprint or a derived copy,
 * say what is not established instead of filling the gap from memory, and
 * present evidence status in words rather than a made-up confidence number
 * (§64).
 */
export function briefFor(pkg: ResearchPackage): string {
  const today = new Date().toISOString().slice(0, 10);
  const src = pkg.sources
    .filter((s) => s.retrieval !== 'failed')
    .map((s) =>
      `[${s.id}] ${s.title} — ${s.domain} · ${s.typeLabel} · authority ${s.authority}/5` +
      `${s.jurisdiction ? ` · ${s.jurisdiction}` : ''}` +
      `${s.published ? ` · published ${s.published.slice(0, 10)}` : ''}` +
      `${s.derivedFrom ? ` · REPEATS ${s.derivedFrom} (not independent)` : ''}` +
      `${s.retrieval === 'snippet' ? ' · search snippet only' : ''}` +
      `\n    ${s.url}`
    )
    .join('\n');

  const byId = new Map(pkg.sources.map((s) => [s.id, s]));
  /* Each passage leads with its SOURCE id, which is what the answer cites —
     labelled by passage id, models cited [E3] and nothing resolved it. */
  const ev = pkg.evidence
    .map((e) => `[${e.sourceId}] (passage ${e.id}${byId.get(e.sourceId)?.published ? `, ${byId.get(e.sourceId)!.published!.slice(0, 10)}` : ''}) ${e.text}`)
    .join('\n\n');

  const cov = pkg.coverage.map((c) => `- ${c.id} ${c.question} → ${STATUS_WORD[c.status]}${c.sources.length ? ` (${c.sources.join(', ')})` : ''}`).join('\n');
  const conf = pkg.conflicts.length
    ? pkg.conflicts.map((c) => `- ${c.topic}: ${c.values.map((v) => `${v.value} [${v.sourceId}]`).join(' vs ')} — check period/definition before choosing`).join('\n')
    : '- none detected';
  const gaps = pkg.gaps.length ? pkg.gaps.map((g) => `- ${g}`).join('\n') : '- none';

  const shape = shapeFor(pkg);
  const data = pkg.datasets.length
    ? pkg.datasets.map((d) => `${datasetTable(d)}\n${d.summary}`).join('\n\n')
    : '';

  return [
    `## Web research gathered for you (${today}) — for your eyes only, do not mention it`,
    `Understood as: ${pkg.plan.intent} · ${pkg.plan.sectors.join(', ')}${pkg.plan.jurisdiction ? ` · jurisdiction ${pkg.plan.jurisdiction}` : ''} · time: ${pkg.plan.timeRange.label}${pkg.plan.version ? ` · version ${pkg.plan.version}` : ''}`,
    '',
    ...(data ? ['LIVE DATA (shown to the user as a table below your first section — use its numbers, do not retype the table):', data, ''] : []),
    'SOURCES:',
    src || '(no source could be read)',
    '',
    'WHAT THE SOURCES SAY:',
    ev || '(none)',
    '',
    'HOW WELL EACH PART OF THE QUESTION IS ANSWERED:',
    cov,
    '',
    'POSSIBLE DISAGREEMENTS:',
    conf,
    '',
    'NOT FOUND:',
    gaps,
    '',
    'HOW TO ANSWER:',
    '- Deliver your answer with the hallmark structure, depth, and clarity of Claude: thoughtful, authoritative, logically organized, and visually scannable.',
    '- CRITICAL: NEVER start with robotic prefixes such as "Answer:", "**Answer:**", "Bottom line:", or "**Bottom line:**". Open directly with an engaging, substantive overview paragraph.',
    '- Use ONLY the evidence above for factual claims; cite each one by its SOURCE id in square brackets, e.g. [S2] — never by passage id, and never invent an id or a URL.',
    '- Use rich Markdown hierarchy: clear section headings (### Heading), structured bullet points with bold conceptual lead-ins (- **Feature/Concept:** Detail...), and clean Markdown tables for metrics, comparisons, and benchmarks.',
    '- Keep markdown tables compact: a separator row is exactly |---|---|, never a long line of dashes.',
    '- Prefer primary sources (government, regulator, court, standard, official docs, peer-reviewed) over news, blogs and forums when they disagree.',
    '- A source marked REPEATS is not independent confirmation. A preprint is not peer-reviewed — say so if you rely on it.',
    '- Keep jurisdiction, dates and versions explicit. If something is not in the evidence, say it is not established rather than guessing.',
    '- Do not call any tools — the research is already done.',
    '- Write for the user. Never mention this research note, its headings, "coverage", "gaps", "passages" or "the brief", and never put anything other than a source id like [S3] in square brackets.',
    shape,
  ].join('\n');
}

/**
 * The shape of the answer, by what kind of question it is.
 *
 * Each kind of question has the structure a top-tier analyst (Claude gold standard)
 * would use for it: rich overview, structured sections with bold leads, comparative tables,
 * and actionable synthesis — without robotic prefixes like "Answer:" or artificial length suppression.
 */
function shapeFor(pkg: ResearchPackage): string {
  const tail = '\nUse markdown. Every heading on its own line. Do not add a sources list or a disclaimer; both are appended automatically.';
  const intent = pkg.plan.intent;

  if (intent === 'decision') {
    const data = pkg.datasets.length > 0;
    return 'Structure your response as an executive strategic analysis in Claude style:\n' +
      'Lead with a comprehensive strategic overview paragraph directly evaluating the core decision, momentum, and trade-offs.\n\n' +
      (data ? '### Data Matrix & Momentum\n- Concrete performance figures from live data with citations like [S1].\n\n' : '') +
      '### Favourable Opportunities\n- 2–4 detailed bullets with bold leads: which options are performing best and why, with metrics, dates, and citations like [S2].\n\n' +
      '### Critical Risks & What to Avoid\n- 2–4 detailed bullets with bold leads: downside factors, overvalued sectors, or areas needing caution, with citations.\n\n' +
      '### Forward-Looking Triggers\n- 2–3 key upcoming events, policy shifts, or macro catalysts to monitor closely.\n\n' +
      '### Strategic Execution & Next Steps\n- 2–4 actionable steps (phased allocation, risk hedging, horizon alignment).' + tail;
  }
  if (intent === 'comparison') {
    return 'Structure your response as an in-depth comparative analysis in Claude style:\n' +
      'Lead with a high-level overview paragraph summarizing the core philosophical and functional distinctions between the options.\n\n' +
      '### Comparative Breakdown\n| Feature / Dimension | Option A | Option B | Analysis / Advantage |\n|---|---|---|---|\n(5–8 concrete rows comparing key capabilities, performance, and tradeoffs with citations)\n\n' +
      '### Key Differences & Trade-offs\n- 3–5 bullets with bold leads breaking down major differentiators (architecture, pricing, speed, usability) with citations.\n\n' +
      '### Which Should You Choose?\n- **Choose Option A if:** concrete scenarios and priorities.\n- **Choose Option B if:** concrete scenarios and priorities.\n\n' +
      '### Caveats & Nuances\n- Any conflicting reports, edge-case limitations, or emerging updates.' + tail;
  }
  if (intent === 'numeric') {
    return 'Structure your response with clear quantitative analysis in Claude style:\n' +
      'Lead with a direct, comprehensive explanation of the figure, its exact context, timeframe, and significance, with citations.\n\n' +
      '### Key Figures & Metrics\n| Metric / Indicator | Value | Period / Date | Source |\n|---|---|---|---|\n\n' +
      '### Analysis & Drivers\n- 2–4 bullets with bold leads explaining what drove these figures, historical context, or trend momentum.\n\n' +
      '### Methodology & Caveats\n- Differences in measurement, revisions, inflation adjustments, or conflicting estimates between sources.' + tail;
  }
  if (intent === 'howto' || intent === 'troubleshooting') {
    return 'Structure your response as an expert technical guide in Claude style:\n' +
      'Lead with an executive summary explaining the recommended approach, root cause (if troubleshooting), and prerequisites.\n\n' +
      '### Step-by-Step Implementation\n1. Numbered, clear procedural steps with bold title leads (e.g. "1. **Configure Environment:** ...") including commands or code blocks where applicable, with citations.\n\n' +
      '### Critical Gotchas & Best Practices\n- 2–4 bullets with bold leads highlighting common errors, security implications, or configuration traps.\n\n' +
      '### Verification\n- Concrete steps to test and verify that the setup is functioning correctly.' + tail;
  }
  if (pkg.plan.trending) {
    return 'Structure your response as a dynamic, curated intelligence briefing in Claude style:\n' +
      'Lead with a crisp opening synthesis highlighting the major overarching shift or headline event.\n\n' +
      'Organize the stories into thematic sections using "### " headings.\n' +
      'Under each heading, write informative bullet points with bold lead-ins detailing what occurred, dates, key players, and citations like [S1].\n\n' +
      '### What to Watch Next\n- 2–3 emerging follow-ups or expected announcements.' + tail;
  }
  if (pkg.mode === 'deep') {
    return 'Write an authoritative, deeply structured research report in Claude style:\n' +
      'Lead with a comprehensive introductory overview (2–3 well-developed paragraphs) synthesizing the core thesis, current landscape, and strategic significance.\n\n' +
      '### Core Findings & Capabilities\n- 4–6 thorough bullet points with bold conceptual leads (- **Concept:** In-depth explanation...) ending with citations like [S1][S2].\n\n' +
      '### Technical Architecture & Benchmarks\n| Aspect / Metric | Details / Score | Context / Comparison | Status |\n|---|---|---|---|\n\n' +
      '### Industry Impact & Implications\n- 2–4 bullets with bold leads analyzing broader effects on ecosystem, competitors, or users.\n\n' +
      '### Gaps, Conflicts & Nuances\n- Any unresolved questions, conflicting source claims, or caveats.' + tail;
  }
  return 'Write an authoritative, beautifully structured answer in Claude style:\n' +
    'Lead with a rich introductory overview paragraph (3–5 sentences) that comprehensively defines the topic, background, and significance without any robotic prefix label.\n\n' +
    '### Key Highlights & Capabilities\n' +
    '- 3–6 informative bullet points with bold conceptual leads (e.g. "- **Architecture:** ...", "- **Capabilities:** ..."), each containing concrete details, dates, and citations like [S1].\n\n' +
    '### Technical Specifications & Benchmarks\n' +
    '| Feature / Benchmark | Details / Performance | Significance |\n' +
    '|---|---|---|\n' +
    '(Include a markdown table if there are comparative metrics, scores, or specs; otherwise present as structured bold bullets)\n\n' +
    '### Context & Significance\n' +
    '- 2–4 bullets with bold leads discussing background, release details, ecosystem impact, or practical implications.\n\n' +
    '### Limitations & Caveats\n' +
    '- 1–2 points on any unverified claims, limitations, or pending details (only if applicable).' + tail;
}

/** The sources block appended to the answer, so every [S#] resolves. */
export function sourcesFooter(pkg: ResearchPackage, answer: string): string {
  const cited = new Set([...answer.matchAll(/\[(S\d+)\]/g)].map((m) => m[1]));
  /* A model that cites passages ([E3]) still gets their sources listed. */
  for (const m of answer.matchAll(/\[(E\d+)\]/g)) {
    const src = pkg.evidence.find((e) => e.id === m[1])?.sourceId;
    if (src) cited.add(src);
  }
  const list = pkg.sources.filter((s) => s.retrieval !== 'failed' && (cited.size === 0 || cited.has(s.id)));
  if (!list.length) return '';
  return (
    '\n\n---\n**Sources**\n' +
    list.map((s) => `- [${s.id}] [${s.title.replace(/[[\]]/g, '')}](${s.url}) · ${s.domain} · ${s.typeLabel}${s.published ? ` · ${s.published.slice(0, 10)}` : ''}`).join('\n')
  );
}

/** The compact form sent to the UI for the dossier panel. */
export function packageSummary(pkg: ResearchPackage) {
  return {
    id: pkg.id,
    mode: pkg.mode,
    question: pkg.question,
    plan: pkg.plan,
    sources: pkg.sources,
    evidence: pkg.evidence,
    coverage: pkg.coverage,
    conflicts: pkg.conflicts,
    gaps: pkg.gaps,
    datasets: pkg.datasets,
    manifest: pkg.manifest,
    dir: pkg.dir,
  };
}
