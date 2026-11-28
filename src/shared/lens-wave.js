// src/shared/lens-wave.js — Prompt v8 Section 8.1 / REF-06 Lens-Wave Visualizer (Canvas 2D, 30fps, half-res)
import { registry } from './registry.js';

/**
 * Draw REF-06 vertical ellipse (lens) slices with overlapping back purple, front gradient, and inner orange lobes.
 */
export class LensWaveVisualizer {
  constructor(canvas, {
    slices = 34,
    mode = 'widget', // 'widget' | 'pill'
    paletteMode = 'reference', // 'reference' | 'artwork'
    artworkColors = ['#7FD6A8', '#C58BE8', '#F0713F', '#8A3CFF']
  } = {}) {
    this.canvas = canvas;
    this.ctx = canvas?.getContext?.('2d') || null;
    this.slices = slices;
    this.mode = mode;
    this.paletteMode = paletteMode;
    this.artworkColors = artworkColors;

    this.playing = false;
    this.level = 0;
    this.smoothLevel = 0;
    this.pauseBlend = 1; // 1 = playing, 0 = paused
    this.rippleT = -1;
    this.phase = 0;
    this.lastDraw = 0;
    this.rafId = null;
    this.destroyed = false;

    this._tick = this._tick.bind(this);
  }

  setPlaying(on) {
    this.playing = Boolean(on);
  }

  setLevel(lvl) {
    const n = Number(lvl);
    this.level = Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
  }

  setPalette(paletteMode, artworkColors) {
    if (paletteMode) this.paletteMode = paletteMode;
    if (Array.isArray(artworkColors) && artworkColors.length >= 3) {
      this.artworkColors = artworkColors;
    }
  }

  triggerRipple() {
    this.rippleT = performance.now();
  }

  start() {
    if (this.destroyed || this.rafId || !this.ctx) return;
    this.rafId = registry.requestAnimationFrame(this._tick);
  }

  stop() {
    if (this.rafId) {
      registry.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  destroy() {
    this.destroyed = true;
    this.stop();
  }

  _tick(now) {
    if (this.destroyed || !this.canvas?.isConnected) {
      this.rafId = null;
      return;
    }
    if (!document.hidden && now - this.lastDraw >= 33) {
      this.lastDraw = now;
      this._draw(now);
    }
    this.rafId = registry.requestAnimationFrame(this._tick);
  }

  _draw(now) {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (!ctx || w <= 0 || h <= 0) return;

    const targetPause = this.playing ? 1 : 0;
    this.pauseBlend += (targetPause - this.pauseBlend) * 0.16;
    const targetLvl = this.playing ? Math.max(0.18, Math.min(1, this.level * 1.35 + 0.15)) : 0;
    this.smoothLevel += (targetLvl - this.smoothLevel) * 0.22;
    this.phase += this.playing ? (0.04 + this.smoothLevel * 0.05) : 0.005;

    ctx.clearRect(0, 0, w, h);

    const N = this.slices;
    const slot = w / Math.max(1, N);
    const cy = h * 0.5;
    const maxH = h * (this.mode === 'pill' ? 0.92 : 0.88);
    const t = this.phase;

    // Ripple outward from center on track change
    let rippleFactor = 0;
    if (this.rippleT > 0) {
      const elapsed = (now - this.rippleT) / 1000;
      if (elapsed > 0.75) this.rippleT = -1;
      else rippleFactor = Math.sin(elapsed * Math.PI * 2.5) * Math.max(0, 1 - elapsed / 0.75);
    }

    const useArtwork = this.paletteMode === 'artwork' && this.artworkColors?.length >= 3;
    const cTeal = useArtwork ? this.artworkColors[0] : '#7FD6A8';
    const cLilac = useArtwork ? (this.artworkColors[1] || '#C58BE8') : '#C58BE8';
    const cOrange = useArtwork ? (this.artworkColors[2] || '#F0713F') : '#F0713F';
    const cPurple = useArtwork ? (this.artworkColors[1] || '#8A3CFF') : '#8A3CFF';

    const horizGrad = ctx.createLinearGradient(0, 0, w, 0);
    horizGrad.addColorStop(0.0, cTeal);
    horizGrad.addColorStop(0.45, cLilac);
    horizGrad.addColorStop(0.65, cOrange);
    horizGrad.addColorStop(1.0, cPurple);

    const isMuted = !this.playing && this.pauseBlend < 0.15;
    const baseAlpha = isMuted ? 0.36 : (0.42 + 0.48 * this.pauseBlend);

    // Compute slice geometry once per frame
    const geom = new Array(N);
    for (let i = 0; i < N; i++) {
      const xNorm = N > 1 ? i / (N - 1) : 0.5;
      const cx = (i + 0.5) * slot;
      const env = Math.exp(-Math.pow((xNorm - 0.42) / 0.28, 2));
      const wave = Math.sin(2 * Math.PI * (1.6 * xNorm - 0.35 * t));
      const rip = rippleFactor * Math.exp(-Math.abs(xNorm - 0.5) * 4) * 0.25;
      const playGain = 0.12 + 0.88 * this.pauseBlend;
      const sliceH = Math.max(
        2,
        maxH * playGain * (0.18 + 0.82 * env * (0.55 + 0.45 * (0.5 + 0.5 * wave + rip)) * (0.6 + 0.8 * this.smoothLevel))
      );
      const rx = Math.max(1.1, (slot * 0.54) * (0.35 + 0.65 * env));
      geom[i] = { xNorm, cx, rx, ry: sliceH * 0.5 };
    }

    // Pass 1: Back Purple Layer (#8A3CFF, rx * 1.0)
    ctx.save();
    ctx.globalAlpha = isMuted ? 0.22 : baseAlpha * 0.72;
    ctx.fillStyle = isMuted ? '#6b7280' : cPurple;
    for (let i = 0; i < N; i++) {
      const g = geom[i];
      ctx.beginPath();
      ctx.ellipse(g.cx + 1.2, cy, g.rx, g.ry, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Pass 2: Front Multi-Stop Gradient Layer (rx * 0.8, h * 0.82, slight phase +0.15)
    ctx.save();
    ctx.globalAlpha = baseAlpha;
    ctx.fillStyle = isMuted ? '#9ca3af' : horizGrad;
    for (let i = 0; i < N; i++) {
      const g = geom[i];
      const ryFront = Math.max(1, g.ry * 0.82);
      const rxFront = Math.max(0.9, g.rx * 0.8);
      ctx.beginPath();
      ctx.ellipse(g.cx, cy, rxFront, ryFront, 0, 0, Math.PI * 2);
      ctx.fill();

      // Glassy left-to-right rim highlight inside each front slice
      if (rxFront >= 2.2) {
        ctx.fillStyle = 'rgba(255,255,255,0.16)';
        ctx.beginPath();
        ctx.ellipse(g.cx - rxFront * 0.28, cy, rxFront * 0.35, ryFront * 0.86, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = isMuted ? '#9ca3af' : horizGrad;
      }
    }
    ctx.restore();

    // Pass 3: Inner Orange Ellipses inside right-side purple slices (REF-06)
    if (!isMuted) {
      ctx.save();
      ctx.globalAlpha = 0.78 * this.pauseBlend;
      ctx.fillStyle = cOrange;
      for (let i = 0; i < N; i++) {
        const g = geom[i];
        if (g.xNorm < 0.45) continue;
        const rxIn = Math.max(0.7, g.rx * 0.46);
        const ryIn = Math.max(1, g.ry * 0.56);
        ctx.beginPath();
        ctx.ellipse(g.cx + 0.6, cy, rxIn, ryIn, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }
}
