import { useEffect, useState } from 'react';
import { Minus, Square, Copy, X } from 'lucide-react';

export default function WindowControls() {
  const api = (window as any).sakhi;
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    document.documentElement.dataset.maximized = String(maximized);
    return () => { delete document.documentElement.dataset.maximized; };
  }, [maximized]);
  useEffect(() => {
    if (!api?.windowState) return;
    let alive = true;
    void api.windowState().then((value: boolean) => { if (alive) setMaximized(value); });
    const unsubscribe = api.onWindowState?.(setMaximized);
    return () => { alive = false; unsubscribe?.(); };
  }, [api]);
  if (!api?.windowControl) return null;
  return <div className="window-controls" aria-label="Window controls">
    <button type="button" aria-label="Minimize window" title="Minimize" onClick={() => api.windowControl('minimize')}><Minus size={16} /></button>
    <button type="button" aria-label={maximized ? 'Restore window' : 'Maximize window'} title={maximized ? 'Restore' : 'Maximize'} onClick={() => api.windowControl('maximize')}>
      {maximized ? <Copy size={13} /> : <Square size={13} />}
    </button>
    <button type="button" aria-label="Close window" title="Close" onClick={() => api.windowControl('close')}><X size={17} /></button>
  </div>;
}
