// src/shared/glass.js — Background-Adaptive Glass UI Engine (GLASS_UI.md v2 §11)

const registry = new Set();
const hasMedia = n => /^(IMG|VIDEO|CANVAS)$/.test(n.tagName);

const toLin = c => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lum = ([r, g, b]) => 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);

function parseColor(css) {
  if (!css) return null;
  const m = css.match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  const [r, g, b, a = 1] = parts;
  return a < 0.5 ? null : [r, g, b];
}

const cv = typeof document !== 'undefined' ? document.createElement('canvas') : null;
if (cv) cv.width = cv.height = 24;
const cx = cv ? cv.getContext('2d', { willReadFrequently: true }) : null;

// Cache decoded background-image elements (e.g. Electron #desktop-backdrop-layer) for zero-allocation luminance sampling
const bgImgCache = new Map();
function getCachedBgImg(url) {
  if (!url) return null;
  let entry = bgImgCache.get(url);
  if (entry) return entry.loaded ? entry.img : null;
  if (bgImgCache.size > 6) bgImgCache.clear();
  const img = new Image();
  img.crossOrigin = 'anonymous';
  const rec = { img, loaded: false };
  bgImgCache.set(url, rec);
  img.onload = () => { rec.loaded = true; schedule(); };
  img.src = url;
  return rec.loaded ? img : null;
}

function sampleBgLayer(node, box) {
  if (!cx) return null;
  const urlMatch = getComputedStyle(node).backgroundImage?.match(/url\(["']?([^"')]+)["']?\)/);
  if (!urlMatch) return null;
  const img = getCachedBgImg(urlMatch[1]);
  if (!img || !img.naturalWidth || !img.naturalHeight) return null;
  const r = node.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  const s = Math.max(r.width / img.naturalWidth, r.height / img.naturalHeight);
  const ox = (img.naturalWidth - r.width / s) / 2;
  const oy = (img.naturalHeight - r.height / s) / 2;
  cx.clearRect(0, 0, 24, 24);
  cx.drawImage(
    img,
    Math.max(0, ox + (box.left - r.left) / s),
    Math.max(0, oy + (box.top - r.top) / s),
    Math.max(1, box.width / s),
    Math.max(1, box.height / s),
    0, 0, 24, 24
  );
  const d = cx.getImageData(0, 0, 24, 24).data;
  let R = 0, G = 0, B = 0;
  const n = d.length / 4;
  for (let i = 0; i < d.length; i += 4) { R += d[i]; G += d[i + 1]; B += d[i + 2]; }
  return [R / n, G / n, B / n];
}

function sampleMedia(node, box) {
  if (!cx) return null;
  const r = node.getBoundingClientRect();
  const sw = node.videoWidth || node.naturalWidth || node.width;
  const sh = node.videoHeight || node.naturalHeight || node.height;
  if (!r.width || !sw || !sh) return null;
  const s = Math.max(r.width / sw, r.height / sh);
  const ox = (sw - r.width / s) / 2;
  const oy = (sh - r.height / s) / 2;
  cx.clearRect(0, 0, 24, 24);
  cx.drawImage(
    node,
    Math.max(0, ox + (box.left - r.left) / s),
    Math.max(0, oy + (box.top - r.top) / s),
    Math.max(1, box.width / s),
    Math.max(1, box.height / s),
    0, 0, 24, 24
  );
  const d = cx.getImageData(0, 0, 24, 24).data;
  let R = 0, G = 0, B = 0;
  const n = d.length / 4;
  for (let i = 0; i < d.length; i += 4) { R += d[i]; G += d[i + 1]; B += d[i + 2]; }
  return [R / n, G / n, B / n];
}

export function behindLuminance(el) {
  const box = el.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  const out = [];
  for (const [px, py] of [[0.5, 0.5], [0.15, 0.15], [0.85, 0.15], [0.15, 0.85], [0.85, 0.85]]) {
    const x = box.left + box.width * px;
    const y = box.top + box.height * py;
    for (const n of document.elementsFromPoint(x, y)) {
      if (n === el || el.contains(n) || n.closest('.glass, .glass-surface, .glass-btn')) continue;
      const hint = n.closest('[data-glass-bg-lum]');
      if (hint) { out.push(+hint.dataset.glassBgLum); break; }
      let rgb = null;
      if (hasMedia(n)) {
        try { rgb = sampleMedia(n, box); } catch { /* tainted canvas */ }
      }
      if (!rgb && n.id === 'desktop-backdrop-layer') {
        try { rgb = sampleBgLayer(n, box); } catch {}
      }
      if (!rgb) rgb = parseColor(getComputedStyle(n).backgroundColor);
      if (rgb) { out.push(lum(rgb)); break; }
    }
  }
  return out.length ? out.reduce((a, b) => a + b) / out.length : null;
}

export function updateGlassLum(el) {
  if (!el || !el.isConnected) {
    registry.delete(el);
    return;
  }
  if (document.documentElement.getAttribute('data-glass-theme') === 'dark') {
    el.style.setProperty('--g-lum', '0.08');
    el.dataset.glassTone = 'dark';
    return;
  }
  const L = behindLuminance(el);
  if (L == null) return;
  el.style.setProperty('--g-lum', L.toFixed(3));
  el.dataset.glassTone = L > 0.5 ? 'bright' : L > 0.18 ? 'mid' : 'dark';
}

let raf = 0;
let autoScanObserver = null;
const schedule = () => {
  if (typeof requestAnimationFrame === 'undefined') return;
  if (typeof document !== 'undefined' && document.documentElement.getAttribute('data-glass-theme') === 'dark') return;
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => registry.forEach(updateGlassLum));
};

if (typeof addEventListener !== 'undefined') {
  ['scroll', 'resize'].forEach(e => addEventListener(e, schedule, { passive: true, capture: true }));
  setInterval(() => {
    if (registry.size && document.querySelector('video')) schedule();
  }, 500);
}

/** Adapt a glass element dynamically to its underlying backdrop luminance. */
export function glassAdapt(el) {
  if (!el) return () => {};
  registry.add(el);
  updateGlassLum(el);
  return () => registry.delete(el);
}

/** Scan all current .glass / .glass-surface / .glass-btn nodes and refresh --g-lum. */
export function refreshAllGlassLuminance(root = typeof document !== 'undefined' ? document : null) {
  if (!root) return;
  if (typeof document !== 'undefined' && document.documentElement.getAttribute('data-glass-theme') === 'dark') return;
  root.querySelectorAll('.glass, .glass-surface, .glass-btn').forEach(el => {
    if (!el.closest('.glass, .glass-surface, .glass-btn') || el.matches('.glass, .glass-surface, .glass-btn')) {
      registry.add(el);
      updateGlassLum(el);
    }
  });
}

export function enableGlassRefractIfChromium() {
  if (typeof document === 'undefined' || typeof navigator === 'undefined') return;
  if (window.chrome && !/Edg|OPR/.test(navigator.userAgent)) {
    document.documentElement.classList.add('glass-refract');
  }
}

export function startGlassObserver(root = typeof document !== 'undefined' ? document.body : null) {
  enableGlassRefractIfChromium();
  if (!root || autoScanObserver) return () => {};
  autoScanObserver = new MutationObserver(() => schedule());
  autoScanObserver.observe(root, { childList: true, subtree: true });
  return () => {
    autoScanObserver?.disconnect();
    autoScanObserver = null;
  };
}

/**
 * glass(el, opts) — apply the Background-Adaptive Glass UI v2 system to any element.
 * @param {HTMLElement} el
 * @param {Object} [opts]
 * @param {'frosted'|'clear'|'blur'|'dark'} [opts.variant='frosted']
 * @param {'xs'|'sm'|'md'|'lg'|'xl'|'pill'|'circle'|'sharp'} [opts.shape='lg']
 * @param {number}  [opts.blur]
 * @param {number}  [opts.tint]
 * @param {boolean} [opts.interactive=false]
 * @param {boolean} [opts.refract=false]
 * @param {boolean} [opts.adaptive=true]
 * @param {number}  [opts.lum]
 */
export function glass(el, {
  variant = 'frosted',
  shape = 'lg',
  blur,
  tint,
  interactive = false,
  refract = false,
  adaptive = true,
  lum: fixed
} = {}) {
  if (!el) return el;
  const shapeCls = ['pill', 'circle', 'sharp'].includes(shape) ? `glass--${shape}` : `glass--r-${shape}`;
  el.classList.add('glass', `glass--${variant}`, shapeCls);
  if (interactive) el.classList.add('glass--interactive');
  if (refract) el.classList.add('glass--refract');
  if (blur != null) el.style.setProperty('--g-blur', `${blur}px`);
  if (tint != null) el.style.setProperty('--g-tint', String(tint));
  if (fixed != null) el.style.setProperty('--g-lum', String(fixed));
  else if (adaptive) el.__glassOff = glassAdapt(el);
  return el;
}

glass.destroy = el => {
  if (!el) return;
  el.__glassOff?.();
  registry.delete(el);
  el.className = el.className.replace(/\bglass[\w-]*\b/g, '').trim();
};
