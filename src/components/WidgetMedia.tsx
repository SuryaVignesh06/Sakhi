import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Globe, Music, Play, Pause, SkipBack, SkipForward, X, RotateCcw, Share2 } from 'lucide-react';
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

/** YouTube's own mark, drawn large where a video thumbnail would have gone. */
const YouTubeLogo = ({ size }: { size: number }) => (
  <svg viewBox="0 0 28 20" width={size} height={size * 20 / 28} aria-label="YouTube" role="img">
    <rect x="0" y="0" width="28" height="20" rx="6" fill="#ff0033" /><path d="m11 5.6 8 4.4-8 4.4z" fill="#fff" />
  </svg>
);

export function MediaArt({ media, large = false }: { media: NowPlaying; large?: boolean }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [media.artwork]);
  /* A YouTube video shows YouTube, not a frame of the video; a song shows its cover. */
  if (mediaApp(media) === 'YouTube') return <span className={`di-media-art is-site ${large ? 'is-large' : ''}`}><YouTubeLogo size={large ? 44 : 18} /></span>;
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

/** Where playback is now: moved forward smoothly between the player's own updates. */
function useLivePosition(media: NowPlaying, playing: boolean): number {
  const received = useRef({ at: Date.now(), position: media.position ?? 0 });
  useEffect(() => { received.current = { at: media.positionAt ?? Date.now(), position: media.position ?? 0 }; }, [media.position, media.positionAt, media.title]);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!playing) return;
    const t = window.setInterval(() => tick((n) => n + 1), 250);
    return () => window.clearInterval(t);
  }, [playing]);
  const base = received.current.position + (playing ? Math.max(0, Date.now() - received.current.at) / 1000 : 0);
  return Math.min(media.duration ?? base, Math.max(0, base));
}

export function WidgetMediaPanel({ media, onClose, onControl, origin }: { media: NowPlaying; onClose?: () => void; onControl?: (op: string) => Promise<void>; origin?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /* Shown at once on a tap; the player's own report takes over when it arrives. */
  const [optimistic, setOptimistic] = useState<{ status: string; until: number } | null>(null);
  const reported = media.status;
  useEffect(() => { setOptimistic(null); }, [reported, media.title]);
  const status = optimistic && optimistic.until > Date.now() ? optimistic.status : reported;
  const playing = status === 'Playing';
  const position = useLivePosition(media, playing);
  const [drag, setDrag] = useState<number | null>(null);
  const [seekTo, setSeekTo] = useState<{ seconds: number; until: number } | null>(null);
  const bar = useRef<HTMLDivElement>(null);

  const send = async (op: string, body: { seconds?: number } = {}) => {
    const result = await connect.media(op, { sessionId: media.sessionId, ...body });
    if (!result.done) throw new Error('This player could not accept the control.');
    window.dispatchEvent(new Event('sakhi:media-refresh'));
  };
  const act = async (op: string) => {
    setBusy(true); setError('');
    if (op === 'playpause') setOptimistic({ status: playing ? 'Paused' : 'Playing', until: Date.now() + 2500 });
    if (op === 'stop') setOptimistic({ status: 'Stopped', until: Date.now() + 2500 });
    try {
      if (onControl) await onControl(op);
      else await send(op);
    } catch (e) { setOptimistic(null); setError((e as Error).message || 'Playback control is unavailable.'); }
    finally { setBusy(false); }
  };

  const duration = media.duration ?? 0;
  const seekable = duration > 0 && media.canSeek !== false && !onControl;
  const fraction = (clientX: number) => {
    const r = bar.current?.getBoundingClientRect();
    return r && r.width ? Math.min(1, Math.max(0, (clientX - r.left) / r.width)) : 0;
  };
  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!seekable) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag(fraction(e.clientX) * duration);
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => { if (drag !== null) setDrag(fraction(e.clientX) * duration); };
  const onUp = async (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag === null) return;
    const seconds = fraction(e.clientX) * duration;
    setDrag(null);
    setSeekTo({ seconds, until: Date.now() + 2500 });
    try { await send('seek', { seconds }); } catch (x) { setSeekTo(null); setError((x as Error).message); }
  };
  const nudge = (d: number) => {
    if (!seekable) return;
    const seconds = Math.min(duration, Math.max(0, shown + d));
    setSeekTo({ seconds, until: Date.now() + 2500 });
    void send('seek', { seconds }).catch(() => setSeekTo(null));
  };
  const shown = drag ?? (seekTo && seekTo.until > Date.now() ? seekTo.seconds : position);
  const progress = duration ? Math.min(100, Math.max(0, shown / duration * 100)) : null;
  const stamp = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
  const [shareFeedback, setShareFeedback] = useState(false);

  const displayTitle = media.title || (media.active ? 'Now playing' : 'Nothing playing');
  const displayArtist = media.artist || (media.active ? 'Current media session' : 'Start playback in a media app');
  useEffect(() => {
    if (!shareFeedback) return;
    const timer = setTimeout(() => setShareFeedback(false), 2000);
    return () => clearTimeout(timer);
  }, [shareFeedback]);

  const handleShare = async () => {
    try {
      const shareText = `${displayTitle} · ${displayArtist}`;
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard is unavailable.');
      await navigator.clipboard.writeText(shareText);
      setShareFeedback(true);
    } catch {
      setError('Could not copy track details.');
    }
  };

  const youtube = mediaApp(media) === 'YouTube';
  return (
    <div className="di-music-widget di-player-horizontal di-liquid-glass-card">
      {onClose && <button className="di-player-close" onClick={onClose} aria-label="Close player"><X size={13} /></button>}

      {/* Top Row: Squircle Artwork + Song Metadata */}
      <div className="di-player-cover">
        <MediaArt media={media} large />
        {!youtube && <span className="di-cover-service"><AppMark media={media} /></span>}
      </div>

      <div className="di-music-info">
        <span className="di-music-title">{displayTitle}</span>
        {media.album && <span className="di-music-album">{media.album}</span>}
        <span className="di-music-artist">{displayArtist}</span>
        <span className="di-panel-eyebrow">
          {origin ? `${origin} · ` : ''}{mediaApp(media)}{status === 'Stopped' ? ' · stopped' : ''}
        </span>
      </div>

      {/* Middle Row: Continuous Timeline with Scrubber Knob */}
      {progress !== null && <div className="di-player-timeline">
        <span className="di-time-stamp">{stamp(shown)}</span>
        <div
          ref={bar}
          className={`di-media-progress ${seekable ? 'is-seekable' : ''} ${drag !== null ? 'is-dragging' : ''}`}
          role="slider"
          aria-label="Playback position"
          aria-valuenow={Math.round(shown)}
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-disabled={!seekable}
          tabIndex={seekable ? 0 : -1}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') { e.preventDefault(); nudge(5); }
            else if (e.key === 'ArrowLeft') { e.preventDefault(); nudge(-5); }
          }}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={(e) => void onUp(e)}
          onPointerCancel={() => setDrag(null)}
        >
          <i className="di-progress-fill" style={{ width: `${progress}%` }} />
          <b className="di-progress-knob" style={{ left: `${progress}%` }} aria-hidden="true" />
        </div>
        <span className="di-time-stamp di-time-remaining" aria-label="Time remaining">
          −{stamp(Math.max(0, duration - shown))}
        </span>
      </div>}

      {/* Bottom Row: Transport Controls (Replay, Prev, Play/Pause, Next, AirPlay/Share) */}
      <div className="di-music-controls">
        <button
          type="button"
          className="di-ctrl-btn di-ctrl-replay"
          disabled={busy || !seekable}
          onClick={() => nudge(-15)}
          title="Replay 15s"
          aria-label="Replay 15 seconds"
        >
          <RotateCcw size={18} strokeWidth={2.2} />
        </button>

        <button
          type="button"
          className="di-ctrl-btn di-ctrl-prev"
          disabled={busy || media.active === false || media.canPrev === false}
          onClick={() => void act('previous')}
          title="Previous track"
          aria-label="Previous track"
        >
          <SkipBack size={20} fill="currentColor" strokeWidth={1} />
        </button>

        <button
          type="button"
          className="di-play-toggle di-ctrl-play"
          disabled={busy || media.active === false}
          onClick={() => void act('playpause')}
          aria-label={playing ? 'Pause media' : 'Play media'}
          title={playing ? 'Pause' : 'Play'}
        >
          {playing ? <Pause size={22} fill="currentColor" strokeWidth={1} /> : <Play className="di-play-icon" size={22} fill="currentColor" strokeWidth={1} />}
        </button>

        <button
          type="button"
          className="di-ctrl-btn di-ctrl-next"
          disabled={busy || media.active === false || media.canNext === false}
          onClick={() => void act('next')}
          title="Next track"
          aria-label="Next track"
        >
          <SkipForward size={20} fill="currentColor" strokeWidth={1} />
        </button>

        <button
          type="button"
          className="di-ctrl-btn di-ctrl-airplay"
          onClick={() => void handleShare()}
          disabled={!media.title}
          title="Copy track details"
          aria-label="Copy track details"
        >
          <Share2 size={18} strokeWidth={2} />
        </button>
      </div>

      {shareFeedback && <span className="di-panel-status" role="status">Copied track details</span>}
      {error && <span className="di-panel-status" role="status">{error}</span>}
    </div>
  );
}
