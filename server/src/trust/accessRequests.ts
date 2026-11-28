import crypto from 'node:crypto';
import { isLocked, issueProof, lock, unlock, type Actor } from './session.js';
import { getProtection } from './protection.js';
import { logTrust, readPlain, removeFile, writePlain } from './vault.js';
import { authStatus } from './pin.js';
import { redactSecrets } from '../security/secrets.js';
import { alertAdmin } from '../notify/adminAlerts.js';

/**
 * "I don't know the PIN": asking the administrator from the lock screen.
 *
 * The request is recorded and the administrator is told (SMS, and any phone
 * allowed to manage security). The computer stays locked. Only the
 * administrator can answer, from an authenticated phone, with the owner's PIN
 * entered there for this one request — an SMS, a link or a guessed id answers
 * nothing. Unlocking without the PIN at the computer is a recovery policy the
 * owner must switch on (Settings → Privacy & Security); with it on, an
 * approval opens Sakhi for a set time and locks it again after.
 */

export interface AccessRequest {
  id: string;
  reason: string;
  createdAt: number;
  expiresAt: number;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  decidedAt?: number;
  decidedBy?: string;
  grantUntil?: number;
  notified: { sms: string; phones: number };
}

export class AccessRejected extends Error {
  constructor(message: string, readonly code: 'unknown' | 'state' | 'owner' | 'policy' | 'rate') { super(message); this.name = 'AccessRejected'; }
}

const requests = new Map<string, AccessRequest>();
const TTL_MS = 30 * 60_000;
const GRANT = 'access-grant.json';
let lastCreatedAt = 0;
let grantTimer: NodeJS.Timeout | null = null;

const phoneHooks = new Set<(r: AccessRequest) => number | Promise<number>>();
/** Paired phones are told; the hook returns how many. */
export function onAccessRequest(fn: (r: AccessRequest) => number | Promise<number>): () => void { phoneHooks.add(fn); return () => phoneHooks.delete(fn); }

function sweep() {
  const now = Date.now();
  for (const r of requests.values()) if (r.status === 'pending' && r.expiresAt <= now) r.status = 'expired';
}

/** From the lock screen. Records, tells the administrator, keeps the computer locked. */
export async function createAccessRequest(reason: unknown): Promise<AccessRequest> {
  sweep();
  const now = Date.now();
  if (now - lastCreatedAt < 60_000) throw new AccessRejected('A request was just sent. Wait a minute before sending another.', 'rate');
  if ([...requests.values()].filter((r) => r.status === 'pending').length >= 3) throw new AccessRejected('Three requests are already waiting.', 'rate');
  lastCreatedAt = now;
  /* Whatever was typed at a locked screen is kept and texted without runs of
     digits: someone who types a PIN into the reason does not get it stored or sent. */
  const text = redactSecrets(String(reason ?? '')).replace(/[\u0000-\u001f]+/g, ' ').replace(/\d{4,}/g, '••••').replace(/\s+/g, ' ').trim().slice(0, 200);
  const r: AccessRequest = { id: crypto.randomUUID(), reason: text, createdAt: now, expiresAt: now + TTL_MS, status: 'pending', notified: { sms: 'pending', phones: 0 } };
  requests.set(r.id, r);
  logTrust({ operation: 'access.requested', requestId: r.id, args: { reasonChars: String(text.length) },
    message: 'Someone at the locked computer asked the administrator for access. Sakhi stays locked.' });
  let phones = 0;
  /* Awaited: the count shown on the lock screen is the count that was told. */
  for (const fn of phoneHooks) { try { phones += await fn(r); } catch { /* a phone that cannot be told is reported as such */ } }
  const sms = await alertAdmin('access-request', { requestId: r.id, reason: text }).catch(() => ({ status: 'failed' as const }));
  r.notified = { sms: sms.status, phones };
  return r;
}

export function accessRequestStatus(id: string): Pick<AccessRequest, 'id' | 'status' | 'expiresAt' | 'grantUntil' | 'notified'> | null {
  sweep();
  const r = requests.get(id);
  return r ? { id: r.id, status: r.status, expiresAt: r.expiresAt, grantUntil: r.grantUntil, notified: r.notified } : null;
}

export function listAccessRequests(): AccessRequest[] {
  sweep();
  return [...requests.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 20);
}

/**
 * The administrator's answer. `ownerVerified` is true only when the route spent
 * a PIN proof minted for `access:<id>` on the answering device.
 */
export function decideAccessRequest(id: string, granted: boolean, by: Actor, ownerVerified: boolean, minutes?: number, how: 'pin' | 'phone' = 'pin'): AccessRequest {
  sweep();
  const r = requests.get(id);
  if (!r) throw new AccessRejected('There is no such request.', 'unknown');
  if (r.status !== 'pending') throw new AccessRejected(`That request is ${r.status}.`, 'state');
  if (!granted) {
    r.status = 'denied'; r.decidedAt = Date.now(); r.decidedBy = by.label;
    logTrust({ operation: 'access.denied', principal: by, requestId: id, deviceId: by.kind === 'device' ? by.id : undefined, message: `${by.label} denied an access request. Sakhi stays locked.` });
    return r;
  }
  if (!ownerVerified) throw new AccessRejected('Approving access needs the owner\'s PIN, entered on this device for this request.', 'owner');
  const p = getProtection().admin;
  if (!p.allowTemporaryGrant) throw new AccessRejected('Opening Sakhi from a phone is switched off on the computer. Unlock there with the PIN, then turn on "Let a paired phone open Sakhi" in Settings → Privacy & Security.', 'policy');
  const length = Math.min(p.grantMinutes, Math.max(5, Math.round(Number(minutes ?? p.grantMinutes)) || p.grantMinutes));
  const out = unlock(issueProof('unlock', by.id), by);
  if (!out.ok) throw new AccessRejected(out.error ?? 'Sakhi could not be unlocked.', 'state');
  r.status = 'approved'; r.decidedAt = Date.now(); r.decidedBy = by.label; r.grantUntil = Date.now() + length * 60_000;
  try { writePlain(GRANT, { v: 1, until: r.grantUntil, requestId: id }); } catch { /* the timer still ends it */ }
  armGrant(r.grantUntil);
  logTrust({ operation: 'access.granted', principal: by, requestId: id, deviceId: by.kind === 'device' ? by.id : undefined, risk: 'high',
    args: { minutes: String(length) }, message: `${by.label} approved an access request ${how === 'phone' ? 'from the paired phone, without the PIN' : "with the owner's PIN"}: Sakhi is open for ${length} minutes, then locks again.` });
  return r;
}

/**
 * What a paired phone is shown: the requests still waiting, and whether this
 * computer lets a phone open it. Nothing waits once Sakhi is open again —
 * the PIN was remembered, or another phone answered.
 */
export function accessRequestsForPhone(): { requests: Pick<AccessRequest, 'id' | 'reason' | 'createdAt' | 'expiresAt'>[]; canApprove: boolean; minutes: number } {
  sweep();
  if (!isLocked()) for (const r of requests.values()) if (r.status === 'pending') r.status = 'expired';
  const p = getProtection().admin;
  return {
    requests: [...requests.values()].filter((r) => r.status === 'pending').sort((a, b) => b.createdAt - a.createdAt)
      .map((r) => ({ id: r.id, reason: r.reason, createdAt: r.createdAt, expiresAt: r.expiresAt })),
    canApprove: p.allowTemporaryGrant, minutes: p.grantMinutes,
  };
}

/**
 * A paired phone's answer, without the PIN — for the owner who has forgotten
 * it. The phone was paired at this computer, by a person pressing Connect on
 * both, and it is the owner's switch ("Let a paired phone open Sakhi") that
 * makes holding that phone enough; with the switch off, a yes is refused here
 * exactly as before. Declining never needed anything.
 */
export function answerAccessFromPhone(id: string, granted: boolean, by: Actor): AccessRequest {
  if (by.kind !== 'device') throw new AccessRejected('Only a paired phone can answer this way.', 'owner');
  if (granted && !isLocked()) throw new AccessRejected('Sakhi is already unlocked.', 'state');
  return decideAccessRequest(id, granted, by, true, undefined, 'phone');
}

/**
 * The owner approving from a paired phone with their PIN, typed on the phone
 * and already checked by the caller against the same attempt counter as the
 * computer. That is the owner unlocking, so Sakhi opens fully — exactly as if
 * the PIN had been typed at the computer — and needs no recovery switch,
 * which is only for a phone answering without the PIN.
 */
export function approveAccessWithPin(id: string, by: Actor): AccessRequest {
  sweep();
  const r = requests.get(id);
  if (!r) throw new AccessRejected('There is no such request.', 'unknown');
  if (r.status !== 'pending') throw new AccessRejected(`That request is ${r.status}.`, 'state');
  if (isLocked()) {
    const out = unlock(issueProof('unlock', by.id), by);
    if (!out.ok) throw new AccessRejected(out.error ?? 'Sakhi could not be unlocked.', 'state');
  }
  r.status = 'approved'; r.decidedAt = Date.now(); r.decidedBy = by.label;
  logTrust({ operation: 'access.granted', principal: by, requestId: id, deviceId: by.kind === 'device' ? by.id : undefined, risk: 'high',
    message: `${by.label} approved an access request with the owner's PIN. Sakhi is unlocked.` });
  return r;
}

function armGrant(until: number) {
  if (grantTimer) clearTimeout(grantTimer);
  grantTimer = setTimeout(endGrant, Math.max(0, until - Date.now()));
  grantTimer.unref?.();
}

/** The temporary access is over: lock again. Also used to revoke it early. */
export function endGrant(): boolean {
  if (grantTimer) { clearTimeout(grantTimer); grantTimer = null; }
  const had = readPlain(GRANT, (v): v is { v: 1; until: number } => !!v && (v as { v: number }).v === 1).state !== 'missing';
  removeFile(GRANT);
  if (!had) return false;
  if (authStatus().configured && !isLocked()) lock({ kind: 'user', id: 'system', label: 'Temporary access ended' });
  logTrust({ operation: 'access.ended', message: 'Temporary access ended and Sakhi locked again.' });
  return true;
}

/* A grant does not survive a restart: whatever it opened is locked again. */
if (readPlain(GRANT, (v): v is unknown => v !== null).state !== 'missing') {
  try { endGrant(); } catch { /* the lock state file is still read as it is */ }
}

/** For tests. */
export function _resetAccessRequests() { requests.clear(); lastCreatedAt = 0; if (grantTimer) clearTimeout(grantTimer); grantTimer = null; removeFile(GRANT); }
