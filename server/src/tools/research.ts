import type { ToolContext } from './registry.js';
import { DestinationBlocked, guardedFetch } from '../security/netGuard.js';
import { hub } from '../events/emitter.js';
import crypto from 'node:crypto';
import { briefFor, packageSummary, retrieve, runDeepResearch } from '../research/engine.js';
import { getSecret } from '../security/keystore.js';
import { httpText } from '../research/http.js';

function getFaviconUrl(domain: string): string {
  return `https://www.google.com/s2/favicons?domain=${domain}&sz=32`;
}

/**
 * Web research: search, fetch, and extract readable text.
 *
 * Distinct from the `browser` tool, which drives a real visible browser for
 * the user to watch. This one is headless and silent — it is for answering a
 * question from the open web, not for automating a click. It fetches pages,
 * strips them to prose, and hands back text the model can reason over.
 *
 * No API key and no third-party SDK: DuckDuckGo's HTML endpoint answers
 * without credentials, which keeps this working on a fresh clone.
 */

export interface ResearchArgs {
  action: 'search' | 'read' | 'deep';
  query?: string;
  url?: string;
  /** How many results to open for `deep`. */
  depth?: number;
}

/** Pages are truncated; a whole site would swamp the context window. */
const MAX_CHARS = 12_000;
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122 Safari/537.36';

/**
 * HTML → readable text.
 *
 * Script, style, nav and footer content is dropped first: leaving it in means
 * the model reads cookie banners and menu items as though they were the
 * article. What remains is de-tagged, entity-decoded, and collapsed.
 */
function extract(html: string): string {
  let s = html;
  s = s.replace(/<(script|style|noscript|svg|head)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  s = s.replace(/<(nav|footer|aside|form)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  // Block-level tags become newlines so paragraphs survive as paragraphs.
  s = s.replace(/<\/(p|div|section|article|h[1-6]|li|tr|br)>/gi, '\n');
  s = s.replace(/<[^>]+>/g, ' ');
  s = s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
  s = s.replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n');
  return s.trim();
}

function titleOf(html: string): string {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? extract(m[1]).slice(0, 200) : '';
}

async function fetchPage(url: string): Promise<{ title: string; text: string; url: string }> {
  /* Checked where the connection is made, on every hop: see security/netGuard.ts. */
  const r = await guardedFetch(url, {
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) throw new Error(`${url} returned ${r.status}`);

  const type = r.headers.get('content-type') ?? '';
  const body = r.text;

  // Plain text and JSON need no stripping and would be mangled by it.
  if (!/html/i.test(type)) {
    return { url, title: url, text: body.slice(0, MAX_CHARS) };
  }
  return { url, title: titleOf(body), text: extract(body).slice(0, MAX_CHARS) };
}

export interface SearchHit { title: string; url: string; snippet: string }

/**
 * Keyless web search, tried in order until one answers (see `search`):
 * Brave API (if keyed) → Brave → DuckDuckGo → DuckDuckGo Lite → Wikipedia
 * full-text → Bing RSS.
 */
async function searchDDGHtml(query: string, limit = 8, timeoutMs = 12_000): Promise<SearchHit[]> {
  try {
    const r = await httpText('https://html.duckduckgo.com/html/', {
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.9' },
      form: { q: query },
      timeoutMs,
    });
    if (r.status !== 200) {
      ddgQuietUntil = Date.now() + 120_000;
      return [];
    }
    const html = r.body;

    const hits: SearchHit[] = [];
    const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m: RegExpExecArray | null;

    while ((m = re.exec(html)) && hits.length < limit) {
      let url = m[1];
      const wrapped = url.match(/[?&]uddg=([^&]+)/);
      if (wrapped) url = decodeURIComponent(wrapped[1]);
      if (!/^https?:/i.test(url)) continue;

      hits.push({ title: extract(m[2]), url, snippet: '' });
    }

    const snips = [...html.matchAll(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi)];
    hits.forEach((h, i) => {
      if (snips[i]) h.snippet = extract(snips[i][1]).slice(0, 300);
    });

    return hits;
  } catch {
    return [];
  }
}

async function searchDDGLite(query: string, limit = 8, timeoutMs = 12_000): Promise<SearchHit[]> {
  try {
    const r = await httpText('https://lite.duckduckgo.com/lite/', {
      headers: { 'User-Agent': UA, Accept: 'text/html', 'Accept-Language': 'en-US,en;q=0.9' },
      form: { q: query },
      timeoutMs,
    });
    if (r.status !== 200) return [];
    const html = r.body;

    const hits: SearchHit[] = [];
    const linkRe = /<a[^>]+class=[\"']result-link[\"'][^>]+href=[\"']([^\"']+)[\"'][^>]*>([\s\S]*?)<\/a>/gi;
    let m: RegExpExecArray | null;

    while ((m = linkRe.exec(html)) && hits.length < limit) {
      let url = m[1];
      const wrapped = url.match(/[?&]uddg=([^&]+)/);
      if (wrapped) url = decodeURIComponent(wrapped[1]);
      if (!/^https?:/i.test(url)) continue;

      hits.push({ title: extract(m[2]), url, snippet: '' });
    }

    const snipRe = /<td[^>]+class=[\"']result-snippet[\"'][^>]*>([\s\S]*?)<\/td>/gi;
    const snips = [...html.matchAll(snipRe)];
    hits.forEach((h, i) => {
      if (snips[i]) h.snippet = extract(snips[i][1]).slice(0, 300);
    });

    return hits;
  } catch {
    return [];
  }
}

/**
 * Bing's RSS endpoint: the last resort. It never throttles, but for a keyless
 * caller it ranks on the first word of the query ("intermittent fasting" came
 * back as dictionary entries for "intermittent"), so the research engine's
 * relevance gate is what keeps its output honest.
 */
async function searchBingRss(query: string, limit = 8, timeoutMs = 8_000): Promise<SearchHit[]> {
  try {
    const r = await fetch(`https://www.bing.com/search?format=rss&count=${limit}&q=${encodeURIComponent(query)}`, {
      headers: { 'User-Agent': UA, Accept: 'application/rss+xml,text/xml' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) return [];
    const xml = await r.text();
    const hits: SearchHit[] = [];
    for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
      const tag = (t: string) => m[1].match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`))?.[1] ?? '';
      const url = extract(tag('link'));
      if (!/^https?:/i.test(url)) continue;
      hits.push({ title: extract(tag('title')), url, snippet: extract(tag('description')).slice(0, 300) });
      if (hits.length >= limit) break;
    }
    return hits;
  } catch {
    return [];
  }
}

/** Brave Search API, used first when the user has added a key. */
async function searchBrave(query: string, limit = 8, timeoutMs = 8_000): Promise<SearchHit[]> {
  const key = getSecret('brave_search') ?? process.env.BRAVE_SEARCH_API_KEY;
  if (!key) return [];
  try {
    const r = await fetch(`https://api.search.brave.com/res/v1/web/search?count=${limit}&q=${encodeURIComponent(query)}`, {
      headers: { Accept: 'application/json', 'X-Subscription-Token': key },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) return [];
    const j: any = await r.json();
    return (j.web?.results ?? []).slice(0, limit).map((x: any) => ({
      title: extract(String(x.title ?? '')),
      url: String(x.url ?? ''),
      snippet: extract(String(x.description ?? '')).slice(0, 300),
    })).filter((h: SearchHit) => /^https?:/i.test(h.url));
  } catch {
    return [];
  }
}

/**
 * Brave Search's own results page. Better ranking than the others here — it
 * puts the PMC systematic review first where Bing returned dictionary pages
 * for the first word of the query — and it needs no key.
 */
async function searchBraveHtml(query: string, limit = 8, timeoutMs = 8_000): Promise<SearchHit[]> {
  try {
    const r = await httpText(`https://search.brave.com/search?source=web&q=${encodeURIComponent(query)}`, {
      headers: { 'User-Agent': UA, Accept: 'text/html', 'Accept-Language': 'en-US,en;q=0.9' },
      timeoutMs,
    });
    if (r.status !== 200) {
      if (r.status === 429 || r.status === 403) braveQuietUntil = Date.now() + 120_000;
      return [];
    }
    const html = r.body.replace(/<!--[\s\S]*?-->/g, '');
    const hits: SearchHit[] = [];
    for (const block of html.split('data-type="web"').slice(1)) {
      const url = block.match(/<a href="(https?:\/\/[^"]+)"/)?.[1];
      if (!url || /(^https?:\/\/([a-z0-9-]+\.)*brave\.com)/i.test(url)) continue;
      const title = block.match(/search-snippet-title[^"]*"\s+title="([^"]*)"/)?.[1] ?? '';
      const snippet = block.match(/class="content [^"]*">([\s\S]*?)<\/div>/)?.[1] ?? '';
      hits.push({ title: extract(title), url: extract(url), snippet: extract(snippet).slice(0, 300) });
      if (hits.length >= limit) break;
    }
    return hits;
  } catch {
    return [];
  }
}

/** Wikipedia full-text search — relevant for multi-word queries, unlike opensearch. */
async function searchWikipediaText(query: string, limit = 5, timeoutMs = 6_000): Promise<SearchHit[]> {
  try {
    const r = await fetch(`https://en.wikipedia.org/w/rest.php/v1/search/page?limit=${limit}&q=${encodeURIComponent(query)}`, {
      headers: { 'User-Agent': 'Sakhi-Research/1.0', Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) return [];
    const j: any = await r.json();
    return (j.pages ?? []).map((p: any) => ({
      title: String(p.title ?? ''),
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(p.key ?? p.title ?? '').replace(/ /g, '_'))}`,
      snippet: extract(String(p.excerpt ?? '')),
    }));
  } catch {
    return [];
  }
}

/**
 * Keyless engines throttle bursts: DuckDuckGo answers 202 with no results,
 * Brave 429. Once that happens every further query in the burst would fail
 * the same way after a full timeout, so the engine is skipped for a while and
 * the next one answers instead.
 */
let ddgQuietUntil = 0;
let braveQuietUntil = 0;

/**
 * Several engines at once, merged — for research, where breadth matters.
 *
 * `search` stops at the first engine that answers, which is right for "find
 * me a link" and wrong for research: each engine returns its own ten
 * results, and the union is what gives the research engine enough sites to
 * read. Engines that are cooling down after a throttle are skipped; when
 * none of the fast ones answer, the ordinary fallback chain runs.
 */
export async function searchWide(query: string, limit = 10, timeoutMs = 8_000): Promise<SearchHit[]> {
  const now = Date.now();
  const tries: Promise<SearchHit[]>[] = [searchBrave(query, limit, timeoutMs)];
  if (now > braveQuietUntil) tries.push(searchBraveHtml(query, limit, timeoutMs));
  if (now > ddgQuietUntil) tries.push(searchDDGHtml(query, limit, timeoutMs));
  const lists = await Promise.all(tries.map((p) => p.catch(() => [] as SearchHit[])));

  const merged: SearchHit[] = [];
  const seen = new Set<string>();
  /* Interleaved, so each engine's best results come first rather than one
     engine's whole list before the next. */
  for (let i = 0; i < limit; i++) {
    for (const list of lists) {
      const h = list[i];
      if (!h) continue;
      const key = h.url.replace(/[#?].*$/, '').replace(/\/$/, '').toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(h);
    }
  }
  return merged.length ? merged : search(query, limit, timeoutMs);
}

export async function search(query: string, limit = 8, timeoutMs = 12_000): Promise<SearchHit[]> {
  let hits = await searchBrave(query, limit, timeoutMs);
  if (hits.length) return hits;

  if (Date.now() > braveQuietUntil) {
    hits = await searchBraveHtml(query, limit, timeoutMs);
    if (hits.length) return hits;
  }

  if (Date.now() > ddgQuietUntil) {
    hits = await searchDDGHtml(query, limit, timeoutMs);
    if (hits.length) return hits;
  }

  hits = await searchDDGLite(query, limit, timeoutMs);
  if (hits.length) return hits;

  hits = await searchWikipediaText(query.replace(/^site:\S+\s*/, ''), Math.min(limit, 5), Math.min(timeoutMs, 6_000));
  if (hits.length) return hits;

  return searchBingRss(query, limit, Math.min(timeoutMs, 6_000));
}

export async function runResearch(args: ResearchArgs, ctx: ToolContext): Promise<string> {
  try {
    if (args.action === 'read') {
      const url = String(args.url ?? '').trim();
      if (!url) return JSON.stringify({ success: false, error: 'A "url" is required to read.' });
      ctx.progress(40, `Reading ${url}…`);
      /* Plain fetch first; blocked (401/403), JavaScript-only and PDF pages
         go through the engine's reader fallback instead of failing. */
      const page = await fetchPage(url).catch(async (e) => {
        /* A refused destination is final: no second route to the same address. */
        if (e instanceof DestinationBlocked) throw e;
        const doc = await retrieve(url, AbortSignal.any([ctx.signal, AbortSignal.timeout(15_000)]));
        return { url, title: doc.title || url, text: doc.text.slice(0, MAX_CHARS) };
      });
      try {
        const domain = new URL(url).hostname;
        hub.emit('source_fetch_complete', {
          id: crypto.randomUUID(),
          url,
          domain,
          favicon_url: getFaviconUrl(domain),
          success: true,
        });
      } catch {}
      ctx.progress(100, 'Read.');
      return `### Web Page Content: ${page.title}\n**URL**: ${page.url}\n\n${page.text.slice(0, 4000)}`;
    }

    const query = String(args.query ?? '').trim();
    if (!query) return JSON.stringify({ success: false, error: 'A "query" is required.' });

    ctx.progress(20, `Searching for "${query}"…`);
    const hits = await search(query);
    if (!hits.length) {
      return `No web search results could be retrieved for "${query}".`;
    }

    // Emit each crawled source hit so the UI shows the website logos in real time
    for (const h of hits) {
      try {
        const domain = new URL(h.url).hostname;
        hub.emit('source_fetch_complete', {
          id: crypto.randomUUID(),
          url: h.url,
          domain,
          favicon_url: getFaviconUrl(domain),
          success: true,
        });
      } catch {}
    }

    if (args.action === 'search') {
      ctx.progress(100, `${hits.length} results.`);
      const formatted = hits
        .map((h, i) => `${i + 1}. **[${h.title}](${h.url})**\n   ${h.snippet || 'No snippet available.'}`)
        .join('\n\n');
      return `### Search Results for "${query}":\n\n${formatted}`;
    }

    /* deep: the research engine — parallel multi-angle search, ranked
       sources, passage-level evidence with [S#] ids. */
    if (args.action === 'deep') {
      const pkg = await runDeepResearch(query, {
        mode: (args.depth ?? 3) > 4 ? 'deep' : 'quick',
        signal: ctx.signal,
        progress: (p, m) => ctx.progress(p, m),
      });
      if (pkg.sources.some((s) => s.retrieval !== 'failed')) {
        /* The same dossier and sources footer as planner-led research. */
        hub.emit('research.package', packageSummary(pkg) as any, ctx.channel);
        ctx.progress(100, `${pkg.evidence.length} passages from ${pkg.manifest.retrieved} sources.`);
        return briefFor(pkg).replace('- Do not call any tools — the research is already done.\n', '');
      }
    }

    /* Fallback: search + read top pages to provide synthesized knowledge */
    const depth = Math.max(1, Math.min(4, args.depth ?? 3));
    const chosen = hits.slice(0, depth);
    ctx.progress(50, `Reading ${chosen.length} pages…`);

    const pages = await Promise.all(
      chosen.map((h) =>
        fetchPage(h.url).catch((e) => ({
          url: h.url,
          title: h.title,
          text: `(Could not fetch: ${(e as Error).message})`,
        }))
      )
    );

    ctx.progress(100, 'Done.');

    let md = `### Web Research Findings for "${query}":\n\n`;
    md += `**Top Sources:**\n`;
    chosen.forEach((h, i) => {
      md += `${i + 1}. **[${h.title}](${h.url})** — ${h.snippet}\n`;
    });
    md += `\n**Extracted Content From Sources:**\n`;
    pages.forEach((p, i) => {
      const trimmedText = p.text.slice(0, 2500).trim();
      md += `\n#### Source ${i + 1}: ${p.title}\n*URL: ${p.url}*\n${trimmedText}\n`;
    });

    return md;
  } catch (e) {
    return `Web research failed: ${(e as Error).message}`;
  }
}

export const RESEARCH_SCHEMA = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ['search', 'read', 'deep'],
      description:
        'search returns result titles, links and snippets. read fetches one URL and returns its ' +
        'readable text. deep searches and then reads the top pages — use it when the user wants ' +
        'an answer researched from the web rather than a list of links.',
    },
    query: { type: 'string', description: 'What to search for. Required for search and deep.' },
    url: { type: 'string', description: 'The page to read. Required for read.' },
    depth: {
      type: 'integer',
      description: 'For deep: how many of the top results to open. 1-5, default 3.',
    },
  },
  required: ['action'],
} as const;
