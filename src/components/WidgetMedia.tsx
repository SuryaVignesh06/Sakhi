import { useEffect, useState } from 'react';
import { Globe, Music, Play, Pause, SkipBack, SkipForward, X } from 'lucide-react';
import { connect, type NowPlaying } from '../connect/api';

export function useWidgetMedia(enabled = true) {
  const [media, setMedia] = useState<NowPlaying>({ active: false });
  useEffect(() => {
    if (!enabled) { setMedia({ active: false }); return; }
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController;
    let polling = false;
    let refreshPending = false;
    let streaming = false;
    let revision = 0;
    const apply = (next: NowPlaying) => setMedia(previous => {
      const sameTrack = next.active && previous.active && next.title && next.title === previous.title &&
        next.artist === previous.artist && next.album === previous.album &&
        (next.sessionId ?? next.app) === (previous.sessionId ?? previous.app);
      return sameTrack && !next.artwork && previous.artwork ? { ...next, artwork: previous.artwork } : next;
    });
    const poll = async () => {
      if (polling) { refreshPending = true; return; }
      polling = true;
      controller = new AbortController();
      const version = revision;
      const timeout = setTimeout(() => controller.abort(), 15000);
      try {
        const next = await connect.mediaNow(controller.signal);
        if (alive && version === revision) apply(next);
      }
      catch { if (alive && version === revision && !streaming) setMedia({ active: false }); }
      finally { clearTimeout(timeout); polling = false; }
      if (alive) timer = setTimeout(poll, refreshPending ? 0 : streaming ? 30_000 : 1500);
      refreshPending = false;
    };
    const refresh = () => { clearTimeout(timer); void poll(); };
    const closeStream = connect.mediaStream(next => {
      if (!alive) return;
      streaming = true; revision++; apply(next);
    }, () => { if (alive) { streaming = false; refresh(); } });
    window.addEventListener('sakhi:media-refresh', refresh);
    void poll();
    return () => { alive = false; closeStream(); clearTimeout(timer); controller?.abort(); window.removeEventListener('sakhi:media-refresh', refresh); };
  }, [enabled]);
  return media;
}

// A browser session is not necessarily YouTube: only use its logo when the
// session metadata actually identifies the service.
export function mediaApp(media: NowPlaying) {
  const source = `${media.app ?? ''} ${media.album ?? ''} ${media.artist ?? ''}`.toLowerCase();
  if (source.includes('youtube')) return 'YouTube';
  if (source.includes('spotify')) return 'Spotify';
  if (/msedge/i.test(source)) return 'Edge';
  if (/chrome/i.test(source)) return 'Chrome';
  return media.app?.split(/[!\\.]/).filter(Boolean).pop() || 'Media';
}

export function AppMark({ media }: { media: NowPlaying }) {
  const app = mediaApp(media);
  return <span className={`di-app-mark app-${app.toLowerCase()}`} aria-label={app}>
    {app === 'YouTube' ? <svg viewBox="0 0 28 28" aria-hidden="true"><rect x="2" y="6" width="24" height="16" rx="5" fill="#ff0033" /><path d="m12 10 7 4-7 4z" fill="white" /></svg>
      : app === 'Spotify' ? <svg viewBox="0 0 28 28" aria-hidden="true"><circle cx="14" cy="14" r="12" fill="#1ed760" /><g fill="none" stroke="#08150d" strokeWidth="1.8" strokeLinecap="round"><path d="M7 11q8-3 15 1M8 15q7-2 12 1M9 19q6-2 10 0" /></g></svg>
      : app === 'Chrome' ? <svg viewBox="0 0 28 28" aria-hidden="true"><circle cx="14" cy="14" r="12" fill="#ea4335" /><path d="M14 14h12a12 12 0 0 1-18 10z" fill="#34a853" /><path d="m14 14-6 10A12 12 0 0 1 3.6 8h17z" fill="#fbbc05" /><circle cx="14" cy="14" r="5.3" fill="#4285f4" stroke="white" strokeWidth="1.3" /></svg>
      : app === 'Edge' ? <svg viewBox="0 0 28 28" aria-hidden="true"><path d="M26 16c0 8-13 13-20 5C-3 12 5 1 15 2c8 0 12 6 11 12-1-5-9-7-13-3-5 5 2 11 9 7l-2 5c-8 3-13-1-12-6 2 5 14 6 18-1" fill="#0ac4aa" /><path d="M26 16c-4 9-16 6-18 1 0-5 7-8 11-4-6-1-6 4-2 5 4 1 7 0 9-2" fill="#087dd7" /></svg>
      : <Globe size={18} />}

  </span>;
}

export function MediaArt({ media, large = false }: { media: NowPlaying; large?: boolean }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [media.artwork]);
  return <span className={`di-media-art ${large ? 'is-large' : ''}`}>
    {media.artwork && !failed
      ? <img src={media.artwork} alt={media.title ? `${media.title} artwork` : 'Song artwork'} draggable={false} onError={() => setFailed(true)} />
      : <Music size={large ? 26 : 15} aria-label="Song artwork unavailable" />}
  </span>;
}

export function MediaBeat({ playing }: { playing: boolean }) {
  return <span className={`di-beat ${playing ? '' : 'is-paused'}`} aria-hidden="true">
    {[0, 1, 2, 3, 4, 5, 6].map(i => <i key={i} style={{ animationDelay: `${-i * .17}s`, animationDuration: `${.65 + (i % 3) * .19}s` }} />)}
  </span>;
}

export function WidgetMediaPanel({ media, onClose, onControl, origin }: { media: NowPlaying; onClose?: () => void; onControl?: (op: string) => Promise<void>; origin?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const playing = media.status === 'Playing';
  const act = async (op: string) => {
    setBusy(true); setError('');
    try {
      if (onControl) await onControl(op);
      else {
        const result = await connect.media(op, { sessionId: media.sessionId });
        if (!result.done) setError('This player could not accept the control.');
        else window.dispatchEvent(new Event('sakhi:media-refresh'));
      }
    } catch { setError('Playback control is unavailable.'); }
    finally { setBusy(false); }
  };
  const progress = media.duration ? Math.min(100, Math.max(0, (media.position ?? 0) / media.duration * 100)) : null;
  const stamp = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
  return <div className="di-music-widget di-player-horizontal">
    {onClose && <button className="di-player-close" onClick={onClose} aria-label="Close player"><X size={13} /></button>}
    <div className="di-player-cover"><MediaArt media={media} large /><span className="di-cover-service"><AppMark media={media} /></span></div>
    <div className="di-music-info"><span className="di-music-title">{media.title || 'Now playing'}</span>{media.album && <span className="di-music-album">{media.album}</span>}<span className="di-music-artist">{media.artist || 'Current media session'}</span><span className="di-panel-eyebrow">{origin ? `${origin} · ` : ''}{mediaApp(media)}</span></div>
    <div className="di-music-controls">
      <button disabled={busy || media.canPrev === false} onClick={() => void act('previous')} aria-label="Previous track"><SkipBack size={17} fill="currentColor" /></button>
      <button className="di-play-toggle" disabled={busy} onClick={() => void act('playpause')} aria-label={playing ? 'Pause media' : 'Play media'}>{playing ? <Pause size={19} fill="currentColor" /> : <Play className="di-play-icon" size={19} fill="currentColor" />}</button>
      <button disabled={busy || media.canNext === false} onClick={() => void act('next')} aria-label="Next track"><SkipForward size={17} fill="currentColor" /></button>
    </div>
    {progress !== null && <div className="di-player-timeline"><span>{stamp(media.position ?? 0)}</span><div className="di-media-progress" role="progressbar" aria-label="Playback position" aria-valuenow={Math.round(progress)} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${progress}%` }} /></div><span>-{stamp(Math.max(0, (media.duration ?? 0) - (media.position ?? 0)))}</span></div>}
    {error && <span className="di-panel-status" role="status">{error}</span>}
  </div>;
}
