// src/shared/wave-timeline.js — Reusable Wave Timeline per SPEC-v5 Section 6
const fmt = s => {
  s = Math.max(0, Math.round(s));
  return `${(s / 60) | 0}:${String(s % 60).padStart(2, "0")}`;
};

function wavePath(w, h, amp, wl, phase = 0) { // closed area under a sine, periodic in wl
  const mid = h * 0.55;
  let d = `M0 ${h} L0 ${mid}`;
  for (let x = 0; x <= w; x += 3) {
    d += ` L${x} ${(mid - Math.sin((x / wl) * Math.PI * 2 + phase) * amp).toFixed(2)}`;
  }
  return d + ` L${w} ${h} Z`;
}

export class WaveTimeline {
  constructor(el, { onSeek, wl1 = 46, wl2 = 70 } = {}) {
    Object.assign(this, {
      el,
      onSeek,
      s: { pos: 0, dur: 195, playing: false, rate: 1, t0: 0 },
      sec: -1,
      drag: false
    });
    this.t0 = el.querySelector(".t0");
    this.t1 = el.querySelector(".t1");
    this.track = el.querySelector(".wt-track");
    this.waves = [[".w1 svg", wl1, 5, 0], [".w2 svg", wl2, 4, 1.6]];
    this.build();
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => this.build()).observe(el);
    }
    if (this.track) {
      this.track.addEventListener("pointerdown", e => this.down(e));
    }
  }

  build() { // runs on resize only, never per frame
    const W = this.el.clientWidth || 300;
    for (const [sel, wl, amp, ph] of this.waves) {
      const svg = this.el.querySelector(sel);
      if (!svg) continue;
      const w = W + wl * 2;
      svg.setAttribute("viewBox", `0 0 ${w} 22`);
      svg.setAttribute("width", w);
      svg.setAttribute("height", 22);
      if (svg.parentElement) {
        svg.parentElement.style.setProperty("--wl", wl + "px");
      }
      svg.style.setProperty("--wl", wl + "px");
      const gradId = `g_${sel.replace(/[^a-z0-9]/gi, '')}_${wl}`;
      svg.innerHTML = `<defs><linearGradient id="${gradId}" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#ff3b30" stop-opacity="0.95"/>
        <stop offset="25%" stop-color="#ff9500" stop-opacity="0.9"/>
        <stop offset="50%" stop-color="#34c759" stop-opacity="0.85"/>
        <stop offset="75%" stop-color="#00c7be" stop-opacity="0.9"/>
        <stop offset="100%" stop-color="#af52de" stop-opacity="0.95"/>
      </linearGradient></defs>
      <path d="${wavePath(w, 22, amp, wl, ph)}" fill="url(#${gradId})"/>`;
    }
  }

  set({ pos = 0, dur = 0, playing = false, rate = 1 } = {}) { // call on every media event
    this.s = { pos, dur, playing, rate, t0: performance.now() };
    this.el.dataset.playing = String(playing);
    this.loop();
  }

  loop() {
    cancelAnimationFrame(this.raf);
    const f = now => {
      const s = this.s;
      const p = s.playing ? Math.min(s.dur, s.pos + ((now - s.t0) / 1000) * s.rate) : s.pos;
      if (!this.drag) this.paint(p);
      if (s.playing && !document.hidden) {
        this.raf = requestAnimationFrame(f);
      }
    };
    f(performance.now());
  }

  paint(p) {
    const d = this.s.dur, f = d > 0 ? Math.min(1, Math.max(0, p / d)) : 0;
    this.el.style.setProperty("--p", f.toFixed(4));
    const sec = Math.floor(p);
    if (sec !== this.sec) {
      this.sec = sec;
      if (this.t0) this.t0.textContent = fmt(p);
      if (this.t1) this.t1.textContent = "-" + fmt(Math.max(0, d - p));
    }
  }

  down(e) {
    if (!this.track) return;
    this.drag = true;
    this.el.classList.add("dragging");
    try { this.track.setPointerCapture(e.pointerId); } catch {}
    const r = this.track.getBoundingClientRect();
    const move = ev => {
      const f = Math.min(1, Math.max(0, (ev.clientX - r.left) / (r.width || 1)));
      this.preview = f * this.s.dur;
      this.paint(this.preview);
    };
    const up = () => {
      this.track.removeEventListener("pointermove", move);
      this.track.removeEventListener("pointerup", up);
      this.drag = false;
      this.el.classList.remove("dragging");
      this.onSeek?.(this.preview);
      this.s.pos = this.preview;
      this.s.t0 = performance.now();
      this.loop();
    };
    this.track.addEventListener("pointermove", move);
    this.track.addEventListener("pointerup", up);
    move(e);
  }
}
