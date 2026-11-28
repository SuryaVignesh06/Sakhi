// src/shared/ambient-wash.js — 48x48 Mesh Wash + Vignette + 4% Static Noise (Prompt v7 Section 4.3)
import { getStaticNoiseTile } from './gradient.js';

function hexToRgba(color, alpha) {
  if (!color || !color.startsWith('#')) return color;
  const h = color.slice(1);
  const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
  const num = parseInt(full, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Paint 48x48 upscaled canvas with 3 radial mesh gradients (<=70% intensity), vignette, and static 4% noise.
 */
export function paintAmbientWash(canvas, colors = ['#4E5566', '#2C313D', '#10131A']) {
  if (!canvas || !canvas.getContext) return;
  canvas.width = 48;
  canvas.height = 48;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, 48, 48);
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, 48, 48);

  const c0 = colors[0] || '#4E5566';
  const c1 = colors[1] || '#2C313D';
  const c2 = colors[2] || '#10131A';

  // 3 radial gradients at ~(20%,30%), (80%,20%), (65%,90%) with radii 60-90% over #000 at <= 70% intensity
  const blobs = [
    { x: 48 * 0.20, y: 48 * 0.30, r: 48 * 0.72, c: c0, a: 0.65 },
    { x: 48 * 0.80, y: 48 * 0.20, r: 48 * 0.66, c: c1, a: 0.58 },
    { x: 48 * 0.65, y: 48 * 0.90, r: 48 * 0.82, c: c2, a: 0.68 }
  ];

  for (const b of blobs) {
    const g = ctx.createRadialGradient(b.x, b.y, 1, b.x, b.y, b.r);
    g.addColorStop(0, hexToRgba(b.c, b.a));
    g.addColorStop(0.35, hexToRgba(b.c, +(b.a * 0.62).toFixed(3)));
    g.addColorStop(0.68, hexToRgba(b.c, +(b.a * 0.22).toFixed(3)));
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 48, 48);
  }

  // Vignette: radial-gradient(transparent 55%, rgba(0,0,0,.85) 100%)
  const gv = ctx.createRadialGradient(24, 24, 24 * 0.55, 24, 24, 34);
  gv.addColorStop(0, 'rgba(0,0,0,0)');
  gv.addColorStop(0.72, 'rgba(0,0,0,0.45)');
  gv.addColorStop(1, 'rgba(0,0,0,0.90)');
  ctx.fillStyle = gv;
  ctx.fillRect(0, 0, 48, 48);

  // Subtle 4% static noise overlay to kill Mach banding
  const noise = getStaticNoiseTile(48);
  if (noise) {
    ctx.drawImage(noise, 0, 0, 48, 48);
  }
}

export function initAmbientWash(canvas, options = {}) {
  if (!canvas) return;
  if (Array.isArray(options.colors) && options.colors.length) {
    paintAmbientWash(canvas, options.colors);
    return;
  }
  const theme = options.theme || 'liquid';
  const themeColors = {
    liquid: ['#4E5566', '#2B303C', '#10131A'],
    clear:  ['#687185', '#343A47', '#13161F'],
    dark:   ['#2E323D', '#1A1C23', '#090A0D']
  };
  paintAmbientWash(canvas, themeColors[theme] || themeColors.liquid);
}
