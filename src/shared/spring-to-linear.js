// src/shared/spring-to-linear.js — Generates CSS linear() easing curves from spring physics (Prompt v7 Section 4.2)

/**
 * Simulate a damped harmonic oscillator from (response, dampingRatio) and emit a CSS linear() curve.
 * @param {{ response?: number, dampingRatio?: number, samples?: number }} opts
 * @returns {{ duration: number, easing: string, points: number[], response: number, dampingRatio: number }}
 */
export function springToLinear({ response = 0.38, dampingRatio = 0.86, samples = 64 } = {}) {
  const omega0 = (2 * Math.PI) / Math.max(0.05, response);
  const zeta = Math.max(0.1, dampingRatio);

  // Determine settling duration where displacement remains within 0.001
  const dt = 1 / 120;
  let t = 0;
  let calm = 0;
  const raw = [];

  const evalAt = (time) => {
    if (zeta < 1) {
      const wd = omega0 * Math.sqrt(1 - zeta * zeta);
      const decay = Math.exp(-zeta * omega0 * time);
      return 1 - decay * (Math.cos(wd * time) + ((zeta * omega0) / wd) * Math.sin(wd * time));
    } else if (Math.abs(zeta - 1) < 1e-4) {
      const decay = Math.exp(-omega0 * time);
      return 1 - decay * (1 + omega0 * time);
    } else {
      const s = Math.sqrt(zeta * zeta - 1);
      const r1 = -omega0 * (zeta - s);
      const r2 = -omega0 * (zeta + s);
      const c2 = r1 / (r1 - r2);
      const c1 = 1 - c2;
      return 1 - (c1 * Math.exp(r1 * time) + c2 * Math.exp(r2 * time));
    }
  };

  while (t < 3.0) {
    const val = evalAt(t);
    raw.push(val);
    if (Math.abs(1 - val) < 0.0012) calm++;
    else calm = 0;
    if (calm > 12) break;
    t += dt;
  }

  const totalT = Math.max(response, t);
  const points = [];
  for (let i = 0; i <= samples; i++) {
    const u = i / samples;
    const val = i === 0 ? 0 : i === samples ? 1 : evalAt(u * totalT);
    points.push(Number(val.toFixed(4)));
  }

  return {
    duration: Math.round(totalT * 1000),
    easing: `linear(${points.join(',')})`,
    points,
    response,
    dampingRatio
  };
}

export const SPRING_PRESETS = {
  smooth: { response: 0.50, dampingRatio: 1.00 }, // content fades/slides, lists, panels
  snappy: { response: 0.38, dampingRatio: 0.86 }, // shell morphs, page changes, buttons
  bouncy: { response: 0.50, dampingRatio: 0.68 }, // toasts, orb, pop-ins
};
