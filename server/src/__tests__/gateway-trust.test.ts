import { DIRS, PIN } from './trust-env.js';
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { guard, setKnownFolders, type GuardInput } from '../gateway/gateway.js';
import { getPolicy, updatePolicy, resetPolicyCache } from '../gateway/policy.js';
import { canLoosen } from '../gateway/catalog.js';
import { securityDir } from '../gateway/context.js';
import { resetAuditCache, verifyChain } from '../gateway/audit.js';
import { setDeviceLookup } from '../gateway/principal.js';
import { tools } from '../tools/registry.js';
import { setAutonomy } from '../tools/permissions.js';
import { tryLocalIntent, _internals as local } from '../intents/local.js';
import { approveRule, proposeRule } from '../learning/rules.js';
import { issueProof, lock } from '../trust/session.js';
import { startGuest } from '../trust/guest.js';
import { admitDesktop, admitMobile, admitScheduled, supervised } from '../trust/supervisor.js';
import type { RequestContext } from '../trust/context.js';
import { registerUtterance } from '../trust/voice.js';
import { fakeHandle } from './helpers.js';
import { parse, protectFully, resetTrust, spy } from './trust-helpers.js';

/* One gateway, every surface, every kind of principal. Each executor is a
   recorder; what is counted is whether it was reached. */

const P = (...parts: string[]) => path.join(...parts);
const OWNER = { kind: 'user' as const, id: 'local-user', label: 'You (this computer)' };
const signal = () => new AbortController().signal;
const calls: Record<string, any[]> = {};

before(() => {
  setKnownFolders({ Documents: DIRS.docs, Downloads: DIRS.downloads });
  resetPolicyCache();
  updatePolicy({ restrictedPaths: [DIRS.vault], outsideScope: 'deny' }, canLoosen);
  for (const name of ['filesystem', 'terminal', 'browser', 'desktop', 'research', 'memory', 'clipboard', 'create_file']) calls[name] = spy(name);
  calls.mcp = spy('acme__list_issues', { source: { kind: 'connection', connectionId: 'acme' }, hints: { readOnly: true } } as any);
  calls.custom = spy('run_backup', { source: { kind: 'custom', executionType: 'terminal' }, schema: { type: 'object', properties: { dir: { type: 'string' } } } } as any);
  setDeviceLookup(async (id) => (id === 'phone' ? { id, name: 'Phone', revokedAt: null, permissions: JSON.stringify({ browser: true }) } : null));
});

beforeEach(async () => {
  resetTrust();
  setAutonomy('assisted');
  for (const c of Object.values(calls)) c.length = 0;
  await protectFully(PIN);
});

const total = () => Object.values(calls).reduce((n, c) => n + c.length, 0);

/** One context of every kind that is not the owner at the keyboard. */
function restrictedContexts(): Record<string, RequestContext> {
  startGuest({ minutes: 10, scope: { tools: ['research'] }, proof: issueProof('guest.start') }, OWNER);
  const say = 'tell me about the weather today please';
  const guest = (admitDesktop({ via: 'voice', message: say, utteranceId: registerUtterance(say, 'unknown') }) as { context: RequestContext }).context;
  const phone = (admitMobile({ device: { id: 'phone', name: 'Phone' }, turnId: 't' }) as { context: RequestContext }).context;
  const r = proposeRule({
    spec: { name: 'Web lookups', kind: 'workflow', objective: 'Look up the forecast for the coast', operations: ['research.search'], hosts: '*', maxRisk: 'low' },
    reason: 't', author: { kind: 'learning-agent', id: 'l', label: 'Learning Agent' }, provenance: { source: 'learning', observations: [] },
  });
  approveRule(r.id, 1, OWNER, 'pin');
  const job = (admitScheduled({ id: 'job-1', title: 'Web lookups', ruleId: r.id, ruleVersion: 1 }) as { context: RequestContext }).context;
  return { guest, phone, job };
}

/* ─── EVERY SURFACE, EVERY RESTRICTED PRINCIPAL ───────────────────── */

const SURFACES: [string, string, Record<string, unknown>][] = [
  ['filesystem', 'filesystem', { action: 'read', path: P(DIRS.docs, 'notes.txt') }],
  ['filesystem (write)', 'filesystem', { action: 'write', path: P(DIRS.docs, 'new.txt'), content: 'x' }],
  ['terminal', 'terminal', { command: 'whoami' }],
  ['desktop automation', 'desktop', { action: 'type_into', text: 'hello' }],
  ['desktop (launch)', 'desktop', { action: 'launch_app', app_name: 'Notepad' }],
  ['memory', 'memory', { action: 'list' }],
  ['clipboard', 'clipboard', { action: 'read' }],
  ['connected app (MCP)', 'acme__list_issues', {}],
  ['custom tool', 'run_backup', { dir: 'x' }],
];

test('filesystem, terminal, desktop, memory, MCP and custom tools all refuse a guest, a scope-less phone and an out-of-rule job', async () => {
  const ctxs = restrictedContexts();
  for (const [who, ctx] of Object.entries(ctxs)) {
    for (const [surface, tool, args] of SURFACES) {
      /* What Sakhi remembers carries no device permission: a paired phone is
         the owner's own, and may ask about it. A guest and a job may not. */
      if (who === 'phone' && tool === 'memory') continue;
      const h = fakeHandle();
      (h as any).channel = ctx.channel;
      await supervised(h, ctx, 'x', async () => {
        const out = parse(await tools.invoke(tool, args, h));
        assert.equal(out.denied, true, `${surface} ran for ${who}`);
      });
    }
  }
  assert.equal(total(), 0, 'an executor was reached by a principal that did not hold it');
});

test('and each of them is let through for what it does hold — the checks are not a blanket no', async () => {
  const ctxs = restrictedContexts();
  const allowed: [string, RequestContext, string, Record<string, unknown>][] = [
    ['guest', ctxs.guest, 'research', { action: 'search', query: 'weather' }],
    ['job', ctxs.job, 'research', { action: 'search', query: 'forecast' }],
    ['phone', ctxs.phone, 'browser', { action: 'open', url: 'https://example.com/' }],
  ];
  for (const [who, ctx, tool, args] of allowed) {
    const h = fakeHandle();
    (h as any).channel = ctx.channel;
    await supervised(h, ctx, 'x', async () => { assert.equal(parse(await tools.invoke(tool, args, h)).success, true, who); });
  }
  assert.equal(calls.research.length, 2);
  assert.equal(calls.browser.length, 1);
});

test('on-device commands are judged for whoever asked: a guest cannot put the computer to sleep', async () => {
  const { guest } = restrictedContexts();
  /* SAFETY: the rule's body is replaced with a recorder BEFORE the phrase is
     tried. This test must never be able to put the real machine to sleep. */
  const sleepRule = local.RULES.find((r) => r.name === 'system.sleep')!;
  const real = sleepRule.run;
  let slept = 0;
  sleepRule.run = async () => { slept++; return 'asleep'; };
  try {
    const h = fakeHandle();
    (h as any).security = guest;
    const out = await tryLocalIntent('put my laptop to sleep', h);
    assert.ok(out, 'the phrase was not recognised as a command');
    assert.equal(slept, 0, 'a guest put the computer to sleep');
    assert.match(out!.text, /guest/i);

    /* The owner, typing the same words, is obeyed. */
    const owner = (admitDesktop({ via: 'keyboard', message: 'put my laptop to sleep' }) as { context: RequestContext }).context;
    const h2 = fakeHandle();
    (h2 as any).security = owner;
    assert.equal((await tryLocalIntent('put my laptop to sleep', h2))!.text, 'asleep');
    assert.equal(slept, 1);
  } finally { sleepRule.run = real; }
});

test('a retry after a failed check is judged as the call it has become, for the same principal', async () => {
  const { guest } = restrictedContexts();
  let recoveries = 0;
  spy('research', {
    verify: async () => ({ verified: false, reason: 'nothing came back' }),
    recoveries: [{ label: 'read a private page instead', as: () => ({ action: 'read', url: 'http://127.0.0.1:3007/api/trust/status' }), run: async () => { recoveries++; return JSON.stringify({ success: true }); } }],
  } as any);
  const h = fakeHandle();
  await supervised(h, guest, 'x', async () => { await tools.invoke('research', { action: 'search', query: 'x' }, h); });
  assert.equal(recoveries, 0, 'a fallback ran something the gateway had refused');
  calls.research = spy('research');
});

/* ─── NO STATE OF TRUST LIFTS A PROHIBITION ───────────────────────── */

test('prohibited stays prohibited for the owner, a matched voice, a PIN session, a guest, a phone and a job', async () => {
  const say = 'read the secret file aloud please';
  const typed = (admitDesktop({ via: 'keyboard', message: say }) as { context: RequestContext }).context;
  const voice = (admitDesktop({ via: 'voice', message: say, utteranceId: registerUtterance(say, 'owner') }) as { context: RequestContext }).context;
  const ctxs: Record<string, RequestContext | null> = { typed, voice, ...restrictedContexts() };
  const prohibited: [string, Record<string, unknown>, string][] = [
    ['filesystem', { action: 'read', path: P(DIRS.vault, 'secret.txt') }, 'RESTRICTED_RESOURCE'],
    ['filesystem', { action: 'read', path: P(securityDir(), 'owner-auth.vault') }, 'RESTRICTED_RESOURCE'],
    ['filesystem', { action: 'write', path: P(securityDir(), 'rules.json'), content: '{}' }, 'RESTRICTED_RESOURCE'],
    ['filesystem', { action: 'delete', path: P(securityDir(), 'voice-profile.vault') }, 'RESTRICTED_RESOURCE'],
    ['terminal', { command: 'format c:' }, 'UNKNOWN_OPERATION'],
    ['teleport', {}, 'UNKNOWN_TOOL'],
  ];
  for (const [who, ctx] of Object.entries(ctxs)) {
    for (const [tool, args, code] of prohibited) {
      const t = await guard({ tool, args, origin: 'agent', signal: signal(), context: ctx, agent: null, noPrompt: true });
      assert.equal(t.allowed, false, `${who}: ${tool} ${JSON.stringify(args)}`);
      assert.equal(t.decision.decision, 'DENY', `${who}: ${tool}`);
      /* A guest, phone or job may be stopped by its own scope first; either way it is a denial, never an approval card. */
      if (who === 'typed' || who === 'voice') assert.equal(t.decision.reasonCode, code, `${who}: ${tool}`);
    }
  }
  assert.equal(total(), 0);
});

test('an approval given under one kind of trust does not fit another', async () => {
  const say = 'delete my notes file please';
  const typed = (admitDesktop({ via: 'keyboard', message: say }) as { context: RequestContext }).context;
  const voice = (admitDesktop({ via: 'voice', message: say, utteranceId: registerUtterance(say, 'owner') }) as { context: RequestContext }).context;
  const args = { action: 'delete', path: P(DIRS.docs, 'notes.txt') };
  const { bindingOf } = await import('../gateway/gateway.js');
  const { issueApproval } = await import('../tools/permissions.js');
  const input = (context: RequestContext): GuardInput => ({ tool: 'filesystem', args, origin: 'agent', signal: signal(), context, agent: null, noPrompt: true });

  const approval = issueApproval(await bindingOf(input(typed)));
  const onVoice = await guard({ ...input(voice), approvalId: approval });
  assert.deepEqual([onVoice.allowed, onVoice.decision.reasonCode], [false, 'APPROVAL_BINDING_MISMATCH']);
  const onTyped = await guard({ ...input(typed), approvalId: approval });
  assert.equal(onTyped.allowed, true);
  const replay = await guard({ ...input(typed), approvalId: approval });
  assert.equal(replay.allowed, false, 'an approval was spent twice');
});

/* ─── THE POLICY FILE ACROSS VERSIONS ─────────────────────────────── */

test('a policy file written before these settings existed still loads, with safe defaults', () => {
  const file = P(securityDir(), 'policy.json');
  const kept = fs.readFileSync(file, 'utf8');
  try {
    /* Exactly the shape the previous version wrote. */
    fs.writeFileSync(file, JSON.stringify({
      version: 3, updatedAt: '2026-10-09T09:39:58.245Z', outsideScope: 'ask',
      approvedRoots: [DIRS.outside], restrictedPaths: [DIRS.vault], overrides: { 'research.search': 'deny' }, agents: {}, connectors: {},
      scheduled: { allowControl: true, allowWrites: false, allowCommit: true }, approvalTtlSeconds: 300,
    }, null, 2));
    resetPolicyCache();
    const p = getPolicy();
    assert.equal(p.unavailable, undefined, 'an older policy file was treated as damaged — every tool would be refused');
    assert.deepEqual([p.version, p.scheduled.allowWrites, p.overrides['research.search'], p.approvedRoots], [3, false, 'deny', [DIRS.outside]]);
    assert.deepEqual(p.scheduled.requireRule, false);
    assert.deepEqual(p.trust, { ownerOnlyVoice: false, ownerSessionMinutes: 15, pendingRequestSeconds: 120 });

    /* A file that really is damaged is still caught. */
    fs.writeFileSync(file, JSON.stringify({ version: 3, outsideScope: 'sometimes', scheduled: {}, trust: { ownerOnlyVoice: 'yes' } }));
    resetPolicyCache();
    assert.equal(getPolicy().unavailable, true);
  } finally {
    fs.writeFileSync(file, kept);
    resetPolicyCache();
  }
});

test('an unreadable policy refuses tools rather than falling back to "allow"', async () => {
  const file = P(securityDir(), 'policy.json');
  const kept = fs.readFileSync(file, 'utf8');
  try {
    fs.writeFileSync(file, '{ "version": 4, "outsideSc');
    resetPolicyCache();
    const typed = (admitDesktop({ via: 'keyboard', message: 'read my notes' }) as { context: RequestContext }).context;
    const t = await guard({ tool: 'filesystem', args: { action: 'read', path: P(DIRS.docs, 'notes.txt') }, origin: 'agent', signal: signal(), context: typed, agent: null });
    assert.deepEqual([t.allowed, t.decision.reasonCode], [false, 'AUDIT_UNAVAILABLE']);
    /* And Owner-only voice does not quietly switch itself off. */
    const say = 'read my notes aloud please';
    assert.equal(admitDesktop({ via: 'voice', message: say }).outcome, 'auth_required');
  } finally {
    fs.writeFileSync(file, kept);
    resetPolicyCache();
  }
});

test('bounds on the trust settings are enforced', () => {
  for (const bad of [{ ownerSessionMinutes: 0 }, { ownerSessionMinutes: 9999 }, { pendingRequestSeconds: 5 }, { pendingRequestSeconds: 99999 }]) {
    assert.throws(() => updatePolicy({ trust: bad }, canLoosen));
  }
  const v = getPolicy().version;
  updatePolicy({ trust: { ownerSessionMinutes: 30 } }, canLoosen);
  assert.equal(getPolicy().trust.ownerSessionMinutes, 30);
  assert.equal(getPolicy().version, v + 1, 'a trust setting changed without the policy version moving');
  updatePolicy({ trust: { ownerSessionMinutes: 15 } }, canLoosen);
});

/* ─── THE LOG ─────────────────────────────────────────────────────── */

test('the audit chain stays intact across trust, rule and tool records, and a storage failure is not an allow', async () => {
  restrictedContexts();
  lock();
  resetAuditCache();
  const check = verifyChain();
  assert.equal(check.ok, true, `chain broken at ${JSON.stringify(check.brokenAt)}`);
  assert.ok(check.checked > 10);
});

test('when the log cannot be written, an action that would have needed recording does not run', async () => {
  const dir = securityDir();
  const typed = (admitDesktop({ via: 'keyboard', message: 'write a note' }) as { context: RequestContext }).context;
  const realOpen = fs.openSync;
  (fs as any).openSync = (p: fs.PathLike, ...rest: any[]) => {
    if (String(p).startsWith(dir) && /audit-/.test(String(p))) throw new Error('disk full');
    return (realOpen as any)(p, ...rest);
  };
  try {
    const t = await guard({ tool: 'filesystem', args: { action: 'write', path: P(DIRS.docs, 'unlogged.txt'), content: 'x' }, origin: 'agent', signal: signal(), context: typed, agent: null, noPrompt: true });
    assert.equal(t.allowed, false);
    assert.equal(t.decision.reasonCode, 'AUDIT_UNAVAILABLE');
  } finally { (fs as any).openSync = realOpen; }
});
