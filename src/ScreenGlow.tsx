import { useEffect, useRef, useState } from 'react';
import './ScreenGlow.css';
import { feedbackColors, useSettings } from './settingsStore';

/** Diffuse colour waves along the four screen edges in a transparent,
 * click-through window. Soft radial gradients overlap into a continuous
 * field of light; there is no stroke or hard inner boundary. */
type Mode = 'reading' | 'acting' | 'pointing' | 'idle';
interface Spot { x: number; y: number; w: number; h: number; label: string }
function waveColor(position: number, palette: number[][]): string {
  const p = ((position % 1 + 1) % 1) * palette.length;
  const index = Math.floor(p);
  const from = palette[index], to = palette[(index + 1) % palette.length];
  const fraction = p - index;
  const mix = fraction * fraction * (3 - 2 * fraction);
  return from.map((channel, i) => Math.round(channel + (to[i] - channel) * mix)).join(',');
}

function paintWaves(ctx: CanvasRenderingContext2D, width: number, height: number,
  time: number, amp: number, act: number, palette: number[][]) {
  const perimeter = 2 * (width + height);
  const waves = Math.max(4, Math.round(perimeter / 480));
  const paint = (x: number, y: number, s: number, vertical: boolean) => {
    const phase = s / perimeter * Math.PI * 2;
    // Broad moving crests change the depth of the light, rather than drawing
    // a wavy line. Colour drifts independently through the same light field.
    const reach = (58 + 23 * Math.sin(phase * waves - time * 1.25)
      + 12 * Math.sin(phase * (waves + 2) + time * 0.7)) * (1 + act * 0.15);
    const color = waveColor(s / perimeter * 2 + time * 0.055, palette);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(vertical ? reach : 145, vertical ? 145 : reach);
    const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    gradient.addColorStop(0, `rgba(${color},${amp * 0.40})`);
    gradient.addColorStop(0.28, `rgba(${color},${amp * 0.27})`);
    gradient.addColorStop(0.62, `rgba(${color},${amp * 0.10})`);
    gradient.addColorStop(1, `rgba(${color},0)`);
    ctx.fillStyle = gradient;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  };
  // Even spacing and shared perimeter phase keep corners blended. Drawing
  // just these narrow edge regions leaves the screen center transparent.
  const horizontal = Math.ceil(width / 48), vertical = Math.ceil(height / 48);
  for (let i = 0; i <= horizontal; i++) {
    const x = width * i / horizontal;
    paint(x, 0, x, false);
    paint(x, height, width + height + width - x, false);
  }
  for (let i = 0; i <= vertical; i++) {
    const y = height * i / vertical;
    paint(width, y, width + y, true);
    paint(0, y, perimeter - y, true);
  }
}

const SHOW_LABEL = false;
const LABEL: Record<string, string> = {
  reading: 'Sakhi is reading your screen', acting: 'Sakhi is using your screen',
  phone: 'Your phone is controlling this screen', pointing: 'Sakhi found it',
  typing: 'Sakhi is typing', working: 'Sakhi is working on your screen',
};

export default function ScreenGlow() {
  const [prefs] = useSettings();
  const colors = feedbackColors(prefs, 'screen');
  const paletteKey = colors.join(',');
  const [reduceMotion, setReduceMotion] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduceMotion(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const target = useRef({ amp: 0, act: 0 });
  const [label, setLabel] = useState<string | null>(null);
  const [spot, setSpot] = useState<Spot | null>(null);
  const [mode, setMode] = useState<Mode>('idle');

  useEffect(() => {
    const api = (window as any).sakhi;
    return api?.onGlowState?.((s: { mode: Mode; label?: string; spot?: Spot }) => {
      const on = s.mode !== 'idle';
      setMode(s.mode);
      const pointing = s.mode === 'pointing' && s.spot;
      target.current = { amp: on ? (pointing ? 0.45 : 1) : 0, act: s.mode === 'acting' ? 1 : 0 };
      setLabel(on ? (LABEL[s.label ?? ''] ?? LABEL[s.mode]) : null);
      setSpot(pointing ? s.spot! : null);
    });
  }, []);

  useEffect(() => {
    const demo = new URLSearchParams(location.search).get('demo');
    if (demo === 'point') {
      setMode('pointing');
      target.current = { amp: 0.45, act: 0 };
      setLabel(LABEL.pointing);
      setSpot({ x: 0.42, y: 0.46, w: 0.12, h: 0.05, label: 'Save button' });
    } else if (demo !== null) {
      setMode('reading');
      target.current = { amp: 1, act: 0 };
      setLabel(LABEL.reading);
    }
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d', { alpha: true });
    if (!canvas || !ctx) return;
    if (mode === 'idle') { ctx.clearRect(0, 0, canvas.width, canvas.height); return; }
    const PINK_BLUE_WAVE_PALETTE = [
      [244, 63, 94],  // Rose Pink
      [236, 72, 153], // Hot Pink
      [168, 85, 247], // Violet Purple
      [59, 130, 246], // Vibrant Blue
      [6, 182, 212],  // Cyan
    ];
    const palette = (mode === 'reading')
      ? PINK_BLUE_WAVE_PALETTE
      : paletteKey.split(',').map(hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)));
    const animate = prefs.animations && !reduceMotion;
    let amp = 0, act = 0, raf = 0, animationTime = 0, painted = false;
    let lastFrame = performance.now();
    const frame = (now: number) => {
      if (animate && now - lastFrame < 1000 / 30) { raf = requestAnimationFrame(frame); return; }
      const dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
      lastFrame = now;
      amp += (target.current.amp - amp) * (1 - Math.exp(-dt / (target.current.amp > amp ? 0.12 : 0.23)));
      if (!animate) amp = target.current.amp;
      act += (target.current.act - act) * (1 - Math.exp(-dt / 0.25));
      animationTime += dt * (1 + act * 0.6);
      if (amp > 0.004 || painted) {
        // Diffuse light needs no high-DPI buffer. Limit pixel work on large
        // desktops; browser interpolation preserves the soft gradients.
        const scale = Math.min(0.75, 1080 / Math.max(innerWidth, innerHeight));
        const width = Math.max(1, Math.round(innerWidth * scale));
        const height = Math.max(1, Math.round(innerHeight * scale));
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width; canvas.height = height;
        }
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, width, height);
        if (amp > 0.004) {
          ctx.setTransform(width / innerWidth, 0, 0, height / innerHeight, 0, 0);
          paintWaves(ctx, innerWidth, innerHeight, animate ? animationTime : 0, amp, act, palette);
        }
      }
      painted = amp > 0.004;
      if (animate) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [mode, paletteKey, prefs.animations, reduceMotion]);

  return (
    <div className="sg-root" data-mode={mode} style={{ '--sg-color-1': colors[0], '--sg-color-2': colors[1], '--sg-color-3': colors[2] } as React.CSSProperties}>
      <canvas ref={canvasRef} className={`sg-gradient ${mode !== 'idle' ? 'is-on' : ''}`} aria-hidden="true" />
      {spot && (
        <div key={`${spot.x}:${spot.y}`} className="sg-spot" style={{
          left: `calc(${spot.x * 100}% - 8px)`, top: `calc(${spot.y * 100}% - 8px)`,
          width: `calc(${spot.w * 100}% + 16px)`, height: `calc(${spot.h * 100}% + 16px)`,
        }}>
          <span className={`sg-spot-tag ${spot.y < 0.12 ? 'is-below' : ''}`}>{spot.label}</span>
        </div>
      )}
      <div className={`sg-pill ${label && SHOW_LABEL ? 'is-on' : ''}`} role="status" aria-live="polite">
        <span className="sg-dot" aria-hidden="true" />{label ?? ''}
      </div>
    </div>
  );
}
