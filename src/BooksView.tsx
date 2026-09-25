import React, { useCallback, useMemo, useRef, useState, useEffect } from 'react';
import {
  Search, Plus, Sparkles, BookOpen, Globe, ExternalLink, Loader2, WifiOff, Tag,
  Star, X, Check, LibraryBig, Minus, Trash2,
} from 'lucide-react';
import {
  coverFor, createShelfBook, deleteShelfBook, fetchShelf, searchBookCatalogue,
  semanticBookSearch, updateShelfBook, type BookResult,
} from './api';
import './BooksView.css';

export interface BookItem {
  id: string;
  title: string;
  author: string;
  category: string;
  progress: number;
  rating: number;
  coverColor: string;
  summary: string;
  pages: number;
}

type Filter = 'all' | 'reading' | 'completed';

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All books' },
  { id: 'reading', label: 'Reading' },
  { id: 'completed', label: 'Finished' },
];

const SEED_BOOKS: BookItem[] = [
  {
    id: 'b1',
    title: 'Designing Data-Intensive Applications',
    author: 'Martin Kleppmann',
    category: 'Engineering',
    progress: 74,
    rating: 5,
    coverColor: 'linear-gradient(135deg, #1E3A8A 0%, #3B82F6 100%)',
    summary: 'The definitive guide to the architecture of scalable, reliable, and maintainable systems, distributed data stores, and event-driven streaming.',
    pages: 560,
  },
  {
    id: 'b2',
    title: 'Building LLMs for Production',
    author: 'Chip Huyen',
    category: 'AI & Systems',
    progress: 45,
    rating: 5,
    coverColor: 'linear-gradient(135deg, #065F46 0%, #10B981 100%)',
    summary: 'Hands-on practical playbook for developing, fine-tuning, evaluating, and deploying production-grade large language model applications and agents.',
    pages: 380,
  },
  {
    id: 'b3',
    title: 'Clean Code',
    author: 'Robert C. Martin',
    category: 'Software Craft',
    progress: 100,
    rating: 4,
    coverColor: 'linear-gradient(135deg, #831843 0%, #EC4899 100%)',
    summary: 'Principles, patterns, and practices of writing clean, maintainable code with robust unit tests and refactoring workflows.',
    pages: 464,
  },
  {
    id: 'b4',
    title: 'Atomic Habits',
    author: 'James Clear',
    category: 'Personal Growth',
    progress: 100,
    rating: 5,
    coverColor: 'linear-gradient(135deg, #78350F 0%, #F59E0B 100%)',
    summary: 'An easy & proven framework for breaking bad behaviors and building good habits through small compounding daily increments.',
    pages: 320,
  },
];

export default function BooksView({
  onAskAI,
  offlineMode = false,
}: {
  onAskAI?: (prompt: string) => void;
  /** Mirrors the app's Online/Offline toggle. */
  offlineMode?: boolean;
}) {
  const [books, setBooks] = useState<BookItem[]>(SEED_BOOKS);
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>('b1');

  // Add Book Modal State
  const [isAddBookOpen, setIsAddBookOpen] = useState(false);
  const [newBookTitle, setNewBookTitle] = useState('');
  const [newBookAuthor, setNewBookAuthor] = useState('');
  const [newBookCategory, setNewBookCategory] = useState('Engineering');
  const [newBookPages, setNewBookPages] = useState('320');

  /* The search box does two jobs, and they are different jobs: typing filters
     the shelf you already have, and Enter goes looking for books you do not.
     Filtering has to stay instant, so the web search is never automatic - it
     runs on Enter, or on the button that says so. */
  const [webResults, setWebResults] = useState<BookResult[] | null>(null);
  const [webQuery, setWebQuery] = useState('');
  const [webBusy, setWebBusy] = useState(false);
  const [webError, setWebError] = useState<string | null>(null);
  const [webOffline, setWebOffline] = useState(false);

  /* Only the newest search may write results - a slow first query must not
     land on top of a fast second one. */
  const searchEpoch = useRef(0);

  const runWebSearch = useCallback(async (raw: string) => {
    const q = raw.trim();
    if (!q) return;

    searchEpoch.current += 1;
    const epoch = searchEpoch.current;

    setWebBusy(true);
    setWebError(null);
    setWebOffline(false);
    setWebQuery(q);

    const out = await searchBookCatalogue(q, 12);
    if (searchEpoch.current !== epoch) return;

    setWebBusy(false);
    setWebOffline(Boolean(out.offline));
    setWebError(out.ok ? null : out.error ?? 'The search failed.');
    setWebResults(out.books);
  }, []);

  const clearWebSearch = () => {
    searchEpoch.current += 1;
    setWebResults(null);
    setWebQuery('');
    setWebError(null);
    setWebOffline(false);
    setWebBusy(false);
  };

  const [semanticMode, setSemanticMode] = useState(false);
  const [semanticBusy, setSemanticBusy] = useState(false);

  /**
   * Load the shelf from the backend.
   *
   * Only replaces the seeded demo books when the backend actually has some:
   * an empty library should show the four examples rather than an empty page
   * that looks like a failure to load.
   */
  const fetchBooks = useCallback(async () => {
    const rows = await fetchShelf();
    if (rows && rows.length > 0) {
      setBooks(rows);
      setSelectedId((cur) => (cur && rows.some((b) => b.id === cur) ? cur : rows[0].id));
    }
  }, []);

  const runSemanticSearch = useCallback(async (raw: string) => {
    const q = raw.trim();
    if (!q) {
      setSemanticMode(false);
      fetchBooks();
      return;
    }
    setSemanticBusy(true);
    const rows = await semanticBookSearch(q);
    if (rows) {
      setBooks(rows);
      setSemanticMode(true);
      if (rows.length > 0) setSelectedId(rows[0].id);
    }
    setSemanticBusy(false);
  }, [fetchBooks]);

  const matchesSearch = (b: BookItem) => {
    if (semanticMode) return true;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      b.title.toLowerCase().includes(q) ||
      b.author.toLowerCase().includes(q) ||
      b.category.toLowerCase().includes(q) ||
      b.summary.toLowerCase().includes(q)
    );
  };

  const counts = useMemo(
    () => ({
      all: books.filter(matchesSearch).length,
      reading: books.filter((b) => matchesSearch(b) && b.progress < 100).length,
      completed: books.filter((b) => matchesSearch(b) && b.progress === 100).length,
    }),
    [books, search, semanticMode]
  );

  const filtered = books.filter((b) => {
    if (!matchesSearch(b)) return false;
    if (filter === 'reading') return b.progress < 100;
    if (filter === 'completed') return b.progress === 100;
    return true;
  });

  /* Derived rather than stored, so a book that is filtered or deleted away
     cannot leave the panel showing something no longer on screen. */
  const selected = books.find((b) => b.id === selectedId) ?? null;

  useEffect(() => {
    fetchBooks();
  }, [fetchBooks]);

  /**
   * Add a book, and keep it.
   *
   * It used to be added to React state alone, so every book the user entered
   * was gone on the next reload — the shelf could only ever show the four
   * seeded examples. The row goes to the backend first and the answer is what
   * lands on the shelf, so the id on screen is the id in the database.
   *
   * The optimistic insert stays, because a shelf that waits for a round trip
   * before showing the book you just typed feels broken.
   */
  const handleCreateBook = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newBookTitle.trim();
    if (!title) return;

    const draft: BookItem = {
      id: `pending-${Date.now()}`,
      title,
      author: newBookAuthor.trim() || 'Unknown author',
      category: newBookCategory.trim() || 'General',
      progress: 0,
      rating: 0,
      coverColor: coverFor(title),
      summary: 'Newly added. Track your reading here, and ask Sakhi about it once you start.',
      pages: Number(newBookPages) || 300,
    };

    setBooks((prev) => [draft, ...prev]);
    setSelectedId(draft.id);
    setIsAddBookOpen(false);
    setNewBookTitle('');
    setNewBookAuthor('');
    setNewBookPages('320');

    const saved = await createShelfBook({
      title: draft.title,
      author: draft.author,
      category: draft.category,
      pages: draft.pages,
      summary: draft.summary,
      coverColor: draft.coverColor,
    });

    if (saved) {
      setBooks((prev) => prev.map((b) => (b.id === draft.id ? { ...saved } : b)));
      setSelectedId((cur) => (cur === draft.id ? saved.id : cur));
    } else {
      /* The backend is not there. The book stays on screen for this session
         rather than vanishing under the user, and says so. */
      setSaveNote('Saved to this session only — the backend did not answer.');
    }
  };

  /* ── Editing a book on the shelf ──────────────────────────────────────
     Progress and rating are the two things a reading list exists to hold,
     and neither could be changed until now: a book was added at 0% and sat
     there forever. Both write through the same path — state first so the
     control answers the click, then the row, then the answer wins. */

  const [saveNote, setSaveNote] = useState<string | null>(null);

  useEffect(() => {
    if (!saveNote) return;
    const t = setTimeout(() => setSaveNote(null), 4000);
    return () => clearTimeout(t);
  }, [saveNote]);

  const patchBook = useCallback(async (id: string, patch: Partial<BookItem>) => {
    setBooks((prev) => prev.map((b) => (b.id === id ? { ...b, ...patch } : b)));
    /* A book that never reached the backend has no row to update. */
    if (id.startsWith('pending-')) return;
    const saved = await updateShelfBook(id, patch);
    if (saved) setBooks((prev) => prev.map((b) => (b.id === id ? { ...saved } : b)));
  }, []);

  const removeBook = useCallback(async (b: BookItem) => {
    if (!window.confirm(`Remove "${b.title}" from your library?`)) return;
    setBooks((prev) => prev.filter((x) => x.id !== b.id));
    setSelectedId((cur) => (cur === b.id ? null : cur));
    if (!b.id.startsWith('pending-')) await deleteShelfBook(b.id);
  }, []);

  /* One number the shelf can be summarised by. Kept here rather than in the
     markup so the header does not have to walk the list twice. */
  const shelfStats = useMemo(() => {
    const done = books.filter((b) => b.progress === 100).length;
    const pages = books.reduce((n, b) => n + (b.pages || 0), 0);
    return { total: books.length, done, pages };
  }, [books]);

  return (
    <div className="books-root stagger-1">
      <header className="books-header">
        <div className="books-head-left">
          <h2 className="books-title">Books</h2>
          <p className="books-subtitle">
            {shelfStats.total === 0
              ? 'Your library, reading progress, and the notes Sakhi has taken on each one.'
              : `${shelfStats.total} ${shelfStats.total === 1 ? 'book' : 'books'} · ${shelfStats.done} finished · ${shelfStats.pages.toLocaleString()} pages`}
          </p>
        </div>

        {/* One field, two jobs, and the second one on a button rather than a
            keystroke you have to be told about. Typing filters the shelf;
            the two icons search your books by meaning, or the web for books
            you do not own. */}
        <div className="books-head-right">
          <div className="books-search">
            <Search size={15} />
            <input
              type="text"
              placeholder="Search your library…"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                if (e.target.value.trim() === '' && semanticMode) {
                  setSemanticMode(false);
                  fetchBooks();
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') runSemanticSearch(search);
                if (e.key === 'Escape') {
                  if (webResults) clearWebSearch();
                  if (semanticMode) {
                    setSearch('');
                    setSemanticMode(false);
                    fetchBooks();
                  } else {
                    setSearch('');
                  }
                }
              }}
              aria-label="Search your library"
            />

            {search.trim() && (
              <div className="books-search-actions">
                <button
                  className="books-sbtn"
                  onClick={() => runSemanticSearch(search)}
                  disabled={semanticBusy}
                  title="Search your own books by meaning, not just by title"
                  aria-label="Search by meaning"
                >
                  {semanticBusy ? <Loader2 size={14} className="books-spin" /> : <Sparkles size={14} />}
                </button>
                <button
                  className="books-sbtn"
                  onClick={() => runWebSearch(search)}
                  disabled={webBusy}
                  title={
                    offlineMode
                      ? 'Offline — the web catalogue is unavailable'
                      : 'Search the web catalogue for books on this topic'
                  }
                  aria-label="Search the web catalogue"
                >
                  {webBusy ? <Loader2 size={14} className="books-spin" /> : <Globe size={14} />}
                </button>
                <button
                  className="books-sbtn"
                  onClick={() => {
                    setSearch('');
                    if (semanticMode) { setSemanticMode(false); fetchBooks(); }
                    if (webResults) clearWebSearch();
                  }}
                  title="Clear"
                  aria-label="Clear search"
                >
                  <X size={14} />
                </button>
              </div>
            )}
          </div>

          <button className="books-add-btn" onClick={() => setIsAddBookOpen(true)}>
            <Plus size={16} /> <span>Add book</span>
          </button>
        </div>
      </header>

      {/* The semantic pass reorders the shelf itself, which is invisible
          unless it says so — the shelf looked identical, just shuffled. */}
      {semanticMode && (
        <div className="books-mode">
          <Sparkles size={13} />
          Sorted by what these books are about, not by title.
          <button onClick={() => { setSearch(''); setSemanticMode(false); fetchBooks(); }}>
            Back to the shelf
          </button>
        </div>
      )}

      {saveNote && (
        <div className="books-note" role="status">
          <WifiOff size={13} />
          {saveNote}
        </div>
      )}

      <div className="books-filters">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            className={`books-filter ${filter === f.id ? 'is-active' : ''}`}
            onClick={() => setFilter(f.id)}
          >
            {f.label}
            <span className="books-filter-count">{counts[f.id]}</span>
          </button>
        ))}
      </div>

      <div className="books-body">
        <div className="books-list">
          {/* Results from the web sit ABOVE the shelf, because they are what
              was just asked for. The shelf stays underneath, unchanged - a
              search never replaces the library, it answers alongside it. */}
          {(webBusy || webResults || webError) && (
            <section className="books-web" aria-live="polite">
              <div className="books-web-head">
                <h3>
                  <Globe size={14} /> From the web
                  {webQuery && <span className="books-web-q">{webQuery}</span>}
                </h3>
                <button className="books-web-clear" onClick={clearWebSearch}>
                  Clear
                </button>
              </div>

              {webBusy && (
                <div className="books-web-status">
                  <Loader2 size={14} className="books-spin" />
                  Searching the catalogue…
                </div>
              )}

              {!webBusy && webOffline && (
                <div className="books-web-status books-web-status--offline">
                  <WifiOff size={14} />
                  {webError}
                </div>
              )}

              {!webBusy && webError && !webOffline && (
                <div className="books-web-status books-web-status--error">{webError}</div>
              )}

              {!webBusy && !webError && webResults?.length === 0 && (
                <div className="books-web-status">No books found for that.</div>
              )}

              {!webBusy && webResults && webResults.length > 0 && (
                <div className="books-web-grid">
                  {webResults.map((b) => (
                    <article key={b.id} className="web-book">
                      <div className="web-book-cover">
                        {b.thumbnail ? (
                          <img src={b.thumbnail} alt="" loading="lazy" />
                        ) : (
                          <BookOpen size={20} />
                        )}
                      </div>

                      <div className="web-book-body">
                        <h4 className="web-book-title">{b.title}</h4>
                        <p className="web-book-meta">
                          {b.authors.length ? b.authors.join(', ') : 'Unknown author'}
                          {b.publishedYear ? ` · ${b.publishedYear}` : ''}
                          {b.pageCount ? ` · ${b.pageCount}p` : ''}
                        </p>

                        {b.intro ? (
                          <p className="web-book-intro">{b.intro}</p>
                        ) : (
                          <p className="web-book-intro web-book-intro--none">
                            No description published for this edition.
                          </p>
                        )}

                        <div className="web-book-foot">
                          {/* A null price means the catalogue publishes none.
                              Said plainly, never shown as free or as zero. */}
                          <span className={`web-book-price ${b.price ? '' : 'is-unknown'}`}>
                            <Tag size={12} />
                            {b.price ?? 'Price not listed'}
                          </span>

                          <div className="web-book-links">
                            {b.buyUrl && (
                              <a href={b.buyUrl} target="_blank" rel="noopener noreferrer">
                                Buy <ExternalLink size={11} />
                              </a>
                            )}
                            {b.url && (
                              <a href={b.url} target="_blank" rel="noopener noreferrer">
                                Details <ExternalLink size={11} />
                              </a>
                            )}
                            {onAskAI && (
                              <button
                                type="button"
                                onClick={() =>
                                  onAskAI(
                                    `What is "${b.title}"${
                                      b.authors.length ? ` by ${b.authors.join(', ')}` : ''
                                    } about, and who is it for?`
                                  )
                                }
                              >
                                <Sparkles size={11} /> Ask
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          )}

          <div className="books-grid">
            {filtered.map((b) => (
              <button
                key={b.id}
                type="button"
                className={`book-card ${selectedId === b.id ? 'is-selected' : ''}`}
                onClick={() => setSelectedId(b.id)}
                aria-pressed={selectedId === b.id}
              >
                {/* The cover IS the card. It used to be a small tile inside a
                    bordered box, with the progress bar in a third box below —
                    three nested rectangles to show one book. */}
                <div className="book-cover" style={{ background: b.coverColor }}>
                  <span className="book-spine" />
                  <span className="book-cover-category">{b.category}</span>

                  {b.progress === 100 && (
                    <span className="book-done" title="Finished"><Check size={12} /></span>
                  )}

                  <div className="book-cover-text">
                    <h3 className="book-cover-title">{b.title}</h3>
                    <p className="book-cover-author">{b.author}</p>
                  </div>

                  {/* Pinned to the cover's bottom edge, so the shelf reads as
                      a row of spines with a progress line under each. */}
                  <div className="book-progress-track" title={`${b.progress}% read`}>
                    <div
                      className={`book-progress-fill ${b.progress === 100 ? 'is-done' : ''}`}
                      style={{ width: `${b.progress}%` }}
                    />
                  </div>
                </div>

                <div className="book-meta">
                  <span className="book-stars" aria-label={`${b.rating} out of 5`}>
                    {[1, 2, 3, 4, 5].map((n) => (
                      <Star key={n} size={11} className={n <= b.rating ? 'is-on' : ''} />
                    ))}
                  </span>
                  <span className="book-pct">
                    {b.progress === 100 ? 'Finished' : `${b.progress}%`}
                  </span>
                </div>
              </button>
            ))}

            {filtered.length === 0 && (
              <div className="books-empty books-empty--shelf">
                <LibraryBig size={26} />
                <strong>{search.trim() ? 'Nothing matches' : 'The shelf is empty'}</strong>
                <span>
                  {search.trim()
                    ? `No book matches “${search.trim()}”. Try the web catalogue for books you do not own yet.`
                    : 'Add a book to start building the library.'}
                </span>
                {!search.trim() && (
                  <button className="books-add-btn" onClick={() => setIsAddBookOpen(true)}>
                    <Plus size={16} /> <span>Add book</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        <aside className="books-detail">
          {selected ? (
            <>
              <div className="books-detail-cover" style={{ background: selected.coverColor }}>
                <span className="book-spine" />
                <div>
                  <span className="books-detail-cat">{selected.category}</span>
                  <h3>{selected.title}</h3>
                  <p>{selected.author}</p>
                </div>
              </div>

              {/* The number people actually came for, given the room to be
                  read: a ring rather than a 3px bar in a stat grid. */}
              <div className="books-ring-row">
                <div
                  className="books-ring"
                  style={{ ['--pct' as string]: `${selected.progress * 3.6}deg` }}
                >
                  <span>{selected.progress}<i>%</i></span>
                </div>
                <div className="books-ring-text">
                  <strong>{selected.progress === 100 ? 'Finished' : 'In progress'}</strong>
                  <span>
                    {selected.progress === 100
                      ? `All ${selected.pages} pages`
                      : `About ${Math.round((selected.pages * selected.progress) / 100)} of ${selected.pages} pages`}
                  </span>

                  {/* The stars were a read-only label on a rating nothing
                      could ever set. They are buttons now, and clicking the
                      star already lit clears the rating — which is the only
                      way back to "not rated" in a five-star control. */}
                  <span className="books-stars-lg" aria-label={`${selected.rating} out of 5`}>
                    {[1, 2, 3, 4, 5].map((n) => (
                      <button
                        key={n}
                        type="button"
                        className={`books-star-btn ${n <= selected.rating ? 'is-on' : ''}`}
                        onClick={() => void patchBook(selected.id, { rating: selected.rating === n ? 0 : n })}
                        title={selected.rating === n ? 'Clear rating' : `Rate ${n} of 5`}
                        aria-label={selected.rating === n ? 'Clear rating' : `Rate ${n} out of 5`}
                      >
                        <Star size={15} className={n <= selected.rating ? 'is-on' : ''} />
                      </button>
                    ))}
                  </span>
                </div>
              </div>

              {/* ── Where you are in it ───────────────────────────────────
                  A reading list whose progress cannot be moved is a list of
                  books, not a reading list. The slider is the coarse pass,
                  the two nudges land on an exact page, and Finished is the
                  one people reach for most. */}
              <div className="books-progress-edit">
                <div className="books-progress-head">
                  <label htmlFor="books-progress-range">Reading progress</label>
                  <span className="books-progress-pages">
                    page {Math.round((selected.pages * selected.progress) / 100)} of {selected.pages}
                  </span>
                </div>

                <div className="books-progress-controls">
                  <button
                    type="button"
                    className="books-nudge"
                    onClick={() => void patchBook(selected.id, { progress: Math.max(0, selected.progress - 5) })}
                    disabled={selected.progress === 0}
                    title="Back five percent"
                    aria-label="Back five percent"
                  >
                    <Minus size={14} />
                  </button>

                  <input
                    id="books-progress-range"
                    className="books-progress-range"
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={selected.progress}
                    style={{ ['--fill' as string]: `${selected.progress}%` }}
                    onChange={(e) => void patchBook(selected.id, { progress: Number(e.target.value) })}
                    aria-label={`Reading progress, ${selected.progress} percent`}
                  />

                  <button
                    type="button"
                    className="books-nudge"
                    onClick={() => void patchBook(selected.id, { progress: Math.min(100, selected.progress + 5) })}
                    disabled={selected.progress === 100}
                    title="Forward five percent"
                    aria-label="Forward five percent"
                  >
                    <Plus size={14} />
                  </button>
                </div>

                <button
                  type="button"
                  className={`books-finish ${selected.progress === 100 ? 'is-on' : ''}`}
                  onClick={() => void patchBook(selected.id, { progress: selected.progress === 100 ? 0 : 100 })}
                >
                  <Check size={13} />
                  {selected.progress === 100 ? 'Finished — mark unread' : 'Mark as finished'}
                </button>
              </div>

              <div className="books-detail-block">
                <h4>Summary</h4>
                <p>{selected.summary}</p>
              </div>

              {onAskAI && (
                <div className="books-actions">
                  <button
                    className="books-ask-btn"
                    onClick={() =>
                      onAskAI(
                        `Summarise the key insights from "${selected.title}" by ${selected.author}.`
                      )
                    }
                  >
                    <Sparkles size={16} /> Ask about this book
                  </button>

                  {/* The three follow-ups people actually ask next, so the
                      panel is somewhere to start work rather than a card to
                      read. */}
                  <div className="books-followups">
                    {[
                      ['Explain it simply', `Explain the core argument of "${selected.title}" as if I have never read it.`],
                      ['Key takeaways', `Give me the five ideas from "${selected.title}" that are worth remembering, each in one line.`],
                      ['What next', `I have read ${selected.progress}% of "${selected.title}". What should I read next, and why?`],
                    ].map(([label, prompt]) => (
                      <button key={label} onClick={() => onAskAI(prompt)}>{label}</button>
                    ))}
                  </div>
                </div>
              )}

              {/* Last, quiet, and confirmed: a shelf you cannot take a book
                  off is a shelf that only fills up. */}
              <button
                type="button"
                className="books-remove"
                onClick={() => void removeBook(selected)}
              >
                <Trash2 size={13} /> Remove from library
              </button>
            </>
          ) : (
            <div className="books-empty">
              <BookOpen size={22} />
              <strong>No book selected</strong>
              <span>Pick one to see its summary and reading notes.</span>
            </div>
          )}
        </aside>
      </div>

      {/* ─── ADD BOOK MODAL ─────────────────────────────────── */}
      {isAddBookOpen && (
        <div className="books-modal-overlay" onClick={() => setIsAddBookOpen(false)}>
          <div className="books-modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="books-modal-head">
              <h3 className="books-modal-title">Add Book to Library</h3>
              <button
                type="button"
                className="books-modal-close"
                onClick={() => setIsAddBookOpen(false)}
                title="Close"
              >
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleCreateBook} className="books-modal-form">
              <div className="books-form-group">
                <label>Book Title</label>
                <input
                  type="text"
                  placeholder="e.g. Designing Data-Intensive Applications"
                  value={newBookTitle}
                  onChange={(e) => setNewBookTitle(e.target.value)}
                  autoFocus
                  required
                />
              </div>
              <div className="books-form-group">
                <label>Author</label>
                <input
                  type="text"
                  placeholder="e.g. Martin Kleppmann"
                  value={newBookAuthor}
                  onChange={(e) => setNewBookAuthor(e.target.value)}
                />
              </div>
              <div className="books-form-group">
                <label>Category</label>
                <input
                  type="text"
                  placeholder="e.g. Engineering, AI, Systems"
                  value={newBookCategory}
                  onChange={(e) => setNewBookCategory(e.target.value)}
                />
              </div>
              <div className="books-form-group">
                <label>Page Count</label>
                <input
                  type="number"
                  placeholder="e.g. 450"
                  value={newBookPages}
                  onChange={(e) => setNewBookPages(e.target.value)}
                />
              </div>
              <div className="books-modal-foot">
                <button
                  type="button"
                  className="books-btn-cancel"
                  onClick={() => setIsAddBookOpen(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="books-btn-submit">
                  Add to Library
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
