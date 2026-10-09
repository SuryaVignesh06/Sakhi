import crypto from 'node:crypto';
import { fork, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { contributeStatus } from './session.js';
import { logTrust, readProtected, removeFile, writeProtected } from './vault.js';

/**
 * Voice trust: does this utterance sound like the enrolled owner?
 *
 * ── What this is ────────────────────────────────────────────────────
 * A local speaker-embedding model (sherpa-onnx) turns a few seconds of speech
 * into a vector; the owner's enrolled vector is compared with it. The answer
 * is a likelihood, used as a convenience: a match lets an ordinary spoken
 * request through without the PIN.
 *
 * ── What this is not ────────────────────────────────────────────────
 * It is not proof. Speaker embeddings like these are fooled by a good
 * recording and by a cloned voice, and nothing here detects either. So a
 * match is never accepted for a high-risk action, never changes a security
 * setting, and never stands in for the PIN (see supervisor.ts and the
 * gateway). Recognising the WORDS someone said is a different job done by a
 * different model, and is never used as a stand-in for this.
 *
 * ── What is kept ────────────────────────────────────────────────────
 * One averaged vector for the enrolled owner, sealed with DPAPI. No
 * recordings: enrollment audio and every checked utterance are dropped as
 * soon as their vector has been computed. Nothing here is sent to a model
 * provider, written to chat history, or logged beyond "matched / did not".
 * Only the person who enrolled is ever compared against — other speakers are
 * not identified, tracked or stored.
 */

const FILE = 'voice-profile.vault';
const SAMPLE_RATE = 16000;

/** At or above this the voice is taken as the owner's. */
export const MATCH_THRESHOLD = Number(process.env.SAKHI_VOICE_MATCH ?? 0.62);
/** Between this and the match threshold the answer is "can't tell" — treated exactly like "no". */
export const UNSURE_THRESHOLD = Number(process.env.SAKHI_VOICE_UNSURE ?? 0.45);
/** Less speech than this cannot be judged either way. */
const MIN_SECONDS = 1.2;
const ENROLL_MIN_SECONDS = 2.5;
export const ENROLL_SAMPLES = 3;

export interface SpeakerEngine {
  available(): { ok: boolean; reason?: string; model?: string };
  embed(pcm: Float32Array): Promise<Float32Array>;
}

/* ─── THE LOCAL MODEL ───────────────────────────────────────────────── */

const MODELS_DIR =
  process.env.SAKHI_MODELS_DIR ??
  (process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Sakhi', 'models')
    : path.join(os.homedir(), '.sakhi', 'models'));

export const SPEAKER_MODEL_DIR = path.join(MODELS_DIR, 'speaker');
/** Published by the sherpa-onnx project; ~28 MB, runs on the CPU. */
export const SPEAKER_MODEL_NAME = '3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx';
export const SPEAKER_MODEL_URL =
  `https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/${SPEAKER_MODEL_NAME}`;

export function speakerModelPath(): string | null {
  const named = process.env.SAKHI_SPEAKER_MODEL;
  if (named) return existsSync(named) ? named : null;
  try {
    const found = readdirSync(SPEAKER_MODEL_DIR).filter((f) => f.endsWith('.onnx')).sort();
    return found.length ? path.join(SPEAKER_MODEL_DIR, found.includes(SPEAKER_MODEL_NAME) ? SPEAKER_MODEL_NAME : found[0]) : null;
  } catch {
    return null;
  }
}

interface Waiting { resolve: (v: Float32Array) => void; reject: (e: Error) => void }
let worker: ChildProcess | null = null;
let workerReady: Promise<void> | null = null;
let workerModel = '';
const inflight = new Map<number, Waiting>();
let nextId = 1;

function workerScript(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const c of [
    path.join(here, '..', 'audio', 'speaker-worker.cjs'),
    path.join(here, '..', '..', 'src', 'audio', 'speaker-worker.cjs'),
  ]) if (existsSync(c)) return c;
  return path.join(here, '..', 'audio', 'speaker-worker.cjs');
}

function startWorker(model: string): Promise<void> {
  if (workerReady && workerModel === model) return workerReady;
  worker?.kill();
  workerModel = model;
  workerReady = new Promise<void>((resolve, reject) => {
    const child = fork(workerScript(), [], {
      serialization: 'advanced',
      env: { ...process.env, SPEAKER_CONFIG: JSON.stringify({ model, sampleRate: SAMPLE_RATE, numThreads: 2 }) },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    worker = child;
    child.stderr?.on('data', () => { /* sherpa logs to stderr; not ours to surface */ });
    child.on('message', (m: any) => {
      if (m?.ready) return resolve();
      if (m?.fatal) return reject(new Error(`The voice-matching model failed to load: ${m.fatal}`));
      const p = inflight.get(m?.id);
      if (!p) return;
      inflight.delete(m.id);
      if (m.error) p.reject(new Error(m.error));
      else p.resolve(m.embedding as Float32Array);
    });
    child.on('exit', (code) => {
      for (const p of inflight.values()) p.reject(new Error(`Voice matching stopped (exit ${code}).`));
      inflight.clear();
      if (worker === child) { worker = null; workerReady = null; }
      reject(new Error(`Voice matching stopped while loading (exit ${code}).`));
    });
    child.on('error', (e) => reject(e));
  });
  workerReady.catch(() => { workerReady = null; });
  return workerReady;
}

const sherpaEngine: SpeakerEngine = {
  available() {
    const model = speakerModelPath();
    return model
      ? { ok: true, model: path.basename(model) }
      : { ok: false, reason: 'The voice-matching model is not installed on this computer.' };
  },
  async embed(pcm) {
    const model = speakerModelPath();
    if (!model) throw new Error('not-installed');
    await startWorker(model);
    const id = nextId++;
    return new Promise<Float32Array>((resolve, reject) => {
      const timer = setTimeout(() => { inflight.delete(id); reject(new Error('timeout')); }, 15_000);
      inflight.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      try { worker!.send({ id, pcm }); }
      catch (e) { clearTimeout(timer); inflight.delete(id); reject(e as Error); }
    });
  },
};

let engine: SpeakerEngine = sherpaEngine;
/** For tests: a deterministic engine. `null` restores the real one. */
export function setSpeakerEngine(e: SpeakerEngine | null) { engine = e ?? sherpaEngine; }

/** One clip's speaker vector, from whichever engine is in use. For the evaluation harness (voiceEval.ts). */
export const speakerEmbedding = (pcm: Float32Array): Promise<Float32Array> => engine.embed(pcm);

/* ─── THE ENROLLED PROFILE ──────────────────────────────────────────── */

interface Profile { v: 1; dim: number; model: string; embedding: number[]; samples: number; enrolledAt: string }
const isProfile = (v: unknown): v is Profile => {
  const x = v as Profile;
  return !!x && x.v === 1 && Number.isInteger(x.dim) && x.dim > 0 && typeof x.model === 'string'
    && Array.isArray(x.embedding) && x.embedding.length === x.dim && x.embedding.every((n) => typeof n === 'number' && Number.isFinite(n))
    && Number.isInteger(x.samples) && typeof x.enrolledAt === 'string';
};

function unit(v: ArrayLike<number>): Float32Array {
  let norm = 0;
  for (let i = 0; i < v.length; i++) norm += v[i] * v[i];
  norm = Math.sqrt(norm) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / norm;
  return out;
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length || !a.length) return 0;
  const x = unit(a), y = unit(b);
  let dot = 0;
  for (let i = 0; i < x.length; i++) dot += x[i] * y[i];
  return dot;
}

export interface VoiceProfileStatus {
  /** Whether matching can run at all on this machine right now. */
  available: boolean;
  unavailableReason?: string;
  model?: string;
  enrolled: boolean;
  enrolledAt?: string;
  samples?: number;
  /** The stored profile is there and cannot be read. Treated as "cannot match". */
  storage: 'ok' | 'none' | 'unavailable';
}

export function voiceStatus(): VoiceProfileStatus {
  const a = engine.available();
  const p = readProtected(FILE, isProfile);
  return {
    available: a.ok, unavailableReason: a.ok ? undefined : a.reason, model: a.model,
    enrolled: p.state === 'ok', enrolledAt: p.state === 'ok' ? p.value.enrolledAt : undefined,
    samples: p.state === 'ok' ? p.value.samples : undefined,
    storage: p.state === 'ok' ? 'ok' : p.state === 'missing' ? 'none' : 'unavailable',
  };
}

/* ─── ENROLLMENT ───────────────────────────────────────────────────────
   Explicit and stepwise: the owner starts it (after the PIN), reads a few
   sentences, and it either becomes a profile or is thrown away. Sample
   vectors wait in memory for a few minutes at most. */

interface Enrollment { id: string; vectors: Float32Array[]; expiresAt: number }
let enrollment: Enrollment | null = null;

export class VoiceError extends Error {
  constructor(message: string, readonly code: string) { super(message); this.name = 'VoiceError'; }
}

const seconds = (pcm: Float32Array) => pcm.length / SAMPLE_RATE;

/** Rough loudness check: a recording of a quiet room is not a sample of a voice. */
function hasSpeech(pcm: Float32Array): boolean {
  let sum = 0;
  for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
  return Math.sqrt(sum / Math.max(1, pcm.length)) > 0.004;
}

export function beginEnrollment(): { enrollmentId: string; needed: number; sentences: string[] } {
  const a = engine.available();
  if (!a.ok) throw new VoiceError(a.reason ?? 'Voice matching is not available.', 'unavailable');
  enrollment = { id: crypto.randomUUID(), vectors: [], expiresAt: Date.now() + 5 * 60_000 };
  return {
    enrollmentId: enrollment.id, needed: ENROLL_SAMPLES,
    sentences: [
      'Hey Sakhi, this is my voice and I am setting it up today.',
      'Open my notes, read the latest one, and tell me what is next.',
      'The quick brown fox jumps over the lazy dog near the river bank.',
    ],
  };
}

export async function addEnrollmentSample(id: string, pcm: Float32Array): Promise<{ accepted: number; needed: number }> {
  if (!enrollment || enrollment.id !== id || enrollment.expiresAt < Date.now()) {
    enrollment = null;
    throw new VoiceError('That enrollment has ended. Start again.', 'expired');
  }
  if (seconds(pcm) < ENROLL_MIN_SECONDS || !hasSpeech(pcm)) throw new VoiceError('That was too short or too quiet. Read the whole sentence.', 'too-short');
  let v: Float32Array;
  try { v = await engine.embed(pcm); }
  catch (e) { throw new VoiceError(`That sample could not be processed (${(e as Error).message}).`, 'engine'); }
  if (!v?.length) throw new VoiceError('That sample could not be processed.', 'engine');
  /* Every sample has to sound like the same person as the ones before it. */
  for (const prior of enrollment.vectors) {
    if (cosine(prior, v) < UNSURE_THRESHOLD) throw new VoiceError('That did not sound like the same voice as before. Try that sentence again.', 'inconsistent');
  }
  enrollment.vectors.push(unit(v));
  return { accepted: enrollment.vectors.length, needed: ENROLL_SAMPLES };
}

export function finishEnrollment(id: string): VoiceProfileStatus {
  if (!enrollment || enrollment.id !== id || enrollment.expiresAt < Date.now()) {
    enrollment = null;
    throw new VoiceError('That enrollment has ended. Start again.', 'expired');
  }
  if (enrollment.vectors.length < ENROLL_SAMPLES) throw new VoiceError(`Record ${ENROLL_SAMPLES - enrollment.vectors.length} more.`, 'incomplete');
  const dim = enrollment.vectors[0].length;
  const mean = new Float32Array(dim);
  for (const v of enrollment.vectors) for (let i = 0; i < dim; i++) mean[i] += v[i] / enrollment.vectors.length;
  const profile: Profile = {
    v: 1, dim, model: engine.available().model ?? 'unknown', embedding: [...unit(mean)],
    samples: enrollment.vectors.length, enrolledAt: new Date().toISOString(),
  };
  enrollment = null;
  writeProtected(FILE, profile);
  logTrust({ operation: 'voice.enroll', risk: 'high', message: 'An owner voice profile was enrolled. Only the profile is kept, not the recordings.' });
  return voiceStatus();
}

export function cancelEnrollment() { enrollment = null; }

export function deleteVoiceProfile(): boolean {
  enrollment = null;
  const ok = removeFile(FILE);
  if (ok) logTrust({ operation: 'voice.delete', risk: 'high', message: 'The owner voice profile was deleted.' });
  return ok;
}

/* ─── CHECKING AN UTTERANCE ─────────────────────────────────────────── */

/**
 *   owner         sounds like the enrolled voice
 *   unknown       does not
 *   uncertain     too short, too quiet, or too close to call
 *   not-enrolled  nobody has enrolled
 *   unavailable   the model is missing or the stored profile cannot be read
 *   error         the check itself failed
 *
 * Only `owner` is ever treated as a match. Everything else means the same
 * thing to the rest of the system: this speaker has not been verified.
 */
export type SpeakerVerdict = 'owner' | 'unknown' | 'uncertain' | 'not-enrolled' | 'unavailable' | 'error';

export async function verifySpeaker(pcm: Float32Array): Promise<SpeakerVerdict> {
  const stored = readProtected(FILE, isProfile);
  if (stored.state === 'missing') return 'not-enrolled';
  if (stored.state === 'unavailable') return 'unavailable';
  if (!engine.available().ok) return 'unavailable';
  if (!pcm?.length || seconds(pcm) < MIN_SECONDS || !hasSpeech(pcm)) return 'uncertain';
  let v: Float32Array;
  try { v = await engine.embed(pcm); }
  catch (e) { return (e as Error).message === 'too-short' ? 'uncertain' : 'error'; }
  if (!v || v.length !== stored.value.dim) return 'error';
  for (let i = 0; i < v.length; i++) if (!Number.isFinite(v[i])) return 'error';
  const score = cosine(v, stored.value.embedding);
  return score >= MATCH_THRESHOLD ? 'owner' : score >= UNSURE_THRESHOLD ? 'uncertain' : 'unknown';
}

/* ─── BINDING A VERDICT TO WHAT WAS SAID ───────────────────────────────
   The check happens on the server, on the same audio that was transcribed.
   What the client gets back is an id, not a verdict it could edit: when the
   words arrive as a request, the id is exchanged here for what the server
   itself concluded — once, within a minute, and only if the request is
   recognisably what was said. A request claiming to be a verified voice
   without one of these is simply an unverified voice. */

interface Utterance { verdict: SpeakerVerdict; words: Set<string>; expiresAt: number }
const utterances = new Map<string, Utterance>();
const UTTERANCE_TTL_MS = 90_000;

const wordsOf = (s: string) => new Set(s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length > 1));

export function registerUtterance(text: string, verdict: SpeakerVerdict): string {
  const now = Date.now();
  for (const [k, u] of utterances) if (u.expiresAt < now) utterances.delete(k);
  const id = crypto.randomBytes(18).toString('base64url');
  utterances.set(id, { verdict, words: wordsOf(text), expiresAt: now + UTTERANCE_TTL_MS });
  return id;
}

/** Spends an utterance id. Anything but a clean, matching, unexpired, unused id is `unverified`. */
export function claimUtterance(id: unknown, message: string): SpeakerVerdict | 'unverified' {
  if (typeof id !== 'string' || !id) return 'unverified';
  const u = utterances.get(id);
  if (!u) return 'unverified';
  utterances.delete(id);
  if (u.expiresAt < Date.now()) return 'unverified';
  /* The request has to be made of the words that were heard. A wake word
     trimmed off the front is fine; a different sentence is not. */
  const said = [...wordsOf(message)];
  if (!said.length) return 'unverified';
  const heard = said.filter((w) => u.words.has(w)).length;
  if (heard / said.length < 0.7) return 'unverified';
  return u.verdict;
}

contributeStatus(() => ({ voice: voiceStatus() }));

/** For tests. */
export function _resetVoice() { enrollment = null; utterances.clear(); }
