import { pipeline } from '@huggingface/transformers';

/**
 * Speech recognition, in two engines.
 *
 *   offline — Moonshine, ONNX in this process. Small, fast on CPU, no network.
 *   online  — Parakeet TDT 0.6B, through NVIDIA's hosted ASR endpoint.
 *
 * A note on why the online path is remote: transformers.js ships
 * `ParakeetForCTC`, and Parakeet *TDT* uses a Token-and-Duration Transducer
 * decoder, which it does not implement. The TDT weights therefore cannot run
 * locally through this stack — the hosted endpoint is the only way to get the
 * model that was actually asked for. If offline Parakeet matters more than
 * TDT specifically, the CTC variant would run here alongside Moonshine.
 *
 * Both engines take the same input: 16 kHz mono float PCM. The client
 * resamples before sending, so the server needs no audio codec at all.
 */

export const SAMPLE_RATE = 16_000;

export type SttEngine = 'moonshine' | 'parakeet' | 'gemini' | 'deepgram';

/* ─── OFFLINE: MOONSHINE ──────────────────────────────────────────── */

const MOONSHINE_MODEL = process.env.MOONSHINE_MODEL ?? 'onnx-community/moonshine-base-ONNX';

let moonshine: Promise<any> | null = null;

function moonshineEngine(): Promise<any> {
  if (!moonshine) {
    moonshine = pipeline('automatic-speech-recognition', MOONSHINE_MODEL, {
      dtype: (process.env.MOONSHINE_DTYPE ?? 'q8') as any,
      device: 'cpu',
    }).catch((e) => {
      moonshine = null;
      throw e;
    });
  }
  return moonshine;
}

async function transcribeMoonshine(pcm: Float32Array): Promise<string> {
  const asr = await moonshineEngine();
  const out = await asr(pcm);
  return String(Array.isArray(out) ? out[0]?.text ?? '' : out?.text ?? '').trim();
}

/* ─── ONLINE: PARAKEET TDT 0.6B ───────────────────────────────────── */

const NVIDIA_ASR_URL =
  process.env.NVIDIA_ASR_URL ??
  'https://integrate.api.nvidia.com/v1/audio/transcriptions';

const PARAKEET_MODEL = process.env.PARAKEET_MODEL ?? 'nvidia/parakeet-tdt-0.6b-v2';

/** Minimal WAV container so the endpoint gets a file it can read. */
function toWav(pcm: Float32Array, rate = SAMPLE_RATE): Buffer {
  const header = Buffer.alloc(44);
  const bytes = pcm.length * 2;

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + bytes, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);       // PCM chunk size
  header.writeUInt16LE(1, 20);        // format: PCM
  header.writeUInt16LE(1, 22);        // channels: mono
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32);        // block align
  header.writeUInt16LE(16, 34);       // bits per sample
  header.write('data', 36);
  header.writeUInt32LE(bytes, 40);

  const body = Buffer.alloc(bytes);
  for (let i = 0; i < pcm.length; i++) {
    // Clamp before scaling: values outside [-1, 1] wrap and produce clicks.
    const s = Math.max(-1, Math.min(1, pcm[i]));
    body.writeInt16LE(Math.round(s * 32767), i * 2);
  }
  return Buffer.concat([header, body]);
}

async function transcribeParakeet(pcm: Float32Array, signal?: AbortSignal): Promise<string> {
  const key = process.env.NVIDIA_API_KEY;
  if (!key) {
    throw new Error(
      'Online speech recognition needs NVIDIA_API_KEY. Set it, or switch to offline mode to use Moonshine.'
    );
  }

  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(toWav(pcm))], { type: 'audio/wav' }), 'audio.wav');
  form.append('model', PARAKEET_MODEL);
  form.append('language', 'en');

  const r = await fetch(NVIDIA_ASR_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}` },
    body: form,
    signal,
  });

  if (!r.ok) {
    throw new Error(`Parakeet returned ${r.status}: ${await r.text().catch(() => '')}`.trim());
  }

  const j: any = await r.json();
  return String(j.text ?? j.transcript ?? '').trim();
}

/* ─── ONLINE: GEMINI ──────────────────────────────────────────────────
   Parakeet needs an NVIDIA key most people do not have, and without one every
   utterance silently fell back to Moonshine base — a small model that hears
   "Sakhi" as "key" and drops the ends of sentences. Gemini already holds a key
   in this app for chat, transcribes far better than Moonshine, and needs no
   extra setup, so it is the online engine when it is configured. */

const GEMINI_ROOT = 'https://generativelanguage.googleapis.com/v1beta';
const GEMINI_STT_MODEL = process.env.GEMINI_STT_MODEL ?? 'gemini-2.5-flash';

/**
 * Transcribe with Gemini.
 *
 * The prompt matters: asked to "transcribe", the model reliably adds a preamble
 * or offers to help. It is told to return the words alone and nothing else, and
 * to return an empty string rather than inventing content for silence — a
 * hallucinated sentence is worse than a missed one, because it gets ACTED ON.
 */
async function transcribeGemini(
  pcm: Float32Array,
  getGeminiKey: () => string | undefined,
  signal?: AbortSignal
): Promise<string> {
  const key = getGeminiKey();
  if (!key) throw new Error('Gemini is not configured.');

  const wav = toWav(pcm);
  const res = await fetch(
    `${GEMINI_ROOT}/models/${encodeURIComponent(GEMINI_STT_MODEL)}:generateContent?key=${encodeURIComponent(key)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              {
                text:
                  'Transcribe this audio verbatim. Reply with the spoken words only — ' +
                  'no quotes, no preamble, no commentary, no translation. ' +
                  'The speaker may say the name "Sakhi". ' +
                  'If there is no intelligible speech, reply with nothing at all.',
              },
              { inline_data: { mime_type: 'audio/wav', data: wav.toString('base64') } },
            ],
          },
        ],
        /* Deterministic: this is transcription, not writing. */
        generationConfig: { temperature: 0, maxOutputTokens: 512 },
      }),
    }
  );

  if (!res.ok) {
    throw new Error(`Gemini transcription returned ${res.status}: ${await res.text().catch(() => '')}`.trim());
  }

  const j: any = await res.json();
  const text = (j.candidates?.[0]?.content?.parts ?? [])
    .map((p: any) => p.text ?? '')
    .join('')
    .trim();

  /* Models answer a silent clip with an apology rather than an empty string.
     Anything shaped like a refusal is treated as "nothing was said". */
  if (/^(i (?:am|'m) sorry|i cannot|i can't|there is no|no (?:audible|intelligible|speech))/i.test(text)) {
    return '';
  }
  return text.replace(/^["'`]+|["'`]+$/g, '').trim();
}

/* ─── ONLINE: DEEPGRAM ────────────────────────────────────────────── */

const DEEPGRAM_API_URL = process.env.DEEPGRAM_API_URL ?? 'https://api.deepgram.com/v1/listen?model=nova-2&smart_format=true';

async function transcribeDeepgram(pcm: Float32Array, signal?: AbortSignal): Promise<string> {
  const key = process.env.DEEPGRAM_API_KEY;
  if (!key) {
    throw new Error('Deepgram needs DEEPGRAM_API_KEY.');
  }

  const wav = toWav(pcm);
  const r = await fetch(DEEPGRAM_API_URL, {
    method: 'POST',
    headers: {
      'Authorization': `Token ${key}`,
      'Content-Type': 'audio/wav',
    },
    body: new Blob([new Uint8Array(wav)], { type: 'audio/wav' }),
    signal,
  });

  if (!r.ok) {
    throw new Error(`Deepgram returned ${r.status}: ${await r.text().catch(() => '')}`.trim());
  }

  const j: any = await r.json();
  const transcript = j.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? '';
  return String(transcript).trim();
}

/* ─── ENTRY ───────────────────────────────────────────────────────── */

/**
 * Transcribe one chunk of speech.
 *
 * Falls back to Moonshine when the online engine cannot run, because a local
 * transcript is better than an error — the user still gets their words.
 */
/**
 * The key for the online engine, injected so this module never reads the
 * keystore directly — it is wired up in routes/index.ts.
 */
let geminiKey: () => string | undefined = () => process.env.GEMINI_API_KEY;
export function useGeminiKey(fn: () => string | undefined) {
  geminiKey = fn;
}

export const geminiSttReady = () => Boolean(geminiKey());
export const parakeetReady = () => Boolean(process.env.NVIDIA_API_KEY);
export const deepgramSttReady = () => Boolean(process.env.DEEPGRAM_API_KEY);

/**
 * The best engine actually available, for callers that ask for `online`.
 *
 * Parakeet first when its key exists, then Gemini, then local. Ordering is by
 * measured accuracy on this task, not by preference.
 */
export function bestOnlineEngine(): SttEngine {
  if (deepgramSttReady()) return 'deepgram';
  if (parakeetReady()) return 'parakeet';
  if (geminiSttReady()) return 'gemini';
  return 'moonshine';
}

/**
 * Transcribe one chunk of speech.
 *
 * Falls back down the chain rather than failing, because a worse transcript is
 * better than an error — the user still gets their words. Every fallback is
 * reported in `fellBack` so the UI can say which engine actually answered
 * instead of quietly pretending the requested one did.
 */
export async function transcribe(
  pcm: Float32Array,
  engine: SttEngine,
  signal?: AbortSignal
): Promise<{ text: string; engine: SttEngine; fellBack?: string }> {
  if (engine === 'deepgram') {
    try {
      return { text: await transcribeDeepgram(pcm, signal), engine: 'deepgram' };
    } catch (e) {
      const why = (e as Error).message;
      if (parakeetReady()) {
        try {
          return { text: await transcribeParakeet(pcm, signal), engine: 'parakeet', fellBack: why };
        } catch {}
      }
      if (geminiSttReady()) {
        try {
          return { text: await transcribeGemini(pcm, geminiKey, signal), engine: 'gemini', fellBack: why };
        } catch {}
      }
      return { text: await transcribeMoonshine(pcm), engine: 'moonshine', fellBack: why };
    }
  }

  if (engine === 'parakeet') {
    try {
      return { text: await transcribeParakeet(pcm, signal), engine: 'parakeet' };
    } catch (e) {
      const why = (e as Error).message;
      // Prefer the other online engine before dropping to the small local one.
      if (geminiSttReady()) {
        try {
          return { text: await transcribeGemini(pcm, geminiKey, signal), engine: 'gemini', fellBack: why };
        } catch { /* fall through to local */ }
      }
      return { text: await transcribeMoonshine(pcm), engine: 'moonshine', fellBack: why };
    }
  }

  if (engine === 'gemini') {
    try {
      return { text: await transcribeGemini(pcm, geminiKey, signal), engine: 'gemini' };
    } catch (e) {
      return {
        text: await transcribeMoonshine(pcm),
        engine: 'moonshine',
        fellBack: (e as Error).message,
      };
    }
  }

  return { text: await transcribeMoonshine(pcm), engine: 'moonshine' };
}

export const sttReady = () => moonshine !== null;

/** Load Moonshine ahead of first use. Never throws. */
export async function warmStt(): Promise<boolean> {
  try {
    await moonshineEngine();
    return true;
  } catch {
    return false;
  }
}
