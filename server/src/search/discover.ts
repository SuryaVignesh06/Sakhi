/**
 * Finding things worth reading: repositories, documentation, and the open web.
 *
 * ── Why three sources and not one ───────────────────────────────────────
 * "React hooks" means a different result depending on what you are doing.
 * Looking for code, you want repositories ranked by stars. Looking for how a
 * thing works, you want its documentation, not the eleventh blog post about
 * it. Looking for anything else, you want a plain web result.
 *
 * A single ranked list cannot serve all three, because the ranking signal is
 * different in each: stars, domain authority, relevance. So the caller picks
 * the kind and gets a list ranked the way that kind should be.
 *
 * ── Why GitHub's API and not a scrape ───────────────────────────────────
 * Unlike YouTube, GitHub publishes a documented search endpoint that needs no
 * key: 10 requests a minute unauthenticated, which is far above what a person
 * typing in a search box will ever use. Scraping it would be strictly worse.
 *
 * Documentation and web results go through the DuckDuckGo readers already in
 * tools/research.ts rather than growing a second copy here.
 */

import { search as webSearch, type SearchHit } from '../tools/research.js';

export type SearchKind = 'repos' | 'docs' | 'web' | 'books';

/** One result, in the shape the page renders regardless of where it came from. */
export interface Finding {
  id: string;
  title: string;
  url: string;
  /** A sentence about it. Empty rather than invented when the source has none. */
  summary: string;
  /** The host, shown as the provenance. */
  source: string;
  /** Repo-only, and only when the API reported them. */
  stars?: number;
  forks?: number;
  language?: string;
  /** ISO date of the last push. Repo-only. */
  updatedAt?: string;
  topics?: string[];
}

export interface SearchOutcome {
  ok: boolean;
  kind: SearchKind;
  query: string;
  results: Finding[];
  /** Present when ok is false. Rendered as-is, so it must read like a sentence. */
  error?: string;
}

const UA = 'Sakhi/1.0 (local assistant; +https://github.com)';

/* ─── REPOSITORIES ────────────────────────────────────────────────────── */

interface GitHubRepo {
  id: number;
  full_name: string;
  html_url: string;
  description: string | null;
  stargazers_count: number;
  forks_count: number;
  language: string | null;
  pushed_at: string;
  topics?: string[];
  archived?: boolean;
}

/**
 * Repositories, best first.
 *
 * Sorted by stars rather than GitHub's default relevance. Relevance on a
 * two-word query surfaces whichever repo happens to repeat the words most,
 * which is usually a fork or a tutorial; stars is a blunt signal but it is
 * the one that answers "which of these is the real project".
 */
export async function searchRepos(query: string, limit = 12): Promise<Finding[]> {
  const url =
    `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}` +
    `&sort=stars&order=desc&per_page=${Math.min(50, limit)}`;

  const res = await fetch(url, {
    signal: AbortSignal.timeout(9000),
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': UA,
    },
  });

  if (res.status === 403 || res.status === 429) {
    /* The unauthenticated limit is per-IP and resets within the minute.
       Saying so is more useful than "request failed". */
    throw new Error('GitHub is rate-limiting this computer. Try again in a minute.');
  }
  if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);

  const body = (await res.json()) as { items?: GitHubRepo[] };

  return (body.items ?? []).slice(0, limit).map((r) => ({
    id: `gh-${r.id}`,
    title: r.full_name,
    url: r.html_url,
    summary: r.description ?? '',
    source: 'github.com',
    stars: r.stargazers_count,
    forks: r.forks_count,
    ...(r.language ? { language: r.language } : {}),
    updatedAt: r.pushed_at,
    ...(r.topics?.length ? { topics: r.topics.slice(0, 5) } : {}),
  }));
}

/* ─── DOCUMENTATION ───────────────────────────────────────────────────── */

/**
 * Hosts that publish reference material rather than opinions about it.
 *
 * Used to re-rank, never to filter: a documentation search that returns
 * nothing because the right host is not on a hand-written list is worse than
 * one that returns a blog post in third place.
 */
const DOC_HOSTS = [
  'developer.mozilla.org', 'docs.python.org', 'nodejs.org', 'reactjs.org', 'react.dev',
  'docs.microsoft.com', 'learn.microsoft.com', 'docs.aws.amazon.com', 'cloud.google.com',
  'kubernetes.io', 'docker.com', 'postgresql.org', 'sqlite.org', 'redis.io',
  'typescriptlang.org', 'rust-lang.org', 'go.dev', 'java.com', 'oracle.com',
  'w3.org', 'whatwg.org', 'ietf.org', 'readthedocs.io', 'docs.rs', 'pkg.go.dev',
  'wikipedia.org', 'stackoverflow.com', 'github.io', 'gitbook.io', 'vitejs.dev',
];

function docScore(hit: SearchHit): number {
  let host = '';
  try { host = new URL(hit.url).hostname.replace(/^www\./, ''); } catch { return 0; }

  if (DOC_HOSTS.some((d) => host === d || host.endsWith(`.${d}`))) return 3;
  if (/(^|\.)docs?\./.test(host) || /\/docs?\//.test(hit.url)) return 2;
  if (/reference|manual|guide|api/i.test(hit.url)) return 1;
  return 0;
}

export async function searchDocs(query: string, limit = 12): Promise<Finding[]> {
  /* The word "documentation" in the query itself does most of the work; the
     re-rank below only settles the order of what comes back. */
  const hits = await webSearch(`${query} documentation`, limit * 2);

  return [...hits]
    .sort((a, b) => docScore(b) - docScore(a))
    .slice(0, limit)
    .map(toFinding);
}

/* ─── THE OPEN WEB ────────────────────────────────────────────────────── */

export async function searchWeb(query: string, limit = 12): Promise<Finding[]> {
  return (await webSearch(query, limit)).slice(0, limit).map(toFinding);
}

function toFinding(hit: SearchHit, i: number): Finding {
  let host = hit.url;
  try { host = new URL(hit.url).hostname.replace(/^www\./, ''); } catch { /* keep the raw url */ }
  return {
    id: `w-${i}-${hit.url}`,
    title: hit.title || host,
    url: hit.url,
    summary: hit.snippet ?? '',
    source: host,
  };
}

/* ─── CACHE ───────────────────────────────────────────────────────────── */

/**
 * Same query, same kind, same answer for a few minutes.
 *
 * Not a performance nicety. This page is a search box with a row of buttons
 * above it, so the obvious thing to do with it is run one query and click
 * through Repos / Docs / Web comparing them — three upstream requests in as
 * many seconds. DuckDuckGo rate-limits that: the first search returns
 * results, the next two return an empty page, and the tab the user just
 * clicked comes up blank for no reason they can see. Measured while building
 * this, not guessed at.
 *
 * Caching per (kind, query) means switching back to a tab is free and
 * re-running a search you just ran does not spend the budget again.
 */
const TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 60;
const cache = new Map<string, { at: number; value: SearchOutcome }>();

function cached(key: string): SearchOutcome | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > TTL_MS) { cache.delete(key); return null; }
  return hit.value;
}

function remember(key: string, value: SearchOutcome) {
  if (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, { at: Date.now(), value });
}

/* ─── THE ONE CALL THE ROUTE MAKES ────────────────────────────────────── */

/**
 * Never throws. A search that fails comes back as `ok: false` with a sentence
 * the page can render, because "GitHub is rate-limiting you" and "you are
 * offline" are things the user can act on, where a 500 is not.
 */
export async function discover(
  kind: SearchKind,
  query: string,
  limit = 12,
): Promise<SearchOutcome> {
  const q = query.trim();
  if (!q) return { ok: false, kind, query: '', results: [], error: 'Type something to search for.' };

  const key = `${kind}::${q.toLowerCase()}::${limit}`;
  const hit = cached(key);
  if (hit) return hit;

  try {
    const results =
      kind === 'repos' ? await searchRepos(q, limit)
      : kind === 'docs' ? await searchDocs(q, limit)
      : await searchWeb(q, limit);

    const value: SearchOutcome = { ok: true, kind, query: q, results };
    /* An empty result set is not cached. Upstream returns one both when there
       is genuinely nothing and when it is throttling us, and holding the
       second for five minutes would turn a one-second hiccup into a tab that
       stays empty until the user gives up on it. */
    if (results.length) remember(key, value);
    return value;
  } catch (e) {
    return { ok: false, kind, query: q, results: [], error: (e as Error).message };
  }
}
