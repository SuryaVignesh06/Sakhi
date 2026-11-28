// Damped spring from 0 -> 1. Returns { duration(ms), easing: "linear(...)" }
export function spring({
  stiffness = 180,
  damping = 24,
  mass = 1,
  precision = 0.0015
}: {
  stiffness?: number;
  damping?: number;
  mass?: number;
  precision?: number;
} = {}) {
  const w0 = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  const pts: number[] = [];
  const dt = 1 / 90;
  let t = 0;
  let calm = 0;

  while (t < 5) {
    let x: number;
    if (zeta < 1) {
      const wd = w0 * Math.sqrt(1 - zeta * zeta);
      x = 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + (zeta * w0 / wd) * Math.sin(wd * t));
    } else {
      x = 1 - Math.exp(-w0 * t) * (1 + w0 * t);
    }
    pts.push(x);
    calm = Math.abs(1 - x) < precision ? calm + 1 : 0;
    if (calm > 10) break;
    t += dt;
  }
  pts[pts.length - 1] = 1;
  return {
    duration: Math.round(t * 1000),
    easing: `linear(${pts.map(p => p.toFixed(4)).join(",")})`
  };
}

const isReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const flat = { duration: 160, easing: 'ease-out' };

export const getSprings = () => {
  const reduced = isReducedMotion();
  return {
    shell: reduced ? flat : spring({ stiffness: 260, damping: 26 }), // ~zeta .80: tiny overshoot
    soft:  reduced ? flat : spring({ stiffness: 180, damping: 24 }), // content, tab indicator, label
    press: reduced ? flat : spring({ stiffness: 620, damping: 26 }), // button release, ~zeta .52 juicy
  };
};

export const SP = getSprings();

export function applySprings(root: HTMLElement = document.documentElement) {
  if (typeof window === 'undefined') return;
  const s = getSprings();
  root.style.setProperty('--sp-soft', s.soft.easing);
  root.style.setProperty('--sp-soft-d', `${s.soft.duration}ms`);
  root.style.setProperty('--sp-press', s.press.easing);
  root.style.setProperty('--sp-press-d', `${s.press.duration}ms`);
}
