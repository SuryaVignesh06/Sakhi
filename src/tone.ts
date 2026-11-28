/**
 * Adaptive tone engine: sets data-tone on every .glass / .ring-btn based on what's behind it.
 * Reference: docs/UNIVERSAL_ADAPTIVE_GLASS_SPEC.md (Part 6)
 */
export type ToneName = 'dark' | 'mid' | 'light' | 'vivid';

const TONES: { name: ToneName; max: number }[] = [
  { name: 'dark', max: 0.28 },
  { name: 'mid', max: 0.58 },
  { name: 'light', max: 1.01 },
];

let cv: HTMLCanvasElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;

function getContext() {
  if (!cv && typeof document !== 'undefined') {
    cv = document.createElement('canvas');
    cv.width = cv.height = 16;
    ctx = cv.getContext('2d', { willReadFrequently: true });
  }
  return ctx;
}

const lum = ({ r, g, b }: { r: number; g: number; b: number }) => {
  const f = (c: number) => {
    c /= 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};

export function sampleUnder(
  el: HTMLElement,
  src: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement
): number | null {
  const context = getContext();
  if (!context) return null;

  const r = el.getBoundingClientRect();
  const s = src.getBoundingClientRect();
  const nw = (src as HTMLVideoElement).videoWidth || (src as HTMLImageElement).naturalWidth || src.width;
  const nh = (src as HTMLVideoElement).videoHeight || (src as HTMLImageElement).naturalHeight || src.height;
  if (!nw || !nh) return null;

  // object-fit: cover mapping
  const scale = Math.max(s.width / nw, s.height / nh);
  const ox = (s.width - nw * scale) / 2;
  const oy = (s.height - nh * scale) / 2;
  const sx = (r.left - s.left - ox) / scale;
  const sy = (r.top - s.top - oy) / scale;
  const sw = r.width / scale;
  const sh = r.height / scale;

  try {
    context.drawImage(
      src,
      Math.max(0, sx),
      Math.max(0, sy),
      Math.max(1, sw),
      Math.max(1, sh),
      0,
      0,
      16,
      16
    );
    const d = context.getImageData(0, 0, 16, 16).data;
    let L = 0;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      L += lum({ r: d[i], g: d[i + 1], b: d[i + 2] });
      n++;
    }
    return n ? L / n : null;
  } catch {
    return null; // tainted canvas (no CORS)
  }
}

export function toneFor(
  el: HTMLElement,
  bg: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement | null,
  previousTone?: ToneName
): ToneName {
  let L = bg ? sampleUnder(el, bg) : null;
  if (L == null) {
    const hint = el.closest('[data-tone-hint]')?.getAttribute('data-tone-hint') as ToneName | null;
    return hint || 'mid';
  }

  // Anti-flicker hysteresis (0.04 dead zone)
  if (previousTone === 'dark' && L < 0.28 + 0.04) return 'dark';
  if (previousTone === 'light' && L > 0.58 - 0.04) return 'light';

  const match = TONES.find((t) => L < t.max);
  return match ? match.name : 'mid';
}

export function initAdaptiveGlass({
  bg = null,
  selector = '.glass, .ring-btn, [data-adaptive-glass]',
}: {
  bg?: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement | null;
  selector?: string;
} = {}) {
  if (typeof document === 'undefined') return () => {};

  let raf = 0;
  const run = () => {
    raf = 0;
    const els = document.querySelectorAll<HTMLElement>(selector);
    for (const el of els) {
      const currentTone = el.dataset.tone as ToneName | undefined;
      const t = toneFor(el, bg, currentTone);
      if (el.dataset.tone !== t) el.dataset.tone = t;
    }
  };

  const queue = () => {
    if (!raf) raf = requestAnimationFrame(run);
  };

  window.addEventListener('scroll', queue, { passive: true });
  window.addEventListener('resize', queue);
  const mql = window.matchMedia('(prefers-color-scheme: dark)');
  mql.addEventListener('change', queue);

  let videoInterval: ReturnType<typeof setInterval> | null = null;
  if (bg instanceof HTMLVideoElement) {
    videoInterval = setInterval(queue, 500);
  }

  queue();

  return () => {
    if (raf) cancelAnimationFrame(raf);
    window.removeEventListener('scroll', queue);
    window.removeEventListener('resize', queue);
    mql.removeEventListener('change', queue);
    if (videoInterval) clearInterval(videoInterval);
  };
}
