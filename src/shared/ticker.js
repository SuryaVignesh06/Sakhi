// src/shared/ticker.js — Centralized rAF Animation Ticker (SPEC v5 Section 2.3)
// Drives all animations smoothly and pauses when idle or hidden to conserve CPU/battery.

const callbacks = new Set();
let rafId = null;
let lastTime = 0;
let isPaused = false;
let isIdleResting = true;

function tick(now) {
  if (isPaused) {
    rafId = null;
    return;
  }

  const dt = lastTime ? Math.min(100, now - lastTime) : 16.67;
  lastTime = now;

  for (const fn of callbacks) {
    try {
      fn(dt, now);
    } catch (e) {
      console.error('[ticker] callback error:', e);
    }
  }

  rafId = requestAnimationFrame(tick);
}

export const ticker = {
  add(fn) {
    callbacks.add(fn);
    if (!rafId && !isPaused && (!isIdleResting || callbacks.size > 0)) {
      lastTime = performance.now();
      rafId = requestAnimationFrame(tick);
    }
    return () => callbacks.delete(fn);
  },

  remove(fn) {
    callbacks.delete(fn);
    if (callbacks.size === 0 && rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  },

  setIdle(isIdle) {
    isIdleResting = isIdle;
    if (isIdle && callbacks.size === 0) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    } else if (!isIdle && !rafId && !isPaused) {
      lastTime = performance.now();
      rafId = requestAnimationFrame(tick);
    }
  },

  pause() {
    isPaused = true;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  },

  resume() {
    if (!isPaused) return;
    isPaused = false;
    lastTime = performance.now();
    rafId = requestAnimationFrame(tick);
  }
};

// Auto-pause when page is hidden (display sleep / minimized)
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) ticker.pause();
    else ticker.resume();
  });
}
