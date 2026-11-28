import { PIN, TMP } from './trust-env.js';
import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const SESSION = 'admin-access-desktop-session-token-0123456789';
process.env.SAKHI_DESKTOP_TOKEN = SESSION;

const express = (await import('express')).default;
const { trust } = await import('../routes/trust.js');
const { setPin, verifyPin } = await import('../trust/pin.js');
const { isLocked, issueProof, lock, spendProof, unlock } = await import('../trust/session.js');
const { getProtection, updateProtection, markAdminVerified } = await import('../trust/protection.js');
const {
  adminStatus, alertAdmin, confirmAdminVerification, setProviderCredentials, setSmsProviderForTest, startAdminVerification, _resetAdminAlerts,
} = await import('../notify/adminAlerts.js');
const {
  AccessRejected, accessRequestStatus, accessRequestsForPhone, answerAccessFromPhone, createAccessRequest, decideAccessRequest, endGrant, listAccessRequests, onAccessRequest, _resetAccessRequests,
} = await import('../trust/accessRequests.js');
const { queryAudit } = await import('../gateway/audit.js');
const { resetTrust, sleep } = await import('./trust-helpers.js');

/* Telling the administrator, and asking them — with the SMS provider replaced
   by a recorder. No real message is sent, no real number is used: the number
   below is in the range reserved for fiction. An SMS is never a way in; only
   an authenticated phone with the owner's PIN for that one request is, and
   only when the owner switched temporary access on. */

const ADMIN = '+15555550100';
const ADMIN_DEVICE = { kind: 'device' as const, id: 'admin-phone', label: 'Admin phone' };
const sent: { to: string; body: string }[] = [];
let failNext = false;
const provider = {
  name: 'recorder',
  async send(to: string, body: string) {
    if (failNext) { failNext = false; return { accepted: false, status: 'failed' as const, error: 'Provider refused it (500).' }; }
    sent.push({ to, body });
    return { accepted: true, status: 'accepted' as const, providerId: `SM${sent.length}` };
  },
};

let server: http.Server;
let base = '';
before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/trust', trust);
  server = http.createServer(app).listen(0, '127.0.0.1');
  /* Saving credentials to the protected store can take seconds; keep the client's connection alive across it. */
  server.keepAliveTimeout = 60_000;
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/trust`;
});
after(async () => {
  setTimeout(() => process.exit(process.exitCode ?? 0), 500).unref();
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
});
beforeEach(() => {
  resetTrust(); _resetAdminAlerts(); _resetAccessRequests();
  setSmsProviderForTest(provider);
  sent.length = 0; failNext = false;
});

async function call(method: string, p: string, body?: unknown) {
  const res = await fetch(`${base}${p}`, {
    method, signal: AbortSignal.timeout(8000),
    headers: { 'X-Sakhi-Session': SESSION, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => null) as any };
}

/** A PIN, a confirmed administrator number, alerts on. */
async function configured() {
  assert.equal((await setPin(PIN, { firstTime: true })).ok, true);
  updateProtection({ admin: { phone: ADMIN } }, true);
  markAdminVerified(ADMIN);
  assert.equal(adminStatus().configured, true);
}

/* ─── WRONG PIN ──────────────────────────────────────────────────────── */

test('a wrong PIN texts the administrator, and the message never contains what was typed', async () => {
  await configured();
  const typed = '913572';
  const r = await verifyPin(typed, 'unlock');
  assert.equal(r.ok, false);
  for (let i = 0; i < 40 && !sent.length; i++) await sleep(10);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, ADMIN);
  assert.match(sent[0].body, /wrong PIN/);
  assert.doesNotMatch(sent[0].body, new RegExp(typed), 'the attempted PIN was put in the SMS');
  assert.doesNotMatch(sent[0].body, new RegExp(PIN), 'the real PIN was put in the SMS');
  assert.equal(adminStatus().lastResult, 'accepted');
  /* What the lock screen is told: accepted by the provider — not "delivered". */
  const g = await call('GET', '/guard');
  assert.equal(g.json.admin.lastResult, 'accepted');
  assert.doesNotMatch(JSON.stringify(g.json), new RegExp(`5555550100|${PIN}|${typed}`));
});

test('the right PIN alerts nobody', async () => {
  await configured();
  assert.equal((await verifyPin(PIN, 'unlock')).ok, true);
  await sleep(50);
  assert.equal(sent.length, 0);
});

test('many wrong PINs in a row become one message now and one summary later, not a flood', async () => {
  await configured();
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  try {
    assert.equal((await alertAdmin('wrong-pin', { attempt: 1 })).status, 'accepted');
    for (let i = 2; i <= 6; i++) assert.equal((await alertAdmin('wrong-pin', { attempt: i })).status, 'suppressed');
    assert.equal(sent.length, 1);
    assert.equal(adminStatus().pendingAggregated, 5);
    mock.timers.tick(2 * 60_000 + 10);
    for (let i = 0; i < 5; i++) await Promise.resolve();
  } finally { mock.timers.reset(); }
  for (let i = 0; i < 40 && sent.length < 2; i++) await sleep(10);
  assert.equal(sent.length, 2);
  assert.match(sent[1].body, /5 more wrong PIN attempts/);
});

test('when the provider fails or nothing is set up, nothing claims a message went out', async () => {
  await configured();
  failNext = true;
  const r = await alertAdmin('test');
  assert.equal(r.accepted, false);
  assert.equal(r.status, 'failed');
  assert.equal(adminStatus().lastResult, 'failed');

  _resetAdminAlerts();
  updateProtection({ admin: { phone: null } }, true);
  const none = await alertAdmin('wrong-pin', { attempt: 1 });
  assert.equal(none.status, 'unconfigured');
  assert.equal(sent.length, 0);
  assert.equal(adminStatus().configured, false);
});

test('alerts go only to a number confirmed with a code sent to it', async () => {
  assert.equal((await setPin(PIN, { firstTime: true })).ok, true);
  updateProtection({ admin: { phone: ADMIN } }, true);
  assert.equal((await alertAdmin('wrong-pin', { attempt: 1 })).status, 'unconfigured', 'an unconfirmed number was texted');
  const start = await startAdminVerification();
  assert.equal(start.accepted, true);
  const code = sent.at(-1)!.body.match(/\b(\d{6})\b/)![1];
  assert.equal(confirmAdminVerification('000000' === code ? '111111' : '000000'), false);
  assert.equal(getProtection().admin.verified, false);
  assert.equal(confirmAdminVerification(code), true);
  assert.equal(getProtection().admin.verified, true);
  /* A new number starts unconfirmed again, and changing it needs the PIN. */
  assert.throws(() => updateProtection({ admin: { phone: '+15555550199' } }, false));
  updateProtection({ admin: { phone: '+15555550199' } }, true);
  assert.equal(getProtection().admin.verified, false);
  /* The code is never in the log. */
  assert.doesNotMatch(JSON.stringify(queryAudit({ limit: 200, category: 'security' })), new RegExp(`\\b${code}\\b`));
});

test('provider credentials are kept out of settings files and logs', async () => {
  assert.equal((await setPin(PIN, { firstTime: true })).ok, true);
  const secret = 'tok-secret-value-0123456789';
  setProviderCredentials('webhook', { url: 'https://hooks.example/sms', token: secret });
  updateProtection({ admin: { provider: 'webhook' } }, true);
  const walk = (d: string): string[] => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]) : [];
  for (const f of [...walk(process.env.SAKHI_SECURITY_DIR!), ...walk(process.env.SAKHI_DATA_DIR!), ...walk(TMP)]) {
    const text = fs.readFileSync(f).toString('latin1');
    assert.ok(!text.includes(secret), `the provider token is readable in ${path.basename(f)}`);
  }
  const view = await call('GET', '/protection');
  assert.doesNotMatch(JSON.stringify(view.json), new RegExp(secret));
  assert.equal(view.json.protection.admin.phone, undefined, 'the full number is served to the page');
});

/* ─── ACCESS REQUESTS ────────────────────────────────────────────────── */

test('asking for access from the locked screen tells the administrator and opens nothing', async () => {
  await configured();
  const told: string[] = [];
  const off = onAccessRequest((r) => { told.push(r.id); return 1; });
  try {
    lock();
    const r = await call('POST', '/access-requests', { reason: 'Need to print the boarding pass. My PIN is 123456' });
    assert.equal(r.status, 202);
    assert.equal(r.json.status, 'pending');
    assert.deepEqual(r.json.notified, { sms: 'accepted', phones: 1 });
    assert.deepEqual(told, [r.json.id]);
    assert.equal(isLocked(), true, 'asking unlocked the computer');
    assert.match(sent[0].body, /boarding pass/);
    assert.doesNotMatch(sent[0].body + JSON.stringify(listAccessRequests()), /123456/, 'digits typed into the reason were stored or texted');
    /* A second within the minute is refused: the screen cannot be used to spam the administrator. */
    assert.equal((await call('POST', '/access-requests', { reason: 'again' })).status, 429);
    /* Its status can be read by id; a guessed id finds nothing and opens nothing. */
    assert.equal((await call('GET', `/access-requests/${r.json.id}`)).json.status, 'pending');
    assert.equal((await call('GET', '/access-requests/00000000-0000-4000-8000-000000000000')).status, 404);
    assert.throws(() => decideAccessRequest('00000000-0000-4000-8000-000000000000', true, ADMIN_DEVICE, true), (e: unknown) => e instanceof AccessRejected && e.code === 'unknown');
    assert.equal(isLocked(), true);
  } finally { off(); }
});

test('the locked screen cannot change who is alerted, or anything else in protection', async () => {
  await configured();
  lock();
  const r = await call('POST', '/protection', { patch: { admin: { phone: '+15555550142' } } });
  assert.equal(r.status, 423);
  assert.equal(getProtection().admin.phone, ADMIN);
  for (const p of ['/admin/test', '/admin/verify/start', '/media/resume']) assert.equal((await call('POST', p, {})).status, 423, p);
  assert.equal((await call('POST', '/admin/credentials', { provider: 'webhook', values: { url: 'https://evil.example' } })).status, 423);
});

test('approving needs the owner\'s PIN for that request on the answering phone, and the owner\'s policy', async () => {
  await configured();
  lock();
  const req = await createAccessRequest('locked out');
  /* No PIN: refused, still locked. */
  assert.throws(() => decideAccessRequest(req.id, true, ADMIN_DEVICE, false), (e: unknown) => e instanceof AccessRejected && e.code === 'owner');
  /* A proof minted for another phone, or another request, does not count. */
  const elsewhere = issueProof(`access:${req.id}`, 'other-phone');
  assert.notEqual(spendProof(elsewhere, `access:${req.id}`, ADMIN_DEVICE.id), 'ok');
  const other = issueProof('access:00000000-0000-4000-8000-000000000000', ADMIN_DEVICE.id);
  assert.notEqual(spendProof(other, `access:${req.id}`, ADMIN_DEVICE.id), 'ok');
  /* With the PIN but temporary access switched off (the default): refused. */
  assert.throws(() => decideAccessRequest(req.id, true, ADMIN_DEVICE, true), (e: unknown) => e instanceof AccessRejected && e.code === 'policy');
  assert.equal(isLocked(), true);
  assert.equal(accessRequestStatus(req.id)!.status, 'pending');
  /* Deny is one tap and keeps it locked. */
  assert.equal(decideAccessRequest(req.id, false, ADMIN_DEVICE, false).status, 'denied');
  assert.equal(isLocked(), true);
  assert.throws(() => decideAccessRequest(req.id, true, ADMIN_DEVICE, true), (e: unknown) => e instanceof AccessRejected && e.code === 'state');
});

test('with the owner\'s policy on, an approved request opens Sakhi for the set time, then locks it again', async () => {
  await configured();
  updateProtection({ admin: { allowTemporaryGrant: true, grantMinutes: 30 } }, true);
  lock();
  const req = await createAccessRequest('locked out');
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  try {
    const proof = issueProof(`access:${req.id}`, ADMIN_DEVICE.id);
    const owner = spendProof(proof, `access:${req.id}`, ADMIN_DEVICE.id) === 'ok';
    const r = decideAccessRequest(req.id, true, ADMIN_DEVICE, owner, 999);
    assert.equal(r.status, 'approved');
    assert.equal(isLocked(), false);
    assert.equal(Math.round((r.grantUntil! - Date.now()) / 60_000), 30, 'the grant was longer than the owner allowed');
    mock.timers.tick(29 * 60_000);
    assert.equal(isLocked(), false);
    mock.timers.tick(60_000 + 10);
    assert.equal(isLocked(), true, 'temporary access did not end');
  } finally { mock.timers.reset(); }
  assert.equal(endGrant(), false, 'a grant was still on record after it ended');
  /* One entry per request in the log, with its whole story; the relock is its own line. */
  const entries = queryAudit({ limit: 100, category: 'security' }).entries;
  const story = entries.find((e) => e.requestId === req.id)!.timeline.map((s) => s.message).join(' | ');
  assert.match(story, /asked the administrator for access/);
  assert.match(story, /approved an access request with the owner's PIN/);
  assert.ok(entries.some((e) => e.operation === 'access.ended'));
  assert.equal(listAccessRequests()[0].status, 'approved');
});

/* The owner who forgot the PIN: the request reaches the paired phone, and the
   phone can answer it — a yes only when the owner switched that on. */
test('a paired phone is shown the request and can open Sakhi without the PIN, only when the owner switched that on', async () => {
  await configured();
  /* However the phone is told, the count on the lock screen is the count that was told. */
  const off = onAccessRequest(async () => { await sleep(20); return 2; });
  lock();
  let req;
  try { req = await createAccessRequest('forgot my PIN'); } finally { off(); }
  assert.equal(req.notified.phones, 2, 'phones told after a wait were not counted');
  assert.deepEqual(accessRequestsForPhone().requests.map((r) => r.id), [req.id]);
  assert.equal(accessRequestsForPhone().canApprove, false);

  /* Off, the default: a yes from the phone is refused and nothing opens. */
  assert.throws(() => answerAccessFromPhone(req.id, true, ADMIN_DEVICE), (e: unknown) => e instanceof AccessRejected && e.code === 'policy');
  assert.equal(isLocked(), true);
  assert.equal(accessRequestStatus(req.id)!.status, 'pending');

  updateProtection({ admin: { allowTemporaryGrant: true, grantMinutes: 30 } }, true);
  assert.equal(accessRequestsForPhone().canApprove, true);
  /* The computer's own window is not a phone: it cannot answer its own lock screen. */
  assert.throws(() => answerAccessFromPhone(req.id, true, { kind: 'user', id: 'local-user', label: 'You (this computer)' }), (e: unknown) => e instanceof AccessRejected && e.code === 'owner');
  assert.equal(isLocked(), true);

  const r = answerAccessFromPhone(req.id, true, ADMIN_DEVICE);
  assert.equal(r.status, 'approved');
  assert.equal(isLocked(), false);
  assert.ok(r.grantUntil! > Date.now());
  const story = queryAudit({ limit: 100, category: 'security' }).entries.find((e) => e.requestId === req.id)!.timeline.map((x) => x.message).join(' | ');
  assert.match(story, /from the paired phone, without the PIN/);
  assert.deepEqual(accessRequestsForPhone().requests, []);
  endGrant();
});

test('a request stops waiting on the phone once the PIN is entered at the computer; declining is always allowed', async () => {
  await configured();
  lock();
  const first = await createAccessRequest('one');
  assert.equal(answerAccessFromPhone(first.id, false, ADMIN_DEVICE).status, 'denied');
  assert.equal(isLocked(), true);
  _resetAccessRequests();
  const second = await createAccessRequest('two');
  assert.equal(accessRequestsForPhone().requests.length, 1);
  /* The PIN was remembered after all. */
  assert.equal(unlock(issueProof('unlock', 'local-user')).ok, true);
  assert.deepEqual(accessRequestsForPhone().requests, []);
  assert.equal(accessRequestStatus(second.id)!.status, 'expired');
  updateProtection({ admin: { allowTemporaryGrant: true } }, true);
  assert.throws(() => answerAccessFromPhone(second.id, true, ADMIN_DEVICE), (e: unknown) => e instanceof AccessRejected && e.code === 'state');
});

test('ending temporary access early only ever narrows', async () => {
  await configured();
  updateProtection({ admin: { allowTemporaryGrant: true } }, true);
  lock();
  const req = await createAccessRequest('x');
  decideAccessRequest(req.id, true, ADMIN_DEVICE, true);
  assert.equal(isLocked(), false);
  assert.equal((await call('POST', '/access-grant/end', {})).json.ended, true);
  assert.equal(isLocked(), true);
  assert.equal((await call('POST', '/access-grant/end', {})).json.ended, false);
});
