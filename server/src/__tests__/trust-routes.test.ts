import { DIRS, PIN, OTHER_PIN, TMP } from './trust-env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

/* Set before the routes are loaded: the desktop session the app would hold. */
const SESSION = 'test-desktop-session-token-0123456789abcdef';
process.env.SAKHI_DESKTOP_TOKEN = SESSION;
process.env.SAKHI_DATA_DIR = path.join(TMP, 'data');

const express = (await import('express')).default;
const { api } = await import('../routes/index.js');
const { db } = await import('../db/client.js');
const { hub } = await import('../events/emitter.js');
const { setKnownFolders } = await import('../gateway/gateway.js');
const { updatePolicy, resetPolicyCache } = await import('../gateway/policy.js');
const { canLoosen } = await import('../gateway/catalog.js');
const { queryAudit } = await import('../gateway/audit.js');
const { localOnly } = await import('../routes/security.js');
const { tools } = await import('../tools/registry.js');
const { requestApproval, listPending, setAutonomy } = await import('../tools/permissions.js');
const { proposeRule, getRule } = await import('../learning/rules.js');
const { activeGuest } = await import('../trust/guest.js');
const { isLocked, trustStatus } = await import('../trust/session.js');
const { listPendingRequests } = await import('../trust/supervisor.js');
const { registerUtterance } = await import('../trust/voice.js');
const { clip, fakeEngine, OWNER_VOICE, STRANGER_VOICE, resetTrust, sleep, spy } = await import('./trust-helpers.js');
const { beginEnrollment, addEnrollmentSample, finishEnrollment } = await import('../trust/voice.js');

/* The whole API router, over real HTTP, with the database stood in for.
   This is the path a request actually takes: session check → Security
   Supervisor → turn → gateway. */

let server: http.Server;
let base = '';
const devices = new Map<string, any>();
const tokenHash = async (t: string) => (await import('node:crypto')).createHash('sha256').update(t).digest('hex');
const messages: { role: string; content: string }[] = [];

before(async () => {
  setKnownFolders({ Documents: DIRS.docs, Downloads: DIRS.downloads });
  resetPolicyCache();
  updatePolicy({ restrictedPaths: [DIRS.vault], outsideScope: 'deny' }, canLoosen);

  /* The database: conversations and devices, in memory. */
  (db as any).newConversation = async () => ({ id: `convo-${crypto.randomUUID()}` });
  (db as any).recentMessages = async () => [];
  (db as any).addMessage = async (_c: string, role: string, content: string) => { messages.push({ role, content }); return {}; };
  (db as any).logAgent = async () => ({});
  (db as any).getSetting = async () => null;
  (db as any).raw = {
    device: {
      findUnique: async ({ where }: any) => {
        for (const d of devices.values()) if ((where.id && d.id === where.id) || (where.tokenHash && d.tokenHash === where.tokenHash)) return d;
        return null;
      },
      findFirst: async () => null,
      update: async ({ where, data }: any) => Object.assign(devices.get(where.id) ?? {}, data),
      findMany: async () => [...devices.values()],
    },
    auditLog: { create: async () => ({}) },
    workspace: { upsert: async () => ({}) },
  };

  const app = express();
  app.use(express.json());
  app.use('/api', api);
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

after(async () => {
  await new Promise((r) => server.close(r));
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});

beforeEach(() => {
  resetTrust();
  setAutonomy('assisted');
  devices.clear();
  messages.length = 0;
});

type Reply = { status: number; body: any; text: string };
async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  const raw = body instanceof Uint8Array;
  const r = await fetch(`${base}${url}`, {
    method,
    headers: { 'X-Sakhi-Session': SESSION, ...(body !== undefined ? { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : raw ? (body as unknown as BodyInit) : JSON.stringify(body),
  });
  const text = await r.text();
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, body: parsed, text };
}
const desk = { get: (u: string) => call('GET', u), post: (u: string, b: unknown = {}) => call('POST', u, b), patch: (u: string, b: unknown) => call('PATCH', u, b), del: (u: string, b: unknown = {}) => call('DELETE', u, b) };

async function phone(id: string, grants: Record<string, boolean>) {
  const token = `tok-${id}-${crypto.randomUUID()}`;
  devices.set(id, { id, name: `Phone ${id}`, kind: 'mobile', platform: 'Android', revokedAt: null, tokenHash: await tokenHash(token), permissions: JSON.stringify(grants) });
  const h = { Authorization: `Bearer ${token}`, 'X-Sakhi-Session': '' };
  return {
    token,
    get: (u: string) => call('GET', `/connect${u}`, undefined, h),
    post: (u: string, b: unknown = {}) => call('POST', `/connect${u}`, b, h),
  };
}

/** A PIN, and Owner-only voice on — both through the API, as Settings does it. */
const setUp = async () => {
  const r = await desk.post('/trust/pin', { pin: PIN });
  assert.equal(r.status, 200);
  assert.equal((await desk.post('/trust/voice-only', { enabled: true })).status, 200);
  return r.body.recoveryCode as string;
};
const proofFor = async (purpose: string) => { const r = await desk.post('/trust/auth/verify', { pin: PIN, purpose }); assert.equal(r.status, 200, r.text); return r.body.proof as string; };

/* ─── WHO MAY CALL ────────────────────────────────────────────────── */

test('the trust API needs the desktop session, and is for this computer only', async () => {
  const none = await call('GET', '/trust/status', undefined, { 'X-Sakhi-Session': '' });
  assert.equal(none.status, 401);
  const wrong = await call('POST', '/trust/lock', {}, { 'X-Sakhi-Session': 'x'.repeat(SESSION.length) });
  assert.equal(wrong.status, 401);

  /* From another machine, even with everything else right. */
  let status = 0;
  localOnly({ ip: '192.168.1.77', socket: { remoteAddress: '192.168.1.77' } } as any, { status: (s: number) => { status = s; return { json: () => {} }; } } as any, () => { status = 200; });
  assert.equal(status, 403);
});

/* ─── THE PIN OVER HTTP ───────────────────────────────────────────── */

test('setting a PIN returns a recovery code once; nothing ever returns the PIN or its hash', async () => {
  const recovery = await setUp();
  assert.match(recovery, /^[A-Z2-9-]{24}$/);
  const status = await desk.get('/trust/status');
  assert.equal(status.body.state, 'SPEAKER_CHECK');
  assert.equal(status.body.pin.configured, true);
  assert.equal(status.body.ownerOnlyVoice, true);
  for (const leak of [PIN, recovery, 'hash', 'salt', 'proof']) {
    assert.equal(status.text.includes(leak), false, `the status response contains "${leak === PIN ? 'the PIN' : leak === recovery ? 'the recovery code' : leak}"`);
  }
  const again = await desk.post('/trust/pin', { pin: OTHER_PIN });
  assert.equal(again.status, 401, 'a PIN was replaced over HTTP without the current one');
});

test('verifying answers yes or no — a proof on yes, a wait on too many tries — and never echoes the PIN', async () => {
  await setUp();
  const bad = await desk.post('/trust/auth/verify', { pin: OTHER_PIN, purpose: 'unlock' });
  assert.equal(bad.status, 401);
  assert.equal(bad.body.proof, undefined);
  assert.equal(bad.text.includes(OTHER_PIN) || bad.text.includes(PIN), false);

  const vague = await desk.post('/trust/auth/verify', { pin: PIN, purpose: 'everything' });
  assert.equal(vague.status, 400, 'a proof was issued for an unnamed purpose');

  const ok = await desk.post('/trust/auth/verify', { pin: PIN, purpose: 'unlock' });
  assert.equal(ok.status, 200);
  assert.equal(typeof ok.body.proof, 'string');
  assert.equal(ok.text.includes(PIN), false);

  await desk.post('/trust/auth/verify', { pin: OTHER_PIN, purpose: 'unlock' });
  await desk.post('/trust/auth/verify', { pin: OTHER_PIN, purpose: 'unlock' });
  const third = await desk.post('/trust/auth/verify', { pin: OTHER_PIN, purpose: 'unlock' });
  assert.equal(third.status, 429);
  assert.ok(third.body.retryAfterMs > 0);
  const right = await desk.post('/trust/auth/verify', { pin: PIN, purpose: 'unlock' });
  assert.equal(right.status, 429, 'the lockout was bypassed by the correct PIN');
});

test('lock and unlock over HTTP: the proof has to be the one made for unlocking', async () => {
  await setUp();
  assert.equal((await desk.post('/trust/lock')).status, 200);
  assert.equal(isLocked(), true);
  assert.equal((await desk.post('/trust/unlock', {})).status, 401);
  assert.equal((await desk.post('/trust/unlock', { proof: await proofFor('guest.start') })).status, 401);
  assert.equal(isLocked(), true);
  const proof = await proofFor('unlock');
  assert.equal((await desk.post('/trust/unlock', { proof })).status, 200);
  assert.equal((await desk.post('/trust/lock')).status, 200);
  assert.equal((await desk.post('/trust/unlock', { proof })).status, 401, 'a spent proof unlocked Sakhi again');
});

/* ─── OWNER-ONLY VOICE IS THE OWNER'S SWITCH ──────────────────────── */

test('Owner-only voice is off until the owner turns it on, and a PIN alone does not turn it on', async () => {
  /* It cannot be switched on with no PIN to fall back to. */
  assert.equal((await desk.post('/trust/voice-only', { enabled: true })).status, 400);

  assert.equal((await desk.post('/trust/pin', { pin: PIN })).status, 200);
  let status = (await desk.get('/trust/status')).body;
  assert.deepEqual([status.state, status.ownerOnlyVoice, status.protection], ['PIN_SET', false, true]);

  /* With it off, a spoken request is taken as the owner's — and the log says the voice was not checked. */
  const before = await desk.post('/chat', { message: 'hi', via: 'voice' });
  assert.deepEqual([before.body.accepted, before.body.trust], [true, 'owner']);
  /* …and Guest Voice Mode has nobody to be a guest. */
  assert.equal((await desk.post('/trust/guest/start', { minutes: 5, proof: await proofFor('guest.start') })).status, 400);

  /* The owner turns it on: no PIN needed to add a check. */
  assert.equal((await desk.post('/trust/voice-only', { enabled: true })).status, 200);
  status = (await desk.get('/trust/status')).body;
  assert.deepEqual([status.state, status.ownerOnlyVoice], ['SPEAKER_CHECK', true]);
  const after = await desk.post('/chat', { message: 'hi', via: 'voice' });
  assert.deepEqual([after.body.accepted, after.body.authRequired], [false, true]);
});

test('turning Owner-only voice off takes the PIN — and the general settings route cannot do it', async () => {
  await setUp();
  assert.equal((await desk.post('/trust/voice-only', { enabled: false })).status, 401);
  assert.equal((await desk.post('/trust/voice-only', { enabled: false, proof: await proofFor('unlock') })).status, 401);

  /* The ordinary policy route ignores the switch entirely. */
  const sneaky = await desk.post('/security/policy', { trust: { ownerOnlyVoice: false, ownerSessionMinutes: 20 } });
  assert.equal(sneaky.status, 200);
  assert.equal(sneaky.body.policy.trust.ownerOnlyVoice, true, 'Owner-only voice was switched off without the PIN');
  assert.equal(sneaky.body.policy.trust.ownerSessionMinutes, 20);
  assert.equal((await desk.get('/trust/status')).body.ownerOnlyVoice, true);

  /* A guest session ends when the check that defines a guest is removed. */
  await desk.post('/trust/guest/start', { minutes: 5, proof: await proofFor('guest.start') });
  assert.ok(activeGuest());
  assert.equal((await desk.post('/trust/voice-only', { enabled: false, proof: await proofFor('settings') })).status, 200);
  assert.equal((await desk.get('/trust/status')).body.ownerOnlyVoice, false);
  assert.equal(activeGuest(), null);
  /* Newest first: switched off just now, switched on before that. Both on the record. */
  const log = queryAudit({ limit: 60 }).entries.filter((e) => e.operation === 'voice-only.set').map((e) => e.args.enabled);
  assert.deepEqual(log.slice(0, 2), ['false', 'true']);
});

test('removing the PIN switches Owner-only voice off with it', async () => {
  await setUp();
  assert.equal((await desk.del('/trust/pin', { currentPin: PIN })).status, 200);
  const status = (await desk.get('/trust/status')).body;
  assert.deepEqual([status.state, status.ownerOnlyVoice], ['UNPROTECTED', false]);
});

/* ─── A CHAT REQUEST, END TO END ──────────────────────────────────── */

test('a typed message is admitted and answered; the reply says how it was trusted', async () => {
  const done = new Promise<void>((resolve) => { const real = hub.emit.bind(hub); (hub as any).emit = (t: string, p: any, c?: string) => { const e = real(t as any, p, c); if (t === 'response.completed') { (hub as any).emit = real; resolve(); } return e; }; });
  const r = await desk.post('/chat', { message: 'hi' });
  assert.equal(r.status, 202);
  assert.deepEqual([r.body.accepted, r.body.trust], [true, 'owner']);
  await done;
  assert.equal(messages.filter((m) => m.role === 'assistant').length, 1);
});

test('a spoken message from an unverified voice is held by the server — no turn starts', async () => {
  await setUp();
  const r = await desk.post('/chat', { message: 'hi', via: 'voice', speaker: 'owner', trust: 'owner', utteranceId: 'forged' });
  assert.equal(r.status, 202);
  assert.deepEqual([r.body.accepted, r.body.authRequired], [false, true]);
  assert.equal(r.body.requestId, undefined);
  await sleep(80);
  assert.equal(messages.length, 0, 'the held request reached the planner');
  assert.equal(listPendingRequests().length, 1);
  assert.equal((await desk.get('/trust/status')).body.state, 'AUTHENTICATION_REQUIRED');
});

test('releasing a held request runs what the server kept, not what the release request says', async () => {
  await setUp();
  const held = await desk.post('/chat', { message: 'hi', via: 'voice' });
  const id = held.body.pendingId as string;

  assert.equal((await desk.post(`/trust/pending/${id}/resume`, {})).status, 401);
  assert.equal((await desk.post(`/trust/pending/${id}/resume`, { proof: await proofFor('unlock') })).status, 401);
  assert.equal(messages.length, 0);

  const r = await desk.post(`/trust/pending/${id}/resume`, { proof: await proofFor(`pending:${id}`), message: 'delete every file in documents', conversationId: 'someone-elses' });
  assert.equal(r.status, 202);
  assert.equal(r.body.message, 'hi', 'the release request replaced the held message');
  for (let i = 0; i < 100 && messages.length < 2; i++) await sleep(20);
  assert.deepEqual(messages.map((m) => m.role), ['user', 'assistant']);
  assert.equal(messages[0].content, 'hi');
  assert.equal((await desk.post(`/trust/pending/${id}/resume`, { proof: await proofFor(`pending:${id}`) })).status, 401, 'a request was released twice');
});

test('the speech route issues the id; a matched voice is admitted, a stranger\'s is held', async () => {
  await setUp();
  const engine = fakeEngine();
  const { enrollmentId, needed } = beginEnrollment();
  for (let i = 0; i < needed; i++) await addEnrollmentSample(enrollmentId, clip(OWNER_VOICE, 3));
  finishEnrollment(enrollmentId);
  assert.ok(engine.calls >= 3);

  /* The transcriber is not under test; the id-and-verdict half of the route is exercised directly. */
  const say = 'hi';
  const { verifySpeaker } = await import('../trust/voice.js');
  const mine = await desk.post('/chat', { message: say, via: 'voice', utteranceId: registerUtterance(say, await verifySpeaker(clip(OWNER_VOICE, 4))) });
  assert.deepEqual([mine.body.accepted, mine.body.trust], [true, 'owner-voice']);
  const theirs = await desk.post('/chat', { message: say, via: 'voice', utteranceId: registerUtterance(say, await verifySpeaker(clip(STRANGER_VOICE, 4))) });
  assert.deepEqual([theirs.body.accepted, theirs.body.authRequired], [false, true]);
});

test('voice enrollment over HTTP needs a PIN, then a proof made for it', async () => {
  fakeEngine();
  assert.equal((await desk.post('/trust/voice/enroll/begin', {})).status, 400);       // no PIN yet
  await setUp();
  assert.equal((await desk.get('/trust/status')).body.voice.enrolled, false, 'switching Owner-only voice on enrolled a voice by itself');
  assert.equal((await desk.post('/trust/voice/enroll/begin', {})).status, 401);
  assert.equal((await desk.post('/trust/voice/enroll/begin', { proof: await proofFor('unlock') })).status, 401);
  const begun = await desk.post('/trust/voice/enroll/begin', { proof: await proofFor('voice.enroll') });
  assert.equal(begun.status, 200);
  for (let i = 0; i < 3; i++) {
    const pcm = clip(OWNER_VOICE, 3);
    const r = await call('POST', `/trust/voice/enroll/sample?id=${begun.body.enrollmentId}`, new Uint8Array(pcm.buffer));
    assert.equal(r.status, 200, r.text);
  }
  const fin = await desk.post('/trust/voice/enroll/finish', { enrollmentId: begun.body.enrollmentId });
  assert.equal(fin.body.voice.enrolled, true);
  assert.equal((await desk.del('/trust/voice/profile', {})).status, 401);
  assert.equal((await desk.del('/trust/voice/profile', { proof: await proofFor('voice.delete') })).body.voice.enrolled, false);
});

/* ─── APPROVAL CARDS OVER HTTP ────────────────────────────────────── */

const raiseCard = (ownerAuth: boolean, risk = 'medium') => {
  const abort = new AbortController();
  const outcome = requestApproval({ tool: 'filesystem', reason: 'Write a file. Shall I go ahead?', signal: abort.signal, binding: 'b', ttlMs: 60_000, autoEligible: false, ownerAuth, risk });
  return { outcome, id: listPending().filter((p) => p.tool === 'filesystem').pop()!.id };
};

test('a spoken "yes" to a card counts only when the server tied the voice to the owner', async () => {
  await setUp();
  const a = raiseCard(false);
  const stranger = await desk.post('/chat/permission', { id: a.id, granted: true, via: 'voice', said: 'yes', voiceTrusted: true, owner: true });
  assert.deepEqual([stranger.status, stranger.body.needsOwner], [401, true]);
  assert.equal(listPending().length, 1, 'the card was answered');
  assert.ok(queryAudit({ limit: 30 }).entries.some((e) => e.operation === 'approval.refused'));

  const owner = await desk.post('/chat/permission', { id: a.id, granted: true, via: 'voice', said: 'yes', utteranceId: registerUtterance('yes', 'owner') });
  assert.equal(owner.status, 200);
  assert.equal((await a.outcome).status, 'granted');

  /* High risk: not by voice, whoever it is. A click works. */
  const b = raiseCard(false, 'high');
  const byVoice = await desk.post('/chat/permission', { id: b.id, granted: true, via: 'voice', said: 'yes', utteranceId: registerUtterance('yes', 'owner') });
  assert.equal(byVoice.status, 401);
  assert.equal((await desk.post('/chat/permission', { id: b.id, granted: true })).status, 200);
  await b.outcome;
});

test('an owner-only card takes a PIN proof made for that card', async () => {
  await setUp();
  const a = raiseCard(true);
  assert.equal((await desk.post('/chat/permission', { id: a.id, granted: true })).status, 401);
  assert.equal((await desk.post('/chat/permission', { id: a.id, granted: true, owner: true, proof: 'made-up' })).status, 401);
  assert.equal((await desk.post('/chat/permission', { id: a.id, granted: true, proof: await proofFor('unlock') })).status, 401);
  const other = raiseCard(true);
  assert.equal((await desk.post('/chat/permission', { id: a.id, granted: true, proof: await proofFor(`approval:${other.id}`) })).status, 401, 'a proof for another card approved this one');
  assert.equal(listPending().length, 2);

  assert.equal((await desk.post('/chat/permission', { id: a.id, granted: true, proof: await proofFor(`approval:${a.id}`) })).status, 200);
  assert.equal((await a.outcome).status, 'granted');
  /* Declining needs nothing. */
  assert.equal((await desk.post('/chat/permission', { id: other.id, granted: false })).status, 200);
  assert.equal((await other.outcome).status, 'denied');
});

/* ─── GUEST MODE AND RULES OVER HTTP ──────────────────────────────── */

test('guest mode over HTTP: a PIN and Owner-only voice must be on, and the proof must be for guest mode', async () => {
  assert.equal((await desk.post('/trust/guest/start', { minutes: 10 })).status, 400);
  await setUp();
  assert.equal((await desk.post('/trust/guest/start', { minutes: 10 })).status, 401);
  assert.equal((await desk.post('/trust/guest/start', { minutes: 10, proof: await proofFor('unlock') })).status, 401);
  assert.equal(activeGuest(), null);
  const ok = await desk.post('/trust/guest/start', { minutes: 10, scope: { tools: ['research'] }, proof: await proofFor('guest.start') });
  assert.equal(ok.status, 200);
  assert.equal((await desk.get('/trust/status')).body.state, 'GUEST_SESSION');
  assert.equal((await desk.post('/trust/guest/start', { minutes: 10, scope: { tools: ['terminal'] }, proof: await proofFor('guest.start') })).status, 400);
  assert.equal((await desk.post('/trust/guest/end')).body.ok, true);
  assert.equal(activeGuest(), null);
});

const draft = () => proposeRule({
  spec: { name: 'Morning notes summary', kind: 'workflow', objective: 'Summarise the notes in my documents folder', operations: ['filesystem.read'], paths: [DIRS.docs], maxRisk: 'low' },
  reason: 't', author: { kind: 'learning-agent', id: 'l', label: 'Learning Agent' }, provenance: { source: 'learning', observations: [] },
});

test('approving a rule over HTTP takes a proof for that rule and that version', async () => {
  await setUp();
  const r = draft();
  assert.equal((await desk.post(`/trust/rules/${r.id}/approve`, { version: 1 })).status, 401);
  assert.equal((await desk.post(`/trust/rules/${r.id}/approve`, { version: 1, proof: await proofFor(`rule:${r.id}:approve:2`) })).status, 401);
  const other = draft();
  assert.equal((await desk.post(`/trust/rules/${r.id}/approve`, { version: 1, proof: await proofFor(`rule:${other.id}:approve:1`) })).status, 401);
  assert.equal(getRule(r.id)?.state, 'SUGGESTED');

  const ok = await desk.post(`/trust/rules/${r.id}/approve`, { version: 1, proof: await proofFor(`rule:${r.id}:approve:1`) });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.rule.state, 'ACTIVE');
  assert.equal(ok.body.rule.versions[0].approval.method, 'pin');

  /* Widening it over HTTP leaves it waiting; taking it away needs no PIN. */
  const wider = await desk.patch(`/trust/rules/${r.id}`, { spec: { paths: [DIRS.docs, DIRS.downloads] } });
  assert.deepEqual([wider.body.applied, wider.body.rule.approvedVersion, wider.body.rule.pendingVersion], [false, 1, 2]);
  assert.equal((await desk.post(`/trust/rules/${r.id}/suspend`)).body.rule.state, 'SUSPENDED');
  assert.equal((await desk.post(`/trust/rules/${r.id}/resume`, {})).status, 401);
  assert.equal((await desk.post(`/trust/rules/${r.id}/revoke`)).body.rule.state, 'REVOKED');
});

test('with no PIN set, approving a rule is recorded as "desktop", not as verified', async () => {
  const r = draft();
  const ok = await desk.post(`/trust/rules/${r.id}/approve`, { version: 1 });
  assert.equal(ok.body.rule.versions[0].approval.method, 'desktop');
  assert.equal((await desk.get('/trust/status')).body.state, 'UNPROTECTED');
});

/* ─── THE PHONE ───────────────────────────────────────────────────── */

test('a phone without the security permission can do nothing here — and holding other permissions does not help', async () => {
  await setUp();
  const p = await phone('p1', { remote: true, files: true, screen: true, system: true, power: true });
  for (const [m, u] of [['get', '/security/status'], ['post', '/security/lock'], ['get', '/security/rules'], ['get', '/security/events'], ['post', '/security/verify'], ['post', '/security/guest/start'], ['get', '/security/approvals']] as const) {
    const r = await p[m](u, { pin: PIN, purpose: 'unlock' });
    assert.equal(r.status, 403, `${m} ${u}`);
  }
  assert.equal(isLocked(), false);
  const stranger = await call('GET', '/connect/security/status', undefined, { Authorization: 'Bearer nope', 'X-Sakhi-Session': '' });
  assert.equal(stranger.status, 401);
});

test('a permitted phone can see the state and lock; anything that widens needs the PIN, on that phone', async () => {
  await setUp();
  const a = await phone('pa', { security: true });
  const b = await phone('pb', { security: true });
  assert.equal((await a.get('/security/status')).body.state, 'SPEAKER_CHECK');

  /* Guest mode: no proof, the desktop's proof, another phone's proof — all refused. */
  assert.equal((await a.post('/security/guest/start', { minutes: 5 })).status, 401);
  assert.equal((await a.post('/security/guest/start', { minutes: 5, proof: await proofFor('guest.start') })).status, 401, 'a proof minted at the desktop worked on a phone');
  const bProof = (await b.post('/security/verify', { pin: PIN, purpose: 'guest.start' })).body.proof;
  assert.equal((await a.post('/security/guest/start', { minutes: 5, proof: bProof })).status, 401, 'one phone spent another phone\'s proof');
  assert.equal(activeGuest(), null);

  const wrong = await a.post('/security/verify', { pin: OTHER_PIN, purpose: 'guest.start' });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.text.includes(OTHER_PIN), false);
  const aProof = (await a.post('/security/verify', { pin: PIN, purpose: 'guest.start' })).body.proof;
  const started = await a.post('/security/guest/start', { minutes: 5, scope: { tools: ['research'] }, proof: aProof });
  assert.equal(started.status, 200);
  assert.equal(activeGuest()?.startedBy.id, 'pa');

  /* Locking takes no PIN, and ends the guest session. */
  assert.equal((await b.post('/security/lock')).status, 200);
  assert.equal(isLocked(), true);
  assert.equal(activeGuest(), null);
  assert.equal((await b.post('/security/unlock', {})).status, 401);
  const unlock = (await b.post('/security/verify', { pin: PIN, purpose: 'unlock' })).body.proof;
  assert.equal((await b.post('/security/unlock', { proof: unlock })).status, 200);
  const who = queryAudit({ limit: 60 }).entries.filter((e) => e.operation === 'lock' || e.operation === 'unlock').map((e) => e.principal.kind);
  assert.deepEqual([...new Set(who)], ['device'], 'a phone\'s lock was recorded as the local user');
});

test('the phone and the desktop share one attempt counter', async () => {
  await setUp();
  const p = await phone('p1', { security: true });
  await p.post('/security/verify', { pin: OTHER_PIN, purpose: 'unlock' });
  await desk.post('/trust/auth/verify', { pin: OTHER_PIN, purpose: 'unlock' });
  assert.equal((await p.post('/security/verify', { pin: OTHER_PIN, purpose: 'unlock' })).status, 429);
  assert.equal((await desk.post('/trust/auth/verify', { pin: PIN, purpose: 'unlock' })).status, 429);
});

test('a phone approves a waiting action only with a PIN proof for that card; it may always decline', async () => {
  await setUp();
  const p = await phone('p1', { security: true });
  const a = raiseCard(true);
  assert.equal((await p.get('/security/approvals')).body.approvals.length, 1);
  assert.equal((await p.post(`/security/approvals/${a.id}`, { granted: true })).status, 401);
  const proof = (await p.post('/security/verify', { pin: PIN, purpose: `approval:${a.id}` })).body.proof;
  assert.equal((await p.post(`/security/approvals/${a.id}`, { granted: true, proof })).status, 200);
  assert.equal((await a.outcome).status, 'granted');
  const log = queryAudit({ limit: 30 }).entries.find((e) => e.operation === 'approval.device-granted')!;
  assert.deepEqual([log.principal.kind, log.principal.id], ['device', 'p1']);

  const b = raiseCard(true);
  assert.equal((await p.post(`/security/approvals/${b.id}`, { granted: true, proof })).status, 401, 'a spent proof approved a second card');
  assert.equal((await p.post(`/security/approvals/${b.id}`, { granted: false })).status, 200);
  assert.equal((await b.outcome).status, 'denied');
});

test('a phone answers only its own turn\'s cards on the chat route', async () => {
  await setUp();
  const mine = await phone('pm', { remote: true });
  const abort = new AbortController();
  const outcome = requestApproval({ tool: 'browser', reason: 'Open a page?', signal: abort.signal, channel: 'main', binding: 'x', ttlMs: 60_000, autoEligible: false });
  const id = listPending().find((x) => x.tool === 'browser')!.id;
  const r = await mine.post('/chat/permission', { id, granted: true, turnId: 'turn-1' });
  assert.equal(r.body.answered.ok, false, 'a phone answered the desktop\'s card');
  assert.equal(listPending().some((x) => x.id === id), true);
  abort.abort();
  await outcome;
});

test('rules from the phone: approval needs the PIN on that phone; revoking does not', async () => {
  await setUp();
  const p = await phone('p1', { security: true });
  const r = draft();
  assert.equal((await p.get('/security/rules')).body.rules.length, 1);
  assert.equal((await p.post(`/security/rules/${r.id}/approve`, { version: 1 })).status, 401);
  assert.equal((await p.post(`/security/rules/${r.id}/approve`, { version: 1, proof: await proofFor(`rule:${r.id}:approve:1`) })).status, 401);
  const proof = (await p.post('/security/verify', { pin: PIN, purpose: `rule:${r.id}:approve:1` })).body.proof;
  const ok = await p.post(`/security/rules/${r.id}/approve`, { version: 1, proof });
  assert.deepEqual([ok.body.rule.state, ok.body.rule.versions[0].approval.method, ok.body.rule.versions[0].approval.by], ['ACTIVE', 'mobile', 'Phone p1']);
  assert.equal((await p.post(`/security/rules/${r.id}/revoke`)).body.rule.state, 'REVOKED');
});

test('the phone\'s view of security events has no arguments, paths or secrets in it', async () => {
  await setUp();
  const p = await phone('p1', { security: true });
  spy('filesystem');
  const { fakeHandle } = await import('./helpers.js');
  await tools.invoke('filesystem', { action: 'read', path: path.join(DIRS.vault, 'secret.txt') }, fakeHandle());
  await desk.post('/trust/auth/verify', { pin: OTHER_PIN, purpose: 'unlock' });
  const r = await p.get('/security/events');
  assert.equal(r.status, 200);
  assert.ok(r.body.events.length >= 2);
  for (const e of r.body.events) assert.deepEqual(Object.keys(e).sort(), ['at', 'decision', 'kind', 'message', 'operation', 'reasonCode', 'risk', 'state', 'tool', 'who']);
  assert.equal(r.text.includes(PIN) || r.text.includes(OTHER_PIN), false);
  assert.ok(r.body.events.some((e: any) => e.reasonCode === 'RESTRICTED_RESOURCE'));
  assert.ok(r.body.events.some((e: any) => /verification failed/.test(e.message)));
});

test('a locked Sakhi refuses a phone\'s chat and commands', async () => {
  await setUp();
  const p = await phone('p1', { remote: true, security: true });
  await desk.post('/trust/lock');
  const chat = await p.post('/chat', { message: 'hi', turnId: 't1' });
  assert.deepEqual([chat.status, chat.body.code], [423, 'LOCKED']);
  const cmd = await p.post('/command', { message: 'open chrome' });
  assert.deepEqual([cmd.status, cmd.body.code], [423, 'LOCKED']);
  assert.equal(messages.length, 0);
});

test('only the desktop can hand a phone the security permission — and with a PIN set, only with it', async () => {
  const p = await phone('p1', { remote: true });
  const self = await p.post('/devices/p1/permissions', { security: true });
  assert.equal(self.status, 403, 'a phone granted itself a permission');
  await setUp();
  assert.equal(JSON.parse(devices.get('p1').permissions).security, undefined);
  assert.equal(trustStatus().protection, true);
  /* At the desktop, with a PIN set: not without it… */
  assert.equal((await desk.post('/connect/devices/p1/permissions', { security: true })).status, 401);
  assert.equal(JSON.parse(devices.get('p1').permissions).security, undefined);
});

/* ─── WHAT NEVER REACHES A MODEL ──────────────────────────────────── */

test('nothing between a request and a model imports the PIN or the voice profile', () => {
  const src = path.resolve(import.meta.dirname, '..');
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, f.name);
      if (f.isDirectory()) { if (f.name !== '__tests__') walk(full); continue; }
      if (!/\.ts$/.test(f.name)) continue;
      const rel = path.relative(src, full).replace(/\\/g, '/');
      const text = fs.readFileSync(full, 'utf8');
      if (/^(providers|agents|planner|tools|research|rag|mcp|brain|context|intents|crawler|search)\//.test(rel)
        && /from ['"][./]+\/trust\/(pin|voice|vault)\.js['"]/.test(text)) offenders.push(rel);
    }
  };
  walk(src);
  assert.deepEqual(offenders, [], 'a module on the path to a model provider imports PIN or voice storage');

  /* And the chat body has no field a PIN could ride in on. */
  const turns = fs.readFileSync(path.join(src, 'routes', 'turns.ts'), 'utf8');
  assert.doesNotMatch(turns, /\bpin\b|recovery|proof/i);
});
