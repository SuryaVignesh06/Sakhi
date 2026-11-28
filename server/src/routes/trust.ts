import { awayNeedsOwner, awayStatus, awaySystem, startAway, stopAway } from '../system/awayMode.js';
import fs from 'node:fs';
import path from 'node:path';
import express, { Router, type Request, type Response } from 'express';
import { localOnly } from './security.js';
import { getProtection, IDLE_MINUTES, protectionDamaged, ProtectionRejected, updateProtection } from '../trust/protection.js';
import { addStanding, listStanding, revokeStanding, StandingRejected } from '../trust/standing.js';
import { pausedByLock, resumeMediaAfterUnlock } from '../trust/lockMedia.js';
import { adminStatus, alertAdmin, clearProviderCredentials, confirmAdminVerification, setProviderCredentials, startAdminVerification } from '../notify/adminAlerts.js';
import { accessRequestStatus, AccessRejected, createAccessRequest, endGrant, listAccessRequests } from '../trust/accessRequests.js';
import { orchestrator } from '../orchestrator/orchestrator.js';
import { hub } from '../events/emitter.js';
import { queryAudit } from '../gateway/audit.js';
import { getPolicy } from '../gateway/policy.js';
import { listPendingDetailed } from '../tools/permissions.js';
import { jobs } from '../scheduler/jobs.js';
import { rerunAttended, runRuleNow } from '../scheduler/runner.js';
import {
  approveRule, editRule, expireDue, listRules, proposeRule, rejectRule, resumeRule, revokeRule, rollbackRule,
  rulesAvailable, RuleRejected, suspendRule, type RuleSpec,
} from '../learning/rules.js';
import { clearObservations, listObservations, scan } from '../learning/learner.js';
import { authStatus, PinRejected, removePin, setPin, verifyMessage, verifyPin } from '../trust/pin.js';
import { endGuest, GUEST_OFFERABLE, GuestRejected, narrowGuest, startGuest } from '../trust/guest.js';
import {
  announce, endOwnerSession, isLocked, issueProof, lock, ownerOnlyVoice, spendProof, trustStatus, unlock, type Actor,
} from '../trust/session.js';
import { updatePolicy } from '../gateway/policy.js';
import { canLoosen } from '../gateway/catalog.js';
import { logTrust } from '../trust/vault.js';
import { admitDesktop, cancelPending, listPendingRequests, resumePending } from '../trust/supervisor.js';
import {
  addEnrollmentSample, beginEnrollment, cancelEnrollment, deleteVoiceProfile, finishEnrollment,
  SPEAKER_MODEL_DIR, SPEAKER_MODEL_NAME, SPEAKER_MODEL_URL, VoiceError, voiceStatus,
} from '../trust/voice.js';
import { startDesktopTurn, type TurnBody } from './turns.js';

/**
 * Trust: the owner's controls over who Sakhi listens to and what it may do
 * alone — the PIN, the lock, the voice profile, Guest Voice Mode, the rules.
 *
 * Every route is for this computer only (the same check as /api/security),
 * behind the desktop session the app holds. A paired phone reaches a smaller
 * set of the same operations through /api/connect/security, with its own
 * device token and scope.
 *
 * ── The PIN on this boundary ────────────────────────────────────────
 * A PIN arrives in the body of `POST /auth/verify` (or the PIN routes) and
 * nowhere else. It is passed to `verifyPin`, which hashes it, and is not
 * logged, echoed, stored or put on the event stream. What comes back is
 * yes/no and — on yes — a proof: an opaque, single-use, one-minute token good
 * for the one purpose named in the request. The chat routes have no field
 * for a PIN, so there is no way for one to be sent to a model by this API.
 */

export const trust = Router();
trust.use(localOnly);

const OWNER: Actor = { kind: 'user', id: 'local-user', label: 'You (this computer)' };

const fail = (res: Response, e: unknown) => {
  if (e instanceof RuleRejected || e instanceof GuestRejected || e instanceof PinRejected || e instanceof VoiceError) {
    return res.status(400).json({ error: e.message, code: (e as VoiceError).code });
  }
  res.status(500).json({ error: (e as Error).message });
};

/**
 * Has the owner been verified for exactly this?
 *
 * With a PIN set, the proof in the body must have been minted for `purpose`.
 * Without one there is no owner to distinguish from "whoever is at this
 * computer", and the desktop session is all there is — the status says
 * UNPROTECTED so that is visible rather than assumed.
 */
function verifiedFor(req: Request, purpose: string): 'pin' | 'desktop' | null {
  if (!authStatus().configured) return 'desktop';
  return spendProof(typeof req.body?.proof === 'string' ? req.body.proof : undefined, purpose) === 'ok' ? 'pin' : null;
}
const needPin = (res: Response) => res.status(401).json({ error: 'Verify with your PIN first.', code: 'OWNER_AUTH_REQUIRED' });

/* ─── STATUS ────────────────────────────────────────────────────────── */

trust.get('/status', (_req, res) => {
  const policy = getPolicy();
  res.json({
    ...trustStatus(),
    guestOffer: GUEST_OFFERABLE,
    settings: { ...policy.trust, requireRule: policy.scheduled.requireRule },
    approvals: listPendingDetailed(),
  });
});

/* ─── VERIFYING THE OWNER ───────────────────────────────────────────── */

const PURPOSE = /^(unlock|guest\.start|voice\.enroll|voice\.delete|settings|pending:[0-9a-f-]{36}|approval:[0-9a-f-]{36}|rule:[0-9a-f-]{36}:(approve|rollback|resume|edit):\d{1,6})$/;

trust.post('/auth/verify', async (req, res) => {
  const purpose = typeof req.body?.purpose === 'string' ? req.body.purpose : '';
  if (!PURPOSE.test(purpose)) return res.status(400).json({ error: 'Say what the verification is for.' });
  const r = await verifyPin(req.body?.pin, purpose.replace(/:[0-9a-f-]{36}/, ''));
  res.setHeader('Cache-Control', 'no-store');
  if (!r.ok) {
    return res.status(r.reason === 'locked' ? 429 : r.reason === 'unavailable' ? 503 : 401)
      .json({ ok: false, error: verifyMessage(r), reason: r.reason, retryAfterMs: r.retryAfterMs ?? 0 });
  }
  res.json({ ok: true, proof: issueProof(purpose) });
});

trust.post('/pin', async (req, res) => {
  const { pin, currentPin, recoveryCode } = req.body ?? {};
  res.setHeader('Cache-Control', 'no-store');
  try {
    const auth = typeof currentPin === 'string' ? { currentPin } : typeof recoveryCode === 'string' ? { recoveryCode } : { firstTime: true as const };
    const out = await setPin(pin, auth);
    if (!out.ok) {
      return res.status(out.result.reason === 'locked' ? 429 : 401).json({
        error: out.result.reason === 'wrong' && 'firstTime' in auth ? 'A PIN is already set. Enter the current one to change it.' : verifyMessage(out.result),
        retryAfterMs: out.result.retryAfterMs ?? 0,
      });
    }
    /* A changed PIN ends whatever the old one had opened. */
    endOwnerSession('pin-changed');
    announce();
    /* Shown once, here, and never again: the server keeps only its hash. */
    res.json({ ok: true, recoveryCode: out.recoveryCode });
  } catch (e) { fail(res, e); }
});

trust.delete('/pin', async (req, res) => {
  const r = await removePin(req.body?.currentPin);
  if (!r.ok) return res.status(r.reason === 'locked' ? 429 : 401).json({ error: verifyMessage(r), retryAfterMs: r.retryAfterMs ?? 0 });
  /* Without a PIN there is nothing for an unmatched voice to fall back to. */
  try { updatePolicy({ trust: { ownerOnlyVoice: false } }, canLoosen); } catch { /* reads as off without a PIN anyway */ }
  endOwnerSession('pin-changed');
  endGuest('revoked', OWNER);
  deleteVoiceProfile();
  announce();
  res.json({ ok: true });
});

/* ─── PROTECTION: idle guard, autopilot, administrator alerts ─────────── */

const ownerFor = (req: Request) => !authStatus().configured || spendProof(typeof req.body?.proof === 'string' ? req.body.proof : undefined, 'settings') === 'ok';
const lockedOut = (res: Response) => res.status(423).json({ error: 'Sakhi is locked. Unlock it to change this.', code: 'LOCKED' });

/** What the desktop shell and the lock screen need, every couple of seconds. Carries no secret. */
trust.get('/guard', (_req, res) => {
  const auth = authStatus();
  const p = getProtection();
  const a = adminStatus();
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    locked: isLocked(), pinConfigured: auth.configured && auth.storage === 'ok', storage: auth.storage, retryAfterMs: auth.retryAfterMs,
    idle: p.idle, pauseOnLock: p.media.pauseOnLock,
    admin: { configured: a.configured, lastResult: a.lastResult, lastAttemptAt: a.lastAttemptAt, allowTemporaryGrant: p.admin.allowTemporaryGrant },
    pausedMedia: pausedByLock().map((m) => ({ app: m.app })),
  });
});

trust.get('/protection', (_req, res) => {
  const p = getProtection();
  res.json({
    protection: { ...p, admin: { ...p.admin, phone: undefined } }, damaged: protectionDamaged, idleOptions: IDLE_MINUTES,
    admin: adminStatus(), standing: listStanding(), accessRequests: listAccessRequests(),
  });
});

trust.post('/protection', (req, res) => {
  if (isLocked()) return lockedOut(res);
  try {
    const out = updateProtection(req.body?.patch ?? {}, ownerFor(req));
    if (out.changes.length) logTrust({ operation: 'protection.widened', risk: 'high', message: `Protection settings changed with the PIN: ${out.changes.join('; ')}.` });
    else logTrust({ operation: 'protection.changed', message: 'Protection settings were changed.' });
    res.json({ protection: { ...out.protection, admin: { ...out.protection.admin, phone: undefined } }, admin: adminStatus() });
  } catch (e) {
    if (e instanceof ProtectionRejected) return e.code === 'owner' ? needPin(res) : res.status(400).json({ error: e.message });
    fail(res, e);
  }
});

/* ─── AWAY MODE: the island's eye (system/awayMode.ts) ──────────────── */

trust.get('/away', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const p = getProtection();
  res.json({ away: awayStatus(), pinConfigured: authStatus().configured, security: { idleLock: p.idle.enabled, autopilot: p.autopilot.enabled } });
});
trust.get('/away/apps', async (_req, res) => {
  try { res.json({ apps: await awaySystem.apps() }); } catch (e) { fail(res, e); }
});
trust.post('/away/start', async (req, res) => {
  if (isLocked()) return lockedOut(res);
  const b = req.body ?? {};
  const apps = Array.isArray(b.apps) ? b.apps.map((a: { process?: unknown; app?: unknown }) => ({ process: String(a?.process ?? ''), app: String(a?.app ?? a?.process ?? '') })) : [];
  const approve = b.approve === true && apps.length > 0;
  const owner = !awayNeedsOwner(approve) || ownerFor(req);
  if (!owner) return needPin(res);
  try {
    res.json({ away: await startAway({ minutes: b.minutes === null ? null : Number(b.minutes), lid: b.lid === true, approve, apps }, owner) });
  } catch (e) {
    if (e instanceof ProtectionRejected) return e.code === 'owner' ? needPin(res) : res.status(400).json({ error: e.message });
    fail(res, e);
  }
});
/* Stopping only ever narrows: no PIN. */
trust.post('/away/stop', async (_req, res) => {
  try { res.json({ away: await stopAway('stopped') }); } catch (e) { fail(res, e); }
});

trust.post('/admin/credentials', (req, res) => {
  if (isLocked()) return lockedOut(res);
  if (!ownerFor(req)) return needPin(res);
  const provider = req.body?.provider === 'twilio' || req.body?.provider === 'webhook' ? req.body.provider : null;
  if (req.body?.clear === true) { clearProviderCredentials(); logTrust({ operation: 'admin.credentials-cleared', message: 'SMS provider credentials were removed.' }); return res.json({ admin: adminStatus() }); }
  if (!provider) return res.status(400).json({ error: 'Choose Twilio or a webhook.' });
  setProviderCredentials(provider, req.body?.values ?? {});
  logTrust({ operation: 'admin.credentials-set', args: { provider }, message: `SMS provider credentials for ${provider} were saved to the encrypted key store.` });
  res.json({ admin: adminStatus() });
});

trust.post('/admin/verify/start', async (_req, res) => {
  if (isLocked()) return lockedOut(res);
  const r = await startAdminVerification();
  res.status(r.accepted ? 200 : 400).json({ ok: r.accepted, status: r.status, error: r.error });
});
trust.post('/admin/verify/confirm', (req, res) => {
  if (isLocked()) return lockedOut(res);
  const ok = confirmAdminVerification(req.body?.code);
  res.status(ok ? 200 : 400).json({ ok, admin: adminStatus(), error: ok ? undefined : 'That code is not right, or it has expired.' });
});
trust.post('/admin/test', async (_req, res) => {
  if (isLocked()) return lockedOut(res);
  const r = await alertAdmin('test');
  res.status(r.accepted ? 200 : 400).json({ ok: r.accepted, status: r.status, error: r.error, admin: adminStatus() });
});

trust.get('/standing', (_req, res) => res.json({ standing: listStanding() }));
trust.post('/standing', (req, res) => {
  if (isLocked()) return lockedOut(res);
  const method = authStatus().configured ? (spendProof(typeof req.body?.proof === 'string' ? req.body.proof : undefined, 'settings') === 'ok' ? 'pin' : null) : 'desktop';
  if (!method) return needPin(res);
  try {
    const s = addStanding(req.body?.spec ?? {}, method);
    logTrust({ operation: 'standing.approved', risk: 'high', args: { operation: s.operation, apps: s.apps.join(', '), command: s.command ?? '' },
      message: `A standing approval was given: ${s.name} (until ${s.expiresAt.slice(0, 10)}).` });
    res.json({ standing: listStanding() });
  } catch (e) { e instanceof StandingRejected ? res.status(400).json({ error: e.message }) : fail(res, e); }
});
/* Taking an approval back needs nothing. */
trust.post('/standing/:id/revoke', (req, res) => {
  const ok = revokeStanding(req.params.id);
  if (ok) logTrust({ operation: 'standing.revoked', message: 'A standing approval was revoked.' });
  res.json({ ok, standing: listStanding() });
});

/* The lock screen asks the administrator. Allowed while locked; it opens nothing. */
trust.post('/access-requests', async (req, res) => {
  try {
    const r = await createAccessRequest(req.body?.reason);
    res.status(202).json({ id: r.id, status: r.status, expiresAt: r.expiresAt, notified: r.notified });
  } catch (e) { e instanceof AccessRejected ? res.status(429).json({ error: e.message }) : fail(res, e); }
});
trust.get('/access-requests/:id', (req, res) => {
  const s = accessRequestStatus(req.params.id);
  if (!s) return res.status(404).json({ error: 'No such request.' });
  res.json(s);
});
/* Ending temporary access early only ever narrows. */
trust.post('/access-grant/end', (_req, res) => res.json({ ended: endGrant() }));

trust.post('/media/resume', async (_req, res) => {
  if (isLocked()) return lockedOut(res);
  res.json({ resumed: await resumeMediaAfterUnlock() });
});

/* ─── LOCK AND SESSION ──────────────────────────────────────────────── */

trust.post('/lock', (_req, res) => {
  /* The screen is protected at once. Work already running keeps reading and
     computing; anything it would change or control waits (gateway.ts). */
  void orchestrator;
  const r = lock(OWNER);
  res.status(r.ok ? 200 : 400).json({ ...r, status: trustStatus() });
});

trust.post('/unlock', (req, res) => {
  const r = unlock(typeof req.body?.proof === 'string' ? req.body.proof : undefined, OWNER);
  res.status(r.ok ? 200 : 401).json({ ...r, status: trustStatus() });
});

trust.post('/session/end', (_req, res) => {
  endOwnerSession('ended');
  res.json({ ok: true, status: trustStatus() });
});

/* ─── OWNER-ONLY VOICE ──────────────────────────────────────────────── */

/**
 * The owner's switch for checking who is speaking. Off until they turn it on.
 *
 * Turning it on only ever adds a check, so being at this computer is enough
 * — but it needs a PIN to exist, because the PIN is what a voice that does
 * not match falls back to. Turning it off removes a check, so that takes the
 * PIN: otherwise the first thing an unverified person at the keyboard would
 * do is switch it off.
 */
trust.post('/voice-only', (req, res) => {
  const enabled = req.body?.enabled === true;
  if (enabled && !authStatus().configured) {
    return res.status(400).json({ error: 'Set a PIN first. It is what Sakhi asks for when a voice does not match.' });
  }
  if (!enabled && ownerOnlyVoice() && !verifiedFor(req, 'settings')) return needPin(res);
  try {
    const { changes } = updatePolicy({ trust: { ownerOnlyVoice: enabled } }, canLoosen);
    if (changes.length) {
      if (!enabled) endGuest('revoked', OWNER);
      logTrust({
        operation: 'voice-only.set', risk: 'high', args: { enabled: String(enabled) },
        message: enabled
          ? 'Owner-only voice was switched on. Spoken requests are now checked against the owner.'
          : 'Owner-only voice was switched off. Spoken requests are no longer checked.',
      });
    }
    announce();
    res.json({ ok: true, status: trustStatus() });
  } catch (e) { fail(res, e); }
});

/* ─── REQUESTS WAITING FOR THE OWNER ────────────────────────────────── */

trust.get('/pending', (_req, res) => res.json({ pending: listPendingRequests() }));

trust.post('/pending/:id/resume', async (req, res) => {
  const out = resumePending(req.params.id, typeof req.body?.proof === 'string' ? req.body.proof : undefined);
  if (!out.ok) return res.status(401).json({ error: out.error });
  /* The owner has just proved the PIN for this request. When the window
     asked for it as "unlock and send" — the lock that lands after five idle
     minutes — the same verification opens Sakhi again, so the PIN is typed
     once rather than for every message. */
  if (req.body?.unlock === true && trustStatus().locked) unlock(issueProof('unlock'), OWNER);
  /* What runs is what was parked — the words and options the server kept —
     and not anything in this request's body. */
  const turn = await startDesktopTurn({ ...(out.payload as Partial<TurnBody>), message: out.message }, out.context);
  res.status(202).json({ accepted: true, requestId: turn.requestId, conversationId: turn.conversationId, message: out.message });
});

trust.post('/pending/:id/cancel', (req, res) => res.json({ ok: cancelPending(req.params.id) }));

/* ─── GUEST VOICE MODE ──────────────────────────────────────────────── */

trust.post('/guest/start', (req, res) => {
  if (!authStatus().configured) return res.status(400).json({ error: 'Set a PIN first. Guest Voice Mode is started with it.' });
  if (!ownerOnlyVoice()) return res.status(400).json({ error: 'Turn on Owner-only voice first. Guest Voice Mode is for voices that are not yours.' });
  try {
    const session = startGuest({ minutes: req.body?.minutes, scope: req.body?.scope, proof: req.body?.proof }, OWNER);
    res.json({ ok: true, guest: session, status: trustStatus() });
  } catch (e) { e instanceof GuestRejected && /Verify/.test(e.message) ? needPin(res) : fail(res, e); }
});

trust.post('/guest/end', (_req, res) => res.json({ ok: endGuest('revoked', OWNER), status: trustStatus() }));

trust.post('/guest/narrow', (req, res) => {
  try { res.json({ ok: true, guest: narrowGuest(req.body?.scope ?? {}), status: trustStatus() }); }
  catch (e) { fail(res, e); }
});

/* ─── VOICE PROFILE ─────────────────────────────────────────────────── */

trust.post('/voice/enroll/begin', (req, res) => {
  if (!authStatus().configured) return res.status(400).json({ error: 'Set a PIN first. Voice matching always needs a fallback.' });
  if (!verifiedFor(req, 'voice.enroll')) return needPin(res);
  try { res.json(beginEnrollment()); } catch (e) { fail(res, e); }
});

trust.post('/voice/enroll/sample', express.raw({ type: 'application/octet-stream', limit: '8mb' }), async (req, res) => {
  const body = req.body as Buffer;
  const id = String(req.query.id ?? '');
  if (!Buffer.isBuffer(body) || body.length < 4) return res.status(400).json({ error: 'Send 16kHz mono float32 PCM as the raw body.' });
  const pcm = body.byteOffset % 4 === 0
    ? new Float32Array(body.buffer, body.byteOffset, Math.floor(body.length / 4))
    : new Float32Array(new Uint8Array(body).buffer);
  /* The audio is turned into a vector and dropped. Nothing is written. */
  try { res.json(await addEnrollmentSample(id, pcm)); } catch (e) { fail(res, e); }
});

trust.post('/voice/enroll/finish', (req, res) => {
  try { res.json({ ok: true, voice: finishEnrollment(String(req.body?.enrollmentId ?? '')) }); announce(); }
  catch (e) { fail(res, e); }
});

trust.post('/voice/enroll/cancel', (_req, res) => { cancelEnrollment(); res.json({ ok: true }); });

trust.delete('/voice/profile', (req, res) => {
  if (!verifiedFor(req, 'voice.delete')) return needPin(res);
  const ok = deleteVoiceProfile();
  announce();
  res.json({ ok, voice: voiceStatus() });
});

let installing: Promise<void> | null = null;
/**
 * Downloads the local voice-matching model (about 28 MB) from the sherpa-onnx
 * project's releases. The owner asks for it; nothing fetches it otherwise.
 */
trust.post('/voice/model', async (_req, res) => {
  if (voiceStatus().available) return res.json({ ok: true, voice: voiceStatus() });
  try {
    installing ??= (async () => {
      const r = await fetch(SPEAKER_MODEL_URL, { redirect: 'follow', signal: AbortSignal.timeout(180_000) });
      if (!r.ok) throw new Error(`The download failed (${r.status}).`);
      const data = Buffer.from(await r.arrayBuffer());
      if (data.length < 5_000_000 || data.length > 120_000_000) throw new Error('The download was not the expected size.');
      fs.mkdirSync(SPEAKER_MODEL_DIR, { recursive: true });
      const target = path.join(SPEAKER_MODEL_DIR, SPEAKER_MODEL_NAME);
      fs.writeFileSync(`${target}.part`, data);
      fs.renameSync(`${target}.part`, target);
    })().finally(() => { installing = null; });
    await installing;
    announce();
    res.json({ ok: true, voice: voiceStatus() });
  } catch (e) { res.status(502).json({ error: (e as Error).message }); }
});

/* ─── RULES ─────────────────────────────────────────────────────────── */

trust.get('/rules', (_req, res) => {
  expireDue();
  res.json({ available: rulesAvailable(), rules: listRules(), observations: listObservations().length, protected: authStatus().configured });
});

trust.post('/rules', (req, res) => {
  try {
    const rule = proposeRule({
      spec: (req.body?.spec ?? {}) as Partial<RuleSpec>, reason: 'Written by you.',
      author: { kind: 'owner', id: OWNER.id, label: OWNER.label }, provenance: { source: 'owner', observations: [] },
    });
    announce();
    res.json({ rule });
  } catch (e) { fail(res, e); }
});

trust.post('/rules/scan', (_req, res) => {
  try { const out = scan(); announce(); res.json(out); } catch (e) { fail(res, e); }
});

trust.patch('/rules/:id', (req, res) => {
  try { const out = editRule(req.params.id, (req.body?.spec ?? {}) as Partial<RuleSpec>, OWNER); announce(); res.json(out); }
  catch (e) { fail(res, e); }
});

trust.post('/rules/:id/approve', (req, res) => {
  const version = Number(req.body?.version);
  const method = verifiedFor(req, `rule:${req.params.id}:approve:${version}`);
  if (!method) return needPin(res);
  try { const rule = approveRule(req.params.id, version, OWNER, method); announce(); res.json({ rule }); } catch (e) { fail(res, e); }
});

trust.post('/rules/:id/rollback', (req, res) => {
  const version = Number(req.body?.version);
  if (!verifiedFor(req, `rule:${req.params.id}:rollback:${version}`)) return needPin(res);
  try { const rule = rollbackRule(req.params.id, version, OWNER); announce(); res.json({ rule }); } catch (e) { fail(res, e); }
});

trust.post('/rules/:id/resume', (req, res) => {
  if (!verifiedFor(req, `rule:${req.params.id}:resume:0`)) return needPin(res);
  try { const rule = resumeRule(req.params.id, OWNER); announce(); res.json({ rule }); } catch (e) { fail(res, e); }
});

/* Taking authority away needs no PIN: reject, suspend and revoke only ever narrow. */
for (const [verb, fn] of [['reject', rejectRule], ['suspend', suspendRule], ['revoke', revokeRule]] as const) {
  trust.post(`/rules/:id/${verb}`, (req, res) => {
    try { const rule = fn(req.params.id, OWNER); announce(); res.json({ rule }); } catch (e) { fail(res, e); }
  });
}

trust.post('/rules/:id/run', async (req, res) => {
  try { res.json({ job: await runRuleNow(req.params.id) }); } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});

trust.delete('/learning/observations', (_req, res) => { clearObservations(); res.json({ ok: true }); });

/* ─── WORK DONE WHILE YOU WERE AWAY ─────────────────────────────────── */

trust.get('/autonomy', async (_req, res) => {
  const all = await jobs.list();
  const rules = new Map(listRules().map((r) => [r.id, r]));
  res.json({
    jobs: all.filter((j) => j.kind === 'task').sort((a, b) => b.runAt.localeCompare(a.runAt)).slice(0, 60).map((j) => ({
      id: j.id, title: j.title, status: j.status, runAt: j.runAt, repeat: j.repeat, startedAt: j.startedAt, finishedAt: j.finishedAt,
      result: j.result, evidence: j.evidence, waiting: j.waiting, attempt: j.attempt ?? 0,
      ruleId: j.ruleId, ruleVersion: j.ruleVersion,
      ruleName: j.ruleId ? rules.get(j.ruleId)?.versions.find((v) => v.version === j.ruleVersion)?.spec.name : undefined,
    })),
    scheduled: getPolicy().scheduled,
    approvals: listPendingDetailed(),
    /* What unattended runs were refused or stopped on, straight from the security log. */
    decisions: queryAudit({ principal: 'scheduled-job', limit: 40 }).entries.map((e) => ({
      at: e.at, tool: e.tool, operation: e.operation, decision: e.decision, reasonCode: e.reasonCode, message: e.message, state: e.state,
    })),
  });
});

/**
 * The owner's choice for unattended work: must a scheduled task have an
 * approved rule behind it?
 *
 * Requiring rules only ever narrows, so being at this computer is enough.
 * Not requiring them lets tasks you scheduled yourself run on the
 * scheduled-task switches alone — that widens what runs with nobody there,
 * so once a PIN exists it takes the PIN.
 */
trust.post('/autonomy/choice', (req, res) => {
  const requireRule = req.body?.requireRule === true;
  if (!requireRule && !verifiedFor(req, 'settings')) return needPin(res);
  try {
    const { policy, changes } = updatePolicy({ scheduled: { requireRule, ruleChoice: 'made' } }, canLoosen);
    if (changes.length) {
      logTrust({
        tool: 'autonomy', operation: 'rule-choice.set', risk: 'high', args: { requireRule: String(requireRule) },
        message: requireRule
          ? 'Scheduled tasks now need an approved rule. Tasks without one will not start.'
          : 'Scheduled tasks without a rule may run under the scheduled-task switches. High-risk actions are still refused.',
      });
    }
    announce();
    res.json({ ok: true, scheduled: policy.scheduled });
  } catch (e) { fail(res, e); }
});

trust.post('/autonomy/jobs/:id/cancel', async (req, res) => {
  const job = await jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'No such task.' });
  if (job.status === 'scheduled' || job.status === 'needs_you') {
    await jobs.update(job.id, { status: 'cancelled', finishedAt: new Date().toISOString(), seen: true, result: 'Cancelled by you.' });
  }
  res.json({ ok: true });
});

/**
 * Runs a stopped task again with the owner here. It becomes an ordinary turn
 * of theirs — admitted by the supervisor like any typed message — so approval
 * cards appear and each action is judged afresh.
 */
trust.post('/autonomy/jobs/:id/rerun', async (req, res) => {
  const again = await rerunAttended(req.params.id);
  if (!again) return res.status(409).json({ error: 'That task is not waiting for you.' });
  const admission = admitDesktop({ via: 'keyboard', message: again.instruction, payload: {} });
  if (admission.outcome === 'deny') return res.status(403).json({ error: admission.message });
  if (admission.outcome === 'auth_required') {
    hub.emit('trust.auth_required', { pendingId: admission.pendingId, reason: admission.reason, message: admission.message, expiresAt: admission.expiresAt, via: 'keyboard' });
    return res.status(202).json({ accepted: false, authRequired: true, pendingId: admission.pendingId, message: admission.message });
  }
  const turn = await startDesktopTurn({ message: again.instruction }, admission.context);
  res.status(202).json({ accepted: true, requestId: turn.requestId, conversationId: turn.conversationId });
});
