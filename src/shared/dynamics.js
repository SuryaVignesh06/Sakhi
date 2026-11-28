// src/shared/dynamics.js — Peek queue, card ranking & motion choreography per SPEC-v5 Section 7
import { SP } from './spring.js';

const Q = [];
let cur = null;
let timer = null;
let hover = false;
let restoreCallback = null;
let renderPeekCallback = null;

export function initDynamics({ onRenderPeek, onRestore }) {
  renderPeekCallback = onRenderPeek;
  restoreCallback = onRestore;
}

export function setHoverState(isHovered) {
  hover = isHovered;
}

export function peek(kind, data, { priority = 40, ttl = 4000 } = {}) {
  Q.push({ kind, data, priority, ttl });
  Q.sort((a, b) => b.priority - a.priority);
  pump();
}

function pump() {
  const n = Q[0];
  if (!n || (cur && n.priority <= cur.priority)) return;
  Q.shift();
  cur = n;
  if (renderPeekCallback) renderPeekCallback(n);
  clearTimeout(timer);
  timer = setTimeout(done, n.ttl);
}

function done() {
  if (hover) {
    timer = setTimeout(done, 1200);
    return;
  }
  cur = null;
  if (restoreCallback) restoreCallback();
  pump();
}

// ── FLIP Animation Helper ──
export function flip(el, change) {
  if (!el) {
    change();
    return;
  }
  const a = el.getBoundingClientRect();
  change();
  const b = el.getBoundingClientRect();
  if (a.width === 0 || b.width === 0) return;

  el.animate(
    [
      {
        transformOrigin: "top left",
        transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / b.width}, ${a.height / b.height})`
      },
      {
        transformOrigin: "top left",
        transform: "none"
      }
    ],
    {
      duration: SP.shell.duration,
      easing: SP.shell.easing
    }
  );
}

// ── Odometer Digit Roll Helper ──
export function roll(col, digit) {
  if (!col) return;
  col.style.transform = `translateY(${-digit}em)`;
}

// ── Dynamic Card Ranking ──
export const SCORE = {
  music:   s => s.music?.playing ? 100 : s.music?.session ? 55 : 0,
  meeting: s => s.meetingMin == null ? 0 : s.meetingMin <= 15 ? 95 : s.meetingMin <= 120 ? 45 : 0,
  focus:   s => s.focus?.running ? 90 : 40,
  agents:  s => s.agents?.running ? 88 : (s.agents?.today || 0) > 0 ? 50 : 30,
  battery: s => (!s.battery?.charging && (s.battery?.pct || 100) <= 20) ? 85 : 8,
  weather: () => 25,
  clipboard: s => s.clipRecent ? 35 : 5,
  tray:    s => s.trayCount ? 32 : 0,
};
