// src/shared/gradient.js — OKLab/OKLCH Gradient System, Median-Cut Palette & Noise (Prompt v7 Section 4.3)

const smooth = t => t * t * (3 - 2 * t);

const lin = c => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = x => Math.round(Math.min(1, Math.max(0, x <= 0.0031308 ? 12.92 * x : 1.055 * (x ** (1 / 2.4)) - 0.055)) * 255);

export function rgbToOklab(r, g, b) {
  const rl = lin(r), gl = lin(g), bl = lin(b);
  const l = Math.cbrt(0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl);
  const m = Math.cbrt(0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl);
  const s = Math.cbrt(0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
  ];
}

export function oklabToOklch(L, a, b) {
  const C = Math.hypot(a, b);
  const h = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
  return [L, C, h];
}

export function oklchToRgb(L, C, h) {
  const rad = (h * Math.PI) / 180;
  const a = C * Math.cos(rad);
  const b = C * Math.sin(rad);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  return [
    gam(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    gam(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    gam(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)
  ];
}

export function rgbCss([r, g, b]) {
  return `rgb(${r}, ${g}, ${b})`;
}

export function hexFromRgb([r, g, b]) {
  return '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

/**
 * Eased multi-stop OKLab gradient (>= 6 stops, smoothstep weights) to eliminate Mach banding.
 */
export function eased(color, dir = '180deg', n = 8, max = 1) {
  const stops = Math.max(6, n);
  const s = Array.from({ length: stops + 1 }, (_, i) => {
    const t = i / stops;
    return `color-mix(in oklab, ${color} ${(smooth(t) * max * 100).toFixed(1)}%, transparent) ${(t * 100).toFixed(1)}%`;
  });
  return `linear-gradient(${dir} in oklab, ${s.join(',')})`;
}

/**
 * Median-cut quantization on a 32x32 sample -> 3 OKLCH-boosted colours (C >= 0.12, L in [0.35, 0.75]).
 */
export function extractPaletteFromCanvas(srcCanvas) {
  const w = 32, h = 32;
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(srcCanvas, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;

  const pixels = [];
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 180) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const [L, a, bk] = rgbToOklab(r, g, b);
    if (L < 0.08 || L > 0.96) continue;
    pixels.push([r, g, b]);
  }

  if (pixels.length < 4) {
    return ['#5B9CFF', '#A78BFA', '#2E234E'];
  }

  const medianCut = (bucket, depth) => {
    if (depth === 0 || bucket.length <= 2) return [bucket];
    let rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0;
    for (const p of bucket) {
      if (p[0] < rMin) rMin = p[0]; if (p[0] > rMax) rMax = p[0];
      if (p[1] < gMin) gMin = p[1]; if (p[1] > gMax) gMax = p[1];
      if (p[2] < bMin) bMin = p[2]; if (p[2] > bMax) bMax = p[2];
    }
    const rRange = rMax - rMin, gRange = gMax - gMin, bRange = bMax - bMin;
    const ch = rRange >= gRange && rRange >= bRange ? 0 : gRange >= bRange ? 1 : 2;
    bucket.sort((x, y) => x[ch] - y[ch]);
    const mid = bucket.length >> 1;
    return [...medianCut(bucket.slice(0, mid), depth - 1), ...medianCut(bucket.slice(mid), depth - 1)];
  };

  const buckets = medianCut(pixels, 2)
    .filter(b => b.length > 0)
    .sort((a, b) => b.length - a.length);

  const avgRgb = (bucket) => {
    let r = 0, g = 0, b = 0;
    for (const p of bucket) { r += p[0]; g += p[1]; b += p[2]; }
    return [r / bucket.length, g / bucket.length, b / bucket.length];
  };

  const boostColor = (rgb, targetL) => {
    const [L, a, b] = rgbToOklab(rgb[0], rgb[1], rgb[2]);
    let [, C, hue] = oklabToOklch(L, a, b);
    C = Math.max(0.12, Math.min(0.24, C * 1.25));
    const clampedL = Math.max(0.35, Math.min(0.75, targetL ?? L));
    return hexFromRgb(oklchToRgb(clampedL, C, hue));
  };

  const c0 = boostColor(avgRgb(buckets[0]), 0.65);
  const c1 = boostColor(avgRgb(buckets[1] || buckets[0]), 0.52);
  const c2 = boostColor(avgRgb(buckets[2] || buckets[buckets.length - 1]), 0.37);
  return [c0, c1, c2];
}

const paletteCache = new Map();

export function extractArtworkPalette(imgUrl) {
  if (!imgUrl) return Promise.resolve(['#5B9CFF', '#A78BFA', '#2E234E']);
  if (paletteCache.has(imgUrl)) return Promise.resolve(paletteCache.get(imgUrl));

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const pal = extractPaletteFromCanvas(img);
        paletteCache.set(imgUrl, pal);
        resolve(pal);
      } catch {
        resolve(['#5B9CFF', '#A78BFA', '#2E234E']);
      }
    };
    img.onerror = () => resolve(['#5B9CFF', '#A78BFA', '#2E234E']);
    img.src = imgUrl;
  });
}

let cachedNoiseTile = null;

/**
 * Generates a static 4% noise tile canvas to eliminate gradient banding on dark areas.
 */
export function getStaticNoiseTile(size = 96) {
  if (cachedNoiseTile) return cachedNoiseTile;
  if (typeof document === 'undefined') return null;
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;
  // Deterministic PRNG for static noise (never animated)
  let seed = 133742;
  for (let i = 0; i < d.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const v = (seed >>> 24) & 0xff;
    d[i] = v;
    d[i + 1] = v;
    d[i + 2] = v;
    d[i + 3] = 10; // ~4% alpha
  }
  ctx.putImageData(img, 0, 0);
  cachedNoiseTile = cv;
  return cv;
}

export function sourceSkin(sourceApp = '') {
  const s = (sourceApp || '').toLowerCase();
  if (s.includes('spotify')) {
    return { name: 'Spotify', badgeColor: '#1DB954', glow: '#1ed760', low: '#0f5c2e', isDot: true };
  }
  if (s.includes('applemusic') || s.includes('itunes')) {
    return { name: 'Apple Music', badgeColor: '#FA2D48', glow: '#ff5a76', low: '#7a1224', isDot: false };
  }
  if (s.includes('youtube')) {
    return { name: s.includes('music') ? 'YouTube Music' : 'YouTube', badgeColor: '#FF0033', glow: '#ff3355', low: '#6b0a1a', isDot: false };
  }
  return { name: sourceApp || 'Media', badgeColor: '#5B9CFF', glow: '#5B9CFF', low: '#1d1030', isDot: false };
}
