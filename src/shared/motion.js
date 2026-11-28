// src/shared/motion.js — Shared-element View Transitions + FLIP fallback + Stagger & Rubber-band lists
import { SP, isReducedMotion } from './spring.js';

/**
 * Capture bounding rects of named shared elements before a DOM swap.
 */
export function snapshotSharedElements(root = document) {
  const map = new Map();
  if (!root) return map;
  root.querySelectorAll('[data-vt]').forEach(el => {
    const key = el.getAttribute('data-vt');
    if (key) map.set(key, el.getBoundingClientRect());
  });
  return map;
}

/**
 * Play FLIP animations on matching [data-vt] elements after DOM swap.
 */
export function playSharedFlip(prevRects, root = document) {
  if (!prevRects || prevRects.size === 0 || isReducedMotion()) return;
  const preset = SP.snappy;
  root.querySelectorAll('[data-vt]').forEach(el => {
    const key = el.getAttribute('data-vt');
    const a = prevRects.get(key);
    if (!a || a.width === 0 || a.height === 0) return;
    const b = el.getBoundingClientRect();
    if (b.width === 0 || b.height === 0) return;
    const dx = a.left - b.left;
    const dy = a.top - b.top;
    const sx = a.width / b.width;
    const sy = a.height / b.height;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.01 && Math.abs(sy - 1) < 0.01) return;
    el.animate(
      [
        { transformOrigin: 'top left', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
        { transformOrigin: 'top left', transform: 'none' }
      ],
      { duration: Math.min(480, preset.duration), easing: preset.easing, fill: 'none' }
    );
  });
}

/**
 * Stagger child elements (24ms apart, max 8 items, compositor-only).
 */
export function staggerChildren(container, selector = '[data-stagger]', delayStartMs = 80) {
  if (!container || isReducedMotion()) return;
  const els = Array.from(container.querySelectorAll(selector)).slice(0, 8);
  const preset = SP.smooth;
  els.forEach((el, idx) => {
    el.animate(
      [
        { opacity: 0, transform: 'translate3d(0, 8px, 0) scale(0.98)' },
        { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' }
      ],
      {
        duration: Math.min(460, preset.duration),
        delay: delayStartMs + idx * 24,
        easing: preset.easing,
        fill: 'backwards'
      }
    );
  });
}

/**
 * Run a synchronous DOM transition with FLIP animations on [data-vt] shared elements.
 * Avoids Chromium's async document.startViewTransition() on transparent Electron overlays,
 * which deferred renderCurrentPage() and swallowed clicks with ::view-transition overlays.
 */
export function runViewTransition(updateDom, root = document) {
  if (isReducedMotion()) {
    updateDom();
    return Promise.resolve();
  }
  const prevRects = snapshotSharedElements(root);
  updateDom();
  playSharedFlip(prevRects, root);
  return Promise.resolve();
}

/**
 * Attach subtle rubber-band overscroll feedback on scrollable containers.
 */
export function attachRubberBand(scrollEl) {
  if (!scrollEl || scrollEl._rubberAttached) return;
  scrollEl._rubberAttached = true;
  let bounceTimer = null;
  scrollEl.addEventListener('wheel', (e) => {
    if (isReducedMotion()) return;
    const atTop = scrollEl.scrollTop <= 0 && e.deltaY < 0;
    const atBottom = scrollEl.scrollTop + scrollEl.clientHeight >= scrollEl.scrollHeight - 1 && e.deltaY > 0;
    if (atTop || atBottom) {
      const shift = Math.max(-10, Math.min(10, -e.deltaY * 0.08));
      scrollEl.style.transform = `translate3d(0, ${shift}px, 0)`;
      clearTimeout(bounceTimer);
      bounceTimer = setTimeout(() => {
        scrollEl.animate(
          [{ transform: scrollEl.style.transform || 'none' }, { transform: 'translate3d(0, 0, 0)' }],
          { duration: SP.snappy.duration, easing: SP.snappy.easing }
        );
        scrollEl.style.transform = '';
      }, 90);
    }
  }, { passive: true });
}
