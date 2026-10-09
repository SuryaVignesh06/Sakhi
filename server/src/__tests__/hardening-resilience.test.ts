import { DIRS, TMP } from './trust-env.js';
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import express, { Router } from 'express';
import { errorHandler, guardRouter } from '../security/safeRoutes.js';
import { appLock, checkPasskeyShape, lockoutAfter, PasskeyRejected, type SettingStore } from '../devices/appLock.js';
import { guard, setKnownFolders } from '../gateway/gateway.js';
import { DEFAULT_POLICY, getPolicy, resetPolicyCache, updatePolicy } from '../gateway/policy.js';
import { canLoosen } from '../gateway/catalog.js';
import { securityDir } from '../gateway/context.js';
import { jobs } from '../scheduler/jobs.js';
import { settleRuleChoice } from '../scheduler/runner.js';
import { spy } from './trust-helpers.js';

/* Phase 3 (a failed route must not take the backend down), phase 4 (the phone
   app-lock passkey) and phase 6 (approved-rule default and its migration). */

const P = (...parts: string[]) => path.join(...parts);

/* ─── A FAILED ROUTE DOES NOT END THE PROCESS ─────────────────────── */

class PrismaClientKnownRequestError extends Error {
  code = 'P2021';
  constructor() { super('Invalid `db.raw.customAgent.findMany()` invocation in\nC:\\Users\\someone\\Sakhi\\server\\src\\routes\\index.ts:169:43\nThe table `main.CustomAgent` does not exist in the current database.'); this.name = 'PrismaClientKnownRequestError'; }
}

async function withApp(build: (r: Router) => void, run: (base: string) => Promise<void>) {
  const router = Router();
  const nested = Router();
  nested.get('/deep', async () => { throw new PrismaClientKnownRequestError(); });
  router.use('/nested', nested);
  build(router);
  guardRouter(router as never);
  const app = express();
  app.use(express.json());
  app.use('/api', router);
  app.use(errorHandler);
  const server = http.createServer(app).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try { await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api`); }
  finally { await new Promise((r) => server.close(r)); }
}

test('a database-backed route that rejects answers 503 and the server keeps serving', async () => {
  const unhandled: unknown[] = [];
  const watch = (r: unknown) => { unhandled.push(r); };
  process.on('unhandledRejection', watch);
  let dbUp = false;
  try {
    await withApp((r) => {
      /* The shape of the route that used to crash the backend: async, awaits the database, no try/catch. */
      r.get('/agents/custom', async (_req, res) => { if (!dbUp) throw new PrismaClientKnownRequestError(); res.json({ agents: [] }); });
      r.get('/sync-throw', () => { throw new Error('boom at C:\\secret\\path.ts'); });
      r.post('/write', async (req, res) => { if (!req.body?.name) { res.status(400).json({ error: 'A name is required.' }); return; } res.json({ ok: true }); });
      r.get('/missing/:id', async (_req, res) => { res.status(404).json({ error: 'No such record.' }); });
    }, async (base) => {
      const down = await fetch(`${base}/agents/custom`);
      const body = await down.json();
      assert.equal(down.status, 503);
      assert.equal(body.code, 'STORAGE_UNAVAILABLE');
      assert.match(body.correlationId, /^[0-9a-f-]{12}$/);
      /* Nothing about the server's insides reaches the client. */
      const text = JSON.stringify(body);
      assert.doesNotMatch(text, /Prisma|findMany|routes[\\/]index|C:\\\\|main\.CustomAgent|at .*\(/);

      assert.equal((await fetch(`${base}/nested/deep`)).status, 503, 'a nested router\'s rejection was not caught');
      const sync = await fetch(`${base}/sync-throw`);
      assert.equal(sync.status, 500);
      assert.doesNotMatch(JSON.stringify(await sync.json()), /secret|path\.ts|boom/);

      /* Expected failures keep their own status and message. */
      assert.equal((await fetch(`${base}/write`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 400);
      assert.equal((await fetch(`${base}/missing/x`)).status, 404);
      const bad = await fetch(`${base}/write`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{not json' });
      assert.equal(bad.status, 400);

      /* The same server, a moment later, with the database back. */
      dbUp = true;
      const up = await fetch(`${base}/agents/custom`);
      assert.equal(up.status, 200);
      assert.deepEqual(await up.json(), { agents: [] });
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(unhandled, [], 'a route rejection escaped as an unhandled rejection');
  } finally { process.off('unhandledRejection', watch); }
});

test('every route the real API registers is guarded, including nested routers', async () => {
  process.env.SAKHI_DESKTOP_TOKEN ??= 'guard-check-token-000000000000000000000001';
  process.env.SAKHI_DATA_DIR ??= P(TMP, 'data');
  const { api } = await import('../routes/index.js');
  guardRouter(api as never);
  let total = 0;
  const unguarded: string[] = [];
  const walk = (router: any, prefix: string) => {
    for (const layer of router.stack) {
      if (layer.route) for (const l of layer.route.stack) { total++; if (!l.handle.__guarded && l.handle.length <= 3) unguarded.push(`${prefix}${layer.route.path}`); }
      else if (layer.handle?.stack) walk(layer.handle, `${prefix}/…`);
      else { total++; if (!layer.handle.__guarded && layer.handle.length <= 3) unguarded.push(`${prefix} middleware`); }
    }
  };
  walk(api, '');
  assert.ok(total > 150, `only ${total} handlers found — the walk is not reaching the routes`);
  assert.deepEqual(unguarded, []);
});

test('a stray rejection is survived even when a library re-throws it; a real crash shuts down cleanly', () => {
  const script = `
    import { processGuards } from ${JSON.stringify(new URL('../security/safeRoutes.ts', import.meta.url).href)};
    const mode = process.argv[2];
    /* What phonemizer does to this process: */
    process.on('unhandledRejection', (e) => { throw e; });
    processGuards((why) => { console.log('SHUTDOWN:' + why); process.exit(mode === 'crash' ? 70 : 71); }, { burst: 5, windowMs: 60000 });
    if (mode === 'one') { Promise.reject(new Error('db went away')); setTimeout(() => { console.log('ALIVE'); process.exit(0); }, 150); }
    if (mode === 'burst') { for (let i = 0; i < 6; i++) setTimeout(() => { Promise.reject(new Error('again ' + i)); }, i * 10); setTimeout(() => process.exit(0), 600); }
    if (mode === 'crash') { setTimeout(() => { throw new Error('truly broken'); }, 10); setTimeout(() => process.exit(0), 300); }
  `;
  const file = P(TMP, 'guards-probe.mts');
  fs.writeFileSync(file, script);
  const run = (mode: string) => spawnSync(process.execPath, ['--import', 'tsx', file, mode], { encoding: 'utf8', cwd: path.resolve(import.meta.dirname, '..', '..'), timeout: 30_000 });

  const one = run('one');
  assert.equal(one.status, 0, one.stderr);
  assert.match(one.stdout, /ALIVE/);
  assert.match(one.stderr, /unhandled rejection \(survived\)/);

  const burst = run('burst');
  assert.equal(burst.status, 71, 'a storm of failures did not trigger a controlled shutdown');
  const crash = run('crash');
  assert.equal(crash.status, 70);
  assert.match(crash.stdout, /SHUTDOWN:uncaught exception/);
});

/* ─── THE PHONE APP-LOCK PASSKEY ──────────────────────────────────── */

function memoryStore(): SettingStore & { data: Map<string, string>; failReads: boolean; failWrites: boolean } {
  const data = new Map<string, string>();
  const s = {
    data, failReads: false, failWrites: false,
    async get(k: string) { if (s.failReads) throw new Error('database unavailable'); return data.get(k) || null; },
    async set(k: string, v: string) { if (s.failWrites) throw new Error('disk full'); data.set(k, v); },
  };
  return s;
}
const KEY = '5 8 2 0 3 9'.replace(/ /g, '');
const legacy = (pin: string) => require_crypto().createHash('sha256').update(`sakhi-salt:${pin}`).digest('hex');
function require_crypto() { return crypto_; }
import crypto_ from 'node:crypto';

test('a passkey is stored as scrypt with its own random salt — never the passkey, never a shared salt', async () => {
  const store = memoryStore();
  const lock = appLock(store);
  await lock.set('phone-a', KEY);
  await lock.set('phone-b', KEY);
  const a = JSON.parse(store.data.get('mobile:passkey2:phone-a')!);
  const b = JSON.parse(store.data.get('mobile:passkey2:phone-b')!);
  assert.equal(a.v, 2);
  assert.ok(a.N >= 16384 && a.len === 32);
  assert.equal(Buffer.from(a.salt, 'base64').length, 16);
  assert.notEqual(a.salt, b.salt, 'two phones share a salt');
  assert.notEqual(a.hash, b.hash, 'the same passkey produced the same verifier twice');
  const everything = [...store.data.values()].join('|');
  assert.equal(everything.includes(KEY), false, 'the passkey is stored in the clear');
  assert.equal(everything.includes(legacy(KEY)), false, 'the fixed-salt hash is still being written');
  assert.equal(await lock.status('phone-a'), 'set');
  assert.equal(await lock.status('phone-c'), 'none');
});

test('right passkey opens, wrong does not, and one phone\'s passkey is not another\'s', async () => {
  const store = memoryStore();
  const lock = appLock(store);
  await lock.set('phone-a', KEY);
  await lock.set('phone-b', '774411');
  assert.deepEqual(await lock.verify('phone-a', KEY), { ok: true, migrated: false });
  assert.deepEqual(await lock.verify('phone-a', '774411'), { ok: false, reason: 'wrong' });
  assert.deepEqual(await lock.verify('phone-a', ''), { ok: false, reason: 'wrong' });
  assert.deepEqual(await lock.verify('phone-a', undefined), { ok: false, reason: 'wrong' });
  assert.deepEqual(await lock.verify('phone-c', KEY), { ok: false, reason: 'none' });
});

test('weak or malformed passkeys are refused when set', () => {
  for (const bad of ['123', '', '0000', '1234', '111111', null, 5820, 'x'.repeat(200)]) assert.throws(() => checkPasskeyShape(bad), PasskeyRejected);
  assert.equal(checkPasskeyShape(` ${KEY} `), KEY);
});

test('guesses are limited, the limit survives a restart, and the right passkey waits out the lockout too', async () => {
  const store = memoryStore();
  let lock = appLock(store);
  await lock.set('p', KEY);
  assert.deepEqual([0, 4, 5, 6, 7].map(lockoutAfter).map(Boolean), [false, false, true, true, true]);
  assert.ok(lockoutAfter(6) > lockoutAfter(5));
  for (let i = 0; i < 4; i++) assert.equal((await lock.verify('p', '900001') as any).reason, 'wrong');
  const fifth = await lock.verify('p', '900001') as any;
  assert.equal(fifth.reason, 'locked');
  assert.ok(fifth.retryAfterMs >= 29_000);
  assert.equal((await lock.verify('p', KEY) as any).reason, 'locked', 'the lockout was bypassed by the correct passkey');

  /* A restart: process memory is gone, the database is not. */
  lock = appLock(store);
  assert.equal((await lock.verify('p', KEY) as any).reason, 'locked', 'restarting reset the lockout');

  /* Serve the wait; the count is still remembered, so the next miss waits longer. */
  const a = JSON.parse(store.data.get('mobile:passkey-attempts:p')!);
  store.data.set('mobile:passkey-attempts:p', JSON.stringify({ ...a, lockedUntil: 0 }));
  const sixth = await lock.verify('p', '900001') as any;
  assert.equal(sixth.reason, 'locked');
  assert.ok(sixth.retryAfterMs > fifth.retryAfterMs);
  /* The wait is served (on disk and, as after a restart, in memory): now the right passkey opens. */
  store.data.set('mobile:passkey-attempts:p', JSON.stringify({ failures: 6, lockedUntil: 0 }));
  lock._forgetMemory();
  assert.equal((await lock.verify('p', KEY)).ok, true);
  assert.deepEqual(JSON.parse(store.data.get('mobile:passkey-attempts:p')!), { failures: 0, lockedUntil: 0 });
});

test('parallel guesses are counted one at a time', async () => {
  const lock = appLock(memoryStore());
  await lock.set('p', KEY);
  const out = await Promise.all(Array.from({ length: 9 }, () => lock.verify('p', '900001'))) as any[];
  assert.equal(out.filter((r) => r.reason === 'wrong').length, 4);
  assert.equal(out.filter((r) => r.reason === 'locked').length, 5);
});

test('a counter that cannot be saved still counts', async () => {
  const store = memoryStore();
  const lock = appLock(store);
  await lock.set('p', KEY);
  store.failWrites = true;
  for (let i = 0; i < 4; i++) await lock.verify('p', '900001');
  assert.equal((await lock.verify('p', '900001') as any).reason, 'locked');
  assert.equal((await lock.verify('p', KEY) as any).reason, 'locked');
});

test('a legacy fixed-salt passkey still opens once, and is replaced by a salted one as it does', async () => {
  const store = memoryStore();
  store.data.set('mobile:passkey:phone-a', legacy(KEY));
  store.data.set('mobile:passkey:global', legacy(KEY));
  const lock = appLock(store);
  assert.equal(await lock.status('phone-a'), 'set');
  assert.equal((await lock.verify('phone-a', '900001') as any).reason, 'wrong');
  assert.equal(store.data.has('mobile:passkey2:phone-a'), false, 'a wrong guess migrated the verifier');

  assert.deepEqual(await lock.verify('phone-a', KEY), { ok: true, migrated: true });
  const v2 = JSON.parse(store.data.get('mobile:passkey2:phone-a')!);
  assert.equal(v2.v, 2);
  assert.equal(store.data.get('mobile:passkey:phone-a'), '', 'the fixed-salt hash was left behind');
  assert.equal(store.data.get('mobile:passkey:global'), '', 'the shared fixed-salt hash was left behind');
  assert.deepEqual(await lock.verify('phone-a', KEY), { ok: true, migrated: false });
});

test('unreadable or damaged passkey storage refuses — it never reads as "no passkey"', async () => {
  const store = memoryStore();
  const lock = appLock(store);
  await lock.set('p', KEY);

  for (const junk of ['{"v":2,"salt":', '{"v":1}', 'null', JSON.stringify({ v: 2, salt: 'x', hash: 'y', N: 0, r: 8, p: 1, len: 32 })]) {
    store.data.set('mobile:passkey2:p', junk);
    assert.equal(await lock.status('p'), 'unavailable');
    assert.deepEqual(await lock.verify('p', KEY), { ok: false, reason: 'unavailable' });
  }
  /* A legacy slot holding something that is not a hash is damage, not absence. */
  store.data.delete('mobile:passkey2:p');
  store.data.set('mobile:passkey:p', 'not-a-hash');
  assert.equal(await lock.status('p'), 'unavailable');

  /* The database itself failing is an error for the route to answer 503 with. */
  store.failReads = true;
  await assert.rejects(() => lock.verify('p', KEY), /database unavailable/);
  await assert.rejects(() => lock.status('p'), /database unavailable/);

  /* Recovery: the desktop sets a new one. */
  store.failReads = false;
  await lock.set('p', '640275');
  assert.equal((await lock.verify('p', '640275')).ok, true);
});

test('a damaged attempt counter is read as "at the limit", not as zero', async () => {
  const store = memoryStore();
  const lock = appLock(store);
  await lock.set('p', KEY);
  store.data.set('mobile:passkey-attempts:p', '{"failures": "many"');
  assert.equal((await lock.verify('p', '900001') as any).reason, 'locked');
});

test('the app-lock routes let a phone manage only itself, and no longer use the fixed salt', () => {
  const src = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'routes', 'connect.ts'), 'utf8');
  assert.doesNotMatch(src, /sakhi-salt|hashPasskey\(/, 'the fixed-salt hash is still in the routes');
  for (const route of ['lock-status', 'lock', 'unlock', 'passkey', 'control']) {
    const at = src.indexOf(`'/devices/:id/${route}'`);
    assert.ok(at > 0, route);
    assert.match(src.slice(at, at + 260), /ownDeviceOnly\(req, res\)/, `/devices/:id/${route} does not check who is asking`);
  }
});

/* ─── APPROVED-RULE DEFAULT AND MIGRATION ─────────────────────────── */

const policyFile = () => P(securityDir(), 'policy.json');
let fsCalls: any[];

before(() => {
  setKnownFolders({ Documents: DIRS.docs, Downloads: DIRS.downloads });
  fsCalls = spy('filesystem');
});

beforeEach(() => {
  try { fs.unlinkSync(policyFile()); } catch { /* none */ }
  resetPolicyCache();
  jobs._reset();
  try { fs.unlinkSync(process.env.SAKHI_JOBS_FILE!); } catch { /* none */ }
  fsCalls.length = 0;
});

const asJob = (args: Record<string, unknown>) =>
  guard({ tool: 'filesystem', args, origin: 'agent', signal: new AbortController().signal, channel: 'job:legacy-1', agent: null, noPrompt: true });

test('a new installation requires an approved rule for unattended work', async () => {
  assert.equal(DEFAULT_POLICY.scheduled.requireRule, true);
  assert.deepEqual([getPolicy().scheduled.requireRule, getPolicy().scheduled.ruleChoice], [true, 'made']);
  assert.equal(await settleRuleChoice(), 'new');
  const t = await asJob({ action: 'read', path: P(DIRS.docs, 'notes.txt') });
  assert.deepEqual([t.allowed, t.decision.reasonCode, t.decision.ruleId], [false, 'RULE_NOT_ACTIVE', 'rule.required']);
  assert.equal(fsCalls.length, 0);
});

test('an installation with existing scheduled tasks is asked — and until then they may read but not act', async () => {
  await jobs.add({ kind: 'task', title: 'Morning tidy', instruction: 'tidy my downloads', runAt: new Date(Date.now() + 3_600_000).toISOString(), repeat: 'daily' });
  assert.equal(await settleRuleChoice(), 'pending');
  const p = getPolicy();
  assert.deepEqual([p.scheduled.requireRule, p.scheduled.ruleChoice, p.unavailable], [false, 'unset', undefined]);
  /* Nothing was deleted or cancelled. */
  assert.deepEqual((await jobs.list()).map((j) => j.status), ['scheduled']);

  const read = await asJob({ action: 'read', path: P(DIRS.docs, 'notes.txt') });
  assert.equal(read.allowed, true);
  for (const args of [{ action: 'write', path: P(DIRS.docs, 'new.txt'), content: 'x' }, { action: 'mkdir', path: P(DIRS.docs, 'dir') }]) {
    const t = await asJob(args);
    assert.deepEqual([t.allowed, t.decision.reasonCode, t.decision.ruleId], [false, 'NEEDS_USER', 'scheduled.choice-pending'], JSON.stringify(args));
  }
  /* Asked once: a second start does not overwrite what is there. */
  assert.equal(await settleRuleChoice(), 'kept');
});

test('a policy file from before the switch keeps running its tasks, restricted, until the owner chooses', async () => {
  fs.mkdirSync(securityDir(), { recursive: true });
  fs.writeFileSync(policyFile(), JSON.stringify({
    version: 3, updatedAt: '2026-10-09T09:39:58.245Z', outsideScope: 'ask', approvedRoots: [], restrictedPaths: [], overrides: {}, agents: {}, connectors: {},
    scheduled: { allowControl: true, allowWrites: true, allowCommit: true }, approvalTtlSeconds: 300,
  }, null, 2));
  resetPolicyCache();
  const p = getPolicy();
  assert.equal(p.unavailable, undefined, 'the older policy file was treated as damaged');
  assert.deepEqual([p.scheduled.requireRule, p.scheduled.ruleChoice], [false, 'unset']);
  assert.equal(await settleRuleChoice(), 'kept');
  assert.equal((await asJob({ action: 'write', path: P(DIRS.docs, 'n.txt'), content: 'x' })).decision.ruleId, 'scheduled.choice-pending');
});

test('choosing either way is recorded as the owner\'s decision, and each has the behaviour it says', async () => {
  updatePolicy({ scheduled: { requireRule: false, ruleChoice: 'unset' } }, canLoosen);

  updatePolicy({ scheduled: { requireRule: false, ruleChoice: 'made' } }, canLoosen);
  assert.deepEqual([getPolicy().scheduled.requireRule, getPolicy().scheduled.ruleChoice], [false, 'made']);
  const kept = await asJob({ action: 'write', path: P(DIRS.docs, 'kept.txt'), content: 'x' });
  assert.equal(kept.allowed, true, 'a task the owner chose to keep running was still restricted');
  /* …and high-risk is refused for it regardless. */
  assert.equal((await asJob({ action: 'delete', path: P(DIRS.docs, 'notes.txt') })).decision.reasonCode, 'NEEDS_USER');

  updatePolicy({ scheduled: { requireRule: true } }, canLoosen);
  assert.deepEqual([getPolicy().scheduled.requireRule, getPolicy().scheduled.ruleChoice], [true, 'made']);
  assert.equal((await asJob({ action: 'read', path: P(DIRS.docs, 'notes.txt') })).decision.reasonCode, 'RULE_NOT_ACTIVE');
});
