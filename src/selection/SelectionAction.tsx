import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Sparkles } from 'lucide-react';
import type { CapturedSelection } from './useTextSelection';

/**
 * The floating "Ask Sakhi" pill.
 *
 * One button, not a toolbar. The moment this grows a second row of actions it
 * stops being a hint and starts being a menu that has to be read, and the
 * whole point is that it costs nothing to ignore.
 *
 * Rendered in a fixed layer above the chat, positioned from the selection's
 * viewport rect — no portal into the message, so nothing is inserted into the
 * markdown React owns.
 */

/** Gap between the selection and the pill. */
const OFFSET = 8;
/** Keeps the pill off the very edge of the window. */
const MARGIN = 12;

export const SelectionAction: React.FC<{
  selection: CapturedSelection;
  onAsk: () => void;
}> = ({ selection, onAsk }) => {
  const ref = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  /* Measured after paint: the pill's width depends on the font, so clamping to
     the viewport before it has one puts it in the wrong place on first show. */
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const { top, bottom, left, right } = selection.rect;

    /* Above the selection by default; below when there is no room, so the pill
       never covers the first line of what was just selected. */
    const wantAbove = top - height - OFFSET >= MARGIN;
    const nextTop = wantAbove ? top - height - OFFSET : bottom + OFFSET;

    const centre = left + (right - left) / 2 - width / 2;
    const nextLeft = Math.min(
      Math.max(centre, MARGIN),
      window.innerWidth - width - MARGIN
    );

    setPos({
      top: Math.min(Math.max(nextTop, MARGIN), window.innerHeight - height - MARGIN),
      left: nextLeft,
    });
  }, [selection.rect.top, selection.rect.left, selection.rect.right, selection.rect.bottom]);

  /* Portalled for the same reason as the sheet: `position: fixed` is only
     viewport-relative while no ancestor is transformed, and the chat tree has
     several that are. */
  return createPortal(
    <button
      ref={ref}
      type="button"
      className="sel-action"
      style={{
        top: pos?.top ?? selection.rect.top,
        left: pos?.left ?? selection.rect.left,
        /* Hidden until measured rather than rendered in the wrong spot and
           corrected — the correction reads as a jump. */
        visibility: pos ? 'visible' : 'hidden',
      }}
      aria-label="Ask about this selected text"
      /* The selection must survive the click. mousedown moves focus and
         collapses it before onClick ever runs. */
      onMouseDown={(e) => e.preventDefault()}
      onClick={onAsk}
    >
      <Sparkles size={13} aria-hidden />
      <span>Ask about this</span>
    </button>,
    document.body
  );
};
