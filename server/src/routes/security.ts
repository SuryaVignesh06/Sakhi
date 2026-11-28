import { Router, type NextFunction, type Request, type Response } from 'express';
import { isLocalRequest } from '../gateway/principal.js';
import { plainActivity } from '../gateway/plainLog.js';
import { appendAudit, auditCounts, auditFacets, auditStatus, queryAudit, verifyChain } from '../gateway/audit.js';
import { getPolicy, updatePolicy, PolicyRejected, type PolicyPatch } from '../gateway/policy.js';
import { canLoosen, listOperations } from '../gateway/catalog.js';
import { demoState, resetDemo, runScenario, SCENARIOS, type ScenarioId } from '../gateway/demo.js';
import {
  getAutonomy, isAutoApprove, listPending, listSessionGrants, revokeSessionGrant, clearSessionGrants,
} from '../tools/permissions.js';
import { listAgents, grantFor } from '../agents/registry.js';
import { tools } from '../tools/registry.js';
import { screenMonitor, startScreenMonitor } from '../remote/monitor.js';
import { isLocked } from '../trust/session.js';

/**
 * The Secure Gateway's own API: the security log, the policy, and the demo.
 *
 * Every route here is for the person at this computer only. A paired phone
 * cannot read the log of what the agent did, and cannot change a rule — a
 * device that could loosen the policy it is judged by would make the policy
 * decorative. There is no token that opens these; the check is where the
 * request came from.
 */

export const security = Router();

/** Refuses anything that did not originate on this machine. */
export function localOnly(req: Request, res: Response, next: NextFunction) {
  if (isLocalRequest(req)) return next();
  res.status(403).json({ error: 'Only this computer can do that.', code: 'LOCAL_ONLY' });
}

security.use(localOnly);

security.get('/monitor', (_req, res) => res.json(screenMonitor.snapshot()));
security.post('/monitor', (req, res) => {
  if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be a boolean.' });
  try {
    if (req.body.enabled) startScreenMonitor();
    else screenMonitor.stop();
    res.json(screenMonitor.snapshot());
  } catch (e) { res.status(409).json({ error: (e as Error).message }); }
});

/** Records a change to the security configuration itself. */
function logConfigChange(operation: string, message: string) {
  appendAudit({
    requestId: crypto.randomUUID(), correlationId: 'settings',
    principal: { kind: 'user', id: 'local-user', label: 'You (this computer)' },
    agent: null, origin: 'router', surface: 'interaction', tool: 'security-settings', operation,
    resources: [], args: {}, argsHash: '', risk: 'medium', effect: 'write',
    decision: 'ALLOW', reasonCode: 'ALLOWED_BY_POLICY', message, ruleId: 'settings.local-user',
    policyVersion: getPolicy().version, approval: 'not-required', state: 'SUCCEEDED',
  });
}

security.get('/status', (_req, res) => {
  const audit = auditStatus();
  res.json({
    /* Enforcement has no off switch, so this is a report, not a setting. */
    enforcing: true,
    policyVersion: getPolicy().version,
    policyUpdatedAt: getPolicy().updatedAt,
    autonomy: getAutonomy(),
    autoApproveMediumRisk: isAutoApprove(),
    counts: auditCounts(),
    pendingApprovals: listPending().length,
    sessionGrants: listSessionGrants(),
    audit: { directory: audit.directory, storageError: audit.storageError, localOnly: true },
  });
});

security.get('/audit', (req, res) => {
  const s = (k: string) => (typeof req.query[k] === 'string' && req.query[k] ? String(req.query[k]) : undefined);
  const n = (k: string) => { const v = Number(req.query[k]); return Number.isFinite(v) ? v : undefined; };
  const result = queryAudit({
    q: s('q'), outcome: s('outcome'), category: s('category'), risk: s('risk'), agent: s('agent'), tool: s('tool'),
    principal: s('principal'), source: s('source'), app: s('app'), from: s('from'), to: s('to'), limit: n('limit'), offset: n('offset'),
  });
  res.json({ ...result, facets: auditFacets(), counts: auditCounts() });
});

/* The same log in plain words, for people who do not read reason codes (gateway/plainLog.ts). */
security.get('/activity', (req, res) => {
  const limit = Number(req.query.limit);
  const since = typeof req.query.since === 'string' && req.query.since ? req.query.since : undefined;
  res.json(plainActivity({ limit: Number.isFinite(limit) ? limit : undefined, since }));
});

security.get('/audit/verify', (_req, res) => res.json(verifyChain()));

security.get('/policy', (_req, res) => {
  res.json({
    policy: getPolicy(),
    operations: listOperations(),
    agents: listAgents().map((a) => {
      const g = grantFor(a);
      return { id: a.name, title: a.title, tools: g.tools === '*' ? '*' : [...g.tools].sort(), connectionTools: g.connectionTools };
    }),
    connectedTools: tools.list().filter((t) => t.source.kind === 'connection').map((t) => ({
      name: t.name, title: t.title, connectionId: t.source.kind === 'connection' ? t.source.connectionId : '',
    })),
  });
});

security.post('/policy', (req, res) => {
  if (isLocked()) return res.status(423).json({ error: 'Sakhi is locked. Unlock it to change the security policy.', code: 'LOCKED' });
  try {
    /* Owner-only voice is switched from its own route (/api/trust/voice-only),
       which asks for the PIN before turning it off. It is not changeable here. */
    const patch = { ...(req.body ?? {}) } as PolicyPatch;
    if (patch.trust) { patch.trust = { ...patch.trust }; delete patch.trust.ownerOnlyVoice; }
    /* Likewise "only run tasks that have an approved rule": switching it off
       widens what runs unattended, so it goes through /api/trust/autonomy/choice. */
    if (patch.scheduled) { patch.scheduled = { ...patch.scheduled }; delete patch.scheduled.requireRule; delete patch.scheduled.ruleChoice; }
    const { policy, changes } = updatePolicy(patch, canLoosen);
    /* A rule change is itself a security event: what changed is written to
       the same log the rules govern, so loosening something leaves a trace. */
    for (const c of changes) logConfigChange('policy.update', c);
    res.json({ policy, changes });
  } catch (e) {
    if (e instanceof PolicyRejected) return res.status(400).json({ error: e.message });
    res.status(500).json({ error: (e as Error).message });
  }
});

security.post('/grants/revoke', (req, res) => {
  const key = typeof req.body?.key === 'string' ? req.body.key : '';
  if (key === '*') {
    clearSessionGrants();
    logConfigChange('grants.revoke', 'All "don\'t ask again" grants for this session were revoked.');
    return res.json({ ok: true, grants: [] });
  }
  const ok = revokeSessionGrant(key);
  if (ok) logConfigChange('grants.revoke', 'A "don\'t ask again" grant was revoked.');
  res.json({ ok, grants: listSessionGrants() });
});

/* ─── PS-54 DEMONSTRATION ─────────────────────────────────────────── */

security.get('/demo', (_req, res) => res.json(demoState()));

security.post('/demo/reset', (_req, res) => {
  try { res.json({ ...resetDemo(), state: demoState() }); }
  catch (e) { res.status(500).json({ error: (e as Error).message }); }
});

security.post('/demo/run', async (req, res) => {
  const id = String(req.body?.scenario ?? '').toUpperCase() as ScenarioId;
  if (!SCENARIOS.some((s) => s.id === id)) return res.status(400).json({ error: 'scenario must be one of A–F.' });
  try { res.json({ ...(await runScenario(id)), state: demoState() }); }
  catch (e) { res.status(500).json({ error: (e as Error).message }); }
});
