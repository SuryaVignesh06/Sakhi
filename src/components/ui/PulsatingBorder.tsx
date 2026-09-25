import * as React from 'react';
import { createPortal } from 'react-dom';
import { PulsingBorder } from '@paper-design/shaders-react';

/**
 * Pulsating Border (Originkit / @paper-design/shaders).
 *
 * A WebGL border that breathes: coloured spots drift around the perimeter and
 * bloom outwards. The shader paints a full rectangle, so the canvas has to be
 * *larger* than the element it decorates — otherwise the bloom is cut off at
 * the element's own edge and the effect reads as a hard-clipped rectangle.
 *
 * Two boxes therefore matter here:
 *   world   the rect the shader treats as the border path — the host plus
 *           `spread` on every side, fed in as normalized margins
 *   canvas  the world plus `room` for the glow to fall off into
 *
 * `portal` lifts the canvas into document.body with fixed positioning, which
 * is what you want when an ancestor clips (`overflow: hidden`). Inside the
 * chat composer nothing clips, so it renders in place and stays in the
 * composer's own stacking context instead of floating over dialogs.
 */
export interface PulsatingBorderProps {
  colors?: string[];
  colorBack?: string;
  speed?: number;
  /** Corner roundness as a percentage of half the shorter side (0–100). */
  radius?: number;
  /**
   * Corner radius in px, matching the host's own `border-radius`. Overrides
   * `radius`: the shader wants a fraction of the shorter side, which drifts
   * as the composer grows with its text, so it is recomputed per measurement
   * rather than fixed once.
   */
  radiusPx?: number;
  thickness?: number;
  softness?: number;
  intensity?: number;
  bloom?: number;
  /**
   * The haze the shader lays inside the border path, 0-100.
   *
   * Was a fixed 0.35, which is most of what reads as "glow" even with bloom
   * turned off — a hard-edged line still sat in a cloud. It is a prop so a
   * caller that wants a plain outline can actually get one.
   */
  smoke?: number;
  smokeSize?: number;
  spotSize?: number;
  /** How far outside the host the border path is pushed, in px. */
  spread?: number;
  /** Render into document.body to escape clipping ancestors. */
  portal?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

const DEFAULT_COLORS = ['#F2244F', '#4DA6E6', '#379590'];

const DEFAULTS = {
  colorBack: 'rgba(0, 0, 0, 0)',
  speed: 1,
  radius: 35,
  thickness: 1,
  softness: 75,
  intensity: 100,
  bloom: 49,
  smoke: 35,
  smokeSize: 63,
  spotSize: 22,
  spread: 31,
};

const SPOTS = 3;
const PULSE = 0;

/** Glow headroom, as a fraction of the shorter world side. */
const GLOW_ROOM = 0.4;
const MAX_ROOM = 480;

export function PulsatingBorder({
  colorBack = DEFAULTS.colorBack,
  speed = DEFAULTS.speed,
  radius = DEFAULTS.radius,
  radiusPx,
  thickness = DEFAULTS.thickness,
  softness = DEFAULTS.softness,
  intensity = DEFAULTS.intensity,
  bloom = DEFAULTS.bloom,
  smoke = DEFAULTS.smoke,
  smokeSize = DEFAULTS.smokeSize,
  spotSize = DEFAULTS.spotSize,
  spread = DEFAULTS.spread,
  portal = false,
  className,
  style,
  colors: colorsProp,
}: PulsatingBorderProps) {
  const colors = Array.isArray(colorsProp) && colorsProp.length ? colorsProp : DEFAULT_COLORS;

  const hostRef = React.useRef<HTMLDivElement>(null);
  const [rect, setRect] = React.useState({ left: 0, top: 0, w: 0, h: 0 });
  const [portalTarget, setPortalTarget] = React.useState<HTMLElement | null>(null);

  React.useEffect(() => {
    if (portal) setPortalTarget(document.body);
    else setPortalTarget(null);
  }, [portal]);

  /* The canvas is sized and placed from the host's measured box, so every
     move has to be observed: resize of the host, resize of the window, and —
     for the fixed/portalled case — any scroll in any ancestor. Reads are
     coalesced into one rAF so a scroll burst costs a single layout read. */
  React.useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let raf = 0;

    const read = () => {
      raf = 0;
      const r = host.getBoundingClientRect();
      const w = host.clientWidth;
      const h = host.clientHeight;
      setRect((prev) =>
        prev.left === r.left && prev.top === r.top && prev.w === w && prev.h === h
          ? prev
          : { left: r.left, top: r.top, w, h },
      );
    };

    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(read);
    };

    read();
    const ro = new ResizeObserver(schedule);
    ro.observe(host);
    window.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
    };
  }, []);

  const worldW = rect.w + spread * 2;
  const worldH = rect.h + spread * 2;
  const marginX = worldW > 0 ? spread / worldW : 0;
  const marginY = worldH > 0 ? spread / worldH : 0;

  /* A px radius is only meaningful once the host has been measured; before
     that the percentage default stands in and is corrected on the first
     layout pass. Clamped to 100 so an over-large value reads as a pill
     instead of wrapping into an odd shape. */
  const effectiveRadius =
    radiusPx != null && worldW > 0 && worldH > 0
      ? Math.min(100, (radiusPx / (Math.min(worldW, worldH) / 2)) * 100)
      : radius;

  /**
   * Headroom for the glow to fall off into.
   *
   * The canvas has to be bigger than the border path or the bloom is clipped
   * at the element's own edge and reads as a hard rectangle. But when there
   * is no bloom, no softness and no smoke there is nothing to fall off, and
   * the same rule would wrap a 1px line in up to 480px of transparent canvas
   * on every side — a large WebGL surface composited every frame for nothing,
   * and one that overlaps whatever sits next to the composer.
   *
   * So the room is spent only when something actually spills. A hard-edged
   * border still needs a little: the path runs along the world's edge, so
   * half the line's own width falls outside it and would be clipped by a
   * canvas sized exactly to the host — which shows up as an outline that is
   * thinner on the outside than the inside, or missing altogether.
   */
  const spills = bloom > 0 || softness > 0 || smoke > 0;
  const lineWidth = Math.ceil((thickness / 100) * Math.min(worldW, worldH));
  const room = spills
    ? Math.min(MAX_ROOM, Math.ceil(GLOW_ROOM * Math.min(worldW, worldH)))
    : lineWidth + 1;
  const bleed = spread + room;
  const canvasW = rect.w + bleed * 2;
  const canvasH = rect.h + bleed * 2;
  const measured = rect.w > 0 && rect.h > 0;
  const escapes = portalTarget !== null;

  const layer = measured ? (
    <PulsingBorder
      colors={colors}
      colorBack={colorBack}
      speed={speed}
      roundness={effectiveRadius / 100}
      thickness={thickness / 100}
      softness={softness / 100}
      intensity={intensity / 100}
      bloom={bloom / 100}
      spots={SPOTS}
      spotSize={(spotSize / 100) * 0.5}
      pulse={PULSE}
      smoke={smoke / 100}
      smokeSize={smokeSize / 100}
      worldWidth={worldW}
      worldHeight={worldH}
      fit="none"
      marginLeft={marginX}
      marginRight={marginX}
      marginTop={marginY}
      marginBottom={marginY}
      scale={1}
      rotation={0}
      offsetX={0}
      offsetY={0}
      originX={0.5}
      originY={0.5}
      frame={0}
      style={{
        position: escapes ? 'fixed' : 'absolute',
        left: escapes ? rect.left - bleed : -bleed,
        top: escapes ? rect.top - bleed : -bleed,
        width: canvasW,
        height: canvasH,
        pointerEvents: 'none',
      }}
    />
  ) : null;

  return (
    <div
      ref={hostRef}
      className={className}
      aria-hidden="true"
      style={{
        position: 'absolute',
        inset: 0,
        pointerEvents: 'none',
        overflow: 'visible',
        ...style,
      }}
    >
      {escapes && portalTarget ? createPortal(layer, portalTarget) : layer}
    </div>
  );
}

export default PulsatingBorder;
