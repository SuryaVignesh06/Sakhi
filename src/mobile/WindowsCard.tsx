import React, { useCallback, useEffect, useState } from 'react';
import { AppWindow, RefreshCw, X, Chrome, Monitor } from 'lucide-react';
import { connect, type OpenWindow } from '../connect/api';

/**
 * What is open on the laptop, from the phone.
 *
 * One row per window: the app, and its title (for a browser, the active tab).
 * Each row closes its own window; the app menu closes every window of that app.
 * Both go through the same action queue as everything else, so a close shows in
 * the execution card and is written to the audit log.
 *
 * It polls while mounted rather than streaming: windows open and close far too
 * often to be worth a socket, and a few seconds of staleness on "what's open"
 * costs nothing.
 */
export function WindowsCard() {
  const [windows, setWindows] = useState<OpenWindow[] | null>(null);
  const [busy, setBusy] = useState<Record<number, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await connect.windows();
      setWindows(r.windows);
      setError(null);
    } catch (e) {
      const err = e as { body?: { code?: string }; message?: string };
      setError(err.body?.code === 'scope_apps'
        ? 'Turn on app control for this phone (Devices → Manage) to see open windows.'
        : err.message ?? 'Could not read open windows.');
      setWindows([]);
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(load, 6000);
    return () => clearInterval(t);
  }, [load]);

  const closeWindow = async (w: OpenWindow) => {
    setBusy((b) => ({ ...b, [w.pid]: true }));
    setMenuFor(null);
    try { await connect.runAction('system.closeWindow', { pid: w.pid }); } catch { /* surfaces in the card */ }
    setTimeout(() => { setBusy((b) => ({ ...b, [w.pid]: false })); void load(); }, 900);
  };

  const closeApp = async (w: OpenWindow) => {
    setBusy((b) => ({ ...b, [w.pid]: true }));
    setMenuFor(null);
    try { await connect.runAction('system.closeApplication', { application: w.process }); } catch { /* surfaces in the card */ }
    setTimeout(() => { setBusy((b) => ({ ...b, [w.pid]: false })); void load(); }, 900);
  };

  const isBrowser = (p: string) => /chrome|msedge|brave|firefox|opera/i.test(p);

  return (
    <section className="mb-win">
      <div className="mb-win-head">
        <span className="mb-win-title"><AppWindow size={15} strokeWidth={1.6} /> Open on your computer</span>
        <button type="button" className="mb-win-refresh" onClick={() => void load()} aria-label="Refresh">
          <RefreshCw size={14} strokeWidth={1.6} />
        </button>
      </div>

      {error ? (
        <p className="mb-win-empty">{error}</p>
      ) : windows === null ? (
        <p className="mb-win-empty">Looking…</p>
      ) : windows.length === 0 ? (
        <p className="mb-win-empty">Nothing with a window is open right now.</p>
      ) : (
        <ul className="mb-win-list">
          {windows.map((w) => (
            <li key={w.pid} className={`mb-win-row ${busy[w.pid] ? 'is-busy' : ''}`}>
              <span className="mb-win-ico" aria-hidden="true">
                {isBrowser(w.process) ? <Chrome size={17} strokeWidth={1.5} /> : <Monitor size={17} strokeWidth={1.5} />}
              </span>
              <span className="mb-win-text">
                <span className="mb-win-app">{w.app}</span>
                <span className="mb-win-name">{w.title}</span>
              </span>
              {menuFor === w.pid ? (
                <span className="mb-win-menu">
                  <button type="button" onClick={() => void closeWindow(w)}>Close window</button>
                  <button type="button" className="is-strong" onClick={() => void closeApp(w)}>Close app</button>
                  <button type="button" onClick={() => setMenuFor(null)}>Cancel</button>
                </span>
              ) : (
                <button
                  type="button"
                  className="mb-win-x"
                  disabled={busy[w.pid]}
                  onClick={() => setMenuFor(w.pid)}
                  aria-label={`Close ${w.app}`}
                >
                  <X size={16} strokeWidth={1.8} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default WindowsCard;
