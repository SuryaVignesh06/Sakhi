import React, { useEffect, useRef, useState } from 'react';
import { Play, Pause, SkipBack, SkipForward, Music2 } from 'lucide-react';
import { connect, type NowPlaying } from '../connect/api';

/**
 * What is playing on the laptop, and control of it.
 *
 * Reads Windows' own media-session layer, so it reflects whatever holds the
 * media keys — Spotify, a film, or a YouTube tab in Chrome or Edge. The user's
 * ask was exactly that: play a song on YouTube on the laptop and get
 * play / pause / skip on the phone, without a browser on the phone in the way.
 *
 * It renders nothing until something is actually playing, so it never sits on
 * the home screen as dead chrome. It polls slowly (2s) because a title does
 * not change often; a press updates it immediately rather than waiting for the
 * next poll.
 */
export default function MediaBar() {
  const [np, setNp] = useState<NowPlaying | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  const refresh = async () => {
    try { const r = await connect.mediaNow(); if (alive.current) setNp(r); }
    catch { if (alive.current) setNp(null); }
  };

  useEffect(() => {
    alive.current = true;
    void refresh();
    const t = setInterval(refresh, 2000);
    return () => { alive.current = false; clearInterval(t); };
  }, []);

  if (!np?.active || (!np.title && !np.artist)) return null;

  const playing = (np.status ?? '').toLowerCase() === 'playing';

  const act = async (op: string) => {
    setBusy(true);
    try { await connect.media(op); } catch { /* surfaced by the next poll */ }
    /* Reflect the press at once; the poll will correct it if the app disagreed. */
    if (op === 'playpause') setNp((p) => (p ? { ...p, status: playing ? 'Paused' : 'Playing' } : p));
    setTimeout(refresh, 350);
    setBusy(false);
  };

  const pct = np.duration && np.position ? Math.max(0, Math.min(100, (np.position / np.duration) * 100)) : null;

  return (
    <section className="mb-media" aria-label="Now playing">
      <span className="mb-media-icon"><Music2 size={16} strokeWidth={1.5} /></span>
      <div className="mb-media-meta">
        <span className="mb-media-title">{np.title || 'Playing'}</span>
        <span className="mb-media-sub">{[np.artist, appLabel(np.app)].filter(Boolean).join(' · ')}</span>
        {pct !== null ? <span className="mb-media-track" aria-hidden="true"><i style={{ width: `${pct}%` }} /></span> : null}
      </div>
      <div className="mb-media-ctl">
        <button type="button" onClick={() => void act('previous')} disabled={busy || np.canPrev === false} aria-label="Previous"><SkipBack size={18} strokeWidth={1.5} /></button>
        <button type="button" className="mb-media-play" onClick={() => void act('playpause')} disabled={busy} aria-label={playing ? 'Pause' : 'Play'}>
          {playing ? <Pause size={20} strokeWidth={1.5} /> : <Play size={20} strokeWidth={1.5} />}
        </button>
        <button type="button" onClick={() => void act('next')} disabled={busy || np.canNext === false} aria-label="Next"><SkipForward size={18} strokeWidth={1.5} /></button>
      </div>
    </section>
  );
}

/* App user-model ids are ugly ("...!Chrome", "Spotify.exe"); show the human bit. */
function appLabel(app?: string): string {
  if (!app) return '';
  const s = app.toLowerCase();
  if (s.includes('chrome')) return 'Chrome';
  if (s.includes('msedge') || s.includes('edge')) return 'Edge';
  if (s.includes('firefox')) return 'Firefox';
  if (s.includes('spotify')) return 'Spotify';
  if (s.includes('vlc')) return 'VLC';
  if (s.includes('zune') || s.includes('media.player')) return 'Media Player';
  const tail = app.split(/[\\/!.]/).filter(Boolean).pop() ?? '';
  return tail.replace(/\.exe$/i, '');
}
