import { AsyncLocalStorage } from 'node:async_hooks';
import type { Principal, PrincipalKind, TrustLevel } from '../gateway/types.js';
import { activeGuest } from './guest.js';
import { isLocked, lockGeneration } from './session.js';
import { setActivityContextReader } from '../events/activityAudit.js';

/**
 * The trusted context of one request.
 *
 * Built once, by the Security Supervisor, from things the server itself
 * established — which route the request arrived on, which device token it
 * carried, what the speaker check concluded, which approved rule a scheduled
 * run belongs to. It is frozen and travels with the request's handle, so
 * every tool call the request leads to can be judged for the party that
 * actually started it.
 *
 * Nothing in it is taken from a request body's claims about itself or from
 * anything a model wrote. And it is a record of how the request began, not a
 * standing grant: `principalForContext` turns it into a principal again at
 * the moment of each decision, re-reading everything that could have changed
 * since — the lock, the guest session, the device's permissions, the rule.
 */

export type RequestOrigin = 'desktop-keyboard' | 'desktop-voice' | 'mobile' | 'scheduled' | 'context-panel';

export interface RequestContext {
  readonly requestId: string;
  /** The scheduled job or queued task this belongs to, when there is one. */
  readonly taskId?: string;
  readonly conversationId?: string;
  readonly origin: RequestOrigin;
  readonly principal: { readonly kind: PrincipalKind; readonly id: string; readonly label: string };
  readonly trust?: TrustLevel;
  /** How a spoken request was judged: a category for the log, never a feature of the voice. */
  readonly voice?: string;
  readonly deviceId?: string;
  readonly guestSessionId?: string;
  readonly rule?: { readonly id: string; readonly version: number };
  readonly policyVersion: number;
  /** What the turn may draw on besides its own words. */
  readonly privacy: { readonly memory: boolean; readonly history: boolean; readonly schedule: boolean };
  /** The tools this turn's principal can use at all, or null for "whatever its agent holds". */
  readonly tools: readonly string[] | null;
  readonly channel: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  /** The lock generation this was admitted under. A lock since then ends it. */
  readonly lockSeq: number;
  /** Admitted by a PIN entered for this very request, while Sakhi was locked. */
  readonly pinAuthenticated?: boolean;
}

const scope = new AsyncLocalStorage<RequestContext>();

export function runInRequest<T>(ctx: RequestContext, work: () => Promise<T>): Promise<T> {
  return scope.run(ctx, work);
}
export const currentRequest = (): RequestContext | null => scope.getStore() ?? null;
setActivityContextReader(currentRequest);

/* ─── RESTRICTED TURNS IN FLIGHT ───────────────────────────────────────
   The context reaches the gateway on the request handle, and through the
   async scope above for code that has no handle. If a tool call ever arrives
   with neither while a guest turn is running on that channel, it is judged as
   the guest — the narrower of the two readings — rather than as the person
   at the keyboard. */
const restricted = new Map<string, Set<RequestContext>>();

export function trackRestricted(ctx: RequestContext): () => void {
  if (ctx.principal.kind !== 'guest') return () => {};
  let set = restricted.get(ctx.channel);
  if (!set) restricted.set(ctx.channel, (set = new Set()));
  set.add(ctx);
  return () => {
    set!.delete(ctx);
    if (!set!.size) restricted.delete(ctx.channel);
  };
}

export function restrictedOn(channel: string | undefined): RequestContext | null {
  const set = restricted.get(channel ?? 'main');
  return set?.size ? [...set][0] : null;
}

/* ─── RULE BINDINGS AND RUN LEDGERS (supplied by the autonomy layer) ── */
type RuleResolver = (ctx: RequestContext) => Principal['rule'] | undefined;
let resolveRule: RuleResolver = () => undefined;
export function setRuleResolver(fn: RuleResolver) { resolveRule = fn; }

const refuse = (ctx: RequestContext, code: 'LOCKED' | 'SESSION_EXPIRED', message: string): Principal => ({
  kind: 'unauthenticated', id: ctx.principal.id, label: ctx.principal.label, interactive: false,
  refusal: { code, message },
});

/**
 * Who a context stands for right now.
 *
 * Called by the gateway on every decision. A request that was admitted as the
 * owner and is still running when the owner locks Sakhi stops being able to
 * do anything; a guest request outlives its session by exactly zero tool
 * calls; a device that lost a permission a moment ago has lost it here too.
 */
export async function principalForContext(ctx: RequestContext): Promise<Principal> {
  if (Date.now() > ctx.expiresAt) {
    return refuse(ctx, 'SESSION_EXPIRED', 'This request ran past its time limit, so nothing more was run for it.');
  }

  if (ctx.principal.kind === 'scheduled-job') {
    return {
      kind: 'scheduled-job', id: ctx.principal.id, label: ctx.principal.label, interactive: false,
      rule: ctx.rule ? resolveRule(ctx) : undefined,
    };
  }

  /* A lock applies to everything a person started. Work the owner approved
     in advance to run while they are away is the one thing it does not stop.
     Work the owner started at this computer keeps reading and computing in
     the background; anything that would change or control something waits,
     and after an unlock it needs a fresh yes (gateway.ts, "locked while
     running"). Everyone else — a phone, a guest, a side panel — stops. */
  const lockedNow = isLocked() && !ctx.pinAuthenticated;
  if (lockGeneration() !== ctx.lockSeq || lockedNow) {
    if (ctx.principal.kind === 'user' && ctx.origin !== 'context-panel') {
      return { kind: 'user', id: 'local-user', label: ctx.principal.label, interactive: true, trust: ctx.trust ?? 'owner', lockState: lockedNow ? 'locked' : 'interrupted' };
    }
    return refuse(ctx, 'LOCKED', 'Sakhi was locked, so nothing more was run for this request.');
  }

  if (ctx.principal.kind === 'guest') {
    const g = activeGuest();
    if (!g || g.id !== ctx.guestSessionId) {
      return refuse(ctx, 'SESSION_EXPIRED', 'The guest session has ended, so nothing more was run for this request.');
    }
    /* The scope as it is now, not as it was when the guest started talking. */
    return { kind: 'guest', id: g.id, label: 'Guest (voice)', interactive: true, trust: 'guest', guest: g.scope, ownerApproval: true };
  }

  if (ctx.principal.kind === 'device') {
    const { devicePrincipal } = await import('../gateway/principal.js');
    return devicePrincipal(ctx.principal.id);
  }

  if (ctx.principal.kind === 'user') {
    return { kind: 'user', id: 'local-user', label: ctx.principal.label, interactive: true, trust: ctx.trust ?? 'owner' };
  }

  return { kind: 'unauthenticated', id: ctx.principal.id, label: ctx.principal.label, interactive: false };
}
