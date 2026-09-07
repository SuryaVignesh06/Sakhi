import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Send, Sparkles, X } from 'lucide-react';
import { Markdown } from '../AssistantStream';
import { PermissionCard } from '../PermissionCard';
import { SearchTrace } from '../components/search-trace/SearchTrace';
import { SourceHistoryPanel } from '../components/search-trace/SourceHistoryPanel';
import { LocalMemoryIndicator } from '../components/search-trace/LocalMemoryIndicator';
import { suggestionsFor } from './suggestions';
import type { ContextTurn, SelectionContext } from './useContextThread';
import type { SessionState } from '../events';

/**
 * The contextual conversation, docked beside the chat.
 *
 * It is a panel, not a page: the main conversation stays on screen and stays
 * scrolled where it was. Everything inside reuses what the main thread uses —
 * `Markdown` for rendering, `PermissionCard` for tool consent — so a contextual
 * answer looks and behaves exactly like an ordinary one.
 */

/** Longer than this and the preview is collapsed behind a "…more". */
const PREVIEW_LIMIT = 220;

const SelectedPreview: React.FC<{ text: string }> = ({ text }) => {
  const [expanded, setExpanded] = useState(false);
  const long = text.length > PREVIEW_LIMIT;
  const shown = expanded || !long ? text : `${text.slice(0, PREVIEW_LIMIT).trimEnd()}…`;

  return (
    <div className="ctx-quote">
      <p className={expanded ? 'ctx-quote-text ctx-quote-text--full' : 'ctx-quote-text'}>{shown}</p>
      {long && (
        <button
          type="button"
          className="ctx-quote-more"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
        >
          {expanded ? 'Show less' : '…more'}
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
  /** Small windows get a bottom sheet instead of a side panel. */
  variant: 'side' | 'sheet';
}> = ({
  selection, turns, session, sending, error, inProject,
  onAsk, onClose, onPermission, variant,
}) => {
  const [draft, setDraft] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const suggestions = useMemo(
    () => suggestionsFor(selection.text, { inProject }),
    [selection.text, inProject]
  );

  /* Focus lands in the composer on open: the panel exists to be typed into,
     and the selection it is about is already on screen behind it. */
  useEffect(() => {
    inputRef.current?.focus();
  }, [selection.text]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns.length, session.response, session.permissions.length]);

  /**
   * Escape closes — but only from inside the panel.
   *
   * A document-level handler would also fire while the user is dismissing
   * something else entirely, and spec §14 is explicit that clicking or typing
   * inside the panel must never close it.
   */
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

  const panel = (
    <aside
      ref={panelRef}
      className={`ctx-panel ctx-panel--${variant}`}
      role="dialog"
      aria-modal="false"
      aria-label="Ask about this selection"
      onKeyDown={onKeyDown}
    >
      <header className="ctx-head">
        <span className="ctx-head-title">
          <h2>Ask about this</h2>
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
              <button key={s} type="button" onClick={() => onAsk(s)}>
                {s}
              </button>
            ))}
          </div>
        )}

        {turns.map((t) =>
          t.role === 'user' ? (
            <div key={t.id} className="ctx-turn ctx-turn--user">
              {t.content}
            </div>
          ) : (
            <div key={t.id} className="ctx-turn ctx-turn--assistant">
              <Markdown text={t.content} />
            </div>
          )
        )}

        {/* The live turn, rendered by the same components as a finished one —
            including the crawl trace. A contextual question can send Sakhi to
            the web ("is this still true?"), and when it does the user should
            see which sites are being read, exactly as in the main thread. */}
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

        {/* Where the answer came from. Online: the sites, with their favicons.
            Offline: what was already in local memory, said plainly — including
            "nothing matched", which is the honest answer often enough to be
            worth showing. */}
        {session.crawl.mode === 'online' && session.crawl.sources.length > 0 && (
          <SourceHistoryPanel sources={session.crawl.sources} />
        )}
        {session.crawl.mode === 'offline' && (
          <LocalMemoryIndicator
            totalSources={session.crawl.totalSources}
            offlineSources={session.crawl.offlineSources}
          />
        )}

        {sending && !streaming && session.permissions.length === 0 && !session.crawl.mode && (
          <div className="ctx-thinking" role="status">
            <span className="ctx-dot" />
            <span className="ctx-dot" />
            <span className="ctx-dot" />
          </div>
        )}

        {error && (
          <div className="ctx-error" role="alert">
            {error}
          </div>
        )}
      </div>

      <footer className="ctx-composer">
        <textarea
          ref={inputRef}
          rows={1}
          value={draft}
          placeholder="Ask about this selection..."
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
          className="ctx-send"
          onClick={submit}
          disabled={!draft.trim() || sending}
          aria-label="Send"
        >
          <Send size={14} />
        </button>
      </footer>
    </aside>
  );

  /**
   * The sheet is portalled to `body`; the side panel is not.
   *
   * A side panel is a column in the chat's flex row and has to stay there. A
   * sheet is `position: fixed`, and fixed only means "relative to the viewport"
   * while no ancestor has a transform, filter or backdrop-filter — several up
   * this tree do. Rendered in place it spanned the viewport but still lost the
   * z-order to the navigation rail, which clipped its heading and composer.
   */
  return variant === 'sheet' ? createPortal(panel, document.body) : panel;
};
