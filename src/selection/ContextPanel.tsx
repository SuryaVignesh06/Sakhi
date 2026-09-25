import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, AudioLines, ChevronDown, GripHorizontal, Mic, MicOff, Sparkles, X } from 'lucide-react';
import { Markdown } from '../AssistantStream';
import { PermissionCard } from '../PermissionCard';
import { SearchTrace } from '../components/search-trace/SearchTrace';
import { SourceHistoryPanel } from '../components/search-trace/SourceHistoryPanel';
import { LocalMemoryIndicator } from '../components/search-trace/LocalMemoryIndicator';
import { useDictation } from '../useDictation';
import { speak as speakNow, stopSpeaking } from '../speech';
import { suggestionsFor } from './suggestions';
import type { ContextTurn, SelectionContext } from './useContextThread';
import type { SessionState } from '../events';
import '../components/chat-extras/extras.css';

/**
 * "Ask about this" — a small glass card that opens right where the text was
 * selected.
 *
 * It used to dock as a column on the right, which took a third of the window
 * away from the reply being asked about and moved the conversation the moment
 * it opened. A popover next to the passage keeps the eye where it already is:
 * select, ask, read, and carry on.
 *
 * Two ways to ask, with whatever model is selected:
 *   - type, as before;
 *   - talk: the mic starts a live exchange — each phrase is sent when you
 *     pause, and the answer is read back to you. Listening pauses while the
 *     answer is spoken so Sakhi never hears itself.
 *
 * The card can be dragged by its header, and it renders through a portal so
 * no transformed ancestor in the chat can clip or re-anchor it.
 */

/** Longer than this and the quoted passage is collapsed behind "more". */
const PREVIEW_LIMIT = 160;
const CARD_W = 380;
const GAP = 10;
const MARGIN = 12;

const SelectedPreview: React.FC<{ text: string }> = ({ text }) => {
  const [expanded, setExpanded] = useState(false);
  const long = text.length > PREVIEW_LIMIT;
  const shown = expanded || !long ? text : `${text.slice(0, PREVIEW_LIMIT).trimEnd()}…`;
  return (
    <div className="ctx-quote">
      <p className={expanded ? 'ctx-quote-text ctx-quote-text--full' : 'ctx-quote-text'}>{shown}</p>
      {long && (
        <button type="button" className="ctx-quote-more" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded}>
          {expanded ? 'Less' : 'More'}
          <ChevronDown size={12} className={expanded ? 'ctx-chev ctx-chev--up' : 'ctx-chev'} />
        </button>
      )}
    </div>
  );
};

export const ContextPanel: React.FC<{
  selection: SelectionContext;
  turns: ContextTurn[];
  session: SessionState;
  sending: boolean;
  error: string | null;
  inProject: boolean;
  onAsk: (question: string) => void;
  onClose: () => void;
  onPermission: (id: string, granted: boolean, remember: boolean) => void;
  /** `float` sits beside the selection; `sheet` slides up on small windows. */
  variant: 'float' | 'sheet' | 'side';
  /** Where the passage was on screen when the card opened. */
  anchor?: DOMRect | { top: number; bottom: number; left: number; right: number; width?: number; height?: number } | null;
}> = ({ selection, turns, session, sending, error, inProject, onAsk, onClose, onPermission, variant, anchor }) => {
  const [draft, setDraft] = useState('');
  const [interim, setInterim] = useState('');
  const [live, setLive] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const suggestions = useMemo(() => suggestionsFor(selection.text, { inProject }), [selection.text, inProject]);

  /* ── Placement ── */
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; maxH: number } | null>(null);
  const [drag, setDrag] = useState<{ dx: number; dy: number }>({ dx: 0, dy: 0 });

  useLayoutEffect(() => {
    if (variant !== 'float') return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const r = anchor ?? { top: vh / 3, bottom: vh / 3, left: vw / 2 - 1, right: vw / 2 + 1 };
    const centre = r.left + (r.right - r.left) / 2;
    const left = Math.min(Math.max(centre - CARD_W / 2, MARGIN), vw - CARD_W - MARGIN);
    const below = vh - r.bottom - GAP - MARGIN;
    const above = r.top - GAP - MARGIN;
    /* Below the passage by default, so the text being asked about stays
       visible above the card; above it when the window runs out. */
    if (below >= 300 || below >= above) {
      setPos({ left, top: r.bottom + GAP, maxH: Math.max(220, below) });
    } else {
      setPos({ left, bottom: vh - r.top + GAP, maxH: Math.max(220, above) });
    }
    setDrag({ dx: 0, dy: 0 });
  }, [variant, anchor?.top, anchor?.left, anchor?.bottom, anchor?.right, selection.text]);

  const startDrag = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) return;
    const sx = e.clientX - drag.dx;
    const sy = e.clientY - drag.dy;
    const move = (ev: PointerEvent) => setDrag({ dx: ev.clientX - sx, dy: ev.clientY - sy });
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  /* ── Live talk ── */
  const liveRef = useRef(live);
  liveRef.current = live;
  const dictation = useDictation({
    onFinal: (text) => {
      const t = text.trim();
      if (!t) return;
      if (liveRef.current) {
        setInterim('');
        onAsk(t);
      } else {
        setDraft((d) => (d ? `${d} ${t}` : t));
      }
    },
    onInterim: setInterim,
  });

  const toggleLive = useCallback(() => {
    if (live) {
      setLive(false);
      setInterim('');
      dictation.stop();
      stopSpeaking();
      setSpeaking(false);
    } else {
      setLive(true);
      void dictation.start();
    }
  }, [live, dictation]);

  /* When an answer finishes in live mode, read it out — with the mic paused
     for the duration so the answer is not transcribed as the next question. */
  const wasSending = useRef(sending);
  useEffect(() => {
    const finished = wasSending.current && !sending;
    wasSending.current = sending;
    if (!finished || !liveRef.current) return;
    const last = [...turns].reverse().find((t) => t.role === 'assistant');
    if (!last?.content) return;
    dictation.stop();
    setSpeaking(true);
    const plain = last.content.replace(/```[\s\S]*?```/g, ' (code omitted) ').replace(/[#*_`>|[\]()]/g, '').slice(0, 1800);
    void speakNow(plain)
      .catch(() => {})
      .finally(() => {
        setSpeaking(false);
        if (liveRef.current) void dictation.start();
      });
  }, [sending, turns]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => { dictation.stop(); stopSpeaking(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /* Focus lands in the composer on open: the card exists to be typed into. */
  useEffect(() => {
    inputRef.current?.focus();
  }, [selection.text]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns.length, session.response, session.permissions.length]);

  /* A click outside closes a card nobody has used yet. Once there is a
     conversation in it, only Escape or the close button do — losing a thread
     to a stray click would be worse than an extra click to close. */
  useEffect(() => {
    if (variant !== 'float') return;
    const onDown = (e: MouseEvent) => {
      if (turns.length || sending || live) return;
      const t = e.target as Node;
      if (panelRef.current?.contains(t)) return;
      if ((t as HTMLElement).closest?.('.sel-action')) return;
      onClose();
    };
    const id = window.setTimeout(() => document.addEventListener('mousedown', onDown), 0);
    return () => { window.clearTimeout(id); document.removeEventListener('mousedown', onDown); };
  }, [variant, turns.length, sending, live, onClose]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
    }
  };

  const submit = () => {
    const q = draft.trim();
    if (!q || sending) return;
    setDraft('');
    onAsk(q);
  };

  const streaming = session.active && Boolean(session.response);

  const style: React.CSSProperties | undefined =
    variant === 'float' && pos
      ? {
          left: pos.left + drag.dx,
          ...(pos.top !== undefined ? { top: pos.top + drag.dy } : { bottom: (pos.bottom ?? 0) - drag.dy }),
          maxHeight: Math.min(pos.maxH, 560),
          width: CARD_W,
        }
      : variant === 'float'
        ? { visibility: 'hidden' }
        : undefined;

  const panel = (
    <aside
      ref={panelRef}
      className={`ctx-panel ctx-panel--${variant} ${variant === 'float' ? 'sk-glass' : ''}`}
      style={style}
      role="dialog"
      aria-modal="false"
      aria-label="Ask about this selection"
      onKeyDown={onKeyDown}
    >
      <header className="ctx-head" onPointerDown={variant === 'float' ? startDrag : undefined}>
        <span className="ctx-head-title">
          <span className="ctx-spark" aria-hidden><Sparkles size={12} /></span>
          <h2>Ask about this</h2>
          {variant === 'float' && <GripHorizontal size={14} className="ctx-grip" aria-hidden />}
        </span>
        <button type="button" className="ctx-close" onClick={onClose} aria-label="Close">
          <X size={15} />
        </button>
      </header>

      <div className="ctx-body" ref={scrollRef}>
        <SelectedPreview text={selection.text} />

        {turns.length === 0 && !sending && (
          <div className="ctx-suggest" role="group" aria-label="Suggested questions">
            {suggestions.map((s) => (
              <button key={s} type="button" onClick={() => onAsk(s)}>{s}</button>
            ))}
          </div>
        )}

        {turns.map((t) =>
          t.role === 'user' ? (
            <div key={t.id} className="ctx-turn ctx-turn--user">{t.content}</div>
          ) : (
            <div key={t.id} className="ctx-turn ctx-turn--assistant"><Markdown text={t.content} /></div>
          )
        )}

        {session.crawl.mode === 'online' && <SearchTrace crawl={session.crawl} />}

        {session.permissions.map((p) => (
          <PermissionCard key={p.id} ask={p} onAnswer={onPermission} />
        ))}

        {streaming && (
          <div className="ctx-turn ctx-turn--assistant">
            <Markdown text={session.response} />
            <span className="cv-caret" aria-hidden />
          </div>
        )}

        {session.crawl.mode === 'online' && session.crawl.sources.length > 0 && (
          <SourceHistoryPanel sources={session.crawl.sources} />
        )}
        {session.crawl.mode === 'offline' && (
          <LocalMemoryIndicator totalSources={session.crawl.totalSources} offlineSources={session.crawl.offlineSources} />
        )}

        {sending && !streaming && session.permissions.length === 0 && !session.crawl.mode && (
          <div className="ctx-thinking" role="status">
            <span className="ctx-dot" /><span className="ctx-dot" /><span className="ctx-dot" />
          </div>
        )}

        {error && <div className="ctx-error" role="alert">{error}</div>}
      </div>

      {live && (
        <div className={`ctx-live ${speaking ? 'is-speaking' : dictation.capturing ? 'is-hearing' : ''}`} role="status">
          <span className="ctx-live-orb" aria-hidden><AudioLines size={13} /></span>
          <span className="ctx-live-text">
            {speaking ? 'Speaking the answer…' : interim ? interim : sending ? 'Thinking…' : 'Listening — just talk'}
          </span>
        </div>
      )}

      <footer className="ctx-composer">
        <textarea
          ref={inputRef}
          rows={1}
          value={draft}
          placeholder={live ? 'Or type here…' : 'Ask anything about this…'}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          aria-label="Ask about this selection"
        />
        <button
          type="button"
          className={`ctx-mic ${live ? 'is-on' : ''}`}
          onClick={toggleLive}
          aria-pressed={live}
          aria-label={live ? 'Stop live talk' : 'Talk about this'}
          title={live ? 'Stop live talk' : 'Talk — ask out loud and hear the answer'}
        >
          {live ? <MicOff size={14} /> : <Mic size={14} />}
        </button>
        <button type="button" className="ctx-send" onClick={submit} disabled={!draft.trim() || sending} aria-label="Send">
          <ArrowUp size={15} />
        </button>
      </footer>
    </aside>
  );

  /* Float and sheet are portalled: `position: fixed` is only viewport-relative
     while no ancestor is transformed, and several in the chat tree are. */
  return variant === 'side' ? panel : createPortal(panel, document.body);
};
