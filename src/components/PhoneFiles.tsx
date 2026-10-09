import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Download, File, FileImage, FileText, Folder, Loader2, RefreshCw, X } from 'lucide-react';
import { connect } from '../connect/api';
import './PhoneFiles.css';

/**
 * A paired phone's storage, browsed from the desktop.
 *
 * Each folder and file is fetched from the phone on demand (see
 * src/mobile/phoneFiles.ts); opening a file downloads it to this computer.
 */

interface Entry { name: string; path: string; kind: 'file' | 'directory'; size: number; modifiedAt: string | null; ext: string; hidden?: boolean }

const IMG = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'bmp']);
const DOC = new Set(['pdf', 'txt', 'doc', 'docx', 'md', 'xls', 'xlsx', 'ppt', 'pptx', 'csv']);

const size = (b: number) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`);

export default function PhoneFiles({ deviceId, name, onClose }: { deviceId: string; name: string; onClose: () => void }) {
  const [path, setPath] = useState('');
  const [parent, setParent] = useState<string | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);

  const load = useCallback(async (p: string) => {
    setLoading(true);
    setError(null);
    try {
      const r = await connect.phoneFiles(deviceId, 'list', p);
      if (!r.ok) { setError(r.error ?? 'The phone could not list that folder.'); return; }
      setPath(r.data.path);
      setParent(r.data.parent ?? null);
      setEntries(r.data.entries ?? []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [deviceId]);

  useEffect(() => { void load(''); }, [load]);

  const download = async (e: Entry) => {
    setBusy(e.path);
    setError(null);
    try {
      const r = await connect.phoneFiles(deviceId, 'read', e.path);
      if (!r.ok) { setError(r.error ?? 'The phone could not send that file.'); return; }
      const bytes = Uint8Array.from(atob(r.data.base64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: r.data.mime }));
      const a = document.createElement('a');
      a.href = url;
      a.download = r.data.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const shown = entries.filter((e) => showHidden || !e.name.startsWith('.'));
  const crumbs = path.replace(/^\/storage\/emulated\/0/, 'Phone').split('/').filter(Boolean);

  return (
    <div className="pf-backdrop" role="dialog" aria-modal="true" aria-label={`${name} files`}>
      <div className="pf-panel">
        <header className="pf-head">
          {parent ? (
            <button type="button" className="pf-icon" onClick={() => void load(parent)} aria-label="Up one folder"><ArrowLeft size={16} /></button>
          ) : null}
          <div className="pf-title">
            <b>{name}</b>
            <span>{crumbs.join(' / ') || 'Phone storage'}</span>
          </div>
          <label className="pf-hidden"><input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} /> Hidden</label>
          <button type="button" className="pf-icon" onClick={() => void load(path)} aria-label="Refresh"><RefreshCw size={15} /></button>
          <button type="button" className="pf-icon" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </header>

        {error ? <p className="pf-error">{error}</p> : null}

        <ul className="pf-list">
          {loading ? <li className="pf-empty"><Loader2 size={16} className="animate-spin" /> Asking the phone…</li> : null}
          {!loading && shown.map((e) => {
            const Icon = e.kind === 'directory' ? Folder : IMG.has(e.ext) ? FileImage : DOC.has(e.ext) ? FileText : File;
            return (
              <li key={e.path}>
                <button
                  type="button"
                  className="pf-row"
                  onClick={() => (e.kind === 'directory' ? void load(e.path) : void download(e))}
                  disabled={busy !== null}
                >
                  <span className="pf-tile"><Icon size={17} /></span>
                  <span className="pf-name">{e.name}</span>
                  <span className="pf-meta">
                    {e.kind === 'directory' ? 'Folder' : size(e.size)}
                    {e.modifiedAt ? ` · ${new Date(e.modifiedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : ''}
                  </span>
                  {e.kind === 'file' ? (busy === e.path ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} className="pf-dl" />) : null}
                </button>
              </li>
            );
          })}
          {!loading && !shown.length && !error ? <li className="pf-empty">This folder is empty.</li> : null}
        </ul>
      </div>
    </div>
  );
}
