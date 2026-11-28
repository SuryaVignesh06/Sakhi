import { inputHelper } from './inputHelper.js';

/**
 * What a tap or a key press would land on.
 *
 * Asked of the resident input helper (its read-only `I` command), which reads
 * it through UI Automation: the control's own name and kind, the window and
 * program it belongs to, whether that window is a modal dialog, and the words
 * around the control. It is a description, not a decision —
 * gateway/screenAction.ts turns it into an operation and the gateway judges it.
 *
 * Null means it could not be told: no helper here, or the application did not
 * answer in time.
 */
export interface Inspected {
  name: string;
  type: string;
  window: string;
  process: string;
  modal: boolean;
  context: string;
}

export type InspectTarget = 'pointer' | 'focus';

async function viaHelper(where: InspectTarget): Promise<Inspected | null> {
  if (!inputHelper.available()) return null;
  try {
    const j = JSON.parse(await inputHelper.send(where === 'pointer' ? 'I p' : 'I f', 2500));
    if (j?.ok !== true) return null;
    return {
      name: String(j.name ?? ''), type: String(j.type ?? ''), window: String(j.window ?? ''),
      process: String(j.process ?? ''), modal: j.modal === true, context: String(j.context ?? ''),
    };
  } catch {
    return null;
  }
}

let inspector: (where: InspectTarget) => Promise<Inspected | null> = viaHelper;
export const inspectScreenAt = (where: InspectTarget): Promise<Inspected | null> => inspector(where);
/** For tests: a described screen instead of the real one. */
export function setScreenInspector(fn: ((where: InspectTarget) => Promise<Inspected | null>) | null) { inspector = fn ?? viaHelper; }

/** Kinds of control that Enter or Space presses when they have focus. */
export const PRESSABLE = /button|hyperlink|link|menuitem|tabitem|listitem|treeitem|checkbox|radio|switch/i;
