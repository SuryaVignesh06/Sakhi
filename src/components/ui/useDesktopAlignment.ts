import { useEffect, type RefObject } from 'react';
import type { DesktopBackdrop } from './DesktopGlass';

// Move cached pixels on the compositor; never recapture or render React on drag.
export function useDesktopAlignment(photo: RefObject<HTMLImageElement>, backdrop: DesktopBackdrop | null, active: boolean) {
  useEffect(() => {
    if (!backdrop || !active) return;
    let frame = 0;
    let previousX = NaN;
    let previousY = NaN;
    const update = () => {
      frame = 0;
      const image = photo.current;
      if (image && !document.hidden) {
        if (window.screenX !== previousX || window.screenY !== previousY) {
          const box = image.parentElement?.getBoundingClientRect();
          const x = backdrop.x - window.screenX - (box?.x ?? 0);
          const y = backdrop.y - window.screenY - (box?.y ?? 0);
          image.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
          previousX = window.screenX;
          previousY = window.screenY;
        }
      }
      if (!document.hidden) frame = requestAnimationFrame(update);
    };
    const refresh = () => {
      cancelAnimationFrame(frame);
      previousX = previousY = NaN;
      update();
    };
    update();
    window.addEventListener('resize', refresh, { passive: true });
    document.addEventListener('visibilitychange', refresh);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [photo, backdrop, active]);
}
