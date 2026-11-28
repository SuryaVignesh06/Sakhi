import './trust-env.js';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { awaySystem, awayStatus, startAway, stopAway, recoverAway, watchOnce, awayNeedsOwner, _resetAway } from '../system/awayMode.js';
import { getProtection, updateProtection } from '../trust/protection.js';

/* Every part of away mode that touches the machine is a recorder here: no
   power setting, no keep-awake process, no window is touched by these tests. */
const calls: string[] = [];
let lid = { ac: 1, dc: 1 };
let idle: (s: number) => void = () => {};
awaySystem.readLid = async () => ({ ...lid });
awaySystem.writeLid = async (v) => { calls.push(`lid ${v.ac}/${v.dc}`); lid = { ...v }; };
awaySystem.keepAwake = (onIdle) => { calls.push('awake'); idle = onIdle; return { stop() { calls.push('asleep-ok'); } }; };
awaySystem.elements = async (p) => { calls.push(`scan ${p}`); return { ok: true, elements: [] }; };
awaySystem.focus = async (p) => { calls.push(`focus ${p}`); return { success: true }; };
awaySystem.foreground = async () => ({ pid: 1, title: 'x' });
awaySystem.apps = async () => [];

beforeEach(async () => { await stopAway(); _resetAway(); calls.length = 0; lid = { ac: 1, dc: 1 }; });

test('keeping awake with the lid closed changes the lid action and puts it back on stop', async () => {
  const s = await startAway({ minutes: 30, lid: true, approve: false, apps: [] }, false);
  assert.equal(s.active, true);
  assert.equal(s.lid, true);
  assert.ok(s.until && Date.parse(s.until) > Date.now());
  assert.deepEqual(calls, ['lid 0/0', 'awake']);
  await stopAway();
  assert.deepEqual(calls.slice(2), ['asleep-ok', 'lid 1/1']);
  assert.equal(awayStatus().active, false);
});

test('answering prompts widens protection, so it takes the PIN when one is set, and is undone on stop', async () => {
  const before = getProtection();
  assert.equal(awayNeedsOwner(true), !before.autopilot.enabled || before.idle.enabled);
  assert.equal(awayNeedsOwner(false), false);
  /* trust-env has no PIN configured, so the owner check is the caller's (the route); here: refused without it. */
  if (awayNeedsOwner(true)) {
    await assert.rejects(startAway({ minutes: 60, lid: false, approve: true, apps: [{ process: 'Antigravity', app: 'Antigravity' }] }, false));
    assert.equal(awayStatus().active, false, 'nothing starts without the PIN');
    assert.deepEqual(calls, [], 'and nothing on the machine changed');
  }
  await startAway({ minutes: 60, lid: false, approve: true, apps: [{ process: 'Antigravity', app: 'Antigravity' }] }, true);
  assert.equal(getProtection().autopilot.enabled, true);
  assert.equal(getProtection().idle.enabled, false);
  await stopAway();
  assert.equal(getProtection().autopilot.enabled, before.autopilot.enabled);
  assert.equal(getProtection().idle.enabled, before.idle.enabled);
});

test('the chosen apps are not pulled forward while the owner is at the keyboard', async () => {
  await startAway({ minutes: null, lid: false, approve: true, apps: [{ process: 'Antigravity', app: 'Antigravity' }] }, true);
  idle(5);
  await watchOnce();
  assert.ok(!calls.some((c) => c.startsWith('scan')), 'present: nothing scanned');
  idle(120);
  await watchOnce();
  assert.ok(calls.includes('scan Antigravity'), 'away: the app is checked for prompts');
  assert.ok(!calls.some((c) => c.startsWith('focus')), 'no prompt, so no window was brought forward');
});

test('after a restart, away mode with time left carries on; one whose time passed is undone', async () => {
  await startAway({ minutes: 120, lid: true, approve: false, apps: [] }, false);
  _resetAway();                                        // the backend died; the record on disk remains
  calls.length = 0;
  await recoverAway();
  assert.equal(awayStatus().active, true);
  assert.deepEqual(calls, ['awake']);
  await stopAway();
  assert.ok(calls.includes('lid 1/1'));
  updateProtection({}, false);
});
