import { useEffect, useId, useRef } from 'react';
import './PixelFace.css';

export type PixelFaceMood =
  | 'idle'
  | 'thinking'
  | 'researching'
  | 'reading'
  | 'working'
  | 'waiting'
  | 'listening'
  | 'speaking'
  | 'happy';

/**
 * Sakhi's expressive pixel avatar.
 * - The outer shell stays rock-solid static.
 * - The eyes ONLY follow the mouse cursor (not the body).
 * - Thinking expression: eyes glance right-side up, then left-side up, with a pixel question mark.
 * - In dark mode: white shell, black visor, white eyes.
 * - In light mode: black shell, white visor, black eyes.
 */
export default function PixelFace({ mood = 'idle', size = 36 }: {
  mood?: PixelFaceMood;
  size?: number;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const clipId = useId().replace(/:/g, '');

  useEffect(() => {
    const node = ref.current;
    if (!node || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let frame = 0;
    let targetX = 0, targetY = 0;
    let isTracking = false;

    const paint = () => {
      frame = 0;
      node.style.setProperty('--gaze-x', `${targetX.toFixed(2)}px`);
      node.style.setProperty('--gaze-y', `${targetY.toFixed(2)}px`);
      if (isTracking) {
        node.classList.add('is-tracking');
      } else {
        node.classList.remove('is-tracking');
      }
    };

    let rect: DOMRect | null = null;
    const updateRect = () => {
      if (node) rect = node.getBoundingClientRect();
    };

    const move = (e: PointerEvent) => {
      if (document.documentElement.dataset.animations === 'off' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        reset();
        return;
      }
      if (!rect) updateRect();
      if (!rect) return;

      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dx = e.clientX - cx;
      const dy = e.clientY - cy;
      const dist = Math.hypot(dx, dy);

      // Smooth omnidirectional gaze: tracks up to 280px radius with responsive curve
      const maxDistance = 280;
      const factor = Math.min(1, Math.pow(dist / maxDistance, 0.7));
      const angle = Math.atan2(dy, dx);

      // Amplitude in SVG viewBox units (visor width allows ~8 units horizontal, 5 units vertical)
      targetX = Math.cos(angle) * factor * 8;
      targetY = Math.sin(angle) * factor * 5;
      isTracking = true;

      if (!frame) frame = requestAnimationFrame(paint);
    };

    const reset = () => {
      targetX = 0;
      targetY = 0;
      isTracking = false;
      rect = null;
      if (!frame) frame = requestAnimationFrame(paint);
    };

    window.addEventListener('pointermove', move, { passive: true });
    window.addEventListener('pointerenter', updateRect, { passive: true });
    window.addEventListener('resize', updateRect, { passive: true });
    document.documentElement.addEventListener('pointerleave', reset);
    window.addEventListener('blur', reset);

    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerenter', updateRect);
      window.removeEventListener('resize', updateRect);
      document.documentElement.removeEventListener('pointerleave', reset);
      window.removeEventListener('blur', reset);
    };
  }, []);

  return (
    <span ref={ref} className={`pixel-face is-${mood}`} style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 100 84" className="pixel-face-svg">
        <defs>
          <clipPath id={clipId}>
            <path d="M20 4 90 24V34H100V80H0V34H10V24H20Z" />
          </clipPath>
          <clipPath id={`${clipId}-shade`}>
            <path d="M30 34H70V44H80V70H70V86H30V70H20V44H30Z" />
          </clipPath>
        </defs>

        {/* Outer shell — completely static in all modes and moods */}
        <path className="pixel-shell" d="M20 4 90 24V34H100V80H0V34H10V24H20Z" />

        {/* Inner animated content clipped within the shell */}
        <g clipPath={`url(#${clipId})`}>
          <g className="pixel-shade-wrap">
            {/* Inner expressive shade / visor */}
            <path className="pixel-shade" d="M30 34H70V44H80V70H70V86H30V70H20V44H30Z" />

            {/* Researching / reading scanning beam */}
            <g clipPath={`url(#${clipId}-shade)`} className="pixel-scanner-layer">
              <rect className="pixel-scanline" x="18" y="32" width="64" height="7" rx="2" />
            </g>

            {/* Thinking question mark above the visor with two preceding dots */}
            <g className="pixel-qmark">
              <rect className="pixel-qdot pixel-qdot-1" x="50" y="27" width="3" height="3" rx="0.5" />
              <rect className="pixel-qdot pixel-qdot-2" x="55" y="27" width="3" height="3" rx="0.5" />
              <rect className="pixel-q-body" x="61" y="10" width="10" height="3" rx="0.5" />
              <rect className="pixel-q-body" x="68" y="13" width="3" height="5" rx="0.5" />
              <rect className="pixel-q-body" x="63" y="18" width="8" height="3" rx="0.5" />
              <rect className="pixel-q-body" x="63" y="21" width="3" height="4" rx="0.5" />
              <rect className="pixel-q-body" x="63" y="27" width="3.5" height="3.5" rx="0.5" />
            </g>

            {/* Expressive eyebrows for thinking / waiting */}
            <g className="pixel-brows">
              <line className="pixel-brow pixel-brow-left" x1="32" y1="46" x2="45" y2="46" />
              <line className="pixel-brow pixel-brow-right" x1="55" y1="46" x2="68" y2="46" />
            </g>

            {/* Expressive pixel eyes — ONLY THE EYES follow the mouse cursor! */}
            <g className="pixel-face-gaze">
              <g className="pixel-eyes">
                <rect className="pixel-eye pixel-eye-left" x="32" y="50" width="13" height="13" rx="1.5" />
                <rect className="pixel-eye pixel-eye-right" x="55" y="50" width="13" height="13" rx="1.5" />
              </g>
            </g>
          </g>
        </g>
      </svg>
    </span>
  );
}
