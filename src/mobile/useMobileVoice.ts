import { useCallback, useRef, useState } from 'react';
import { PcmRecorder, transcribe } from '../speech';

/**
 * Voice on the phone.
 *
 * Recording goes to the same backend recogniser the desktop uses, so there is
 * one transcription path and offline mode still never sends audio to a cloud
 * service.
 *
 * ── The secure-context problem, stated plainly ──────────────────────
 *
 * `getUserMedia` is unavailable on an insecure origin, and a phone reaching
 * the desktop over the LAN is exactly that: `http://192.168.x.x`. Browsers
 * make no exception for private addresses.
 *
 * So `available` reports honestly rather than letting the button fail on tap,
 * and the UI keeps typing as a first-class path rather than a fallback. If the
 * user puts the app behind HTTPS or a tunnel, this starts working with no
 * further change.
 */

export type VoiceState = 'idle' | 'listening' | 'thinking' | 'error';

export function voiceAvailable(): boolean {
  return voiceUnavailableReason() === null;
}

export function voiceUnavailableReason(): string | null {
  const hasApi = typeof navigator.mediaDevices?.getUserMedia === 'function';
  if (hasApi && window.isSecureContext) return null;
  if (!window.isSecureContext) {
    return 'Your browser only allows the microphone on a secure connection, and this page is on plain http over your wifi. Typing works exactly the same way.';
  }
  return 'This browser will not give the page a microphone.';
}

export function useMobileVoice(onTranscript: (text: string) => void) {
  const [state, setState] = useState<VoiceState>('idle');
  const [error, setError] = useState<string | null>(null);
  const recorder = useRef<PcmRecorder | null>(null);

  const start = useCallback(async () => {
    if (state !== 'idle') return;
    const reason = voiceUnavailableReason();
    if (reason) { setError(reason); setState('error'); return; }

    setError(null);
    try {
      const rec = new PcmRecorder();
      recorder.current = rec;
      await rec.start();
      setState('listening');
    } catch (e) {
      recorder.current = null;
      setError(
        (e as Error).name === 'NotAllowedError'
          ? 'Microphone access was declined. You can allow it in your browser settings, or type instead.'
          : (e as Error).message
      );
      setState('error');
    }
  }, [state]);

  const stop = useCallback(async () => {
    const rec = recorder.current;
    if (!rec) { setState('idle'); return; }
    recorder.current = null;

    setState('thinking');
    try {
      const pcm = rec.stop();
      /* A tap rather than a hold produces a few milliseconds of nothing.
         Sending it would cost a round trip to be told there were no words. */
      if (!pcm || pcm.length < 4000) { setState('idle'); return; }

      const result = await transcribe(pcm, 'online');
      const text = result?.text?.trim();
      if (text) onTranscript(text);
      setState('idle');
    } catch (e) {
      setError((e as Error).message);
      setState('error');
    }
  }, [onTranscript]);

  const cancel = useCallback(() => {
    try { recorder.current?.stop(); } catch { /* already torn down */ }
    recorder.current = null;
    setState('idle');
  }, []);

  const dismissError = useCallback(() => { setError(null); setState('idle'); }, []);

  return { state, error, start, stop, cancel, dismissError, available: voiceAvailable() };
}
