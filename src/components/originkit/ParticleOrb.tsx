import { useEffect, useRef } from 'react';
import './ParticleOrb.css';

/**
 * Particle Drift, gathered into an orb.
 *
 * The same idea as Originkit's ParticleDrift (drifting dots, hairlines between
 * near neighbours, dots near the pointer light up and reach for it) drawn on a
 * plain 2D canvas. The WebGL version came out as a solid white disc inside the
 * Electron window, so the orb no longer depends on WebGL at all.
 * `state` only changes pace and colour: waiting, talking, linked.
 */
export type OrbState = 'idle' | 'active' | 'done';

const ACCENT: Record<OrbState, [number, number, number]> = {
  idle: [138, 180, 255],
  active: [240, 140, 255],
  done: [124, 245, 196],
};

export default function ParticleOrb({
  size = 180,
  state = 'idle',
  className = '',
}: {
  size?: number;
  state?: OrbState;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const n = Math.round(Math.min(90, size * 0.45));
    const r = size / 2;
    const pts = Array.from({ length: n }, () => {
      const a = Math.random() * Math.PI * 2;
      const d = Math.sqrt(Math.random()) * r * 0.9;
      return { x: r + Math.cos(a) * d, y: r + Math.sin(a) * d, s: 0.15 + Math.random() * 0.35 };
    });
    const ptr = { x: -1e4, y: -1e4 };
    const link = Math.max(26, size * 0.2);
    const reach = size * 0.35;
    let raf = 0;
    let last = performance.now();

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const st = stateRef.current;
      const speed = st === 'active' ? 2.2 : st === 'done' ? 0.5 : 1;
      const [ar, ag, ab] = ACCENT[st];
      const dir = (st === 'active' ? 200 : 160) * Math.PI / 180;
      const dx = Math.sin(dir);
      const dy = Math.cos(dir);

      ctx.clearRect(0, 0, size, size);
      for (const p of pts) {
        p.x += dx * p.s * 40 * dt * speed;
        p.y += dy * p.s * 40 * dt * speed;
        /* Leaving the disc: come back in on the far side. */
        if (Math.hypot(p.x - r, p.y - r) > r * 0.95) {
          p.x = r - (p.x - r) * 0.9;
          p.y = r - (p.y - r) * 0.9;
        }
      }
      ctx.lineWidth = 0.8;
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
          if (d >= link) continue;
          ctx.strokeStyle = `rgba(232,236,245,${0.22 * (1 - d / link)})`;
          ctx.beginPath(); ctx.moveTo(pts[i].x, pts[i].y); ctx.lineTo(pts[j].x, pts[j].y); ctx.stroke();
        }
      }
      for (const p of pts) {
        const d = Math.hypot(p.x - ptr.x, p.y - ptr.y);
        const lit = d < reach;
        if (lit) {
          ctx.strokeStyle = `rgba(${ar},${ag},${ab},${0.5 * (1 - d / reach)})`;
          ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(ptr.x, ptr.y); ctx.stroke();
        }
        ctx.fillStyle = lit ? `rgb(${ar},${ag},${ab})` : 'rgba(232,236,245,0.55)';
        ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(1, size / 110), 0, Math.PI * 2); ctx.fill();
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    const move = (e: PointerEvent) => {
      const b = canvas.getBoundingClientRect();
      ptr.x = ((e.clientX - b.left) / b.width) * size;
      ptr.y = ((e.clientY - b.top) / b.height) * size;
    };
    const leave = () => { ptr.x = -1e4; ptr.y = -1e4; };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerleave', leave);
    return () => {
      cancelAnimationFrame(raf);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerleave', leave);
    };
  }, [size]);

  return (
    <div className={`pk-orb pk-orb--${state} ${className}`.trim()} style={{ width: size, height: size }} aria-hidden="true">
      <span className="pk-orb-rim" />
      <div className="pk-orb-field">
        <canvas ref={canvasRef} style={{ width: size, height: size, display: 'block' }} />
      </div>
      <span className="pk-orb-sheen" />
    </div>
  );
}
