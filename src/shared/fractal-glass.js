// src/shared/fractal-glass.js — Prompt v8 Section 9 / REF-07 Fractal Fluted-Glass Gradient (WebGL half-res + Static Lite fallback)
import { createManagedGLContext, disposeManagedGLContext } from './gl-host.js';
import { registry } from './registry.js';

const VS_SRC = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FS_SRC = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;

uniform float u_time;
uniform vec2 u_res;
uniform int u_preset; // 0=Sunset (REF-07), 1=Aurora, 2=Ocean, 3=Mono
uniform float u_reveal; // 0..1 radial bloom from orb

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * vnoise(p);
    p = p * 2.03 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}

vec3 sampleFluid(vec2 uv, float t, int preset) {
  // Slow 40s cycle domain warp matching REF-07 vivid Sunset cyan/purple/amber swirl
  float cyc = t * 0.157;
  vec2 q = vec2(fbm(uv * 2.1 + vec2(0.0, cyc * 0.28)), fbm(uv * 2.1 + vec2(4.8, -cyc * 0.22)));
  vec2 r = vec2(fbm(uv * 2.8 + 1.3 * q + vec2(1.7, 9.2)), fbm(uv * 2.8 + 1.3 * q + vec2(8.3, 2.8)));
  float warp = fbm(uv * 1.8 + 1.15 * r);

  // Moving blob centers faithfully mirroring REF-07 composition
  vec2 bOrange = vec2(0.46 + 0.05 * sin(cyc), 0.34 + 0.05 * cos(cyc * 0.8));
  vec2 bYellow = vec2(0.54 + 0.04 * cos(cyc * 0.9), 0.14 + 0.04 * sin(cyc));
  vec2 bMagenta = vec2(0.84 + 0.04 * sin(cyc * 0.7), 0.46 + 0.06 * cos(cyc * 1.1));
  vec2 bCyan = vec2(0.82 + 0.04 * cos(cyc * 0.6), 0.76 + 0.04 * sin(cyc * 0.6));
  vec2 bPurple = vec2(0.44 + 0.04 * sin(cyc * 0.5), 0.78 + 0.03 * cos(cyc));

  float wOrange = exp(-dot(uv - bOrange, uv - bOrange) * 6.2 + warp * 1.05);
  float wYellow = exp(-dot(uv - bYellow, uv - bYellow) * 7.8 + warp * 0.85);
  float wMag = exp(-dot(uv - bMagenta, uv - bMagenta) * 5.8 + warp * 0.85);
  float wCyan = exp(-dot(uv - bCyan, uv - bCyan) * 5.5 + warp * 0.55);
  float wPurple = exp(-dot(uv - bPurple, uv - bPurple) * 6.4 + warp * 0.7);

  vec3 col;
  if (preset == 1) { // Aurora
    vec3 base = vec3(0.03, 0.06, 0.10);
    vec3 c1 = vec3(0.16, 0.85, 0.62);
    vec3 c2 = vec3(0.24, 0.52, 0.98);
    vec3 c3 = vec3(0.56, 0.30, 0.92);
    col = mix(base, c2, clamp(wCyan * 0.75 + warp * 0.25, 0.0, 1.0));
    col = mix(col, c1, clamp(wOrange * 0.72, 0.0, 1.0));
    col = mix(col, c3, clamp(wMag * 0.72, 0.0, 1.0));
    col = mix(col, vec3(0.45, 0.96, 0.80), clamp(wYellow * 0.45, 0.0, 1.0));
  } else if (preset == 2) { // Ocean
    vec3 base = vec3(0.03, 0.05, 0.11);
    col = mix(base, vec3(0.08, 0.26, 0.52), clamp(wCyan + warp * 0.25, 0.0, 1.0));
    col = mix(col, vec3(0.12, 0.62, 0.85), clamp(wOrange * 0.75, 0.0, 1.0));
    col = mix(col, vec3(0.28, 0.88, 0.86), clamp(wYellow * 0.55, 0.0, 1.0));
    col = mix(col, vec3(0.22, 0.30, 0.68), clamp(wMag * 0.5, 0.0, 1.0));
  } else { // Default & Mono: Smoked Obsidian -> Pure Silver-Chrome Fluted Liquid Glass (ZERO orange/hue tint)
    vec3 cObsidian = vec3(0.026);
    vec3 cSlate    = vec3(0.126);
    vec3 cSteel    = vec3(0.248);
    vec3 cMist     = vec3(0.402);

    col = mix(cObsidian, cSlate, clamp(wCyan * 0.85 + uv.y * 0.22, 0.0, 1.0));
    col = mix(col, cSteel, clamp(wOrange * 0.78 + warp * 0.32, 0.0, 1.0));
    col = mix(col, cMist, clamp(wYellow * 0.65 + wMag * 0.35, 0.0, 1.0));
  }
  return col;
}

void main() {
  vec2 px = gl_FragCoord.xy;
  // Fluted vertical glass ribs: crisp vertical refraction bands
  float ribW = clamp(u_res.x * 0.046, 8.5, 11.0);
  float ribIdx = floor(px.x / ribW);
  float t = fract(px.x / ribW);
  float ribStart = ribIdx * ribW;

  // Refract horizontally across each fluted lens rib + vertical smear
  float sampleX = (ribStart + ribW * (0.5 + (t - 0.5) * 0.42)) / u_res.x;
  float chrOff = (u_preset >= 3 || u_preset == 0) ? 0.0 : (1.4 / max(1.0, u_res.x));

  vec3 acc = vec3(0.0);
  for (int i = -2; i <= 2; i++) {
    if (i == 0) continue;
    float sy = clamp((px.y + float(i) * 1.6) / u_res.y, 0.0, 1.0);
    float rC = sampleFluid(vec2(sampleX - chrOff, sy), u_time, u_preset).r;
    float gC = sampleFluid(vec2(sampleX, sy), u_time, u_preset).g;
    float bC = sampleFluid(vec2(sampleX + chrOff, sy), u_time, u_preset).b;
    acc += vec3(rC, gC, bC);
  }
  vec3 col = acc * 0.30;

  // Seam darkening & crisp left specular flute line
  float seam = 1.0 - (1.0 - smoothstep(0.0, 0.07, t) * smoothstep(1.0, 0.93, t)) * 0.24;
  col = col * seam + vec3(0.09 * pow(1.0 - t, 3.0));

  // 4% subtle grain
  float grain = (hash21(px + fract(u_time)) - 0.5) * 0.04;
  col += grain;

  // Light top vignette fade so top chrome reads cleanly while keeping vivid REF-07 core
  float topFade = smoothstep(1.0, 0.62, v_uv.y);
  col *= mix(0.45, 1.0, topFade);

  float distC = length(v_uv - vec2(0.5));
  col *= 1.0 - smoothstep(0.55, 0.98, distC) * 0.28;

  // Radial reveal bloom when opening from voice bar
  if (u_reveal < 0.999) {
    float rMask = 1.0 - smoothstep(u_reveal * 1.35 - 0.2, u_reveal * 1.35, length(v_uv - vec2(0.5, 0.1)));
    col *= rMask;
  }

  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

const PRESET_INDEX = { sunset: 0, aurora: 1, ocean: 2, mono: 3 };

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    gl.deleteShader(s);
    return null;
  }
  return s;
}

export class FractalGlassRenderer {
  constructor(canvas, { preset = 'sunset', lite = false, idle = false, reveal = false } = {}) {
    this.canvas = canvas;
    this.preset = preset;
    this.lite = Boolean(lite || preset === 'solid');
    this.idle = Boolean(idle);
    this.revealProgress = reveal ? 0.05 : 1.0;
    this.destroyed = false;
    this.rafId = null;
    this.lastDraw = 0;
    this.gl = null;
    this.prog = null;
    this.uniforms = {};

    if (!this.lite && canvas) {
      this._initGL();
    }
    this._tick = this._tick.bind(this);
  }

  _initGL() {
    const gl = createManagedGLContext('fractal-glass', this.canvas, { alpha: false });
    if (!gl) {
      this.lite = true;
      return;
    }
    const vs = compile(gl, gl.VERTEX_SHADER, VS_SRC);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FS_SRC);
    if (!vs || !fs) {
      disposeManagedGLContext('fractal-glass');
      this.lite = true;
      return;
    }
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      disposeManagedGLContext('fractal-glass');
      this.lite = true;
      return;
    }
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    this.gl = gl;
    this.prog = prog;
    this.uniforms = {
      time: gl.getUniformLocation(prog, 'u_time'),
      res: gl.getUniformLocation(prog, 'u_res'),
      preset: gl.getUniformLocation(prog, 'u_preset'),
      reveal: gl.getUniformLocation(prog, 'u_reveal')
    };
  }

  setPreset(preset) {
    this.preset = preset || 'sunset';
    if (this.preset === 'solid') this.stop();
  }

  setIdle(isIdle) {
    this.idle = Boolean(isIdle);
  }

  start() {
    if (this.destroyed || this.lite || this.rafId || !this.gl) return;
    // Draw first crisp fluted-glass frame immediately; only animate while reveal bloom < 1
    // to keep GPU memory and CPU load near zero on low-end devices.
    this._draw(performance.now() / 1000);
    if (this.revealProgress < 0.999) {
      this.rafId = registry.requestAnimationFrame(this._tick);
    }
  }

  stop() {
    if (this.rafId) {
      registry.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  destroy() {
    this.destroyed = true;
    this.stop();
    if (this.gl) {
      disposeManagedGLContext('fractal-glass');
      this.gl = null;
    }
    if (this.canvas) {
      this.canvas.width = 1;
      this.canvas.height = 1;
    }
  }

  _tick(now) {
    if (this.destroyed || !this.canvas?.isConnected) {
      this.rafId = null;
      return;
    }
    const minInterval = this.idle ? 100 : 50;
    if (!document.hidden && now - this.lastDraw >= minInterval) {
      this.lastDraw = now;
      if (this.revealProgress < 1.0) {
        this.revealProgress = Math.min(1.0, this.revealProgress + 0.16);
      }
      this._draw(now / 1000);
      if (this.revealProgress >= 1.0) {
        this.rafId = null;
        return;
      }
    }
    this.rafId = registry.requestAnimationFrame(this._tick);
  }

  _draw(tSec) {
    if (!this.gl || !this.prog) return;
    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.prog);
    gl.uniform1f(this.uniforms.time, tSec);
    gl.uniform2f(this.uniforms.res, this.canvas.width, this.canvas.height);
    gl.uniform1i(this.uniforms.preset, PRESET_INDEX[this.preset] ?? 0);
    gl.uniform1f(this.uniforms.reveal, this.revealProgress);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
