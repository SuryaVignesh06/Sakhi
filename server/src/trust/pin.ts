import crypto from 'node:crypto';
import fs from 'node:fs';
import { logTrust, readProtected, removeFile, trustFile, writeProtected } from './vault.js';

/**
 * The owner's PIN or passcode: the fallback that does not depend on a voice.
 *
 * ── What is stored ──────────────────────────────────────────────────
 * Never the PIN. A salted scrypt hash of it, a salted hash of a one-time
 * recovery code, and the failed-attempt counter, sealed together with DPAPI
 * (see vault.ts). scrypt slows each guess; it does not make a six-digit PIN
 * strong, because a million guesses is not many. What keeps a short PIN
 * usable is the other two things here: the file is sealed to this Windows
 * user, and guessing through the app is throttled and locked out.
 *
 * ── What is checked ─────────────────────────────────────────────────
 * One attempt at a time, counted before the answer is known. The counter is
 * kept on disk and in memory and the stricter of the two wins, so neither a
 * restart nor a disk that will not take the write resets it.
 *
 * ── What it means ───────────────────────────────────────────────────
 * A correct PIN proves the owner is here. It does not approve anything: the
 * caller gets a yes or a no, turns a yes into a single-purpose proof
 * (session.ts), and every tool action that follows is still judged by the
 * gateway.
 */

const FILE = 'owner-auth.vault';

interface Hash { salt: string; hash: string; N: number; r: number; p: number; len: number }

interface OwnerAuth {
  v: 1;
  kind: 'pin' | 'passcode';
  pin: Hash;
  recovery: Hash | null;
  failures: number;
  lockedUntil: number;
  setAt: string;
}

const isHash = (h: unknown): h is Hash => {
  const x = h as Hash;
  return !!x && typeof x.salt === 'string' && typeof x.hash === 'string'
    && [x.N, x.r, x.p, x.len].every((n) => Number.isInteger(n) && n > 0);
};
const isOwnerAuth = (v: unknown): v is OwnerAuth => {
  const x = v as OwnerAuth;
  return !!x && x.v === 1 && (x.kind === 'pin' || x.kind === 'passcode') && isHash(x.pin)
    && (x.recovery === null || isHash(x.recovery))
    && Number.isInteger(x.failures) && x.failures >= 0 && Number.isFinite(x.lockedUntil) && typeof x.setAt === 'string';
};

const SCRYPT = { N: 1 << 15, r: 8, p: 1, len: 32 };

/* ─── "A PIN WAS SET UP HERE" ──────────────────────────────────────────
   Kept apart from the PIN record, sealed the same way, with the recovery
   code's hash in it. Deleting or damaging owner-auth.vault used to read as
   "no PIN" — Sakhi unprotected and unlocked. With this marker (or the lock
   state file) still there, a missing PIN record is damage: Sakhi stays
   locked, nothing verifies, and the only way back is the recovery code,
   which re-enrolls a new PIN. A genuinely new installation has neither. */
const ENROLLED = 'owner-enrolled.vault';
interface Enrolled { v: 1; setAt: string; recovery: Hash | null; failures: number; lockedUntil: number }
const isEnrolled = (v: unknown): v is Enrolled => {
  const x = v as Enrolled;
  return !!x && x.v === 1 && typeof x.setAt === 'string' && (x.recovery === null || isHash(x.recovery))
    && Number.isInteger(x.failures) && Number.isFinite(x.lockedUntil);
};
function remember(auth: Pick<OwnerAuth, 'setAt' | 'recovery'>) {
  try { writeProtected(ENROLLED, { v: 1, setAt: auth.setAt, recovery: auth.recovery, failures: 0, lockedUntil: 0 } satisfies Enrolled); }
  catch { /* the PIN record itself is still there */ }
}
/** A PIN was set up on this installation at some point. */
function enrolledBefore(): boolean {
  return readProtected(ENROLLED, isEnrolled).state !== 'missing' || fs.existsSync(trustFile('trust-state.json'));
}

function derive(secret: string, salt: Buffer, params: Pick<Hash, 'N' | 'r' | 'p' | 'len'>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(secret.normalize('NFKC'), salt, params.len, { N: params.N, r: params.r, p: params.p, maxmem: 256 * params.N * params.r },
      (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function hashOf(secret: string): Promise<Hash> {
  const salt = crypto.randomBytes(16);
  const key = await derive(secret, salt, SCRYPT);
  return { salt: salt.toString('base64'), hash: key.toString('base64'), ...SCRYPT };
}

async function matches(secret: string, h: Hash): Promise<boolean> {
  const want = Buffer.from(h.hash, 'base64');
  const got = await derive(secret, Buffer.from(h.salt, 'base64'), h);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/* ─── GUESSING ─────────────────────────────────────────────────────────
   Three tries are free — people mistype. After that every miss costs more
   waiting than the last, and the wait is served before another attempt is
   even looked at. */
const DELAYS_MS = [0, 0, 0, 30_000, 60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];
export const lockoutFor = (failures: number): number => DELAYS_MS[Math.min(failures, DELAYS_MS.length - 1)];

/**
 * Told about every failed attempt, so the owner can hear about it somewhere
 * other than the screen it happened on (a paired phone). Carries what the
 * attempt was for and how many there have been — never what was typed.
 */
export interface AuthFailure { failures: number; why: string; with: 'pin' | 'recovery'; lockedForMs: number; at: number }
const failureHooks = new Set<(f: AuthFailure) => void>();
export function onAuthFailure(fn: (f: AuthFailure) => void): () => void { failureHooks.add(fn); return () => failureHooks.delete(fn); }

/** Mirrors the stored counter, so a write that fails cannot hand out free guesses. */
const memory = { failures: 0, lockedUntil: 0 };

/** Attempts are judged one after another: two requests cannot both be "the third try". */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work, work);
  queue = run.then(() => {}, () => {});
  return run;
}

export class PinRejected extends Error {
  constructor(message: string) { super(message); this.name = 'PinRejected'; }
}

const WEAK = new Set(['000000', '111111', '222222', '333333', '444444', '555555', '666666', '777777', '888888', '999999',
  '123456', '654321', '012345', '123123', '121212', '112233', '1234567', '12345678', '123456789', '1234567890', 'password', 'passcode', 'qwertyui']);

/** A PIN is six or more digits; anything with a letter in it is a passcode of eight or more. */
export function checkPinShape(pin: unknown): { kind: 'pin' | 'passcode' } {
  if (typeof pin !== 'string') throw new PinRejected('Enter a PIN.');
  if (pin.length > 128) throw new PinRejected('That is too long.');
  const digits = /^\d+$/.test(pin);
  if (digits && pin.length < 6) throw new PinRejected('Use at least 6 digits.');
  if (!digits && pin.length < 8) throw new PinRejected('A passcode with letters needs at least 8 characters.');
  if (WEAK.has(pin.toLowerCase()) || /^(.)\1+$/.test(pin)) throw new PinRejected('That one is too easy to guess. Pick another.');
  return { kind: digits ? 'pin' : 'passcode' };
}

export interface AuthStatus {
  /** `unavailable`: something is stored and cannot be read. Treated as "cannot unlock", never as "no PIN". */
  storage: 'ok' | 'none' | 'unavailable';
  configured: boolean;
  kind: 'pin' | 'passcode' | null;
  hasRecovery: boolean;
  setAt: string | null;
  failures: number;
  /** Milliseconds until another attempt is accepted; 0 when one is. */
  retryAfterMs: number;
}

export function authStatus(): AuthStatus {
  const s = readProtected(FILE, isOwnerAuth);
  if (s.state === 'missing' && enrolledBefore()) {
    const e = readProtected(ENROLLED, isEnrolled);
    return { storage: 'unavailable', configured: true, kind: null, hasRecovery: e.state === 'ok' && Boolean(e.value.recovery), setAt: null,
      failures: memory.failures, retryAfterMs: Math.max(0, Math.max(memory.lockedUntil, e.state === 'ok' ? e.value.lockedUntil : 0) - Date.now()) };
  }
  if (s.state === 'missing') return { storage: 'none', configured: false, kind: null, hasRecovery: false, setAt: null, failures: 0, retryAfterMs: 0 };
  /* An installation from before the marker existed gets one now. */
  if (s.state === 'ok' && readProtected(ENROLLED, isEnrolled).state === 'missing') remember(s.value);
  if (s.state === 'unavailable') return { storage: 'unavailable', configured: true, kind: null, hasRecovery: false, setAt: null, failures: memory.failures, retryAfterMs: Math.max(0, memory.lockedUntil - Date.now()) };
  const lockedUntil = Math.max(s.value.lockedUntil, memory.lockedUntil);
  return {
    storage: 'ok', configured: true, kind: s.value.kind, hasRecovery: Boolean(s.value.recovery), setAt: s.value.setAt,
    failures: Math.max(s.value.failures, memory.failures), retryAfterMs: Math.max(0, lockedUntil - Date.now()),
  };
}

/** Whether owner authentication has been set up at all. Unreadable storage counts as set up. */
export const pinConfigured = (): boolean => authStatus().configured;

export type VerifyReason = 'ok' | 'wrong' | 'locked' | 'not-configured' | 'unavailable';
export interface VerifyResult { ok: boolean; reason: VerifyReason; retryAfterMs?: number }

/** What the person is told. The same sentence for every kind of wrong, with nothing about how close it was. */
export function verifyMessage(r: VerifyResult): string {
  if (r.ok) return 'Verified.';
  if (r.reason === 'locked') {
    const s = Math.ceil((r.retryAfterMs ?? 0) / 1000);
    return `Too many attempts. Try again in ${s >= 120 ? `${Math.ceil(s / 60)} minutes` : `${s} seconds`}.`;
  }
  if (r.reason === 'not-configured') return 'No PIN has been set up yet.';
  if (r.reason === 'unavailable') return 'Sakhi cannot read its protected PIN storage, so it cannot verify you right now.';
  return 'That is not correct.';
}

async function attempt(candidate: unknown, which: 'pin' | 'recovery', why: string): Promise<VerifyResult> {
  const s = readProtected(FILE, isOwnerAuth);
  if (s.state === 'missing') return { ok: false, reason: 'not-configured' };
  if (s.state === 'unavailable') {
    logTrust({ operation: 'auth.verify', decision: 'DENY', reasonCode: 'OWNER_AUTH_REQUIRED', args: { for: why },
      message: 'Owner verification was refused: the protected PIN storage could not be read.' });
    return { ok: false, reason: 'unavailable' };
  }
  const auth = s.value;
  const now = Date.now();
  const lockedUntil = Math.max(auth.lockedUntil, memory.lockedUntil);
  if (now < lockedUntil) return { ok: false, reason: 'locked', retryAfterMs: lockedUntil - now };

  const target = which === 'pin' ? auth.pin : auth.recovery;
  const text = typeof candidate === 'string' && candidate.length <= 128 ? candidate : '';
  /* The hash is computed even for an empty or oversized entry, so every
     wrong answer takes the same time to come back. */
  const good = target ? await matches(which === 'recovery' ? text.replace(/[\s-]/g, '').toUpperCase() : text, target) : false;

  if (good && text) {
    memory.failures = 0; memory.lockedUntil = 0;
    if (auth.failures || auth.lockedUntil) {
      try { writeProtected(FILE, { ...auth, failures: 0, lockedUntil: 0 }); } catch { /* a counter that stays high is the safe direction */ }
    }
    logTrust({ operation: 'auth.verify', args: { for: why, with: which }, message: `Owner verified with the ${which === 'pin' ? 'PIN' : 'recovery code'}.` });
    return { ok: true, reason: 'ok' };
  }

  const failures = Math.max(auth.failures, memory.failures) + 1;
  const wait = lockoutFor(failures);
  memory.failures = failures;
  memory.lockedUntil = wait ? now + wait : 0;
  try { writeProtected(FILE, { ...auth, failures, lockedUntil: memory.lockedUntil }); }
  catch { /* the in-memory counter still holds for this run */ }
  logTrust({
    operation: 'auth.verify', decision: 'DENY', reasonCode: 'OWNER_AUTH_REQUIRED', args: { for: why, with: which, attempt: String(failures) },
    message: `Owner verification failed (attempt ${failures})${wait ? `; further attempts are refused for ${Math.round(wait / 1000)} seconds` : ''}.`,
  });
  for (const fn of failureHooks) { try { fn({ failures, why, with: which, lockedForMs: wait, at: now }); } catch { /* a listener must not change the answer */ } }
  return wait ? { ok: false, reason: 'locked', retryAfterMs: wait } : { ok: false, reason: 'wrong' };
}

/** The recovery code, checked against the marker, throttled like the PIN. */
async function recoverWith(candidate: unknown): Promise<VerifyResult> {
  const e = readProtected(ENROLLED, isEnrolled);
  if (e.state !== 'ok' || !e.value.recovery) {
    logTrust({ operation: 'auth.recover', decision: 'DENY', reasonCode: 'OWNER_AUTH_REQUIRED',
      message: 'The owner PIN record is missing or damaged and no recovery code is on record, so no new PIN was set.' });
    return { ok: false, reason: 'unavailable' };
  }
  const now = Date.now();
  const lockedUntil = Math.max(e.value.lockedUntil, memory.lockedUntil);
  if (now < lockedUntil) return { ok: false, reason: 'locked', retryAfterMs: lockedUntil - now };
  const text = typeof candidate === 'string' && candidate.length <= 128 ? candidate : '';
  const good = await matches(text.replace(/[\s-]/g, '').toUpperCase(), e.value.recovery);
  if (good && text) return { ok: true, reason: 'ok' };
  const failures = Math.max(e.value.failures, memory.failures) + 1;
  const wait = lockoutFor(failures);
  memory.failures = failures; memory.lockedUntil = wait ? now + wait : 0;
  try { writeProtected(ENROLLED, { ...e.value, failures, lockedUntil: memory.lockedUntil }); } catch { /* memory still counts */ }
  logTrust({ operation: 'auth.recover', decision: 'DENY', reasonCode: 'OWNER_AUTH_REQUIRED', args: { attempt: String(failures) },
    message: `A recovery attempt failed (attempt ${failures}).` });
  for (const fn of failureHooks) { try { fn({ failures, why: 'recovery', with: 'recovery', lockedForMs: wait, at: now }); } catch { /* listeners never change the answer */ } }
  return wait ? { ok: false, reason: 'locked', retryAfterMs: wait } : { ok: false, reason: 'wrong' };
}

/** Checks a PIN. `why` names what it is for, for the log; it is not the PIN and never contains it. */
export function verifyPin(candidate: unknown, why = 'unspecified'): Promise<VerifyResult> {
  return serial(() => attempt(candidate, 'pin', why));
}

function newRecoveryCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(20);
  let out = '';
  for (let i = 0; i < 20; i++) out += alphabet[bytes[i] % alphabet.length];
  return out.match(/.{4}/g)!.join('-');
}

export type SetPinAuth = { currentPin: string } | { recoveryCode: string } | { firstTime: true };

/**
 * Sets or changes the PIN.
 *
 * The first one needs nothing but being at this computer. Changing it needs
 * the current one, or the recovery code that was shown when it was set.
 * Whenever the recovery code is what let you in, a new one is issued and the
 * old one stops working.
 *
 * Returns the recovery code when a new one was made. It exists in memory for
 * the length of this call and in the response that shows it once.
 */
export function setPin(next: unknown, auth: SetPinAuth): Promise<{ ok: true; recoveryCode?: string } | { ok: false; result: VerifyResult }> {
  return serial(async () => {
    const { kind } = checkPinShape(next);
    const existing = readProtected(FILE, isOwnerAuth);
    /* The PIN record is gone or damaged on an installation that had one:
       only the recovery code, checked against the separate marker, may set a
       new PIN. Deleting the file is not a way to start over. */
    let recovered = false;
    if (existing.state !== 'ok' && enrolledBefore()) {
      const r = await recoverWith('recoveryCode' in auth ? auth.recoveryCode : undefined);
      if (!r.ok) return { ok: false as const, result: r };
      recovered = true;
    }
    if (existing.state === 'unavailable' && !recovered) return { ok: false as const, result: { ok: false, reason: 'unavailable' as const } };

    let rotate = existing.state !== 'ok';
    if (existing.state === 'ok') {
      if ('firstTime' in auth) return { ok: false as const, result: { ok: false, reason: 'wrong' as const } };
      const r = 'currentPin' in auth ? await attempt(auth.currentPin, 'pin', 'pin.change') : await attempt(auth.recoveryCode, 'recovery', 'pin.reset');
      if (!r.ok) return { ok: false as const, result: r };
      rotate = 'recoveryCode' in auth || !existing.value.recovery;
    }

    const recoveryCode = rotate ? newRecoveryCode() : undefined;
    const record: OwnerAuth = {
      v: 1, kind, pin: await hashOf(next as string),
      recovery: recoveryCode ? await hashOf(recoveryCode.replace(/-/g, '')) : existing.state === 'ok' ? existing.value.recovery : null,
      failures: 0, lockedUntil: 0, setAt: new Date().toISOString(),
    };
    writeProtected(FILE, record);
    remember(record);
    memory.failures = 0; memory.lockedUntil = 0;
    logTrust({
      operation: recovered ? 'pin.recover' : existing.state === 'missing' ? 'pin.set' : 'recoveryCode' in auth ? 'pin.reset' : 'pin.change', risk: 'high',
      message: recovered ? 'The owner PIN record was missing or damaged; a new PIN was set with the recovery code.'
        : existing.state === 'missing' ? `An owner ${kind} was set up.` : 'recoveryCode' in auth ? 'The owner PIN was reset with the recovery code.' : 'The owner PIN was changed.',
    });
    return { ok: true as const, recoveryCode };
  });
}

/** Turns owner protection off. Needs the current PIN. */
export function removePin(currentPin: unknown): Promise<VerifyResult> {
  return serial(async () => {
    const r = await attempt(currentPin, 'pin', 'pin.remove');
    if (!r.ok) return r;
    if (!removeFile(FILE)) return { ok: false, reason: 'unavailable' as const };
    /* Removed by the owner, with the PIN: this installation is unprotected again, on purpose. */
    removeFile(ENROLLED);
    removeFile('trust-state.json');
    logTrust({ operation: 'pin.remove', risk: 'high', message: 'The owner PIN was removed. Voice requests are no longer checked.' });
    return r;
  });
}

/** For tests: forget the in-memory counter, as a restart would not. */
export function _resetPinMemory() { memory.failures = 0; memory.lockedUntil = 0; }
/** For tests: move the lockout into the past without waiting for it. */
export function _expireLockout() {
  const s = readProtected(FILE, isOwnerAuth);
  memory.lockedUntil = 0;
  if (s.state === 'ok') writeProtected(FILE, { ...s.value, lockedUntil: 0 });
}
