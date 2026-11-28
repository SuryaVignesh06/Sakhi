import { useEffect, useState } from 'react';
type Status = { supported: boolean; mode?: string; transparency?: boolean; canRestore?: boolean; taskbarInstalled?: boolean };
export default function WindowsAppearance() {
  const bridge = (window as any).sakhi;
  const [status, setStatus] = useState<Status>();
  const [mode, setMode] = useState('dark');
  const [transparency, setTransparency] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const load = (s: Status) => { setStatus(s); setMode(s.mode || 'dark'); setTransparency(!!s.transparency); };
  useEffect(() => {
    let alive = true;
    if (!bridge?.windowsAppearance) { setStatus({ supported: false }); return; }
    bridge.windowsAppearance({ action: 'status' }).then((s: Status) => { if (alive) load(s); }).catch((e: Error) => { if (alive) setMessage(e.message); });
    return () => { alive = false; };
  }, []);
  const run = async (action: string) => {
    setBusy(true); setMessage('');
    try {
      load(await bridge.windowsAppearance({ action, mode, transparency }));
      setMessage(action === 'status' ? 'Windows appearance refreshed.' : action === 'restore' ? 'Your previous Windows settings were restored. If TranslucentTB is running, reload its settings from the tray menu.' : action === 'taskbar' ? 'Acrylic preset saved. If TranslucentTB is already running, use its tray menu to reload settings.' : 'Windows appearance updated. Some apps may need to be reopened.');
    } catch (e) { setMessage(e instanceof Error ? e.message : 'Could not update Windows appearance.'); }
    finally { setBusy(false); }
  };
  return <section className="settings-card windows-appearance" aria-label="Windows desktop appearance">
    <h3>Windows desktop &amp; taskbar</h3>
    <p>Choose Windows colors and transparency separately from Sakhi. Windows controls the taskbar and system panels; other apps keep their own materials.</p>
    {status?.supported ? <>
      <div className="provider-grid" role="group" aria-label="Windows color mode">{['dark','light'].map(value => <button type="button" key={value} className={`provider-pill ${mode === value ? 'active' : ''}`} aria-pressed={mode === value} disabled={busy} onClick={() => setMode(value)}>{value === 'dark' ? 'Dark Windows' : 'Light Windows'}</button>)}</div>
      <label className="windows-transparency"><input type="checkbox" checked={transparency} disabled={busy} onChange={e => setTransparency(e.target.checked)} /> Windows transparency effects</label>
      <div className="provider-grid">
        <button type="button" className="provider-pill" disabled={busy} onClick={() => run('apply')}>{busy ? 'Updating…' : 'Apply to Windows'}</button>
        <button type="button" className="provider-pill" disabled={busy || !status.canRestore} onClick={() => run('restore')}>Restore previous settings</button>
      </div>
      <p>Acrylic taskbar uses the free TranslucentTB app. This adds frosted glass to the taskbar; it does not apply Sakhi’s refraction shader to Windows.</p>
      {status.taskbarInstalled ? <button type="button" className="provider-pill" disabled={busy} onClick={() => run('taskbar')}>Apply acrylic taskbar</button> : <button type="button" className="provider-pill" onClick={() => bridge.openAppearanceSettings('taskbar-store').catch((e: Error) => setMessage(e.message))}>Get TranslucentTB from Microsoft Store</button>}
      <button type="button" className="provider-pill" onClick={() => bridge.openAppearanceSettings('colors').catch((e: Error) => setMessage(e.message))}>Open Windows personalization</button>
      <button type="button" className="provider-pill" disabled={busy} onClick={() => run('status')}>Refresh Windows status</button>
    </> : <p>{status ? 'These controls are available in the Windows desktop app.' : 'Reading Windows appearance…'}</p>}
    {message && <p role="status">{message}</p>}
  </section>;
}
