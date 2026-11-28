// src/shared/mercury-orb.js — REF-05 Obsidian Liquid-Drop Water-Mercury Physics Shader (Voice Pitch/Freq + Pointer Repulsion)
import { createManagedGLContext, disposeManagedGLContext } from './gl-host.js';
import { registry } from './registry.js';

const VS_SRC = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FS_SRC = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;

uniform float u_time;
uniform float u_amp;
uniform float u_low;
uniform float u_mid;
uniform float u_high;
uniform float u_pitch;
uniform float u_speed;
uniform float u_envRot;
uniform float u_pulse;
uniform float u_errorFlash;
uniform vec2 u_repel; // (nx, ny) pointer repulsion vector in orb space

// PatternWaves-inspired 3D quintic gradient noise for silky fluid folds
uvec3 scramble(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  return v;
}

vec3 lattice(vec3 corner) {
  uvec3 h = scramble(uvec3(ivec3(corner) + 4096));
  return vec3(h & 65535u) / 32767.5 - 1.0;
}

float gradientNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = p - i;
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n000 = dot(lattice(i), f);
  float n100 = dot(lattice(i + vec3(1.0, 0.0, 0.0)), f - vec3(1.0, 0.0, 0.0));
  float n010 = dot(lattice(i + vec3(0.0, 1.0, 0.0)), f - vec3(0.0, 1.0, 0.0));
  float n110 = dot(lattice(i + vec3(1.0, 1.0, 0.0)), f - vec3(1.0, 1.0, 0.0));
  float n001 = dot(lattice(i + vec3(0.0, 0.0, 1.0)), f - vec3(0.0, 0.0, 1.0));
  float n101 = dot(lattice(i + vec3(1.0, 0.0, 1.0)), f - vec3(1.0, 0.0, 1.0));
  float n011 = dot(lattice(i + vec3(0.0, 1.0, 1.0)), f - vec3(0.0, 1.0, 1.0));
  float n111 = dot(lattice(i + vec3(1.0, 1.0, 1.0)), f - vec3(1.0, 1.0, 1.0));
  return mix(
    mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y),
    mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y),
    u.z
  );
}

// PatternWaves silk wave heightfield driven by voice pitch & 3-band frequency
float silkSurface(vec2 p, float t) {
  float angle = 0.35 + u_envRot * 0.25;
  vec2 heading = vec2(cos(angle), sin(angle));
  vec2 side = vec2(-heading.y, heading.x);
  float u = dot(p, heading);
  float v = dot(p, side);
  float folds = 4.2 + u_pitch * 4.4;
  float bend = gradientNoise(vec3(v * 0.95, u * 0.35, t * 0.16)) * (1.5 + u_mid * 1.1)
             + (0.36 + u_low * 0.35) * sin(v * 1.8 + t * 0.45);
  float phase = u * folds + bend - t * 0.72;
  float swell = 0.62 + 0.38 * gradientNoise(vec3(u * 0.65 + 3.0, v * 0.55, t * 0.12));
  float fold = sin(phase) + (0.32 + u_mid * 0.22) * sin(2.0 * phase + 1.3);
  float ripple = (0.16 + u_high * 0.28) * sin(u * folds * 2.4 + bend * 1.9 - t * 1.45 + 2.1);
  return (fold + ripple) * swell;
}

float studioEnv(vec3 r, float rot) {
  float c = cos(rot), s = sin(rot);
  vec3 rr = vec3(c * r.x - s * r.z, r.y, s * r.x + c * r.z);

  float env = 0.008;

  // Signature REF-05 sweeping top-left curved studio softbox ribbon + dark folded cavity
  float foldDist = abs(rr.y * 0.78 - rr.x * 0.62 - 0.30);
  float topArc = exp(-foldDist * foldDist * 26.0) * smoothstep(-0.35, 0.55, rr.y - rr.x * 0.25);
  env += topArc * 0.86;

  // Crisp inner oval glint top-left
  vec3 d1 = normalize(vec3(-0.48, 0.62, 0.62));
  env += smoothstep(0.93, 0.985, dot(rr, d1)) * 0.76;

  // Right-side razor-sharp crescent liquid chrome reflection
  float rightRibbon = exp(-pow((rr.x - 0.52 + rr.y * 0.22) * 9.5, 2.0)) * smoothstep(-0.2, 0.65, rr.y + 0.15);
  env += rightRibbon * 0.95;

  // Subtle bottom curvature reflection
  vec3 dLow = normalize(vec3(0.05, -0.82, 0.56));
  env += smoothstep(0.70, 0.97, dot(rr, dLow)) * 0.14;

  return clamp(env, 0.0, 1.0);
}

void main() {
  // Interactive cursor repulsion displaces mercury centroid away from pointer
  vec2 p = v_uv + u_repel * 0.14;
  float r = length(p);
  float theta = atan(p.y, p.x);

  // Continuous integrated phase time passed in u_time (zero jumps when pitch/speed changes)
  float t = u_time;
  float pitchRate = 1.0 + u_pitch * 2.2;
  float wBass = sin(theta * 2.0 + t * 1.1) * (0.016 + u_low * 0.085);
  float wMid  = cos(theta * 3.0 - t * 1.6 * pitchRate) * (0.010 + u_mid * 0.065);
  float wHigh = sin(theta * 6.0 + t * 3.1 * pitchRate) * (u_high * 0.032);
  float repelSquish = dot(normalize(p + vec2(1e-4)), u_repel) * 0.065 * length(u_repel);
  float silkEdge = silkSurface(vec2(cos(theta), sin(theta)) * 0.65, t) * 0.5;
  float radius = (0.78 + u_pulse * 0.04) + wBass + wMid + wHigh - repelSquish + (0.024 + u_amp * 0.11) * silkEdge;

  if (r > radius + 0.03) {
    outColor = vec4(0.0);
    return;
  }

  float normR = clamp(r / radius, 0.0, 1.0);
  float nz = sqrt(max(0.0, 1.0 - normR * normR));
  vec3 n0 = normalize(vec3(p / radius, nz));

  // Finite-difference silk wave gradient on sphere surface for fluid pitch/frequency ripples
  float eps = 0.025;
  vec2 sp = (p / radius) + u_repel * 0.35;
  float hC = silkSurface(sp, t);
  float hx = (silkSurface(sp + vec2(eps, 0.0), t) - hC) / eps;
  float hy = (silkSurface(sp + vec2(0.0, eps), t) - hC) / eps;
  float depthScale = 0.055 + u_amp * 0.14 + u_mid * 0.08 + u_high * 0.09 + u_errorFlash * 0.16;
  vec3 n = normalize(n0 + vec3(-hx, -hy, 0.0) * depthScale);

  vec3 viewDir = vec3(0.0, 0.0, 1.0);
  vec3 refl = reflect(-viewDir, n);

  float lum = studioEnv(refl, u_envRot);
  // PatternWaves-style crisp specular sheen on silk folds
  vec3 lightDir = normalize(vec3(-0.42, 0.58, 0.70));
  vec3 halfway = normalize(lightDir + viewDir);
  float silkSpec = pow(clamp(dot(n, halfway), 0.0, 1.0), 120.0) * (0.45 + u_amp * 0.55);
  float hollow = 0.76 + 0.24 * clamp(hC * 0.35 + 0.5, 0.0, 1.0);
  float fresnel = pow(clamp(1.0 - max(0.0, n.z), 0.0, 1.0), 3.6) * 0.24;
  float shade = clamp(lum * hollow * 0.92 + silkSpec + fresnel + u_errorFlash * 0.22, 0.008, 1.0);

  vec3 col = vec3(shade);
  float edgeAA = 1.0 - smoothstep(radius - 0.026, radius + 0.016, r);
  outColor = vec4(col, edgeAA);
}`;

function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

const STATE_TARGETS = {
  ready:     { amp: 0.03, speed: 0.28, rotSpeed: 0.16, pulse: 0.0 },
  listening: { amp: 0.12, speed: 0.72, rotSpeed: 0.38, pulse: 0.28 },
  thinking:  { amp: 0.15, speed: 1.45, rotSpeed: (Math.PI * 2) / 2.2, pulse: 0.18 },
  speaking:  { amp: 0.16, speed: 1.05, rotSpeed: 0.48, pulse: 0.55 },
  error:     { amp: 0.30, speed: 1.85, rotSpeed: 0.20, pulse: 0.2 },
  done:      { amp: 0.04, speed: 0.30, rotSpeed: 0.18, pulse: 0.22 }
};

export class MercuryOrb {
  constructor(canvas, { forceFallback = false } = {}) {
    this.canvas = canvas;
    this.state = 'ready';
    // Voice pitch & 3-band spectral physics state + pointer repulsion
    this.targetAudio = { rms: 0, low: 0, mid: 0, high: 0, pitch: 0.35 };
    this.curAudio = { rms: 0, low: 0, mid: 0, high: 0, pitch: 0.35 };
    this.repelTarget = { x: 0, y: 0 };
    this.repelPos = { x: 0, y: 0 };
    this.repelVel = { x: 0, y: 0 };
    this.cur = { amp: 0.03, speed: 0.28, envRot: 0, pulse: 0, errFlash: 0 };
    this.simTime = 0;
    this.rafId = null;
    this.lastDraw = 0;
    this.destroyed = false;
    this.isFallback = Boolean(forceFallback || (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches));
    this.gl = null;
    this.program = null;
    this.uniforms = {};

    if (!this.isFallback && canvas) {
      this._initWebGL();
    }
    this._tick = this._tick.bind(this);
  }

  _initWebGL() {
    const gl = createManagedGLContext('mercury-orb', this.canvas, { alpha: true });
    if (!gl) { this.isFallback = true; return; }
    const vs = compileShader(gl, gl.VERTEX_SHADER, VS_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FS_SRC);
    if (!vs || !fs) { disposeManagedGLContext('mercury-orb'); this.isFallback = true; return; }
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { disposeManagedGLContext('mercury-orb'); this.isFallback = true; return; }
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    this.gl = gl;
    this.program = prog;
    this.uniforms = {
      time: gl.getUniformLocation(prog, 'u_time'),
      amp: gl.getUniformLocation(prog, 'u_amp'),
      low: gl.getUniformLocation(prog, 'u_low'),
      mid: gl.getUniformLocation(prog, 'u_mid'),
      high: gl.getUniformLocation(prog, 'u_high'),
      pitch: gl.getUniformLocation(prog, 'u_pitch'),
      speed: gl.getUniformLocation(prog, 'u_speed'),
      envRot: gl.getUniformLocation(prog, 'u_envRot'),
      pulse: gl.getUniformLocation(prog, 'u_pulse'),
      errorFlash: gl.getUniformLocation(prog, 'u_errorFlash'),
      repel: gl.getUniformLocation(prog, 'u_repel')
    };
  }

  setState(nextState) {
    if (!STATE_TARGETS[nextState]) return;
    if (nextState === 'error') this.cur.errFlash = 1.0;
    if (nextState === 'done') this.cur.pulse = 0.65;
    this.state = nextState;
  }

  setAudioLevel(lvl) {
    const n = Math.max(0, Math.min(1, Number(lvl) || 0));
    this.targetAudio.rms = n;
    this.targetAudio.low = n * 0.85;
    this.targetAudio.mid = n * 0.75;
    this.targetAudio.high = n * 0.45;
  }

  setAudioMetrics({ rms = 0, low = 0, mid = 0, high = 0, pitch = 0.35 } = {}) {
    this.targetAudio.rms = Math.max(0, Math.min(1, Number(rms) || 0));
    this.targetAudio.low = Math.max(0, Math.min(1, Number(low) || 0));
    this.targetAudio.mid = Math.max(0, Math.min(1, Number(mid) || 0));
    this.targetAudio.high = Math.max(0, Math.min(1, Number(high) || 0));
    this.targetAudio.pitch = Math.max(0, Math.min(1, Number(pitch) || 0.35));
  }

  setPointerOffset(nx = 0, ny = 0, active = false) {
    if (!active) {
      this.repelTarget.x = 0;
      this.repelTarget.y = 0;
      return;
    }
    const dist = Math.hypot(nx, ny);
    const falloff = dist < 2.2 ? Math.max(0, 1 - dist / 2.2) : 0;
    const len = dist > 1e-3 ? dist : 1;
    this.repelTarget.x = Math.max(-1, Math.min(1, (nx / len) * falloff));
    this.repelTarget.y = Math.max(-1, Math.min(1, (ny / len) * falloff));
  }

  start() {
    if (this.destroyed || this.isFallback || this.rafId) return;
    this.rafId = registry.requestAnimationFrame(this._tick);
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
      disposeManagedGLContext('mercury-orb');
      this.gl = null;
    }
  }

  _tick(now) {
    if (this.destroyed || !this.canvas?.isConnected) {
      this.rafId = null;
      return;
    }
    if (!document.hidden && now - this.lastDraw >= 22) {
      const dt = Math.min(0.05, Math.max(0.016, (now - (this.lastDraw || now)) / 1000));
      this.lastDraw = now;
      this._render(now / 1000, dt);
    }
    this.rafId = registry.requestAnimationFrame(this._tick);
  }

  _render(tSec, dt) {
    if (!this.gl || !this.program) return;
    const target = STATE_TARGETS[this.state] || STATE_TARGETS.ready;

    // 40ms attack / 200ms release smoothing on pitch & spectral bands
    for (const k of ['rms', 'low', 'mid', 'high', 'pitch']) {
      const tVal = this.targetAudio[k];
      const rate = tVal > this.curAudio[k] ? 0.42 : 0.14;
      this.curAudio[k] += (tVal - this.curAudio[k]) * rate;
    }

    // 2nd-order damped water-mercury surface tension spring for cursor repulsion sloshing
    const kStiff = 165;
    const damping = 12;
    const ax = kStiff * (this.repelTarget.x - this.repelPos.x) - damping * this.repelVel.x;
    const ay = kStiff * (this.repelTarget.y - this.repelPos.y) - damping * this.repelVel.y;
    this.repelVel.x += ax * dt;
    this.repelVel.y += ay * dt;
    this.repelPos.x += this.repelVel.x * dt;
    this.repelPos.y += this.repelVel.y * dt;

    const dynAmp = this.state === 'listening'
      ? (0.08 + 0.24 * this.curAudio.rms)
      : this.state === 'speaking'
        ? (0.10 + 0.22 * (0.35 + 0.65 * this.curAudio.rms))
        : target.amp;

    this.cur.amp += (dynAmp - this.cur.amp) * 0.20;
    this.cur.speed += ((target.speed + this.curAudio.pitch * 0.65 + this.curAudio.mid * 0.35) - this.cur.speed) * 0.14;
    this.simTime += dt * this.cur.speed;
    this.cur.envRot += (target.rotSpeed + this.curAudio.high * 0.4) * dt;
    this.cur.pulse += (target.pulse - this.cur.pulse) * 0.14;
    this.cur.errFlash = Math.max(0, this.cur.errFlash - dt * 2.2);

    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);
    gl.uniform1f(this.uniforms.time, this.simTime);
    gl.uniform1f(this.uniforms.amp, this.cur.amp);
    gl.uniform1f(this.uniforms.low, this.curAudio.low);
    gl.uniform1f(this.uniforms.mid, this.curAudio.mid);
    gl.uniform1f(this.uniforms.high, this.curAudio.high);
    gl.uniform1f(this.uniforms.pitch, this.curAudio.pitch);
    gl.uniform1f(this.uniforms.speed, this.cur.speed);
    gl.uniform1f(this.uniforms.envRot, this.cur.envRot);
    gl.uniform1f(this.uniforms.pulse, this.cur.pulse);
    gl.uniform1f(this.uniforms.errorFlash, this.cur.errFlash);
    gl.uniform2f(this.uniforms.repel, this.repelPos.x, this.repelPos.y);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}

export function renderMercuryOrbHtml(size = 40, state = 'ready', id = 'mercury-orb-canvas') {
  const px = Math.round(size);
  return `
    <div class="mercury-orb-host state-${state}" data-vt="mascot" style="width:${px}px;height:${px}px;">
      <div class="mercury-css-fallback" aria-hidden="true"></div>
      <canvas class="mercury-gl-canvas" id="${id}" width="104" height="104" aria-hidden="true"></canvas>
    </div>
  `;
}
