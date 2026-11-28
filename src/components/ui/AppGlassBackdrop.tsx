import { useEffect, useRef, useState } from 'react';
import { useDesktopAlignment } from './useDesktopAlignment';
import { createPortal } from 'react-dom';
import type { DesktopBackdrop } from './DesktopGlass';

export default function AppGlassBackdrop() {
  const [backdrop, setBackdrop] = useState<DesktopBackdrop | null>(null);
  const [glass, setGlass] = useState(document.documentElement.dataset.theme === 'glass');
  const photo = useRef<HTMLImageElement>(null);
  useDesktopAlignment(photo, backdrop, glass);
  useEffect(() => {
    const observer = new MutationObserver(() => setGlass(document.documentElement.dataset.theme === 'glass'));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!glass) { setBackdrop(null); return; }
    const bridge = (window as any).sakhi;
    const unsubscribe = bridge?.onWindowBackdrop?.(setBackdrop);
    const refresh = () => { if (!document.hidden) bridge?.refreshWindowBackdrop?.(); };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      unsubscribe?.();
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [glass]);
  return glass ? createPortal(<div className={`app-glass-backdrop${backdrop ? '' : ' app-glass-backdrop--preview'}`} aria-hidden="true">{backdrop && <img ref={photo} src={backdrop.url} alt="" style={{ width:backdrop.width, height:backdrop.height, left:0, top:0 }} />}</div>, document.body) : null;
}
