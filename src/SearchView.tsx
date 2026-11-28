import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BookOpen, ExternalLink, FileText, GitFork, Globe, Library, Loader2, Search as SearchIcon,
  Sparkles, Star, X,
} from 'lucide-react';
import {
  discoverSearch, searchBookCatalogue,
  type BookResult, type Finding, type SearchKind, type SearchOutcome,
} from './api';
import BooksView from './BooksView';
import JellyRadio from './components/ui/JellyRadio';
import './SearchView.css';

/**
 * Search — one query, several places to ask it.
 *
 * ── Why the kind is a row of buttons and not a dropdown ─────────────────
 * "react state management" means a different thing depending on what you are
 * after: the repositories that implement it, the documentation that defines
 * it, or what the web says about it. Those are not filters on one ranked
 * list — they are ranked by different signals (stars, host authority,
 * relevance) and come from different places. Putting them behind a select
 * hides the fact that there is more than one answer; a visible row invites
 * running the same query through each, which is the point of the page.
 *
 * The query survives every switch, so comparing is one click and never a
 * retype.
 *
 * ── Why the library is one of the buttons ───────────────────────────────
 * This page replaced the Books page. The shelf did not stop existing, it
 * stopped being the whole page — so it is the last button rather than a
 * feature that was deleted to make room.
 */

const KINDS: { id: SearchKind; label: string; icon: React.ElementType; blurb: string }[] = [
  { id: 'repos', label: 'Repositories', icon: GitFork, blurb: 'Code on GitHub, most-starred first' },
  { id: 'docs', label: 'Documentation', icon: FileText, blurb: 'Reference material, official sources first' },
  { id: 'web', label: 'Sources', icon: Globe, blurb: 'The open web' },
  { id: 'books', label: 'Books', icon: BookOpen, blurb: 'The published catalogue' },
  { id: 'library', label: 'My library', icon: Library, blurb: 'The shelf you already own' },
];

/** "58,726" — a star count is read as a magnitude, so it wants separators. */
const num = (n: number) => n.toLocaleString();

/** "3 days ago". Repos are judged on whether anyone still touches them. */
function ago(iso: string): string {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (!Number.isFinite(days) || days < 0) return '';
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days}d ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

function RepoRow({ r, onAsk }: { r: Finding; onAsk?: (p: string) => void }) {
  return (
    <article className="sv-row sv-row--repo">
      <a className="sv-row-main" href={r.url} target="_blank" rel="noreferrer noopener">
        <h3 className="sv-title">{r.title}</h3>
        {r.summary && <p className="sv-summary">{r.summary}</p>}
        <div className="sv-meta">
          {r.stars != null && <span className="sv-stars"><Star size={12} /> {num(r.stars)}</span>}
          {r.forks != null && <span><GitFork size={12} /> {num(r.forks)}</span>}
          {r.language && <span className="sv-lang">{r.language}</span>}
          {r.updatedAt && <span>updated {ago(r.updatedAt)}</span>}
        </div>
        {r.topics?.length ? (
          <div className="sv-topics">
            {r.topics.map((t) => <span key={t} className="sv-topic">{t}</span>)}
          </div>
        ) : null}
      </a>
      <div className="sv-row-actions">
        {onAsk && (
          <button
            type="button"
            className="sv-ask"
            onClick={() => onAsk(`What is the GitHub repository ${r.title} for, and when would I use it over the alternatives?`)}
            title="Ask Sakhi about this repository"
          >
            <Sparkles size={12} /> Ask
          </button>
        )}
        <a className="sv-open" href={r.url} target="_blank" rel="noreferrer noopener" title="Open on GitHub">
          <ExternalLink size={13} />
        </a>
      </div>
    </article>
  );
}

function LinkRow({ r, onAsk }: { r: Finding; onAsk?: (p: string) => void }) {
  return (
    <article className="sv-row">
      <a className="sv-row-main" href={r.url} target="_blank" rel="noreferrer noopener">
        <span className="sv-source">
          <img
            src={`https://www.google.com/s2/favicons?domain=${r.source}&sz=32`}
            alt=""
            loading="lazy"
            onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }}
          />
          {r.source}
        </span>
        <h3 className="sv-title">{r.title}</h3>
        {r.summary && <p className="sv-summary">{r.summary}</p>}
      </a>
      <div className="sv-row-actions">
        {onAsk && (
          <button
            type="button"
            className="sv-ask"
            onClick={() => onAsk(`Summarise what this page says and whether it is worth reading: ${r.url}`)}
            title="Ask Sakhi about this page"
          >
            <Sparkles size={12} /> Ask
          </button>
        )}
        <a className="sv-open" href={r.url} target="_blank" rel="noreferrer noopener" title="Open">
          <ExternalLink size={13} />
        </a>
      </div>
    </article>
  );
}

function BookRow({ b, onAsk }: { b: BookResult; onAsk?: (p: string) => void }) {
  return (
    <article className="sv-row sv-row--book">
      <div className="sv-cover">
        {b.thumbnail ? <img src={b.thumbnail} alt="" loading="lazy" /> : <BookOpen size={18} />}
      </div>
      <div className="sv-row-main">
        <h3 className="sv-title">{b.title}</h3>
        <p className="sv-meta-line">
          {b.authors.length ? b.authors.join(', ') : 'Unknown author'}
          {b.publishedYear ? ` · ${b.publishedYear}` : ''}
          {b.pageCount ? ` · ${b.pageCount}p` : ''}
        </p>
        {b.intro && <p className="sv-summary">{b.intro}</p>}
      </div>
      <div className="sv-row-actions">
        {onAsk && (
          <button
            type="button"
            className="sv-ask"
            onClick={() => onAsk(`What is "${b.title}"${b.authors.length ? ` by ${b.authors.join(', ')}` : ''} about, and who is it for?`)}
          >
            <Sparkles size={12} /> Ask
          </button>
        )}
        {(b.buyUrl || b.url) && (
          <a className="sv-open" href={(b.buyUrl || b.url)!} target="_blank" rel="noreferrer noopener" title="Open">
            <ExternalLink size={13} />
          </a>
        )}
      </div>
    </article>
  );
}

export default function SearchView({
  onAskAI,
  offlineMode = false,
}: {
  onAskAI?: (prompt: string) => void;
  offlineMode?: boolean;
}) {
  const [kind, setKind] = useState<SearchKind>('repos');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<SearchOutcome | null>(null);
  const [books, setBooks] = useState<BookResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The query the results on screen belong to, so a stale list is obvious. */
  const [ranFor, setRanFor] = useState('');

  const inputRef = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  const run = useCallback(async (k: SearchKind, raw: string) => {
    const q = raw.trim();
    if (!q || k === 'library') return;

    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;

    setBusy(true);
    setError(null);
    setRanFor(q);

    if (k === 'books') {
      const out = await searchBookCatalogue(q, 14);
      if (ctl.signal.aborted) return;
      setOutcome(null);
      setBooks(out.books);
      setError(out.ok ? null : out.error ?? 'The search failed.');
    } else {
      const out = await discoverSearch(k, q, ctl.signal);
      if (ctl.signal.aborted) return;
      setBooks(null);
      setOutcome(out);
      setError(out.ok ? null : out.error ?? 'The search failed.');
    }
    setBusy(false);
  }, []);

  /* Switching kind re-runs the query that is already typed. That is the whole
     reason the kinds are buttons: the comparison is the feature, and making
     the user press Enter again after every switch would bury it. */
  const pick = (k: SearchKind) => {
    setKind(k);
    if (k !== 'library' && query.trim()) void run(k, query);
  };

  const active = KINDS.find((k) => k.id === kind)!;
  const rows = outcome?.results ?? [];
  const stale = ranFor && query.trim() && ranFor !== query.trim();

  if (kind === 'library') {
    return (
      <div className="sv-root">
        <Header
          kinds={KINDS}
          kind={kind}
          pick={pick}
          query={query}
          setQuery={setQuery}
          onSubmit={() => void run(kind, query)}
          busy={busy}
          inputRef={inputRef}
          blurb={active.blurb}
        />
        <div className="sv-library">
          <BooksView onAskAI={onAskAI} offlineMode={offlineMode} />
        </div>
      </div>
    );
  }

  return (
    <div className="sv-root">
      <Header
        kinds={KINDS}
        kind={kind}
        pick={pick}
        query={query}
        setQuery={setQuery}
        onSubmit={() => void run(kind, query)}
        busy={busy}
        inputRef={inputRef}
        blurb={active.blurb}
      />

      <div className="sv-body">
        {busy && (
          <p className="sv-state"><Loader2 size={15} className="sv-spin" /> Searching {active.label.toLowerCase()}…</p>
        )}

        {!busy && error && <p className="sv-state is-bad">{error}</p>}

        {!busy && !error && !ranFor && (
          <div className="sv-empty">
            <SearchIcon size={26} strokeWidth={1.4} />
            <strong>Search {active.label.toLowerCase()}</strong>
            <span>{active.blurb}. The query stays put when you switch, so the same
              question can be asked of each.</span>
          </div>
        )}

        {!busy && !error && ranFor && !rows.length && !books?.length && (
          <p className="sv-state">Nothing found for “{ranFor}”.</p>
        )}

        {stale && !busy && (
          <p className="sv-stale">Showing results for “{ranFor}” — press Enter to search again.</p>
        )}

        {!busy && books && books.length > 0 && (
          <div className="sv-list">
            {books.map((b) => <BookRow key={b.id} b={b} onAsk={onAskAI} />)}
          </div>
        )}

        {!busy && rows.length > 0 && (
          <div className="sv-list">
            {rows.map((r) =>
              kind === 'repos'
                ? <RepoRow key={r.id} r={r} onAsk={onAskAI} />
                : <LinkRow key={r.id} r={r} onAsk={onAskAI} />,
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Header({
  kinds, kind, pick, query, setQuery, onSubmit, busy, inputRef, blurb,
}: {
  kinds: typeof KINDS;
  kind: SearchKind;
  pick: (k: SearchKind) => void;
  query: string;
  setQuery: (v: string) => void;
  onSubmit: () => void;
  busy: boolean;
  inputRef: React.RefObject<HTMLInputElement>;
  blurb: string;
}) {
  return (
    <header className="sv-head">
      {/* Title on the left, the search box in the top-right corner — the same
          row, so the page starts with its results rather than its chrome. */}
      <div className="sv-head-row">
      <div className="sv-head-top">
        <h2 className="sv-h2">Search</h2>
        <p className="sv-sub">{blurb}</p>
      </div>

      <form
        className="sv-searchbar"
        onSubmit={(e) => { e.preventDefault(); onSubmit(); }}
        role="search"
      >
        <SearchIcon size={16} strokeWidth={1.8} />
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search repos, docs, sources, books…"
          aria-label="Search"
          /* The browser's own clear button collides with ours. */
          className="sv-input"
        />
        {query && (
          <button type="button" className="sv-clear" onClick={() => setQuery('')} aria-label="Clear">
            <X size={14} />
          </button>
        )}
        <button type="submit" className="sv-go" disabled={busy || !query.trim()}>
          {busy ? <Loader2 size={14} className="sv-spin" /> : 'Search'}
        </button>
      </form>
      </div>

      {/* Five places to ask the same question — a radiogroup, which is what
          JellyRadio is. The icons ride along as each item's own `icon`, so a
          chip still says what it searches. */}
      <JellyRadio
        className="sv-kinds jelly-radio--sakhi"
        ariaLabel="What to search"
        items={kinds.map((k) => {
          const Icon = k.icon;
          return { value: k.id, label: k.label, icon: <Icon size={14} strokeWidth={1.7} /> };
        })}
        value={kind}
        onChange={(v) => pick(v as SearchKind)}
        size="md"
        gap={6}
        radius={999}
        chipColor="var(--bg-active)"
        activeColor="var(--text-1)"
        textColor="var(--text-2)"
        activeTextColor="var(--text-on-active, #090a0f)"
      />
    </header>
  );
}
