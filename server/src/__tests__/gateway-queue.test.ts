import './gateway-env.js';
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../db/client.js';
import { getAction, listActions } from '../remote/registry.js';
import { enqueue, confirmAction, getActionView, cancelAction, ActionRejected } from '../remote/queue.js';
import { queryAudit } from '../gateway/audit.js';
import { resetPolicyCache } from '../gateway/policy.js';
import { setKnownFolders } from '../gateway/gateway.js';

/* The cross-device action queue, through the gateway.

   SAFETY: the first thing this file does is replace the body of EVERY remote
   action with a recorder. These are the actions that type, click, lock and
   restart the machine; no test here may reach a real one, whatever the code
   under test decides. */

const ran: { action: string; params: any }[] = [];
for (const a of listActions()) {
  const def = getAction(a.name)!;
  def.run = async (params) => { ran.push({ action: a.name, params }); return { summary: `recorded ${a.name}` }; };
}

/* An in-memory stand-in for the three tables the queue touches. */
const devices = new Map<string, any>();
const actions = new Map<string, any>();
const HOST = 'host-desktop';

function install() {
  (db as any).raw = {
    workspace: { upsert: async () => ({}) },
    auditLog: { create: async () => ({}) },
    device: {
      findFirst: async () => devices.get(HOST),
      findUnique: async ({ where }: any) => devices.get(where.id) ?? null,
      update: async ({ where, data }: any) => Object.assign(devices.get(where.id), data),
      create: async ({ data }: any) => { devices.set(HOST, { id: HOST, ...data }); return devices.get(HOST); },
    },
    remoteAction: {
      create: async ({ data }: any) => {
        const row = { id: crypto.randomUUID(), createdAt: new Date(), updatedAt: new Date(), result: null, prompt: null, error: null, ...data };
        actions.set(row.id, row);
        return { ...row };
      },
      findUnique: async ({ where }: any) => { const r = actions.get(where.id); return r ? { ...r } : null; },
      updateMany: async ({ where, data }: any) => {
        const r = actions.get(where.id);
        if (!r || where.state?.notIn?.includes(r.state)) return { count: 0 };
        Object.assign(r, data, { updatedAt: new Date() });
        return { count: 1 };
      },
      update: async ({ where, data }: any) => Object.assign(actions.get(where.id), data, { updatedAt: new Date() }),
      count: async () => 0,
      findMany: async () => [],
    },
  };
}

const phone = (id: string, grants: Record<string, boolean>, extra: any = {}) =>
  devices.set(id, { id, name: `Phone ${id}`, kind: 'mobile', platform: 'Android', revokedAt: null, permissions: JSON.stringify(grants), ...extra });

async function settled(id: string, want: string[]): Promise<any> {
  for (let i = 0; i < 400; i++) {
    const v = await getActionView(id);
    if (v && want.includes(v.state)) return v;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`action never reached ${want.join('/')}: ${(await getActionView(id))?.state}`);
}

const lastAudit = (operation: string) => queryAudit({ limit: 500 }).entries.find((e) => e.operation === operation);

before(() => {
  install();
  resetPolicyCache();
  setKnownFolders({});
  devices.set(HOST, { id: HOST, name: 'This Desktop', kind: 'desktop', platform: 'Windows', revokedAt: null, permissions: '{}' });
});

beforeEach(() => {
  ran.length = 0;
  actions.clear();
});

test('a phone without the scope cannot queue the action at all', async () => {
  phone('p1', { clipboard: false, keyboard: true });
  await assert.rejects(
    enqueue({ action: 'clipboard.write', params: { text: 'hi' }, originDeviceId: 'p1', originDeviceName: 'Phone p1' }),
    (e) => e instanceof ActionRejected && e.reason === 'permission' && /clipboard/.test(e.message)
  );
  assert.equal(ran.length, 0);
  assert.equal(actions.size, 0);
  const logged = lastAudit('clipboard.write')!;
  assert.equal(logged.decision, 'DENY');
  assert.equal(logged.reasonCode, 'DEVICE_SCOPE_MISSING');
  assert.equal(logged.principal.kind, 'device');
});

test('a disconnected or unknown device is refused as unauthenticated', async () => {
  phone('gone', { clipboard: true }, { revokedAt: new Date() });
  await assert.rejects(enqueue({ action: 'clipboard.write', params: { text: 'hi' }, originDeviceId: 'gone' }), ActionRejected);
  await assert.rejects(enqueue({ action: 'clipboard.write', params: { text: 'hi' }, originDeviceId: 'never-paired' }), ActionRejected);
  assert.equal(ran.length, 0);
});

test('a permitted low-risk action runs once and is logged with its outcome', async () => {
  phone('p2', { clipboard: true });
  const view = await enqueue({ action: 'clipboard.write', params: { text: 'hello' }, originDeviceId: 'p2' });
  const done = await settled(view.id, ['completed', 'failed']);
  assert.equal(done.state, 'completed');
  assert.equal(ran.length, 1);
  const logged = lastAudit('clipboard.write')!;
  assert.equal(logged.decision, 'ALLOW');
  assert.equal(logged.state, 'SUCCEEDED');
  assert.equal(logged.principal.id, 'p2');
  assert.equal(logged.origin, 'remote-queue');
});

test('a high-risk action waits; the phone that asked cannot approve it, the desktop can', async () => {
  phone('p3', { keyboard: true });
  phone('p4', { keyboard: true });
  const view = await enqueue({ action: 'input.type', params: { text: 'typed remotely' }, originDeviceId: 'p3' });
  await settled(view.id, ['waiting_for_permission']);
  assert.equal(ran.length, 0, 'ran before confirmation');

  /* Another phone on the same workspace cannot see it, approve it or stop it. */
  assert.equal(await getActionView(view.id, { id: 'p4', kind: 'mobile' }), null);
  assert.equal(await confirmAction(view.id, true, { id: 'p4', kind: 'mobile' }), null);
  assert.equal(await cancelAction(view.id, { id: 'p4', kind: 'mobile' }), false);
  /* The phone that asked cannot approve its own request either. */
  await assert.rejects(confirmAction(view.id, true, { id: 'p3', kind: 'mobile' }), (e) => e instanceof ActionRejected);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(ran.length, 0);
  assert.equal((await getActionView(view.id))!.state, 'waiting_for_permission');

  /* The person at the computer can. */
  assert.ok(await confirmAction(view.id, true, { id: HOST, kind: 'desktop' }));
  await settled(view.id, ['completed']);
  assert.equal(ran.length, 1);
  assert.deepEqual(ran[0].params, { text: 'typed remotely' });

  /* Confirming again does nothing: the action is no longer waiting. */
  assert.equal(await confirmAction(view.id, true, { id: HOST, kind: 'desktop' }), null);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(ran.length, 1);
});

test('a phone\'s own "confirmed" is not consent, and a managing phone approves only with the owner\'s PIN', async () => {
  phone('p8', { keyboard: true });
  const forged = await enqueue({ action: 'input.type', params: { text: 'x' }, originDeviceId: 'p8', confirmed: true });
  assert.equal((await settled(forged.id, ['waiting_for_permission', 'completed'])).state, 'waiting_for_permission');
  assert.equal(ran.length, 0, 'a phone approved its own request by saying so');

  phone('p9', { keyboard: true, security: true });
  const view = await enqueue({ action: 'input.type', params: { text: 'with pin' }, originDeviceId: 'p9' });
  await settled(view.id, ['waiting_for_permission']);
  /* Allowed to manage security, but the PIN was not entered for this action. */
  await assert.rejects(confirmAction(view.id, true, { id: 'p9', kind: 'mobile' }, () => false), (e) => e instanceof ActionRejected && e.reason === 'owner');
  assert.equal(ran.length, 0);
  /* With the owner's PIN, for this action, it goes ahead — once. */
  assert.ok(await confirmAction(view.id, true, { id: 'p9', kind: 'mobile' }, () => true));
  await settled(view.id, ['completed']);
  assert.equal(ran.length, 1);
  /* And it oversees: it may see another phone's action, which the asker's peers may not. */
  assert.ok(await getActionView(forged.id, { id: 'p9', kind: 'mobile' }));
});

test('"confirmed" on a request that names no device is not consent', async () => {
  /* This is the shape of an action planned by a model: no origin device. */
  const view = await enqueue({ action: 'input.type', params: { text: 'x' }, confirmed: true });
  await settled(view.id, ['waiting_for_permission']);
  assert.equal(ran.length, 0);
  /* Declining ends it. */
  await confirmAction(view.id, false, { id: HOST, kind: 'desktop' });
  assert.equal((await getActionView(view.id))!.state, 'cancelled');
  assert.equal(ran.length, 0);
});

test('a scope switched off after queuing stops the action at execution time', async () => {
  phone('p5', { keyboard: true });
  const view = await enqueue({ action: 'input.type', params: { text: 'x' }, originDeviceId: 'p5' });
  await settled(view.id, ['waiting_for_permission']);

  /* The desktop revokes keyboard control while the card is waiting, then approves it. */
  devices.get('p5').permissions = JSON.stringify({ keyboard: false });
  await confirmAction(view.id, true, { id: HOST, kind: 'desktop' });
  const end = await settled(view.id, ['failed', 'completed']);
  assert.equal(end.state, 'failed');
  assert.match(end.error, /keyboard/);
  assert.equal(ran.length, 0);
});

test('a confirmation that arrives too late does not run the action', async () => {
  phone('p6', { keyboard: true });
  const view = await enqueue({ action: 'input.type', params: { text: 'x' }, originDeviceId: 'p6' });
  await settled(view.id, ['waiting_for_permission']);
  actions.get(view.id).updatedAt = new Date(Date.now() - 60 * 60_000);
  const result = await confirmAction(view.id, true, { id: 'p6', kind: 'mobile' });
  assert.equal(result?.state, 'cancelled');
  assert.match(String(result?.error), /in time/);
  assert.equal(ran.length, 0);
});

test('an unknown action name is rejected before anything is written', async () => {
  await assert.rejects(enqueue({ action: 'system.runShell', params: { cmd: 'calc' } }), (e) => e instanceof ActionRejected && e.reason === 'unknown');
  assert.equal(actions.size, 0);
});
