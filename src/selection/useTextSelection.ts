import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Watches for a meaningful text selection inside assistant replies.
 *
 * Deliberately passive: it reads `window.getSelection()` and nothing else. No
 * `user-select` rules, no `preventDefault`, no swallowed mouse events — native
 * selection, copy, links and buttons all keep working exactly as they did,
 * which is the difference between a feature that sits alongside the browser
 * and one that fights it.
 */

export interface CapturedSelection {
  text: string;
  /** The assistant message the selection came from. */
  messageId: string;
  /** That message's full text, for the model's background context. */
  sourceMessage: string;
  /** Viewport coordinates of the selection, for positioning the action. */
  rect: { top: number; bottom: number; left: number; right: number };
  /** Kept live so the highlight can be re-applied without touching the DOM. */
  range: Range | null;
}

/** Below this a "selection" is a mis-click, not an intent. */
const MIN_SELECTION_LENGTH = 3;

/** The attribute an assistant message must carry to be selectable-from. */
export const MESSAGE_ID_ATTR = 'data-assistant-message-id';

/** Walks up to the assistant message containing a node, if any. */
function messageElementFor(node: Node | null): HTMLElement | null {
  let el: HTMLElement | null =
    node?.nodeType === Node.ELEMENT_NODE
      ? (node as HTMLElement)
      : (node?.parentElement ?? null);
  return el?.closest<HTMLElement>(`[${MESSAGE_ID_ATTR}]`) ?? null;
}

/**
 * True when the selection sits inside something interactive.
 *
 * Dragging across a code block's copy button or an expand control produces a
 * selection, but offering to discuss it is noise — the user was aiming at the
 * control.
 */
function insideInteractive(node: Node | null): boolean {
  const el: HTMLElement | null =
    node?.nodeType === Node.ELEMENT_NODE
      ? (node as HTMLElement)
      : (node?.parentElement ?? null);
  return Boolean(el?.closest('button, a, input, textarea, select, [role="button"]'));
}

export function useTextSelection(options?: {
  /** Selection is only captured while this is true. */
  enabled?: boolean;
}) {
  const enabled = options?.enabled ?? true;
  const [selection, setSelection] = useState<CapturedSelection | null>(null);
  const frame = useRef<number | null>(null);

  const clear = useCallback(() => setSelection(null), []);

  useEffect(() => {
    if (!enabled) {
      setSelection(null);
      return;
    }

    /**
     * Read on the next frame rather than on the event.
     *
     * `selectionchange` fires continuously while the pointer is down, and the
     * range is mid-flight for most of them. Coalescing to one read per frame
     * means the action does not flicker along behind the cursor.
     */
    const read = () => {
      frame.current = null;

      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return setSelection(null);

      const text = sel.toString().trim();
      if (text.length < MIN_SELECTION_LENGTH) return setSelection(null);

      const range = sel.getRangeAt(0);
      if (insideInteractive(range.commonAncestorContainer)) return setSelection(null);

      /* Both ends must be in the same reply. A drag that runs off the end of
         one message into the next has no single source to ask about. */
      const startEl = messageElementFor(range.startContainer);
      const endEl = messageElementFor(range.endContainer);
      if (!startEl || startEl !== endEl) return setSelection(null);

      const messageId = startEl.getAttribute(MESSAGE_ID_ATTR);
      if (!messageId) return setSelection(null);

      /* getBoundingClientRect on a range spanning several blocks returns the
         union, whose top edge is the first line — which is where the action
         should sit for an upward drag too. */
      const r = range.getBoundingClientRect();
      if (!r || (r.width === 0 && r.height === 0)) return setSelection(null);

      setSelection({
        text,
        messageId,
        sourceMessage: startEl.innerText ?? '',
        rect: { top: r.top, bottom: r.bottom, left: r.left, right: r.right },
        range: range.cloneRange(),
      });
    };

    const schedule = () => {
      if (frame.current == null) frame.current = requestAnimationFrame(read);
    };

    document.addEventListener('selectionchange', schedule);
    /* Scrolling moves the selection under a stationary action. Recomputing the
       rect keeps the two together without re-reading the text. */
    window.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);

    return () => {
      document.removeEventListener('selectionchange', schedule);
      window.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
      if (frame.current != null) cancelAnimationFrame(frame.current);
    };
  }, [enabled]);

  return { selection, clear };
}
