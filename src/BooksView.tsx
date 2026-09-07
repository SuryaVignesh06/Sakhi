import React, { useCallback, useMemo, useRef, useState, useEffect } from 'react';
import {
  Search, Plus, Sparkles, BookOpen, Globe, ExternalLink, Loader2, WifiOff, Tag,
} from 'lucide-react';
import { searchBookCatalogue, type BookResult } from './api';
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

export default function BooksView({
  onAskAI,
  offlineMode = false,
}: {
  onAskAI?: (prompt: string) => void;
  /** Mirrors the app's Online/Offline toggle. */
  offlineMode?: boolean;
}) {
  const [books, setBooks] = useState<BookItem[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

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

  const fetchBooks = useCallback(() => {
    fetch('http://localhost:3007/api/books')
      .then(res => res.json())
      .then(data => {
        if (data.books) {
          setBooks(data.books);
          if (data.books.length > 0 && !selectedId) {
            setSelectedId(data.books[0].id);
          }
        }
      })
      .catch(err => console.error('Failed to load books:', err));
  }, [selectedId]);

  const runSemanticSearch = useCallback(async (raw: string) => {
    const q = raw.trim();
    if (!q) {
      setSemanticMode(false);
      fetchBooks();
      return;
    }
    setSemanticBusy(true);
    try {
      const res = await fetch('http://localhost:3007/api/books/semantic_search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: q })
      });
      if (res.ok) {
        const data = await res.json();
        setBooks(data.books || []);
        setSemanticMode(true);
        if (data.books?.length > 0) {
          setSelectedId(data.books[0].id);
        }
      }
    } catch (e) {
      console.error('Semantic search failed:', e);
    } finally {
      setSemanticBusy(false);
    }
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

  const addBook = async () => {
    const title = window.prompt('Book title')?.trim();
    if (!title) return;
    const author = window.prompt('Author')?.trim() || 'Unknown author';
    
    try {
      const res = await fetch('http://localhost:3007/api/books', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          title, 
          author,
          category: 'General',
          summary: 'Newly added — no reading notes yet.',
          pages: 300,
          coverColor: 'linear-gradient(135deg, #1f4037 0%, #2c5364 100%)'
        })
      });
      const data = await res.json();
      if (data.book) {
        setBooks(prev => [data.book, ...prev]);
        setSelectedId(data.book.id);
      }
    } catch (err) {
      console.error('Failed to add book:', err);
    }
  };

  return (
    <div className="books-root stagger-1">
      <header className="books-header">
        <div>
          <h2 className="books-title">
            <BookOpen size={20} color="var(--accent)" /> Books
          </h2>
          <p className="books-subtitle">
            Your library, reading progress, and the notes Sakhi has taken on each one.
          </p>
        </div>

        <div className="books-header-actions">
          <div className="books-search">
            <Search size={15} />
            <input
              type="text"
              placeholder="Filter title, or press Enter for semantic search..."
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
                  }
                }
              }}
              aria-label="Search your library, or press Enter to search by context"
            />
          </div>
          <button
            className="books-web-btn"
            onClick={() => runSemanticSearch(search)}
            disabled={!search.trim() || semanticBusy}
            title="Search your local books using AI context"
          >
            {semanticBusy ? <Loader2 size={16} className="books-spin" /> : <Sparkles size={16} />}
            <span>AI Search</span>
          </button>
          <button
            className="books-web-btn"
            onClick={() => runWebSearch(search)}
            disabled={!search.trim() || webBusy}
            title={
              offlineMode
                ? 'Offline — the web catalogue is unavailable'
                : 'Search the web catalogue for books on this topic'
            }
          >
            {webBusy ? <Loader2 size={16} className="books-spin" /> : <Globe size={16} />}
            <span>Web</span>
          </button>
          <button className="books-add-btn" onClick={addBook}>
            <Plus size={16} /> <span>Add Book</span>
          </button>
        </div>
      </header>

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
                <div className="book-cover" style={{ background: b.coverColor }}>
                  <span className="book-cover-category">{b.category}</span>
                  <div>
                    <h3 className="book-cover-title">{b.title}</h3>
                    <p className="book-cover-author">{b.author}</p>
                  </div>
                </div>

                <div>
                  <div className="book-progress-label">
                    <span>{b.progress === 100 ? 'Finished' : 'Progress'}</span>
                    <b>{b.progress}%</b>
                  </div>
                  <div className="book-progress-track">
                    <div
                      className={`book-progress-fill ${b.progress === 100 ? 'is-done' : ''}`}
                      style={{ width: `${b.progress}%` }}
                    />
                  </div>
                </div>
              </button>
            ))}

            {filtered.length === 0 && (
              <div className="books-empty">
                <strong>Nothing here</strong>
                <span>
                  {search.trim()
                    ? `No book matches “${search.trim()}”.`
                    : 'Add a book to start building the library.'}
                </span>
              </div>
            )}
          </div>
        </div>

        <aside className="books-detail">
          {selected ? (
            <>
              <div className="books-detail-cover" style={{ background: selected.coverColor }}>
                <div>
                  <h3>{selected.title}</h3>
                  <p>By {selected.author}</p>
                </div>
              </div>

              <div className="books-detail-block">
                <h4>Summary</h4>
                <p>{selected.summary}</p>
              </div>

              <div className="books-detail-block books-detail-stats">
                <div className="books-detail-stat">
                  <span>Pages</span>
                  <b>{selected.pages}</b>
                </div>
                <div className="books-detail-stat">
                  <span>Progress</span>
                  <b>{selected.progress}%</b>
                </div>
                <div className="books-detail-stat">
                  <span>Subject</span>
                  <b>{selected.category}</b>
                </div>
              </div>

              {onAskAI && (
                <button
                  className="books-ask-btn"
                  onClick={() =>
                    onAskAI(
                      `Summarise the key insights from "${selected.title}" by ${selected.author}.`
                    )
                  }
                >
                  <Sparkles size={17} /> Ask about this book
                </button>
              )}
            </>
          ) : (
            <div className="books-empty">
              <strong>No book selected</strong>
              <span>Pick one to see its summary and reading notes.</span>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
