import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { PauseIcon, PlayIcon } from 'lucide-react';
import { currentSpeech, onSpeech, type SpeechSnapshot } from '../../speech';
import './TranscriptViewer.css';

/**
 * The answer being read aloud, the way ElevenLabs UI's TranscriptViewer shows
 * it: the words light up as they are spoken, a scrub bar you can drag, and a
 * play / pause button underneath. Skeleton lines while the voice is still
 * being made.
 *
 * Kokoro gives the whole answer as one audio file but no per-word timings,
 * so each word's moment is estimated from its share of the text (longer
 * words take longer, sentence ends pause). Close enough to follow along; the
 * audio itself is never touched except to play, pause and seek it.
 */

export interface TimedWord { text: string; start: number; end: number; space: string }

/** Splits text into words with estimated start/end as fractions of the whole (0..1). */
export function timeWords(text: string): TimedWord[] {
  const parts = text.match(/\S+\s*/g) ?? [];
  const weight = (w: string) => w.trim().length + 1.2 + (/[.!?]["')\]]?\s*$/.test(w) ? 5 : /[,;:]\s*$/.test(w) ? 2.5 : 0);
  const total = parts.reduce((n, w) => n + weight(w), 0) || 1;
  let at = 0;
  return parts.map((w) => {
    const start = at / total;
    at += weight(w);
    return { text: w.trimEnd(), space: w.slice(w.trimEnd().length), start, end: at / total };
  });
}

/** What is heard, without the markdown around it: no #, **, `, | or link targets. */
export function plainSpoken(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, ' ')
    .replace(/\|/g, ' ')
    .replace(/(\*\*|__|\*|_|~~|`)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The current speech, kept in step with speech.ts. */
export function useSpeech(): SpeechSnapshot {
  const [s, setS] = useState(currentSpeech());
  useEffect(() => onSpeech(setS), []);
  return s;
}

const stamp = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

/** Words of `text` coloured by progress (0..1). Shared with the island's live caption. */
export function TranscriptWords({ words, progress, className = '' }: { words: TimedWord[]; progress: number; className?: string }) {
  return (
    <p className={`tv-words ${className}`}>
      {words.map((w, i) => {
        const state = progress >= w.end ? 'is-spoken' : progress >= w.start ? 'is-current' : 'is-unspoken';
        return <span key={i} className={`tv-word ${state}`}>{w.text}{w.space}</span>;
      })}
    </p>
  );
}

export function TranscriptViewer({ text }: { text: string }) {
  const speech = useSpeech();
  const mine = speech.text === text || (!!speech.text && text.startsWith(speech.text.slice(0, 40)));
  const el = mine ? speech.el : null;
  const words = useMemo(() => timeWords(plainSpoken(text)), [text]);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [drag, setDrag] = useState<number | null>(null);
  const bar = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!el) { setTime(0); setPlaying(false); return; }
    let raf = 0;
    const loop = () => { setTime(el.currentTime); raf = requestAnimationFrame(loop); };
    const sync = () => { setDuration(Number.isFinite(el.duration) ? el.duration : 0); setPlaying(!el.paused && !el.ended); };
    el.addEventListener('loadedmetadata', sync); el.addEventListener('play', sync); el.addEventListener('pause', sync); el.addEventListener('durationchange', sync);
    sync(); raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); el.removeEventListener('loadedmetadata', sync); el.removeEventListener('play', sync); el.removeEventListener('pause', sync); el.removeEventListener('durationchange', sync); };
  }, [el]);

  const loading = mine && speech.loading;
  const shown = drag ?? time;
  const progress = duration ? Math.min(1, shown / duration) : 0;
  const frac = (x: number) => { const r = bar.current?.getBoundingClientRect(); return r && r.width ? Math.min(1, Math.max(0, (x - r.left) / r.width)) : 0; };
  const down = (e: ReactPointerEvent<HTMLDivElement>) => { if (!el || !duration) return; e.currentTarget.setPointerCapture(e.pointerId); setDrag(frac(e.clientX) * duration); };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => { if (drag !== null) setDrag(frac(e.clientX) * duration); };
  const up = (e: ReactPointerEvent<HTMLDivElement>) => { if (drag === null || !el) return; el.currentTime = frac(e.clientX) * duration; setDrag(null); };
  const toggle = () => { if (!el) return; if (el.paused) void el.play(); else el.pause(); };

  if (!mine) return null;
  return (
    <div className="tv" role="region" aria-label="Reading aloud">
      {loading || !el ? (
        <div className="tv-skeleton" aria-label="Preparing the voice">
          <i style={{ width: '100%' }} /><i style={{ width: '55%', marginBottom: 14 }} /><i className="tv-sk-bar" />
          <div className="tv-sk-times"><i /><i /></div>
        </div>
      ) : (
        <>
          <TranscriptWords words={words} progress={progress} />
          <div className="tv-scrub">
            <div ref={bar} className={`tv-track ${drag !== null ? 'is-dragging' : ''}`} role="slider" aria-label="Position" tabIndex={0}
              aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(shown)}
              onKeyDown={(e) => { if (!el) return; if (e.key === 'ArrowRight') el.currentTime = Math.min(duration, el.currentTime + 5); if (e.key === 'ArrowLeft') el.currentTime = Math.max(0, el.currentTime - 5); }}
              onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => setDrag(null)}>
              <span className="tv-fill" style={{ width: `${progress * 100}%` }} />
              <span className="tv-thumb" style={{ left: `${progress * 100}%` }} />
            </div>
            <div className="tv-times"><span>{stamp(shown)}</span><span>{stamp(duration)}</span></div>
          </div>
        </>
      )}
      <button type="button" className="tv-play" onClick={toggle} disabled={!el}>
        {playing ? <><PauseIcon size={16} /> Pause</> : <><PlayIcon size={16} /> Play</>}
      </button>
    </div>
  );
}
