import { useCallback, useEffect, useMemo, useState } from 'react';
import { FileText, FileType2, Presentation, Sheet, Image as ImageIcon, BookOpenText, File, FolderOpen, ExternalLink, RefreshCw, Search } from 'lucide-react';
import { API_BASE } from './api';
import './LibraryView.css';

/**
 * The Library — everything Sakhi has made for you, in one place.
 *
 * Documents, PDFs, slides, sheets, pictures and research reports are all
 * written into ~/Sakhi/Generated, and this page is that folder: newest first,
 * filterable, each one a click from opening in its own app or being shown in
 * File Explorer. "Read this page and make a document" lands here.
 */

interface LibraryItem {
  name: string;
  rel: string;
  url: string;
  kind: 'pdf' | 'document' | 'sheet' | 'slides' | 'image' | 'report' | 'other';
  format: string;
  size: number;
  modified: string;
  folder: string;
}

const FILTERS: { id: 'all' | LibraryItem['kind']; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'document', label: 'Documents' },
  { id: 'pdf', label: 'PDFs' },
  { id: 'slides', label: 'Slides' },
  { id: 'sheet', label: 'Sheets' },
  { id: 'image', label: 'Pictures' },
  { id: 'report', label: 'Reports' },
];

const ICON: Record<LibraryItem['kind'], typeof File> = {
  pdf: FileType2, document: FileText, sheet: Sheet, slides: Presentation, image: ImageIcon, report: BookOpenText, other: File,
};

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

function when(iso: string): string {
  const d = new Date(iso);
  const days = Math.floor((Date.now() - d.getTime()) / 86_400_000);
  if (days < 1 && new Date().getDate() === d.getDate()) return `Today, ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  if (days < 2) return 'Yesterday';
  if (days < 7) return d.toLocaleDateString([], { weekday: 'long' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

/** "quarterly-report-2.pdf" → "Quarterly report 2". */
const title = (name: string) => {
  const t = name.replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

export default function LibraryView() {
  const [items, setItems] = useState<LibraryItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['id']>('all');
  const [query, setQuery] = useState('');

  const load = useCallback(async () => {
    try {
      const r = await fetch(`${API_BASE}/api/library`);
      if (!r.ok) throw new Error(`The library could not be read (${r.status}).`);
      const j = await r.json();
      setItems(j.items ?? []);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  /* Fresh on arrival, and kept fresh while it is open: something Sakhi is
     making right now appears without a reload. */
  useEffect(() => {
    void load();
    const t = window.setInterval(() => { if (!document.hidden) void load(); }, 8000);
    return () => window.clearInterval(t);
  }, [load]);

  const open = (it: LibraryItem, reveal = false) => {
    void fetch(`${API_BASE}/api/artifacts/open`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rel: it.rel, reveal }),
    }).catch(() => {});
  };

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: items?.length ?? 0 };
    for (const it of items ?? []) c[it.kind] = (c[it.kind] ?? 0) + 1;
    return c;
  }, [items]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (items ?? []).filter((it) => (filter === 'all' || it.kind === filter) && (!q || it.name.toLowerCase().includes(q)));
  }, [items, filter, query]);

  return (
    <div className="lv">
      <header className="lv-head">
        <div>
          <h1 className="lv-title">Library</h1>
          <p className="lv-sub">Everything Sakhi has made for you — documents, PDFs, slides, pictures and reports.</p>
        </div>
        <div className="lv-head-actions">
          <label className="lv-search">
            <Search size={15} strokeWidth={1.8} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search the library" aria-label="Search the library" />
          </label>
          <button type="button" className="lv-icon-btn" onClick={() => void load()} aria-label="Refresh" title="Refresh"><RefreshCw size={15} strokeWidth={1.8} /></button>
        </div>
      </header>

      <nav className="lv-filters" aria-label="Kinds">
        {FILTERS.filter((f) => f.id === 'all' || counts[f.id]).map((f) => (
          <button key={f.id} type="button" className={`lv-filter ${filter === f.id ? 'is-on' : ''}`} onClick={() => setFilter(f.id)}>
            {f.label}<span>{counts[f.id] ?? 0}</span>
          </button>
        ))}
      </nav>

      {error ? <p className="lv-empty">{error}</p>
        : items === null ? <p className="lv-empty">Opening the library…</p>
        : !shown.length ? (
          <div className="lv-empty">
            <BookOpenText size={28} strokeWidth={1.3} />
            <p>{items.length ? 'Nothing matches.' : 'Nothing here yet.'}</p>
            {!items.length ? <span>Ask Sakhi to make something — “read this page and make a document”, “make a PDF of my notes” — and it lands here.</span> : null}
          </div>
        ) : (
          <ul className="lv-grid">
            {shown.map((it) => {
              const Icon = ICON[it.kind];
              return (
                <li key={it.rel} className={`lv-card is-${it.kind}`}>
                  <button type="button" className="lv-preview" onClick={() => open(it)} title={`Open ${it.name}`}>
                    {it.kind === 'image'
                      ? <img src={`${API_BASE}${it.url}`} alt="" loading="lazy" draggable={false} />
                      : <span className="lv-glyph"><Icon size={30} strokeWidth={1.4} /><b>{it.format.toUpperCase()}</b></span>}
                  </button>
                  <div className="lv-info">
                    <span className="lv-name" title={it.name}>{title(it.name)}</span>
                    <span className="lv-meta">{when(it.modified)} · {size(it.size)}</span>
                  </div>
                  <div className="lv-actions">
                    <button type="button" onClick={() => open(it)} title="Open"><ExternalLink size={14} strokeWidth={1.8} /> Open</button>
                    <button type="button" onClick={() => open(it, true)} title="Show in folder"><FolderOpen size={14} strokeWidth={1.8} /></button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
    </div>
  );
}
