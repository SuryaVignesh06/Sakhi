import { guard } from '../gateway/gateway.js';
import { currentTurn } from '../gateway/context.js';
import { localContext, screenActionArgs, type ScreenActionInput, type ScreenActionKind } from '../gateway/screenAction.js';
import type { ToolContext } from '../tools/registry.js';
import type { ComputerAction, ScreenObservation } from './protocol.js';
import type { FormAction, FormControl, FormScrollTarget, FormSnapshot } from '../tools/screenTask.js';

/**
 * Puts each step of a screen task to the gateway before it is sent.
 *
 * The task was allowed as a task. Which button it presses next was chosen by
 * a model looking at the screen, so that choice is described here from what
 * was actually observed — the control's name and type, its window, the words
 * around it — and judged on its own (gateway/screenAction.ts). Looking,
 * waiting, scrolling and moving the pointer change nothing and are not asked
 * about; everything that clicks, types, presses a key or opens something is.
 *
 * The answer comes back as a gate: whether to go on, whether a person said
 * yes to it, and a `finish` that records what actually happened.
 */

export interface ScreenGate {
  allowed: boolean;
  /** A person approved this exact step. */
  approved: boolean;
  reasonCode: string;
  /** What to tell the user when it was not allowed. */
  message: string;
  /** Records how the step ended. Call once; later calls are ignored. */
  finish(ok: boolean, note?: string): void;
}

const OPEN: ScreenGate = { allowed: true, approved: false, reasonCode: '', message: '', finish() { /* nothing was asked */ } };

const KIND: Partial<Record<ComputerAction['type'], ScreenActionKind>> = {
  CLICK: 'click', DOUBLE_CLICK: 'double_click', RIGHT_CLICK: 'right_click', DRAG: 'drag',
  TYPE: 'type', PASTE: 'paste', SELECT: 'select', CHECK: 'check', UNCHECK: 'uncheck', UPLOAD: 'upload',
  KEY_PRESS: 'key', HOTKEY: 'key', SUBMIT: 'submit',
  OPEN_URL: 'open_url', BACK: 'navigate', FORWARD: 'navigate', FOCUS_WINDOW: 'focus_window', SWITCH_WINDOW: 'focus_window',
};

/** Keys that press whatever has focus, or that send, delete or close. */
const ACTIVATING_KEY = /^(?:enter|return|space|delete|del|f4)$/i;
const PRESSABLE = /button|link|menuitem|tab|listitem|treeitem|checkbox|radio|switch/i;

/**
 * A computer-use action as the gateway is asked about it; null for steps that send no input.
 *
 * `seen` is text Sakhi itself read at the target point with on-device OCR (never
 * anything a model proposed): the click is then judged as a click on that text.
 */
export function describeComputerAction(action: ComputerAction, observation: ScreenObservation, seen?: string): ScreenActionInput | null {
  const kind = KIND[action.type];
  if (!kind) return null;                                     // WAIT, SCREENSHOT, SCROLL, MOVE_MOUSE, COPY
  const snapshot = observation.snapshot;
  const active = observation.windows?.find((w) => w.id === observation.activeWindow);
  const control = observation.semanticElements.find((c) => c.id === action.target?.id);
  const input: ScreenActionInput = {
    kind,
    app: observation.activeApp || active?.app || undefined,
    window: snapshot.title || active?.title || undefined,
    grounding: observation.grounding,
  };

  if (kind === 'focus_window') {
    const target = observation.windows?.find((w) => w.id === action.target?.id);
    /* Judged as the window it would bring forward, not the one in front now. */
    return { ...input, app: target?.app ?? input.app, window: target?.title ?? action.target?.label ?? input.window };
  }
  if (kind === 'open_url' || kind === 'navigate') {
    return { ...input, url: action.type === 'OPEN_URL' && typeof action.value === 'string' ? action.value : undefined };
  }

  if (kind === 'key') {
    /* A key lands on whatever has focus. A pressable control in focus makes
       Enter or Space a press of that control, and it is judged as one. */
    const focus = snapshot.focusedControl;
    const keys = action.keys ?? [];
    const activates = keys.some((k) => ACTIVATING_KEY.test(k));
    const onControl = focus && PRESSABLE.test(focus.type) && keys.some((k) => /^(?:enter|return|space)$/i.test(k));
    return {
      ...input, keys, flagged: activates || action.requiresConfirmation,
      label: onControl ? focus!.label : undefined, role: focus?.type,
      context: localContext(focus?.label ?? '', undefined, snapshot.text),
    };
  }

  const label = control?.label ?? seen ?? '';
  return {
    ...input,
    ...(!control && seen ? { grounding: 'OCR' } : {}),
    label, role: control?.type ?? (seen ? 'text' : undefined),
    context: localContext(label, control?.context, snapshot.text),
    flagged: action.requiresConfirmation || action.type === 'SUBMIT',
    /* A point with nothing known to be under it is not something to press on a guess. */
    identified: control || seen ? undefined : false,
    value: typeof action.value === 'string' ? action.value : undefined,
  };
}

const FORM_KIND: Partial<Record<FormAction['action'], ScreenActionKind>> = { click: 'click', fill: 'type', select: 'select', check: 'check', upload: 'upload' };

/** A form step as the gateway is asked about it; null for scrolling. */
export function describeFormAction(action: FormAction, control: FormControl | FormScrollTarget, snapshot: FormSnapshot): ScreenActionInput | null {
  const base = FORM_KIND[action.action];
  if (!base || !('type' in control)) return null;
  const kind: ScreenActionKind = action.action === 'check' && action.checked === false ? 'uncheck' : base;
  const active = snapshot.windows?.find((w) => w.id === snapshot.window);
  return {
    kind,
    label: control.label, role: control.type,
    app: active?.app || (snapshot.url ? 'the browser' : undefined),
    window: snapshot.title || active?.title || undefined,
    context: localContext(control.label, control.context, snapshot.text),
    grounding: control.source === 'vision' ? 'VISION' : snapshot.via,
    value: typeof action.value === 'string' ? action.value : undefined,
  };
}

/**
 * Asks the gateway about one step and waits for a person if it says to.
 *
 * Judged for whoever the surrounding turn belongs to — the tool registry and
 * the action queue make that ambient — immediately before the step is sent.
 */
export async function authorizeScreenStep(input: ScreenActionInput | null, ctx: ToolContext): Promise<ScreenGate> {
  if (!input) return OPEN;
  const turn = currentTurn();
  const ticket = await guard({
    tool: 'desktop', args: screenActionArgs(input), origin: 'nested',
    channel: ctx.channel, conversationId: ctx.conversationId, signal: ctx.signal,
    title: 'Screen', correlationId: turn.correlationId, emit: turn.emit,
  });
  let done = false;
  return {
    allowed: ticket.allowed,
    approved: ticket.allowed && ticket.decision.reasonCode === 'ALLOWED_BY_APPROVAL',
    reasonCode: ticket.decision.reasonCode,
    message: ticket.decision.message,
    finish(ok, note) {
      if (done) return;
      done = true;
      ticket.finish({ ok, verified: ok, note, error: ok ? undefined : 'not-verified' });
    },
  };
}

/** What makes a control the same control: its place, its name, its kind and the words around it. */
const identity = (label: string, type: string | undefined, context: string): string => `${type ?? ''}|${label}|${context}`;

/**
 * After a person approved a step: is the thing they approved still there?
 *
 * Approval takes as long as it takes, and the screen does not wait. The step
 * goes ahead only if the same control, with the same name and the same words
 * around it, is in the same window. Anything else is a different step, and
 * is asked about again as what it now is.
 */
export function sameTarget(input: ScreenActionInput, action: { targetId?: string }, before: FormSnapshot, after: FormSnapshot): boolean {
  if ((before.window ?? '') !== (after.window ?? '') || (before.title ?? '') !== (after.title ?? '')) return false;
  if (input.kind === 'key') {
    const a = before.focusedControl, b = after.focusedControl;
    return (a?.id ?? '') === (b?.id ?? '') && (a?.label ?? '') === (b?.label ?? '') && (a?.type ?? '') === (b?.type ?? '');
  }
  if (!action.targetId) return true;
  const was = before.controls.find((c) => c.id === action.targetId);
  const now = after.controls.find((c) => c.id === action.targetId);
  if (!was || !now) return false;
  return identity(was.label, was.type, localContext(was.label, was.context, before.text))
    === identity(now.label, now.type, localContext(now.label, now.context, after.text));
}
