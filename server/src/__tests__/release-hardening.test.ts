import { DIRS, PIN, OTHER_PIN } from './trust-env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';
import { setKnownFolders } from '../gateway/gateway.js';
import { resetPolicyCache } from '../gateway/policy.js';
import { setDeviceLookup } from '../gateway/principal.js';
import { queryAudit } from '../gateway/audit.js';
import { answerPermission, listPending, setAutonomy } from '../tools/permissions.js';
import { tools } from '../tools/registry.js';
import { authStatus, setPin, verifyPin } from '../trust/pin.js';
import { isLocked, lock } from '../trust/session.js';
import { admitDesktop } from '../trust/supervisor.js';
import { trustFile } from '../trust/vault.js';
import { guardedFetch, isBlockedAddress, DestinationBlocked, _treatAsPublicForTest } from '../security/netGuard.js';
import { applyScreenInput, screenInputDriver } from '../remote/screenInput.js';
import { setScreenInspector, type Inspected } from '../remote/inspect.js';
import { monitorDeps, monitorSystem, screenMonitor, startScreenMonitor } from '../remote/monitor.js';
import { recordActivity } from '../events/activityAudit.js';
import { makeEvent } from '../events/protocol.js';
import { resetTrust, sleep } from './trust-helpers.js';
import { fakeHandle } from './helpers.js';

/* Release blockers: owner auth state, risky phone taps, research reaching
   this machine, monitor log volume. Temp storage, local fixture servers and
   recorders only — no real input, no real network beyond 127.0.0.x. */

const devices = new Map<string, any>();
before(() => {
  setKnownFolders({ Documents: DIRS.docs });
  resetPolicyCache();
  setDeviceLookup(async (id) => devices.get(id) ?? null);
});
beforeEach(() => { resetTrust(); setAutonomy('assisted'); for (const p of listPending()) answerPermission(p.id, false); });

/* ─── 1. OWNER AUTH STATE ─────────────────────────────────────────── */

test('deleting the PIN record does not unprotect or unlock Sakhi', async () => {
  const first = await setPin(PIN, { firstTime: true });
  assert.equal(first.ok, true);
  fs.unlinkSync(trustFile('owner-auth.vault'));
  assert.equal(authStatus().configured, true);
  assert.equal(authStatus().storage, 'unavailable');
  assert.equal(isLocked(), true, 'deleting the vault unlocked Sakhi');
  assert.notEqual(admitDesktop({ via: 'keyboard', message: 'hi' }).outcome, 'route');
  assert.equal((await verifyPin(PIN, 'unlock')).ok, false);
  /* Not a fresh install: a "first" PIN is refused. */
  assert.equal((await setPin(OTHER_PIN, { firstTime: true })).ok, false);
});

test('a missing or damaged PIN record is recovered only with the recovery code', async () => {
  const first = await setPin(PIN, { firstTime: true });
  assert.ok(first.ok && first.recoveryCode);
  fs.writeFileSync(trustFile('owner-auth.vault'), 'damaged');
  assert.equal(isLocked(), true);
  const wrong = await setPin(OTHER_PIN, { recoveryCode: 'AAAA-BBBB-CCCC-DDDD-EEEE' });
  assert.equal(wrong.ok, false);
  fs.unlinkSync(trustFile('owner-auth.vault'));
  const right = await setPin(OTHER_PIN, { recoveryCode: (first as { recoveryCode: string }).recoveryCode });
  assert.equal(right.ok, true, 'the recovery code did not re-enroll');
  assert.equal(authStatus().storage, 'ok');
  assert.equal((await verifyPin(OTHER_PIN, 'unlock')).ok, true);
  assert.equal((await verifyPin(PIN, 'unlock')).ok, false, 'the old PIN still works');
});

test('a lock with its PIN record deleted stays locked; a genuinely new install is still set up normally', async () => {
  assert.equal(authStatus().storage, 'none');
  assert.equal((await setPin(PIN, { firstTime: true })).ok, true);
  lock();
  fs.unlinkSync(trustFile('owner-auth.vault'));
  fs.unlinkSync(trustFile('owner-enrolled.vault'));
  assert.equal(isLocked(), true, 'the lock state file alone must keep it locked');
});

/* ─── 2. RISKY PHONE TAPS ─────────────────────────────────────────── */

const pressed: string[] = [];
for (const name of Object.keys(screenInputDriver) as (keyof typeof screenInputDriver)[]) {
  (screenInputDriver as Record<string, unknown>)[name] = async (...args: unknown[]) => { pressed.push(`${name}(${args.join(',')})`); };
}
let screen: Inspected[] = [];
setScreenInspector(async () => screen.shift() ?? null);
const control = (name: string, context: string, extra: Partial<Inspected> = {}): Inspected =>
  ({ name, type: 'Button', window: 'Explorer', process: 'explorer', modal: true, context, ...extra });
const presses = () => pressed.filter((p) => /^click|^clickHere|^mouseButton\(left,true|^pressCombo/.test(p));
const tap = (id = 'ph1') => applyScreenInput([{ type: 'click', x: 0.5, y: 0.5 }], { deviceId: id });
const phone = (id: string, grants: Record<string, boolean> = { remote: true }) => devices.set(id, { id, name: `Phone ${id}`, revokedAt: null, permissions: JSON.stringify(grants) });
async function card(): Promise<{ id: string }> {
  for (let i = 0; i < 300; i++) { const c = listPending().find((p) => p.tool === 'desktop'); if (c) return c; await sleep(5); }
  throw new Error('no approval card for the tap');
}

test('an ordinary tap is pressed at once and is not logged as a decision', async () => {
  phone('ph1'); pressed.length = 0;
  screen = [control('Next', 'Setup wizard. Choose the folder for your photos. Next Back', { process: 'photos' })];
  const before = queryAudit({ limit: 500 }).entries.length;
  assert.equal(await tap(), true);
  assert.equal(presses().length, 1);
  assert.equal(queryAudit({ limit: 500 }).entries.length, before);
});

test('a risky tap (Delete) waits for approval, is not pressed when denied, and is pressed once when approved', async () => {
  phone('ph1'); pressed.length = 0;
  const del = control('Delete', 'Delete file? Are you sure you want to permanently delete report.docx? Delete Cancel');
  screen = [del];
  const denied = tap();
  answerPermission((await card()).id, false);
  assert.equal(await denied, false);
  assert.equal(presses().length, 0, 'a denied Delete was pressed');

  screen = [del, del];
  const approved = tap();
  const c = await card();
  assert.equal(presses().length, 0, 'pressed before approval');
  assert.equal(answerPermission(c.id, true).ok, true);
  await approved;
  assert.equal(presses().length, 1);
  const rec = queryAudit({ limit: 50 }).entries.find((e) => e.operation === 'screen.approve.destroy');
  assert.equal(rec?.origin, 'remote-input');
  assert.equal(rec?.principal.kind, 'device');
});

test('the phone that tapped cannot approve its own high-risk tap', async () => {
  phone('ph1'); pressed.length = 0;
  screen = [control('Install', 'Setup - Driver Tool. Ready to install on your computer.', { process: 'setup' })];
  const pending = tap();
  const c = await card();
  const self = answerPermission(c.id, true, false, undefined, { via: 'device', deviceId: 'ph1' });
  assert.equal(self.ok, false);
  answerPermission(c.id, false);
  await pending;
  assert.equal(presses().length, 0);
});

test('a tap whose control changed while it waited is not pressed; Sakhi\'s own window is refused', async () => {
  phone('ph1'); pressed.length = 0;
  screen = [control('Allow', 'Allow this app to access your files?'), control('Allow always', 'Allow this app to access everything?')];
  const pending = tap();
  answerPermission((await card()).id, true);
  assert.equal(await pending, false);
  assert.equal(presses().length, 0, 'a changed target was pressed');

  screen = [control('Allow once', 'Approve this action', { process: 'Sakhi', window: 'Sakhi' })];
  assert.equal(await tap(), false);
  assert.equal(presses().length, 0, 'the phone pressed an approval on Sakhi\'s own screen');
  assert.equal(listPending().length, 0);
});

test('Enter on a focused risky button is judged like a tap; while locked a risky tap is refused', async () => {
  phone('ph1'); pressed.length = 0;
  screen = [control('Run', 'Windows protected your PC. Run anyway?', { process: 'smartscreen' })];
  const pending = applyScreenInput([{ type: 'key', key: 'enter' }], { deviceId: 'ph1' });
  answerPermission((await card()).id, false);
  assert.equal(await pending, false);
  assert.equal(presses().length, 0);

  assert.equal((await setPin(PIN, { firstTime: true })).ok, true);
  lock();
  screen = [control('Delete', 'Delete file? report.docx Delete Cancel')];
  assert.equal(await tap(), false);
  assert.equal(listPending().length, 0);
  assert.equal(presses().length, 0);
});

/* ─── 3. RESEARCH NEVER REACHES THIS MACHINE ──────────────────────── */

let local: http.Server, hop: http.Server; let localPort = 0, hopPort = 0; const reached: string[] = [];
before(async () => {
  local = http.createServer((req, res) => { reached.push(req.url ?? ''); res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html><title>x</title>LOCAL-ONLY-FIXTURE</html>'); }).listen(0, '127.0.0.1');
  await new Promise((r) => local.once('listening', r)); localPort = (local.address() as AddressInfo).port;
  hop = http.createServer((_req, res) => { res.writeHead(302, { Location: `http://127.0.0.1:${localPort}/via-redirect` }); res.end(); }).listen(0, '127.0.0.2');
  await new Promise((r) => hop.once('listening', r)); hopPort = (hop.address() as AddressInfo).port;
});
after(() => { local.close(); hop.close(); setTimeout(() => process.exit(process.exitCode ?? 0), 300).unref(); });

test('loopback, private, link-local and mapped addresses are blocked in every spelling', () => {
  for (const a of ['127.0.0.1', '127.9.9.9', '10.1.2.3', '192.168.1.1', '172.20.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:c0a8:101', '[::1]']) assert.equal(isBlockedAddress(a), true, a);
  for (const a of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(isBlockedAddress(a), false, a);
});

test('the research tool cannot read a local service by address, by name, or through a redirect', async () => {
  for (const url of [`http://127.0.0.1:${localPort}/`, `http://localhost.:${localPort}/`, `http://localhost:${localPort}/`, `http://[::ffff:127.0.0.1]:${localPort}/`]) {
    await assert.rejects(guardedFetch(url), (e) => e instanceof DestinationBlocked, url);
    const out = await tools.invoke('research', { action: 'read', url }, fakeHandle());
    assert.equal(out.includes('LOCAL-ONLY-FIXTURE'), false, `research read ${url}`);
  }
  /* A "public" server (127.0.0.2, for this test only) that redirects to a local service. */
  _treatAsPublicForTest('127.0.0.2');
  try {
    await assert.rejects(guardedFetch(`http://127.0.0.2:${hopPort}/go`), (e) => e instanceof DestinationBlocked);
  } finally { _treatAsPublicForTest(null); }
  assert.deepEqual(reached, [], 'a local service was reached');
});

/* ─── 4. MONITOR LOG VOLUME ───────────────────────────────────────── */

test('ten observations write one minute-window decision, not ninety records; a lock stops them', async () => {
  const frame = (await sharp({ create: { width: 64, height: 36, channels: 3, background: '#123456' } }).jpeg().toBuffer()).toString('base64');
  monitorSystem.inspect = async () => ({ activeWindow: { title: 'Notes', process: 'notepad', pid: 4242 }, openWindows: [] });
  monitorSystem.frame = async () => ({ b64: frame } as never);
  monitorSystem.elements = async () => ({ ok: true, elements: [{ name: 'Save', type: 'Button' }] });
  startScreenMonitor();
  screenMonitor.stop();                                   // the loop's own timer is not wanted here
  await sleep(600);                                       // let its first, already-started tick settle
  const before = queryAudit({ limit: 500, tool: 'desktop' }).total;
  for (let i = 0; i < 10; i++) await monitorDeps.observe(new AbortController().signal);
  const added = queryAudit({ limit: 500, tool: 'desktop' }).total - before;
  assert.ok(added <= 1, `ten observations wrote ${added} decision entries`);

  assert.equal((await setPin(PIN, { firstTime: true })).ok, true);
  lock();
  await assert.rejects(monitorDeps.observe(new AbortController().signal));
});

test('app lifecycle diagnostics are kept apart from the security record', () => {
  recordActivity(makeEvent('tool.started', { tool: 'browser', title: 'Browser' } as never, 'main'));
  recordActivity(makeEvent('voice.state', { state: 'listening' } as never, 'main'));
  const security = queryAudit({ limit: 500, category: 'security' }).entries;
  const activity = queryAudit({ limit: 500, category: 'activity' }).entries;
  assert.equal(security.some((e) => e.tool === 'activity'), false);
  assert.ok(activity.some((e) => e.operation === 'tool.started'));
  assert.equal(activity.some((e) => e.operation === 'voice.state'), false, 'voice state changes are not security records');
});
