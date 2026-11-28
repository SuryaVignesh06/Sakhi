import {
  moveMouse, clickMouse, wheelMouse, pressCombo, typeText, vkFor, asInputFrom, nudgeMouse, clickHere, mouseButton,
} from './agent.js';
import { guard } from '../gateway/gateway.js';
import { getPolicy } from '../gateway/policy.js';
import { LOCAL_USER } from '../gateway/principal.js';
import type { Principal } from '../gateway/types.js';
import { isLocked, lockGeneration } from '../trust/session.js';
import { assessScreenAction, screenActionArgs, type ScreenActionInput } from '../gateway/screenAction.js';
import { inspectScreenAt, PRESSABLE, type InspectTarget } from './inspect.js';

/* The native input calls, through one object so a test can record instead. */
export const screenInputDriver = { moveMouse, clickMouse, wheelMouse, pressCombo, typeText, nudgeMouse, clickHere, mouseButton };

/**
 * One press from a person on the phone, judged by what it lands on.
 *
 * ── The policy for a person's own taps ──────────────────────────────
 * The session window (`remoteInputGate`) lets a paired phone move, scroll,
 * type and tap. A press — a left click, a press of the left button, or Enter
 * or Space on a focused button — is first looked at: the control under it is
 * read through UI Automation and classified exactly as an agent's click is
 * (gateway/screenAction.ts). Then:
 *   · ordinary controls are pressed at once, unlogged, as before;
 *   · a control that approves, deletes, installs, grants, elevates, pays or
 *     sends is put to the gateway as that operation, as this phone. It waits
 *     for approval where the policy says so — at the computer, or with the
 *     owner's PIN; the phone that tapped cannot approve its own high-risk tap;
 *   · Sakhi's own windows and switching protection off are refused.
 * Unlike an agent's click, a tap on something that cannot be identified
 * (a canvas, a game, an app without accessibility) or a bare "OK" goes ahead:
 * the person is looking at the live picture and chose it. That is the one
 * difference, and it is why a session permission is never treated as consent
 * for a press the gateway would have stopped.
 *
 * Before a press that waited for approval is sent, the control under it is
 * read again; if it is not the same control in the same window, nothing is
 * pressed.
 */
interface TapGate { allowed: boolean; finish(ok: boolean): void }
const OPEN_TAP: TapGate = { allowed: true, finish() { /* nothing was asked */ } };

async function judgeTap(deviceId: string | null, where: InspectTarget, keys?: string[]): Promise<TapGate> {
  const seen = await inspectScreenAt(where);
  if (!seen) return OPEN_TAP;
  if (where === 'focus' && !PRESSABLE.test(seen.type)) return OPEN_TAP;
  const input: ScreenActionInput = {
    kind: where === 'focus' ? 'key' : 'click', label: seen.name, role: seen.type, app: seen.process,
    window: seen.window, context: seen.context, keys, grounding: 'UIA',
  };
  const verdict = assessScreenAction(input).verdict;
  if (verdict !== 'consent' && verdict !== 'prohibited') return OPEN_TAP;
  const principal: Principal = deviceId ? { kind: 'device', id: deviceId, label: 'Paired phone', interactive: true } : LOCAL_USER;
  const ticket = await guard({
    tool: 'desktop', args: screenActionArgs(input), origin: 'remote-input', principal, agent: null,
    channel: deviceId ? `mobile:${deviceId}:mirror` : 'main', title: 'Phone tap',
    signal: AbortSignal.timeout(65_000), approvalTtlMs: 60_000,
  });
  if (!ticket.allowed) return { allowed: false, finish() { /* refused: nothing ran */ } };
  const again = await inspectScreenAt(where);
  if (!again || again.name !== seen.name || again.type !== seen.type || again.window !== seen.window || again.process !== seen.process) {
    ticket.finish({ ok: false, note: 'The control under the tap changed while it waited, so it was not pressed.' });
    return { allowed: false, finish() { /* already recorded */ } };
  }
  return { allowed: true, finish: (ok) => ticket.finish({ ok, note: ok ? 'Pressed from the phone after approval.' : 'The press could not be sent.' }) };
}

/**
 * Input from the phone's mirror, shared by the HTTP route and the mirror's
 * socket.
 *
 * Applied strictly in the order it was sent, through one chain: two quick
 * requests (a tap, then the first letters typed) must never overtake each
 * other, whichever way they arrived.
 *
 * Coordinates are normalised (0..1) and forwarded straight to the agent, which
 * positions the cursor with an ABSOLUTE mouse event — correct on any
 * resolution or display scaling, with no screen-size lookup in the hot path.
 * `remote` is itself "screen mirroring PLUS mouse/keyboard control" (see
 * permissions.ts), so a device granted it may drive input inside the mirror.
 */

/**
 * May a phone's live mirror send input right now?
 *
 * The mirror's socket carries taps and keys many times a second, so each one
 * is not a separate record. Instead the gateway is asked for a short control
 * window — 30 seconds — as this device, with its permissions, the lock and
 * the policy as they are at that moment, and the decision is in the security
 * log. Any change voids the window: a lock (checked on every batch), the
 * lock count moving, or the policy changing. A device that is revoked or
 * loses "Screen mirroring & control" is refused at the next window, and its
 * socket is closed sooner than that by the mirror's own per-frame check.
 */
export function remoteInputGate(deviceId: string | null, opts: { ttlMs?: number } = {}) {
  const ttl = opts.ttlMs ?? 30_000;
  let until = 0;
  let seq = -1;
  let version = -1;
  return async (): Promise<boolean> => {
    if (isLocked()) { until = 0; return false; }
    const policy = getPolicy();
    if (Date.now() < until && seq === lockGeneration() && version === policy.version) return true;
    until = 0;
    const principal: Principal = deviceId ? { kind: 'device', id: deviceId, label: 'Paired phone', interactive: true } : LOCAL_USER;
    const ticket = await guard({
      tool: 'remote', args: {}, origin: 'remote-input', channel: deviceId ? `mobile:${deviceId}:mirror` : 'main',
      remote: { name: 'screen.control', title: 'Live screen control from a paired phone', permission: 'remote', risk: 'medium' },
      principal, agent: null, noPrompt: true, signal: new AbortController().signal,
    });
    if (!ticket.allowed) return false;
    ticket.finish({ ok: true, note: `Live control allowed for the next ${Math.round(ttl / 1000)} seconds.` });
    until = Date.now() + ttl; seq = lockGeneration(); version = policy.version;
    return true;
  };
}

export interface ScreenInputEvent {
  type?: string;
  x?: number; y?: number;
  dx?: number; dy?: number;
  button?: string; count?: number; down?: boolean;
  text?: string;
  key?: string; keys?: string[]; mods?: string[];
}

let chain: Promise<unknown> = Promise.resolve();
function inOrder<T>(fn: () => Promise<T>): Promise<T> {
  const job = chain.then(fn, fn);
  chain = job.catch(() => {});
  return job;
}

/**
 * Applies a batch; true when it ended with a left click (a text box may now
 * have the caret). With `from`, presses are judged first (see `judgeTap`) and
 * the batch stops at the first one that is refused.
 */
export function applyScreenInput(events: ScreenInputEvent[], from?: { deviceId: string | null }): Promise<boolean> {
  const D = screenInputDriver;
  const judge = (where: InspectTarget, keys?: string[]) => (from ? judgeTap(from.deviceId, where, keys) : Promise.resolve(OPEN_TAP));
  return inOrder(() => asInputFrom('phone', async () => {
    let clicked = false;
    let heldBack = false;
    for (const ev of events) {
      switch (ev.type) {
        case 'move':
          await D.moveMouse(Number(ev.x), Number(ev.y));
          break;
        case 'click': {
          const right = ev.button === 'right';
          const count = ev.count === 2 ? 2 : 1;
          if (ev.x !== undefined && ev.y !== undefined) await D.moveMouse(Number(ev.x), Number(ev.y));
          const gate = right ? OPEN_TAP : await judge('pointer');
          if (!gate.allowed) return false;
          try {
            /* No position: the trackpad's tap, where the pointer already is. */
            if (ev.x === undefined || ev.y === undefined) await D.clickHere(right ? 'right' : 'left', count);
            else await D.clickMouse(Number(ev.x), Number(ev.y), right ? 'right' : 'left', count);
            gate.finish(true);
          } catch (e) { gate.finish(false); throw e; }
          clicked = !right;
          break;
        }
        case 'nudge':
          await D.nudgeMouse(Number(ev.dx) || 0, Number(ev.dy) || 0);
          break;
        case 'button': {
          const right = ev.button === 'right';
          if (ev.down === true && !right) {
            const gate = await judge('pointer');
            if (!gate.allowed) { heldBack = true; return false; }
            await D.mouseButton('left', true);
            gate.finish(true);
            break;
          }
          if (ev.down === false && !right && heldBack) break;      // its press was refused
          await D.mouseButton(right ? 'right' : 'left', ev.down === true);
          if (ev.down === false && !right) clicked = true;
          break;
        }
        case 'wheel':
          await D.wheelMouse(Math.round(Number(ev.dx) || 0), Math.round(Number(ev.dy) || 0));
          break;
        case 'text':
          await D.typeText(String(ev.text ?? ''));
          break;
        case 'key': {
          const names = (Array.isArray(ev.keys) ? ev.keys : [ev.key]).map((k) => String(k ?? ''));
          const vks = names.map((k) => vkFor(k)).filter((v): v is number => v !== null);
          const mods = (Array.isArray(ev.mods) ? ev.mods : []).map((k) => vkFor(String(k))).filter((v): v is number => v !== null);
          if (!vks.length) break;
          const presses = names.some((k) => /^(?:enter|return|space)$/i.test(k));
          const gate = presses ? await judge('focus', names) : OPEN_TAP;
          if (!gate.allowed) return false;
          try { await D.pressCombo(vks, mods); gate.finish(true); } catch (e) { gate.finish(false); throw e; }
          break;
        }
      }
    }
    return clicked;
  }));
}
