// src/shared/registry.js — Central ResourceRegistry for timers, rAF loops, listeners, WebGL contexts, workers (Prompt v8 Section 1.5)

class ResourceRegistry {
  constructor() {
    this.timers = new Set();
    this.intervals = new Set();
    this.rafs = new Set();
    this.listeners = new Set(); // { target, type, fn, opts }
    this.glContexts = new Set();
    this.workers = new Set();
  }

  setTimeout(fn, ms) {
    const id = window.setTimeout(() => {
      this.timers.delete(id);
      fn();
    }, ms);
    this.timers.add(id);
    return id;
  }

  clearTimeout(id) {
    if (!id) return;
    window.clearTimeout(id);
    this.timers.delete(id);
  }

  setInterval(fn, ms) {
    const id = window.setInterval(fn, ms);
    this.intervals.add(id);
    return id;
  }

  clearInterval(id) {
    if (!id) return;
    window.clearInterval(id);
    this.intervals.delete(id);
  }

  requestAnimationFrame(fn) {
    const id = window.requestAnimationFrame((ts) => {
      this.rafs.delete(id);
      fn(ts);
    });
    this.rafs.add(id);
    return id;
  }

  cancelAnimationFrame(id) {
    if (!id) return;
    window.cancelAnimationFrame(id);
    this.rafs.delete(id);
  }

  listen(target, type, fn, opts) {
    if (!target?.addEventListener) return () => {};
    target.addEventListener(type, fn, opts);
    const rec = { target, type, fn, opts };
    this.listeners.add(rec);
    return () => {
      try { target.removeEventListener(type, fn, opts); } catch {}
      this.listeners.delete(rec);
    };
  }

  registerGL(gl) {
    if (gl) this.glContexts.add(gl);
    return gl;
  }

  unregisterGL(gl) {
    this.glContexts.delete(gl);
  }

  registerWorker(w) {
    if (w) this.workers.add(w);
    return w;
  }

  terminateWorker(w) {
    if (!w) return;
    try { w.terminate?.(); } catch {}
    this.workers.delete(w);
  }

  getCounts() {
    return {
      timers: this.timers.size,
      intervals: this.intervals.size,
      rafs: this.rafs.size,
      listeners: this.listeners.size,
      glContexts: this.glContexts.size,
      workers: this.workers.size,
      heapMB: typeof performance !== 'undefined' && performance.memory
        ? +(performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(1)
        : null
    };
  }
}

export const registry = new ResourceRegistry();
if (typeof window !== 'undefined') {
  window.__sakhiRegistry = registry;
}
