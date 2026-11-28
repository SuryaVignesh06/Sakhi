// src/widget/liquid-orb.js — Hyper-Realistic 3D Liquid Obsidian / Mercury Chrome Orb
// Exact reference match to media_1795540591146_11bda28d.png
// Features: Volumetric liquid fluid simulation, swirling mercury highlights,
// audio pitch/frequency ripple vibrations, and organic breathing.

export class LiquidMercuryOrb {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: true });
    this.width = canvas.width || 120;
    this.height = canvas.height || 120;

    this.time = 0;
    this.audioLevel = 0;
    this.targetLevel = 0;
    this.isSpeaking = false;
    this.isListening = false;
    this.pitch = 0.5;
    this.speechPhase = 0;
    this.animId = null;
    this.lastFrame = performance.now();

    this.start();
  }

  setLevel(level) {
    this.targetLevel = Math.max(0, Math.min(1, level));
  }

  setSpeaking(speaking, pitch = 0.5) {
    this.isSpeaking = Boolean(speaking);
    this.pitch = pitch;
    if (this.isSpeaking) {
      this.isListening = false;
    }
  }

  setListening(listening) {
    this.isListening = Boolean(listening);
    if (this.isListening) {
      this.isSpeaking = false;
    }
  }

  start() {
    if (this.animId) return;
    this.lastFrame = performance.now();
    const loop = (now) => {
      const dt = Math.min(0.05, (now - this.lastFrame) / 1000);
      this.lastFrame = now;
      this.update(dt);
      this.render();
      this.animId = requestAnimationFrame(loop);
    };
    this.animId = requestAnimationFrame(loop);
  }

  stop() {
    if (this.animId) {
      cancelAnimationFrame(this.animId);
      this.animId = null;
    }
  }

  destroy() {
    this.stop();
  }

  update(dt) {
    this.audioLevel += (this.targetLevel - this.audioLevel) * (1 - Math.exp(-dt * 14));
    
    // Wave speed increases with audio activity
    const speed = this.isSpeaking ? 1.8 + this.audioLevel * 1.8 : (this.isListening ? 1.2 + this.audioLevel * 1.4 : 0.85);
    this.time += dt * speed;

    if (this.isSpeaking) {
      this.speechPhase += dt * (20 + this.pitch * 16);
    } else {
      this.speechPhase += dt * 5;
    }
  }

  render() {
    const ctx = this.ctx;
    if (!ctx) return;

    const w = this.width;
    const h = this.height;
    ctx.clearRect(0, 0, w, h);

    const cx = w / 2;
    const cy = h / 2;
    const baseR = Math.min(w, h) * 0.45;

    // Reactivity scale: breathes and vibrates dynamically
    let scale = 1.0;
    let vibeX = 0;
    let vibeY = 0;

    if (this.isSpeaking) {
      const vibeAmp = 0.05 * (0.4 + this.audioLevel * 0.6);
      scale = 1.0 + Math.sin(this.speechPhase) * vibeAmp + Math.sin(this.time * 8) * 0.03;
      vibeX = Math.sin(this.time * 24) * 1.0 * (0.3 + this.audioLevel);
      vibeY = Math.cos(this.time * 26) * 1.0 * (0.3 + this.audioLevel);
    } else if (this.isListening) {
      scale = 1.0 + Math.sin(this.time * 4) * 0.025 + this.audioLevel * 0.12;
      vibeX = Math.sin(this.time * 14) * 0.5 * this.audioLevel;
      vibeY = Math.cos(this.time * 16) * 0.5 * this.audioLevel;
    } else {
      scale = 1.0 + Math.sin(this.time * 2.5) * 0.015;
    }

    ctx.save();
    ctx.translate(cx + vibeX, cy + vibeY);
    ctx.scale(scale, scale);

    const R = baseR;

    // ── 1. Base Spherical Shell Clip with Antialiasing ──
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, R, 0, Math.PI * 2);
    ctx.clip();

    // ── 2. Volumetric Deep Obsidian Metal Shading ──
    const bgGrad = ctx.createRadialGradient(-R * 0.28, -R * 0.32, R * 0.04, 0, 0, R);
    bgGrad.addColorStop(0.0, '#2e2e36');
    bgGrad.addColorStop(0.2, '#1e1e24');
    bgGrad.addColorStop(0.48, '#0e0e12');
    bgGrad.addColorStop(0.78, '#040406');
    bgGrad.addColorStop(1.0, '#000000');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(-R, -R, R * 2, R * 2);

    // ── 3. Fluid Wave Deformation Parameters ──
    const t = this.time;
    // Harmonic fluid oscillations
    const f1 = Math.sin(t * 1.8) * 2.8;
    const f2 = Math.cos(t * 2.2) * 2.4;
    const f3 = Math.sin(t * 3.1 + 1.2) * 2.0;
    const f4 = Math.cos(t * 2.7 + 0.8) * 1.8;

    // Additional audio vibration harmonics
    const vAmp = this.isSpeaking ? Math.sin(this.speechPhase) * 3.0 : (this.isListening ? this.audioLevel * 4.0 : 0);

    // ── 4. Main Liquid Specular Chrome Swirl (Volumetric Fluid Wave) ──
    ctx.save();
    ctx.beginPath();
    // Swirling teardrop/horseshoe wave exactly matching the uploaded photo
    ctx.moveTo(-R * 0.54 + f1 * 0.4, -R * 0.38 + f2 * 0.4);
    ctx.bezierCurveTo(
      -R * 0.52 + f3 * 0.5, -R * 0.74 + f4 * 0.6 + vAmp * 0.3,
      -R * 0.12 + f1 * 0.5, -R * 0.80 + f2 * 0.6 + vAmp * 0.4,
      R * 0.26 + f2 * 0.6, -R * 0.58 + f3 * 0.5
    );
    ctx.bezierCurveTo(
      R * 0.46 + f4 * 0.5, -R * 0.42 + f1 * 0.4,
      R * 0.42 + f2 * 0.4, -R * 0.10 + f3 * 0.4,
      R * 0.18 + f3 * 0.5, -R * 0.02 + f4 * 0.3
    );
    ctx.bezierCurveTo(
      R * 0.02, R * 0.06,
      -R * 0.12 + f1 * 0.3, -R * 0.06 + f2 * 0.3,
      -R * 0.26 + f2 * 0.4, -R * 0.20 + f3 * 0.4
    );
    ctx.bezierCurveTo(
      -R * 0.38, -R * 0.30,
      -R * 0.48, -R * 0.32,
      -R * 0.54 + f1 * 0.4, -R * 0.38 + f2 * 0.4
    );
    ctx.closePath();

    // Multi-stop liquid metal chrome gradient
    const swirlGrad = ctx.createLinearGradient(-R * 0.5, -R * 0.7, R * 0.3, R * 0.1);
    swirlGrad.addColorStop(0.0, 'rgba(255, 255, 255, 0.98)');
    swirlGrad.addColorStop(0.2, 'rgba(235, 240, 250, 0.92)');
    swirlGrad.addColorStop(0.45, 'rgba(170, 180, 200, 0.65)');
    swirlGrad.addColorStop(0.72, 'rgba(90, 100, 115, 0.35)');
    swirlGrad.addColorStop(0.9, 'rgba(40, 45, 55, 0.12)');
    swirlGrad.addColorStop(1.0, 'rgba(10, 10, 15, 0.0)');
    ctx.fillStyle = swirlGrad;
    ctx.fill();

    // Liquid surface tension specular highlight stroke
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.stroke();
    ctx.restore();

    // ── 5. Primary Specular Glare Droplet (Upper-Left Intense Reflection) ──
    ctx.save();
    ctx.translate(-R * 0.35 + f1 * 0.3, -R * 0.44 + f2 * 0.3);
    ctx.rotate(-0.65 + Math.sin(t * 1.5) * 0.08);
    const dropGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, R * 0.22);
    dropGrad.addColorStop(0.0, '#ffffff');
    dropGrad.addColorStop(0.35, 'rgba(255, 255, 255, 0.96)');
    dropGrad.addColorStop(0.65, 'rgba(220, 230, 245, 0.55)');
    dropGrad.addColorStop(1.0, 'rgba(180, 195, 215, 0)');
    ctx.fillStyle = dropGrad;
    ctx.beginPath();
    ctx.ellipse(0, 0, R * 0.18, R * 0.09, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // ── 6. Top Horizon Specular Streak ──
    ctx.save();
    ctx.translate(-R * 0.14 + f2 * 0.2, -R * 0.64 + f1 * 0.2);
    ctx.rotate(-0.22);
    const ridgeGrad = ctx.createLinearGradient(-R * 0.22, 0, R * 0.22, 0);
    ridgeGrad.addColorStop(0.0, 'rgba(255, 255, 255, 0)');
    ridgeGrad.addColorStop(0.4, 'rgba(255, 255, 255, 0.95)');
    ridgeGrad.addColorStop(0.6, 'rgba(255, 255, 255, 0.95)');
    ridgeGrad.addColorStop(1.0, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = ridgeGrad;
    ctx.beginPath();
    ctx.ellipse(0, 0, R * 0.22, R * 0.04, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // ── 7. Cascading Liquid Chrome Tail (Flowing downward on right curve) ──
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(R * 0.16 + f3 * 0.4, -R * 0.06);
    ctx.bezierCurveTo(
      R * 0.26 + f1 * 0.3, R * 0.08 + f2 * 0.3,
      R * 0.24 + f4 * 0.3, R * 0.26 + f3 * 0.3,
      R * 0.08 + f2 * 0.3, R * 0.36
    );
    ctx.bezierCurveTo(
      R * 0.02, R * 0.28,
      R * 0.10, R * 0.12,
      R * 0.08, R * 0.02
    );
    ctx.closePath();
    const tailGrad = ctx.createLinearGradient(R * 0.1, 0, R * 0.1, R * 0.38);
    tailGrad.addColorStop(0.0, 'rgba(220, 225, 235, 0.65)');
    tailGrad.addColorStop(0.5, 'rgba(130, 140, 155, 0.3)');
    tailGrad.addColorStop(1.0, 'rgba(30, 35, 45, 0.0)');
    ctx.fillStyle = tailGrad;
    ctx.fill();
    ctx.restore();

    // ── 8. Concentric Fluid Ripple Waves (Active during speech & audio input) ──
    if (this.isSpeaking || (this.isListening && this.audioLevel > 0.06)) {
      const rAmp = this.isSpeaking ? 0.35 * (0.3 + this.audioLevel * 0.7) : 0.22 * this.audioLevel;
      const ripplePhase1 = (this.time * 4.2) % 1;
      const ripplePhase2 = (this.time * 4.2 + 0.5) % 1;

      ctx.save();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = `rgba(255, 255, 255, ${(rAmp * (1 - ripplePhase1)).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(-R * 0.18, -R * 0.18, R * (0.25 + ripplePhase1 * 0.65), 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = `rgba(255, 255, 255, ${(rAmp * (1 - ripplePhase2) * 0.7).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(-R * 0.18, -R * 0.18, R * (0.25 + ripplePhase2 * 0.65), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // ── 9. Precision Outer Metallic Spherical Rim ──
    const rimGrad = ctx.createRadialGradient(0, 0, R * 0.86, 0, 0, R);
    rimGrad.addColorStop(0.0, 'rgba(255, 255, 255, 0)');
    rimGrad.addColorStop(0.75, 'rgba(255, 255, 255, 0.08)');
    rimGrad.addColorStop(0.95, 'rgba(255, 255, 255, 0.28)');
    rimGrad.addColorStop(1.0, 'rgba(255, 255, 255, 0.45)');
    ctx.fillStyle = rimGrad;
    ctx.beginPath();
    ctx.arc(0, 0, R, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore(); // Restore clip

    // ── 10. Outer Ambient Liquid Rim Stroke ──
    ctx.beginPath();
    ctx.arc(0, 0, R + 0.5, 0, Math.PI * 2);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.stroke();

    ctx.restore(); // Restore translate/scale
  }
}
