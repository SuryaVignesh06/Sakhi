import { KokoroTTS, TextSplitterStream } from 'kokoro-js';
import wakeReplies from './wakeReplies.json' with { type: 'json' };

/**
 * Kokoro-82M speech synthesis, in-process.
 *
 * Runs the ONNX weights through onnxruntime-node rather than shelling out to
 * Python, so there is no sidecar to supervise and no second runtime to
 * install. The same engine serves online and offline mode — TTS never needed
 * the network, so there was never a reason to have two of them.
 *
 * The model is ~80–160MB depending on quantisation and is fetched from the
 * Hugging Face cache on first use. That download is the one slow moment;
 * `warm()` exists so it happens before a user is waiting on speech.
 */

const MODEL = process.env.KOKORO_MODEL ?? 'onnx-community/Kokoro-82M-v1.0-ONNX';

/**
 * fp32, and deliberately not q8.
 *
 * q8 looks like the obvious choice for a CPU — smaller weights, integer maths
 * — and it is the one configuration here that is *slow*. Measured on this
 * stack, one sentence:
 *
 *     q8    2829ms   1.4x real time
 *     fp32   880ms   4.4x real time      ← 3.2x faster than q8
 *     q4     864ms   4.5x real time
 *     fp16   920ms   4.2x real time
 *
 * The quantised graph falls back to reference kernels for Kokoro's transposed
 * convolutions, while fp32 runs on the tuned MLAS paths; the dequantise cost
 * is never won back. At 1.4x real time synthesis cannot keep ahead of playback
 * once a reply runs to several sentences, which is what made speech stutter.
 *
 * fp32 also loads in about a second once cached, so nothing is paid for it at
 * startup. q4 is the same speed and a smaller download if disk matters more
 * than fidelity; set KOKORO_DTYPE=q4. Do not set q8.
 */
const DTYPE = (process.env.KOKORO_DTYPE ?? 'fp32') as 'fp32' | 'fp16' | 'q8' | 'q4';

/**
 * Long replies are the slow case: synthesis time scales with text, so a
 * paragraph takes several seconds before ANY audio plays. Speaking only the
 * opening sentences keeps the response immediate — the full text is on screen
 * regardless, and a voice assistant reading four paragraphs aloud is not what
 * anyone wants anyway.
 */
const SPEAK_LIMIT = Number(process.env.KOKORO_SPEAK_LIMIT ?? 320);

function trimForSpeech(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= SPEAK_LIMIT) return clean;
  // Cut at the last sentence end inside the budget, so it never stops mid-word.
  const head = clean.slice(0, SPEAK_LIMIT);
  const cut = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '));
  return cut > 80 ? head.slice(0, cut + 1) : head + '…';
}

export const DEFAULT_VOICE = process.env.KOKORO_VOICE ?? 'af_heart';
export const DEFAULT_SPEED = Number(process.env.KOKORO_SPEED ?? 1.15);

let loading: Promise<KokoroTTS> | null = null;
const wakeAudio = new Map<string, SpeechChunk>();
let warmingReplies: Promise<void> | undefined;

function warmWakeReplies(tts: KokoroTTS): Promise<void> {
  return warmingReplies ??= (async () => {
    for (const text of ['Yes?', 'Yes? How can I help?', ...wakeReplies]) {
      const audio = await tts.generate(text, { voice: DEFAULT_VOICE as any, speed: DEFAULT_SPEED });
      wakeAudio.set(`${text}::${DEFAULT_SPEED.toFixed(2)}`, { index: 0, text, pcm: audio.audio, sampleRate: audio.sampling_rate });
    }
  })().catch(() => { warmingReplies = undefined; });
}

/**
 * One shared instance, loaded at most once.
 *
 * The promise itself is cached, not just the result — two requests arriving
 * during the first load must await the same download rather than starting a
 * second one.
 */
function engine(): Promise<KokoroTTS> {
  if (!loading) {
    loading = KokoroTTS.from_pretrained(MODEL, { dtype: DTYPE, device: 'cpu' }).catch((e) => {
      // Let the next call retry instead of caching a permanent failure.
      loading = null;
      throw e;
    });
  }
  return loading;
}

export const ttsReady = () => loading !== null;

/**
 * Which precision is actually loaded.
 *
 * Reported because the difference between fp32 and q8 here is a factor of
 * three in synthesis speed, and there is otherwise no way to tell from
 * outside the process which one a running server picked up.
 */
export const ttsDtype = () => DTYPE;

/** Load the weights ahead of first use. Never throws. */
export async function warmTts(): Promise<boolean> {
  try {
    const tts = await engine();
    await warmWakeReplies(tts);
    return true;
  } catch {
    return false;
  }
}

export interface SpeakOptions {
  voice?: string;
  /** 1 is natural pace; the model accepts a multiplier either side of it. */
  speed?: number;
}

export function resolveVoice(tts: KokoroTTS, requested?: string): string {
  const voiceMap = (tts as any).voices as Record<string, unknown> | undefined;
  const candidate = typeof requested === 'string' ? requested.trim() : '';
  if (candidate && (!voiceMap || Object.prototype.hasOwnProperty.call(voiceMap, candidate))) {
    return candidate;
  }
  return DEFAULT_VOICE;
}

/** Synthesises `text` and returns a WAV buffer. */
export async function speak(text: string, opts: SpeakOptions = {}): Promise<Buffer> {
  const tts = await engine();
  const voice = resolveVoice(tts, opts.voice);
  const audio = await tts.generate(trimForSpeech(text), {
    voice: voice as any,
    speed: opts.speed ?? 1,
  });
  return Buffer.from(audio.toWav());
}

/* ─── STREAMING SYNTHESIS ─────────────────────────────────────────────
   The whole-buffer `speak` above has to finish the LAST sentence before the
   FIRST one can be heard: synthesis time scales with text, so a four-sentence
   answer is several seconds of silence and then a wall of speech. That is the
   single largest source of perceived latency in a voice turn.

   Kokoro can emit sentence by sentence. Streaming those out as they are
   produced means audio starts after the first sentence — roughly a fixed
   ~200-400ms regardless of how long the answer turns out to be — and the rest
   arrives while the earlier part is still playing.

   `trimForSpeech`'s 320-character cap does not apply here. It existed to stop
   a long answer costing a long silence; streaming removes that cost, and the
   caller can now cut playback off mid-sentence, so truncating the text before
   it is ever spoken would be discarding an answer for no gain. */

/** The generous ceiling that stops a runaway generation reading for minutes. */
const STREAM_LIMIT = Number(process.env.KOKORO_STREAM_LIMIT ?? 4000);

export interface SpeechChunk {
  index: number;
  /** The sentence this audio says, for captions. */
  text: string;
  /** Mono float samples at `sampleRate`. */
  pcm: Float32Array;
  sampleRate: number;
}

/**
 * Synthesise `text` one sentence at a time.
 *
 * Yields as soon as each sentence is ready rather than accumulating. Aborting
 * the signal stops the generator at the next sentence boundary — in-flight
 * ONNX work cannot be cancelled mid-inference, but a sentence is short enough
 * that the difference is not audible.
 */
export async function* speakStream(
  text: string,
  opts: SpeakOptions = {},
  signal?: AbortSignal
): AsyncGenerator<SpeechChunk> {
  const clean = text.replace(/\s+/g, ' ').trim().slice(0, STREAM_LIMIT);
  if (!clean) return;

  const cached = (opts.voice ?? DEFAULT_VOICE) === DEFAULT_VOICE && (opts.speed ?? 1) === 1 ? wakeAudio.get(clean) : undefined;
  if (cached) { if (!signal?.aborted) yield cached; return; }

  const tts = await engine();
  if (signal?.aborted) return;

  const voice = resolveVoice(tts, opts.voice);
  const speed = typeof opts.speed === 'number' && Number.isFinite(opts.speed) ? Math.max(0.7, Math.min(1.6, opts.speed)) : DEFAULT_SPEED;
  const cachedByVoice = voice === DEFAULT_VOICE ? wakeAudio.get(`${clean}::${DEFAULT_SPEED.toFixed(2)}`) : undefined;
  if (cachedByVoice && Math.abs(speed - DEFAULT_SPEED) <= 0.08) { if (!signal?.aborted) yield cachedByVoice; return; }

  /* Push-then-close rather than passing the string directly: the splitter is
     the same one `stream()` would build internally, and holding it here keeps
     the door open for feeding it incrementally later. */
  const splitter = new TextSplitterStream();
  splitter.push(clean);
  splitter.close();

  let index = 0;
  for await (const piece of tts.stream(splitter, {
    voice: voice as any,
    speed,
  })) {
    if (signal?.aborted) return;
    yield {
      index: index++,
      text: piece.text,
      pcm: piece.audio.audio,
      sampleRate: piece.audio.sampling_rate,
    };
  }
}

/**
 * Float samples to little-endian 16-bit PCM.
 *
 * Halves the bytes on the wire against float32 and costs nothing audible —
 * speech has nowhere near 96dB of dynamic range. Clamping before scaling
 * matters: values outside [-1, 1] wrap to the opposite sign and click.
 */
export function toInt16(pcm: Float32Array): Buffer {
  const out = Buffer.alloc(pcm.length * 2);
  for (let i = 0; i < pcm.length; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    out.writeInt16LE(Math.round(s * 32767), i * 2);
  }
  return out;
}

/** Voice ids this build can speak with, for the settings UI. */
export async function voices(): Promise<string[]> {
  try {
    const tts = await engine();
    return Object.keys((tts as any).voices ?? {});
  } catch {
    return [];
  }
}
