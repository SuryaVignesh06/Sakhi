import fs from 'node:fs';
import path from 'node:path';
import { securityDir } from '../gateway/context.js';
import { atomicWrite } from '../security/atomic.js';

/**
 * How Sakhi protects the desktop when nobody is at it, whether it may act on
 * approval dialogs by itself, and who is told when something is wrong.
 *
 * One small file beside the policy. Read on every decision that needs it;
 * an unreadable file reads as the protective defaults, never as "off".
 * Anything that widens what can happen — switching idle protection off or
 * making it slower, letting the autopilot act, changing who is alerted or
 * allowing temporary access grants — needs a PIN proof minted for
 * "settings". Narrowing never does.
 */

export type GuardMode = 'guard' | 'strict';
export type SmsProviderName = 'none' | 'twilio' | 'webhook';

export interface Protection {
  v: 1;
  idle: {
    enabled: boolean;
    /** Minutes of no keyboard or mouse input. 0 is "never", allowed only with the PIN. */
    minutes: number;
    /** guard: Sakhi's own full-screen cover. strict: also the real Windows lock. */
    mode: GuardMode;
  };
  media: { pauseOnLock: boolean };
  /** Act on approval dialogs in other apps, within the risk policy. Off until switched on. */
  autopilot: { enabled: boolean };
  admin: {
    /** E.164, e.g. +919876543210. Never set from the lock screen. */
    phone: string | null;
    /** Confirmed with a code sent to it. Alerts go only to a verified number. */
    verified: boolean;
    provider: SmsProviderName;
    alerts: boolean;
    /** May an approved access request unlock Sakhi for a while without the PIN at the computer? */
    allowTemporaryGrant: boolean;
    grantMinutes: number;
  };
}

export const IDLE_MINUTES = [1, 2, 5, 10, 15, 30, 60, 0] as const;

export const DEFAULT_PROTECTION: Protection = {
  v: 1,
  idle: { enabled: true, minutes: 5, mode: 'guard' },
  media: { pauseOnLock: true },
  autopilot: { enabled: false },
  admin: { phone: null, verified: false, provider: 'none', alerts: true, allowTemporaryGrant: false, grantMinutes: 30 },
};

const file = () => path.join(securityDir(), 'protection.json');
const PHONE = /^\+[1-9]\d{7,14}$/;

export class ProtectionRejected extends Error {
  constructor(message: string, readonly code: 'invalid' | 'owner' = 'invalid') { super(message); this.name = 'ProtectionRejected'; }
}

function sanitise(raw: unknown): Protection {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Partial<Protection>;
  const d = DEFAULT_PROTECTION;
  const minutes = Number(p.idle?.minutes);
  const grant = Number(p.admin?.grantMinutes);
  return {
    v: 1,
    idle: {
      enabled: p.idle?.enabled !== false,
      minutes: (IDLE_MINUTES as readonly number[]).includes(minutes) ? minutes : d.idle.minutes,
      mode: p.idle?.mode === 'strict' ? 'strict' : 'guard',
    },
    media: { pauseOnLock: p.media?.pauseOnLock !== false },
    autopilot: { enabled: p.autopilot?.enabled === true },
    admin: {
      phone: typeof p.admin?.phone === 'string' && PHONE.test(p.admin.phone) ? p.admin.phone : null,
      verified: p.admin?.verified === true && typeof p.admin?.phone === 'string' && PHONE.test(p.admin.phone),
      provider: p.admin?.provider === 'twilio' || p.admin?.provider === 'webhook' ? p.admin.provider : 'none',
      alerts: p.admin?.alerts !== false,
      allowTemporaryGrant: p.admin?.allowTemporaryGrant === true,
      grantMinutes: Number.isInteger(grant) && grant >= 5 && grant <= 240 ? grant : d.admin.grantMinutes,
    },
  };
}

let cache: { stamp: string; value: Protection } | null = null;
/** True when the file is there and could not be read: shown in Settings, and read as the defaults. */
export let protectionDamaged = false;

export function getProtection(): Protection {
  let stamp = '';
  try { const s = fs.statSync(file()); stamp = `${s.mtimeMs}:${s.size}`; } catch { protectionDamaged = false; return structuredClone(DEFAULT_PROTECTION); }
  if (cache?.stamp === stamp) return structuredClone(cache.value);
  try {
    const value = sanitise(JSON.parse(fs.readFileSync(file(), 'utf8')));
    cache = { stamp, value };
    protectionDamaged = false;
    return structuredClone(value);
  } catch {
    protectionDamaged = true;
    return structuredClone(DEFAULT_PROTECTION);
  }
}

export type ProtectionPatch = {
  idle?: Partial<Protection['idle']>;
  media?: Partial<Protection['media']>;
  autopilot?: Partial<Protection['autopilot']>;
  admin?: Partial<Omit<Protection['admin'], 'verified'>>;
};

/** What in `next` reaches further than `prev`. Each entry needs the owner. */
export function widening(prev: Protection, next: Protection): string[] {
  const out: string[] = [];
  const lag = (m: number) => (m === 0 ? Infinity : m);
  if (prev.idle.enabled && !next.idle.enabled) out.push('turns idle protection off');
  if (lag(next.idle.minutes) > lag(prev.idle.minutes)) out.push('waits longer before locking');
  if (prev.idle.mode === 'strict' && next.idle.mode === 'guard') out.push('stops using the Windows lock');
  if (!prev.autopilot.enabled && next.autopilot.enabled) out.push('lets Sakhi act on approval dialogs by itself');
  if (prev.admin.phone !== next.admin.phone) out.push('changes the administrator number');
  if (prev.admin.provider !== next.admin.provider) out.push('changes the alert provider');
  if (prev.admin.alerts && !next.admin.alerts) out.push('turns administrator alerts off');
  if (!prev.admin.allowTemporaryGrant && next.admin.allowTemporaryGrant) out.push('allows temporary access grants');
  if (next.admin.grantMinutes > prev.admin.grantMinutes) out.push('lengthens temporary access');
  return out;
}

/**
 * Applies a change. `ownerVerified` says a PIN proof for "settings" was spent
 * for this request (or that no PIN exists to ask for).
 */
export function updateProtection(patch: ProtectionPatch, ownerVerified: boolean): { protection: Protection; changes: string[] } {
  const prev = getProtection();
  if (patch.idle?.minutes !== undefined && !(IDLE_MINUTES as readonly number[]).includes(Number(patch.idle.minutes))) {
    throw new ProtectionRejected(`The idle timeout must be one of ${IDLE_MINUTES.filter(Boolean).join(', ')} minutes, or never.`);
  }
  if (patch.admin?.phone !== undefined && patch.admin.phone !== null && !PHONE.test(String(patch.admin.phone))) {
    throw new ProtectionRejected('Give the administrator number in international form, like +919876543210.');
  }
  const merged = sanitise({
    ...prev,
    idle: { ...prev.idle, ...(patch.idle ?? {}) },
    media: { ...prev.media, ...(patch.media ?? {}) },
    autopilot: { ...prev.autopilot, ...(patch.autopilot ?? {}) },
    admin: { ...prev.admin, ...(patch.admin ?? {}) },
  });
  /* A new number has not been confirmed yet. */
  if (merged.admin.phone !== prev.admin.phone) merged.admin.verified = false;
  const wider = widening(prev, merged);
  if (wider.length && !ownerVerified) throw new ProtectionRejected(`Enter your PIN: this ${wider.join(', ')}.`, 'owner');
  write(merged);
  return { protection: merged, changes: wider };
}

/** Marks the administrator number verified. Called only after its code was confirmed. */
export function markAdminVerified(phone: string) {
  const p = getProtection();
  if (p.admin.phone !== phone) return;
  write({ ...p, admin: { ...p.admin, verified: true } });
}

function write(p: Protection) {
  fs.mkdirSync(securityDir(), { recursive: true });
  atomicWrite(file(), JSON.stringify(p, null, 2));
  cache = null;
}

/** For tests. */
export function _resetProtection() { try { fs.unlinkSync(file()); } catch { /* none */ } cache = null; protectionDamaged = false; }
