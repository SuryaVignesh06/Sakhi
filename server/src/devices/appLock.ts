import crypto from 'node:crypto';

/**
 * The phone app's lock passkey.
 *
 * This is NOT Sakhi's owner PIN (trust/pin.ts). The owner PIN proves the
 * owner to the desktop. This one is a per-phone screen lock for the Sakhi
 * mobile app: the desktop can lock a paired phone's app, and the phone needs
 * the passkey to open it again. It is set and checked here, on the desktop,
 * so a phone that was picked up by someone else cannot verify offline.
 *
 * ── What it replaces ────────────────────────────────────────────────
 * The passkey used to be stored as SHA-256("sakhi-salt:" + passkey): one
 * fixed salt for every phone and every install, a single fast hash, compared
 * with `!==`, with no limit on guesses, and one "global" copy shared by all
 * phones. A four-digit passkey fell to ten thousand hashes.
 *
 * ── What it is now ──────────────────────────────────────────────────
 * scrypt (N=2^15, r=8, p=1, 32 bytes) over the passkey with a fresh 16-byte
 * random salt per verifier, per device; compared in constant time; guesses
 * counted in the database — so a restart does not reset them — and in memory,
 * with the stricter of the two applied; five misses start an escalating
 * lockout. A legacy verifier is checked once more, in constant time, and
 * replaced by a new one the first time the right passkey is entered; it is
 * never trusted again after that.
 *
 * Stored data that cannot be read or parsed is a failure to verify — never
 * "no passkey set". The way out is the desktop, which can clear the lock and
 * set a new passkey (re-enrollment).
 */

export interface SettingStore {
  /** Must THROW when storage cannot be read: a failed read is not "nothing there". */
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

const SCRYPT = { N: 1 << 15, r: 8, p: 1, len: 32 };
const FREE_TRIES = 5;
const DELAYS_MS = [30_000, 60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];
export const lockoutAfter = (failures: number): number =>
  failures < FREE_TRIES ? 0 : DELAYS_MS[Math.min(failures - FREE_TRIES, DELAYS_MS.length - 1)];

interface Verifier { v: 2; salt: string; hash: string; N: number; r: number; p: number; len: number }
interface Attempts { failures: number; lockedUntil: number }

const vKey = (id: string) => `mobile:passkey2:${id}`;
const aKey = (id: string) => `mobile:passkey-attempts:${id}`;
const legacyKeys = (id: string) => [`mobile:passkey:${id}`, 'mobile:passkey:global'];

const derive = (passkey: string, salt: Buffer, p: Pick<Verifier, 'N' | 'r' | 'p' | 'len'>) =>
  new Promise<Buffer>((resolve, reject) => crypto.scrypt(passkey.normalize('NFKC'), salt, p.len, { N: p.N, r: p.r, p: p.p, maxmem: 256 * p.N * p.r }, (e, k) => (e ? reject(e) : resolve(k))));

const legacyHash = (passkey: string) => crypto.createHash('sha256').update(`sakhi-salt:${passkey.trim()}`).digest();

function parseVerifier(raw: string): Verifier | 'corrupt' {
  try {
    const v = JSON.parse(raw) as Verifier;
    const ok = v && v.v === 2 && typeof v.salt === 'string' && typeof v.hash === 'string' && [v.N, v.r, v.p, v.len].every((n) => Number.isInteger(n) && n > 0);
    return ok ? v : 'corrupt';
  } catch { return 'corrupt'; }
}

export class PasskeyRejected extends Error {
  constructor(message: string) { super(message); this.name = 'PasskeyRejected'; }
}

export function checkPasskeyShape(passkey: unknown): string {
  if (typeof passkey !== 'string' || passkey.trim().length < 4) throw new PasskeyRejected('A passkey needs at least 4 characters or digits.');
  if (passkey.length > 128) throw new PasskeyRejected('That passkey is too long.');
  if (/^(.)\1+$/.test(passkey.trim()) || ['1234', '12345', '123456', '0000', '4321'].includes(passkey.trim())) throw new PasskeyRejected('That one is too easy to guess. Pick another.');
  return passkey.trim();
}

export type PasskeyResult =
  | { ok: true; migrated?: boolean }
  | { ok: false; reason: 'wrong' | 'locked' | 'none' | 'unavailable'; retryAfterMs?: number };

export function appLock(store: SettingStore) {
  /* Mirrors the stored counter, so a write that fails cannot hand out free guesses. */
  const memory = new Map<string, Attempts>();
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const run = queue.then(work, work); queue = run.then(() => {}, () => {}); return run; };

  async function attempts(id: string): Promise<Attempts> {
    let stored: Attempts = { failures: 0, lockedUntil: 0 };
    const raw = await store.get(aKey(id));
    if (raw) {
      try {
        const a = JSON.parse(raw) as Attempts;
        /* A counter that cannot be read is treated as "at the limit", not as zero. */
        stored = Number.isInteger(a.failures) && a.failures >= 0 && Number.isFinite(a.lockedUntil) ? a : { failures: FREE_TRIES, lockedUntil: 0 };
      } catch { stored = { failures: FREE_TRIES, lockedUntil: 0 }; }
    }
    const mem = memory.get(id) ?? { failures: 0, lockedUntil: 0 };
    return { failures: Math.max(stored.failures, mem.failures), lockedUntil: Math.max(stored.lockedUntil, mem.lockedUntil) };
  }

  async function record(id: string, a: Attempts) {
    memory.set(id, a);
    try { await store.set(aKey(id), JSON.stringify(a)); } catch { /* the in-memory count still holds for this run */ }
  }

  async function state(id: string): Promise<{ kind: 'none' } | { kind: 'v2'; v: Verifier } | { kind: 'legacy'; hash: string } | { kind: 'corrupt' }> {
    const raw = await store.get(vKey(id));
    if (raw) { const v = parseVerifier(raw); return v === 'corrupt' ? { kind: 'corrupt' } : { kind: 'v2', v }; }
    for (const k of legacyKeys(id)) {
      const old = await store.get(k);
      if (old) return /^[0-9a-f]{64}$/.test(old) ? { kind: 'legacy', hash: old } : { kind: 'corrupt' };
    }
    return { kind: 'none' };
  }

  async function write(id: string, passkey: string) {
    const salt = crypto.randomBytes(16);
    const key = await derive(passkey, salt, SCRYPT);
    await store.set(vKey(id), JSON.stringify({ v: 2, salt: salt.toString('base64'), hash: key.toString('base64'), ...SCRYPT } satisfies Verifier));
    /* The old fixed-salt copies are emptied, including the one every phone shared. */
    for (const k of legacyKeys(id)) { try { if (await store.get(k)) await store.set(k, ''); } catch { /* best effort; v2 wins on read */ } }
  }

  return {
    /** Whether a passkey exists. `unavailable` when what is stored cannot be trusted. */
    async status(id: string): Promise<'set' | 'none' | 'unavailable'> {
      const s = await state(id);
      return s.kind === 'none' ? 'none' : s.kind === 'corrupt' ? 'unavailable' : 'set';
    },

    /** Sets a passkey outright. For the desktop (enrollment and recovery) and after a successful verify. */
    set: (id: string, passkey: unknown) => serial(async () => {
      await write(id, checkPasskeyShape(passkey));
      memory.delete(id);
      try { await store.set(aKey(id), JSON.stringify({ failures: 0, lockedUntil: 0 })); } catch { /* cleared in memory */ }
    }),

    verify: (id: string, candidate: unknown): Promise<PasskeyResult> => serial(async () => {
      const s = await state(id);                    // throws if storage cannot be read: the route answers 503
      if (s.kind === 'none') return { ok: false, reason: 'none' as const };
      if (s.kind === 'corrupt') return { ok: false, reason: 'unavailable' as const };
      const a = await attempts(id);
      const now = Date.now();
      if (now < a.lockedUntil) return { ok: false, reason: 'locked' as const, retryAfterMs: a.lockedUntil - now };

      const text = typeof candidate === 'string' && candidate.length <= 128 ? candidate.trim() : '';
      let good = false;
      if (s.kind === 'v2') {
        const want = Buffer.from(s.v.hash, 'base64');
        const got = await derive(text, Buffer.from(s.v.salt, 'base64'), s.v);
        good = got.length === want.length && crypto.timingSafeEqual(got, want);
      } else {
        const want = Buffer.from(s.hash, 'hex');
        good = crypto.timingSafeEqual(legacyHash(text), want);
        await derive(text, crypto.randomBytes(16), SCRYPT);      // the same work either way, so the old format is no faster to guess against
      }

      if (good && text) {
        if (s.kind === 'legacy') await write(id, text);          // right passkey in hand: move it off the fixed salt now
        await record(id, { failures: 0, lockedUntil: 0 });
        return { ok: true as const, migrated: s.kind === 'legacy' };
      }
      const failures = a.failures + 1;
      const wait = lockoutAfter(failures);
      await record(id, { failures, lockedUntil: wait ? now + wait : 0 });
      return wait ? { ok: false, reason: 'locked' as const, retryAfterMs: wait } : { ok: false, reason: 'wrong' as const };
    }),

    /** For tests: what a restart forgets. */
    _forgetMemory() { memory.clear(); },
  };
}

export function passkeyMessage(r: Extract<PasskeyResult, { ok: false }>): string {
  if (r.reason === 'locked') {
    const s = Math.ceil((r.retryAfterMs ?? 0) / 1000);
    return `Too many attempts. Try again in ${s >= 120 ? `${Math.ceil(s / 60)} minutes` : `${s} seconds`}, or unlock this phone from the desktop.`;
  }
  if (r.reason === 'unavailable') return 'The stored passkey cannot be read. Unlock this phone from the desktop and set a new passkey there.';
  if (r.reason === 'none') return 'No passkey is set for this phone.';
  return 'That passkey is not correct.';
}
