import crypto from 'node:crypto';
import { hub } from '../events/emitter.js';
import { getPolicy } from '../gateway/policy.js';
import { authStatus } from './pin.js';
import { logTrust, readPlain, writePlain } from './vault.js';

/**
 * Who Sakhi currently believes is at the computer.
 *
 * Three things are tracked here, and none of them is a permission:
 *
 *   the lock          the owner said "stop taking requests until I'm back".
 *                     Persisted, so a restart does not unlock it.
 *   the owner session opened by the PIN (or an approved phone). While it is
 *                     open a spoken request is taken as the owner's without
 *                     the voice having to match. In memory only: a restart
 *                     ends it, and it ends by itself after a quiet spell.
 *   proofs            "the owner was verified just now, for THIS". Single-use,
 *                     a minute long, and good for one named purpose.
 *
 * What a request may then do is the gateway's decision, made per action.
 */

const STATE_FILE = 'trust-state.json';

interface LockState { v: 1; locked: boolean; at: string; by: string }
const isLockState = (v: unknown): v is LockState => {
  const x = v as LockState;
  return !!x && x.v === 1 && typeof x.locked === 'boolean' && typeof x.at === 'string' && typeof x.by === 'string';
};

export interface OwnerSession {
  id: string;
  method: 'pin' | 'mobile';
  deviceId?: string;
  startedAt: number;
  expiresAt: number;
}

let ownerSession: OwnerSession | null = null;
let expiry: NodeJS.Timeout | null = null;

const sessionMs = () => {
  try { return getPolicy().trust.ownerSessionMinutes * 60_000; } catch { return 15 * 60_000; }
};

/**
 * Is Sakhi locked?
 *
 * The lock only exists while a PIN does — a lock nobody can open is not a
 * feature. Lock state that is there but unreadable counts as locked: the
 * honest reading of a damaged "am I locked?" file is "I don't know", and that
 * must not come out as "no".
 */
export function isLocked(): boolean {
  const auth = authStatus();
  if (!auth.configured) return false;
  /* PIN storage that is there and cannot be read — or that was deleted on an
     installation that had a PIN — is "cannot verify the owner": locked. */
  if (auth.storage === 'unavailable') return true;
  const s = readPlain(STATE_FILE, isLockState);
  if (s.state === 'unavailable') return true;
  return s.state === 'ok' && s.value.locked;
}

/**
 * Is Owner-only voice on?
 *
 * It is the owner's switch (Settings → Privacy & Security), off until they
 * turn it on, and it means nothing without a PIN to fall back to. With it
 * off, speaking to Sakhi works as it always has; the PIN still guards the
 * lock, Guest Voice Mode and rule approvals.
 */
export function ownerOnlyVoice(): boolean {
  if (!authStatus().configured) return false;
  /* A policy that cannot be read is not a reason to stop checking voices. */
  try { const p = getPolicy(); return p.unavailable ? true : p.trust.ownerOnlyVoice; } catch { return true; }
}

export function activeOwnerSession(): OwnerSession | null {
  if (ownerSession && ownerSession.expiresAt <= Date.now()) endOwnerSession('expired');
  return ownerSession;
}

export function startOwnerSession(method: OwnerSession['method'], deviceId?: string): OwnerSession {
  const now = Date.now();
  ownerSession = { id: crypto.randomUUID(), method, deviceId, startedAt: now, expiresAt: now + sessionMs() };
  if (expiry) clearTimeout(expiry);
  expiry = setTimeout(() => { if (ownerSession && ownerSession.expiresAt <= Date.now()) endOwnerSession('expired'); }, sessionMs() + 50);
  expiry.unref?.();
  logTrust({ operation: 'session.start', args: { method }, deviceId, message: `An owner session started (${method === 'pin' ? 'PIN' : 'paired phone'}).` });
  announce();
  return ownerSession;
}

/** Using the session keeps it open; leaving it alone lets it close. */
export function touchOwnerSession() {
  const s = activeOwnerSession();
  if (s) s.expiresAt = Date.now() + sessionMs();
}

export function endOwnerSession(reason: 'expired' | 'locked' | 'ended' | 'pin-changed') {
  if (!ownerSession) return;
  ownerSession = null;
  if (expiry) { clearTimeout(expiry); expiry = null; }
  logTrust({ operation: 'session.end', args: { reason }, message: `The owner session ended (${reason}).` });
  announce();
}

export interface Actor { kind: 'user' | 'device'; id: string; label: string }
const LOCAL_ACTOR: Actor = { kind: 'user', id: 'local-user', label: 'You (this computer)' };

/**
 * Counts locks. A request records the count it was admitted under; if the
 * count has moved by the time it asks to run a tool, a lock happened in
 * between and the request is over — even if Sakhi has been unlocked again.
 */
let lockSeq = 0;
export const lockGeneration = () => lockSeq;

const lockHooks = new Set<() => void>();
/** Lets the guest session end itself when Sakhi is locked, without this file importing it. */
export function onLock(fn: () => void): () => void { lockHooks.add(fn); return () => lockHooks.delete(fn); }

/** Locking needs no proof: it only ever takes access away. */
export function lock(by: Actor = LOCAL_ACTOR): { ok: boolean; error?: string } {
  if (!authStatus().configured) return { ok: false, error: 'Set a PIN first — a lock needs something to open it.' };
  try { writePlain(STATE_FILE, { v: 1, locked: true, at: new Date().toISOString(), by: by.label } satisfies LockState); }
  catch { return { ok: false, error: 'The lock could not be saved.' }; }
  lockSeq += 1;
  endOwnerSession('locked');
  for (const fn of lockHooks) { try { fn(); } catch { /* a hook must not stop the lock */ } }
  for (const [id, p] of proofs) if (!p.used) proofs.delete(id);
  logTrust({ operation: 'lock', principal: by, deviceId: by.kind === 'device' ? by.id : undefined, message: `Sakhi was locked by ${by.label}.` });
  announce();
  return { ok: true };
}

/** Unlocking spends a proof made for exactly that. */
export function unlock(proof: string | undefined, by: Actor = LOCAL_ACTOR): { ok: boolean; error?: string } {
  const spent = spendProof(proof, 'unlock', by.id);
  if (spent !== 'ok') return { ok: false, error: 'Verify with your PIN to unlock.' };
  try { writePlain(STATE_FILE, { v: 1, locked: false, at: new Date().toISOString(), by: by.label } satisfies LockState); }
  catch { return { ok: false, error: 'The unlock could not be saved, so Sakhi stays locked.' }; }
  logTrust({ operation: 'unlock', principal: by, deviceId: by.kind === 'device' ? by.id : undefined, message: `Sakhi was unlocked by ${by.label}.` });
  startOwnerSession(by.kind === 'device' ? 'mobile' : 'pin', by.kind === 'device' ? by.id : undefined);
  return { ok: true };
}

/* ─── PROOFS ───────────────────────────────────────────────────────────
   A correct PIN is turned into one of these and nothing broader. The purpose
   is part of what is checked, so the proof minted to approve one rule cannot
   start a guest session, and the one minted for a waiting request cannot
   release a different one. */

interface Proof { purpose: string; holder: string; expiresAt: number; used: boolean }
const proofs = new Map<string, Proof>();
const PROOF_TTL_MS = 60_000;

export function issueProof(purpose: string, holder = 'local-user'): string {
  const now = Date.now();
  for (const [k, v] of proofs) if (v.expiresAt < now) proofs.delete(k);
  const id = crypto.randomBytes(24).toString('base64url');
  proofs.set(id, { purpose, holder, expiresAt: now + PROOF_TTL_MS, used: false });
  return id;
}

export type ProofResult = 'ok' | 'unknown' | 'mismatch' | 'expired' | 'used';

export function spendProof(id: string | undefined, purpose: string, holder = 'local-user'): ProofResult {
  if (!id || typeof id !== 'string') return 'unknown';
  const p = proofs.get(id);
  if (!p) return 'unknown';
  if (p.purpose !== purpose || p.holder !== holder) return 'mismatch';
  if (p.used) return 'used';
  if (p.expiresAt < Date.now()) { proofs.delete(id); return 'expired'; }
  p.used = true;
  return 'ok';
}

/* ─── WHAT THE SCREENS ARE TOLD ─────────────────────────────────────── */

type Extra = () => Record<string, unknown>;
const extras = new Set<Extra>();
/** Other trust modules add their public state (guest session, voice profile, what is waiting). */
export function contributeStatus(fn: Extra) { extras.add(fn); }

export function trustStatus(): Record<string, unknown> {
  const auth = authStatus();
  const session = activeOwnerSession();
  const voiceOnly = ownerOnlyVoice();
  const out: Record<string, unknown> = {
    protection: auth.configured,
    ownerOnlyVoice: voiceOnly,
    storage: auth.storage,
    pin: { configured: auth.configured && auth.storage === 'ok', kind: auth.kind, hasRecovery: auth.hasRecovery, setAt: auth.setAt, retryAfterMs: auth.retryAfterMs },
    locked: isLocked(),
    ownerSession: session ? { method: session.method, startedAt: session.startedAt, expiresAt: session.expiresAt } : null,
    ownerSessionMinutes: Math.round(sessionMs() / 60_000),
  };
  for (const fn of extras) { try { Object.assign(out, fn()); } catch { /* one missing section must not hide the rest */ } }
  const waiting = Array.isArray(out.pending) ? out.pending.length : 0;
  out.state = !auth.configured ? 'UNPROTECTED'
    : waiting ? 'AUTHENTICATION_REQUIRED'
    : out.locked ? 'LOCKED'
    : out.guest ? 'GUEST_SESSION'
    : session ? 'OWNER_SESSION'
    /* A PIN exists but voices are not being checked: the owner has not
       switched Owner-only voice on. */
    : voiceOnly ? 'SPEAKER_CHECK' : 'PIN_SET';
  return out;
}

/** Tells every open window that something about trust changed. Carries no secret. */
export function announce() {
  try { hub.emit('trust.changed', trustStatus() as never); } catch { /* a screen that cannot be told is not a security event */ }
}

/** For tests. */
export function _resetSessions() {
  ownerSession = null;
  if (expiry) { clearTimeout(expiry); expiry = null; }
  proofs.clear();
}
