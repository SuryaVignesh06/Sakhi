import { DIRS, PIN } from './trust-env.js';
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setKnownFolders } from '../gateway/gateway.js';
import { resetPolicyCache } from '../gateway/policy.js';
import { queryAudit } from '../gateway/audit.js';
import { answerPermission, listPending, setAutonomy } from '../tools/permissions.js';
import { tools } from '../tools/registry.js';
import { setPin } from '../trust/pin.js';
import { issueProof, isLocked, lock, unlock } from '../trust/session.js';
import { admitDesktop, supervised } from '../trust/supervisor.js';
import type { RequestContext } from '../trust/context.js';
import { DEFAULT_PROTECTION, getProtection, updateProtection, ProtectionRejected, IDLE_MINUTES } from '../trust/protection.js';
import { forgetPausedMedia, lockMediaSystem, pausedByLock, pauseMediaForLock, resumeMediaAfterUnlock } from '../trust/lockMedia.js';
import { laptopSystem } from '../tools/laptopFeatures.js';
import { fakeHandle } from './helpers.js';
import { card, parse, resetTrust, sleep, spy } from './trust-helpers.js';

/* Idle protection, end to end where it can be, with every clock and every
   system call replaced: no real idle wait, no real lock, no real media key,
   no real brightness or power change. */

const require = createRequire(import.meta.url);
const { createIdleTracker, shouldGuard } = require('../../../electron/idleGuard.cjs') as {
  createIdleTracker: (o: { timeoutMs?: number; now?: () => number }) => {
    setTimeoutMs(ms: number): void; agentActing(on: boolean): void; observe(osIdleSeconds: number): { idleMs: number; expired: boolean }; reset(): void;
  };
  shouldGuard: (o: { enabled: boolean; locked: boolean; pinConfigured: boolean }) => boolean;
};

const owner = (): RequestContext => (admitDesktop({ via: 'keyboard', message: 'sort out my notes' }) as { context: RequestContext }).context;
const NOTES = () => path.join(DIRS.docs, 'notes.txt');

before(() => { setKnownFolders({ Documents: DIRS.docs }); resetPolicyCache(); });
beforeEach(() => { resetTrust(); forgetPausedMedia(); setAutonomy('assisted'); for (const p of listPending()) answerPermission(p.id, false); });

/* ─── THE IDLE CLOCK ─────────────────────────────────────────────────── */

/** A clock that only moves when told, and an OS idle counter driven by it. */
function world(minutes: number) {
  let t = 1_000_000;
  let lastInput = t;
  const tracker = createIdleTracker({ timeoutMs: minutes * 60_000, now: () => t });
  return {
    tracker,
    pass: (ms: number) => { t += ms; },
    human: () => { lastInput = t; },
    look: () => tracker.observe((t - lastInput) / 1000),
  };
}

test('each idle timeout fires at its minute, not before', () => {
  for (const m of IDLE_MINUTES.filter((x) => x > 0)) {
    const w = world(m);
    w.pass(m * 60_000 - 2_000);
    assert.equal(w.look().expired, false, `${m} min: locked early`);
    w.pass(2_000);
    assert.equal(w.look().expired, true, `${m} min: did not lock`);
  }
  /* "Never" never fires. */
  const never = world(0);
  never.pass(24 * 3600_000);
  assert.equal(never.look().expired, false);
});

test('a key press or mouse move starts the count again', () => {
  const w = world(1);
  w.pass(50_000); w.look();
  w.human();
  w.pass(50_000);
  assert.equal(w.look().expired, false, 'input 50 s ago did not count');
  w.pass(11_000);
  assert.equal(w.look().expired, true);
});

test('Sakhi\'s own clicks and typing do not keep the computer unlocked', () => {
  const w = world(1);
  w.pass(30_000); w.look();
  /* A screen task acts for 40 seconds, sending input as it goes. */
  w.tracker.agentActing(true);
  for (let i = 0; i < 8; i++) { w.pass(5_000); w.human(); w.look(); }
  w.tracker.agentActing(false);
  w.pass(1_000);
  assert.equal(w.look().expired, true, 'agent input was counted as the person');
});

test('background polling, replies and timers are not input: with no input, the clock only runs', () => {
  const w = world(2);
  /* Every two seconds the shell looks (as the backend answers, models reply…). */
  for (let i = 0; i < 59; i++) { w.pass(2_000); assert.equal(w.look().expired, false, `expired at ${i * 2} s`); }
  w.pass(2_000);
  assert.equal(w.look().expired, true);
});

test('after a lock or unlock the count restarts', () => {
  const w = world(1);
  w.pass(59_000); w.look();
  w.tracker.reset();
  w.pass(30_000);
  assert.equal(w.look().expired, false);
});

test('the guard is up exactly while Sakhi is locked with idle protection on and a PIN set', () => {
  assert.equal(shouldGuard({ enabled: true, locked: true, pinConfigured: true }), true);
  assert.equal(shouldGuard({ enabled: true, locked: false, pinConfigured: true }), false);
  assert.equal(shouldGuard({ enabled: false, locked: true, pinConfigured: true }), false);
  assert.equal(shouldGuard({ enabled: true, locked: true, pinConfigured: false }), false, 'a guard nobody can open');
});

/* ─── WHO MAY CHANGE IT ──────────────────────────────────────────────── */

test('defaults: idle protection on at five minutes in Screen Guard mode, media paused, autopilot off, no temporary grants', () => {
  const p = getProtection();
  assert.deepEqual(p, DEFAULT_PROTECTION);
  assert.equal(p.idle.enabled, true);
  assert.equal(p.idle.minutes, 5);
  assert.equal(p.idle.mode, 'guard');
  assert.equal(p.autopilot.enabled, false);
  assert.equal(p.admin.allowTemporaryGrant, false);
});

test('tightening needs nothing; loosening needs the owner', () => {
  /* Shorter, stricter, more alerts: anyone at the computer. */
  assert.equal(updateProtection({ idle: { minutes: 1, mode: 'strict' } }, false).protection.idle.minutes, 1);
  for (const patch of [
    { idle: { enabled: false } }, { idle: { minutes: 30 } }, { idle: { minutes: 0 } }, { idle: { mode: 'guard' as const } },
    { autopilot: { enabled: true } }, { admin: { phone: '+15555550100' } }, { admin: { alerts: false } },
    { admin: { allowTemporaryGrant: true } }, { admin: { provider: 'webhook' as const } },
  ]) {
    assert.throws(() => updateProtection(patch, false), (e: unknown) => e instanceof ProtectionRejected && e.code === 'owner', JSON.stringify(patch));
  }
  assert.equal(getProtection().idle.minutes, 1, 'a refused change was written anyway');
  assert.equal(updateProtection({ idle: { minutes: 30 } }, true).protection.idle.minutes, 30);
  assert.throws(() => updateProtection({ idle: { minutes: 7 } }, true), ProtectionRejected, 'an unlisted timeout was accepted');
});

/* ─── LOCKED WHILE WORK IS RUNNING ──────────────────────────────────── */

test('locked mid-task: the work keeps reading, but nothing that changes or controls anything runs', async () => {
  assert.equal((await setPin(PIN, { firstTime: true })).ok, true);
  const fsCalls = spy('filesystem');
  const deskCalls = spy('desktop');
  const ctx = owner();
  const h = fakeHandle();
  await supervised(h, ctx, 'x', async () => {
    assert.equal(lock().ok, true);
    const read = parse(await tools.invoke('filesystem', { action: 'read', path: NOTES() }, h));
    assert.equal(read.success, true, 'a read in work already running was stopped by the lock');
    const write = parse(await tools.invoke('filesystem', { action: 'write', path: path.join(DIRS.docs, 'locked.txt'), content: 'x' }, h));
    assert.equal(write.denied, true, 'a write ran on a locked Sakhi');
    const typed = parse(await tools.invoke('desktop', { action: 'type_into', text: 'hello' }, h));
    assert.equal(typed.denied, true, 'typing ran on a locked Sakhi');
  });
  assert.equal(fsCalls.length, 1);
  assert.equal(deskCalls.length, 0);
  const refused = queryAudit({ limit: 50 }).entries.filter((e) => e.ruleId === 'lock.background-only');
  assert.equal(refused.length, 2);
});

test('unlocked again, work the lock interrupted asks before it changes anything', async () => {
  assert.equal((await setPin(PIN, { firstTime: true })).ok, true);
  const fsCalls = spy('filesystem');
  const ctx = owner();
  const h = fakeHandle();
  await supervised(h, ctx, 'x', async () => {
    assert.equal(lock().ok, true);
    assert.equal(unlock(issueProof('unlock')).ok, true);
    assert.equal(parse(await tools.invoke('filesystem', { action: 'read', path: NOTES() }, h)).success, true);
    const pending = tools.invoke('filesystem', { action: 'write', path: path.join(DIRS.docs, 'after.txt'), content: 'x' }, h);
    const c = await card('filesystem');
    answerPermission(c.id, false);
    assert.equal(parse(await pending).denied, true);
  });
  assert.equal(fsCalls.length, 1, 'the interrupted write ran without a fresh yes');
  /* Asked because of the lock, said so, and declined by the owner. */
  const asked = queryAudit({ limit: 50 }).entries.find((e) => e.timeline.some((s) => /interrupted when Sakhi locked/.test(s.message)));
  assert.ok(asked, 'the card did not say the lock interrupted it');
  assert.equal(asked!.decidedBy, 'USER_DENIED');
});

test('a request that arrives while locked is not run at all', async () => {
  assert.equal((await setPin(PIN, { firstTime: true })).ok, true);
  lock();
  assert.equal(isLocked(), true);
  const r = admitDesktop({ via: 'keyboard', message: 'delete my downloads' });
  assert.notEqual((r as { outcome?: string }).outcome, 'admitted');
});

/* ─── MEDIA ──────────────────────────────────────────────────────────── */

function fakePlayer(app = 'Spotify') {
  const ops: string[] = [];
  let state = 'Playing';
  const real = { ...lockMediaSystem };
  lockMediaSystem.available = () => true;
  lockMediaSystem.nowPlaying = async () => ({ active: true, app, title: 'A song', artist: 'Someone', status: state, sessionId: 's1' } as never);
  lockMediaSystem.control = async (op: string) => { ops.push(op); state = op === 'pause' ? 'Paused' : op === 'play' ? 'Playing' : state; return true; };
  return { ops, restore: () => Object.assign(lockMediaSystem, real), get state() { return state; } };
}

test('locking pauses what is playing, through the media session, and confirms it', async () => {
  assert.equal((await setPin(PIN, { firstTime: true })).ok, true);
  const p = fakePlayer();
  try {
    lock();
    for (let i = 0; i < 50 && !pausedByLock().length; i++) await sleep(10);
    assert.deepEqual(p.ops, ['pause']);
    assert.equal(p.state, 'Paused');
    assert.equal(pausedByLock()[0]?.app, 'Spotify');
  } finally { p.restore(); }
});

test('unlocking never resumes by itself; resuming is a choice, and only once unlocked', async () => {
  assert.equal((await setPin(PIN, { firstTime: true })).ok, true);
  const p = fakePlayer('Chrome');
  try {
    lock();
    for (let i = 0; i < 50 && !pausedByLock().length; i++) await sleep(10);
    assert.equal(await resumeMediaAfterUnlock(), false, 'resumed while still locked');
    assert.equal(unlock(issueProof('unlock')).ok, true);
    await sleep(50);
    assert.deepEqual(p.ops, ['pause'], 'unlocking resumed playback by itself');
    assert.equal(await resumeMediaAfterUnlock(), true);
    assert.deepEqual(p.ops, ['pause', 'play']);
    assert.equal(await resumeMediaAfterUnlock(), false, 'resumed twice');
  } finally { p.restore(); }
});

test('nothing playing, or pausing switched off: nothing is touched', async () => {
  assert.equal((await setPin(PIN, { firstTime: true })).ok, true);
  const p = fakePlayer();
  try {
    lockMediaSystem.nowPlaying = async () => ({ active: false } as never);
    assert.equal((await pauseMediaForLock()).reason, 'nothing-playing');
    updateProtection({ media: { pauseOnLock: false } }, true);
    lockMediaSystem.nowPlaying = async () => ({ active: true, app: 'Spotify', status: 'Playing', sessionId: 's1' } as never);
    assert.equal((await pauseMediaForLock()).reason, 'off');
    assert.deepEqual(p.ops, []);
  } finally { p.restore(); }
});

test('test runs cannot reach real playback, brightness or power settings', () => {
  assert.equal(process.env.SAKHI_MEDIA_CONTROL, 'off');
  assert.equal(lockMediaSystem.available(), false);
  /* The laptop fixes are reached only through this seam, which the laptop
     tests replace with recorders; here it is the real one and is not called. */
  assert.equal(typeof laptopSystem.setBrightness, 'function');
  assert.equal(typeof laptopSystem.setPowerMode, 'function');
});
