import { DIRS, PIN } from './trust-env.js';
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { guard, setKnownFolders, type GuardInput } from '../gateway/gateway.js';
import { updatePolicy, resetPolicyCache, getPolicy } from '../gateway/policy.js';
import { canLoosen } from '../gateway/catalog.js';
import { queryAudit, resetAuditCache } from '../gateway/audit.js';
import { setDeviceLookup } from '../gateway/principal.js';
import { securityDir } from '../gateway/context.js';
import { tools } from '../tools/registry.js';
import { answerPermission, setAutonomy, clearSessionGrants } from '../tools/permissions.js';
import { setPin } from '../trust/pin.js';
import { activeOwnerSession, endOwnerSession, issueProof, lock, trustStatus, unlock } from '../trust/session.js';
import {
  admitDesktop, admitMobile, cancelPending, ledgerFor, listPendingRequests, resumePending, spokenAnswerTrust, supervised,
} from '../trust/supervisor.js';
import { principalForContext, type RequestContext } from '../trust/context.js';
import { registerUtterance } from '../trust/voice.js';
import { fakeHandle } from './helpers.js';
import { card, clearCards, parse, protectFully, resetTrust, sleep, spy, voiceOnly } from './trust-helpers.js';

/* The Security Supervisor: who a request is for is settled here, in code,
   before any agent runs — and re-settled at every tool call after that. */

const P = (...parts: string[]) => path.join(...parts);
const signal = () => new AbortController().signal;

let fsCalls: any[];
let browserCalls: any[];

before(() => {
  setKnownFolders({ Documents: DIRS.docs, Downloads: DIRS.downloads });
  resetPolicyCache();
  updatePolicy({ restrictedPaths: [DIRS.vault], outsideScope: 'deny' }, canLoosen);
  fsCalls = spy('filesystem');
  browserCalls = spy('browser');
});

beforeEach(() => {
  resetTrust();
  setAutonomy('assisted');
  clearSessionGrants();
  fsCalls.length = 0; browserCalls.length = 0;
});

/** A PIN, and Owner-only voice switched on. */
const protect = () => protectFully(PIN);
const routed = (a: ReturnType<typeof admitDesktop>): RequestContext => {
  assert.equal(a.outcome, 'route', `expected a routed request, got ${a.outcome}`);
  return (a as { context: RequestContext }).context;
};
const read = (ctx: RequestContext | null, file = P(DIRS.docs, 'notes.txt'), extra: Partial<GuardInput> = {}) =>
  guard({ tool: 'filesystem', args: { action: 'read', path: file }, origin: 'agent', signal: signal(), context: ctx, agent: null, ...extra });

/* ─── ADMISSION ───────────────────────────────────────────────────── */

test('with no PIN set, Sakhi behaves as before and says so', () => {
  assert.equal(trustStatus().state, 'UNPROTECTED');
  const ctx = routed(admitDesktop({ via: 'voice', message: 'what time is it' }));
  assert.deepEqual([ctx.principal.kind, ctx.trust, ctx.voice], ['user', 'owner', 'unprotected']);
});

test('a PIN alone does not start checking voices: Owner-only voice is a switch the owner turns on', async () => {
  assert.equal((await setPin(PIN, { firstTime: true })).ok, true);
  assert.deepEqual([trustStatus().state, trustStatus().ownerOnlyVoice], ['PIN_SET', false]);
  const off = routed(admitDesktop({ via: 'voice', message: 'read my notes aloud' }));
  assert.deepEqual([off.trust, off.voice], ['owner', 'not-checked']);
  assert.deepEqual(spokenAnswerTrust(undefined, 'yes'), { protection: false, voiceTrusted: true });

  voiceOnly(true);
  assert.deepEqual([trustStatus().state, trustStatus().ownerOnlyVoice], ['SPEAKER_CHECK', true]);
  assert.equal(admitDesktop({ via: 'voice', message: 'read my notes aloud' }).outcome, 'auth_required');
  assert.deepEqual(spokenAnswerTrust(undefined, 'yes'), { protection: true, voiceTrusted: false });

  /* The lock does not depend on the switch: it holds either way. */
  voiceOnly(false);
  lock();
  assert.equal(admitDesktop({ via: 'voice', message: 'read my notes aloud' }).outcome, 'auth_required');
  assert.equal(spokenAnswerTrust(undefined, 'yes').voiceTrusted, false);
});

test('without a PIN the switch reads as off, whatever the policy file says', () => {
  voiceOnly(true);
  assert.equal(trustStatus().ownerOnlyVoice, false);
  assert.equal(admitDesktop({ via: 'voice', message: 'what time is it' }).outcome, 'route');
});

test('a typed request from this computer is the owner\'s', async () => {
  await protect();
  const ctx = routed(admitDesktop({ via: 'keyboard', message: 'read my notes', conversationId: 'c1' }));
  assert.deepEqual([ctx.principal.kind, ctx.principal.id, ctx.trust, ctx.origin], ['user', 'local-user', 'owner', 'desktop-keyboard']);
  assert.equal(ctx.policyVersion, getPolicy().version);
  assert.ok(ctx.expiresAt > ctx.createdAt);
  assert.match(ctx.requestId, /^[0-9a-f-]{36}$/);
  const t = await read(ctx);
  assert.equal(t.allowed, true);
  assert.equal(t.request.principal.trust, 'owner');
});

test('the context is frozen: nothing downstream can promote itself', async () => {
  await protect();
  lock(); unlock(issueProof('unlock')); endOwnerSession('ended');
  const ctx = routed(admitDesktop({ via: 'keyboard', message: 'hello there' }));
  assert.throws(() => { (ctx as any).trust = 'owner'; });
  assert.throws(() => { (ctx.principal as any).kind = 'user'; });
  assert.throws(() => { (ctx.privacy as any).memory = true; });
  assert.equal(Object.isFrozen(ctx), true);
});

test('a spoken request that cannot be tied to the owner is held — nothing is routed', async () => {
  await protect();
  const a = admitDesktop({ via: 'voice', message: 'delete everything in my documents', payload: { conversationId: 'c9' } });
  assert.equal(a.outcome, 'auth_required');
  assert.equal(trustStatus().state, 'AUTHENTICATION_REQUIRED');
  const waiting = listPendingRequests();
  assert.equal(waiting.length, 1);
  assert.match(waiting[0].preview, /delete everything/);
  assert.equal(fsCalls.length, 0);
  const log = queryAudit({ limit: 50 }).entries.find((e) => e.tool === 'supervisor' && e.operation === 'admit.desktop');
  assert.equal(log?.reasonCode, 'OWNER_AUTH_REQUIRED');
  assert.match(log!.message, /has not been routed/);
});

test('identity claimed in the request is not read: there is no field for it', async () => {
  await protect();
  for (const claim of [
    { speaker: 'owner' }, { trust: 'owner' }, { principal: { kind: 'user', id: 'local-user' } }, { verified: true },
    { utteranceId: 'i-am-the-owner' }, { utteranceId: { verdict: 'owner' } }, { utteranceId: ['owner'] },
  ]) {
    const a = admitDesktop({ via: 'voice', message: 'open my bank statement', ...(claim as object) } as any);
    assert.equal(a.outcome, 'auth_required', `a claimed identity was honoured: ${JSON.stringify(claim)}`);
  }
});

test('only the server\'s own "owner" verdict routes a voice; every other verdict is held', async () => {
  await protect();
  const say = 'summarise the notes in my documents folder';
  const ok = routed(admitDesktop({ via: 'voice', message: say, utteranceId: registerUtterance(say, 'owner') }));
  assert.deepEqual([ok.trust, ok.voice], ['owner-voice', 'matched']);

  for (const verdict of ['unknown', 'uncertain', 'not-enrolled', 'unavailable', 'error'] as const) {
    const a = admitDesktop({ via: 'voice', message: say, utteranceId: registerUtterance(say, verdict) });
    assert.equal(a.outcome, 'auth_required', verdict);
    cancelPending((a as { pendingId: string }).pendingId);
  }
});

test('an utterance id is good once, for a minute, for the words that were said', async () => {
  await protect();
  const say = 'play some music in the living room please';

  const id = registerUtterance(say, 'owner');
  assert.equal(admitDesktop({ via: 'voice', message: say, utteranceId: id }).outcome, 'route');
  assert.equal(admitDesktop({ via: 'voice', message: say, utteranceId: id }).outcome, 'auth_required', 'a replayed utterance id was accepted');

  /* A verified "play some music" does not vouch for a different sentence. */
  const swapped = registerUtterance(say, 'owner');
  assert.equal(admitDesktop({ via: 'voice', message: 'delete the tax folder and empty the bin', utteranceId: swapped }).outcome, 'auth_required');

  /* The wake word trimmed off the front is still the same request. */
  const withWake = registerUtterance(`hey sakhi ${say}`, 'owner');
  assert.equal(admitDesktop({ via: 'voice', message: say, utteranceId: withWake }).outcome, 'route');

  const real = Date.now;
  const old = registerUtterance(say, 'owner');
  Date.now = () => real() + 91_000;
  try { assert.equal(admitDesktop({ via: 'voice', message: say, utteranceId: old }).outcome, 'auth_required'); }
  finally { Date.now = real; }
});

/* ─── A REQUEST WAITING FOR THE OWNER ─────────────────────────────── */

test('verifying releases the waiting request — exactly it, exactly once', async () => {
  await protect();
  const a = admitDesktop({ via: 'voice', message: 'read my notes aloud', payload: { conversationId: 'c1', model: 'm' } }) as { pendingId: string };
  const b = admitDesktop({ via: 'voice', message: 'email the report to everyone', payload: { conversationId: 'c2' } }) as { pendingId: string };

  assert.equal(resumePending(a.pendingId, undefined).ok, false);
  assert.equal(resumePending(a.pendingId, issueProof('unlock')).ok, false, 'a proof for unlocking released a request');
  /* The proof minted for B does not release A. */
  assert.equal(resumePending(a.pendingId, issueProof(`pending:${b.pendingId}`)).ok, false);
  assert.equal(listPendingRequests().length, 2, 'a failed release dropped a request');

  const out = resumePending(a.pendingId, issueProof(`pending:${a.pendingId}`));
  assert.equal(out.ok, true);
  if (!out.ok) return;
  /* What comes back is what the server kept, word for word. */
  assert.equal(out.message, 'read my notes aloud');
  assert.deepEqual(out.payload, { conversationId: 'c1', model: 'm' });
  assert.deepEqual([out.context.principal.kind, out.context.trust, out.context.voice], ['user', 'owner', 'pin']);

  assert.equal(resumePending(a.pendingId, issueProof(`pending:${a.pendingId}`)).ok, false, 'a request was released twice');
  /* B is still waiting: one verification did not release everything. */
  assert.deepEqual(listPendingRequests().map((p) => p.id), [b.pendingId]);
});

test('a released request is still judged by the gateway — the PIN approves nothing inside it', async () => {
  await protect();
  const a = admitDesktop({ via: 'voice', message: 'delete my notes' }) as { pendingId: string };
  const out = resumePending(a.pendingId, issueProof(`pending:${a.pendingId}`));
  assert.ok(out.ok);
  if (!out.ok) return;

  /* Restricted stays restricted. */
  const vault = await read(out.context, P(DIRS.vault, 'secret.txt'));
  assert.deepEqual([vault.allowed, vault.decision.reasonCode], [false, 'RESTRICTED_RESOURCE']);
  /* High-risk still stops for its own approval. */
  const del = await guard({ tool: 'filesystem', args: { action: 'delete', path: P(DIRS.docs, 'notes.txt') }, origin: 'agent', signal: signal(), context: out.context, agent: null, noPrompt: true });
  assert.deepEqual([del.allowed, del.decision.decision], [false, 'REQUIRE_APPROVAL']);
  assert.equal(fsCalls.length, 0);
});

test('a waiting request expires, and an expired one cannot be released', async () => {
  await protect();
  const a = admitDesktop({ via: 'voice', message: 'read my notes aloud' }) as { pendingId: string; expiresAt: number };
  const proof = issueProof(`pending:${a.pendingId}`);
  const real = Date.now;
  Date.now = () => a.expiresAt + 1;
  try { assert.equal(resumePending(a.pendingId, proof).ok, false); } finally { Date.now = real; }
  assert.equal(listPendingRequests().length, 0);
  /* One request in the log: held, then dropped. Never allowed. */
  const entry = queryAudit({ limit: 200 }).entries.find((e) => e.requestId === a.pendingId)!;
  assert.deepEqual(entry.timeline.map((s) => s.state), ['AWAITING_APPROVAL', 'DENIED']);
  assert.equal(entry.reasonCode, 'APPROVAL_EXPIRED');
});

test('an unknown voice cannot bury the owner in waiting requests', async () => {
  await protect();
  for (let i = 0; i < 12; i++) admitDesktop({ via: 'voice', message: `request number ${i} please do it` });
  assert.ok(listPendingRequests().length <= 5);
});

/* ─── OWNER SESSION ───────────────────────────────────────────────── */

test('after the PIN, spoken requests are the owner\'s for a while — then are checked again', async () => {
  await protect();
  const a = admitDesktop({ via: 'voice', message: 'read my notes aloud' }) as { pendingId: string };
  assert.ok(resumePending(a.pendingId, issueProof(`pending:${a.pendingId}`)).ok);
  assert.equal(trustStatus().state, 'OWNER_SESSION');

  const next = routed(admitDesktop({ via: 'voice', message: 'and the report as well' }));
  assert.deepEqual([next.trust, next.voice], ['owner', 'owner-session']);

  /* The session runs out. */
  activeOwnerSession()!.expiresAt = Date.now() - 1;
  assert.equal(admitDesktop({ via: 'voice', message: 'one more thing please' }).outcome, 'auth_required');
  assert.equal(activeOwnerSession(), null);
});

/* ─── LOCK ────────────────────────────────────────────────────────── */

test('while locked, even a typed request waits; a side panel is refused', async () => {
  await protect();
  lock();
  assert.equal(admitDesktop({ via: 'keyboard', message: 'read my notes' }).outcome, 'auth_required');
  assert.equal(admitDesktop({ via: 'voice', message: 'read my notes', utteranceId: registerUtterance('read my notes', 'owner') }).outcome, 'auth_required',
    'a matched voice got past the lock');
  const panel = admitDesktop({ via: 'keyboard', message: 'explain this', panel: true });
  assert.deepEqual([panel.outcome, (panel as { code: string }).code], ['deny', 'LOCKED']);
});

test('a request released while locked runs once and leaves Sakhi locked', async () => {
  await protect();
  lock();
  const a = admitDesktop({ via: 'keyboard', message: 'read my notes' }) as { pendingId: string };
  const out = resumePending(a.pendingId, issueProof(`pending:${a.pendingId}`));
  assert.ok(out.ok);
  if (!out.ok) return;
  assert.equal(trustStatus().locked, true, 'verifying for one request unlocked Sakhi');
  assert.equal(activeOwnerSession(), null, 'verifying for one request opened a session');
  assert.equal((await read(out.context)).allowed, true);
  assert.equal(admitDesktop({ via: 'keyboard', message: 'and another one' }).outcome, 'auth_required');
});

test('locking Sakhi stops what a running request would change; it may only go on reading', async () => {
  await protect();
  const ctx = routed(admitDesktop({ via: 'keyboard', message: 'tidy my documents' }));
  const write = () => guard({ tool: 'filesystem', args: { action: 'write', path: P(DIRS.docs, 'tidied.txt'), content: 'x' }, origin: 'agent', signal: signal(), context: ctx, agent: null, noPrompt: true });
  assert.equal((await read(ctx)).allowed, true);
  lock();
  /* Work already running keeps reading and computing — it shows nothing and acts on nothing… */
  assert.equal((await read(ctx)).allowed, true);
  /* …but nothing it would change or control runs on a locked Sakhi. */
  const after = await write();
  assert.deepEqual([after.allowed, after.decision.reasonCode], [false, 'LOCKED']);
  /* Unlocking does not silently revive it: what the lock interrupted needs a fresh yes. */
  unlock(issueProof('unlock'));
  const again = await write();
  assert.deepEqual([again.allowed, again.decision.decision], [false, 'REQUIRE_APPROVAL']);
  assert.equal(fsCalls.length, 0);
});

test('a request that outlives its time limit loses its standing', async () => {
  await protect();
  const ctx = routed(admitDesktop({ via: 'keyboard', message: 'long running job' }));
  const stale = { ...ctx, expiresAt: Date.now() - 1 } as RequestContext;
  const t = await read(stale);
  assert.deepEqual([t.allowed, t.decision.reasonCode], [false, 'SESSION_EXPIRED']);
});

/* ─── PHONES ──────────────────────────────────────────────────────── */

const devices = new Map<string, any>();
const phone = (id: string, grants: Record<string, boolean>, extra: any = {}) =>
  devices.set(id, { id, name: `Phone ${id}`, revokedAt: null, permissions: JSON.stringify(grants), ...extra });

test('a phone\'s request stays the phone\'s, with its permissions re-read at every step', async () => {
  setDeviceLookup(async (id) => devices.get(id) ?? null);
  phone('p1', { files: true, browser: true });
  const a = admitMobile({ device: { id: 'p1', name: 'Phone p1' }, turnId: 't1' });
  const ctx = routed(a as any);
  assert.deepEqual([ctx.principal.kind, ctx.deviceId, ctx.channel], ['device', 'p1', 'mobile:p1:t1']);

  const first = await read(ctx);
  assert.equal(first.allowed, true);
  assert.equal(first.request.principal.kind, 'device', 'a phone request ran as the local user');

  /* File access is switched off on the desktop while the turn is running. */
  phone('p1', { files: false, browser: true });
  const second = await read(ctx);
  assert.deepEqual([second.allowed, second.decision.reasonCode], [false, 'DEVICE_SCOPE_MISSING']);

  /* The device is disconnected. */
  phone('p1', { files: true }, { revokedAt: new Date() });
  assert.equal((await read(ctx)).decision.reasonCode, 'UNAUTHENTICATED');

  /* The device table cannot be read at all. */
  setDeviceLookup(async () => { throw new Error('db down'); });
  assert.equal((await read(ctx)).decision.reasonCode, 'UNAUTHENTICATED');
});

test('mirroring the screen does not come with files or a terminal', async () => {
  setDeviceLookup(async (id) => devices.get(id) ?? null);
  phone('p2', { remote: true, screen: true, mouse: true, keyboard: true });
  const ctx = routed(admitMobile({ device: { id: 'p2', name: 'Phone p2' }, turnId: 't' }) as any);
  assert.equal((await read(ctx)).decision.reasonCode, 'DEVICE_SCOPE_MISSING');
  const term = await guard({ tool: 'terminal', args: { command: 'whoami' }, origin: 'agent', signal: signal(), context: ctx, agent: null });
  assert.equal(term.decision.reasonCode, 'DEVICE_SCOPE_MISSING');
});

test('a locked Sakhi takes no requests from a phone either', async () => {
  await protect();
  lock();
  const a = admitMobile({ device: { id: 'p1', name: 'Phone p1' }, turnId: 't' });
  assert.deepEqual([a.outcome, (a as { code: string }).code], ['deny', 'LOCKED']);
});

/* ─── A SPOKEN "YES" ──────────────────────────────────────────────── */

test('a spoken yes from an unverified voice does not approve a card', async () => {
  await protect();
  setAutonomy('manual');
  const ctx = routed(admitDesktop({ via: 'keyboard', message: 'open the docs site' }));
  const run = guard({ tool: 'browser', args: { action: 'open', url: 'https://example.com/' }, origin: 'agent', signal: signal(), context: ctx, agent: null });
  const c = await card('browser');

  const stranger = spokenAnswerTrust(undefined, 'yes');
  assert.deepEqual(stranger, { protection: true, voiceTrusted: false });
  const refused = answerPermission(c.id, true, false, undefined, { via: 'voice', ...stranger });
  assert.deepEqual([refused.ok, refused.needsOwner], [false, true]);
  await sleep(20);
  assert.equal(browserCalls.length, 0);

  /* The owner's own voice can approve an ordinary action. */
  const owner = spokenAnswerTrust(registerUtterance('yes', 'owner'), 'yes');
  assert.equal(owner.voiceTrusted, true);
  assert.equal(answerPermission(c.id, true, false, undefined, { via: 'voice', ...owner }).ok, true);
  assert.equal((await run).allowed, true);
});

test('a high-risk card cannot be approved by voice at all, but anyone may say no', async () => {
  await protect();
  const ctx = routed(admitDesktop({ via: 'keyboard', message: 'delete my notes' }));
  const run = guard({ tool: 'filesystem', args: { action: 'delete', path: P(DIRS.docs, 'notes.txt') }, origin: 'agent', signal: signal(), context: ctx, agent: null });
  const c = await card('filesystem');
  const owner = spokenAnswerTrust(registerUtterance('yes', 'owner'), 'yes');
  const byVoice = answerPermission(c.id, true, false, undefined, { via: 'voice', ...owner });
  assert.deepEqual([byVoice.ok, byVoice.needsOwner], [false, true]);

  assert.equal(answerPermission(c.id, false, false, undefined, { via: 'voice', protection: true, voiceTrusted: false }).ok, true);
  const t = await run;
  assert.deepEqual([t.allowed, t.decision.reasonCode], [false, 'APPROVAL_DENIED']);
  assert.equal(fs.existsSync(P(DIRS.docs, 'notes.txt')), true);
});

test('without a PIN a spoken yes works as it always did', () => {
  assert.deepEqual(spokenAnswerTrust(undefined, 'yes'), { protection: false, voiceTrusted: true });
});

/* ─── THE TURN ────────────────────────────────────────────────────── */

test('a supervised turn carries its context to the gateway, and keeps a ledger of what happened', async () => {
  await protect();
  const ctx = routed(admitDesktop({ via: 'keyboard', message: 'read my notes' }));
  const h = fakeHandle();
  (h as any).id = 'turn-1';
  await supervised(h, ctx, 'read my notes', async () => {
    assert.equal(h.security, ctx);
    parse(await tools.invoke('filesystem', { action: 'read', path: P(DIRS.docs, 'notes.txt') }, h));
    parse(await tools.invoke('filesystem', { action: 'read', path: P(DIRS.vault, 'secret.txt') }, h));
  });
  const l = ledgerFor('turn-1')!;
  assert.deepEqual([l.allowed, l.succeeded, l.failed, l.denied.length], [1, 1, 0, 1]);
  assert.equal(l.denied[0].reasonCode, 'RESTRICTED_RESOURCE');
  assert.deepEqual(l.actions.map((a) => a.key), ['filesystem.read']);
  assert.equal(fsCalls.length, 1);
});

test('the security log records who and how, without anything about a voice', async () => {
  await protect();
  const say = 'read my notes aloud please';
  const ctx = routed(admitDesktop({ via: 'voice', message: say, utteranceId: registerUtterance(say, 'owner') }));
  const t = await read(ctx);
  t.finish({ ok: true });
  resetAuditCache();
  const entry = queryAudit({ limit: 100 }).entries.find((e) => e.requestId === t.request.requestId)!;
  assert.equal(entry.principal.kind, 'user');
  const raw = fs.readdirSync(securityDir()).filter((f) => f.startsWith('audit-')).map((f) => fs.readFileSync(path.join(securityDir(), f), 'utf8')).join('\n');
  assert.match(raw, /"trust":"owner-voice"/);
  assert.doesNotMatch(raw, /embedding|"score"|pcm/i);
});

test('an expired or revoked principal is refused before any executor', async () => {
  await protect();
  clearCards();
  const none = await guard({ tool: 'filesystem', args: { action: 'read', path: P(DIRS.docs, 'notes.txt') }, origin: 'agent', signal: signal(), channel: 'unauth:x', agent: null });
  assert.equal(none.decision.reasonCode, 'UNAUTHENTICATED');
  const p = await principalForContext({ ...routed(admitDesktop({ via: 'keyboard', message: 'hello there' })), principal: { kind: 'unauthenticated', id: 'x', label: 'x' } } as RequestContext);
  assert.equal(p.kind, 'unauthenticated');
  assert.equal(fsCalls.length, 0);
});
