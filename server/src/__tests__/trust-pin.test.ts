import { TMP, PIN, OTHER_PIN, fakeSeal } from './trust-env.js';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  authStatus, checkPinShape, lockoutFor, PinRejected, removePin, setPin, verifyMessage, verifyPin,
  _expireLockout, _resetPinMemory,
} from '../trust/pin.js';
import {
  activeOwnerSession, issueProof, isLocked, lock, spendProof, trustStatus, unlock, _resetSessions,
} from '../trust/session.js';
import { readProtected, setTrustProtector, trustFile, writeProtected } from '../trust/vault.js';
import { admitDesktop, _resetSupervisor } from '../trust/supervisor.js';
import { updatePolicy } from '../gateway/policy.js';
import { canLoosen } from '../gateway/catalog.js';
import { resetAuditCache, verifyChain } from '../gateway/audit.js';

/* The owner's PIN: how it is stored, how guessing is throttled, and what a
   correct one is — and is not — worth. */

const SECURITY = path.join(TMP, 'security');
const VAULT = 'owner-auth.vault';

function wipe() {
  for (const f of [VAULT, 'owner-enrolled.vault', 'trust-state.json']) { try { fs.unlinkSync(trustFile(f)); } catch { /* not there */ } }
  setTrustProtector(fakeSeal);
  _resetPinMemory();
  _resetSessions();
  _resetSupervisor();
}

/** Every byte the security folder holds, as text, for "is it written anywhere?" checks. */
function everythingOnDisk(): string {
  let out = '';
  for (const f of fs.readdirSync(SECURITY)) {
    const p = path.join(SECURITY, f);
    if (fs.statSync(p).isFile()) out += fs.readFileSync(p).toString('latin1') + '\n' + fakeSeal(fs.readFileSync(p)).toString('latin1') + '\n';
  }
  return out;
}

beforeEach(wipe);

test('a PIN must be six digits or an eight-character passcode, and not an obvious one', () => {
  for (const bad of ['1234', '12345', '000000', '123456', '654321', 'abc', 'passcode', '', null, 4820, 'x'.repeat(200)]) {
    assert.throws(() => checkPinShape(bad), PinRejected);
  }
  assert.equal(checkPinShape(PIN).kind, 'pin');
  assert.equal(checkPinShape('blue-Heron-42').kind, 'passcode');
});

test('setting a PIN stores a salted hash, sealed — never the PIN', async () => {
  assert.equal(authStatus().configured, false);
  const out = await setPin(PIN, { firstTime: true });
  assert.equal(out.ok, true);
  assert.match((out as { recoveryCode?: string }).recoveryCode ?? '', /^[A-Z2-9]{4}(-[A-Z2-9]{4}){4}$/);

  const raw = fs.readFileSync(trustFile(VAULT));
  assert.equal(raw.includes(Buffer.from(PIN)), false, 'the PIN is in the sealed file');
  const opened = fakeSeal(raw.subarray('SAKHI-TRUST-1\n'.length)).toString('utf8');
  assert.equal(opened.includes(PIN), false, 'the PIN is inside the vault in the clear');
  const stored = JSON.parse(opened);
  assert.equal(typeof stored.pin.hash, 'string');
  assert.equal(typeof stored.pin.salt, 'string');
  assert.ok(stored.pin.N >= 16384, 'the work factor is too low');
  assert.equal(JSON.stringify(stored).includes((out as { recoveryCode: string }).recoveryCode), false, 'the recovery code is stored in the clear');

  const s = authStatus();
  assert.deepEqual([s.configured, s.storage, s.kind, s.hasRecovery], [true, 'ok', 'pin', true]);
});

test('two PINs that are the same do not produce the same stored hash', async () => {
  await setPin(PIN, { firstTime: true });
  const a = JSON.parse(fakeSeal(fs.readFileSync(trustFile(VAULT)).subarray(14)).toString('utf8')).pin;
  wipe();
  await setPin(PIN, { firstTime: true });
  const b = JSON.parse(fakeSeal(fs.readFileSync(trustFile(VAULT)).subarray(14)).toString('utf8')).pin;
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.hash, b.hash);
});

test('the right PIN verifies; a wrong one does not, and says nothing about how wrong', async () => {
  await setPin(PIN, { firstTime: true });
  assert.deepEqual(await verifyPin(PIN, 'test'), { ok: true, reason: 'ok' });

  const nearly = PIN.slice(0, -1) + (PIN.endsWith('9') ? '0' : '9');
  const far = '777123';
  const a = await verifyPin(nearly, 'test');
  const b = await verifyPin(far, 'test');
  assert.equal(a.ok, false);
  assert.equal(b.ok, false);
  assert.equal(verifyMessage(a), verifyMessage({ ok: false, reason: 'wrong' }));
  assert.equal(verifyMessage(a).includes(PIN), false);
  assert.doesNotMatch(verifyMessage(a), /digit|close|almost|length|first|last/i);
});

test('a failed verification changes nothing about trust', async () => {
  await setPin(PIN, { firstTime: true });
  lock();
  assert.equal(isLocked(), true);
  const r = await verifyPin(OTHER_PIN, 'unlock');
  assert.equal(r.ok, false);
  assert.equal(isLocked(), true, 'a wrong PIN unlocked Sakhi');
  assert.equal(activeOwnerSession(), null, 'a wrong PIN opened a session');
  assert.equal(unlock(undefined).ok, false);
  assert.equal(unlock('not-a-proof').ok, false);
  assert.equal(isLocked(), true);
});

test('repeated wrong PINs are delayed, then locked out — and the right PIN waits too', async () => {
  await setPin(PIN, { firstTime: true });
  assert.deepEqual([0, 1, 2].map(lockoutFor), [0, 0, 0]);
  assert.ok(lockoutFor(3) > 0 && lockoutFor(4) > lockoutFor(3) && lockoutFor(5) > lockoutFor(4) && lockoutFor(6) > lockoutFor(5));

  assert.equal((await verifyPin(OTHER_PIN)).reason, 'wrong');
  assert.equal((await verifyPin(OTHER_PIN)).reason, 'wrong');
  const third = await verifyPin(OTHER_PIN);
  assert.equal(third.reason, 'locked');
  assert.ok((third.retryAfterMs ?? 0) >= 29_000);

  /* The correct PIN is not even looked at while the wait is running. */
  const right = await verifyPin(PIN);
  assert.deepEqual([right.ok, right.reason], [false, 'locked']);
  assert.match(verifyMessage(right), /Too many attempts/);
  assert.ok(authStatus().retryAfterMs > 0);

  /* Serving the wait does not forgive the count: the next miss waits longer. */
  _expireLockout();
  const fourth = await verifyPin(OTHER_PIN);
  assert.equal(fourth.reason, 'locked');
  assert.ok((fourth.retryAfterMs ?? 0) > (third.retryAfterMs ?? 0));

  _expireLockout();
  assert.equal((await verifyPin(PIN)).ok, true);
  assert.equal(authStatus().failures, 0, 'a success did not clear the count');
});

test('parallel guesses are counted one at a time', async () => {
  await setPin(PIN, { firstTime: true });
  const results = await Promise.all(Array.from({ length: 6 }, () => verifyPin(OTHER_PIN)));
  assert.equal(results.filter((r) => r.reason === 'wrong').length, 2, 'more than two free misses were given out');
  assert.equal(results.filter((r) => r.reason === 'locked').length, 4);
});

test('a restart does not reset the attempt counter or the lockout', async () => {
  await setPin(PIN, { firstTime: true });
  for (let i = 0; i < 3; i++) await verifyPin(OTHER_PIN);
  _resetPinMemory();                       // what a restart forgets
  assert.equal(authStatus().failures, 3, 'the counter was only in memory');
  assert.equal((await verifyPin(PIN)).reason, 'locked');
});

test('a counter that cannot be written to disk still counts', async () => {
  await setPin(PIN, { firstTime: true });
  /* Reads keep working; every write now fails. */
  setTrustProtector((data, decrypt) => { if (!decrypt) throw new Error('disk full'); return fakeSeal(data); });
  assert.equal((await verifyPin(OTHER_PIN)).reason, 'wrong');
  assert.equal((await verifyPin(OTHER_PIN)).reason, 'wrong');
  assert.equal((await verifyPin(OTHER_PIN)).reason, 'locked', 'a failed write handed out unlimited guesses');
  assert.equal((await verifyPin(PIN)).reason, 'locked');
});

test('unreadable PIN storage is a failure to verify, never "no PIN set"', async () => {
  await setPin(PIN, { firstTime: true });
  fs.writeFileSync(trustFile(VAULT), 'SAKHI-TRUST-1\nnot what was written');
  const s = authStatus();
  assert.deepEqual([s.configured, s.storage], [true, 'unavailable']);
  assert.deepEqual(await verifyPin(PIN), { ok: false, reason: 'unavailable' });
  assert.equal(trustStatus().protection, true, 'corrupt storage read as unprotected');

  /* With Owner-only voice on, a spoken request is still held, not waved through as the owner's. */
  updatePolicy({ trust: { ownerOnlyVoice: true } }, canLoosen);
  try {
    const a = admitDesktop({ via: 'voice', message: 'read my notes aloud' });
    assert.equal(a.outcome, 'auth_required');
  } finally { updatePolicy({ trust: { ownerOnlyVoice: false } }, canLoosen); }

  /* And nothing can be set over the top of it without the old PIN. */
  const again = await setPin(OTHER_PIN, { firstTime: true });
  assert.equal(again.ok, false);
});

test('a truncated or hand-edited vault is rejected whole', async () => {
  await setPin(PIN, { firstTime: true });
  const good = JSON.parse(fakeSeal(fs.readFileSync(trustFile(VAULT)).subarray(14)).toString('utf8'));
  for (const bad of [{ ...good, pin: null }, { ...good, failures: -5 }, { ...good, v: 2 }, { v: 1 }, []]) {
    fs.writeFileSync(trustFile(VAULT), Buffer.concat([Buffer.from('SAKHI-TRUST-1\n'), fakeSeal(Buffer.from(JSON.stringify(bad)))]));
    assert.equal(authStatus().storage, 'unavailable', JSON.stringify(Object.keys(bad as object)));
    assert.equal((await verifyPin(PIN)).ok, false);
  }
});

test('changing the PIN needs the current one; a second "first time" is refused', async () => {
  await setPin(PIN, { firstTime: true });
  const sneak = await setPin(OTHER_PIN, { firstTime: true });
  assert.equal(sneak.ok, false, 'a PIN was replaced without knowing it');
  assert.equal((await verifyPin(PIN)).ok, true);

  const wrong = await setPin(OTHER_PIN, { currentPin: '555111' });
  assert.equal(wrong.ok, false);
  const right = await setPin(OTHER_PIN, { currentPin: PIN });
  assert.equal(right.ok, true);
  assert.equal((right as { recoveryCode?: string }).recoveryCode, undefined, 'a routine change should keep the recovery code');
  assert.equal((await verifyPin(PIN)).ok, false);
  _resetPinMemory(); _expireLockout();
  assert.equal((await verifyPin(OTHER_PIN)).ok, true);
});

test('the recovery code resets the PIN once, and is replaced when used', async () => {
  const first = await setPin(PIN, { firstTime: true }) as { ok: true; recoveryCode: string };
  const bad = await setPin(OTHER_PIN, { recoveryCode: 'AAAA-BBBB-CCCC-DDDD-EEEE' });
  assert.equal(bad.ok, false);

  const reset = await setPin(OTHER_PIN, { recoveryCode: first.recoveryCode.toLowerCase() }) as { ok: true; recoveryCode: string };
  assert.equal(reset.ok, true);
  assert.notEqual(reset.recoveryCode, first.recoveryCode);
  assert.equal((await verifyPin(OTHER_PIN)).ok, true);

  const replay = await setPin(PIN, { recoveryCode: first.recoveryCode });
  assert.equal(replay.ok, false, 'a used recovery code worked again');
});

test('removing the PIN needs the PIN', async () => {
  await setPin(PIN, { firstTime: true });
  assert.equal((await removePin(OTHER_PIN)).ok, false);
  assert.equal(authStatus().configured, true);
  assert.equal((await removePin(PIN)).ok, true);
  assert.equal(authStatus().configured, false);
});

test('a proof is for one purpose, one holder, one use, one minute', () => {
  const p = issueProof('guest.start');
  assert.equal(spendProof(p, 'unlock'), 'mismatch');
  assert.equal(spendProof(p, 'guest.start', 'some-phone'), 'mismatch');
  assert.equal(spendProof(p, 'guest.start'), 'ok');
  assert.equal(spendProof(p, 'guest.start'), 'used', 'a replayed proof was accepted');
  assert.equal(spendProof('made-up', 'guest.start'), 'unknown');
  assert.equal(spendProof(undefined, 'guest.start'), 'unknown');

  const real = Date.now;
  const q = issueProof('unlock');
  Date.now = () => real() + 61_000;
  try { assert.equal(spendProof(q, 'unlock'), 'expired'); } finally { Date.now = real; }
});

test('locking ends the owner session and unlocking takes a proof minted for it', async () => {
  await setPin(PIN, { firstTime: true });
  assert.equal(lock().ok, true);
  assert.equal(trustStatus().state, 'LOCKED');
  assert.equal(unlock(issueProof('guest.start')).ok, false, 'a proof for something else unlocked Sakhi');
  assert.equal(isLocked(), true);
  assert.equal(unlock(issueProof('unlock')).ok, true);
  assert.equal(isLocked(), false);
  assert.equal(trustStatus().state, 'OWNER_SESSION');
  /* With no session, and Owner-only voice not switched on: a PIN is set, voices are not checked. */
  _resetSessions();
  assert.equal(trustStatus().state, 'PIN_SET');
});

test('a lock survives a restart, and an unreadable lock file reads as locked', async () => {
  await setPin(PIN, { firstTime: true });
  lock();
  _resetSessions();
  assert.equal(isLocked(), true);
  fs.writeFileSync(trustFile('trust-state.json'), '{"locked": fal');
  assert.equal(isLocked(), true, 'a damaged lock file read as unlocked');
});

test('a lock needs a PIN to exist', () => {
  assert.equal(lock().ok, false);
  assert.equal(isLocked(), false);
});

test('neither the PIN nor the recovery code is written anywhere in the security folder', async () => {
  const out = await setPin(PIN, { firstTime: true }) as { ok: true; recoveryCode: string };
  await verifyPin(PIN, 'unlock');
  await verifyPin(OTHER_PIN, 'unlock');
  await setPin(OTHER_PIN, { currentPin: PIN });
  lock(); unlock(issueProof('unlock'));
  const disk = everythingOnDisk();
  assert.equal(disk.includes(PIN), false, 'the PIN appears in a file in the security folder');
  assert.equal(disk.includes(OTHER_PIN), false, 'the second PIN appears in a file in the security folder');
  assert.equal(disk.includes(out.recoveryCode), false, 'the recovery code appears in a file');
  assert.equal(disk.includes(out.recoveryCode.replace(/-/g, '')), false, 'the recovery code appears in a file');
  /* What IS there: that verification happened, and how it went. */
  assert.match(disk, /auth\.verify/);
  assert.match(disk, /Owner verification failed/);
  resetAuditCache();
  assert.equal(verifyChain().ok, true, 'the trust events broke the audit chain');
});

test('on Windows the vault really is sealed with DPAPI and opens again', { skip: process.platform !== 'win32' }, () => {
  setTrustProtector(null);
  try {
    const marker = 'synthetic-fixture-value-7731';
    writeProtected('dpapi-probe.vault', { marker });
    const raw = fs.readFileSync(trustFile('dpapi-probe.vault'));
    assert.equal(raw.includes(Buffer.from(marker)), false, 'DPAPI output contains the plaintext');
    assert.equal(raw.subarray(0, 14).toString(), 'SAKHI-TRUST-1\n');
    /* Read from a cold cache: a second process, in effect. */
    setTrustProtector(null);
    const back = readProtected('dpapi-probe.vault', (v): v is { marker: string } => typeof (v as { marker?: unknown })?.marker === 'string');
    assert.deepEqual(back, { state: 'ok', value: { marker } });
  } finally {
    try { fs.unlinkSync(trustFile('dpapi-probe.vault')); } catch { /* fine */ }
    setTrustProtector(fakeSeal);
  }
});
