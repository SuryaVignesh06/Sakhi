import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, ChevronRight, Download, ExternalLink, File, FileText, Folder, FolderPlus, HardDrive, XCircle,
  Home, Image as ImageIcon, Music, Video, MoreHorizontal, Pencil, Search, Trash2, Upload, X, Eye, EyeOff, ShieldAlert,
} from 'lucide-react';
import { connect, ApiError, type FileEntry, type FileRoot } from '../connect/api';

/**
 * The laptop's disk, on the phone.
 *
 * A plain file browser: roots, folders, files, and a viewer that shows what
 * the browser itself can render — images, video, audio, PDF, text — and hands
 * everything else over as a download or opens it on the laptop instead.
 *
 * It asks the backend for each folder as it is entered and never caches
 * across folders: the phone is looking at a disk someone else may be writing
 * to, and a stale listing that says a file exists is worse than a spinner.
 */

type Sheet = { entry: FileEntry } | null;

export default function FilesTab({ desktopName }: { desktopName: string }) {
  const [roots, setRoots] = useState<FileRoot[] | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const [listing, setListing] = useState<{ path: string; parent: string | null; entries: FileEntry[] } | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; scope?: boolean } | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<FileEntry[] | null>(null);
  const [viewing, setViewing] = useState<FileEntry | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [busyNote, setBusyNote] = useState<string | null>(null);
  const uploadInput = useRef<HTMLInputElement>(null);
  const trail = useRef<string[]>([]);

  const fail = useCallback((e: unknown) => {
    const err = e as ApiError & { body?: { code?: string } };
    setError({ message: err.message ?? 'Something went wrong.', scope: err.status === 403 && err.body?.code === 'scope_files' });
  }, []);

  const loadRoots = useCallback(async () => {
    setLoading(true); setError(null);
    try { setRoots((await connect.fileRoots()).roots); } catch (e) { fail(e); } finally { setLoading(false); }
  }, [fail]);

  const openDir = useCallback(async (dir: string, push = true) => {
    setLoading(true); setError(null); setResults(null); setQuery('');
    try {
      const l = await connect.listFiles(dir, showHidden);
      if (push && path) trail.current.push(path);
      setPath(dir); setListing(l);
    } catch (e) { fail(e); } finally { setLoading(false); }
  }, [fail, path, showHidden]);

  useEffect(() => { void loadRoots(); }, [loadRoots]);
  useEffect(() => { if (path) void openDir(path, false); }, [showHidden]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = useCallback(() => { if (path) void openDir(path, false); else void loadRoots(); }, [path, openDir, loadRoots]);

  const back = () => {
    if (viewing) { setViewing(null); return; }
    const prev = trail.current.pop();
    if (prev) { void openDir(prev, false); return; }
    if (listing?.parent && path && !roots?.some((r) => r.path === path)) { void openDir(listing.parent, false); return; }
    setPath(null); setListing(null); setResults(null); setQuery('');
  };

  /* Search runs against the folder being looked at, or Home from the roots. */
  useEffect(() => {
    const q = query.trim();
    if (!q) { setResults(null); return; }
    const root = path ?? roots?.find((r) => r.name === 'Home')?.path;
    if (!root) return;
    const t = setTimeout(() => {
      connect.searchFiles(root, q).then((r) => setResults(r.entries)).catch(fail);
    }, 350);
    return () => clearTimeout(t);
  }, [query, path, roots, fail]);

  const upload = async (list: FileList | null) => {
    if (!list?.length || !path) return;
    for (const f of Array.from(list)) {
      setBusyNote(`Uploading ${f.name}…`);
      try { await connect.uploadFile(path, f); } catch (e) { fail(e); }
    }
    setBusyNote(null);
    refresh();
  };

  const newFolder = async () => {
    if (!path) return;
    const name = window.prompt('Folder name');
    if (!name) return;
    try { await connect.mkdir(path, name); refresh(); } catch (e) { fail(e); }
  };

  const rename = async (entry: FileEntry) => {
    const name = window.prompt('Rename to', entry.name);
    if (!name || name === entry.name) return;
    try { await connect.renameFile(entry.path, name); refresh(); } catch (e) { fail(e); }
  };

  const remove = async (entry: FileEntry) => {
    if (!window.confirm(`Delete ${entry.name}? It goes to the Recycle Bin on ${desktopName}.`)) return;
    try { await connect.deleteFile(entry.path); if (viewing?.path === entry.path) setViewing(null); refresh(); } catch (e) { fail(e); }
  };

  const openOnDesktop = async (entry: FileEntry) => {
    setBusyNote(`Opening ${entry.name} on ${desktopName}…`);
    try { await connect.runAction('system.openFile', { path: entry.path }); } catch (e) { fail(e); }
    setTimeout(() => setBusyNote(null), 1500);
  };

  /* The counterpart to Open on laptop: close whatever window opened this file.
     Matched by the file name in the title bar, which is what apps put there. */
  const closeOnDesktop = async (entry: FileEntry) => {
    const stem = entry.name.replace(/\.[^.]+$/, '');
    setBusyNote(`Closing ${entry.name} on ${desktopName}…`);
    try { await connect.runAction('system.closeWindow', { match: stem || entry.name }); } catch (e) { fail(e); }
    setTimeout(() => setBusyNote(null), 1500);
  };

  if (error?.scope) {
    return (
      <div className="mb-page">
        <Head title="Files" />
        <div className="mb-files-gate">
          <ShieldAlert size={28} strokeWidth={1.25} />
          <h2>File access is off for this phone</h2>
          <p>On {desktopName}, open <b>Connect phone</b> from the account menu, press <b>Manage</b> on this device, and switch on <b>File access</b>. Then come back here.</p>
          <button type="button" className="mb-btn mb-btn--primary" onClick={refresh}>Check again</button>
        </div>
      </div>
    );
  }

  if (viewing) {
    return (
      <Viewer
        entry={viewing}
        desktopName={desktopName}
        onBack={back}
        onOpenDesktop={() => void openOnDesktop(viewing)}
        onCloseDesktop={() => void closeOnDesktop(viewing)}
        onDelete={() => void remove(viewing)}
        note={busyNote}
      />
    );
  }

  const shown = results ?? listing?.entries ?? [];
  const title = path ? (roots?.find((r) => r.path === path)?.name ?? baseName(path)) : 'Files';

  return (
    <div className="mb-page mb-files">
      <header className="mb-page-head">
        {path ? (
          <button type="button" className="mb-back" onClick={back} aria-label="Back"><ArrowLeft size={18} strokeWidth={1.5} /></button>
        ) : null}
        <h1 title={path ?? ''}>{title}</h1>
        <div className="mb-files-tools">
          <button type="button" className="mb-icon-btn" onClick={() => setShowHidden((v) => !v)} aria-label={showHidden ? 'Hide hidden files' : 'Show hidden files'} aria-pressed={showHidden}>
            {showHidden ? <Eye size={17} strokeWidth={1.5} /> : <EyeOff size={17} strokeWidth={1.5} />}
          </button>
          {path ? (
            <>
              <button type="button" className="mb-icon-btn" onClick={() => void newFolder()} aria-label="New folder"><FolderPlus size={17} strokeWidth={1.5} /></button>
              <button type="button" className="mb-icon-btn" onClick={() => uploadInput.current?.click()} aria-label="Upload to this folder"><Upload size={17} strokeWidth={1.5} /></button>
              <input ref={uploadInput} type="file" multiple hidden onChange={(e) => { void upload(e.target.files); e.target.value = ''; }} />
            </>
          ) : null}
        </div>
      </header>

      {path ? <Crumbs path={path} roots={roots ?? []} onGo={(p) => void openDir(p)} /> : null}

      <label className="mb-quickadd">
        <Search size={16} strokeWidth={1.5} />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={path ? `Search in ${title}` : 'Search your files'} enterKeyHint="search" />
        {query ? <button type="button" className="mb-icon-btn" onClick={() => setQuery('')} aria-label="Clear"><X size={15} /></button> : null}
      </label>

      {error ? (
        <div className="mb-notice">
          <ShieldAlert size={14} strokeWidth={1.5} />
          <span>{error.message}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss"><X size={13} /></button>
        </div>
      ) : null}
      {busyNote ? <p className="mb-fine">{busyNote}</p> : null}

      {!path && !results ? (
        <ul className="mb-list">
          {(roots ?? []).map((r) => (
            <li key={r.path}>
              <button type="button" className="mb-list-open" onClick={() => void openDir(r.path)}>
                <span className="mb-dev-icon">{r.kind === 'drive' ? <HardDrive size={18} strokeWidth={1.5} /> : r.name === 'Home' ? <Home size={18} strokeWidth={1.5} /> : <Folder size={18} strokeWidth={1.5} />}</span>
                <div className="mb-list-body">
                  <span>{r.name}</span>
                  <span className="mb-list-meta">{r.path}</span>
                </div>
                <ChevronRight size={16} strokeWidth={1.5} className="mb-files-chev" />
              </button>
            </li>
          ))}
          {roots && !roots.length && !loading ? <li className="mb-empty">Nothing to browse.</li> : null}
          {loading && !roots ? <li className="mb-empty">Loading…</li> : null}
        </ul>
      ) : (
        <ul className="mb-list">
          {shown.map((e) => (
            <li key={e.path} className={e.kind === 'other' ? 'is-dim' : ''}>
              <button
                type="button"
                className="mb-list-open"
                onClick={() => (e.kind === 'directory' ? void openDir(e.path) : e.kind === 'file' ? setViewing(e) : undefined)}
                disabled={e.kind === 'other'}
              >
                <span className="mb-dev-icon"><Icon entry={e} /></span>
                <div className="mb-list-body">
                  <span>{e.name}</span>
                  <span className="mb-list-meta">
                    {results ? shortenPath(e.path) : e.kind === 'directory' ? 'Folder' : formatBytes(e.size)}
                    {e.modifiedAt && !results ? ` · ${shortDate(e.modifiedAt)}` : ''}
                  </span>
                </div>
              </button>
              <button type="button" className="mb-icon-btn" onClick={() => setSheet({ entry: e })} aria-label={`More for ${e.name}`}>
                <MoreHorizontal size={17} strokeWidth={1.5} />
              </button>
            </li>
          ))}
          {!shown.length && !loading ? <li className="mb-empty">{results ? 'Nothing matches.' : 'This folder is empty.'}</li> : null}
          {loading ? <li className="mb-empty">Loading…</li> : null}
        </ul>
      )}

      {sheet ? (
        <div className="mb-sheet-backdrop" onClick={() => setSheet(null)}>
          <div className="mb-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={sheet.entry.name}>
            <p className="mb-sheet-title">{sheet.entry.name}</p>
            <p className="mb-fine">{sheet.entry.path}</p>
            {sheet.entry.kind === 'file' ? (
              <>
                <a className="mb-sheet-row" href="#" onClick={(e) => { e.preventDefault(); void connect.openFile(sheet.entry.path, sheet.entry.name, true).catch(() => {}); setSheet(null); }}>
                  <Download size={17} strokeWidth={1.5} /> Download to this phone
                </a>
                <a className="mb-sheet-row" href="#" onClick={(e) => { e.preventDefault(); void connect.openFile(sheet.entry.path, sheet.entry.name, false).catch(() => {}); setSheet(null); }}>
                  <ExternalLink size={17} strokeWidth={1.5} /> Open in browser
                </a>
              </>
            ) : null}
            <button type="button" className="mb-sheet-row" onClick={() => { setSheet(null); void openOnDesktop(sheet.entry); }}>
              <ExternalLink size={17} strokeWidth={1.5} /> Open on {desktopName}
            </button>
            <button type="button" className="mb-sheet-row" onClick={() => { setSheet(null); void rename(sheet.entry); }}>
              <Pencil size={17} strokeWidth={1.5} /> Rename
            </button>
            <button type="button" className="mb-sheet-row mb-sheet-row--danger" onClick={() => { setSheet(null); void remove(sheet.entry); }}>
              <Trash2 size={17} strokeWidth={1.5} /> Delete
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* ─── VIEWER ─────────────────────────────────────────────────────── */

function Viewer({ entry, desktopName, onBack, onOpenDesktop, onCloseDesktop, onDelete, note }: {
  entry: FileEntry; desktopName: string; onBack: () => void; onOpenDesktop: () => void; onCloseDesktop: () => void; onDelete: () => void; note: string | null;
}) {
  const kind = kindOf(entry);
  /* Fetched through the encrypted channel and shown from memory; there is no link to the desktop to leak. */
  const [url, setUrl] = useState('');
  useEffect(() => {
    let made = '';
    let alive = true;
    setUrl('');
    if (kind === 'text') return;
    connect.fileBlobUrl(entry.path).then((u) => { made = u; if (alive) setUrl(u); else URL.revokeObjectURL(u); }).catch(() => {});
    return () => { alive = false; if (made) URL.revokeObjectURL(made); };
  }, [entry.path, kind]);
  const [text, setText] = useState<string | null>(null);
  const [textErr, setTextErr] = useState<string | null>(null);

  useEffect(() => {
    if (kind !== 'text') return;
    setText(null); setTextErr(null);
    connect.readText(entry.path).then(setText).catch((e) => setTextErr((e as Error).message));
  }, [entry.path, kind]);

  return (
    <div className="mb-page mb-viewer">
      <header className="mb-page-head">
        <button type="button" className="mb-back" onClick={onBack} aria-label="Back"><ArrowLeft size={18} strokeWidth={1.5} /></button>
        <h1 className="mb-viewer-title">{entry.name}</h1>
      </header>
      <p className="mb-fine">{formatBytes(entry.size)}{entry.modifiedAt ? ` · ${shortDate(entry.modifiedAt)}` : ''} · {entry.path}</p>

      <div className="mb-viewer-body">
        {kind === 'image' ? <img src={url} alt={entry.name} />
          : kind === 'video' ? <video src={url} controls playsInline />
          : kind === 'audio' ? <audio src={url} controls />
          : kind === 'pdf' ? <iframe src={url} title={entry.name} />
          : kind === 'text' ? (
            textErr ? <p className="mb-empty">{textErr}</p>
              : text === null ? <p className="mb-empty">Loading…</p>
              : <pre>{text}{entry.size > 512 * 1024 ? '\n\n… (first 512 KB shown)' : ''}</pre>
          ) : (
            <div className="mb-viewer-blank">
              <File size={34} strokeWidth={1} />
              <p>This kind of file cannot be shown here. Download it, or open it on {desktopName}.</p>
            </div>
          )}
      </div>

      <div className="mb-viewer-actions">
        <a className="mb-btn mb-btn--primary" href="#" onClick={(e) => { e.preventDefault(); void connect.openFile(entry.path, entry.name, true).catch(() => {}); }}><Download size={16} strokeWidth={1.5} /> Download</a>
        <button type="button" className="mb-btn" onClick={onOpenDesktop}><ExternalLink size={16} strokeWidth={1.5} /> Open on laptop</button>
        <button type="button" className="mb-btn" onClick={onCloseDesktop}><XCircle size={16} strokeWidth={1.5} /> Close on laptop</button>
        <button type="button" className="mb-btn mb-btn--danger" onClick={onDelete} aria-label="Delete"><Trash2 size={16} strokeWidth={1.5} /></button>
      </div>
      {note ? <p className="mb-fine">{note}</p> : null}
    </div>
  );
}

/* ─── BITS ───────────────────────────────────────────────────────── */

function Crumbs({ path, roots, onGo }: { path: string; roots: FileRoot[]; onGo: (p: string) => void }) {
  const parts = useMemo(() => {
    /* Stop at the nearest root so the trail reads "Documents › work › q3"
       rather than "C: › Users › you › OneDrive › Documents › …". */
    const root = roots
      .filter((r) => path.toLowerCase().startsWith(r.path.toLowerCase().replace(/[\\/]+$/, '')))
      .sort((a, b) => b.path.length - a.path.length)[0];
    const base = root?.path.replace(/[\\/]+$/, '') ?? '';
    const rest = path.slice(base.length).split(/[\\/]+/).filter(Boolean);
    const out: { label: string; path: string }[] = [];
    if (root) out.push({ label: root.name, path: root.path });
    let acc = base || '';
    const sep = path.includes('\\') ? '\\' : '/';
    for (const r of rest) { acc = acc ? `${acc}${sep}${r}` : `${sep}${r}`; out.push({ label: r, path: acc }); }
    return out;
  }, [path, roots]);

  return (
    <nav className="mb-crumbs" aria-label="Location">
      {parts.map((p, i) => (
        <React.Fragment key={p.path}>
          {i ? <ChevronRight size={13} strokeWidth={1.5} /> : null}
          {i === parts.length - 1
            ? <span aria-current="location">{p.label}</span>
            : <button type="button" onClick={() => onGo(p.path)}>{p.label}</button>}
        </React.Fragment>
      ))}
    </nav>
  );
}

function Icon({ entry }: { entry: FileEntry }) {
  if (entry.kind === 'directory') return <Folder size={18} strokeWidth={1.5} />;
  switch (kindOf(entry)) {
    case 'image': return <ImageIcon size={18} strokeWidth={1.5} />;
    case 'video': return <Video size={18} strokeWidth={1.5} />;
    case 'audio': return <Music size={18} strokeWidth={1.5} />;
    case 'text': case 'pdf': return <FileText size={18} strokeWidth={1.5} />;
    default: return <File size={18} strokeWidth={1.5} />;
  }
}

const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif']);
const VIDEO = new Set(['mp4', 'webm', 'mov', 'm4v']);
const AUDIO = new Set(['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac']);
const TEXT = new Set(['txt', 'md', 'csv', 'log', 'json', 'js', 'ts', 'tsx', 'jsx', 'py', 'css', 'html', 'htm', 'xml', 'yml', 'yaml', 'ini', 'env', 'sh', 'bat', 'ps1', 'toml', 'sql', 'c', 'cpp', 'h', 'java', 'kt', 'rs', 'go']);

function kindOf(e: FileEntry): 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'other' {
  if (IMAGE.has(e.ext)) return 'image';
  if (VIDEO.has(e.ext)) return 'video';
  if (AUDIO.has(e.ext)) return 'audio';
  if (e.ext === 'pdf') return 'pdf';
  if (TEXT.has(e.ext) || (!e.ext && e.size < 256 * 1024)) return 'text';
  return 'other';
}

/* useDeviceStatus.formatBytes is tuned for RAM and disks and prints "0.0 GB"
   for a note; files need the unit to follow the size. */
function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024; let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

function baseName(p: string): string {
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

function shortenPath(p: string): string {
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts.length > 3 ? `…${p.includes('\\') ? '\\' : '/'}${parts.slice(-3, -1).join(p.includes('\\') ? '\\' : '/')}` : parts.slice(0, -1).join(p.includes('\\') ? '\\' : '/');
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}

function Head({ title }: { title: string }) {
  return <header className="mb-page-head"><h1>{title}</h1></header>;
}
