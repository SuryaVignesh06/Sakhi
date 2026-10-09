import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quickClassify } from '../intents/workspaceIntent.js';
import { requestPermission, answerPermission, clearSessionGrants, listPending } from '../tools/permissions.js';
import { confirm, collect } from '../devices/pairing.js';
import { db } from '../db/client.js';

test('mobile app list creates four separate desktop launches without a model', () => {
  for (const sentence of [
    'open VS Code, Spotify, WhatsApp, and Chrome',
    'open VS Code, Spotify, WhatsApp and Chrome all at once',
    'please launch vscode and spotify together',
  ]) {
    const plan = quickClassify(sentence);
    assert.ok(plan);
    const expected = sentence.includes('please') ? ['vscode', 'spotify'] : ['vs code', 'spotify', 'whatsapp', 'chrome'];
    assert.deepEqual(plan.steps.map(step => step.fields.application), expected);
    assert.ok(plan.steps.every(step => step.fields.action === 'system.openApplication'));
  }
});

test('compound workflows and an ordinary single app keep their existing routing', () => {
  assert.equal(quickClassify('open chrome')?.steps[0].fields.application, 'chrome');
  assert.notEqual(quickClassify('open notepad and type hello')?.steps[0].fields.action, 'system.openApplication');
});

test('one phone cannot answer another phones permission prompt', async () => {
  clearSessionGrants();
  const signal = new AbortController();
  const waiting = requestPermission('desktop', 'Open an app', signal.signal, 'mobile:phone-a:turn-a');
  const ask = listPending().find(item => item.tool === 'desktop');
  assert.ok(ask);
  assert.equal(answerPermission(ask.id, true, false, 'mobile:phone-b:turn-b').ok, false);
  assert.equal(answerPermission(ask.id, false, false, 'mobile:phone-a:turn-a').ok, true);
  assert.equal((await waiting).granted, false);
});

test('simultaneous pairing confirmations mint once and collection is single use', async t => {
  const row: any = { id: 'pair-test', code: '123456', state: 'claimed', expiresAt: new Date(Date.now()+300000), claimName: 'Phone', claimKind: 'mobile', claimPlatform: 'Android', hostConfirmed: false, clientConfirmed: false, deviceId: null, issuedToken: null };
  let minted = 0;
  const original = db.raw;
  t.after(() => { db.raw = original; });
  db.raw = { pairingSession: { findUnique: async () => {
    const copy = { ...row }; await new Promise(resolve => setTimeout(resolve, 5)); return copy;
  }, update: async ({ data }: any) => { Object.assign(row, data); return { ...row }; },
  updateMany: async ({ where, data }: any) => {
    if (where.issuedToken !== row.issuedToken || where.state !== row.state) return { count: 0 };
    Object.assign(row, data); return { count: 1 };
  } }, device: { create: async ({ data }: any) => { minted++; return { ...data, id: 'phone-test' }; } },
  auditLog: { create: async () => ({}) } } as any;
  await Promise.all([confirm(row.id, 'host', { remote: true }), confirm(row.id, 'client'), confirm(row.id, 'client')]);
  assert.equal(row.hostConfirmed, true); assert.equal(row.clientConfirmed, true); assert.equal(minted, 1);
  const results = await Promise.all([collect(row.id), collect(row.id)]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(row.issuedToken, null);
  await confirm(row.id, 'host');
  assert.equal(minted, 1, 'a completed session cannot mint another device');
});
