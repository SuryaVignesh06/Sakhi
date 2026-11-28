/**
 * Song-Gradient Palette Engine (v3)
 * Extracts theme tokens in OKLCH: --g-low, --g-mid, --g-glow, --accent
 * Enforces WCAG contrast >= 4.5:1 against white text.
 */

const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = (x: number) => Math.round(Math.min(1, Math.max(0, x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)) * 255);

function toOklab(r: number, g: number, b: number): [number, number, number] {
  const lr = lin(r);
  const lg = lin(g);
  const lb = lin(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
  ];
}

function fromOklch(L: number, C: number, h: number): [number, number, number] {
  const a = C * Math.cos(h * Math.PI / 180);
  const b = C * Math.sin(h * Math.PI / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  return [
    gam( 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    gam(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    gam(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)
  ];
}

const css = ([r, g, b]: [number, number, number]) => `rgb(${r} ${g} ${b})`;
const relLum = ([r, g, b]: [number, number, number]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const contrastWhite = (rgb: [number, number, number]) => 1.05 / (relLum(rgb) + 0.05);

export interface PaletteTokens {
  '--g-low': string;
  '--g-mid': string;
  '--g-glow': string;
  '--accent': string;
}

export const FALLBACK_PALETTE: PaletteTokens = {
  '--g-low': '#7a1d1d',
  '--g-mid': '#35101a',
  '--g-glow': '#ff5a4a',
  '--accent': '#ff453a'
};

export function paletteFromPixels(d: Uint8ClampedArray): PaletteTokens {
  const bins = Array.from({ length: 12 }, () => ({ w: 0, L: 0, C: 0, h: 0, x: 0, y: 0 }));

  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 200) continue;
    const [L, a, b] = toOklab(d[i], d[i + 1], d[i + 2]);
    const C = Math.hypot(a, b);
    if (C < 0.035 || L < 0.12 || L > 0.96) continue; // ignore near-grey, near-black, near-white

    const h = (Math.atan2(b, a) * 180 / Math.PI + 360) % 360;
    const k = Math.floor(h / 30) % 12;
    const w = C * C; // chroma-weighted
    const o = bins[k];
    o.w += w;
    o.L += L * w;
    o.C += C * w;
    o.x += Math.cos(h * Math.PI / 180) * w;
    o.y += Math.sin(h * Math.PI / 180) * w;
  }

  const ranked = bins.filter(b => b.w > 0).sort((a, b) => b.w - a.w);
  if (!ranked.length) return FALLBACK_PALETTE; // greyscale fallback

  const hueOf = (o: typeof bins[0]) => (Math.atan2(o.y, o.x) * 180 / Math.PI + 360) % 360;
  const p = ranked[0];
  const h1 = hueOf(p);
  const C1 = p.C / p.w;
  const s = ranked.find(o => {
    const dh = Math.abs(((hueOf(o) - h1 + 540) % 360) - 180);
    return dh > 40;
  });
  const h2 = s ? hueOf(s) : (h1 + 28) % 360;

  const C = Math.min(0.2, Math.max(0.12, C1 * 1.15)); // vivid but not neon
  let low = fromOklch(0.40, C, h1);
  const mid = fromOklch(0.25, C * 0.8, h1);

  // Keep white text readable on low (>= 4.8 contrast)
  for (let L = 0.40; contrastWhite(low) < 4.8 && L > 0.2; L -= 0.02) {
    low = fromOklch(L, C, h1);
  }

  return {
    '--g-low': css(low),
    '--g-mid': css(mid),
    '--g-glow': css(fromOklch(0.56, 0.17, h2)),
    '--accent': css(fromOklch(0.70, 0.19, h1))
  };
}

/**
 * Extracts palette from an image URL or Blob, and automatically updates
 * both :root (for the whole Sakhi app) and optionally a target element.
 */
export async function extractAndApplySongPalette(
  imageUrl?: string | null,
  targetEl?: HTMLElement | null
): Promise<PaletteTokens> {
  if (!imageUrl) {
    applyPalette(FALLBACK_PALETTE, targetEl);
    return FALLBACK_PALETTE;
  }

  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = imageUrl;
    await img.decode();

    const N = 24;
    const canvas = document.createElement('canvas');
    canvas.width = N;
    canvas.height = N;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      applyPalette(FALLBACK_PALETTE, targetEl);
      return FALLBACK_PALETTE;
    }

    ctx.drawImage(img, 0, 0, N, N);
    const d = ctx.getImageData(0, 0, N, N).data;
    const tokens = paletteFromPixels(d);

    applyPalette(tokens, targetEl);
    return tokens;
  } catch (err) {
    console.warn('Song palette extraction fallback:', err);
    applyPalette(FALLBACK_PALETTE, targetEl);
    return FALLBACK_PALETTE;
  }
}

/**
 * Applies palette CSS properties to document.documentElement (app-wide)
 * and an optional target element with smooth CSS transitions.
 */
export function applyPalette(tokens: PaletteTokens, targetEl?: HTMLElement | null) {
  if (typeof document === 'undefined') return;

  const root = document.documentElement;
  for (const [k, v] of Object.entries(tokens)) {
    root.style.setProperty(k, v);
    if (targetEl && targetEl !== root) {
      targetEl.style.setProperty(k, v);
    }
  }
}
