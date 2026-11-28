// src/shared/gl-host.js — Shared WebGL Context Budget Manager (max 2 live contexts, clean teardown)
import { registry } from './registry.js';

const activeHosts = new Map(); // key -> { canvas, gl, dispose }

export function createManagedGLContext(key, canvas, opts = {}) {
  // Dispose any existing context under the same slot key first
  disposeManagedGLContext(key);

  // Enforce strict <= 2 live GL context budget across the entire widget
  if (activeHosts.size >= 2) {
    const oldestKey = activeHosts.keys().next().value;
    if (oldestKey) disposeManagedGLContext(oldestKey);
  }

  let gl = null;
  try {
    gl = canvas.getContext('webgl2', {
      alpha: opts.alpha ?? true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
      preserveDrawingBuffer: false
    });
  } catch {
    gl = null;
  }

  if (!gl) return null;

  registry.registerGL(gl);
  const entry = { key, canvas, gl };
  activeHosts.set(key, entry);
  return gl;
}

export function disposeManagedGLContext(key) {
  const entry = activeHosts.get(key);
  if (!entry) return;
  activeHosts.delete(key);
  registry.unregisterGL(entry.gl);
  try {
    const ext = entry.gl.getExtension('WEBGL_lose_context');
    if (ext) ext.loseContext();
  } catch {}
}

export function getActiveGLCount() {
  return activeHosts.size;
}
