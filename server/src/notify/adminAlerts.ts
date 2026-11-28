import crypto from 'node:crypto';
import os from 'node:os';
import { getProtection, markAdminVerified } from '../trust/protection.js';
import { getSecret, setSecret, deleteSecrets } from '../security/keystore.js';
import { logTrust } from '../trust/vault.js';
import { onAuthFailure } from '../trust/pin.js';

/**
 * Telling the administrator — by SMS — that someone is at the computer.
 *
 * An SMS is a notification, never an authorization: nothing here unlocks
 * anything, and nothing an SMS reply says is read. The number is set in
 * Settings with the PIN and confirmed with a code; alerts go only to a
 * confirmed number. Provider credentials live in Sakhi's encrypted key store,
 * never in settings files or logs. Messages carry the minimum: what happened,
 * when, on which computer, a reference — never the PIN, a screenshot, a file
 * or a conversation.
 *
 * "Sent" means the provider accepted the message. Delivery to the handset is
 * not claimed, because the providers below only confirm acceptance.
 */

export interface SmsResult { accepted: boolean; status: 'accepted' | 'failed' | 'unconfigured' | 'suppressed'; providerId?: string; error?: string }
export interface SmsProvider { name: string; send(to: string, body: string): Promise<SmsResult> }

const twilio: SmsProvider = {
  name: 'twilio',
  async send(to, body) {
    const sid = getSecret('sms.twilio.sid'), token = getSecret('sms.twilio.token'), from = getSecret('sms.twilio.from');
    if (!sid || !token || !from) return { accepted: false, status: 'unconfigured', error: 'Twilio account, token or sender number is missing.' };
    try {
      const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
        method: 'POST', signal: AbortSignal.timeout(15_000),
        headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ To: to, From: from, Body: body }).toString(),
      });
      const j = await r.json().catch(() => ({})) as { sid?: string; code?: number; message?: string };
      return r.ok ? { accepted: true, status: 'accepted', providerId: j.sid } : { accepted: false, status: 'failed', error: `Provider refused it (${r.status}${j.code ? `, code ${j.code}` : ''}).` };
    } catch (e) { return { accepted: false, status: 'failed', error: `Could not reach the provider (${(e as Error).name}).` }; }
  },
};

const webhook: SmsProvider = {
  name: 'webhook',
  async send(to, body) {
    const url = getSecret('sms.webhook.url'), bearer = getSecret('sms.webhook.token');
    if (!url) return { accepted: false, status: 'unconfigured', error: 'No webhook address is set.' };
    try {
      const r = await fetch(url, {
        method: 'POST', signal: AbortSignal.timeout(15_000),
        headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
        body: JSON.stringify({ to, body }),
      });
      return r.ok ? { accepted: true, status: 'accepted' } : { accepted: false, status: 'failed', error: `The webhook answered ${r.status}.` };
    } catch (e) { return { accepted: false, status: 'failed', error: `Could not reach the webhook (${(e as Error).name}).` }; }
  },
};

let override: SmsProvider | null = null;
/** For tests: a recording provider instead of a real one. */
export function setSmsProviderForTest(p: SmsProvider | null) { override = p; }
function provider(): SmsProvider | null {
  if (override) return override;
  const name = getProtection().admin.provider;
  return name === 'twilio' ? twilio : name === 'webhook' ? webhook : null;
}

/** Saves provider credentials into the encrypted key store. Values are never returned. */
export function setProviderCredentials(provider: 'twilio' | 'webhook', values: Record<string, unknown>) {
  const keys = provider === 'twilio' ? { sid: 'sms.twilio.sid', token: 'sms.twilio.token', from: 'sms.twilio.from' } : { url: 'sms.webhook.url', token: 'sms.webhook.token' };
  for (const [field, key] of Object.entries(keys)) {
    const v = values[field];
    if (typeof v === 'string' && v.trim()) setSecret(key, v.trim().slice(0, 500));
  }
}
export function clearProviderCredentials() { deleteSecrets(['sms.twilio.sid', 'sms.twilio.token', 'sms.twilio.from', 'sms.webhook.url', 'sms.webhook.token']); }

/* ─── STATUS ─── */
const status = {
  lastAttemptAt: 0, lastResult: '' as SmsResult['status'] | '', lastError: '' as string, lastSuccessAt: 0,
  suppressed: 0,
};
export function adminStatus() {
  const p = getProtection().admin;
  const credentials = p.provider === 'twilio' ? Boolean(getSecret('sms.twilio.sid') && getSecret('sms.twilio.token') && getSecret('sms.twilio.from'))
    : p.provider === 'webhook' ? Boolean(getSecret('sms.webhook.url')) : false;
  return {
    provider: p.provider, credentials: credentials || Boolean(override), phone: p.phone ? `${p.phone.slice(0, 3)}••••${p.phone.slice(-3)}` : null,
    verified: p.verified, alerts: p.alerts,
    configured: Boolean((credentials || override) && p.phone && p.verified && p.alerts),
    lastAttemptAt: status.lastAttemptAt || null, lastResult: status.lastResult || null, lastError: status.lastError || null,
    lastSuccessAt: status.lastSuccessAt || null, pendingAggregated: status.suppressed,
  };
}

const ref = () => crypto.randomBytes(3).toString('hex').toUpperCase();
const when = (t: number) => new Date(t).toLocaleString('en-GB', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: 'short' });
const host = () => os.hostname().slice(0, 40);

export type AlertKind = 'wrong-pin' | 'access-request' | 'test';
const MIN_GAP_MS = 2 * 60_000;
let lastWrongPinSentAt = 0;
let flushTimer: NodeJS.Timeout | null = null;

async function deliver(kind: AlertKind, body: string, reference: string, bypassVerified = false, toOverride?: string): Promise<SmsResult & { ref: string }> {
  const p = getProtection().admin;
  const prov = provider();
  const to = toOverride ?? p.phone;
  let result: SmsResult;
  if (!p.alerts && kind !== 'test' && !toOverride) result = { accepted: false, status: 'unconfigured', error: 'Administrator alerts are switched off.' };
  else if (!prov) result = { accepted: false, status: 'unconfigured', error: 'No SMS provider is set up.' };
  else if (!to) result = { accepted: false, status: 'unconfigured', error: 'No administrator number is set.' };
  else if (!p.verified && !bypassVerified) result = { accepted: false, status: 'unconfigured', error: 'The administrator number has not been confirmed yet.' };
  else result = await prov.send(to, body);
  status.lastAttemptAt = Date.now(); status.lastResult = result.status; status.lastError = result.error ?? '';
  if (result.accepted) status.lastSuccessAt = Date.now();
  logTrust({
    operation: `admin.alert.${kind}`, decision: result.accepted ? 'ALLOW' : 'DENY', reasonCode: result.accepted ? 'ALLOWED_BY_POLICY' : 'NEEDS_USER',
    args: { result: result.status, reference }, requestId: reference,
    message: result.accepted ? `Administrator alert (${kind}) was accepted by the SMS provider. Ref ${reference}.` : `Administrator alert (${kind}) was not sent: ${result.error ?? result.status}. Ref ${reference}.`,
  });
  return { ...result, ref: reference };
}

/**
 * Asks for an administrator alert. Every wrong PIN asks; at most one SMS goes
 * out per two minutes, and the ones held back are counted into the next.
 */
export async function alertAdmin(kind: AlertKind, detail: { attempt?: number; requestId?: string; reason?: string } = {}): Promise<SmsResult & { ref: string }> {
  const reference = detail.requestId?.slice(0, 8).toUpperCase() ?? ref();
  if (kind === 'wrong-pin') {
    const now = Date.now();
    if (now - lastWrongPinSentAt < MIN_GAP_MS) {
      status.suppressed += 1;
      logTrust({ operation: 'admin.alert.held', args: { reference }, requestId: reference,
        message: `A wrong-PIN alert was held back to avoid flooding (${status.suppressed} waiting). It goes out with the next one.` });
      if (!flushTimer) {
        flushTimer = setTimeout(() => { flushTimer = null; void flushHeld(); }, lastWrongPinSentAt + MIN_GAP_MS - now);
        flushTimer.unref?.();
      }
      return { accepted: false, status: 'suppressed', ref: reference };
    }
    lastWrongPinSentAt = now;
    const body = `Sakhi security alert: a wrong PIN was entered on ${host()} at ${when(now)}${detail.attempt ? ` (attempt ${detail.attempt})` : ''}. Ref ${reference}. Open Sakhi on a trusted device to review.`;
    return deliver('wrong-pin', body, reference);
  }
  if (kind === 'access-request') {
    const reason = String(detail.reason ?? '').replace(/[\r\n\t]+/g, ' ').slice(0, 120);
    const body = `Sakhi access request on ${host()} at ${when(Date.now())}: "${reason || 'no reason given'}". Ref ${reference}. Approve or deny it in Sakhi (Security) on your phone.`;
    return deliver('access-request', body, reference);
  }
  return deliver('test', `Sakhi test alert from ${host()} at ${when(Date.now())}. Ref ${reference}. Alerts to this number work.`, reference, true);
}

async function flushHeld() {
  if (!status.suppressed) return;
  const n = status.suppressed;
  status.suppressed = 0;
  lastWrongPinSentAt = Date.now();
  const reference = ref();
  await deliver('wrong-pin', `Sakhi security alert: ${n} more wrong PIN attempt${n === 1 ? '' : 's'} on ${host()} up to ${when(Date.now())}. Ref ${reference}. Open Sakhi on a trusted device to review.`, reference);
}

/* ─── CONFIRMING THE NUMBER ─── */
let pendingCode: { hash: string; phone: string; expiresAt: number; tries: number } | null = null;
export async function startAdminVerification(): Promise<SmsResult & { ref: string }> {
  const phone = getProtection().admin.phone;
  if (!phone) return { accepted: false, status: 'unconfigured', error: 'Set the administrator number first.', ref: ref() };
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  pendingCode = { hash: crypto.createHash('sha256').update(code).digest('hex'), phone, expiresAt: Date.now() + 10 * 60_000, tries: 0 };
  return deliver('test', `Your Sakhi administrator confirmation code is ${code}. It expires in 10 minutes.`, ref(), true, phone);
}
export function confirmAdminVerification(code: unknown): boolean {
  const p = pendingCode;
  if (!p || p.expiresAt < Date.now() || p.tries >= 5) { pendingCode = null; return false; }
  p.tries += 1;
  const ok = typeof code === 'string' && crypto.createHash('sha256').update(code.trim()).digest('hex') === p.hash;
  if (!ok) return false;
  pendingCode = null;
  markAdminVerified(p.phone);
  logTrust({ operation: 'admin.verified', message: 'The administrator number was confirmed with a code sent to it.' });
  return true;
}

/** For tests. */
export function _resetAdminAlerts() {
  lastWrongPinSentAt = 0; status.suppressed = 0; status.lastAttemptAt = 0; status.lastResult = ''; status.lastError = ''; status.lastSuccessAt = 0;
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  pendingCode = null;
}

/* Every wrong PIN asks for an alert — at the computer or on a paired phone. */
onAuthFailure((f) => { void alertAdmin('wrong-pin', { attempt: f.failures }).catch(() => { /* the PIN answer never waits on this */ }); });
