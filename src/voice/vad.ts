/**
 * Voice activity detection.
 *
 * The previous detector was one line — `rms(tail) > 0.012` — with a fixed
 * threshold. That fails in both directions: in a quiet room a soft speaker
 * never crosses it, and next to a fan or an air conditioner the room is
 * permanently "speaking", so an utterance never ends and nothing is ever
 * sent.
 *
 * Three things fix it, and none of them need a model:
 *
 *   Adaptive floor  The background level is learned continuously while nobody
 *                   is talking, and the threshold rides above it. A noisy room
 *                   raises the bar rather than jamming the detector.
 *
 *   Hysteresis      Starting speech takes more energy than continuing it, so a
 *                   voice dipping through a threshold mid-word does not chop
 *                   the utterance into fragments.
 *
 *   Band + ZCR      Speech lives roughly 200-3500 Hz and has a middling
 *                   zero-crossing rate. Mains hum and desk rumble sit below
 *                   it, key clicks and hiss sit above. Both are rejected
 *                   cheaply without asking a model.
 *
 * The one thing this cannot do is tell a human from a loudspeaker. During
 * playback the caller raises `sensitivity` instead, so only a clearly present
 * voice is allowed to interrupt.
 */

export interface VadFrame {
  /** Broadband loudness of the frame. */
  rms: number;
  /** Learned background level. */
  floor: number;
  /** Share of energy in the speech band, 0-1. */
  bandRatio: number;
  zcr: number;
  speech: boolean;
}

export interface VadOptions {
  sampleRate?: number;
  /** Continuous speech needed before `onSpeechStart`. Rejects coughs, clicks. */
  minSpeechMs?: number;
  /** Silence after speech before `onSpeechEnd`. The end-of-turn wait. */
  hangoverMs?: number;
  /** Multiplier over the noise floor to *begin* speech. */
  enterFactor?: number;
  /** Multiplier to *continue* it. Lower than enter — that is the hysteresis. */
  exitFactor?: number;
  /** Absolute floor, so a silent room cannot drive the threshold to zero. */
  absoluteFloor?: number;
}

const DEFAULTS: Required<VadOptions> = {
  sampleRate: 16_000,
  minSpeechMs: 180,
  /**
   * People pause mid-sentence. At 620ms this cut "okay, so we can use — the
   * calendar" into two utterances and sent the first half, which is how a
   * voice agent ends up answering a fragment. A second of quiet is a real
   * end; anything less is usually someone thinking.
   */
  hangoverMs: 1000,
  enterFactor: 3.2,
  exitFactor: 1.9,
  absoluteFloor: 0.006,
};

export class Vad {
  private o: Required<VadOptions>;
  private floor: number;
  private speaking = false;
  private aboveMs = 0;
  private belowMs = 0;
  /** Scales both thresholds. Raised while the assistant is talking. */
  sensitivity = 1;

  onSpeechStart: (() => void) | null = null;
  onSpeechEnd: (() => void) | null = null;

  constructor(options: VadOptions = {}) {
    this.o = { ...DEFAULTS, ...options };
    this.floor = this.o.absoluteFloor;
  }

  reset(): void {
    this.speaking = false;
    this.aboveMs = 0;
    this.belowMs = 0;
  }

  get active(): boolean {
    return this.speaking;
  }

  /**
   * Feed one frame of mono float samples.
   *
   * `frameMs` is how much wall time the frame represents; the caller knows it
   * exactly and deriving it from the sample count would drift.
   */
  push(pcm: Float32Array, frameMs: number): VadFrame {
    const rms = rootMeanSquare(pcm);
    const zcr = zeroCrossingRate(pcm);
    const bandRatio = speechBandRatio(pcm, this.o.sampleRate);

    /* Speech-shaped? Rumble is nearly all below the band; hiss and key clicks
       cross zero far more often than a voice does. */
    const plausible = bandRatio > 0.35 && zcr < 0.32;

    const enter = Math.max(this.o.absoluteFloor, this.floor * this.o.enterFactor) * this.sensitivity;
    const exit = Math.max(this.o.absoluteFloor * 0.7, this.floor * this.o.exitFactor) * this.sensitivity;

    const loud = this.speaking ? rms > exit : rms > enter && plausible;

    if (loud) {
      this.aboveMs += frameMs;
      this.belowMs = 0;
      if (!this.speaking && this.aboveMs >= this.o.minSpeechMs) {
        this.speaking = true;
        this.onSpeechStart?.();
      }
    } else {
      this.belowMs += frameMs;
      if (this.speaking) {
        if (this.belowMs >= this.o.hangoverMs) {
          this.speaking = false;
          this.aboveMs = 0;
          this.onSpeechEnd?.();
        }
      } else {
        this.aboveMs = 0;
        /* Learn the room only from frames that are definitely not speech, and
           learn it slowly — adapting fast enough to track a voice would let a
           steady talker be absorbed into the background. */
        const rate = rms < this.floor ? 0.2 : 0.02;
        this.floor = this.floor * (1 - rate) + rms * rate;
        this.floor = Math.max(this.floor, this.o.absoluteFloor * 0.4);
      }
    }

    return { rms, floor: this.floor, bandRatio, zcr, speech: this.speaking };
  }

  /** Milliseconds of quiet since speech stopped, for progress display. */
  get silenceMs(): number {
    return this.belowMs;
  }
}

/* ─── MEASUREMENTS ────────────────────────────────────────────────── */

export function rootMeanSquare(pcm: Float32Array): number {
  if (!pcm.length) return 0;
  let sum = 0;
  for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
  return Math.sqrt(sum / pcm.length);
}

function zeroCrossingRate(pcm: Float32Array): number {
  if (pcm.length < 2) return 0;
  let crossings = 0;
  for (let i = 1; i < pcm.length; i++) {
    if ((pcm[i] >= 0) !== (pcm[i - 1] >= 0)) crossings++;
  }
  return crossings / (pcm.length - 1);
}

/** Voice lives here: low enough for a male fundamental, high enough for /s/. */
const BAND_LOW_HZ = 120;
const BAND_HIGH_HZ = 4000;

/**
 * Share of the frame's energy that sits inside the speech band.
 *
 * Two one-pole filters run in a single pass: subtracting the 120 Hz
 * low-passed signal from the 4 kHz one leaves the band, and the ratio of its
 * energy to the whole frame's says whether this is a voice.
 *
 * An earlier version sampled fourteen discrete frequencies with a Goertzel
 * bank, which measured energy only exactly AT those points — a voice whose
 * harmonics fell between probes scored 0.28 and was thrown away as noise.
 * Filtering covers the band continuously, costs one multiply-add per sample,
 * and allocates nothing.
 */
function speechBandRatio(pcm: Float32Array, sampleRate: number): number {
  if (pcm.length < 64) return 1;

  const aLow = 1 - Math.exp((-2 * Math.PI * BAND_LOW_HZ) / sampleRate);
  const aHigh = 1 - Math.exp((-2 * Math.PI * BAND_HIGH_HZ) / sampleRate);

  /* Seeded from the first sample rather than zero, so the filters do not spend
     the start of every frame recovering from a step that is not in the audio. */
  let low = pcm[0];
  let high = pcm[0];
  let bandEnergy = 0;
  let totalEnergy = 0;

  for (let i = 0; i < pcm.length; i++) {
    const x = pcm[i];
    low += aLow * (x - low);
    high += aHigh * (x - high);
    const band = high - low;
    bandEnergy += band * band;
    totalEnergy += x * x;
  }

  return totalEnergy > 0 ? Math.min(1, bandEnergy / totalEnergy) : 0;
}
