import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SelectionAction } from './SelectionAction';
import { ContextPanel } from './ContextPanel';
import { useTextSelection, type CapturedSelection } from './useTextSelection';
import { useContextThread } from './useContextThread';
import { clearSelectionPaint, paintSelection } from './highlight';
import './selection.css';

/**
 * "Ask about selection", assembled.
 *
 * Owns three things and delegates the rest: when the floating action is
 * visible, which passage the open thread is about, and whether the panel docks
 * to the side or slides up as a sheet.
 */

/** Below this a floating card would cover most of the window; a sheet fits. */
const SHEET_BREAKPOINT = 560;

export const SelectionAssistant: React.FC<{
  conversationId: string;
  projectId?: string | null;
  model?: string;
  provider?: string;
  onPermission: (id: string, granted: boolean, remember: boolean) => void;
  /** Told to the chat so it can make room rather than be overlapped. */
  onOpenChange?: (open: boolean) => void;
}> = ({ conversationId, projectId, model, provider, onPermission, onOpenChange }) => {
  const thread = useContextThread({ conversationId, projectId, model, provider });
  const open = thread.selection !== null;

  /**
   * Selection stays live while the panel is open.
   *
   * It used to be suppressed, on the reasoning that re-selecting should not
   * swap the subject out from under an existing discussion. In use that was
   * simply wrong: reading an answer is exactly when the next thing you want to
   * ask about becomes obvious, and having to close the panel, select, and
   * reopen turned a one-second interaction into four.
   *
   * Nothing is destroyed by switching, which is what made the old caution
   * unnecessary — every thread is persisted against its passage, so selecting
   * the previous sentence again brings its discussion straight back.
   *
   * The swap is still deliberate: the pill appears, and nothing changes until
   * it is clicked.
   */
  const { selection, clear } = useTextSelection();

  const [variant, setVariant] = useState<'float' | 'sheet'>(
    () => (window.innerWidth < SHEET_BREAKPOINT ? 'sheet' : 'float')
  );
  useEffect(() => {
    const onResize = () =>
      setVariant(window.innerWidth < SHEET_BREAKPOINT ? 'sheet' : 'float');
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  /* The card floats over the thread, so the chat never has to make room for
     it: the thread keeps its full width whether or not the card is open. */
  useEffect(() => {
    onOpenChange?.(false);
  }, [open, onOpenChange]);

  /* Where the passage was when the card opened, so it can sit beside it. */
  const [anchor, setAnchor] = useState<CapturedSelection['rect'] | null>(null);

  /* The Range is kept out of state: it is a live DOM object, and storing it in
     React state invites a stale one being painted after a re-render. */
  const paintedRange = useRef<Range | null>(null);

  const openFor = useCallback(
    (s: CapturedSelection) => {
      paintedRange.current = s.range;
      setAnchor(s.rect);
      thread.open({
        text: s.text,
        messageId: s.messageId,
        sourceMessage: s.sourceMessage,
      });
      /* Paint before the native selection is dropped, so the passage stays
         visibly marked once the browser highlight goes away. */
      paintSelection(s.range);
      window.getSelection()?.removeAllRanges();
      clear();
    },
    [thread, clear]
  );

  const close = useCallback(() => {
    clearSelectionPaint();
    paintedRange.current = null;
    thread.close();
  }, [thread]);

  /* Re-paint after re-renders of the source message. The Range survives as
     long as its text nodes do; when it does not, the paint quietly no-ops. */
  useEffect(() => {
    if (!open) return;
    paintSelection(paintedRange.current);
    return () => {
      if (!open) clearSelectionPaint();
    };
  }, [open, thread.turns.length]);

  useEffect(() => () => clearSelectionPaint(), []);

  /* Cmd/Ctrl + Shift + A — ask about whatever is selected. Does nothing when
     nothing is selected, rather than opening an empty panel. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.key === 'A' || e.key === 'a')) return;
      if (!e.shiftKey || !(e.metaKey || e.ctrlKey)) return;
      if (!selection) return;
      e.preventDefault();
      openFor(selection);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selection, openFor]);

  return (
    <>
      {/* Hidden when the pill would only re-offer the passage already open. */}
      {selection && selection.text !== thread.selection?.text && (
        <SelectionAction selection={selection} onAsk={() => openFor(selection)} />
      )}

      {open && thread.selection && (
        <ContextPanel
          selection={thread.selection}
          turns={thread.turns}
          session={thread.session}
          sending={thread.sending}
          error={thread.error}
          inProject={Boolean(projectId)}
          onAsk={thread.ask}
          onClose={close}
          onPermission={onPermission}
          variant={variant}
          anchor={anchor}
        />
      )}
    </>
  );
};
