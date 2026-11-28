// src/widget/silk-wave.js — Realistic Stippled Silk-Mesh Music Wave Canvas (GPU-lightweight, beat/play aware)
import { registry } from '../shared/registry.js';

const ACTIVE_WAVES = new WeakMap();

function parseRgbCss(cssColor, fallback) {
  if (!cssColor) return fallback;
  const hex = cssColor.trim().match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const rgb = cssColor.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  return fallback;
}

export function attachSilkWave(canvas, { playing = false, variant = 'card' } = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return null;

  const existing = ACTIVE_WAVES.get(canvas);
  if (existing) {
    existing.setPlaying(playing);
    return existing;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  let isPlaying = Boolean(playing);
  let rafId = null;
  let lastTs = 0;
  let phase = 0.85;
  let destroyed = false;

  const isReduced = () =>
    Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) ||
    document.documentElement.getAttribute('data-reduce-motion') === 'true' ||
    document.documentElement.getAttribute('data-perf-mode') === 'true';

  const drawFrame = () => {
    if (destroyed || !canvas.isConnected) return;
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(80, Math.round(rect.width || canvas.clientWidth || 240));
    const cssH = Math.max(24, Math.round(rect.height || canvas.clientHeight || 44));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const host = canvas.parentElement || canvas;
    const cs = getComputedStyle(host);
    const cA = parseRgbCss(cs.getPropertyValue('--mc-wave-a'), [22, 86, 224]);
    const cB = parseRgbCss(cs.getPropertyValue('--mc-wave-b'), [22, 220, 214]);
    const cC = parseRgbCss(cs.getPropertyValue('--mc-wave-c'), [46, 146, 240]);

    const grad = ctx.createLinearGradient(0, 0, cssW, 0);
    grad.addColorStop(0, `rgba(${cA[0]}, ${cA[1]}, ${cA[2]}, 0)`);
    grad.addColorStop(0.16, `rgba(${cA[0]}, ${cA[1]}, ${cA[2]}, 0.72)`);
    grad.addColorStop(0.5, `rgba(${cB[0]}, ${cB[1]}, ${cB[2]}, 0.96)`);
    grad.addColorStop(0.84, `rgba(${cC[0]}, ${cC[1]}, ${cC[2]}, 0.72)`);
    grad.addColorStop(1, `rgba(${cC[0]}, ${cC[1]}, ${cC[2]}, 0)`);

    const strands = variant === 'pill' ? 18 : 26;
    const steps = variant === 'pill' ? 46 : 64;
    const cy = variant === 'card' ? cssH * 0.56 : cssH * 0.54;
    const baseAmp = isPlaying ? cssH * (variant === 'pill' ? 0.24 : 0.19) : cssH * (variant === 'pill' ? 0.12 : 0.10);
    const twistSpread = cssH * (variant === 'pill' ? 0.20 : 0.17);

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = grad;

    for (let s = 0; s < strands; s++) {
      const u = s / Math.max(1, strands - 1);
      const centerWeight = 1 - Math.abs(u - 0.5) * 2;
      const alphaBase = variant === 'pill' ? 0.055 : 0.065;
      const alphaPeak = variant === 'pill' ? 0.26 : 0.34;
      ctx.globalAlpha = alphaBase + Math.pow(centerWeight, 1.5) * alphaPeak;
      ctx.lineWidth = centerWeight > 0.72 ? 1.05 : 0.7;
      if (s % 2 === 1) ctx.setLineDash([1.5, 2.0]);
      else ctx.setLineDash([]);

      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const x = t * cssW;
        const env = Math.pow(Math.sin(Math.PI * t), 1.6);
        const fold1 = Math.sin(t * 7.6 - phase + u * 2.5) * baseAmp;
        const fold2 = Math.sin(t * 13.8 + phase * 1.35 - u * 1.9) * (baseAmp * 0.42);
        const fold3 = (u - 0.5) * twistSpread * Math.cos(t * 4.8 - phase * 0.65 + u * 1.2);
        const y = cy + env * (fold1 + fold2 + fold3);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.restore();
  };

  const loop = (ts) => {
    if (destroyed || !canvas.isConnected) {
      stop();
      return;
    }
    if (!lastTs) lastTs = ts;
    const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
    lastTs = ts;

    const shell = document.getElementById('island-shell');
    const morphing = shell?.dataset.morphing === '1';
    if (isPlaying && !morphing && !isReduced()) {
      phase += dt * (variant === 'pill' ? 1.85 : 1.55);
      drawFrame();
      rafId = registry.requestAnimationFrame(loop);
    } else if (morphing) {
      rafId = registry.requestAnimationFrame(loop);
    } else {
      rafId = null;
      drawFrame();
    }
  };

  const start = () => {
    drawFrame();
    if (!isPlaying || isReduced()) return;
    if (rafId === null) {
      lastTs = 0;
      rafId = registry.requestAnimationFrame(loop);
    }
  };

  const stop = () => {
    if (rafId !== null) {
      registry.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const ctrl = {
    setPlaying(nextPlaying) {
      isPlaying = Boolean(nextPlaying);
      if (isPlaying && !isReduced()) {
        start();
      } else {
        stop();
        drawFrame();
      }
    },
    redraw() {
      drawFrame();
    },
    destroy() {
      destroyed = true;
      stop();
    }
  };

  ACTIVE_WAVES.set(canvas, ctrl);
  start();
  return ctrl;
}
