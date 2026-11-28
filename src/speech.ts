import { API_BASE } from './api';

/**
 * Speech in and out, against the backend's ONNX engines.
 *
 * The wire format is deliberately dumb: 16 kHz mono float PCM, raw, no
 * container. The Web Audio graph already holds samples in exactly that shape,
 * so nothing has to encode on the way out or decode on the way in — which is
 * what keeps ffmpeg out of the server.
 */

export const SAMPLE_RATE = 16_000;

/**
 * `online` asks the backend for the best recogniser it has a key for —
 * Parakeet, else Gemini, else the local model. The client deliberately does
 * not choose between them: naming `parakeet` on a machine with no NVIDIA key
 * is what made every utterance fall back to the small local model in silence.
 */
export type SttEngine = 'moonshine' | 'parakeet' | 'gemini' | 'deepgram' | 'online';

export interface Transcript {
  text: string;
  engine: SttEngine;
  /** Set when the online engine failed and Moonshine answered instead. */
  fellBack?: string;
  /**
   * With Owner-only voice on: the backend's handle for what it concluded
   * about who was speaking. Sent back with the request; it is an id, not a
   * verdict — the verdict stays on the server.
   */
  utteranceId?: string;
  /** A hint for the island's label only. Nothing that decides reads it. */
  speaker?: 'owner' | 'unverified';
}

/**
 * The last spoken request, as the backend identified it.
 *
 * The voice call transcribes an utterance and, a few steps later, sends it
 * as a request (or as the answer to an approval card). Rather than thread the
 * id through every callback in between, it is parked here for the moment it
 * takes, and taken — once — by whoever sends those words.
 */
let lastUtterance: { id: string; text: string; at: number } | null = null;
export function takeUtterance(): { utteranceId?: string; said?: string } {
  const u = lastUtterance;
  lastUtterance = null;
  return u && Date.now() - u.at < 80_000 ? { utteranceId: u.id, said: u.text } : {};
}

/* ─── RECORDING ───────────────────────────────────────────────────── */

/**
 * Captures microphone audio as 16 kHz mono float PCM.
 *
 * An OfflineAudioContext would be the tidy way to resample, but it cannot run
 * on a live stream. Instead the graph is opened AT 16 kHz — browsers resample
 * the device input to the context rate for us, in native code, which is both
 * correct and free.
 */
export class PcmRecorder {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private chunks: Float32Array[] = [];
  private generation = 0;
  private captured = 0;
  get totalSamples(): number { return this.captured; }

  async start(): Promise<void> {
    const generation = ++this.generation;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    if (generation !== this.generation) {
      stream.getTracks().forEach(track => track.stop());
      throw new DOMException('Microphone start cancelled', 'AbortError');
    }
    this.stream = stream;
    const ctx = this.ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
    try {
      await ctx.resume();
      await ctx.audioWorklet.addModule(new URL('./voice/pcm-worklet.js', import.meta.url).href);
      if (generation !== this.generation) throw new DOMException('Microphone start cancelled', 'AbortError');
      const node = this.node = new AudioWorkletNode(ctx, 'sakhi-capture');
      node.port.onmessage = ({ data }) => {
        if (generation === this.generation) { this.chunks.push(data); this.captured += data.length; }
      };
      ctx.createMediaStreamSource(stream).connect(node);
      const mute = ctx.createGain();
      mute.gain.value = 0;
      node.connect(mute);
      mute.connect(ctx.destination);
    } catch (error) {
      if (generation === this.generation) this.stop();
      throw error;
    }
  }

  /** Samples buffered right now. Cheap — no copy. */
  get length(): number {
    let n = 0;
    for (const c of this.chunks) n += c.length;
    return n;
  }

  /**
   * The most recent `n` samples.
   *
   * The VAD reads a frame every few tens of milliseconds; doing that with
   * `peek()` would copy the entire utterance each time, so a 30-second turn
   * would spend most of its CPU memcpy-ing audio it had already looked at.
   * This walks back from the end and copies only the frame.
   */
  tail(n: number): Float32Array {
    if (n <= 0) return new Float32Array(0);
    const out = new Float32Array(Math.min(n, this.length));
    let at = out.length;
    for (let i = this.chunks.length - 1; i >= 0 && at > 0; i--) {
      const c = this.chunks[i];
      const take = Math.min(at, c.length);
      out.set(c.subarray(c.length - take), at - take);
      at -= take;
    }
    return out;
  }

  /** Everything captured so far, without stopping. */
  peek(): Float32Array {
    const total = this.chunks.reduce((n, c) => n + c.length, 0);
    const out = new Float32Array(total);
    let at = 0;
    for (const c of this.chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }

  /** Hands back everything captured and clears the buffer. */
  drain(): Float32Array {
    const out = this.peek();
    this.chunks = [];
    return out;
  }

  /**
   * Drop everything except the most recent `keep` samples.
   *
   * Lets a sliding-window consumer bound memory while still leaving the
   * overlap in place for the next pass — `drain` would throw away the very
   * audio that makes overlapping windows work.
   */
  trimTo(keep: number): void {
    if (this.length > keep) this.chunks = [this.tail(keep)];
  }

  stop(): Float32Array {
    ++this.generation;
    const out = this.peek();
    if (this.node) this.node.port.onmessage = null;
    this.node?.disconnect();
    this.node = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.chunks = [];
    return out;
  }

  get active() {
    return this.ctx !== null;
  }
}

/* ─── HANDING THE MICROPHONE OVER ─────────────────────────────────── */

/**
 * The wake word's live recorder, passed to the call that the wake word opens.
 *
 * "Hey Sakhi, open YouTube" is one breath. Stopping the wake word's
 * microphone and opening a new one for the call lost the words said in
 * between — the request — so the user had to say it twice. Instead the
 * recorder that heard the name keeps running, its buffer (the name and
 * whatever followed) intact, and the call adopts it.
 */
export interface MicHandoff {
  rec: PcmRecorder;
  /** What the wake word heard after the name, if anything ("open"). */
  rest: string;
}
let handed: MicHandoff | null = null;

export function handOffMic(h: MicHandoff): void {
  if (handed && handed.rec !== h.rec) handed.rec.stop();
  handed = h;
  /* Nobody took it (the call did not open): do not leave the mic on. */
  window.setTimeout(() => {
    if (handed === h) { h.rec.stop(); handed = null; }
  }, 4000);
}

export function takeHandedMic(): MicHandoff | null {
  const h = handed;
  handed = null;
  return h && h.rec.active ? h : null;
}

/* ─── RECOGNITION ─────────────────────────────────────────────────── */

/**
 * Rough loudness gate: silence is not worth a round trip to a model.
 *
 * Measured on the LOUDEST tenth of a second rather than on the mean. A mean
 * over the whole buffer is dragged down by the pre-roll and by the pauses
 * between words, so a short phrase inside a few seconds of quiet scored under
 * the threshold and was thrown away — which is what stopped live partials from
 * ever appearing for anyone who does not shout.
 */
export function hasSpeech(pcm: Float32Array): boolean {
  if (!pcm.length) return false;
  const win = Math.min(pcm.length, Math.round(SAMPLE_RATE * 0.1));
  let peak = 0;
  for (let start = 0; start + win <= pcm.length; start += win) {
    let sum = 0;
    for (let i = start; i < start + win; i++) sum += pcm[i] * pcm[i];
    const rms = Math.sqrt(sum / win);
    if (rms > peak) peak = rms;
  }
  return peak > 0.008;
}

export async function transcribe(
  pcm: Float32Array,
  engine: SttEngine,
  signal?: AbortSignal,
  /** `speaker`: this is a request about to be sent — ask the backend whose voice it is. */
  opts?: { speaker?: boolean }
): Promise<Transcript | null> {
  if (pcm.length < SAMPLE_RATE * 0.25 || !hasSpeech(pcm)) return null;

  const r = await fetch(`${API_BASE}/api/stt?engine=${engine}${opts?.speaker ? '&speaker=1' : ''}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    // A copy, because the view may not span its whole backing buffer.
    body: pcm.slice().buffer,
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000),
  });

  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error ?? `Transcription failed (${r.status}).`);
  }
  const out = (await r.json()) as Transcript;
  if (opts?.speaker) lastUtterance = out.utteranceId ? { id: out.utteranceId, text: out.text ?? '', at: Date.now() } : null;
  return out;
}

/* ─── SYNTHESIS ───────────────────────────────────────────────────── */

let current: HTMLAudioElement | null = null;
/* ─── What is being read aloud, for the transcript player ──────────── */

export interface SpeechSnapshot {
  /** The words being read. Empty when nothing is. */
  text: string;
  /** The playing audio once synthesis is done: seekable, pausable. */
  el: HTMLAudioElement | null;
  /** Synthesis is still running. */
  loading: boolean;
  /** Char index in text being spoken right now. */
  charIndex?: number;
  /** Word index in text being spoken right now. */
  wordIndex?: number;
}
let snapshot: SpeechSnapshot = { text: '', el: null, loading: false };
const speechListeners = new Set<(s: SpeechSnapshot) => void>();
function publishSpeech(next: SpeechSnapshot) {
  snapshot = next;
  speechListeners.forEach((fn) => { try { fn(next); } catch { /* a listener's problem */ } });
}
export const currentSpeech = () => snapshot;
export function onSpeech(fn: (s: SpeechSnapshot) => void): () => void {
  speechListeners.add(fn);
  return () => { speechListeners.delete(fn); };
}

let synthesis: AbortController | null = null;
let speechGeneration = 0;
let finishSpeech: (() => void) | null = null;

// Pre-warm voices
if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  window.speechSynthesis.onvoiceschanged = () => {
    try { window.speechSynthesis.getVoices(); } catch {}
  };
  try { window.speechSynthesis.getVoices(); } catch {}
}

/** Stops whatever is being spoken right now. */
export function stopSpeaking() {
  ++speechGeneration;
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try { window.speechSynthesis.cancel(); } catch {}
  }
  synthesis?.abort();
  synthesis = null;
  if (current) {
    current.pause();
    URL.revokeObjectURL(current.src);
    current = null;
  }
  finishSpeech?.();
  finishSpeech = null;
  if (snapshot.text || snapshot.el || snapshot.loading) {
    publishSpeech({ text: '', el: null, loading: false, charIndex: -1, wordIndex: -1 });
  }
}

/**
 * Speaks `text` instantly.
 * Uses window.speechSynthesis for zero-latency instant playback and word-level
 * tracking, falling back to Kokoro TTS on backend if speech API is unavailable.
 */
export async function speak(
  text: string,
  opts: {
    voice?: string;
    speed?: number;
    onProgress?: (info: { charIndex: number; wordIndex: number }) => void;
  } = {}
): Promise<void> {
  stopSpeaking();
  if (!text.trim()) return;
  const generation = ++speechGeneration;

  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    return new Promise<void>((resolve) => {
      const plain = text
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/^\s{0,3}#{1,6}\s+/gm, '')
        .replace(/^\s*[-*+]\s+/gm, '')
        .replace(/^\s*>\s?/gm, '')
        .replace(/(\*\*|__|\*|_|~~|`)/g, '')
        .replace(/\s+/g, ' ')
        .trim();

      if (!plain) { resolve(); return; }

      const utterance = new SpeechSynthesisUtterance(plain);
      utterance.rate = opts.speed || 1.0;

      const voices = window.speechSynthesis.getVoices();
      const preferred = voices.find(v => (v.lang.startsWith('en') || v.lang.startsWith('EN')) && 
        (v.name.includes('Natural') || v.name.includes('Online') || v.name.includes('Neural') || v.name.includes('Guy') || v.name.includes('Jenny') || v.name.includes('Aria') || v.name.includes('David') || v.name.includes('Zira')))
        || voices.find(v => v.lang.startsWith('en'))
        || voices[0];
      if (preferred) utterance.voice = preferred;

      const words = plain.split(/\s+/).filter(Boolean);
      let wordIdx = 0;
      let cadenceTimer: number | null = null;

      publishSpeech({ text, el: null, loading: false, charIndex: 0, wordIndex: 0 });
      opts.onProgress?.({ charIndex: 0, wordIndex: 0 });

      utterance.onboundary = (e) => {
        if (generation !== speechGeneration) return;
        const char = e.charIndex;
        let sum = 0;
        let w = 0;
        for (let i = 0; i < words.length; i++) {
          sum += words[i].length + 1;
          if (char < sum) { w = i; break; }
        }
        wordIdx = w;
        opts.onProgress?.({ charIndex: char, wordIndex: w });
        publishSpeech({ text, el: null, loading: false, charIndex: char, wordIndex: w });
      };

      // Fallback cadence timer if onboundary is not fired by the OS synthesizer
      const wpm = 160 * (opts.speed || 1.0);
      const intervalMs = Math.round((60 / wpm) * 1000);
      let estWord = 0;
      cadenceTimer = window.setInterval(() => {
        if (generation !== speechGeneration) {
          if (cadenceTimer) clearInterval(cadenceTimer);
          return;
        }
        if (estWord < words.length - 1) {
          estWord++;
          if (wordIdx === 0 || estWord > wordIdx) {
            wordIdx = estWord;
            opts.onProgress?.({ charIndex: -1, wordIndex: estWord });
            publishSpeech({ text, el: null, loading: false, charIndex: -1, wordIndex: estWord });
          }
        }
      }, intervalMs);

      const done = () => {
        if (cadenceTimer) clearInterval(cadenceTimer);
        if (generation === speechGeneration) {
          publishSpeech({ text: '', el: null, loading: false, charIndex: -1, wordIndex: -1 });
        }
        resolve();
      };

      finishSpeech = done;
      utterance.onend = done;
      utterance.onerror = done;

      window.speechSynthesis.speak(utterance);
    });
  }

  // Fallback to backend Kokoro if window.speechSynthesis does not exist
  const controller = synthesis = new AbortController();
  publishSpeech({ text, el: null, loading: true });

  const r = await fetch(`${API_BASE}/api/tts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, ...opts }),
    signal: controller.signal,
  });
  if (generation !== speechGeneration) return;
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error ?? `Speech synthesis failed (${r.status}).`);
  }

  const blob = await r.blob();
  if (generation !== speechGeneration) return;
  const url = URL.createObjectURL(blob);
  const el = new Audio(url);
  current = el;
  publishSpeech({ text, el, loading: false });

  await new Promise<void>((resolve) => {
    const done = () => {
      if (current === el) {
        URL.revokeObjectURL(url);
        current = null;
      }
      if (finishSpeech === done) finishSpeech = null;
      if (snapshot.el === el) publishSpeech({ text: '', el: null, loading: false });
      resolve();
    };
    finishSpeech = done;
    el.onended = done;
    el.onerror = done;
    void el.play().catch(done);
  });
}

/* ─── STATUS / WARM-UP ────────────────────────────────────────────── */

export interface SpeechStatus {
  tts: { engine: string; loaded: boolean; voices: string[] };
  stt: {
    offline: { engine: string; loaded: boolean };
    online: { engine: string; configured: boolean };
  };
}

export async function speechStatus(): Promise<SpeechStatus | null> {
  try {
    const r = await fetch(`${API_BASE}/api/speech/status`, { signal: AbortSignal.timeout(3000) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

/** Pull the weights into memory before anyone is waiting on them. */
export async function preloadSpeech(): Promise<void> {
  try {
    await fetch(`${API_BASE}/api/speech/preload`, { method: 'POST' });
  } catch {
    /* Backend down — the first utterance will just be slower. */
  }
}
