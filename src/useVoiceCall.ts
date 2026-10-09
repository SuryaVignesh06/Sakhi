import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PcmRecorder, SAMPLE_RATE, takeHandedMic, transcribe, type SttEngine } from './speech';
import { stripWake } from '../server/src/audio/wakeWord';
import { VoiceOutput, type SpokenCaption } from './voice/output';
import { Vad } from './voice/vad';

/** Words that correct or stop what is already happening. */
const INTERRUPT = /^(?:(?:no|nope|wait|stop|cancel|hold on|never ?mind|actually|instead|not that|change (?:it|that)|scratch that|forget (?:it|that))\b|.*\binstead\b)/i;

/**
 * A hands-free voice conversation.
 *
 *   listen ──► utterance ──► the SAME backend the chat uses
 *          ◄── speak the reply, sentence by sentence, as it is written
 *
 * Three things changed from the version that closed the microphone whenever
 * it spoke:
 *
 *   Barge-in       The microphone now stays OPEN through playback, so you can
 *                  cut Sakhi off mid-sentence the way you would a person.
 *                  Keeping it open is what made the old design transcribe its
 *                  own voice; the answer is not to close it but to raise the
 *                  bar — during playback only a clearly present voice counts,
 *                  on top of the browser's echo cancellation.
 *
 *   Streamed reply Speech starts at the model's first full sentence instead of
 *                  after its last. The wait stops scaling with the length of
 *                  the answer.
 *
 *   Live partials  What you are saying appears as you say it, transcribed on a
 *                  rolling window by the local engine. Partials are always
 *                  local — they are throwaway, so they should never cost a
 *                  network round trip or an API call.
 */

export type CallState =
  | 'idle'
  | 'listening'
  | 'processing'
  | 'thinking'
  | 'planning'
  | 'executing'
  | 'waiting_permission'
  | 'speaking'
  | 'interrupted'
  | 'error';

interface Options {
  /** True while the call is open. */
  active: boolean;
  /** Sends the utterance to the backend. Resolves when the turn has finished. */
  onUtterance: (text: string) => Promise<void>;
  /** The assistant's answer, growing as it streams. */
  reply?: string;
  /** True once the answer is complete. */
  replyDone?: boolean;
  /** True while the backend is still working on the current turn. */
  busy: boolean;
  /**
   * Called instead of queueing when the user corrects or stops a task that
   * is still running — "stop", "no, open Notepad instead", "actually…".
   */
  onInterrupt?: (text: string) => Promise<void>;
  /** What the backend is doing, when it is more specific than "working". */
  activity?: 'planning' | 'executing' | null;
  /** Offline picks Moonshine; online picks Parakeet. */
  engine?: SttEngine;
  /** Let the user talk over the assistant. On by default. */
  bargeIn?: boolean;
  voice?: string;
  speed?: number;
  /**
   * A pending permission the turn is blocked on. While one is open the next
   * thing said is read as an ANSWER rather than a new instruction — otherwise
   * saying "yes, go ahead" hands the agent a fresh prompt and the question it
   * was actually waiting on never gets resolved.
   */
  pendingPermissionId?: string;
  onAnswerPermission?: (id: string, granted: boolean) => void;
  /** What the agent wants to do, phrased for speech. */
  pendingPermissionPrompt?: string;
  /** Loudness, 0..1, about twelve times a second, for a live level meter: the
   *  microphone while listening, Sakhi's own voice while she speaks. */
  onLevel?: (level: number) => void;
  /** Each spoken sentence with its timing, for captions typed in step with the voice. */
  onCaption?: (caption: SpokenCaption) => void;
  /** Said back when the user says only the name ("Sakhi") — "Yes?". */
  wakeReplies?: string[];
}

/**
 * How long a call opened by the wake word waits for the user to carry on
 * before deciding the name was said on its own. Short enough that "Sakhi" …
 * "Yes?" feels like an answer, long enough for the breath between the name
 * and the request.
 */
const NAME_ONLY_MS = 350;

/* Deliberately conservative. Anything not clearly yes or no is treated as a
   normal instruction, because guessing consent is the one thing that must not
   be guessed. */
const YES = /^(yes|yeah|yep|yup|sure|ok|okay|go ahead|proceed|do it|confirm|allow|please do)\b/i;
const NO = /^(no|nope|nah|don't|do not|stop|cancel|deny|abort)\b/i;

/** How often loudness is sampled. Short enough to feel immediate. */
const TICK_MS = 60;
const FRAME_SAMPLES = Math.round(SAMPLE_RATE * (TICK_MS / 1000));

/** Audio kept before speech is detected, so the first word is never clipped. */
const PREROLL_MS = 420;
const PREROLL_SAMPLES = Math.round(SAMPLE_RATE * (PREROLL_MS / 1000));

/** Shorter than this and it was a noise, not a sentence. */
const MIN_UTTERANCE_MS = 250;

/** Don't bother with a partial until there is enough audio to be worth one. */
const PARTIAL_AFTER_MS = 700;
/** And no more often than this, so recognition never saturates the CPU. */
const PARTIAL_EVERY_MS = 850;

/**
 * How much harder it is to trigger speech while the assistant is talking.
 *
 * Echo cancellation removes most of the loudspeaker, but not all of it on
 * every machine. This is the second line of defence, and it is the number to
 * raise if Sakhi ever interrupts herself.
 */
const BARGE_SENSITIVITY = 1.6;

/**
 * Extra quiet allowed when the sentence is obviously unfinished.
 *
 * The transcript "Okay, so we can use" is not a request; it is someone who
 * paused. Where the words trail off mid-clause the turn is held open a little
 * longer, and if speech resumes the utterance simply continues.
 */
const INCOMPLETE_GRACE_MS = 500;

/** Words a sentence does not stop on. */
const DANGLING =
  /\b(?:and|or|but|so|because|if|when|while|the|a|an|to|of|for|with|without|about|from|in|on|at|that|which|is|are|was|were|be|been|do|does|did|my|your|our|their|its|it|i|we|they|he|she|you|can|could|would|should|will|shall|might|must|use|make|get|go|put|set|add|open|show|find|like|need|want|try)$/i;

function looksIncomplete(text: string): boolean {
  const t = text.trim().replace(/[.,!?…\s]+$/, '');
  if (!t) return false;
  return DANGLING.test(t);
}

export function useVoiceCall({
  active, onUtterance, onInterrupt, reply, replyDone, busy, activity = null,
  engine = 'moonshine', bargeIn = true, voice, speed,
  pendingPermissionId, onAnswerPermission, pendingPermissionPrompt, wakeReplies, onLevel, onCaption,
}: Options) {
  const [state, setState] = useState<CallState>('idle');
  const [heard, setHeard] = useState('');
  const [partial, setPartial] = useState('');
  /** True while the user's words are being captured — the moment to turn other audio down. */
  const [hearing, setHearing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Informational, not a fault — rendered quietly rather than in red. */
  const [notice, setNotice] = useState<string | null>(null);

  const rec = useRef<PcmRecorder | null>(null);
  const timer = useRef<number | null>(null);
  const vad = useRef<Vad | null>(null);
  const out = useRef<VoiceOutput | null>(null);

  /* Turn bookkeeping, in refs because the tick reads them every 60ms and must
     not be restarted when they change. */
  const capturing = useRef(false);
  const processing = useRef(false);
  const speakingNow = useRef(false);
  const utteranceMs = useRef(0);
  const lastPartialAt = useRef(0);
  const partialReq = useRef<AbortController | null>(null);
  const finalReq = useRef<AbortController | null>(null);
  /** An utterance captured while the backend was busy, waiting its turn. */
  const held = useRef<string | null>(null);
  const askedFor = useRef<string | undefined>(undefined);
  /** The deferred end-of-turn. Cancelled if the user carries on talking. */
  const flushTimer = useRef<number | null>(null);
  /** The newest partial, read when deciding whether the sentence is finished. */
  const partialRef = useRef('');
  /** How much of the streaming reply has already been handed to the speaker. */
  const spokenPrefix = useRef('');
  /** A quick spoken acknowledgement is playing; the reply follows it, not over it. */
  const acked = useRef(false);
  /**
   * The answer that was on screen when the call opened. It belongs to the
   * typed chat, not to this call, and must never be read out — opening voice
   * mode used to start by reciting the last reply.
   */
  const inherited = useRef<string | null>(null);
  const replyRef = useRef(reply);
  replyRef.current = reply;

  const onInterruptRef = useRef(onInterrupt);
  onInterruptRef.current = onInterrupt;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const activityRef = useRef(activity);
  activityRef.current = activity;
  const engineRef = useRef(engine);
  engineRef.current = engine;
  const bargeRef = useRef(bargeIn);
  bargeRef.current = bargeIn;
  const onUtteranceRef = useRef(onUtterance);
  onUtteranceRef.current = onUtterance;
  const permRef = useRef<{ id?: string; answer?: (id: string, granted: boolean) => void }>({});
  permRef.current = { id: pendingPermissionId, answer: onAnswerPermission };
  const onLevelRef = useRef(onLevel);
  onLevelRef.current = onLevel;
  const onCaptionRef = useRef(onCaption);
  onCaptionRef.current = onCaption;
  const levelAt = useRef(0);
  const levelSmooth = useRef(0);
  /** Scratch for reading Sakhi's own voice off the output analyser. */
  const outWave = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const wakeRepliesRef = useRef(wakeReplies);
  wakeRepliesRef.current = wakeReplies;
  /** The call was opened by the wake word with its recorder: the buffer holds
   *  the name and whatever followed it, and has not been sent yet. */
  const seeded = useRef(false);
  const seedTimer = useRef<number | null>(null);

  /**
   * One place that decides what the call is doing.
   *
   * Every condition is checked in priority order against refs, so it cannot
   * disagree with itself the way scattered `setState` calls did — the old
   * version could sit on 'speaking' after playback had finished because two
   * effects raced.
   */
  const sync = useCallback(() => {
    setState(prev => {
      if (prev === 'error') return prev;
      if (permRef.current.id) return 'waiting_permission';
      if (speakingNow.current) return 'speaking';
      if (processing.current) return 'processing';
      if (busyRef.current) return activityRef.current ?? 'thinking';
      return 'listening';
    });
  }, []);

  /* ─── OUTPUT ────────────────────────────────────────────────────── */

  const output = useMemo(() => new VoiceOutput({
    voice,
    speed,
    onSpeakingChange: (on) => {
      speakingNow.current = on;
      /* Playback ending is the moment the floor is handed back, so the VAD
         must forget the raised threshold it was using to ignore the echo. */
      if (!on) vad.current?.reset();
      sync();
    },
    onError: (e) => setNotice(e.message),
    onCaption: (c) => onCaptionRef.current?.(c),
  }), [voice, speed, sync]);

  useEffect(() => {
    out.current = output;
    return () => { output.close(); };
  }, [output]);

  /** The name on its own is a call, not a request: answer it, keep listening. */
  const answerName = useCallback(() => {
    if (speakingNow.current || busyRef.current) return;
    const list = wakeRepliesRef.current?.length ? wakeRepliesRef.current : ['Yes?'];
    const o = out.current;
    if (!o) return;
    o.begin();
    o.push(list[Math.floor(Math.random() * list.length)]);
    o.finish();
  }, []);

  /* ─── CAPTURE ───────────────────────────────────────────────────── */

  /** Sends what was captured, if it was worth sending. */
  const flush = useCallback(async () => {
    const r = rec.current;
    if (!r || processing.current) return;

    const pcm = r.drain();
    const ms = (pcm.length / SAMPLE_RATE) * 1000;
    utteranceMs.current = 0;
    if (ms < MIN_UTTERANCE_MS) return;

    partialReq.current?.abort();
    processing.current = true;
    setError(null);
    setState('processing');
    capturing.current = false; setHearing(false);
    setPartial('');
    partialRef.current = '';
    sync();

    seeded.current = false;
    const ac = new AbortController();
    finalReq.current = ac;
    try {
      /* This is a request (or an answer to an approval card), so the backend
         is asked whose voice it is while it transcribes. */
      const t = await transcribe(pcm, engineRef.current, ac.signal, { speaker: true });
      if (ac.signal.aborted || rec.current !== r) return;
      const raw = t?.text?.trim() ?? '';

      // Only recognition owns this lock. Waiting for the backend here used
      // to disable the VAD for an entire slow local-model response.
      if (finalReq.current === ac) {
        finalReq.current = null;
        processing.current = false;
        r.trimTo(PREROLL_SAMPLES);
        vad.current?.reset();
        sync();
      }

      /* Falling back is the designed behaviour when no NVIDIA key is set, not
         a failure — it is worth saying once, in passing, but painting it red
         on every utterance made a working call look broken. */
      setNotice(t?.fellBack ? 'Using offline recognition (Moonshine)' : null);
      if (!raw) return;

      /* "Hey Sakhi, open YouTube" is a request for "open YouTube" — the name
         is how it was addressed, not part of the instruction. The name alone
         ("Sakhi?") is answered, and the call keeps listening. */
      const said = stripWake(raw);
      if (!said) { answerName(); return; }

      setHeard(said);

      /* A question is on screen: resolve it rather than starting a new turn. */
      const { id, answer } = permRef.current;
      if (id && answer) {
        if (YES.test(said)) { answer(id, true); return; }
        if (NO.test(said)) { answer(id, false); return; }
        // Anything ambiguous falls through and is sent as an instruction.
      }

      /* Speaking over the assistant starts a new turn. Speaking while the
         backend is mid-flight does not — firing a second turn into a running
         one is how a voice loop ends up answering the wrong question. It
         waits, and goes as soon as the current turn lands. */
      if (busyRef.current) {
        /* A correction or a stop changes the task under way, so it cuts in:
           the running turn is cancelled and this one takes its place.
           Anything else ("also send it") waits its turn as before. */
        if (INTERRUPT.test(said) && onInterruptRef.current) {
          held.current = null;
          await onInterruptRef.current(said);
          return;
        }
        held.current = said;
        return;
      }

      await onUtteranceRef.current(said);
    } catch (e) {
      if (ac.signal.aborted || rec.current !== r) return;
      setError((e as Error).message);
      setState('error');
    } finally {
      if (finalReq.current === ac) {
        finalReq.current = null;
        processing.current = false;
        sync();
      }
    }
  }, [sync, answerName]);

  /** A throwaway transcript of the utterance so far, for live captions. */
  const runPartial = useCallback(async () => {
    const r = rec.current;
    if (!r || processing.current) return;

    partialReq.current?.abort();
    const ac = new AbortController();
    partialReq.current = ac;
    lastPartialAt.current = Date.now();

    try {
      /* Always Moonshine, even in online mode: a partial is overwritten a
         second later, so it must never cost a network hop or a metered call. */
      const t = await transcribe(r.peek(), 'moonshine', ac.signal);
      /* The live caption shows the request, not the "Hey Sakhi" in front of it. */
      const text = t?.text ? stripWake(t.text.trim()) : '';
      if (text && !ac.signal.aborted && capturing.current) {
        partialRef.current = text;
        setPartial(text);
      }
    } catch {
      /* A partial that fails is simply not shown. */
    } finally {
      if (partialReq.current === ac) partialReq.current = null;
    }
  }, []);

  const openMic = useCallback(async () => {
    if (rec.current) return;

    /* Opened by the wake word: take over its running recorder, which holds the
       name and whatever was said after it — no gap, nothing lost. */
    const handed = takeHandedMic();
    const r = handed?.rec ?? new PcmRecorder();
    rec.current = r;
    if (!handed) {
      try {
        await r.start();
      } catch {
        if (rec.current !== r) return;
        rec.current = null;
        setError('Microphone access denied — enable it in your system settings.');
        setState('error');
        return;
      }
    }
    if (rec.current !== r) { r.stop(); return; }

    const detector = new Vad({ sampleRate: SAMPLE_RATE });
    vad.current = detector;

    if (handed) {
      r.trimTo(Math.round(SAMPLE_RATE * 2.6));
      seeded.current = true;
      /* Held as one utterance: the tick must not trim it while the VAD is
         still catching up with someone already mid-sentence. */
      capturing.current = true; setHearing(true);
      seedTimer.current = window.setTimeout(() => {
        seedTimer.current = null;
        if (!seeded.current || vad.current?.active) return; // still talking: the VAD ends it
        if (handed.rest) { void flush(); return; }            // the request was already said
        /* Only the name. Nothing to send — answer, and wait for the request. */
        seeded.current = false;
        capturing.current = false; setHearing(false);
        rec.current?.trimTo(PREROLL_SAMPLES);
        answerName();
      }, NAME_ONLY_MS);
    }

    detector.onSpeechStart = () => {
      /* Speech again before the deferred flush ran: this is the same sentence
         carrying on after a pause, so cancel the end and keep the buffer. */
      if (flushTimer.current !== null) {
        window.clearTimeout(flushTimer.current);
        flushTimer.current = null;
      }
      /* The wake word's buffer joins this utterance rather than being judged
         on its own. */
      if (seedTimer.current !== null) {
        window.clearTimeout(seedTimer.current);
        seedTimer.current = null;
      }
      capturing.current = true; setHearing(true);

      /* Talking over the assistant stops it dead. The buffer at this instant
         is mostly loudspeaker echo, so it is cut back to a short pre-roll —
         enough to keep the first syllable, not enough to transcribe Sakhi. */
      if (speakingNow.current && bargeRef.current) {
        out.current?.stop();
        rec.current?.trimTo(Math.round(SAMPLE_RATE * 0.25));
        setState('interrupted');
        window.setTimeout(sync, 220);
        return;
      }
      sync();
    };

    detector.onSpeechEnd = () => {
      /* `capturing` deliberately stays true until the flush actually runs, so
         the tick below does not trim away the audio during the grace window. */
      const grace = looksIncomplete(partialRef.current) ? INCOMPLETE_GRACE_MS : 0;
      if (flushTimer.current !== null) window.clearTimeout(flushTimer.current);
      flushTimer.current = window.setTimeout(() => {
        flushTimer.current = null;
        void flush();
      }, grace);
    };

    setError(null);
    sync();

    timer.current = window.setInterval(() => {
      const cur = rec.current;
      const v = vad.current;
      if (!cur || !v || processing.current) return;

      /* Only a clearly present voice may interrupt playback. */
      v.sensitivity = speakingNow.current && bargeRef.current ? BARGE_SENSITIVITY : 1;

      const fr = v.push(cur.tail(FRAME_SAMPLES), TICK_MS);
      /* Loudness for the meter: eased, and only a few times a second. While
         Sakhi speaks it is her voice, read off the output, not the mic. */
      if (onLevelRef.current) {
        let target = Math.min(1, Math.pow(fr.rms / 0.07, 0.6));
        if (speakingNow.current) {
          const an = out.current?.analyser;
          target = 0;
          if (an) {
            if (!outWave.current || outWave.current.length !== an.fftSize) outWave.current = new Uint8Array(an.fftSize);
            const w = outWave.current;
            an.getByteTimeDomainData(w);
            let sum = 0;
            for (let i = 0; i < w.length; i++) { const d = (w[i] - 128) / 128; sum += d * d; }
            target = Math.min(1, Math.pow(Math.sqrt(sum / w.length) / 0.12, 0.7));
          }
        }
        levelSmooth.current += (target - levelSmooth.current) * (target > levelSmooth.current ? 0.6 : 0.25);
        const now = Date.now();
        if (now - levelAt.current >= 80) {
          levelAt.current = now;
          onLevelRef.current(Math.round(levelSmooth.current * 100) / 100);
        }
      }

      if (v.active || capturing.current) {
        utteranceMs.current += TICK_MS;

        /* Partials are for the user's own words. Running one over playback
           would transcribe the echo and fight Kokoro for the CPU. */
        if (
          !speakingNow.current &&
          utteranceMs.current >= PARTIAL_AFTER_MS &&
          !partialReq.current &&
          Date.now() - lastPartialAt.current >= PARTIAL_EVERY_MS
        ) {
          void runPartial();
        }
        return;
      }

      /* Between utterances the buffer is held down to the pre-roll, so a call
         left open in a quiet room does not grow without bound. */
      if (cur.length > PREROLL_SAMPLES * 2) cur.trimTo(PREROLL_SAMPLES);
    }, TICK_MS);
  }, [flush, runPartial, sync, answerName]);

  const closeMic = useCallback(() => {
    if (timer.current !== null) window.clearInterval(timer.current);
    timer.current = null;
    if (flushTimer.current !== null) window.clearTimeout(flushTimer.current);
    flushTimer.current = null;
    if (seedTimer.current !== null) window.clearTimeout(seedTimer.current);
    seedTimer.current = null;
    seeded.current = false;
    partialReq.current?.abort();
    partialReq.current = null;
    finalReq.current?.abort();
    finalReq.current = null;
    processing.current = false;
    rec.current?.stop();
    rec.current = null;
    vad.current = null;
    capturing.current = false; setHearing(false);
    utteranceMs.current = 0;
  }, []);

  /* Open and close the microphone with the call itself. It stays open for the
     whole call, playback included — that is what makes barge-in possible. */
  useEffect(() => {
    if (!active) {
      closeMic();
      output.stop();
      processing.current = false;
      speakingNow.current = false;
      held.current = null;
      spokenPrefix.current = '';
      askedFor.current = undefined;
      setState('idle');
      setPartial('');
      setHeard('');
      setError(null);
      setNotice(null);
      return;
    }
    /* Whatever answer is already showing came from the chat, not this call. */
    inherited.current = replyRef.current || null;
    /* Playback is created outside a user gesture, so the context starts
       suspended; the click that opened the call is the gesture that frees it. */
    void output.unlock();
    void openMic();
    return closeMic;
  }, [active, openMic, closeMic, output]);

  /* ─── SPEAKING THE REPLY ────────────────────────────────────────── */

  /**
   * Feed the answer to the speaker as it is written.
   *
   * The prefix check is what detects a new turn: while one answer grows, each
   * render's text still starts with everything already spoken, so only the
   * new suffix is pushed. When the backend resets for the next turn the text
   * no longer extends what came before, and a fresh utterance begins.
   */
  useEffect(() => {
    if (!active) return;
    const text = reply ?? '';

    if (!text) {
      spokenPrefix.current = '';
      inherited.current = null;
      return;
    }
    /* Still the chat's answer (or the rest of it streaming in): stay quiet.
       The first reply that does not extend it is this call's own. */
    if (inherited.current !== null) {
      if (text.startsWith(inherited.current)) {
        inherited.current = text;
        return;
      }
      inherited.current = null;
    }
    if (spokenPrefix.current === '') {
      if (acked.current && output.speaking) output.carryOn();
      else output.begin();
      acked.current = false;
    } else if (!text.startsWith(spokenPrefix.current)) {
      output.begin();
      spokenPrefix.current = '';
    }

    const delta = text.slice(spokenPrefix.current.length);
    if (delta) {
      spokenPrefix.current = text;
      output.push(delta);
    }
  }, [reply, active, output]);

  useEffect(() => {
    if (!active || !replyDone || inherited.current !== null) return;
    output.finish();
  }, [replyDone, active, output]);

  /**
   * Speak the permission question.
   *
   * Showing a card and waiting is fine when someone is at the keyboard; in a
   * hands-free call it just looks like the agent stopped. The question is
   * asked out loud, and because the microphone never closes, the answer can
   * be spoken over it.
   */
  useEffect(() => {
    if (!active || !pendingPermissionId || !pendingPermissionPrompt) return;
    if (askedFor.current === pendingPermissionId) return;
    askedFor.current = pendingPermissionId;

    output.begin();
    output.push(pendingPermissionPrompt);
    output.finish();
  }, [active, pendingPermissionId, pendingPermissionPrompt, output]);

  /* An utterance captured mid-turn goes as soon as the backend is free. */
  useEffect(() => {
    if (!active || busy || !held.current) return;
    const text = held.current;
    held.current = null;
    void onUtteranceRef.current(text);
  }, [busy, active]);

  /* Reflect backend work in the call state, so the overlay is never idle
     while a turn is genuinely running. */
  useEffect(() => { if (active) sync(); }, [busy, activity, pendingPermissionId, active, sync]);

  useEffect(() => () => { closeMic(); }, [closeMic]);

  return {
    end: useCallback(() => { output.stop(); closeMic(); }, [output, closeMic]),
    state,
    /** The last complete thing the user said. */
    heard,
    /** Live transcript of what is being said right now. */
    partial,
    error,
    notice,
    /** True while audio is actually playing. */
    speaking: state === 'speaking',
    /** The user is talking right now (speech detected, not yet sent). */
    hearing,
    /** Drives the orb from the spoken audio rather than a timer. */
    outputAnalyser: output.analyser,
    /**
     * Says a short acknowledgement straight away — "Just a minute, boss, I'm
     * reading the screen" — while the request is worked on. The answer then
     * follows on from it rather than cutting it off.
     */
    acknowledge: useCallback((text: string) => {
      if (speakingNow.current || !text) return;
      output.begin();
      output.push(text);
      output.finish();
      acked.current = true;
    }, [output]),
    /** Interrupts the assistant mid-sentence and listens again. */
    interrupt: useCallback(() => {
      output.stop();
      vad.current?.reset();
      sync();
    }, [output, sync]),
    /**
     * "I'm done" — the pause button. Sends what has been said right now rather
     * than waiting out the second of silence that normally ends a sentence.
     * False when nothing was being said, so the caller can end the call.
     */
    finishNow: useCallback((): boolean => {
      if (seedTimer.current !== null) { window.clearTimeout(seedTimer.current); seedTimer.current = null; }
      if (flushTimer.current !== null) { window.clearTimeout(flushTimer.current); flushTimer.current = null; }
      if (!capturing.current && !seeded.current) return false;
      vad.current?.reset();
      void flush();
      return true;
    }, [flush]),
  };
}
