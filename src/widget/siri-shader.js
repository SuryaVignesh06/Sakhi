// src/widget/siri-shader.js — WebGL Domain-Warped FBM Fluid Shader (SPEC Section 6)

const VERTEX_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = (a_pos + 1.0) * 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SRC = `
precision mediump float;
varying vec2 v_uv;

uniform float u_time;
uniform float u_level;       // Mic RMS audio level (0.0 to 1.0)
uniform int u_state;         // 0: listening, 1: thinking, 2: planning, 3: searching, 4: reading, 5: responding, 6: done, 7: error
uniform float u_transition;  // 0.0 to 1.0 crossfade progress

// Hash & Noise functions
float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  vec2 shift = vec2(100.0);
  mat2 rot = mat2(cos(0.5), sin(0.5), -sin(0.5), cos(0.5));
  for (int i = 0; i < 4; ++i) {
    v += a * noise(p);
    p = rot * p * 2.0 + shift;
    a *= 0.5;
  }
  return v;
}

vec3 getListeningColor(vec2 uv, float t, float lvl) {
  vec3 base = vec3(0.039, 0.039, 0.165); // #0A0A2A deep indigo
  // Cyan (#34C8F0) and violet (#8A5CF0) ribbons
  float ribbon = sin(uv.x * 12.0 + t * 3.0) * cos(uv.x * 6.0 - t * 2.0);
  float ribbonH = 0.35 + lvl * 0.45;
  float d = smoothstep(ribbonH, ribbonH - 0.25, uv.y + ribbon * 0.12);
  
  vec3 cyan = vec3(0.204, 0.784, 0.941);
  vec3 violet = vec3(0.541, 0.361, 0.941);
  vec3 ribbonColor = mix(cyan, violet, sin(uv.x * 3.14 + t) * 0.5 + 0.5);
  
  return mix(base, ribbonColor, d * (0.6 + lvl * 0.4));
}

vec3 getThinkingColor(vec2 uv, float t) {
  // Dark navy top #05031A
  vec3 navy = vec3(0.02, 0.012, 0.102);
  
  // Aurora wave across lower half (orange, yellow, lime, aqua, cyan, violet, magenta)
  float slosh = sin(t * 1.5) * 0.18;
  float crest = 0.52 + slosh + sin(uv.x * 5.0 + t * 2.5) * 0.08;
  float waveMask = smoothstep(crest + 0.15, crest - 0.2, uv.y);
  
  float flow = fract(uv.x * 0.8 + t * 0.15);
  vec3 cOrange = vec3(1.0, 0.541, 0.122);  // #FF8A1F
  vec3 cYellow = vec3(0.902, 0.847, 0.227); // #E6D83A
  vec3 cLime   = vec3(0.557, 0.878, 0.290); // #8EE04A
  vec3 cAqua   = vec3(0.247, 0.816, 0.816); // #3FD0D0
  vec3 cCyan   = vec3(0.169, 0.714, 0.941); // #2BB6F0
  vec3 cViolet = vec3(0.608, 0.302, 0.878); // #9B4DE0
  vec3 cMagenta= vec3(0.761, 0.247, 0.820); // #C23FD1
  
  vec3 aurora = cOrange;
  if (flow < 0.16) aurora = mix(cOrange, cYellow, flow / 0.16);
  else if (flow < 0.33) aurora = mix(cYellow, cLime, (flow - 0.16) / 0.17);
  else if (flow < 0.5)  aurora = mix(cLime, cAqua, (flow - 0.33) / 0.17);
  else if (flow < 0.66) aurora = mix(cAqua, cCyan, (flow - 0.5) / 0.16);
  else if (flow < 0.83) aurora = mix(cCyan, cViolet, (flow - 0.66) / 0.17);
  else aurora = mix(cViolet, cMagenta, (flow - 0.83) / 0.17);

  // Frosted white-grey bottom third
  float bottomFrost = smoothstep(0.4, 0.0, uv.y) * 0.35;
  vec3 finalColor = mix(navy, aurora, waveMask * 0.85);
  finalColor += vec3(bottomFrost);
  return finalColor;
}

vec3 getPlanningColor(vec2 uv, float t) {
  // Split field: left blue (#2D4FD6 -> #47B8E8), right red (#C9372C -> #E04A32)
  float seam = 0.5 + sin(t * 1.2) * 0.08;
  float blend = smoothstep(seam - 0.12, seam + 0.12, uv.x);
  
  vec3 blue1 = vec3(0.176, 0.310, 0.839);
  vec3 blue2 = vec3(0.278, 0.722, 0.910);
  vec3 blue = mix(blue1, blue2, uv.y);
  
  vec3 red1 = vec3(0.788, 0.216, 0.173);
  vec3 red2 = vec3(0.878, 0.290, 0.196);
  vec3 red = mix(red1, red2, uv.y);
  
  // White seam highlight
  float seamHighlight = (1.0 - abs(uv.x - seam) / 0.08);
  seamHighlight = clamp(seamHighlight, 0.0, 1.0) * 0.35;
  
  return mix(blue, red, blend) + vec3(seamHighlight);
}

vec3 getSearchingColor(vec2 uv, float t) {
  // Monochrome frosted glass: #8C8C8F -> #3A3A3D
  float reeded = sin(uv.x * 45.0) * 0.06;
  vec3 grey = mix(vec3(0.227, 0.227, 0.239), vec3(0.549, 0.549, 0.561), uv.y + reeded);
  
  // Amber fleck at top-left
  float amberDist = distance(uv, vec2(0.15, 0.85));
  float amberMask = smoothstep(0.35, 0.0, amberDist);
  vec3 amber = vec3(0.851, 0.565, 0.184); // #D9902F
  
  return mix(grey, amber, amberMask * 0.55);
}

void main() {
  vec2 uv = v_uv;
  float t = u_time * 0.8;
  vec3 col = vec3(0.0);

  if (u_state == 0) { // listening
    col = getListeningColor(uv, t, u_level);
  } else if (u_state == 1 || u_state == 5) { // thinking / responding
    col = getThinkingColor(uv, t);
  } else if (u_state == 2) { // planning
    col = getPlanningColor(uv, t);
  } else if (u_state == 3 || u_state == 4) { // searching / reading
    col = getSearchingColor(uv, t);
  } else if (u_state == 6) { // done (converge to white)
    col = vec3(0.92, 0.94, 0.98);
  } else { // error
    col = vec3(0.24, 0.16, 0.17);
  }

  gl_FragColor = vec4(col, 1.0);
}
`;

export class SiriFluidShader {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas.getContext('webgl', { alpha: true, antialias: false, preserveDrawingBuffer: false });
    this.program = null;
    this.state = 0; // 0: listening
    this.level = 0.0;
    this.startTime = performance.now();
    this.animId = null;
    this.isPaused = false;

    if (this.gl) {
      this.initGL();
      this.startLoop();
    }
  }

  initGL() {
    const gl = this.gl;
    const createShader = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };

    const vs = createShader(gl.VERTEX_SHADER, VERTEX_SRC);
    const fs = createShader(gl.FRAGMENT_SHADER, FRAGMENT_SRC);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.useProgram(prog);
    this.program = prog;

    // Quad geometry
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      -1, -1,  1, -1, -1,  1,
      -1,  1,  1, -1,  1,  1
    ]), gl.STATIC_DRAW);

    const aPos = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    this.uTime = gl.getUniformLocation(prog, 'u_time');
    this.uLevel = gl.getUniformLocation(prog, 'u_level');
    this.uState = gl.getUniformLocation(prog, 'u_state');
    this.uTransition = gl.getUniformLocation(prog, 'u_transition');
  }

  setState(stateName) {
    const map = {
      listening: 0,
      thinking: 1,
      planning: 2,
      searching: 3,
      reading: 4,
      responding: 5,
      done: 6,
      error: 7
    };
    this.state = map[stateName] ?? 0;
  }

  setLevel(val) {
    this.level = Math.max(0.0, Math.min(1.0, val));
  }

  startLoop() {
    const render = () => {
      if (this.isPaused) return;
      if (this.gl && this.program) {
        const gl = this.gl;
        const now = (performance.now() - this.startTime) * 0.001;
        gl.uniform1f(this.uTime, now);
        gl.uniform1f(this.uLevel, this.level);
        gl.uniform1i(this.uState, this.state);
        gl.uniform1f(this.uTransition, 1.0);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
      this.animId = requestAnimationFrame(render);
    };
    this.animId = requestAnimationFrame(render);
  }

  pause() {
    this.isPaused = true;
    if (this.animId) cancelAnimationFrame(this.animId);
  }

  resume() {
    if (!this.isPaused) return;
    this.isPaused = false;
    this.startLoop();
  }

  destroy() {
    this.pause();
    if (this.gl && this.program) {
      this.gl.deleteProgram(this.program);
    }
  }
}
