import { API_BASE } from '../api';

/**
 * Speech out, as a pipeline rather than a round trip.
 *
 * The old path was: wait for the whole answer → POST it → wait for the whole
 * WAV → play. Two full waits in series, both scaling with the length of the
 * answer, before a single sound. A four-sentence reply spent several seconds
 * silent and then said everything at once.
 *
 * Here text arrives in fragments as the model writes it, complete sentences
 * are peeled off the front and synthesised the moment they exist, and the
 * audio for sentence one plays while sentence three is still being generated.
 * The user hears something roughly a fixed few hundred milliseconds after the
 * model's first sentence lands, no matter how long the answer runs.
 *
 *   model tokens ──► push() ──► sentence split ──► /api/tts/stream
 *                                                        │
 *                                    scheduled, gapless ◄─┘
 *
 * `stop()` is barge-in: it cuts playback on the current sample, abandons
 * queued sentences and aborts the request in flight.
 */

/* Start a hair in the future so the first buffer is scheduled rather than
   raced against the audio clock, which clicks. */
const LEAD_S = 0.015;

/* A model that writes without punctuation would otherwise never emit a
   "complete" sentence and would stay silent to the end of the turn. Past this
   many characters the buffer is cut at the last sensible break instead. */
const FORCE_SPLIT_AT = 96;

/* ─── GAPLESS PLAYBACK ────────────────────────────────────────────── */

/**
 * An ordered queue of PCM buffers played back to back on one clock.
 *
 * Scheduling each buffer at the exact end of the previous one is what makes
 * consecutive sentences sound like one utterance. Chaining `<audio>` elements
 * on their `ended` event instead leaves an audible seam of a frame or two
 * between every sentence.
 */
export class AudioSink {
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private live = new Set<AudioBufferSourceNode>();
  /** Audio-clock time the next buffer should begin at. */
  private nextAt = 0;

  /** Tapped by the visualiser so the orb moves to what is actually spoken. */
  analyser: AnalyserNode | null = null;
  /** Fires when the last scheduled buffer has finished. */
  onDrained: (() => void) | null = null;

  private ensure(): AudioContext {
    if (this.ctx) return this.ctx;
    const ctx = new AudioContext();
    const gain = ctx.createGain();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.75;
    gain.connect(analyser);
    analyser.connect(ctx.destination);
    this.ctx = ctx;
    this.gain = gain;
    this.analyser = analyser;
    return ctx;
  }

  /** Browsers suspend contexts created outside a gesture; this un-suspends. */
  async resume(): Promise<void> {
    const ctx = this.ensure();
    if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
  }

  /**
   * Queues samples right behind whatever is already scheduled. Returns when
   * they will be heard — as wall-clock milliseconds, so another window can
   * line captions up with the voice — and for how long.
   */
  push(pcm: Float32Array, rate: number): { at: number; ms: number } | null {
    if (!pcm.length) return null;
    const ctx = this.ensure();
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});

    const buf = ctx.createBuffer(1, pcm.length, rate);
    // `set` rather than copyToChannel: the latter's typing rejects a view over
    // an ArrayBufferLike, which is what the decoder hands back.
    buf.getChannelData(0).set(pcm);

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.gain!);

    /* Behind the clock means the queue ran dry and we are starting a fresh
       run; ahead means we are appending to one still playing. */
    const at = Math.max(ctx.currentTime + LEAD_S, this.nextAt);
    src.start(at);
    this.nextAt = at + buf.duration;

    this.live.add(src);
    src.onended = () => {
      this.live.delete(src);
      if (!this.live.size) this.onDrained?.();
    };
    return { at: Date.now() + (at - ctx.currentTime) * 1000, ms: buf.duration * 1000 };
  }

  /** Cuts everything immediately. The basis of barge-in. */
  stop(): void {
    for (const src of this.live) {
      src.onended = null;
      try { src.stop(); } catch { /* already finished */ }
      src.disconnect();
    }
    this.live.clear();
    this.nextAt = 0;
  }

  /** Seconds of audio still scheduled ahead of the clock. */
  get queuedSeconds(): number {
    if (!this.ctx) return 0;
    return Math.max(0, this.nextAt - this.ctx.currentTime);
  }

  get playing(): boolean {
    return this.live.size > 0;
  }

  close(): void {
    this.stop();
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.gain = null;
    this.analyser = null;
  }
}

/* ─── TEXT PREPARATION ────────────────────────────────────────────── */

/**
 * Markdown as it should be heard.
 *
 * The chat pane renders `**bold**` and fenced code; a synthesiser reads them
 * out as punctuation. Code blocks are dropped rather than spelled — nobody
 * wants a URL or a shell command read character by character, and it is on
 * screen anyway.
 */
export function forSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' — code on screen — ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$2')
    .replace(/^\s*([-*_]\s*){3,}$/gm, '')
    .replace(/https?:\/\/\S+/g, 'the link')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/** Abbreviations whose full stop does not end a sentence. */
const ABBREV = /\b(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|e\.g|i\.e|approx|fig|no|vol|dept|inc|ltd|co|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\.$/i;

/**
 * Peel complete sentences off the front of a buffer.
 *
 * Returns the sentences that are safe to speak now and whatever tail must
 * wait for more text. A boundary is only real if the next character is
 * whitespace and the run before it is not an abbreviation or a decimal —
 * splitting "version 3.5" into two utterances is instantly noticeable.
 */
export function takeSentences(buffer: string, flush = false): { ready: string[]; rest: string } {
  const ready: string[] = [];
  let start = 0;

  for (let i = 0; i < buffer.length; i++) {
    const ch = buffer[i];
    const isBreak = ch === '.' || ch === '!' || ch === '?' || ch === '…' || ch === '\n';
    if (!isBreak) continue;

    // Consume a run of terminators, e.g. "?!" or "...".
    let end = i;
    while (end + 1 < buffer.length && '.!?…'.includes(buffer[end + 1])) end++;

    const next = buffer[end + 1];
    if (ch !== '\n') {
      // Needs whitespace after it, unless we are flushing the tail.
      if (next !== undefined && !/\s/.test(next)) { i = end; continue; }
      // 3.5, 1.000 — a digit either side of a lone dot is a number.
      if (ch === '.' && /\d/.test(buffer[i - 1] ?? '') && /\d/.test(next ?? '')) { i = end; continue; }
    }

    const candidate = buffer.slice(start, end + 1).trim();
    if (candidate && ABBREV.test(candidate)) { i = end; continue; }

    if (candidate) ready.push(candidate);
    start = end + 1;
    i = end;
  }

  let rest = buffer.slice(start);

  /* No punctuation in sight and the buffer is getting long: cut at the last
     clause or space so first audio arrives immediately rather than waiting. */
  if (!flush && rest.length > FORCE_SPLIT_AT) {
    const head = rest.slice(0, FORCE_SPLIT_AT);
    const cut = Math.max(head.lastIndexOf(', '), head.lastIndexOf('; '), head.lastIndexOf(' — '), head.lastIndexOf(' '));
    if (cut > 28) {
      ready.push(rest.slice(0, cut + 1).trim());
      rest = rest.slice(cut + 1);
    }
  }

  if (flush) {
    const tail = rest.trim();
    if (tail) ready.push(tail);
    rest = '';
  }

  return { ready, rest };
}

/* ─── THE PIPELINE ────────────────────────────────────────────────── */

/**
 * One spoken sentence and when it is heard, so its words can be typed out in
 * step with the voice. Sent when its audio is first queued (with a length
 * estimated from the text), and again with the real length once the whole
 * sentence has been synthesised.
 */
export interface SpokenCaption {
  /** Which reply this belongs to — a new one starts on every begin() or stop(). */
  turn: number;
  /** Its place in that reply, from 0. */
  n: number;
  text: string;
  /** Wall-clock ms at which its audio starts. */
  at: number;
  /** How long it plays, in ms. */
  ms: number;
}

/** Roughly how long a sentence takes to say, before its audio is all in. */
const estimateMs = (text: string, speed = 1) => (text.length / 15) * 1000 / Math.max(0.5, speed);

export interface VoiceOutputOptions {
  voice?: string;
  speed?: number;
  /** Called with each sentence as its audio is queued, for captions. */
  onSentence?: (text: string) => void;
  /** Each sentence with its timing, for captions typed in step with the voice. */
  onCaption?: (caption: SpokenCaption) => void;
  /** True while audio is playing or synthesis is in flight. */
  onSpeakingChange?: (speaking: boolean) => void;
  onError?: (err: Error) => void;
}

export class VoiceOutput {
  private sink = new AudioSink();
  private buffer = '';
  private queue: string[] = [];
  private draining = false;
  private closed = true;
  private inflight: AbortController | null = null;
  private cancelSystemSpeech: (() => void) | null = null;
  /**
   * Bumped by `stop()`. Every async step checks it before touching state, so
   * audio decoded for an abandoned turn can never reach the speakers — the
   * classic barge-in bug where the old answer resumes a beat later.
   */
  private generation = 0;
  private speakingFlag = false;
  /** Sentences captioned so far in this generation. */
  private captioned = 0;

  constructor(private opts: VoiceOutputOptions = {}) {
    this.sink.onDrained = () => {
      if (!this.draining && !this.queue.length) this.setSpeaking(false);
    };
  }

  get analyser() { return this.sink.analyser; }
  get speaking() { return this.speakingFlag; }
  /** How much audio is still scheduled — lets a caller wait out the tail. */
  get queuedSeconds() { return this.sink.queuedSeconds; }

  setVoice(voice?: string): void {
    this.opts.voice = voice || undefined;
  }

  setSpeed(speed?: number): void {
    if (typeof speed === 'number' && Number.isFinite(speed)) {
      this.opts.speed = Math.max(0.7, Math.min(1.6, speed));
    }
  }

  private setSpeaking(next: boolean) {
    if (this.speakingFlag === next) return;
    this.speakingFlag = next;
    this.opts.onSpeakingChange?.(next);
  }

  /** Must be called from a user gesture once, or playback stays suspended. */
  async unlock(): Promise<void> {
    await this.sink.resume();
  }

  /** Begin a fresh utterance. Anything still playing is abandoned. */
  begin(): void {
    this.stop();
    this.closed = false;
  }

  /**
   * Keep talking after what is already queued, without cutting it: a reply
   * that follows a quick "On it, boss" carries on from it.
   */
  carryOn(): void {
    this.closed = false;
  }

  /** Feed text as it arrives. Safe to call with the same fragment repeatedly. */
  push(fragment: string): void {
    if (this.closed || !fragment) return;
    this.buffer += fragment;
    const { ready, rest } = takeSentences(this.buffer);
    this.buffer = rest;
    if (ready.length) {
      this.queue.push(...ready);
      void this.drain();
    }
  }

  /** No more text is coming; speak whatever is left. */
  finish(): void {
    if (this.closed) return;
    this.closed = true;
    const { ready } = takeSentences(this.buffer, true);
    this.buffer = '';
    if (ready.length) {
      this.queue.push(...ready);
      void this.drain();
    } else if (!this.draining && !this.sink.playing) {
      this.setSpeaking(false);
    }
  }

  /**
   * Barge-in. Cuts audio on the current sample and forgets the rest.
   *
   * Ordering matters: the generation is bumped first so that any handler
   * already scheduled sees a stale generation and does nothing.
   */
  stop(): void {
    this.generation++;
    this.captioned = 0;
    this.closed = true;
    this.buffer = '';
    this.queue = [];
    this.draining = false;
    this.inflight?.abort();
    this.inflight = null;
    this.cancelSystemSpeech?.();
    this.cancelSystemSpeech = null;
    this.sink.stop();
    this.setSpeaking(false);
  }

  close(): void {
    this.stop();
    this.sink.close();
  }

  /** One sentence at a time, in order. Ordering is the whole contract. */
  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    const mine = this.generation;

    try {
      while (this.queue.length) {
        if (this.generation !== mine) return;
        const sentence = this.queue.shift()!;
        const spoken = forSpeech(sentence);
        if (!spoken) continue;

        this.setSpeaking(true);
        await this.synthesise(spoken, sentence, mine);
      }
    } finally {
      if (this.generation === mine) {
        this.draining = false;
        /* Nothing left to synthesise and nothing left playing: the utterance
           is genuinely over. When audio is still scheduled the sink's drain
           callback reports it instead. */
        if (!this.queue.length && !this.sink.playing) this.setSpeaking(false);
      }
    }
  }

  private async synthesise(text: string, caption: string, mine: number): Promise<void> {
    const ac = new AbortController();
    this.inflight = ac;
    let receivedAudio = false;

    try {
      const res = await fetch(`${API_BASE}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, voice: this.opts.voice, speed: this.opts.speed }),
        signal: AbortSignal.any([ac.signal, AbortSignal.timeout(60_000)]),
      });

      if (!res.ok || !res.body) {
        throw new Error(`Speech synthesis failed (${res.status}).`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let pending = '';
      let announced = false;
      /* When this sentence starts being heard, and how much of it is queued. */
      let startsAt = 0;
      let heardMs = 0;
      const n = this.captioned++;

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (this.generation !== mine) { void reader.cancel().catch(() => {}); return; }

        pending += decoder.decode(value, { stream: true });

        /* NDJSON: everything up to the last newline is complete. */
        const cut = pending.lastIndexOf('\n');
        if (cut < 0) continue;
        const lines = pending.slice(0, cut).split('\n');
        pending = pending.slice(cut + 1);

        for (const line of lines) {
          if (!line.trim()) continue;
          let msg: { pcm?: string; rate?: number; done?: boolean; error?: string };
          try { msg = JSON.parse(line); } catch { continue; }

          if (msg.error) throw new Error(msg.error);
          if (msg.done || !msg.pcm || !msg.rate) continue;
          if (this.generation !== mine) return;

          const placed = this.sink.push(decodeInt16(msg.pcm), msg.rate);
          if (placed) {
            receivedAudio = true;
            heardMs += placed.ms;
            if (!startsAt) {
              startsAt = placed.at;
              this.opts.onCaption?.({ turn: mine, n, text: caption, at: startsAt, ms: Math.max(heardMs, estimateMs(caption, this.opts.speed)) });
            }
          }
          if (!announced) { announced = true; this.opts.onSentence?.(caption); }
        }
      }
      /* All of it is in: now the length is known, not guessed. */
      if (startsAt && this.generation === mine) {
        this.opts.onCaption?.({ turn: mine, n, text: caption, at: startsAt, ms: heardMs });
      }
      if (!receivedAudio && this.generation === mine) throw new Error('The speech engine returned no audio.');
    } catch (e) {
      if ((e as Error).name === 'AbortError' || this.generation !== mine) return;
      if (!receivedAudio && typeof window.speechSynthesis !== 'undefined') {
        const reason = (e as Error)?.message || 'unavailable';
        this.opts.onError?.(new Error(`Kokoro TTS unavailable (${reason}); falling back to system voice.`));
        // Let previously queued model audio finish before the system voice
        // begins; the two playback engines cannot share an audio schedule.
        if (this.sink.queuedSeconds > 0) await new Promise<void>(resolve => {
          const finish = () => { clearTimeout(timer); ac.signal.removeEventListener('abort', finish); resolve(); };
          const timer = setTimeout(finish, this.sink.queuedSeconds * 1000);
          ac.signal.addEventListener('abort', finish, { once: true });
        });
        await this.speakWithSystemVoice(text, caption, mine);
      } else this.opts.onError?.(e as Error);
    } finally {
      if (this.inflight === ac) this.inflight = null;
    }
  }

  private async speakWithSystemVoice(text: string, caption: string, mine: number): Promise<void> {
    if (this.generation !== mine) return;
    await new Promise<void>((resolve) => {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = this.opts.speed || 1;
      utterance.lang = 'en-US';
      const n = this.captioned++;
      let started = 0;
      let timer: ReturnType<typeof setTimeout>;
      const finish = () => {
        clearTimeout(timer);
        if (this.cancelSystemSpeech === cancel) this.cancelSystemSpeech = null;
        if (started && this.generation === mine)
          this.opts.onCaption?.({ turn: mine, n, text: caption, at: started, ms: Date.now() - started });
        resolve();
      };
      const cancel = () => { window.speechSynthesis.cancel(); finish(); };
      this.cancelSystemSpeech = cancel;
      utterance.onstart = () => {
        if (this.generation !== mine) { cancel(); return; }
        started = Date.now();
        this.opts.onSentence?.(caption);
        this.opts.onCaption?.({ turn: mine, n, text: caption, at: started, ms: estimateMs(caption, this.opts.speed) });
      };
      utterance.onend = finish;
      utterance.onerror = () => { this.opts.onError?.(new Error('The system voice could not play this sentence.')); finish(); };
      timer = setTimeout(cancel, 60_000);
      window.speechSynthesis.speak(utterance);
    });
  }
}

/** base64 little-endian int16 back to the float samples Web Audio wants. */
function decodeInt16(b64: string): Float32Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);

  const view = new DataView(bytes.buffer);
  const out = new Float32Array(bytes.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 32768;
  return out;
}
