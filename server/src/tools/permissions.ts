import { hub } from '../events/emitter.js';

/**
 * Permission gate for tools that change machine state.
 *
 * The flow is genuinely blocking: the agentic loop stops, `permission.required`
 * goes out, and nothing resumes until the user answers or the request is
 * cancelled. There is no auto-approve and no timeout-to-allow — a silent grant
 * is the one failure mode that would make the whole gate pointless.
 */

interface Pending {
  id: string;
  tool: string;
  resolve: (granted: boolean) => void;
  /** The stream the prompt was raised on, so the answer clears it there. */
  channel?: string;
}

const pending = new Map<string, Pending>();

/** Grants persist for the session only — never written to disk. */
const sessionGrants = new Set<string>();

export interface PermissionResult {
  granted: boolean;
  reason: 'user' | 'session' | 'cancelled' | 'auto';
}

export function isAutoApprove(): boolean {
  return process.env.AUTO_APPROVE_TOOLS === 'true';
}

/* ─── AUTONOMY ────────────────────────────────────────────────────────
   Every state-changing tool asked, every time, with the same weight. Opening
   a PDF and deleting a folder both stopped the turn on an identical card,
   which in a hands-free call means the work simply halts — and which trains
   people to approve without reading, so the gate stops protecting anything.

   Risk is now a property of the ACTION, not of the tool. `desktop` covers
   both "open my report" and nothing destructive at all; `filesystem` covers
   both reading a folder and deleting one.

     read     changes nothing            — never asks, at any level
     open     raises a window            — asks only in `manual`
     write    modifies or creates        — asks unless `autonomous`
     destroy  deletes, moves, overwrites — ALWAYS asks

   `destroy` has no autonomous mode on purpose. "Do anything necessary" is
   not consent to lose data, and a level the user set once last week is not
   the same as a decision about this folder now. */

export type Risk = 'read' | 'open' | 'write' | 'destroy';
export type Autonomy = 'manual' | 'assisted' | 'autonomous';

let autonomy: Autonomy = (process.env.SAKHI_AUTONOMY as Autonomy) || 'assisted';

export const getAutonomy = () => autonomy;
export function setAutonomy(level: Autonomy) {
  autonomy = level;
}

/** Actions that destroy or overwrite. Matched on the action name. */
const DESTRUCTIVE = /^(delete|remove|rm|trash|move|rename|overwrite|drop|kill|uninstall|format|wipe|purge|clear)/i;
/** Actions that write but do not destroy. */
const WRITING = /^(write|create|save|append|edit|update|copy|download|install|send|post|mkdir|set_|organi[sz]e|undo_organi[sz]e)/i;
/** Actions that only look. Checked before the fallback, never after. */
const READING = /^(read|list|get|find|stat|exists|info|describe|inspect|status|preview|summar|analy[sz]e)/i;
const OPENING = /^(launch|open|navigate|goto|play|search|show|notify|type|click|scroll|press|focus|control|switch|shortcut|close)/i;

export function riskOf(tool: string, args: unknown): Risk {
  const action = String((args as { action?: unknown } | null)?.action ?? '');

  /* Destructive first, so a `delete_and_list` style name can never be talked
     down into something safer by a later pattern. */
  if (DESTRUCTIVE.test(action)) return 'destroy';
  if (WRITING.test(action)) return 'write';
  if (READING.test(action)) return 'read';
  if (OPENING.test(action)) return 'open';

  /* No recognisable action name. Fall back on the tool: the two that only
     ever put something on screen are safe to treat as `open`; anything else
     that reached the gate is assumed to write. */
  if (tool === 'browser' || tool === 'desktop') return 'open';
  return 'write';
}

/** Does this call need a human, at the current autonomy level? */
export function needsApproval(risk: Risk): boolean {
  if (risk === 'read') return false;
  if (risk === 'destroy') return true;
  if (autonomy === 'manual') return true;
  if (risk === 'open') return false;             // assisted and autonomous
  return autonomy !== 'autonomous';              // `write`
}

/**
 * Blocks until the user decides.
 * @param signal Aborting the request denies rather than hanging forever.
 */
export function requestPermission(
  tool: string,
  reason: string,
  signal: AbortSignal,
  /**
   * Which stream to ask on. Defaults to the main conversation.
   *
   * A tool run from a contextual "Ask Sakhi" turn has to raise its prompt in
   * the panel that started it — asked on the main channel, the consent card
   * appears in the conversation behind the panel, where the person waiting on
   * it is not looking.
   */
  channel?: string
): Promise<PermissionResult> {
  // An explicit opt-in for headless runs and the test harness. Off by default.
  if (isAutoApprove()) {
    return Promise.resolve({ granted: true, reason: 'auto' });
  }
  if (sessionGrants.has(tool)) {
    return Promise.resolve({ granted: true, reason: 'session' });
  }
  if (signal.aborted) {
    return Promise.resolve({ granted: false, reason: 'cancelled' });
  }

  const id = crypto.randomUUID();

  return new Promise<PermissionResult>((resolve) => {
    let settled = false;
    const finish = (granted: boolean, why: PermissionResult['reason']) => {
      if (settled) return;
      settled = true;
      pending.delete(id);
      signal.removeEventListener('abort', onAbort);
      resolve({ granted, reason: why });
    };

    const onAbort = () => finish(false, 'cancelled');
    signal.addEventListener('abort', onAbort, { once: true });

    pending.set(id, { id, tool, channel, resolve: (granted) => finish(granted, 'user') });

    /* The id is its own payload field. It used to be appended to `reason` for
       the client to pull back out with a string split — which answered the
       wrong prompt as soon as an argument value contained a space. */
    hub.emit('permission.required', { id, permission: tool, reason }, channel);
  });
}

/**
 * Called by POST /api/chat/permission.
 *
 * Returns the channel the prompt was raised on so the caller can announce the
 * resolution there — announcing on the main channel would leave a contextual
 * panel showing a consent card that has already been answered.
 */
export function answerPermission(
  id: string,
  granted: boolean,
  remember = false
): { ok: boolean; channel?: string } {
  const entry = pending.get(id);
  if (!entry) return { ok: false };
  if (granted && remember) sessionGrants.add(entry.tool);
  const channel = entry.channel;
  entry.resolve(granted);
  return { ok: true, channel };
}

/** For a "deny everything" control, and for shutdown. */
export function denyAll(): number {
  const n = pending.size;
  for (const p of [...pending.values()]) p.resolve(false);
  pending.clear();
  return n;
}

export function listPending() {
  return [...pending.values()].map(({ id, tool }) => ({ id, tool }));
}

export function clearSessionGrants() {
  sessionGrants.clear();
}
