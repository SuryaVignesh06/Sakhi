import { Router, type NextFunction, type Response } from 'express';
import { AccessRejected, decideAccessRequest, listAccessRequests } from '../trust/accessRequests.js';
import { hub } from '../events/emitter.js';
import { queryAudit } from '../gateway/audit.js';
import { hasScope, type DeviceRequest } from '../devices/registry.js';
import { answerPermission, listPendingDetailed } from '../tools/permissions.js';
import { jobs } from '../scheduler/jobs.js';
import {
  approveRule, expireDue, listRules, rejectRule, resumeRule, revokeRule, RuleRejected, suspendRule,
} from '../learning/rules.js';
import { authStatus, verifyMessage, verifyPin } from '../trust/pin.js';
import { endGuest, GUEST_OFFERABLE, GuestRejected, startGuest } from '../trust/guest.js';
import { issueProof, lock, ownerOnlyVoice, spendProof, trustStatus, unlock, type Actor } from '../trust/session.js';
import { cancelPending, listPendingRequests, resumePending } from '../trust/supervisor.js';
import { logTrust } from '../trust/vault.js';
import { startDesktopTurn, type TurnBody } from './turns.js';

/**
 * Security, from the owner's phone.
 *
 * The phone is an extension of the owner's control, and nothing more than
 * that: every route here authenticates the device token (the router above
 * this one does), then requires the `security` permission — off for a newly
 * paired phone, and switched on only at the desktop. Anything that widens
 * what Sakhi may do additionally needs the PIN, entered on the phone and
 * checked here, exactly as it would be at the computer. The same lockout
 * counts attempts from both.
 *
 * There is no route that switches a check off. The phone can lock, end a
 * guest session, suspend or revoke a rule and cancel a task without the PIN,
 * because each of those only ever takes authority away.
 *
 * Every decision is still the desktop's: these routes call the same
 * functions the desktop's own controls do.
 */

export const connectSecurity = Router();

function requireSecurity(req: DeviceRequest, res: Response, next: NextFunction) {
  const d = req.device;
  if (!d) return res.status(401).json({ error: 'A device token is required.' });
  if (d.kind === 'desktop' || hasScope(d, 'security')) return next();
  res.status(403).json({
    error: 'This phone is not allowed to manage security. Turn on "Security controls" for it under Devices on the desktop.',
    code: 'DEVICE_SCOPE_MISSING',
  });
}
connectSecurity.use(requireSecurity);

const actor = (req: DeviceRequest): Actor =>
  req.device!.kind === 'desktop'
    ? { kind: 'user', id: 'local-user', label: 'You (this computer)' }
    : { kind: 'device', id: req.device!.id, label: req.device!.name };

const fail = (res: Response, e: unknown) => {
  if (e instanceof RuleRejected || e instanceof GuestRejected) return res.status(400).json({ error: e.message });
  res.status(500).json({ error: (e as Error).message });
};
const needPin = (res: Response) => res.status(401).json({ error: 'Enter your PIN to do that.', code: 'OWNER_AUTH_REQUIRED' });
const proofOf = (req: DeviceRequest) => (typeof req.body?.proof === 'string' ? req.body.proof : undefined);

/** What the phone shows. The same public status as the desktop: no secret is in it. */
connectSecurity.get('/status', (_req, res) => {
  res.json({ ...trustStatus(), guestOffer: GUEST_OFFERABLE, approvals: listPendingDetailed() });
});

const PURPOSE = /^(unlock|guest\.start|pending:[0-9a-f-]{36}|approval:[0-9a-f-]{36}|action:[0-9a-f-]{36}|access:[0-9a-f-]{36}|rule:[0-9a-f-]{36}:(approve|resume):\d{1,6})$/;

/**
 * The PIN, entered on the phone. It is checked by the same function, against
 * the same attempt counter, as at the desktop, and the proof it yields is
 * bound to this device as well as to the purpose — another phone cannot
 * spend it.
 */
connectSecurity.post('/verify', async (req: DeviceRequest, res) => {
  const purpose = typeof req.body?.purpose === 'string' ? req.body.purpose : '';
  if (!PURPOSE.test(purpose)) return res.status(400).json({ error: 'Say what the verification is for.' });
  const by = actor(req);
  const r = await verifyPin(req.body?.pin, `${purpose.replace(/:[0-9a-f-]{36}/, '')} (phone)`);
  res.setHeader('Cache-Control', 'no-store');
  if (!r.ok) {
    return res.status(r.reason === 'locked' ? 429 : r.reason === 'unavailable' ? 503 : 401)
      .json({ ok: false, error: verifyMessage(r), retryAfterMs: r.retryAfterMs ?? 0 });
  }
  res.json({ ok: true, proof: issueProof(purpose, by.id) });
});

connectSecurity.post('/lock', (req: DeviceRequest, res) => {
  const r = lock(actor(req));
  res.status(r.ok ? 200 : 400).json({ ...r, status: trustStatus() });
});

connectSecurity.post('/unlock', (req: DeviceRequest, res) => {
  const r = unlock(proofOf(req), actor(req));
  res.status(r.ok ? 200 : 401).json({ ...r, status: trustStatus() });
});

connectSecurity.post('/guest/start', (req: DeviceRequest, res) => {
  if (!authStatus().configured) return res.status(400).json({ error: 'Set a PIN on the desktop first.' });
  if (!ownerOnlyVoice()) return res.status(400).json({ error: 'Turn on Owner-only voice on the desktop first.' });
  try {
    const session = startGuest({ minutes: req.body?.minutes, scope: req.body?.scope, proof: proofOf(req) }, actor(req));
    res.json({ ok: true, guest: session, status: trustStatus() });
  } catch (e) { e instanceof GuestRejected && /Verify/.test(e.message) ? needPin(res) : fail(res, e); }
});

connectSecurity.post('/guest/end', (req: DeviceRequest, res) => {
  res.json({ ok: endGuest('revoked', actor(req)), status: trustStatus() });
});

/* ─── A request waiting at the desktop ──────────────────────────────── */

connectSecurity.get('/pending', (_req, res) => res.json({ pending: listPendingRequests() }));

connectSecurity.post('/pending/:id/resume', async (req: DeviceRequest, res) => {
  const by = actor(req);
  const out = resumePending(req.params.id, proofOf(req), by.id);
  if (!out.ok) return res.status(401).json({ error: out.error });
  logTrust({ tool: 'supervisor', operation: 'pending.confirmed-on-device', principal: by, deviceId: by.kind === 'device' ? by.id : undefined,
    message: `${by.label} confirmed a request that was waiting at the desktop.` });
  const turn = await startDesktopTurn({ ...(out.payload as Partial<TurnBody>), message: out.message }, out.context);
  res.status(202).json({ accepted: true, requestId: turn.requestId });
});

connectSecurity.post('/pending/:id/cancel', (req, res) => res.json({ ok: cancelPending(req.params.id) }));

/* ─── Approval cards ────────────────────────────────────────────────── */

connectSecurity.get('/approvals', (_req, res) => res.json({ approvals: listPendingDetailed() }));

/**
 * Answers one waiting card from the phone.
 *
 * A "no" needs nothing more. A "yes" is the owner approving an action that
 * some other party asked for — the desktop, a guest, another phone — so it
 * needs a PIN proof minted for THIS card on THIS phone. Without one a phone
 * may only answer cards raised by its own request, on its own route.
 */
connectSecurity.post('/approvals/:id', (req: DeviceRequest, res) => {
  const by = actor(req);
  const granted = req.body?.granted === true;
  const owner = granted && spendProof(proofOf(req), `approval:${req.params.id}`, by.id) === 'ok';
  if (granted && !owner) return needPin(res);
  const out = answerPermission(req.params.id, granted, false, undefined, { via: 'device', deviceId: by.kind === 'device' ? by.id : undefined, owner, protection: authStatus().configured });
  if (!out.ok) return res.status(out.needsOwner ? 401 : 404).json({ ok: false, error: out.reason ?? 'That card is no longer waiting.' });
  hub.emit('permission.resolved', { id: req.params.id, granted }, out.channel);
  logTrust({ operation: granted ? 'approval.device-granted' : 'approval.device-denied', principal: by, deviceId: by.kind === 'device' ? by.id : undefined,
    requestId: req.params.id, decision: granted ? 'ALLOW' : 'DENY', reasonCode: granted ? 'ALLOWED_BY_APPROVAL' : 'APPROVAL_DENIED',
    message: `${by.label} ${granted ? 'approved' : 'declined'} a waiting action${granted ? ' with the PIN' : ''}.` });
  res.json({ ok: true });
});

/* ─── Access requests from the lock screen ──────────────────────────── */

connectSecurity.get('/access-requests', (_req, res) => res.json({ requests: listAccessRequests() }));

/**
 * The administrator's answer, from this phone. No needs nothing more. Yes needs
 * the owner's PIN entered on this phone for exactly this request — an SMS or a
 * request id alone never opens anything.
 */
connectSecurity.post('/access-requests/:id', (req: DeviceRequest, res) => {
  const by = actor(req);
  const granted = req.body?.granted === true;
  const owner = granted && spendProof(proofOf(req), `access:${req.params.id}`, by.id) === 'ok';
  try {
    const r = decideAccessRequest(req.params.id, granted, by, owner, Number(req.body?.minutes) || undefined);
    res.json({ ok: true, status: r.status, grantUntil: r.grantUntil });
  } catch (e) {
    if (e instanceof AccessRejected) return res.status(e.code === 'owner' ? 401 : e.code === 'unknown' ? 404 : e.code === 'policy' ? 403 : 409).json({ ok: false, error: e.message, code: e.code });
    fail(res, e);
  }
});

/* ─── Rules ─────────────────────────────────────────────────────────── */

connectSecurity.get('/rules', (_req, res) => {
  expireDue();
  res.json({ rules: listRules() });
});

connectSecurity.post('/rules/:id/approve', (req: DeviceRequest, res) => {
  const version = Number(req.body?.version);
  const by = actor(req);
  if (spendProof(proofOf(req), `rule:${req.params.id}:approve:${version}`, by.id) !== 'ok') return needPin(res);
  try { res.json({ rule: approveRule(req.params.id, version, by, 'mobile') }); } catch (e) { fail(res, e); }
});

connectSecurity.post('/rules/:id/resume', (req: DeviceRequest, res) => {
  const by = actor(req);
  if (spendProof(proofOf(req), `rule:${req.params.id}:resume:0`, by.id) !== 'ok') return needPin(res);
  try { res.json({ rule: resumeRule(req.params.id, by) }); } catch (e) { fail(res, e); }
});

for (const [verb, fn] of [['reject', rejectRule], ['suspend', suspendRule], ['revoke', revokeRule]] as const) {
  connectSecurity.post(`/rules/:id/${verb}`, (req: DeviceRequest, res) => {
    try { res.json({ rule: fn(req.params.id, actor(req)) }); } catch (e) { fail(res, e); }
  });
}

/* ─── Tasks and activity ────────────────────────────────────────────── */

connectSecurity.get('/autonomy', async (_req, res) => {
  const rules = new Map(listRules().map((r) => [r.id, r]));
  res.json({
    jobs: (await jobs.list()).filter((j) => j.kind === 'task').sort((a, b) => b.runAt.localeCompare(a.runAt)).slice(0, 40).map((j) => ({
      id: j.id, title: j.title, status: j.status, runAt: j.runAt, repeat: j.repeat, finishedAt: j.finishedAt,
      result: j.result, evidence: j.evidence, waiting: j.waiting, ruleId: j.ruleId,
      ruleName: j.ruleId ? rules.get(j.ruleId)?.versions.find((v) => v.version === j.ruleVersion)?.spec.name : undefined,
    })),
  });
});

connectSecurity.post('/autonomy/jobs/:id/cancel', async (req: DeviceRequest, res) => {
  const job = await jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'No such task.' });
  if (job.status === 'scheduled' || job.status === 'needs_you') {
    await jobs.update(job.id, { status: 'cancelled', finishedAt: new Date().toISOString(), seen: true, result: `Cancelled from ${actor(req).label}.` });
    logTrust({ tool: 'autonomy', operation: 'job.cancel', principal: actor(req), deviceId: req.device!.kind === 'desktop' ? undefined : req.device!.id,
      message: `"${job.title}" was cancelled from ${actor(req).label}.` });
  }
  res.json({ ok: true });
});

/**
 * Recent security events, for a phone allowed to manage security.
 *
 * A summary line per event — what, who, the decision and why. Arguments and
 * file paths stay on the desktop's own Logs page, which is not served to any
 * other machine.
 */
connectSecurity.get('/events', (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  const { entries } = queryAudit({ limit: 400 });
  const notable = entries.filter((e) => e.surface === 'trust' || e.decision === 'DENY' || e.state === 'AWAITING_APPROVAL' || e.principal.kind !== 'user');
  res.json({
    events: notable.slice(0, limit).map((e) => ({
      at: e.at, tool: e.tool, operation: e.operation, who: e.principal.label, kind: e.principal.kind,
      decision: e.decision, reasonCode: e.reasonCode, state: e.state, message: e.message, risk: e.risk,
    })),
  });
});
