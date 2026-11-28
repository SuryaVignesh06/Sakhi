import { hub } from '../events/emitter.js';
import fs from 'node:fs';
import path from 'node:path';
import { securityDir } from '../gateway/context.js';
import { atomicWrite } from '../security/atomic.js';
import { currentRequest } from '../trust/context.js';
import { currentTurn } from '../gateway/context.js';

/**
 * Approval: the part of the gate that waits for a person.
 *
 * The flow is genuinely blocking: the agentic loop stops, `permission.required`
 * goes out, and nothing resumes until the user answers, the request is
 * cancelled, or the card expires. There is no timeout-to-allow — a silent
 * grant is the one failure mode that would make the whole gate pointless.
 *
 * An approval is not a yes to a tool. It is a yes to one exact action: the
 * gateway hands this module a `binding` (a hash of who asked, which operation,
 * which arguments, which files, under which policy version), and the approval
 * that comes back can be spent once, on that binding only. Change one
 * argument and the hash differs, so the approval does not fit.
 *
 * The policy that decides WHETHER to ask lives in gateway/gateway.ts. This
 * file only holds the pending cards and the answers to them.
 */

interface Pending {
  id: string;
  tool: string;
  /** The stream the prompt was raised on, so the answer clears it there. */
  channel?: string;
  /** Hash of the exact action. Absent only for the legacy in-task prompts. */
  binding?: string;
  /** Set when "don't ask again this session" may be offered for this action. */
  grantKey?: string;
  /** Only the verified owner may say yes: a click or a spoken "yes" is not enough. */
  ownerAuth: boolean;
  /**
   * The paired device whose request raised this card. That device cannot be
   * the one that approves it — asking for something is not authority to
   * agree to it — unless the owner's PIN was entered there.
   */
  independentOf?: string;
  /** High-risk prompts cannot be approved by voice while voice protection is on. */
  risk: string;
  reason: string;
  expiresAt: number;
  finish: (status: ApprovalStatus, by?: string) => void;
}

/**
 * How an answer to a card arrived.
 *
 *   click   pressed in Sakhi's own window on this computer
 *   voice   a spoken "yes" — `voiceTrusted` says whether the server itself
 *           established that the speaker is the owner
 *   device  tapped on a paired phone
 *
 * `owner` is set by the route only after it spent a PIN proof minted for this
 * exact card. Nothing here is taken from the request's own description of
 * itself beyond `via`, and a wrong `via` can only make an answer weaker.
 */
export interface AnswerAuth {
  via: 'click' | 'voice' | 'device';
  /** `device` only: which paired device is answering. Set by the route from the token, never from the body. */
  deviceId?: string;
  owner?: boolean;
  voiceTrusted?: boolean;
  /** Whether a PIN exists. Without one there is no owner to distinguish, and answers work as they always did. */
  protection?: boolean;
}

export type ApprovalStatus = 'granted' | 'denied' | 'cancelled' | 'expired';

const pending = new Map<string, Pending>();

/**
 * Approvals that were granted and not yet spent.
 *
 * Held only until the gateway consumes them, which happens immediately. The
 * short lifetime is what makes "approve now, replay later" impossible.
 */
interface Issued { binding: string; expiresAt: number; used: boolean }
const issued = new Map<string, Issued>();
const CONSUME_WINDOW_MS = 60_000;

/**
 * "Don't ask again this session" — remembered per exact operation and per
 * principal, in memory only. Never offered for a high-risk action, and never
 * broad enough to cover a different operation of the same tool: saying yes
 * to listing a folder once is not saying yes to deleting one later.
 */
const sessionGrants = new Map<string, { since: number; label: string }>();

export interface PermissionResult {
  granted: boolean;
  reason: 'user' | 'session' | 'cancelled' | 'auto' | 'expired';
}

/**
 * An opt-in for headless runs and the test harness. Off by default.
 *
 * It answers medium-risk cards only. A high-risk action still waits for a
 * person however this is set, so it cannot be used as a master switch.
 */
export function isAutoApprove(): boolean {
  return false;
}

/* ─── AUTONOMY ────────────────────────────────────────────────────────
   How much runs without a card. Risk is a property of the ACTION, not of the
   tool: `desktop` covers both "open my report" and emptying the Recycle Bin.

     manual      everything that changes anything asks
     assisted    opening, clicking and typing run; writing and sending ask
     autonomous  writing and sending run too

   High-risk actions — deleting, overwriting, changing the system — ask at
   every level. "Do anything necessary" is not consent to lose data, and a
   level set once last week is not a decision about this folder now. */

export type Risk = 'read' | 'open' | 'write' | 'destroy';
export type Autonomy = 'manual' | 'assisted' | 'autonomous';

let autonomy: Autonomy = (process.env.SAKHI_AUTONOMY as Autonomy) || 'assisted';
if (!['manual', 'assisted', 'autonomous'].includes(autonomy)) autonomy = 'assisted';

export const getAutonomy = (): Autonomy => {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(securityDir(), 'autonomy.json'), 'utf8'));
    return ['manual', 'assisted', 'autonomous'].includes(value.level) ? value.level : 'manual';
  } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? autonomy : 'manual'; }
};
export function setAutonomy(level: Autonomy) {
  if (!['manual', 'assisted', 'autonomous'].includes(level)) throw new Error('Invalid autonomy level.');
  atomicWrite(path.join(securityDir(), 'autonomy.json'), JSON.stringify({ level }));
  autonomy = level;
  clearSessionGrants();
}

/* The name-pattern classifier the gate used before the operation catalogue.
   Kept for callers outside the gateway that only want a rough label; no
   authorization decision is made from it any more. */
const DESTRUCTIVE = /^(delete|remove|rm|trash|move|rename|overwrite|drop|kill|uninstall|format|wipe|purge|clear|clean)/i;
const WRITING = /^(write|create|save|append|edit|update|copy|download|install|send|post|mkdir|set_|organi[sz]e|undo_organi[sz]e)/i;
const READING = /^(read|list|get|find|stat|exists|info|describe|inspect|status|preview|summar|analy[sz]e)/i;
const OPENING = /^(launch|open|navigate|goto|play|search|show|notify|type|click|scroll|press|focus|control|switch|shortcut|close)/i;

export function riskOf(tool: string, args: unknown): Risk {
  const action = String((args as { action?: unknown } | null)?.action ?? '');
  if (DESTRUCTIVE.test(action)) return 'destroy';
  if (WRITING.test(action)) return 'write';
  if (READING.test(action)) return 'read';
  if (OPENING.test(action)) return 'open';
  if (tool === 'browser' || tool === 'desktop') return 'open';
  return 'write';
}

export function needsApproval(risk: Risk): boolean {
  if (risk === 'read') return false;
  if (risk === 'destroy') return true;
  if (getAutonomy() === 'manual') return true;
  if (risk === 'open') return false;
  return getAutonomy() !== 'autonomous';
}

/* ─── ASKING ──────────────────────────────────────────────────────── */

/** What the approval card shows. Built by the gateway from the real request. */
export interface ApprovalDetails {
  requestId?: string;
  agent?: string;
  tool?: string;
  operation?: string;
  /** What will happen, in plain words. */
  effect?: string;
  risk?: string;
  /** Files, sites or apps this touches. Redacted; never contents. */
  resources?: string[];
  /** Redacted argument summary. */
  args?: Record<string, string>;
  /** Why it is asking rather than running. */
  why?: string;
}

export interface ApprovalAsk {
  tool: string;
  /** The question, phrased so it can be read aloud and answered by voice. */
  reason: string;
  signal: AbortSignal;
  channel?: string;
  binding: string;
  ttlMs: number;
  /** Present only when a session grant may be offered and honoured. */
  grantKey?: string;
  grantLabel?: string;
  /** Whether AUTO_APPROVE_TOOLS may answer this one. False for high risk. */
  autoEligible: boolean;
  /** The yes must come from the verified owner. Never satisfied by a session grant. */
  ownerAuth?: boolean;
  /** The device that asked. It may not approve its own request without the owner's PIN. */
  independentOf?: string;
  risk?: string;
  details?: ApprovalDetails;
}

export type ApprovalOutcome =
  | { status: 'granted'; approvalId: string; via: 'user' | 'session-grant' | 'auto'; by?: string }
  | { status: 'denied' | 'cancelled' | 'expired'; approvalId?: string };

type Listener = (e: { id: string; tool: string; reason: string; status: 'pending' | ApprovalStatus; channel?: string; bound: boolean }) => void;
const listeners = new Set<Listener>();
/** Lets the gateway record prompts raised from inside a running task. */
export function onApprovalEvent(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const tell: Listener = (e) => { for (const fn of listeners) { try { fn(e); } catch { /* an observer must not break the gate */ } } };

function issue(binding: string): string {
  const id = crypto.randomUUID();
  const now = Date.now();
  for (const [k, v] of issued) if (v.expiresAt < now) issued.delete(k);
  issued.set(id, { binding, expiresAt: now + CONSUME_WINDOW_MS, used: false });
  return id;
}

/**
 * Asks for approval of one exact action and waits.
 *
 * Resolves `granted` with an approval id the gateway must then spend with
 * `consumeApproval`. Anything else — deny, cancel, expiry — resolves without
 * one, and there is no path from those outcomes to execution.
 */
export function requestApproval(ask: ApprovalAsk): Promise<ApprovalOutcome> {
  if (ask.signal.aborted) return Promise.resolve({ status: 'cancelled' });
  if (ask.grantKey && !ask.ownerAuth && !ask.independentOf && sessionGrants.has(ask.grantKey)) {
    return Promise.resolve({ status: 'granted', approvalId: issue(ask.binding), via: 'session-grant' });
  }
  if (ask.autoEligible && isAutoApprove()) {
    return Promise.resolve({ status: 'granted', approvalId: issue(ask.binding), via: 'auto' });
  }

  const id = crypto.randomUUID();
  const expiresAt = Date.now() + ask.ttlMs;

  return new Promise<ApprovalOutcome>((resolve) => {
    let settled = false;
    const finish = (status: ApprovalStatus, by?: string) => {
      if (settled) return;
      settled = true;
      pending.delete(id);
      clearTimeout(timer);
      ask.signal.removeEventListener('abort', onAbort);
      tell({ id, tool: ask.tool, reason: ask.reason, status, channel: ask.channel, bound: true });
      /* A card that expired or was cancelled has to leave the screen too, or
         it sits there offering a button that no longer does anything. */
      if (status === 'expired' || status === 'cancelled') {
        hub.emit('permission.resolved', { id, granted: false, status }, ask.channel);
      }
      resolve(status === 'granted'
        ? { status, approvalId: issue(ask.binding), via: 'user', by }
        : { status, approvalId: id });
    };
    const onAbort = () => finish('cancelled');
    const timer = setTimeout(() => finish('expired'), ask.ttlMs);
    timer.unref?.();
    ask.signal.addEventListener('abort', onAbort, { once: true });

    pending.set(id, {
      id, tool: ask.tool, channel: ask.channel, binding: ask.binding,
      grantKey: ask.ownerAuth || ask.independentOf ? undefined : ask.grantKey,
      ownerAuth: ask.ownerAuth === true, independentOf: ask.independentOf, risk: ask.risk ?? 'medium', reason: ask.reason, expiresAt, finish,
    });
    if (ask.grantKey && ask.grantLabel) grantLabels.set(ask.grantKey, ask.grantLabel);
    tell({ id, tool: ask.tool, reason: ask.reason, status: 'pending', channel: ask.channel, bound: true });

    hub.emit('permission.required', {
      id, permission: ask.tool, reason: ask.reason,
      expiresAt, rememberable: Boolean(ask.grantKey) && !ask.ownerAuth, ...(ask.details ?? {}),
      ownerAuth: ask.ownerAuth === true,
    }, ask.channel);
  });
}

const grantLabels = new Map<string, string>();

/**
 * Spends an approval on the action it was granted for.
 *
 * Checked against the binding the gateway recomputes at the moment of
 * execution — not the one it had when it asked — so an action that changed
 * while the card was open does not run on the old yes.
 */
export function consumeApproval(approvalId: string | undefined, binding: string): 'ok' | 'unknown' | 'mismatch' | 'expired' | 'used' {
  if (!approvalId) return 'unknown';
  const a = issued.get(approvalId);
  if (!a) return 'unknown';
  /* Mismatch is reported ahead of "used": an approval offered for a different
     action is wrong whether or not it has been spent, and that is the more
     useful thing to say. */
  if (a.binding !== binding) return 'mismatch';
  if (a.used) return 'used';
  if (a.expiresAt < Date.now()) { issued.delete(approvalId); return 'expired'; }
  a.used = true;
  return 'ok';
}

/** Issues a single-use approval for a binding. For flows with their own card (the remote action queue). */
export function issueApproval(binding: string): string {
  return issue(binding);
}

/**
 * A confirmation raised from inside a running task — "this button says Pay".
 *
 * These are extra stops on top of the gateway's decision, not a substitute
 * for it. They are never auto-approved and never remembered: each one is
 * about a specific control the task is about to press.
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
  if (signal.aborted) return Promise.resolve({ granted: false, reason: 'cancelled' });

  const id = crypto.randomUUID();
  const ttlMs = 5 * 60_000;

  return new Promise<PermissionResult>((resolve) => {
    let settled = false;
    const finish = (status: ApprovalStatus) => {
      if (settled) return;
      settled = true;
      pending.delete(id);
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      tell({ id, tool, reason, status, channel, bound: false });
      if (status === 'expired' || status === 'cancelled') {
        hub.emit('permission.resolved', { id, granted: false, status }, channel);
      }
      resolve({
        granted: status === 'granted',
        reason: status === 'granted' || status === 'denied' ? 'user' : status,
      });
    };
    const onAbort = () => finish('cancelled');
    const timer = setTimeout(() => finish('expired'), ttlMs);
    timer.unref?.();
    signal.addEventListener('abort', onAbort, { once: true });

    /* A stop raised inside a guest's turn, or one that got in on a matched
       voice, is the owner's to answer — the same rule the gateway applies. */
    const who = currentTurn().security ?? currentRequest();
    const ownerAuth = who?.principal.kind === 'guest' || who?.trust === 'owner-voice';
    pending.set(id, { id, tool, channel, ownerAuth, risk: 'high', reason, expiresAt: Date.now() + ttlMs, finish });
    tell({ id, tool, reason, status: 'pending', channel, bound: false });

    /* The id is its own payload field. It used to be appended to `reason` for
       the client to pull back out with a string split — which answered the
       wrong prompt as soon as an argument value contained a space. */
    hub.emit('permission.required', {
      id, permission: tool.startsWith('computer-action:') ? 'desktop' : tool, reason,
      expiresAt: Date.now() + ttlMs, rememberable: false, risk: 'high',
      why: 'This control looks like consent, payment or something that cannot be undone.',
      ownerAuth,
    }, channel);
  });
}

/**
 * Called by POST /api/chat/permission.
 *
 * Returns the channel the prompt was raised on so the caller can announce the
 * resolution there — announcing on the main channel would leave a contextual
 * panel showing a consent card that has already been answered.
 *
 * An id can be answered once. The entry is removed the moment it settles, so
 * a double-click, a retried request or a replayed one finds nothing and
 * returns `ok: false` rather than answering twice.
 */
export function answerPermission(
  id: string,
  granted: boolean,
  remember = false,
  expectedChannel?: string,
  auth: AnswerAuth = { via: 'click' }
): { ok: boolean; channel?: string; needsOwner?: boolean; reason?: string } {
  const entry = pending.get(id);
  if (!entry) return { ok: false };
  if (expectedChannel !== undefined && entry.channel !== expectedChannel) return { ok: false };

  /* Saying no is always allowed: it only ever takes something away. A yes
     has to come from someone entitled to give it, and the card stays up —
     unanswered, not denied — when it does not. */
  if (granted) {
    if (entry.ownerAuth && auth.owner !== true) {
      return { ok: false, needsOwner: true, reason: 'This one needs the owner. Enter the PIN to approve it.' };
    }
    /* The device that asked cannot be the one that agrees. A different party
       can: the person at the computer, or the owner's PIN on any phone
       allowed to manage security (which is what `owner` records). */
    if (entry.independentOf && auth.via === 'device' && auth.owner !== true && (!auth.deviceId || auth.deviceId === entry.independentOf)) {
      return { ok: false, needsOwner: true, reason: 'A phone cannot approve its own request. Approve it at the computer, or with the owner\'s PIN under Security on a phone allowed to manage it.' };
    }
    if (auth.via === 'voice' && auth.protection) {
      if (!auth.voiceTrusted) return { ok: false, needsOwner: true, reason: 'I could not verify that voice, so that "yes" was not taken as approval.' };
      if (entry.risk === 'high') return { ok: false, needsOwner: true, reason: 'This one cannot be approved by voice. Use the button on screen.' };
    }
  }
  if (granted && remember && entry.grantKey && auth.via !== 'voice') {
    sessionGrants.set(entry.grantKey, { since: Date.now(), label: grantLabels.get(entry.grantKey) ?? entry.tool });
  }
  const channel = entry.channel;
  const by = auth.via === 'device' ? (auth.owner ? 'phone+pin' : 'phone') : auth.via === 'voice' ? 'voice' : auth.owner ? 'desktop+pin' : 'desktop';
  entry.finish(granted ? 'granted' : 'denied', by);
  return { ok: true, channel };
}

/** For a "deny everything" control, and for shutdown. */
export function denyAll(): number {
  const n = pending.size;
  for (const p of [...pending.values()]) p.finish('denied');
  pending.clear();
  return n;
}

export function listPending() {
  return [...pending.values()].map(({ id, tool }) => ({ id, tool }));
}

/** The waiting cards with what a reviewer needs to see. Reasons are already redacted by the gateway. */
export function listPendingDetailed() {
  return [...pending.values()].map(({ id, tool, channel, ownerAuth, independentOf, risk, reason, expiresAt }) =>
    ({ id, tool, channel: channel ?? 'main', ownerAuth, requestedByDevice: independentOf ?? null, risk, reason, expiresAt }));
}

export const pendingInfo = (id: string) => {
  const p = pending.get(id);
  return p ? { ownerAuth: p.ownerAuth, risk: p.risk, channel: p.channel ?? 'main' } : undefined;
};

export function listSessionGrants(): { key: string; label: string; since: number }[] {
  return [...sessionGrants.entries()].map(([key, v]) => ({ key, label: v.label, since: v.since }));
}

export function revokeSessionGrant(key: string): boolean {
  return sessionGrants.delete(key);
}

export function clearSessionGrants() {
  sessionGrants.clear();
}
