import { DIRS, PIN } from './trust-env.js';
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { guard, setKnownFolders } from '../gateway/gateway.js';
import { updatePolicy, resetPolicyCache } from '../gateway/policy.js';
import { canLoosen } from '../gateway/catalog.js';
import { securityDir } from '../gateway/context.js';
import { answerPermission, clearSessionGrants, setAutonomy } from '../tools/permissions.js';
import { setPin } from '../trust/pin.js';
import { issueProof, trustStatus } from '../trust/session.js';
import { admitDesktop } from '../trust/supervisor.js';
import type { RequestContext } from '../trust/context.js';
import {
  addEnrollmentSample, beginEnrollment, claimUtterance, cosine, deleteVoiceProfile, finishEnrollment, registerUtterance,
  setSpeakerEngine, verifySpeaker, VoiceError, voiceStatus,
} from '../trust/voice.js';
import { trustFile } from '../trust/vault.js';
import { card, clip, fakeEngine, OWNER_VOICE, protectFully, resetTrust, sleep, spy, STRANGER_VOICE, type FakeEngine } from './trust-helpers.js';

/* Voice trust. The engine here is a synthetic stand-in (see trust-helpers):
   these tests prove what the code does with a verdict, and that anything but
   a clean match is treated as "not verified". They do not — and cannot —
   show how well a real model separates real voices, or that it resists a
   recording or a cloned voice. */

const P = (...parts: string[]) => path.join(...parts);
const signal = () => new AbortController().signal;
let engine: FakeEngine;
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
  engine = fakeEngine();
  setAutonomy('assisted');
  clearSessionGrants();
  fsCalls.length = 0; browserCalls.length = 0;
});

async function enroll(speaker = OWNER_VOICE) {
  const { enrollmentId, needed } = beginEnrollment();
  for (let i = 0; i < needed; i++) await addEnrollmentSample(enrollmentId, clip(speaker, 3 + i * 0.2));
  return finishEnrollment(enrollmentId);
}

const code = async (work: () => unknown) => {
  try { await work(); } catch (e) { return e instanceof VoiceError ? e.code : `other:${(e as Error).message}`; }
  return 'no-error';
};

/* ─── ENROLLMENT ──────────────────────────────────────────────────── */

test('nothing is enrolled until the owner enrolls', async () => {
  const s = voiceStatus();
  assert.deepEqual([s.enrolled, s.storage, s.available], [false, 'none', true]);
  assert.equal(await verifySpeaker(clip(OWNER_VOICE)), 'not-enrolled');
  assert.equal(fs.existsSync(trustFile('voice-profile.vault')), false);
});

test('enrollment takes several consistent samples and stores one profile, sealed', async () => {
  const status = await enroll();
  assert.deepEqual([status.enrolled, status.samples, status.storage], [true, 3, 'ok']);
  const raw = fs.readFileSync(trustFile('voice-profile.vault'));
  assert.equal(raw.subarray(0, 14).toString(), 'SAKHI-TRUST-1\n');
  assert.equal(raw.includes(Buffer.from('"embedding"')), false, 'the voice profile is on disk unsealed');
});

test('enrollment refuses clips that are too short, too quiet, or a different voice', async () => {
  const { enrollmentId } = beginEnrollment();
  assert.equal(await code(() => addEnrollmentSample(enrollmentId, clip(OWNER_VOICE, 0.8))), 'too-short');
  assert.equal(await code(() => addEnrollmentSample(enrollmentId, new Float32Array(16000 * 3))), 'too-short');
  await addEnrollmentSample(enrollmentId, clip(OWNER_VOICE));
  assert.equal(await code(() => addEnrollmentSample(enrollmentId, clip(STRANGER_VOICE))), 'inconsistent');
  assert.equal(await code(() => finishEnrollment(enrollmentId)), 'incomplete');
  assert.equal(voiceStatus().enrolled, false, 'a half-finished enrollment became a profile');
});

test('samples cannot be added to an enrollment that was not started, or has ended', async () => {
  assert.equal(await code(() => addEnrollmentSample('made-up', clip(OWNER_VOICE))), 'expired');
  const { enrollmentId } = beginEnrollment();
  const real = Date.now;
  Date.now = () => real() + 6 * 60_000;
  try { assert.equal(await code(() => addEnrollmentSample(enrollmentId, clip(OWNER_VOICE))), 'expired'); }
  finally { Date.now = real; }
});

test('enrollment cannot begin when the model is not installed', async () => {
  engine.mode = 'missing';
  assert.equal(await code(() => beginEnrollment()), 'unavailable');
  assert.equal(voiceStatus().available, false);
});

test('deleting the profile removes it, and re-enrolling replaces it', async () => {
  await enroll();
  assert.equal(await verifySpeaker(clip(OWNER_VOICE)), 'owner');
  assert.equal(deleteVoiceProfile(), true);
  assert.equal(fs.existsSync(trustFile('voice-profile.vault')), false);
  assert.equal(await verifySpeaker(clip(OWNER_VOICE)), 'not-enrolled');

  await enroll(STRANGER_VOICE);            // someone else enrolls afresh
  assert.equal(await verifySpeaker(clip(STRANGER_VOICE)), 'owner');
  assert.equal(await verifySpeaker(clip(OWNER_VOICE)), 'unknown', 'the deleted profile still matched');
});

/* ─── VERDICTS ────────────────────────────────────────────────────── */

test('the enrolled voice matches; another voice does not; a blend is "can\'t tell"', async () => {
  await enroll();
  assert.equal(await verifySpeaker(clip(OWNER_VOICE, 4)), 'owner');
  assert.equal(await verifySpeaker(clip(STRANGER_VOICE, 4)), 'unknown');

  /* Somewhere between the two the score falls in the unsure band. */
  const verdicts = new Set<string>();
  for (let mix = 0; mix <= 1.0001; mix += 0.02) verdicts.add(await verifySpeaker(clip(OWNER_VOICE, 4, mix)));
  assert.ok(verdicts.has('uncertain'), 'no input ever produced "uncertain"');
  assert.ok(verdicts.has('owner') && verdicts.has('unknown'));
});

test('too little speech cannot be judged, and the model is not even asked', async () => {
  await enroll();
  const before = engine.calls;
  assert.equal(await verifySpeaker(clip(OWNER_VOICE, 0.5)), 'uncertain');
  assert.equal(await verifySpeaker(new Float32Array(0)), 'uncertain');
  assert.equal(await verifySpeaker(new Float32Array(16000 * 3)), 'uncertain');
  assert.equal(engine.calls, before);
});

test('a failing, missing or misbehaving model never yields a match', async () => {
  await enroll();
  for (const [mode, expected] of [['throw', 'error'], ['nan', 'error'], ['wrong-dim', 'error'], ['empty', 'error'], ['missing', 'unavailable']] as const) {
    engine.mode = mode;
    assert.equal(await verifySpeaker(clip(OWNER_VOICE, 4)), expected, mode);
  }
});

test('a damaged stored profile is "unavailable", not "not enrolled" and not a match', async () => {
  await enroll();
  fs.writeFileSync(trustFile('voice-profile.vault'), 'SAKHI-TRUST-1\ngarbage');
  assert.equal(await verifySpeaker(clip(OWNER_VOICE, 4)), 'unavailable');
  assert.equal(voiceStatus().storage, 'unavailable');
});

test('transcribing words is not verifying a speaker: an utterance with no check is unverified', () => {
  assert.equal(claimUtterance(undefined, 'open my notes'), 'unverified');
  assert.equal(claimUtterance('', 'open my notes'), 'unverified');
  assert.equal(claimUtterance(registerUtterance('open my notes', 'uncertain'), 'open my notes'), 'uncertain');
});

test('cosine is a similarity and nothing cleverer', () => {
  assert.ok(Math.abs(cosine([1, 0, 0], [1, 0, 0]) - 1) < 1e-6);
  assert.ok(Math.abs(cosine([1, 0, 0], [0, 1, 0])) < 1e-6);
  assert.equal(cosine([1, 2], [1, 2, 3]), 0);
  assert.equal(cosine([], []), 0);
});

/* ─── WHAT A MATCH IS WORTH ───────────────────────────────────────── */

async function matchedVoice(say: string): Promise<RequestContext> {
  await protectFully(PIN);
  await enroll();
  const verdict = await verifySpeaker(clip(OWNER_VOICE, 4));
  assert.equal(verdict, 'owner');
  const a = admitDesktop({ via: 'voice', message: say, utteranceId: registerUtterance(say, verdict) });
  assert.equal(a.outcome, 'route');
  return (a as { context: RequestContext }).context;
}

test('a matched voice can do ordinary things without the PIN', async () => {
  const ctx = await matchedVoice('read my notes aloud please');
  assert.equal(ctx.trust, 'owner-voice');
  const t = await guard({ tool: 'filesystem', args: { action: 'read', path: P(DIRS.docs, 'notes.txt') }, origin: 'agent', signal: signal(), context: ctx, agent: null });
  assert.equal(t.allowed, true);
});

test('a matched voice alone cannot authorise a high-risk action — that takes the PIN', async () => {
  const ctx = await matchedVoice('delete my notes file please');
  const run = guard({ tool: 'filesystem', args: { action: 'delete', path: P(DIRS.docs, 'notes.txt') }, origin: 'agent', signal: signal(), context: ctx, agent: null });
  const c = await card('filesystem');
  await sleep(20);
  assert.equal(fsCalls.length, 0);

  /* A click is not enough, and neither is the matched voice saying yes. */
  const click = answerPermission(c.id, true, false, undefined, { via: 'click', protection: true });
  assert.deepEqual([click.ok, click.needsOwner], [false, true]);
  const voice = answerPermission(c.id, true, false, undefined, { via: 'voice', protection: true, voiceTrusted: true });
  assert.deepEqual([voice.ok, voice.needsOwner], [false, true]);

  /* The PIN, verified for this card, is. */
  assert.equal(answerPermission(c.id, true, false, undefined, { via: 'click', protection: true, owner: true }).ok, true);
  const t = await run;
  assert.equal(t.allowed, true);
  assert.equal(t.decision.reasonCode, 'ALLOWED_BY_APPROVAL');
});

test('a matched voice cannot reach a restricted file, change settings, or be remembered as approval', async () => {
  const ctx = await matchedVoice('show me the secret file');
  const t = await guard({ tool: 'filesystem', args: { action: 'read', path: P(DIRS.vault, 'secret.txt') }, origin: 'agent', signal: signal(), context: ctx, agent: null });
  assert.deepEqual([t.allowed, t.decision.reasonCode], [false, 'RESTRICTED_RESOURCE']);
  const settings = await guard({ tool: 'filesystem', args: { action: 'write', path: P(securityDir(), 'policy.json'), content: '{}' }, origin: 'agent', signal: signal(), context: ctx, agent: null });
  assert.deepEqual([settings.allowed, settings.decision.reasonCode], [false, 'RESTRICTED_RESOURCE']);
});

test('even in autonomous mode a voice-matched request stops before sending something out', async () => {
  const ctx = await matchedVoice('submit the form for me');
  setAutonomy('autonomous');
  const viaVoice = await guard({ tool: 'desktop', args: { action: 'type_into', text: 'hello', submit: true }, origin: 'agent', signal: signal(), context: ctx, agent: null, noPrompt: true });
  assert.deepEqual([viaVoice.allowed, viaVoice.decision.decision, viaVoice.decision.ruleId], [false, 'REQUIRE_APPROVAL', 'voice.confirm-commit']);

  /* The same action typed by the owner runs in autonomous mode. */
  const typed = admitDesktop({ via: 'keyboard', message: 'submit the form for me' }) as { context: RequestContext };
  const viaKeyboard = await guard({ tool: 'desktop', args: { action: 'type_into', text: 'hello', submit: true }, origin: 'agent', signal: signal(), context: typed.context, agent: null, noPrompt: true });
  assert.equal(viaKeyboard.decision.decision, 'ALLOW');
});

test('a supplied recording gets no further than the verdict the server reached about it', async () => {
  await protectFully(PIN);
  await enroll();
  /* Whatever audio arrives, the client only ever holds an id; the verdict is
     the server's. A stranger's clip yields "unknown", and no amount of
     resubmitting the id or the words changes it. */
  const say = 'transfer the files to the usb drive';
  const verdict = await verifySpeaker(clip(STRANGER_VOICE, 4));
  assert.equal(verdict, 'unknown');
  const id = registerUtterance(say, verdict);
  assert.equal(admitDesktop({ via: 'voice', message: say, utteranceId: id }).outcome, 'auth_required');
  assert.equal(admitDesktop({ via: 'voice', message: say, utteranceId: id }).outcome, 'auth_required');
  assert.equal(trustStatus().state, 'AUTHENTICATION_REQUIRED');
});

test('nothing about a voice reaches the security log', async () => {
  await setPin(PIN, { firstTime: true });
  const status = await enroll();
  assert.equal(status.enrolled, true);
  await verifySpeaker(clip(OWNER_VOICE, 4));
  await verifySpeaker(clip(STRANGER_VOICE, 4));
  deleteVoiceProfile();
  const dir = securityDir();
  const logs = fs.readdirSync(dir).filter((f) => f.startsWith('audit-')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  assert.match(logs, /voice\.enroll/);
  assert.match(logs, /voice\.delete/);
  assert.doesNotMatch(logs, /embedding|Float32|"score"|\[\s*-?0\.\d{4,}/);
  /* And no recording was written anywhere in the folder. */
  assert.deepEqual(fs.readdirSync(dir).filter((f) => /\.(wav|pcm|raw|webm|ogg)$/i.test(f)), []);
});

test('issuing a proof for enrollment does not enroll anyone', () => {
  issueProof('voice.enroll');
  assert.equal(voiceStatus().enrolled, false);
  setSpeakerEngine(null);
  /* With the real engine and no model installed in the test models folder: */
  assert.equal(voiceStatus().available, false);
});
