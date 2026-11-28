// src/shared/spring.js — Apple-grade Motion System Presets & CSS tokens (Prompt v7 Section 4.2)
import { springToLinear, SPRING_PRESETS } from './spring-to-linear.js';

export function spring(opts = {}) {
  // Support both { response, dampingRatio } and legacy { stiffness, damping, mass }
  if ('response' in opts || 'dampingRatio' in opts) {
    return springToLinear(opts);
  }
  const stiffness = opts.stiffness ?? 260;
  const damping = opts.damping ?? 26;
  const mass = opts.mass ?? 1;
  const omega0 = Math.sqrt(stiffness / mass);
  const response = (2 * Math.PI) / omega0;
  const dampingRatio = damping / (2 * Math.sqrt(stiffness * mass));
  return springToLinear({ response, dampingRatio });
}

export function isReducedMotion() {
  if (typeof document !== 'undefined' && document.documentElement.getAttribute('data-reduce-motion') === 'true') {
    return true;
  }
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const flat = { duration: 150, easing: 'ease-out' };

export const SP = {
  smooth: springToLinear(SPRING_PRESETS.smooth),
  snappy: springToLinear(SPRING_PRESETS.snappy),
  bouncy: springToLinear(SPRING_PRESETS.bouncy),
  // Semantic aliases
  shell:  springToLinear(SPRING_PRESETS.snappy),
  soft:   springToLinear(SPRING_PRESETS.smooth),
  press:  springToLinear(SPRING_PRESETS.snappy),
  reduced: flat
};

export function getMotionPreset(name = 'snappy') {
  if (isReducedMotion()) return flat;
  return SP[name] || SP.snappy;
}

export function applySprings(r = document.documentElement) {
  if (!r) return;
  r.style.setProperty('--sp-smooth', SP.smooth.easing);
  r.style.setProperty('--sp-smooth-d', `${SP.smooth.duration}ms`);
  r.style.setProperty('--sp-snappy', SP.snappy.easing);
  r.style.setProperty('--sp-snappy-d', `${SP.snappy.duration}ms`);
  r.style.setProperty('--sp-bouncy', SP.bouncy.easing);
  r.style.setProperty('--sp-bouncy-d', `${SP.bouncy.duration}ms`);

  r.style.setProperty('--sp-soft', SP.smooth.easing);
  r.style.setProperty('--sp-soft-d', `${SP.smooth.duration}ms`);
  r.style.setProperty('--sp-press', SP.snappy.easing);
  r.style.setProperty('--sp-press-d', `${SP.snappy.duration}ms`);
}
