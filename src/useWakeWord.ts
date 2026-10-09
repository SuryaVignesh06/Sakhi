import { useEffect, useRef, useState } from 'react';
import { API_BASE } from './api';
import { PcmRecorder, SAMPLE_RATE, handOffMic, hasSpeech, transcribe } from './speech';
import { matchesWake, stripWake } from '../server/src/audio/wakeWord';
import { wakeWindow } from '../server/src/audio/wakeWindow';
export { matchesWake } from '../server/src/audio/wakeWord';

// Detection stays local. Each effect owns its microphone and requests, so
// StrictMode, stopping a call, and delayed model responses cannot revive it.
export function useWakeWord(enabled: boolean, onWake: (rest: string) => void) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onWakeRef = useRef(onWake);
  onWakeRef.current = onWake;

  useEffect(() => {
    if (!enabled) { setListening(false); return; }
    let disposed = false, starting = false, busy = false, handed = false;
    let recorder: PcmRecorder | null = null;
    let request: AbortController | null = null;
    let deadline: number | undefined;
    const keep = SAMPLE_RATE * 2;
    let submittedSamples = 0;
    const release = () => {
      request?.abort();
      window.clearTimeout(deadline);
      recorder?.stop();
      recorder = null;
      setListening(false);
    };
    const start = async () => {
      if (disposed || starting || recorder || handed) return;
      starting = true;
      const controller = request = new AbortController();
      deadline = window.setTimeout(() => controller.abort(), 3000);
      try {
        // Preload is a lightweight reachability check that also warms the
        // local recogniser. Do not repeatedly reopen the mic while API is down.
        const response = await fetch(`${API_BASE}/api/speech/preload`, { method: 'POST', signal: controller.signal });
        if (!response.ok) throw new Error('Speech backend unavailable');
        window.clearTimeout(deadline);
        if (disposed) return;
        const mic = new PcmRecorder();
        recorder = mic; // Cleanup can cancel getUserMedia while it is pending.
        await mic.start();
        if (disposed) { mic.stop(); return; }
        setListening(true);
        setError(null);
      } catch (reason) {
        if (!disposed) {
          release();
          setError(reason instanceof DOMException && reason.name === 'NotAllowedError'
            ? 'Allow microphone access to enable Hey Saki.'
            : 'Wake word paused — microphone or local speech backend unavailable.');
        }
      } finally {
        window.clearTimeout(deadline);
        starting = false;
      }
    };
    const tick = window.setInterval(() => {
      const mic = recorder;
      if (!mic || starting || disposed || handed) return;
      // Bound memory even while a cold model is loading. Copy only the tail.
      if (mic.length > keep * 2) mic.trimTo(keep);
      if (busy || mic.length < SAMPLE_RATE * 0.4) return;
      const fresh = mic.totalSamples - submittedSamples;
      if (fresh < SAMPLE_RATE * 0.2 || !hasSpeech(mic.tail(Math.min(fresh, keep)))) return;
      const pcm = wakeWindow(mic.tail(keep));
      if (!hasSpeech(pcm)) return;
      submittedSamples = mic.totalSamples;
      busy = true;
      const controller = request = new AbortController();
      deadline = window.setTimeout(() => controller.abort(), 20000);
      void transcribe(pcm, 'moonshine', controller.signal).then(result => {
        if (disposed || controller.signal.aborted || recorder !== mic) return;
        if (!matchesWake(result?.text ?? '')) return;
        const rest = stripWake(result!.text);
        recorder = null;
        handed = true;
        setListening(false);
        handOffMic({ rec: mic, rest });
        onWakeRef.current(rest);
      }).catch(() => {
        if (!disposed) {
          release();
          setError('Wake word paused — local speech recognition unavailable. Retrying.');
        }
      }).finally(() => {
        window.clearTimeout(deadline);
        busy = false;
      });
    }, 100);
    void start();
    const retry = window.setInterval(() => { if (!busy) void start(); }, 5000);
    return () => {
      disposed = true;
      window.clearInterval(tick);
      window.clearInterval(retry);
      release();
    };
  }, [enabled]);

  return { listening, error };
}
export default useWakeWord;
