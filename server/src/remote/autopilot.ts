import { guard } from '../gateway/gateway.js';
import { localContext, screenActionArgs, type ScreenActionInput } from '../gateway/screenAction.js';
import { sha256 } from '../gateway/redact.js';
import { invokeExact, listElements, type UiElement } from '../tools/uiAutomation.js';
import type { RequestContext } from '../trust/context.js';
import { whileOnScreen } from './screenActivity.js';

/**
 * Answering other apps' approval dialogs — "Run this command?", "Allow?" —
 * the way the owner's policy says, so routine development work is not
 * interrupted and nothing consequential happens without the gateway.
 *
 *   OBSERVE   the screen monitor reads the foreground window (UI Automation)
 *   UNDERSTAND the approve-like button and the words around it; a command is
 *             read out of the dialog and classified (gateway/command.ts)
 *   AUTHORIZE the gateway judges the exact press — risk, data exposure,
 *             standing approvals, lock — and waits for the owner's card when
 *             the policy says so (the card shows in the island and in Chat)
 *   ACT       only after the dialog is read again and is still the same, the
 *             exact button is invoked by name in that window, never by
 *             coordinates
 *   VERIFY    the dialog is read a third time; it must have changed
 *   LOG       the gateway records each step with its decision source
 *
 * Off until the owner switches it on (with the PIN). Never presses "Always
 * allow"-style buttons, never answers when two buttons could be meant, never
 * acts on Sakhi's own windows, and never twice on the same dialog.
 */

export const autopilotSystem = {
  list: (app: string, pid: number, signal: AbortSignal) => listElements(app, { focus: false, foregroundPid: pid, signal, includeText: true }),
  invoke: (app: string, pid: number, name: string, signal: AbortSignal) => invokeExact(app, pid, name, signal),
};

const APPROVE = /^(?:run|run command|run anyway|allow|allow once|approve|accept|continue|yes|ok|confirm|proceed|trust|install|keep)$/i;
const NEVER = /\b(?:always|all|every|forever|don'?t ask|auto)\b/i;
const PRIORITY = [/^run(?: command)?$/i, /^allow once$/i, /^allow$/i, /^approve$/i, /^accept$/i, /^continue$/i, /^yes$/i, /^ok$/i,
  /^confirm$/i, /^proceed$/i, /^install$/i, /^trust$/i, /^keep$/i, /^run anyway$/i];

/** Whether these controls include a button the autopilot would consider pressing (for watching apps not in front). */
export function hasApprovePrompt(elements: UiElement[]): boolean {
  return elements.some((e) => isButton(e) && APPROVE.test(e.name.trim()) && !NEVER.test(e.name));
}

export type AutopilotResult = 'none' | 'busy' | 'seen' | 'ambiguous' | 'refused' | 'changed' | 'failed' | 'verified' | 'unverified';

const handled = new Map<string, number>();
let busy = false;

const isButton = (e: UiElement) => /button/i.test(e.type);
const wordsOf = (elements: UiElement[]) => elements.map((e) => e.name).join(' | ');

export async function considerDialog(o: { app: string; pid: number; title: string; elements: UiElement[] }, context: RequestContext): Promise<AutopilotResult> {
  if (/^(sakhi|electron)$/i.test(o.app)) return 'none';
  const buttons = o.elements.filter((e) => isButton(e) && APPROVE.test(e.name.trim()) && !NEVER.test(e.name));
  if (!buttons.length) return 'none';
  let pick: UiElement | undefined;
  for (const re of PRIORITY) {
    const hits = buttons.filter((b) => re.test(b.name.trim()));
    if (hits.length > 1) return 'ambiguous';
    if (hits.length === 1) { pick = hits[0]; break; }
  }
  if (!pick) return 'ambiguous';
  const input: ScreenActionInput = {
    kind: 'click', label: pick.name, role: 'Button', app: o.app, window: o.title,
    context: localContext(pick.name, undefined, wordsOf(o.elements)), grounding: 'UIA',
  };
  const key = sha256(JSON.stringify([o.app, o.title, pick.name, input.context]));
  const at = handled.get(key);
  if (at && Date.now() - at < 120_000) return 'seen';
  if (busy) return 'busy';
  busy = true;
  handled.set(key, Date.now());
  if (handled.size > 200) for (const [k, t] of handled) if (Date.now() - t > 600_000) handled.delete(k);
  try {
    const ticket = await guard({
      tool: 'desktop', args: screenActionArgs(input), origin: 'nested', context, channel: 'main', title: 'Autopilot',
      signal: AbortSignal.timeout(90_000), approvalTtlMs: 60_000, correlationId: context.requestId, agent: null,
    });
    if (!ticket.allowed) return 'refused';
    const same = (els: UiElement[] | undefined) => !!els?.some((e) => isButton(e) && e.name === pick!.name)
      && localContext(pick!.name, undefined, wordsOf(els!)) === input.context;
    const fresh = await autopilotSystem.list(o.app, o.pid, AbortSignal.timeout(20_000)).catch(() => null);
    if (!fresh?.ok || !same(fresh.elements)) {
      ticket.finish({ ok: false, note: 'The dialog changed before it could be answered, so nothing was pressed.' });
      return 'changed';
    }
    const r = await whileOnScreen('acting', 'Answering an approval', () => autopilotSystem.invoke(o.app, o.pid, pick!.name, AbortSignal.timeout(20_000)));
    if (!r.ok) { ticket.finish({ ok: false, note: `The button could not be pressed (${r.error ?? 'unknown'}).` }); return 'failed'; }
    await new Promise((res) => setTimeout(res, 600));
    const after = await autopilotSystem.list(o.app, o.pid, AbortSignal.timeout(20_000)).catch(() => null);
    const changed = !after?.ok || !same(after.elements);
    ticket.finish({ ok: changed, verified: changed, note: changed ? 'Pressed, and the dialog changed: verified.' : 'Pressed, but the dialog did not change.' });
    return changed ? 'verified' : 'unverified';
  } finally {
    busy = false;
  }
}

/** For tests. */
export function _resetAutopilot() { handled.clear(); busy = false; }
