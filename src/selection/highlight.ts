/**
 * Marks the passage a contextual thread is about.
 *
 * Uses the CSS Custom Highlight API, which paints a Range without touching the
 * DOM. The obvious alternative — wrapping the selection in a `<span>` — would
 * mean mutating markdown React owns, and React would blow the wrapper away on
 * the next render of that message. This survives re-renders for as long as the
 * Range's nodes do.
 *
 * Where the API is missing the caller falls back to tinting the whole source
 * message, which is coarser but never wrong.
 */

const HIGHLIGHT_NAME = 'sakhi-selection';

interface HighlightRegistry {
  set(name: string, highlight: unknown): void;
  delete(name: string): void;
}

/** Whether this runtime can paint a Range directly. */
export function supportsRangeHighlight(): boolean {
  return (
    typeof CSS !== 'undefined' &&
    'highlights' in CSS &&
    typeof (globalThis as { Highlight?: unknown }).Highlight === 'function'
  );
}

/** Paints `range`. Returns false when the runtime cannot, so the caller can fall back. */
export function paintSelection(range: Range | null): boolean {
  if (!range || !supportsRangeHighlight()) return false;
  try {
    const registry = (CSS as unknown as { highlights: HighlightRegistry }).highlights;
    const Ctor = (globalThis as unknown as { Highlight: new (...r: Range[]) => unknown }).Highlight;
    registry.set(HIGHLIGHT_NAME, new Ctor(range));
    return true;
  } catch {
    /* A detached range throws — the message it pointed at is gone, so there is
       nothing to highlight and nothing to report. */
    return false;
  }
}

export function clearSelectionPaint(): void {
  if (!supportsRangeHighlight()) return;
  try {
    (CSS as unknown as { highlights: HighlightRegistry }).highlights.delete(HIGHLIGHT_NAME);
  } catch {
    /* Nothing registered. */
  }
}
