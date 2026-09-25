import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Play, Radio, X, Youtube } from 'lucide-react';
import { fetchVideoSuggestions, type VideoHit, type VideoSuggestion } from '../api';
import './VideoRail.css';

/**
 * Videos worth watching beside the answer.
 *
 * ── Why a rail and not a block in the thread ────────────────────────────
 * A video is a second answer to the same question, not part of the first one.
 * Dropped into the thread it interrupts the reply the user is already reading
 * and pushes the composer down a screen; alongside it, it is there when the
 * text turns out not to be enough and invisible when it was.
 *
 * ── Why the backend decides ─────────────────────────────────────────────
 * Whether a question is one a video answers is a judgement, and it lives in
 * one place (server/src/media/youtube.ts). This component asks about every
 * user message and renders whatever comes back. A second copy of the rule
 * here would drift out of step with the first within a week.
 */

/** Plays in place. `autoplay` is honoured because the click WAS the gesture. */
function embedUrl(id: string): string {
  return `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0&modestbranding=1`;
}

function VideoCard({
  video,
  playing,
  onPlay,
  onClose,
}: {
  video: VideoHit;
  playing: boolean;
  onPlay: () => void;
  onClose: () => void;
}) {
  if (playing) {
    return (
      <article className="vr-card is-playing">
        <div className="vr-player">
          <iframe
            src={embedUrl(video.id)}
            title={video.title}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            loading="lazy"
            referrerPolicy="strict-origin-when-cross-origin"
          />
          <button type="button" className="vr-player-close" onClick={onClose} aria-label="Stop playing">
            <X size={14} strokeWidth={2} />
          </button>
        </div>
        <div className="vr-body">
          <h4 className="vr-title" title={video.title}>{video.title}</h4>
          <span className="vr-channel">{video.channel}</span>
        </div>
      </article>
    );
  }

  return (
    <article className="vr-card">
      {/* The whole thumbnail is the play target — a 24px button on a 16:9
          tile is a smaller hit area than the picture it sits on. */}
      <button type="button" className="vr-thumb" onClick={onPlay} aria-label={`Play ${video.title}`}>
        <img src={video.thumbnail} alt="" loading="lazy" decoding="async" />
        <span className="vr-thumb-scrim" aria-hidden="true" />
        <span className="vr-play" aria-hidden="true"><Play size={15} fill="currentColor" strokeWidth={0} /></span>
        {video.live ? (
          <span className="vr-len is-live"><Radio size={9} strokeWidth={2.4} /> LIVE</span>
        ) : video.duration ? (
          <span className="vr-len">{video.duration}</span>
        ) : null}
      </button>

      <div className="vr-body">
        <h4 className="vr-title" title={video.title}>{video.title}</h4>
        <span className="vr-channel">{video.channel}</span>
        <span className="vr-meta">
          {video.views && <span>{video.views}</span>}
          {video.views && video.published && <span className="vr-dot" aria-hidden="true" />}
          {video.published && <span>{video.published}</span>}
        </span>
      </div>

      <a
        className="vr-out"
        href={video.url}
        target="_blank"
        rel="noreferrer noopener"
        title="Open on YouTube"
        aria-label={`Open ${video.title} on YouTube`}
      >
        <ExternalLink size={12} strokeWidth={1.9} />
      </a>
    </article>
  );
}

export default function VideoRail({
  /** The last thing the user said. Empty means nothing to look up. */
  question,
  /** The user turns before it, oldest first, so a follow-up can be resolved. */
  prior = [],
  /** Told to the host so it can give the rail its column only when it fills. */
  onHasVideos,
}: {
  question: string;
  prior?: string[];
  onHasVideos?: (has: boolean) => void;
}) {
  const [state, setState] = useState<VideoSuggestion | null>(null);
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  /* One lookup in flight at a time. Typing a second question while the first
     is still resolving must not race the older answer onto the screen. */
  const abort = useRef<AbortController | null>(null);

  /* The effect depends on the CONTENT of `prior`, not its identity. The
     parent rebuilds that array on every render — including every streamed
     chunk of the answer — so depending on the array itself would abort and
     refire the lookup continuously. A NUL join is safe: it cannot occur in
     text typed into the composer. */
  const priorKey = prior.join('\u0000');

  useEffect(() => {
    abort.current?.abort();
    setPlaying(null);
    setDismissed(false);

    if (!question.trim()) {
      setState(null);
      setLoading(false);
      return;
    }

    const ctl = new AbortController();
    abort.current = ctl;
    setLoading(true);

    /* Two, not four. A rail of near-duplicates is a wall to scan rather than
       an answer; the top match is what the question asked for, and the second
       is there for when the first turns out to be an ad-heavy channel. */
    void fetchVideoSuggestions(question, ctl.signal, 2, priorKey ? priorKey.split('\u0000') : [])
      .then((next) => {
        if (ctl.signal.aborted) return;
        setState(next);
        setLoading(false);
      });

    return () => ctl.abort();
  }, [question, priorKey]);

  const has = !dismissed && !!state?.suggestable && state.videos.length > 0;

  /* The host reserves the column, so it has to be told — but only after the
     render that produced the answer, never during it. */
  useEffect(() => { onHasVideos?.(has || loading); }, [has, loading, onHasVideos]);

  if (!has) {
    /* A skeleton while looking, so the column does not appear with a jolt
       under an answer the user has already started reading. */
    if (loading && question.trim()) {
      return (
        <aside className="vr-rail is-loading" aria-hidden="true">
          <div className="vr-head"><Youtube size={14} strokeWidth={1.7} /><span>Looking for a video…</span></div>
          <div className="vr-skeletons">
            <div className="vr-skeleton" /><div className="vr-skeleton" />
          </div>
        </aside>
      );
    }
    return null;
  }

  return (
    <aside className="vr-rail" aria-label="Videos about this question">
      <div className="vr-head">
        <Youtube size={14} strokeWidth={1.7} />
        <span>{(state?.videos.length ?? 0) > 1 ? 'Watch instead' : 'Best video'}</span>
        <button type="button" className="vr-dismiss" onClick={() => setDismissed(true)} aria-label="Hide videos">
          <X size={13} strokeWidth={2} />
        </button>
      </div>

      <p className="vr-query" title={state!.query}>{state!.query}</p>

      <div className="vr-list">
        {state!.videos.map((v) => (
          <VideoCard
            key={v.id}
            video={v}
            playing={playing === v.id}
            onPlay={() => setPlaying(v.id)}
            onClose={() => setPlaying(null)}
          />
        ))}
      </div>

      <a
        className="vr-more"
        href={`https://www.youtube.com/results?search_query=${encodeURIComponent(state!.query)}`}
        target="_blank"
        rel="noreferrer noopener"
      >
        More on YouTube <ExternalLink size={11} strokeWidth={1.9} />
      </a>
    </aside>
  );
}
