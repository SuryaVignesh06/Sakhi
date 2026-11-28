// src/widget/wake-word.js — Fast & Accurate "Hey Sakhi" Wake Engine + Speech-Band VAD + Mercury Orb Audio Metrics
import { registry } from '../shared/registry.js';
import { matchesWake, stripWake, fixName } from '../../server/src/audio/wakeWord.ts';
import { wakeWindow } from '../../server/src/audio/wakeWindow.ts';
import { Vad } from '../voice/vad.ts';

const SAMPLE_RATE = 16000;
const PRE_ROLL_SEC = 1.6;
const PRE_ROLL_SAMPLES = Math.round(SAMPLE_RATE * PRE_ROLL_SEC);

function resolveApiBase() {
  if (typeof window !== 'undefined') {
    if (window.__SAKHI_API_BASE__) return String(window.__SAKHI_API_BASE__).replace(/\/$/, '');
    const host = window.location.hostname;
    if (host && host !== 'localhost' && host !== '127.0.0.1') return `http://${host}:3007`;
  }
  return 'http://localhost:3007';
}

export function hasSpeechEnergy(pcm, minPeak = 0.0045) {
  if (!pcm || !pcm.length) return false;
  const win = Math.min(pcm.length, Math.round(SAMPLE_RATE * 0.1));
  let peak = 0;
  for (let start = 0; start + win <= pcm.length; start += win) {
    let sum = 0;
    for (let i = start; i < start + win; i++) sum += pcm[i] * pcm[i];
    const rms = Math.sqrt(sum / win);
    if (rms > peak) peak = rms;
  }
  return peak > minPeak;
}

// Phonetic fallback strictly for direct greeting+name wake calls that small local models
// (Moonshine/Parakeet) emit for "Hey Sakhi" (e.g. "hesaki", "he saki", "hey sake", "hey key", "hey sucky").
const DIRECT_WAKE_PHONETIC = /^\s*(?:hesaki|hesakhi|hisaki|hisakhi|heesaki|heisaki|heisakhi|esaki|isaki)\b(.*)$|^\s*(?:hey|hei|he|hi|hiya|hai|hello|ok|okay|ei|eh|a)\s+(?:sake|key|sucky|sak|saki|sakhi|saaki|sakai|sakhee|shaki|sachi|sukhi|saky|saqi)\b(.*)$/i;

function matchWakeUtterance(text) {
  const raw = String(text || '').trim();
  if (!raw) return { matched: false, tail: '' };
  if (matchesWake(raw)) {
    return { matched: true, tail: stripWake(raw) };
  }
  const m = raw.match(DIRECT_WAKE_PHONETIC);
  if (m) {
    const tail = m[1] !== undefined ? m[1] : m[2];
    return { matched: true, tail: String(tail || '').replace(/^[\s,.:;!?'’"-]+/, '').trim() };
  }
  return { matched: false, tail: '' };
}

function sliceWakeSpeech(pcm, sampleRate = 16000, rmsThreshold = 0.0045) {
  const frame = Math.round(sampleRate * 0.02);
  let first = -1;
  let last = -1;
  for (let at = 0; at < pcm.length; at += frame) {
    const end = Math.min(pcm.length, at + frame);
    let sum = 0;
    for (let i = at; i < end; i++) sum += pcm[i] * pcm[i];
    if (Math.sqrt(sum / Math.max(1, end - at)) > rmsThreshold) {
      if (first < 0) first = at;
      last = end;
    }
  }
  if (first < 0) return wakeWindow(pcm, sampleRate);
  const lead = Math.round(sampleRate * 0.14);
  const start = Math.max(0, first - lead);
  const end = Math.min(pcm.length, Math.max(last + lead, start + Math.round(sampleRate * 0.45)));
  return pcm.slice(start, end);
}

export class CircularPcmRing {
  constructor(capacity = PRE_ROLL_SAMPLES) {
    this.buf = new Float32Array(capacity);
    this.capacity = capacity;
    this.writeIdx = 0;
    this.filled = 0;
    this.totalSamples = 0;
  }

  push(chunk) {
    for (let i = 0; i < chunk.length; i++) {
      this.buf[this.writeIdx] = chunk[i];
      this.writeIdx = (this.writeIdx + 1) % this.capacity;
      if (this.filled < this.capacity) this.filled++;
    }
    this.totalSamples += chunk.length;
  }

  readAll() {
    const out = new Float32Array(this.filled);
    const start = (this.writeIdx - this.filled + this.capacity) % this.capacity;
    for (let i = 0; i < this.filled; i++) {
      out[i] = this.buf[(start + i) % this.capacity];
    }
    return out;
  }

  tail(n) {
    const take = Math.min(Math.max(0, n | 0), this.filled);
    const out = new Float32Array(take);
    const start = (this.writeIdx - take + this.capacity) % this.capacity;
    for (let i = 0; i < take; i++) {
      out[i] = this.buf[(start + i) % this.capacity];
    }
    return out;
  }
}

function downsampleTo16k(floatBuf, inRate) {
  if (!inRate || inRate === SAMPLE_RATE) return floatBuf;
  const ratio = inRate / SAMPLE_RATE;
  const outLen = Math.max(1, Math.floor(floatBuf.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const idx = Math.min(floatBuf.length - 1, Math.floor(i * ratio));
    out[i] = floatBuf[idx];
  }
  return out;
}

export class WakeWordEngine {
  constructor({
    onWake,
    onLevel,
    onInterim,
    onCommandAudio,
    sensitivity = 65,
    porcupineKey = '',
    porcupineModelPath = '',
    duckMedia = true
  } = {}) {
    this.onWake = onWake;
    this.onLevel = onLevel;
    this.onInterim = onInterim;
    this.onCommandAudio = onCommandAudio;
    this.sensitivity = sensitivity;
    this.porcupineKey = porcupineKey;
    this.porcupineModelPath = porcupineModelPath;
    this.duckMedia = duckMedia;

    this.mode = porcupineKey && porcupineModelPath ? 'porcupine' : 'local-stt';
    this.isRunning = false;
    this.selfSpeaking = false;
    this.lastWakeTime = 0;
    this.audioContext = null;
    this.mediaStream = null;
    this.processorNode = null;
    this.recognition = null;
    this.webSpeechBroken = false;
    this.ring = new CircularPcmRing(PRE_ROLL_SAMPLES);
    this.smoothedRms = 0;
    this.noiseFloor = 0.006;

    // Adaptive speech-band VAD (bandRatio + ZCR + hysteresis)
    this.vad = new Vad({
      sampleRate: SAMPLE_RATE,
      minSpeechMs: 100,
      hangoverMs: 420,
      enterFactor: 2.3,
      exitFactor: 1.5,
      absoluteFloor: 0.0042
    });
    this._selfSpeakWatchdog = null;

    // Local backend wake spotter state
    this.apiBase = resolveApiBase();
    this.wakeSttEngine = 'moonshine';
    this.commandSttEngine = 'online';
    this.backendAvailable = false;
    this.lastWarmAttemptMs = 0;
    this.wakeTimer = null;
    this.wakeBusy = false;
    this.submittedSamples = 0;
    this.wakeAbort = null;

    // Post-wake / manual command capture state
    this.capturingCommand = false;
    this.fromWake = false;
    this.wakeTail = '';
    this.heardCommandSpeech = false;
    this.commandChunks = [];
    this.commandStartMs = 0;
    this.lastSpeechMs = 0;
    this.lastInterimMs = 0;
    this.interimBusy = false;
    this.savedVolume = null;
    this._resumeHandler = null;
  }

  setSensitivity(n) {
    this.sensitivity = Math.max(0, Math.min(100, Number(n) || 65));
    // Higher sensitivity lowers VAD multiplier slightly (100 -> 0.78x, 0 -> 1.35x)
    this.vad.sensitivity = Math.max(0.75, Math.min(1.4, 1.35 - (this.sensitivity / 170)));
  }

  configure(opts = {}) {
    if (opts.sensitivity !== undefined) this.setSensitivity(opts.sensitivity);
    if (opts.language) this.language = opts.language;
    if (opts.sttEngine) this.preferredCommandEngine = opts.sttEngine;
    if (this.recognition && opts.language) {
      try { this.recognition.lang = opts.language; } catch {}
    }
  }

  setSelfSpeaking(active) {
    const next = Boolean(active);
    if (this._selfSpeakWatchdog) {
      clearTimeout(this._selfSpeakWatchdog);
      this._selfSpeakWatchdog = null;
    }
    this.selfSpeaking = next;
    if (next) {
      this._selfSpeakWatchdog = setTimeout(() => {
        this.selfSpeaking = false;
        this.submittedSamples = this.ring.totalSamples;
      }, 16000);
    } else {
      // Skip our own trailing speaker echo in the ring buffer so Turn 2 hears user speech cleanly
      this.submittedSamples = this.ring.totalSamples;
    }
  }

  setSpeaking(active) {
    this.setSelfSpeaking(active);
  }

  getEngineLabel() {
    return this.mode === 'porcupine' ? 'Porcupine Custom' : (this.backendAvailable ? `Local STT (${this.wakeSttEngine})` : 'Basic accuracy');
  }

  async _duckAudioIfNeeded(enable) {
    if (!this.duckMedia || !window.sakhi?.sys?.volume) return;
    try {
      if (enable && this.savedVolume === null) {
        const v = await window.sakhi.sys.volume.get();
        const cur = typeof v === 'number' ? v : Number(v?.value ?? 70);
        if (cur > 10) {
          this.savedVolume = cur;
          window.sakhi.sys.volume.set(Math.max(5, Math.round(cur * 0.30)));
        }
      } else if (!enable && this.savedVolume !== null) {
        const restore = this.savedVolume;
        this.savedVolume = null;
        window.sakhi.sys.volume.set(restore);
      }
    } catch {}
  }

  _canTriggerWake() {
    if (this.selfSpeaking || this.capturingCommand) return false;
    if (typeof speechSynthesis !== 'undefined' && speechSynthesis.speaking) return false;
    const now = Date.now();
    if (now - this.lastWakeTime < 1500) return false;
    this.lastWakeTime = now;
    return true;
  }

  beginManualCapture() {
    this.capturingCommand = true;
    this.fromWake = false;
    this.wakeTail = '';
    this.heardCommandSpeech = false;
    this.vad.reset();
    // Prepend 350ms pre-roll so the opening syllable on click is never clipped
    const pre = this.ring.tail(Math.round(SAMPLE_RATE * 0.35));
    this.commandChunks = pre.length ? [pre] : [];
    this.commandStartMs = Date.now();
    this.lastSpeechMs = Date.now();
    this.lastInterimMs = 0;
    this._duckAudioIfNeeded(true);
  }

  cancelCommandCapture() {
    this.capturingCommand = false;
    this.fromWake = false;
    this.wakeTail = '';
    this.heardCommandSpeech = false;
    this.commandChunks = [];
    this.vad.reset();
    this._duckAudioIfNeeded(false);
  }

  _beginCommandCapture(transcriptTail = '') {
    this.capturingCommand = true;
    this.fromWake = true;
    this.wakeTail = String(transcriptTail || '').trim();
    this.heardCommandSpeech = false;
    this.vad.reset();
    // Keep last 450ms tail so words spoken right after "Hey Sakhi" in the same breath are preserved
    const shortLead = this.ring.tail(Math.round(SAMPLE_RATE * 0.45));
    this.commandChunks = shortLead.length ? [shortLead] : [];
    this.commandStartMs = Date.now();
    this.lastSpeechMs = Date.now();
    this.lastInterimMs = 0;
    this._duckAudioIfNeeded(true);
    this.onWake?.({
      text: this.wakeTail,
      engine: this.mode,
      preRollSamples: shortLead.length,
      basicAccuracy: !this.backendAvailable
    });
  }

  _getCommandPcm() {
    const totalLen = this.commandChunks.reduce((s, a) => s + a.length, 0);
    const merged = new Float32Array(totalLen);
    let offset = 0;
    for (const c of this.commandChunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    return merged;
  }

  _finishCommandCapture() {
    if (!this.capturingCommand) return;
    this.capturingCommand = false;
    const heard = this.heardCommandSpeech;
    const fromWake = this.fromWake;
    const wakeTail = this.wakeTail;
    this.heardCommandSpeech = false;
    this.fromWake = false;
    this.wakeTail = '';
    this.vad.reset();
    this._duckAudioIfNeeded(false);

    const merged = this._getCommandPcm();
    this.commandChunks = [];
    const hasAudio = hasSpeechEnergy(merged, 0.0045);
    this.onCommandAudio?.(merged, SAMPLE_RATE, { heardSpeech: heard || hasAudio, fromWake, wakeTail });
  }

  async _warmBackendSpeech() {
    this.lastWarmAttemptMs = Date.now();
    try {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 8000);
      const [preloadRes, statusRes] = await Promise.all([
        fetch(`${this.apiBase}/api/speech/preload`, { method: 'POST', signal: ac.signal }),
        fetch(`${this.apiBase}/api/speech/status`, { signal: ac.signal }).catch(() => null)
      ]);
      clearTimeout(t);
      if (preloadRes.ok) {
        const data = await preloadRes.json().catch(() => ({}));
        const status = statusRes && statusRes.ok ? await statusRes.json().catch(() => null) : null;
        this.backendAvailable = true;
        if (Array.isArray(data?.warming) && data.warming.includes('parakeet-local')) {
          this.wakeSttEngine = 'parakeet-local';
        } else if (status?.stt?.offline?.parakeetLocal) {
          this.wakeSttEngine = 'parakeet-local';
        } else if (status?.stt?.online?.configured && status?.stt?.online?.engine) {
          // If Deepgram/Gemini/Parakeet is configured, use online for super fast & accurate command STT,
          // and keep moonshine/parakeet-local for local wake polling (zero API cost when idle!).
          this.wakeSttEngine = 'moonshine';
        }
      }
    } catch {
      this.backendAvailable = false;
    }
  }

  async _pollWakeSpotter() {
    if (!this.isRunning || this.selfSpeaking || this.capturingCommand || this.wakeBusy) return;
    if (!this.backendAvailable) return;
    if (this.ring.filled < SAMPLE_RATE * 0.35) return;

    const fresh = this.ring.totalSamples - this.submittedSamples;
    if (fresh < SAMPLE_RATE * 0.2) return;

    const energyFloor = Math.max(0.0028, 0.0068 - (this.sensitivity / 100) * 0.0038);
    const recent = this.ring.tail(Math.min(fresh, Math.round(SAMPLE_RATE * 1.45)));
    if (!hasSpeechEnergy(recent, energyFloor)) return;

    const pcm = sliceWakeSpeech(this.ring.tail(Math.round(SAMPLE_RATE * 1.55)), SAMPLE_RATE, energyFloor);
    if (!hasSpeechEnergy(pcm, energyFloor) || pcm.length < SAMPLE_RATE * 0.25) return;

    this.submittedSamples = this.ring.totalSamples;
    this.wakeBusy = true;
    const ac = this.wakeAbort = new AbortController();
    const timer = setTimeout(() => ac.abort(), 5500);

    try {
      const res = await fetch(`${this.apiBase}/api/stt?engine=${encodeURIComponent(this.wakeSttEngine)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength),
        signal: ac.signal
      });
      if (!res.ok) return;
      const out = await res.json();
      const text = String(out?.text || '').trim();
      if (!text || !this.isRunning || this.capturingCommand) return;
      const { matched, tail } = matchWakeUtterance(text);
      if (matched && this._canTriggerWake()) {
        this._beginCommandCapture(tail);
      }
    } catch {
      // Ignore abort or transient STT error during wake polling
    } finally {
      clearTimeout(timer);
      if (this.wakeAbort === ac) this.wakeAbort = null;
      this.wakeBusy = false;
    }
  }

  async _pollLiveInterim() {
    if (!this.isRunning || !this.capturingCommand || !this.heardCommandSpeech || !this.backendAvailable) return;
    if (this.interimBusy) return;
    const now = Date.now();
    if (now - this.lastInterimMs < 400) return;
    const pcm = this._getCommandPcm();
    if (pcm.length < SAMPLE_RATE * 0.4 || !hasSpeechEnergy(pcm, 0.0045)) return;

    this.lastInterimMs = now;
    this.interimBusy = true;
    try {
      const res = await fetch(`${this.apiBase}/api/stt?engine=${encodeURIComponent(this.commandSttEngine)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength)
      });
      if (!res.ok || !this.capturingCommand) return;
      const out = await res.json();
      const txt = stripWake(fixName(String(out?.text || '').trim()));
      if (txt && this.capturingCommand) {
        this.onInterim?.(txt);
      }
    } catch {} finally {
      this.interimBusy = false;
    }
  }

  async start() {
    if (this.isRunning) return;
    this.isRunning = true;
    await window.sakhi?.wake?.start?.();

    void this._warmBackendSpeech();

    const isElectron = typeof navigator !== 'undefined' && /electron/i.test(navigator.userAgent || '');
    const SpeechRecognition = isElectron ? null : (window.SpeechRecognition || window.webkitSpeechRecognition);
    if (SpeechRecognition && !this.webSpeechBroken) {
      try {
        const rec = new SpeechRecognition();
        rec.continuous = true;
        rec.interimResults = true;
        rec.lang = 'en-IN';
        rec.onresult = (e) => {
          if (this.selfSpeaking) return;
          for (let i = e.resultIndex; i < e.results.length; i++) {
            const raw = (e.results[i][0]?.transcript || '').trim();
            const { matched, tail } = matchWakeUtterance(raw);
            if (matched && this._canTriggerWake()) {
              this._beginCommandCapture(tail);
            }
          }
        };
        rec.onerror = (ev) => {
          const code = ev?.error || '';
          if (code === 'network' || code === 'service-not-allowed' || code === 'not-allowed') {
            this.webSpeechBroken = true;
            try { rec.stop(); } catch {}
            this.recognition = null;
          }
        };
        rec.onend = () => {
          if (this.isRunning && !this.webSpeechBroken) {
            registry.setTimeout(() => { try { rec.start(); } catch {} }, 500);
          }
        };
        rec.start();
        this.recognition = rec;
      } catch {
        this.webSpeechBroken = true;
      }
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: SAMPLE_RATE,
          noiseSuppression: true,
          echoCancellation: true,
          autoGainControl: true
        },
        video: false
      });
      if (!this.isRunning) {
        stream.getTracks().forEach(t => t.stop());
        return;
      }
      this.mediaStream = stream;
      const ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: SAMPLE_RATE });
      try { await ctx.resume(); } catch {}
      this._resumeHandler = () => {
        if (ctx.state === 'suspended') {
          ctx.resume().catch(() => {});
        }
      };
      window.addEventListener('pointerdown', this._resumeHandler, { passive: true });
      window.addEventListener('keydown', this._resumeHandler, { passive: true });

      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.65;
      const freqBins = new Uint8Array(analyser.frequencyBinCount);
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;

      const handleAudioSamples = (input) => {
        if (!this.isRunning) return;
        const pcm16k = downsampleTo16k(input, ctx.sampleRate);
        this.ring.push(pcm16k);

        let sq = 0;
        let zc = 0;
        for (let i = 0; i < pcm16k.length; i++) {
          sq += pcm16k[i] * pcm16k[i];
          if (i > 0 && ((pcm16k[i] >= 0) !== (pcm16k[i - 1] >= 0))) zc++;
        }
        const rms = Math.sqrt(sq / Math.max(1, pcm16k.length));

        const attackRelease = rms > this.smoothedRms ? 0.45 : 0.12;
        this.smoothedRms += (rms - this.smoothedRms) * attackRelease;
        if (rms < this.noiseFloor * 1.6) {
          this.noiseFloor = this.noiseFloor * 0.97 + rms * 0.03;
        }

        const norm = Math.min(1, Math.max(0, (this.smoothedRms - this.noiseFloor) * 9.5));

        analyser.getByteFrequencyData(freqBins);
        const nBins = freqBins.length;
        const b1 = Math.max(1, Math.floor(nBins * 0.12));
        const b2 = Math.max(b1 + 1, Math.floor(nBins * 0.42));
        let sumLow = 0, sumMid = 0, sumHigh = 0, peakIdx = 1, peakVal = 0;
        for (let i = 0; i < nBins; i++) {
          const val = freqBins[i] / 255;
          if (val > peakVal && i > 0) { peakVal = val; peakIdx = i; }
          if (i < b1) sumLow += val;
          else if (i < b2) sumMid += val;
          else sumHigh += val;
        }
        const low = Math.min(1, (sumLow / b1) * 1.45);
        const mid = Math.min(1, (sumMid / Math.max(1, b2 - b1)) * 1.6);
        const high = Math.min(1, (sumHigh / Math.max(1, nBins - b2)) * 2.1);
        const zcPitch = Math.min(1, Math.max(0, (zc / Math.max(1, pcm16k.length)) * 8.0));
        const binPitch = Math.min(1, peakIdx / Math.max(1, b2));
        const pitch = Math.min(1, Math.max(0.08, zcPitch * 0.45 + binPitch * 0.55));

        const metrics = { rms: norm, low, mid, high, pitch };
        this.onLevel?.(metrics);
        window.__sakhiSetAudioMetrics?.(metrics);
        window.__sakhiSetAudioLevel?.(norm);

        if (this.capturingCommand) {
          this.commandChunks.push(pcm16k);
          const frameMs = (pcm16k.length / SAMPLE_RATE) * 1000;
          const vadFrame = this.vad.push(pcm16k, frameMs);
          const now = Date.now();
          if (vadFrame.speech) {
            this.heardCommandSpeech = true;
            this.lastSpeechMs = now;
          }
          const elapsed = now - this.commandStartMs;
          const silenceElapsed = now - this.lastSpeechMs;

          // Finish briskly after speech ends so voice turn latency stays snappy
          const waitBeforeStartMs = this.wakeTail ? 600 : 3800;
          if (elapsed >= 12000) {
            this._finishCommandCapture();
          } else if (this.heardCommandSpeech && !this.vad.active && silenceElapsed >= 450) {
            this._finishCommandCapture();
          } else if (!this.heardCommandSpeech && elapsed >= waitBeforeStartMs) {
            this._finishCommandCapture();
          } else if (this.heardCommandSpeech) {
            void this._pollLiveInterim();
          }
        }
      };

      let node = null;
      if (ctx.audioWorklet) {
        try {
          await ctx.audioWorklet.addModule(new URL('../voice/pcm-worklet.js', import.meta.url).href);
          if (!this.isRunning) {
            stream.getTracks().forEach(t => t.stop());
            try { await ctx.close(); } catch {}
            return;
          }
          node = new AudioWorkletNode(ctx, 'sakhi-capture');
          node.port.onmessage = (ev) => {
            if (ev?.data) handleAudioSamples(ev.data);
          };
        } catch {
          node = null;
        }
      }
      if (!node) {
        const proc = ctx.createScriptProcessor(1024, 1, 1);
        proc.onaudioprocess = (ev) => handleAudioSamples(ev.inputBuffer.getChannelData(0));
        node = proc;
      }

      src.connect(analyser);
      analyser.connect(node);
      node.connect(silentGain);
      silentGain.connect(ctx.destination);
      this.audioContext = ctx;
      this.processorNode = node;

      this.wakeTimer = registry.setInterval(() => {
        if (!this.backendAvailable && Date.now() - this.lastWarmAttemptMs >= 1500) {
          void this._warmBackendSpeech();
        }
        void this._pollWakeSpotter();
      }, 180);
    } catch {}
  }

  stop() {
    this.isRunning = false;
    this.capturingCommand = false;
    this.heardCommandSpeech = false;
    this.fromWake = false;
    this.wakeTail = '';
    this._duckAudioIfNeeded(false);
    window.sakhi?.wake?.stop?.();
    if (this.wakeTimer) {
      registry.clearInterval(this.wakeTimer);
      this.wakeTimer = null;
    }
    try { this.wakeAbort?.abort(); } catch {}
    this.wakeAbort = null;
    if (this._resumeHandler) {
      window.removeEventListener('pointerdown', this._resumeHandler);
      window.removeEventListener('keydown', this._resumeHandler);
      this._resumeHandler = null;
    }
    if (this.recognition) {
      try { this.recognition.stop(); } catch {}
      this.recognition = null;
    }
    if (this.processorNode) {
      try { this.processorNode.disconnect(); } catch {}
      this.processorNode = null;
    }
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach(t => t.stop());
      this.mediaStream = null;
    }
    if (this.audioContext) {
      try { this.audioContext.close(); } catch {}
      this.audioContext = null;
    }
  }
}

export function detectWakePhrase(text) {
  return matchWakeUtterance(text).matched;
}
