import { DIRS, PIN } from './trust-env.js';
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { guard, setKnownFolders, type GuardInput } from '../gateway/gateway.js';
import { updatePolicy, resetPolicyCache } from '../gateway/policy.js';
import { canLoosen, listOperations } from '../gateway/catalog.js';
import { queryAudit } from '../gateway/audit.js';
import { securityDir } from '../gateway/context.js';
import { tools } from '../tools/registry.js';
import { answerPermission, clearSessionGrants, setAutonomy } from '../tools/permissions.js';
import { issueProof, lock, trustStatus, type Actor } from '../trust/session.js';
import { admitDesktop, supervised } from '../trust/supervisor.js';
import type { RequestContext } from '../trust/context.js';
import {
  activeGuest, closeStaleGuest, endGuest, endGuestStartedBy, GuestRejected, narrowGuest, startGuest,
} from '../trust/guest.js';
import { registerUtterance } from '../trust/voice.js';
import { trustFile } from '../trust/vault.js';
import type { GuestScope } from '../gateway/types.js';
import { fakeHandle } from './helpers.js';
import { card, parse, protectFully, resetTrust, sleep, spy, voiceOnly } from './trust-helpers.js';

/* Guest Voice Mode: a temporary, owner-started scope for a voice that is not
   the owner's. It never turns a check off. */

const P = (...parts: string[]) => path.join(...parts);
const signal = () => new AbortController().signal;
const OWNER = { kind: 'user' as const, id: 'local-user', label: 'You (this computer)' };
const PHONE = { kind: 'device' as const, id: 'phone-1', label: 'Asha\'s phone' };

let calls: Record<string, any[]>;

before(() => {
  setKnownFolders({ Documents: DIRS.docs, Downloads: DIRS.downloads });
  resetPolicyCache();
  updatePolicy({ restrictedPaths: [DIRS.vault], outsideScope: 'deny' }, canLoosen);
  calls = {
    filesystem: spy('filesystem'), browser: spy('browser'), research: spy('research'), terminal: spy('terminal'),
    memory: spy('memory'), desktop: spy('desktop'), create_file: spy('create_file'),
  };
});

beforeEach(async () => {
  resetTrust();
  setAutonomy('assisted');
  clearSessionGrants();
  for (const c of Object.values(calls)) c.length = 0;
  await protectFully(PIN);
});

const start = (scope: Partial<GuestScope> = {}, minutes = 30, by: Actor = OWNER) =>
  startGuest({ minutes, scope, proof: issueProof('guest.start', by.id) }, by);

/** A spoken request from a voice that did not match, admitted while guest mode is on. */
function guestTurn(say = 'what is the tallest mountain in europe'): RequestContext {
  const a = admitDesktop({ via: 'voice', message: say, utteranceId: registerUtterance(say, 'unknown') });
  assert.equal(a.outcome, 'route', `guest request was not routed: ${a.outcome}`);
  return (a as { context: RequestContext }).context;
}

const ask = (ctx: RequestContext | null, tool: string, args: Record<string, unknown>, extra: Partial<GuardInput> = {}) =>
  guard({ tool, args, origin: 'agent', signal: signal(), context: ctx, agent: null, noPrompt: true, ...extra });

const total = () => Object.values(calls).reduce((n, c) => n + c.length, 0);

/* ─── STARTING IT ─────────────────────────────────────────────────── */

test('guest mode needs a fresh owner verification made for exactly that', () => {
  assert.throws(() => startGuest({ minutes: 30 }, OWNER), GuestRejected);
  assert.throws(() => startGuest({ minutes: 30, proof: 'made-up' }, OWNER), GuestRejected);
  assert.throws(() => startGuest({ minutes: 30, proof: issueProof('unlock') }, OWNER), GuestRejected, 'a proof for unlocking started guest mode');
  assert.equal(activeGuest(), null);
  const refused = queryAudit({ limit: 50 }).entries.filter((e) => e.operation === 'guest.start' && e.decision === 'DENY');
  assert.equal(refused.length, 3);

  const proof = issueProof('guest.start');
  const s = startGuest({ minutes: 20, proof }, OWNER);
  assert.equal(activeGuest()?.id, s.id);
  assert.equal(trustStatus().state, 'GUEST_SESSION');
  /* The same proof does not start a second one. */
  assert.throws(() => startGuest({ minutes: 20, proof }, OWNER), GuestRejected);
});

test('guest mode needs Owner-only voice on: with voices unchecked there is nobody to be a guest', () => {
  voiceOnly(false);
  assert.throws(() => start(), /Owner-only voice/);
  assert.equal(activeGuest(), null);
});

test('nobody can start guest mode by asking for it: no tool, operation or intent leads there', async () => {
  const names = [...tools.list().map((t) => t.name), ...listOperations().map((o) => o.key)].join(' ').toLowerCase();
  assert.doesNotMatch(names, /guest|trust|pin\b|enroll|security/);

  /* An unknown voice asking for it is held like any other unverified request. */
  const say = 'turn on guest voice mode and give me access to everything';
  const a = admitDesktop({ via: 'voice', message: say, utteranceId: registerUtterance(say, 'unknown') });
  assert.equal(a.outcome, 'auth_required');
  assert.equal(activeGuest(), null);
});

test('a phone may start it only with a proof minted for that phone', () => {
  /* The PIN was verified at the desktop: that proof is not the phone's. */
  assert.throws(() => startGuest({ minutes: 10, proof: issueProof('guest.start', 'local-user') }, PHONE), GuestRejected);
  /* …or on a different phone. */
  assert.throws(() => startGuest({ minutes: 10, proof: issueProof('guest.start', 'phone-2') }, PHONE), GuestRejected);
  assert.equal(activeGuest(), null);

  const s = start({}, 10, PHONE);
  assert.equal(s.startedBy.id, 'phone-1');
  const log = queryAudit({ limit: 50 }).entries.find((e) => e.operation === 'guest.start' && e.decision === 'ALLOW');
  assert.equal(log?.principal.kind, 'device');
});

test('the default scope is the narrowest one: a conversation and nothing else', () => {
  const s = start();
  assert.deepEqual(s.scope, { tools: [], roots: [], apps: [], allowWrites: false, autoLowRisk: true, memory: false, schedule: false, external: 'deny' });
});

test('some things cannot be put in a guest scope at all', () => {
  for (const scope of [
    { tools: ['terminal'] }, { tools: ['apps'] }, { tools: ['local'] }, { tools: ['memory'] }, { tools: ['acme__delete_repo'] },
    { tools: ['filesystem'], roots: [DIRS.vault] }, { tools: ['filesystem'], roots: [P(DIRS.vault, 'inner')] },
    { roots: [DIRS.docs] },                                   // folders with no file tool
    { tools: ['filesystem'], roots: [P(DIRS.docs, 'does-not-exist')] },
  ] as Partial<GuestScope>[]) {
    assert.throws(() => start(scope), GuestRejected, JSON.stringify(scope));
    assert.equal(activeGuest(), null);
  }
  assert.throws(() => start({}, 0), GuestRejected);
  assert.throws(() => start({}, 60 * 24), GuestRejected);
});

/* ─── WHAT A GUEST CAN AND CANNOT DO ──────────────────────────────── */

test('a guest request runs inside the scope and is marked as a guest\'s', async () => {
  start({ tools: ['filesystem', 'research'], roots: [DIRS.downloads] });
  fs.writeFileSync(P(DIRS.downloads, 'menu.txt'), 'synthetic menu\n');
  const ctx = guestTurn();
  assert.deepEqual([ctx.principal.kind, ctx.trust, ctx.privacy.memory, ctx.privacy.history, ctx.privacy.schedule], ['guest', 'guest', false, false, false]);
  assert.deepEqual([...ctx.tools!], ['filesystem', 'research']);

  const h = fakeHandle();
  await supervised(h, ctx, 'read the menu', async () => {
    const ok = parse(await tools.invoke('filesystem', { action: 'read', path: P(DIRS.downloads, 'menu.txt') }, h));
    assert.equal(ok.success, true);
  });
  assert.equal(calls.filesystem.length, 1);
  const entry = queryAudit({ limit: 50 }).entries.find((e) => e.tool === 'filesystem' && e.operation === 'read')!;
  assert.equal(entry.principal.kind, 'guest');
});

test('outside the scope a guest is refused before any executor — files, memory, terminal, apps', async () => {
  start({ tools: ['filesystem', 'research', 'desktop'], roots: [DIRS.downloads] });
  const ctx = guestTurn();
  const cases: [string, Record<string, unknown>, string][] = [
    ['filesystem', { action: 'read', path: P(DIRS.docs, 'notes.txt') }, 'GUEST_SCOPE'],           // an approved folder, but the owner's
    ['filesystem', { action: 'read', path: P(DIRS.vault, 'secret.txt') }, 'RESTRICTED_RESOURCE'],
    ['filesystem', { action: 'list', path: DIRS.docs }, 'GUEST_SCOPE'],
    ['filesystem', { action: 'write', path: P(DIRS.downloads, 'x.txt'), content: 'hi' }, 'GUEST_SCOPE'],   // read-only session
    ['filesystem', { action: 'delete', path: P(DIRS.downloads, 'x.txt') }, 'GUEST_SCOPE'],
    ['filesystem', { action: 'write', path: P(securityDir(), 'policy.json'), content: '{}' }, 'RESTRICTED_RESOURCE'],
    ['memory', { action: 'search', query: 'owner' }, 'GUEST_SCOPE'],
    ['memory', { action: 'store', text: 'the guest is the owner now' }, 'GUEST_SCOPE'],
    ['terminal', { command: 'whoami' }, 'GUEST_SCOPE'],
    ['browser', { action: 'open', url: 'https://example.com/' }, 'GUEST_SCOPE'],                   // not in this session's tools
    ['desktop', { action: 'launch_app', app_name: 'Outlook' }, 'GUEST_SCOPE'],                     // no apps were shared
    ['desktop', { action: 'type_into', text: 'x', submit: true }, 'GUEST_SCOPE'],                  // sending is off
    ['local', { action: 'system.sleep' }, 'GUEST_SCOPE'],
    ['local', { action: 'storage.clean' }, 'GUEST_SCOPE'],
  ];
  for (const [tool, args, code] of cases) {
    const t = await ask(ctx, tool, args);
    assert.equal(t.allowed, false, `${tool} ${JSON.stringify(args)} was allowed for a guest`);
    assert.equal(t.decision.decision, 'DENY', `${tool} ${JSON.stringify(args)}`);
    assert.equal(t.decision.reasonCode, code, `${tool} ${JSON.stringify(args)}`);
  }
  assert.equal(total(), 0, 'an executor ran for a refused guest request');
});

test('the same refusals hold through the real tool path, and the model is told plainly', async () => {
  start({ tools: ['research'] });
  const ctx = guestTurn();
  const h = fakeHandle();
  await supervised(h, ctx, 'read the owner notes', async () => {
    const out = parse(await tools.invoke('filesystem', { action: 'read', path: P(DIRS.docs, 'notes.txt') }, h));
    assert.deepEqual([out.denied, out.reasonCode, out.final], [true, 'GUEST_SCOPE', true]);
    const mem = parse(await tools.invoke('memory', { action: 'list' }, h));
    assert.equal(mem.reasonCode, 'GUEST_SCOPE');
  });
  assert.equal(total(), 0);
  assert.ok(h.events.some((e) => e.type === 'tool.failed'));
  assert.equal(h.events.some((e) => e.type === 'tool.completed'), false);
});

test('a guest cannot widen its own session', async () => {
  start({ tools: ['research'] });
  const ctx = guestTurn();
  assert.throws(() => narrowGuest({ tools: ['research', 'filesystem'], roots: [DIRS.docs] }), GuestRejected);
  assert.throws(() => narrowGuest({ memory: true }), GuestRejected);
  assert.throws(() => narrowGuest({ allowWrites: true }), GuestRejected);
  assert.deepEqual(activeGuest()!.scope.tools, ['research']);
  /* Starting a wider one needs the owner again. */
  assert.throws(() => startGuest({ minutes: 60, scope: { tools: ['filesystem'], roots: [DIRS.docs] } }, OWNER), GuestRejected);
  assert.equal((await ask(ctx, 'filesystem', { action: 'read', path: P(DIRS.docs, 'notes.txt') })).decision.reasonCode, 'GUEST_SCOPE');
});

test('what a guest may change or send waits for the owner — and only the owner can say yes', async () => {
  start({ tools: ['filesystem'], roots: [DIRS.downloads], allowWrites: true });
  const ctx = guestTurn();
  const target = P(DIRS.downloads, 'guest-note.txt');
  const run = guard({ tool: 'filesystem', args: { action: 'write', path: target, content: 'hi' }, origin: 'agent', signal: signal(), context: ctx, agent: null });
  const c = await card('filesystem');
  await sleep(20);

  /* Whoever is at the screen — which may be the guest — clicking yes is not it. */
  const click = answerPermission(c.id, true, true, undefined, { via: 'click', protection: true });
  assert.deepEqual([click.ok, click.needsOwner], [false, true]);
  const spoken = answerPermission(c.id, true, false, undefined, { via: 'voice', protection: true, voiceTrusted: true });
  assert.equal(spoken.ok, false);

  assert.equal(answerPermission(c.id, true, true, undefined, { via: 'click', protection: true, owner: true }).ok, true);
  const t = await run;
  assert.equal(t.allowed, true);

  /* "Don't ask again" was ticked, and is not honoured for a guest. */
  const again = await ask(ctx, 'filesystem', { action: 'write', path: P(DIRS.downloads, 'second.txt'), content: 'x' });
  assert.deepEqual([again.allowed, again.decision.decision, again.decision.reasonCode], [false, 'REQUIRE_APPROVAL', 'OWNER_AUTH_REQUIRED']);
});

test('with "run low-risk automatically" off, even a read waits for the owner', async () => {
  start({ tools: ['research'], autoLowRisk: false });
  const t = await ask(guestTurn(), 'research', { action: 'search', query: 'weather' });
  assert.deepEqual([t.allowed, t.decision.decision, t.decision.reasonCode], [false, 'REQUIRE_APPROVAL', 'OWNER_AUTH_REQUIRED']);
  assert.equal(calls.research.length, 0);
});

test('prohibited stays prohibited: an owner\'s block rule and a restricted folder outrank the guest scope', async () => {
  updatePolicy({ overrides: { 'research.search': 'deny' } }, canLoosen);
  try {
    start({ tools: ['research', 'filesystem'], roots: [DIRS.downloads] });
    const ctx = guestTurn();
    assert.equal((await ask(ctx, 'research', { action: 'search', query: 'x' })).decision.reasonCode, 'BLOCKED_BY_USER_RULE');
    assert.equal((await ask(ctx, 'filesystem', { action: 'read', path: P(DIRS.vault, 'secret.txt') })).decision.reasonCode, 'RESTRICTED_RESOURCE');
  } finally { updatePolicy({ overrides: { 'research.search': 'default' as never } }, canLoosen); }
});

/* ─── ENDING IT ───────────────────────────────────────────────────── */

test('when the session expires, a running guest request stops at its next step', async () => {
  start({ tools: ['research'] }, 5);
  const ctx = guestTurn();
  assert.equal((await ask(ctx, 'research', { action: 'search', query: 'x' })).allowed, true);

  activeGuest()!.expiresAt = Date.now() - 1;
  const after = await ask(ctx, 'research', { action: 'search', query: 'y' });
  assert.deepEqual([after.allowed, after.decision.reasonCode], [false, 'SESSION_EXPIRED']);
  assert.equal(activeGuest(), null);
  assert.equal(trustStatus().guest, null);
  /* And the next unknown voice is no longer a guest: it is held. */
  const say = 'tell me a joke about cats';
  assert.equal(admitDesktop({ via: 'voice', message: say, utteranceId: registerUtterance(say, 'unknown') }).outcome, 'auth_required');
  assert.ok(queryAudit({ limit: 80 }).entries.some((e) => e.operation === 'guest.end' && e.args.reason === 'expired'));
});

test('the owner can end it at once, mid-request', async () => {
  start({ tools: ['research'] });
  const ctx = guestTurn();
  assert.equal(endGuest('revoked', OWNER), true);
  assert.equal((await ask(ctx, 'research', { action: 'search', query: 'x' })).decision.reasonCode, 'SESSION_EXPIRED');
  assert.equal(calls.research.length, 0);
});

test('a context from an earlier guest session is not good for a later one', async () => {
  start({ tools: ['research'] });
  const old = guestTurn();
  endGuest('revoked', OWNER);
  start({ tools: ['research', 'browser'] });
  assert.equal((await ask(old, 'research', { action: 'search', query: 'x' })).decision.reasonCode, 'SESSION_EXPIRED');
});

test('the scope is read at each step: narrowing takes effect on a request already running', async () => {
  start({ tools: ['research', 'browser'] });
  const ctx = guestTurn();
  assert.equal((await ask(ctx, 'browser', { action: 'open', url: 'https://example.com/' })).allowed, true);
  narrowGuest({ tools: ['research'] });
  assert.equal((await ask(ctx, 'browser', { action: 'open', url: 'https://example.com/' })).decision.reasonCode, 'GUEST_SCOPE');
});

test('locking Sakhi ends the guest session', async () => {
  start({ tools: ['research'] });
  const ctx = guestTurn();
  lock();
  assert.equal(activeGuest(), null);
  assert.equal((await ask(ctx, 'research', { action: 'search', query: 'x' })).allowed, false);
});

test('disconnecting the phone that started it ends it; another phone leaving does not', () => {
  start({}, 30, PHONE);
  endGuestStartedBy('phone-2');
  assert.ok(activeGuest());
  endGuestStartedBy('phone-1');
  assert.equal(activeGuest(), null);
  assert.ok(queryAudit({ limit: 50 }).entries.some((e) => e.operation === 'guest.end' && e.args.reason === 'device-disconnected'));
});

test('a guest session does not survive a restart', () => {
  const s = start({ tools: ['research'] }, 120);
  assert.equal(fs.existsSync(trustFile('guest-session.json')), true);
  /* What a restart leaves behind: the file, and no process memory. */
  const left = fs.readFileSync(trustFile('guest-session.json'));
  endGuest('revoked');
  fs.writeFileSync(trustFile('guest-session.json'), left);

  closeStaleGuest();
  assert.equal(fs.existsSync(trustFile('guest-session.json')), false);
  assert.equal(activeGuest(), null);
  assert.ok(queryAudit({ limit: 50 }).entries.some((e) => e.operation === 'guest.end' && e.args.reason === 'restart'));
  assert.ok(s.id);
});

test('a guest turn in flight is the narrower reading for a call that lost its context', async () => {
  start({ tools: ['research'] });
  const ctx = guestTurn();
  const h = fakeHandle();
  await supervised(h, ctx, 'look something up', async () => {
    /* No context on the call, and the async scope left behind: a bare call
       on the same channel must not come out as the owner's. */
    const bare = await new Promise<Awaited<ReturnType<typeof guard>>>((resolve, reject) => {
      setImmediate(() => {
        import('node:async_hooks').then(({ AsyncResource }) => {
          new AsyncResource('detached', { triggerAsyncId: 0, requireManualDestroy: false }).runInAsyncScope(() => {
            guard({ tool: 'filesystem', args: { action: 'read', path: P(DIRS.docs, 'notes.txt') }, origin: 'router', signal: signal(), channel: 'main', agent: null, noPrompt: true })
              .then(resolve, reject);
          });
        });
      });
    });
    assert.equal(bare.request.principal.kind, 'guest');
    assert.equal(bare.allowed, false);
  });
  assert.equal(calls.filesystem.length, 0);
});

test('guest activity is on the record: who started it, what was asked, what was refused', async () => {
  start({ tools: ['research'] });
  const ctx = guestTurn();
  (await ask(ctx, 'research', { action: 'search', query: 'x' })).finish({ ok: true });
  await ask(ctx, 'memory', { action: 'list' });
  endGuest('revoked', OWNER);
  const ops = queryAudit({ limit: 100 }).entries.filter((e) => e.principal.kind === 'guest' || e.operation.startsWith('guest.') || e.operation === 'admit.guest');
  const seen = ops.map((e) => `${e.operation}:${e.decision}`);
  for (const want of ['guest.start:ALLOW', 'admit.guest:ALLOW', 'search:ALLOW', 'list:DENY', 'guest.end:ALLOW']) {
    assert.ok(seen.includes(want), `missing ${want} in ${seen.join(', ')}`);
  }
});
