import crypto from 'node:crypto';
import { onGatewayEvent, type GatewayEvent } from '../gateway/gateway.js';
import { getPolicy } from '../gateway/policy.js';
import type { ReasonCode } from '../gateway/types.js';
import type { RequestHandle } from '../orchestrator/orchestrator.js';
import { bindingFor, expireDue } from '../learning/rules.js';
import { runInRequest, setRuleResolver, trackRestricted, type RequestContext, type RequestOrigin } from './context.js';
import { activeGuest } from './guest.js';
import { authStatus } from './pin.js';
import {
  activeOwnerSession, announce, contributeStatus, isLocked, lockGeneration, ownerOnlyVoice, spendProof, startOwnerSession, touchOwnerSession,
} from './session.js';
import { logTrust } from './vault.js';
import { claimUtterance } from './voice.js';

/**
 * The Security Supervisor: the one place a request is let in.
 *
 * Every way of asking Sakhi for something — typing, speaking, a paired phone,
 * a scheduled run — comes through `admit*` before any agent sees it. What
 * comes out is one of three things, decided here in code and never by a
 * model:
 *
 *   route          a frozen RequestContext saying who this is for and what
 *                  the turn may draw on. The agents run under it, and the
 *                  gateway judges every tool call against it.
 *   auth_required  the request is parked, server-side, until the owner
 *                  verifies for THAT request. Nothing has been routed.
 *   deny           nothing runs.
 *
 * The supervisor does not authorise actions. Being routed means "this turn
 * may start, as this principal"; whether the turn may then open a file or
 * send an email is asked of the gateway, action by action.
 */

export type Admission =
  | { outcome: 'route'; context: RequestContext }
  | { outcome: 'auth_required'; pendingId: string; expiresAt: number; reason: PendingReason; message: string }
  | { outcome: 'deny'; code: ReasonCode; message: string };

export type PendingReason = 'locked' | 'unverified-speaker' | 'voice-unavailable';

const TURN_MS = 10 * 60_000;
const SLACK_MS = 60_000;

const LOCAL = { kind: 'user' as const, id: 'local-user', label: 'You (this computer)' };

function context(c: Omit<RequestContext, 'requestId' | 'policyVersion' | 'createdAt' | 'expiresAt' | 'lockSeq'> & { maxMs?: number }): RequestContext {
  const { maxMs, ...rest } = c;
  const now = Date.now();
  let policyVersion = 0;
  try { policyVersion = getPolicy().version; } catch { /* judged again by the gateway, which fails closed on its own */ }
  return Object.freeze({
    ...rest,
    principal: Object.freeze({ ...rest.principal }),
    privacy: Object.freeze({ ...rest.privacy }),
    tools: rest.tools ? Object.freeze([...rest.tools]) : null,
    requestId: crypto.randomUUID(), policyVersion, createdAt: now, expiresAt: now + (maxMs ?? TURN_MS) + SLACK_MS,
    lockSeq: lockGeneration(),
  });
}

const FULL = { memory: true, history: true, schedule: true };

/* ─── REQUESTS WAITING FOR THE OWNER ───────────────────────────────────
   Held here, on the server, with the words exactly as they arrived. The
   client is given an id and nothing it could send back differently: when the
   owner verifies, what runs is what was parked. */

interface Pending {
  id: string;
  reason: PendingReason;
  via: 'keyboard' | 'voice';
  message: string;
  /** The rest of the original request (conversation, model choice…), kept opaque. */
  payload: unknown;
  createdAt: number;
  expiresAt: number;
  timer: NodeJS.Timeout;
}
const pending = new Map<string, Pending>();
const MAX_PENDING = 5;

const REASON_TEXT: Record<PendingReason, string> = {
  locked: 'Sakhi is locked. Enter your PIN to run this.',
  'unverified-speaker': "I couldn't verify that voice. Enter your PIN, or confirm on your phone, to run this.",
  'voice-unavailable': "Voice matching isn't available right now, so I need your PIN to run this.",
};

function park(reason: PendingReason, via: 'keyboard' | 'voice', message: string, payload: unknown): Admission {
  /* Oldest out: an unknown voice repeating itself must not be able to pile
     up requests for the owner to wade through. */
  while (pending.size >= MAX_PENDING) dropPending([...pending.keys()][0], 'superseded');
  const id = crypto.randomUUID();
  let ttl = 120_000;
  try { ttl = getPolicy().trust.pendingRequestSeconds * 1000; } catch { /* default */ }
  const expiresAt = Date.now() + ttl;
  const timer = setTimeout(() => dropPending(id, 'expired'), ttl + 25);
  timer.unref?.();
  pending.set(id, { id, reason, via, message, payload, createdAt: Date.now(), expiresAt, timer });
  logTrust({
    tool: 'supervisor', operation: 'admit.desktop', decision: 'REQUIRE_APPROVAL', reasonCode: 'OWNER_AUTH_REQUIRED',
    requestId: id, args: { via, reason }, trust: reason === 'locked' ? 'locked' : 'unverified',
    message: reason === 'locked'
      ? 'A request arrived while Sakhi was locked. It is waiting for the owner and has not been routed to any agent.'
      : 'A spoken request could not be matched to the owner. It is waiting for the owner and has not been routed to any agent.',
  });
  announce();
  return { outcome: 'auth_required', pendingId: id, expiresAt, reason, message: REASON_TEXT[reason] };
}

function dropPending(id: string, why: 'expired' | 'cancelled' | 'superseded') {
  const p = pending.get(id);
  if (!p) return false;
  clearTimeout(p.timer);
  pending.delete(id);
  logTrust({
    tool: 'supervisor', operation: 'pending.drop', decision: 'DENY', reasonCode: why === 'expired' ? 'APPROVAL_EXPIRED' : 'APPROVAL_CANCELLED',
    requestId: id, args: { why }, message: `A request waiting for the owner was dropped (${why}). Nothing was run.`,
  });
  announce();
  return true;
}

export const cancelPending = (id: string) => dropPending(id, 'cancelled');

export function listPendingRequests() {
  const now = Date.now();
  return [...pending.values()].filter((p) => p.expiresAt > now).map((p) => ({
    id: p.id, reason: p.reason, via: p.via, expiresAt: p.expiresAt, createdAt: p.createdAt,
    /* Shown to the owner so they know what they are being asked to release. */
    preview: p.message.replace(/\s+/g, ' ').slice(0, 120),
    message: REASON_TEXT[p.reason],
  }));
}

contributeStatus(() => ({ pending: listPendingRequests() }));

/**
 * Releases one parked request.
 *
 * `proof` must have been minted for this id by a PIN verified in the last
 * minute. The request comes back exactly as it was parked, with a fresh
 * owner context — and then goes through the gateway like any other turn, so
 * verifying releases the request without approving anything inside it.
 */
export function resumePending(id: string, proof: string | undefined, holder = 'local-user'):
  { ok: true; message: string; via: 'keyboard' | 'voice'; payload: unknown; context: RequestContext } | { ok: false; error: string } {
  const p = pending.get(id);
  if (!p || p.expiresAt <= Date.now()) {
    if (p) dropPending(id, 'expired');
    return { ok: false, error: 'That request is no longer waiting. Ask again.' };
  }
  if (spendProof(proof, `pending:${id}`, holder) !== 'ok') {
    return { ok: false, error: 'Verify with your PIN to run this request.' };
  }
  clearTimeout(p.timer);
  pending.delete(id);
  const locked = isLocked();
  /* Verified while unlocked: the owner is here, so the next spoken requests
     are theirs for a while. Verified while locked: this one request runs and
     the lock stays exactly as the owner left it. */
  if (!locked) startOwnerSession(holder === 'local-user' ? 'pin' : 'mobile', holder === 'local-user' ? undefined : holder);
  const ctx = context({
    origin: p.via === 'voice' ? 'desktop-voice' : 'desktop-keyboard', principal: LOCAL, trust: 'owner',
    voice: 'pin', privacy: FULL, tools: null, channel: 'main', pinAuthenticated: true,
  });
  logTrust({
    tool: 'supervisor', operation: 'pending.resume', requestId: ctx.requestId, correlationId: id, trust: 'owner', args: { via: p.via },
    message: 'The owner verified for a waiting request. It was routed as the owner; each action in it is still judged by the gateway.',
  });
  announce();
  return { ok: true, message: p.message, via: p.via, payload: p.payload, context: ctx };
}

/* ─── ADMISSION ─────────────────────────────────────────────────────── */

export interface DesktopRequest {
  /** How the words arrived. From the desktop's own authenticated window; it can only ever make a request LESS trusted. */
  via: 'keyboard' | 'voice';
  message: string;
  /** Voice only: the id the speech route issued for this utterance. */
  utteranceId?: unknown;
  conversationId?: string;
  /** Kept with a parked request and handed back untouched when it is released. */
  payload?: unknown;
  /** A contextual side panel: refused when it cannot run, rather than parked. */
  panel?: boolean;
  channel?: string;
}

export function admitDesktop(r: DesktopRequest): Admission {
  const auth = authStatus();
  const origin: RequestOrigin = r.panel ? 'context-panel' : r.via === 'voice' ? 'desktop-voice' : 'desktop-keyboard';
  const channel = r.channel ?? 'main';

  /* No PIN has been set up: there is no owner to tell apart from anyone
     else, and Sakhi behaves as it did before this layer existed. Reported as
     UNPROTECTED everywhere so it is a known state, not a silent one. */
  if (!auth.configured) {
    return { outcome: 'route', context: context({ origin, principal: LOCAL, trust: 'owner', voice: r.via === 'voice' ? 'unprotected' : undefined, conversationId: r.conversationId, privacy: FULL, tools: null, channel }) };
  }

  if (isLocked()) {
    if (r.panel) return { outcome: 'deny', code: 'LOCKED', message: 'Sakhi is locked. Unlock it to continue.' };
    return park('locked', r.via, r.message, r.payload);
  }

  if (r.via === 'keyboard') {
    return { outcome: 'route', context: context({ origin, principal: LOCAL, trust: 'owner', conversationId: r.conversationId, privacy: FULL, tools: null, channel }) };
  }

  /* ── A spoken request ─────────────────────────────────────────────
     Owner-only voice is the owner's switch, off until they turn it on. With
     it off a spoken request is the owner's, as before — said so in the
     context, so the log shows the voice was not checked rather than implying
     that it was. */
  if (!ownerOnlyVoice()) {
    return { outcome: 'route', context: context({ origin, principal: LOCAL, trust: 'owner', voice: 'not-checked', conversationId: r.conversationId, privacy: FULL, tools: null, channel }) };
  }
  if (activeOwnerSession()) {
    touchOwnerSession();
    return { outcome: 'route', context: context({ origin, principal: LOCAL, trust: 'owner', voice: 'owner-session', conversationId: r.conversationId, privacy: FULL, tools: null, channel }) };
  }

  /* The verdict is the server's own, looked up by id. A body that says
     "speaker: owner" says nothing: there is no field for it. */
  const verdict = claimUtterance(r.utteranceId, r.message);
  if (verdict === 'owner') {
    logTrust({ tool: 'supervisor', operation: 'admit.voice', trust: 'owner-voice', args: { speaker: 'matched' },
      message: 'A spoken request matched the enrolled owner voice and was routed. High-risk actions in it still need the PIN.' });
    return { outcome: 'route', context: context({ origin, principal: LOCAL, trust: 'owner-voice', voice: 'matched', conversationId: r.conversationId, privacy: FULL, tools: null, channel }) };
  }

  const guest = activeGuest();
  if (guest) {
    logTrust({
      tool: 'supervisor', operation: 'admit.guest', trust: 'guest', principal: { kind: 'guest', id: guest.id, label: 'Guest (voice)' },
      args: { speaker: verdict }, message: 'A spoken request from an unverified voice was routed as a guest, inside the guest scope.',
    });
    return {
      outcome: 'route',
      context: context({
        origin, principal: { kind: 'guest', id: guest.id, label: 'Guest (voice)' }, trust: 'guest', voice: verdict,
        guestSessionId: guest.id, conversationId: undefined,
        privacy: { memory: guest.scope.memory, history: false, schedule: guest.scope.schedule },
        tools: guest.scope.tools, channel,
      }),
    };
  }

  return park(verdict === 'not-enrolled' || verdict === 'unavailable' || verdict === 'error' ? 'voice-unavailable' : 'unverified-speaker', 'voice', r.message, r.payload);
}

export interface MobileRequest { device: { id: string; name: string }; turnId: string; conversationId?: string }

/**
 * A request from a paired phone. The route has already resolved the bearer
 * token to a device row; here that device becomes the principal, and stays
 * the principal for everything the turn does on the desktop. It is never
 * converted into "the local user" because the work happens to run here.
 */
export function admitMobile(r: MobileRequest): Admission {
  if (isLocked()) {
    logTrust({ tool: 'supervisor', operation: 'admit.mobile', decision: 'DENY', reasonCode: 'LOCKED', deviceId: r.device.id,
      principal: { kind: 'device', id: r.device.id, label: r.device.name }, message: `${r.device.name} asked for something while Sakhi was locked. Nothing was routed.` });
    return { outcome: 'deny', code: 'LOCKED', message: 'Sakhi is locked. Unlock it from Security on this phone, or at the computer.' };
  }
  return {
    outcome: 'route',
    context: context({
      origin: 'mobile', principal: { kind: 'device', id: r.device.id, label: r.device.name }, deviceId: r.device.id,
      conversationId: r.conversationId, privacy: FULL, tools: null, channel: `mobile:${r.device.id}:${r.turnId}`,
    }),
  };
}

export interface ScheduledRequest { id: string; title: string; ruleId?: string; ruleVersion?: number; maxMinutes?: number }

/**
 * A scheduled run. Nobody is present, so there is no identity to check — what
 * is checked is the authority the run claims: the rule it is bound to must be
 * in force, in the version it names, right now.
 */
export function admitScheduled(job: ScheduledRequest): Admission {
  expireDue();
  const principal = { kind: 'scheduled-job' as const, id: job.id, label: `Scheduled: ${job.title}`.slice(0, 80) };
  let requireRule = false;
  try { requireRule = getPolicy().scheduled.requireRule; } catch { requireRule = true; }

  if (!job.ruleId) {
    if (requireRule) {
      logTrust({ tool: 'supervisor', operation: 'admit.scheduled', decision: 'DENY', reasonCode: 'RULE_NOT_ACTIVE', principal, trust: 'unattended',
        message: `"${job.title}" was not started: scheduled tasks need an approved rule, and it has none.` });
      return { outcome: 'deny', code: 'RULE_NOT_ACTIVE', message: 'Scheduled tasks need an approved rule, and this one has none.' };
    }
    return { outcome: 'route', context: context({ origin: 'scheduled', principal, taskId: job.id, privacy: FULL, tools: null, channel: `job:${job.id}`, maxMs: 15 * 60_000 }) };
  }

  const binding = bindingFor(job.ruleId, job.ruleVersion ?? -1, { used: 0, overtime: false });
  if (!binding.active) {
    logTrust({ tool: 'supervisor', operation: 'admit.scheduled', decision: 'DENY', reasonCode: 'RULE_NOT_ACTIVE', principal, trust: 'unattended',
      rule: `${job.ruleId}@${job.ruleVersion ?? '?'}`, message: `"${job.title}" was not started: ${binding.why ?? 'its rule is not in force'}.` });
    return { outcome: 'deny', code: 'RULE_NOT_ACTIVE', message: `${binding.why ?? 'Its rule is not in force'}, so it did not run.` };
  }
  const minutes = Math.min(15, Math.max(1, job.maxMinutes ?? 10));
  logTrust({ tool: 'supervisor', operation: 'admit.scheduled', principal, trust: 'unattended', rule: `${binding.id}@${binding.version}`,
    message: `"${job.title}" started under the rule "${binding.name}" (version ${binding.version}). Each action is checked against it.` });
  return {
    outcome: 'route',
    context: context({
      origin: 'scheduled', principal, taskId: job.id, rule: { id: binding.id, version: binding.version },
      /* A rule-bound run works from its instruction and its scope. The
         owner's memory is not part of what was approved. */
      privacy: { memory: false, history: false, schedule: false },
      tools: [...new Set(binding.operations.map((o) => o.slice(0, o.indexOf('.'))))],
      channel: `job:${job.id}`, maxMs: minutes * 60_000,
    }),
  };
}

/**
 * Was a spoken "yes" said by someone entitled to approve?
 *
 * Used for approval cards answered by voice. With no PIN there is no owner
 * to distinguish and a spoken answer works as it always did; with one, the
 * voice has to be the owner's by the server's own reckoning.
 */
export function spokenAnswerTrust(utteranceId: unknown, said: string): { protection: boolean; voiceTrusted: boolean } {
  if (isLocked()) return { protection: true, voiceTrusted: false };
  if (!ownerOnlyVoice()) return { protection: false, voiceTrusted: true };
  if (activeOwnerSession()) return { protection: true, voiceTrusted: true };
  return { protection: true, voiceTrusted: claimUtterance(utteranceId, said) === 'owner' };
}

/* ─── WHAT A TURN ACTUALLY DID ─────────────────────────────────────────
   Counted from the gateway's own records, per turn. This is the evidence a
   scheduled run's outcome is read from, the counter a rule's action limit is
   checked against, and the only thing the Learning Agent is shown. */

export interface LedgerAction { key: string; risk: string; effect: string; pre: boolean; paths: string[]; hosts: string[]; format?: string }
export interface Ledger {
  context: RequestContext;
  startedAt: number;
  deadline: number;
  /** Actions the gateway let through (questions to the user are not actions). */
  allowed: number;
  succeeded: number;
  failed: number;
  /** Allowed actions that changed or sent something. */
  effects: number;
  denied: { key: string; reasonCode: string; message: string }[];
  actions: LedgerAction[];
}

const ledgers = new Map<string, Ledger>();
const byRequest = new Map<string, Ledger>();

onGatewayEvent((e: GatewayEvent) => {
  const l = ledgers.get(e.correlationId);
  if (!l) return;
  const key = `${e.tool}.${e.operation}`;
  if (e.state === 'ALLOWED') {
    if (e.effect === 'interact') return;
    l.allowed += 1;
    if (e.effect !== 'read' && e.effect !== 'open') l.effects += 1;
    l.actions.push({ key, risk: e.risk, effect: e.effect, pre: e.pre, paths: e.paths, hosts: e.hosts, format: e.format });
  } else if (e.state === 'SUCCEEDED') l.succeeded += 1;
  else if (e.state === 'FAILED') l.failed += 1;
  else if (e.state === 'DENIED' || e.state === 'EXPIRED') l.denied.push({ key, reasonCode: e.reasonCode ?? 'DENIED', message: e.message });
});

setRuleResolver((ctx) => {
  if (!ctx.rule) return undefined;
  const l = byRequest.get(ctx.requestId);
  return bindingFor(ctx.rule.id, ctx.rule.version, { used: l?.allowed ?? 0, overtime: l ? Date.now() > l.deadline : false });
});

type TurnObserver = (ledger: Ledger, turn: { message: string; ok: boolean }) => void;
const observers = new Set<TurnObserver>();
/** The Learning Agent listens here. It is handed the ledger and the owner's own words — nothing a page or a model wrote. */
export function onTurnFinished(fn: TurnObserver): () => void { observers.add(fn); return () => observers.delete(fn); }

/**
 * Runs a turn under its context.
 *
 * Sets the context on the handle (how it reaches the gateway), enters the
 * async scope (how it reaches code with no handle), opens the ledger, and —
 * for a guest — marks the channel so a call that lost both is still judged as
 * the guest.
 */
export async function supervised<T>(h: RequestHandle, ctx: RequestContext, message: string, work: () => Promise<T>): Promise<T> {
  h.security = ctx;
  const ledger: Ledger = {
    context: ctx, startedAt: Date.now(), deadline: ctx.expiresAt - SLACK_MS,
    allowed: 0, succeeded: 0, failed: 0, effects: 0, denied: [], actions: [],
  };
  ledgers.set(h.id, ledger);
  byRequest.set(ctx.requestId, ledger);
  const untrack = trackRestricted(ctx);
  let ok = false;
  try {
    const out = await runInRequest(ctx, work);
    ok = h.state === 'running' || h.state === 'completed';
    return out;
  } finally {
    untrack();
    ledgers.delete(h.id);
    byRequest.delete(ctx.requestId);
    closed.set(h.id, ledger);
    if (closed.size > 50) closed.delete([...closed.keys()][0]);
    for (const fn of observers) { try { fn(ledger, { message, ok }); } catch { /* learning must never break a turn */ } }
  }
}

const closed = new Map<string, Ledger>();
/** The ledger of a running or recently finished turn, by request-handle id. */
export const ledgerFor = (handleId: string): Ledger | undefined => ledgers.get(handleId) ?? closed.get(handleId);

/** For tests. */
export function _resetSupervisor() {
  for (const p of pending.values()) clearTimeout(p.timer);
  pending.clear();
  ledgers.clear(); byRequest.clear(); closed.clear();
}
