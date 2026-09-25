import { useEffect, useRef, useState } from 'react';

/**
 * Reveals streamed text at a steady rate rather than in network-sized jumps.
 *
 * SSE deltas arrive in whatever chunks the provider happens to flush — one
 * word, then a whole paragraph, then nothing for half a second. Rendering
 * `session.response` directly meant the answer appeared to stutter and lurch.
 * This keeps a cursor into the text the server has already sent and walks it
 * forward on every frame, so the same bytes read as typing.
 *
 * It never invents text: the cursor only ever moves through characters that
 * have already arrived, and it catches up faster the further behind it falls,
 * so a long answer does not take a minute to draw.
 */
export function useSmoothStream(target: string, charsPerSecond = 420): string {
  const [shown, setShown] = useState('');
  const shownRef = useRef('');
  const targetRef = useRef(target);
  targetRef.current = target;

  /* A new turn, a regenerate, or any rewrite that is not an append starts
     over instead of trying to reconcile two different texts. */
  useEffect(() => {
    if (!target.startsWith(shownRef.current)) {
      shownRef.current = '';
      setShown('');
    }
  }, [target]);

  useEffect(() => {
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    if (reduced) {
      shownRef.current = targetRef.current;
      setShown(targetRef.current);
      return;
    }

    let raf = 0;
    let last = performance.now();

    const tick = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;

      const full = targetRef.current;
      const cur = shownRef.current;

      if (cur.length < full.length) {
        const behind = full.length - cur.length;
        const step = Math.max(1, Math.ceil((charsPerSecond + behind * 6) * dt));
        shownRef.current = full.slice(0, cur.length + step);
        setShown(shownRef.current);
      }

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [charsPerSecond]);

  return shown;
}

export default useSmoothStream;
