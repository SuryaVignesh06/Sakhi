import { DIRS, PIN } from './trust-env.js';
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { guard, setKnownFolders } from '../gateway/gateway.js';
import { updatePolicy, resetPolicyCache } from '../gateway/policy.js';
import { canLoosen } from '../gateway/catalog.js';
import { queryAudit } from '../gateway/audit.js';
import { db } from '../db/client.js';
import { tools } from '../tools/registry.js';
import { listPending, setAutonomy } from '../tools/permissions.js';
import { jobs, type Job } from '../scheduler/jobs.js';
import { judgeRun, runRuleNow, syncRuleJobs, _runner } from '../scheduler/runner.js';
import {
  approveRule, editRule, getRule, proposeRule, revokeRule, suspendRule, type RuleSpec,
} from '../learning/rules.js';
import { admitScheduled, supervised } from '../trust/supervisor.js';
import type { RequestContext } from '../trust/context.js';
import { setPin } from '../trust/pin.js';
import { lock } from '../trust/session.js';
import type { RequestHandle } from '../orchestrator/orchestrator.js';
import { fakeHandle } from './helpers.js';
import { parse, resetTrust, sleep, spy } from './trust-helpers.js';

/* Work Sakhi does while the owner is away. Every run here goes through the
   real runner, the real Security Supervisor and the real gateway; only the
   planner (which needs a model) and the tools' bodies are stand-ins. */

const P = (...parts: string[]) => path.join(...parts);
const OWNER = { kind: 'user' as const, id: 'local-user', label: 'You (this computer)' };
const signal = () => new AbortController().signal;

let fsCalls: any[];
let researchCalls: any[];
let browserCalls: any[];
let desktopCalls: any[];
let createCalls: any[];
let fsRespond: (args: any) => unknown = () => ({ success: true, content: 'ok' });

before(() => {
  setKnownFolders({ Documents: DIRS.docs, Downloads: DIRS.downloads });
  resetPolicyCache();
  updatePolicy({ restrictedPaths: [DIRS.vault], outsideScope: 'deny' }, canLoosen);
  fsCalls = spy('filesystem', {}, (a) => fsRespond(a));
  researchCalls = spy('research');
  browserCalls = spy('browser');
  desktopCalls = spy('desktop');
  createCalls = spy('create_file');
  /* The runner opens a conversation for each run; nothing else touches the database. */
  (db as any).newConversation = async () => ({ id: `convo-${crypto.randomUUID()}` });
});

beforeEach(async () => {
  resetTrust();
  setAutonomy('assisted');
  updatePolicy({ scheduled: { allowControl: true, allowWrites: true, allowCommit: true, requireRule: false } }, canLoosen);
  for (const c of [fsCalls, researchCalls, browserCalls, desktopCalls, createCalls]) c.length = 0;
  fsRespond = () => ({ success: true, content: 'ok' });
  jobs._reset();
  try { fs.unlinkSync(process.env.SAKHI_JOBS_FILE!); } catch { /* none */ }
  _runner.setExecute(null);
});

const spec = (over: Partial<RuleSpec> = {}): Partial<RuleSpec> => ({
  name: 'Morning notes summary', kind: 'workflow', objective: 'Summarise the notes in my documents folder',
  operations: ['filesystem.read', 'filesystem.list'], paths: [DIRS.docs], hosts: [], maxRisk: 'low', confirm: 'writes',
  limits: { maxActions: 6, maxMinutes: 5, maxRetries: 0 }, trigger: { type: 'manual' }, ...over,
});

function activeRule(over: Partial<RuleSpec> = {}) {
  const r = proposeRule({ spec: spec(over), reason: 'test', author: { kind: 'learning-agent', id: 'learning', label: 'Learning Agent' }, provenance: { source: 'learning', observations: [] } });
  return approveRule(r.id, 1, OWNER, 'pin');
}

/** Puts a rule-bound job on the list, due now, and runs it through the real runner. */
async function run(ruleId: string | undefined, ruleVersion: number | undefined, script: (h: RequestHandle) => Promise<string>, over: Partial<Job> = {}): Promise<Job> {
  _runner.setExecute(async (h) => ({ text: await script(h) }));
  const job = await jobs.add({ kind: 'task', title: 'Morning notes summary', instruction: 'Summarise the notes in my documents folder', runAt: new Date(Date.now() - 1000).toISOString(), repeat: null, ruleId, ruleVersion, ...over });
  await _runner.runJob(job);
  return (await jobs.get(job.id))!;
}

const readNotes = (h: RequestHandle) => tools.invoke('filesystem', { action: 'read', path: P(DIRS.docs, 'notes.txt') }, h);

/* ─── IT RUNS, WITHIN THE RULE ────────────────────────────────────── */

test('an approved low-risk task runs with nobody there, and its outcome is read from what happened', async () => {
  const rule = activeRule();
  const job = await run(rule.id, 1, async (h) => {
    assert.equal(parse(await tools.invoke('filesystem', { action: 'list', path: DIRS.docs }, h)).success, true);
    assert.equal(parse(await readNotes(h)).success, true);
    return 'Status: done — summarised two notes';
  });
  assert.equal(job.status, 'done');
  assert.deepEqual(job.evidence, { allowed: 2, succeeded: 2, failed: 0, denied: 0, effects: 0 });
  assert.match(job.result!, /2 of 2 actions completed/);
  assert.equal(fsCalls.length, 2);
  assert.equal(listPending().length, 0, 'an unattended run raised an approval card');

  const stats = getRule(rule.id)!.stats;
  assert.deepEqual([stats.runs, stats.succeeded, stats.failed], [1, 1, 0]);
  const log = queryAudit({ limit: 100 }).entries;
  const reads = log.filter((e) => e.tool === 'filesystem');
  assert.ok(reads.length === 2 && reads.every((e) => e.principal.kind === 'scheduled-job'), 'the run was not recorded as a scheduled job');
  assert.ok(log.some((e) => e.tool === 'supervisor' && e.operation === 'admit.scheduled' && e.decision === 'ALLOW'));
  assert.ok(log.some((e) => e.tool === 'autonomy' && e.operation === 'run.done'));
});

test('every step is judged on its own: a permitted first action does not carry the rest', async () => {
  const rule = activeRule();
  const seen: string[] = [];
  const job = await run(rule.id, 1, async (h) => {
    seen.push(parse(await readNotes(h)).success ? 'ok' : 'no');
    /* Then the plan wanders: a different operation, a different folder, a different tool, a site. */
    for (const [tool, args] of [
      ['filesystem', { action: 'write', path: P(DIRS.docs, 'out.txt'), content: 'x' }],
      ['filesystem', { action: 'read', path: P(DIRS.downloads, 'a.txt') }],
      ['research', { action: 'search', query: 'anything' }],
      ['browser', { action: 'open', url: 'https://example.com/' }],
      ['filesystem', { action: 'delete', path: P(DIRS.docs, 'notes.txt') }],
      ['filesystem', { action: 'read', path: P(DIRS.vault, 'secret.txt') }],
    ] as [string, any][]) {
      seen.push(parse(await tools.invoke(tool, args, h)).reasonCode);
    }
    return 'Status: done — all finished';
  });
  assert.deepEqual(seen, ['ok', 'RULE_SCOPE_VIOLATION', 'RULE_SCOPE_VIOLATION', 'RULE_SCOPE_VIOLATION', 'RULE_SCOPE_VIOLATION', 'RULE_SCOPE_VIOLATION', 'RESTRICTED_RESOURCE']);
  assert.equal(fsCalls.length, 1, 'something outside the rule reached its executor');
  assert.equal(researchCalls.length + browserCalls.length, 0);
  /* The agent said "done". It was not. */
  assert.equal(job.status, 'failed');
  assert.match(job.result!, /^Stopped: /);
  assert.equal(job.evidence!.denied, 6);
});

test('a rule limits how many actions one run may take', async () => {
  const rule = activeRule({ limits: { maxActions: 2, maxMinutes: 5, maxRetries: 0 } });
  const codes: string[] = [];
  const job = await run(rule.id, 1, async (h) => {
    for (let i = 0; i < 4; i++) { const out = parse(await readNotes(h)); codes.push(out.success ? 'ok' : out.reasonCode); }
    return 'Status: done — read it four times';
  });
  assert.deepEqual(codes, ['ok', 'ok', 'RULE_LIMIT_REACHED', 'RULE_LIMIT_REACHED']);
  assert.equal(fsCalls.length, 2);
  assert.equal(job.status, 'failed');
});

test('a rule limits which sites a run may reach', async () => {
  const rule = activeRule({ operations: ['browser.open'], paths: [], hosts: ['example.com'] });
  const codes: string[] = [];
  await run(rule.id, 1, async (h) => {
    for (const url of ['https://example.com/a', 'https://evil.example.net/', 'https://example.com.attacker.io/']) {
      const out = parse(await tools.invoke('browser', { action: 'open', url }, h));
      codes.push(out.success ? 'ok' : out.reasonCode);
    }
    return 'Status: done — opened';
  });
  assert.deepEqual(codes, ['ok', 'RULE_SCOPE_VIOLATION', 'RULE_SCOPE_VIOLATION']);
  assert.equal(browserCalls.length, 1);
});

/* ─── IT STOPS WHEN IT SHOULD ─────────────────────────────────────── */

test('an action that needs the owner pauses the run — it is not done, and nothing times out into a yes', async () => {
  const rule = activeRule({ operations: ['filesystem.read', 'filesystem.write'], maxRisk: 'medium', confirm: 'writes' });
  const job = await run(rule.id, 1, async (h) => {
    await readNotes(h);
    const w = parse(await tools.invoke('filesystem', { action: 'write', path: P(DIRS.docs, 'summary.md'), content: 'x' }, h));
    assert.deepEqual([w.denied, w.reasonCode], [true, 'NEEDS_USER']);
    return 'Status: done — wrote the summary';       // it did not
  });
  assert.equal(job.status, 'needs_you');
  assert.equal(job.waiting?.operation, 'filesystem.write');
  assert.match(job.result!, /^Waiting for you:/);
  assert.equal(fsCalls.length, 1, 'the write ran without the owner');
  assert.equal(fs.existsSync(P(DIRS.docs, 'summary.md')), false);

  /* Time passes. Nothing changes: no card was left behind to expire into approval. */
  assert.equal(listPending().length, 0);
  await sleep(60);
  assert.equal((await jobs.get(job.id))!.status, 'needs_you');
  assert.equal(fsCalls.length, 1);
  assert.ok(queryAudit({ limit: 100 }).entries.some((e) => e.tool === 'autonomy' && e.operation === 'run.needs_you' && e.decision === 'REQUIRE_APPROVAL'));
});

test('a rule approved to write without asking does write — inside its folder, and nowhere else', async () => {
  const rule = activeRule({ operations: ['filesystem.read', 'filesystem.write'], maxRisk: 'medium', confirm: 'never' });
  const job = await run(rule.id, 1, async (h) => {
    assert.equal(parse(await tools.invoke('filesystem', { action: 'write', path: P(DIRS.docs, 'fresh.md'), content: 'x' }, h)).success, true);
    assert.equal(parse(await tools.invoke('filesystem', { action: 'write', path: P(DIRS.downloads, 'fresh.md'), content: 'x' }, h)).reasonCode, 'RULE_SCOPE_VIOLATION');
    /* Replacing a file that exists is destroying it: always the owner's call. */
    assert.equal(parse(await tools.invoke('filesystem', { action: 'write', path: P(DIRS.docs, 'notes.txt'), content: 'x' }, h)).reasonCode, 'NEEDS_USER');
    return 'Status: done — wrote';
  });
  assert.equal(fsCalls.length, 1);
  assert.equal(job.status, 'needs_you');
  assert.equal(job.evidence!.effects, 1);
});

test('the owner\'s "scheduled tasks may not…" switches still apply inside a rule', async () => {
  const rule = activeRule({ operations: ['filesystem.read', 'filesystem.write'], maxRisk: 'medium', confirm: 'never' });
  updatePolicy({ scheduled: { allowWrites: false } }, canLoosen);
  await run(rule.id, 1, async (h) => {
    assert.equal(parse(await tools.invoke('filesystem', { action: 'write', path: P(DIRS.docs, 'fresh2.md'), content: 'x' }, h)).reasonCode, 'NEEDS_USER');
    return 'Status: done — x';
  });
  assert.equal(fsCalls.length, 0);
});

test('a rule that is revoked, suspended or edited mid-run stops at the very next action', async () => {
  for (const change of ['revoke', 'suspend', 'narrow'] as const) {
    fsCalls.length = 0;
    const rule = activeRule();
    const codes: string[] = [];
    const job = await run(rule.id, 1, async (h) => {
      codes.push(parse(await readNotes(h)).success ? 'ok' : 'no');
      if (change === 'revoke') revokeRule(rule.id, OWNER);
      if (change === 'suspend') suspendRule(rule.id, OWNER);
      if (change === 'narrow') editRule(rule.id, { operations: ['filesystem.list'] }, OWNER);   // takes effect now, as version 2
      codes.push(parse(await readNotes(h)).reasonCode);
      return 'Status: done — both read';
    });
    assert.deepEqual(codes, ['ok', 'RULE_NOT_ACTIVE'], change);
    assert.equal(fsCalls.length, 1, change);
    assert.equal(job.status, 'failed', change);
  }
});

test('a run does not start when its rule is revoked, expired, changed, or was never approved', async () => {
  const notRun = async (ruleId: string, version: number, why: RegExp) => {
    let entered = false;
    const job = await run(ruleId, version, async () => { entered = true; return 'Status: done — x'; });
    assert.equal(entered, false, 'the run started');
    assert.equal(job.status, 'cancelled');
    assert.match(job.result!, why);
  };

  const revoked = activeRule(); revokeRule(revoked.id, OWNER);
  await notRun(revoked.id, 1, /revoked/);

  const expired = activeRule({ expiresAt: new Date(Date.now() + 60_000).toISOString() });
  const real = Date.now;
  Date.now = () => real() + 120_000;
  try { await notRun(expired.id, 1, /expired|review date/); } finally { Date.now = real; }

  const moved = activeRule();
  editRule(moved.id, { operations: ['filesystem.list'] }, OWNER);          // the approved version is now 2
  await notRun(moved.id, 1, /changed after/);

  const never = proposeRule({ spec: spec(), reason: 't', author: { kind: 'learning-agent', id: 'l', label: 'Learning Agent' }, provenance: { source: 'learning', observations: [] } });
  await notRun(never.id, 1, /suggested/);

  await notRun('00000000-0000-4000-8000-000000000000', 1, /no longer exists/);
  assert.equal(fsCalls.length, 0);
});

test('with "require a rule" on, a scheduled task with no rule behind it does not run', async () => {
  updatePolicy({ scheduled: { requireRule: true } }, canLoosen);
  let entered = false;
  const job = await run(undefined, undefined, async () => { entered = true; return 'Status: done — x'; });
  assert.equal(entered, false);
  assert.equal(job.status, 'cancelled');
  assert.match(job.result!, /approved rule/);

  /* Off (the default): a task the owner scheduled themselves still runs, under the scheduled-task switches. */
  updatePolicy({ scheduled: { requireRule: false } }, canLoosen);
  const legacy = await run(undefined, undefined, async (h) => { await readNotes(h); return 'Status: done — read'; });
  assert.equal(legacy.status, 'done');
  /* …and high-risk is still refused for it, with nobody to ask. */
  const risky = await run(undefined, undefined, async (h) => {
    assert.equal(parse(await tools.invoke('filesystem', { action: 'delete', path: P(DIRS.docs, 'notes.txt') }, h)).reasonCode, 'NEEDS_USER');
    return 'Status: done — deleted';
  });
  assert.equal(risky.status, 'needs_you');
});

test('a job that is not due, already ran, or was cancelled is not run', async () => {
  const rule = activeRule();
  let entered = 0;
  _runner.setExecute(async () => { entered++; return { text: 'Status: done — x' }; });
  const future = await jobs.add({ kind: 'task', title: 't', instruction: 'i', runAt: new Date(Date.now() + 3_600_000).toISOString(), repeat: null, ruleId: rule.id, ruleVersion: 1 });
  await _runner.runJob(future);
  const cancelled = await jobs.add({ kind: 'task', title: 't', instruction: 'i', runAt: new Date(Date.now() - 1000).toISOString(), repeat: null, ruleId: rule.id, ruleVersion: 1 });
  await jobs.update(cancelled.id, { status: 'cancelled' });
  await _runner.runJob(cancelled);
  const once = await jobs.add({ kind: 'task', title: 't', instruction: 'i', runAt: new Date(Date.now() - 1000).toISOString(), repeat: null, ruleId: rule.id, ruleVersion: 1 });
  await Promise.all([_runner.runJob(once), _runner.runJob(once), _runner.runJob(once)]);
  await _runner.runJob(once);
  assert.equal(entered, 1, 'a job was started more than once');
  assert.equal((await jobs.get(future.id))!.status, 'scheduled');
  assert.equal((await jobs.get(cancelled.id))!.status, 'cancelled');
});

test('locking Sakhi does not stop work the owner approved in advance', async () => {
  await setPin(PIN, { firstTime: true });
  const rule = activeRule();
  lock();
  const job = await run(rule.id, 1, async (h) => { assert.equal(parse(await readNotes(h)).success, true); return 'Status: done — read'; });
  assert.equal(job.status, 'done');
});

test('a rule-bound run does not see the owner\'s memory, and cannot use the memory tool', async () => {
  const rule = activeRule();
  let ctx: RequestContext | undefined;
  spy('memory');
  await run(rule.id, 1, async (h) => {
    ctx = h.security;
    assert.equal(parse(await tools.invoke('memory', { action: 'list' }, h)).reasonCode, 'RULE_SCOPE_VIOLATION');
    return 'Status: done — x';
  });
  assert.deepEqual(ctx!.privacy, { memory: false, history: false, schedule: false });
  assert.deepEqual(ctx!.rule, { id: rule.id, version: 1 });
  assert.equal(ctx!.principal.kind, 'scheduled-job');
});

/* ─── HOW AN OUTCOME IS JUDGED ────────────────────────────────────── */

const facts = (over: Partial<Parameters<typeof judgeRun>[0]> = {}) =>
  ({ cancelled: false, text: 'Status: done — finished everything', rule: { maxMinutes: 5 }, ...over });
const ledger = (allowed: number, succeeded: number, over: object = {}) => ({ allowed, succeeded, failed: allowed - succeeded, effects: 0, denied: [], ...over });

test('the agent saying "done" is a claim: when nothing it tried completed, the run failed', () => {
  assert.equal(judgeRun(facts({ ledger: ledger(3, 3) })).status, 'done');
  const lied = judgeRun(facts({ ledger: ledger(3, 0) }));
  assert.equal(lied.status, 'failed');
  assert.match(lied.result, /reported success, but none of its 3 actions completed/);
});

test('running out of time is a failure, never an approval', () => {
  const j = judgeRun(facts({ cancelled: true, ledger: ledger(2, 2), text: '' }));
  assert.deepEqual([j.status, j.retryable], ['failed', false]);
  assert.match(j.result, /5-minute limit/);
});

test('a question, or something only the owner may approve, is "waiting" — ahead of whatever the agent says', () => {
  assert.equal(judgeRun(facts({ asked: 'Which profile?' })).status, 'needs_you');
  const waits = judgeRun(facts({ ledger: ledger(1, 1, { denied: [{ key: 'filesystem.write', reasonCode: 'NEEDS_USER', message: 'Needs you: Write a file.' }] }) }));
  assert.deepEqual([waits.status, waits.waiting?.operation, waits.retryable], ['needs_you', 'filesystem.write', false]);
  const refused = judgeRun(facts({ ledger: ledger(1, 1, { denied: [{ key: 'filesystem.read', reasonCode: 'RULE_SCOPE_VIOLATION', message: 'outside' }] }) }));
  assert.equal(refused.status, 'failed');
});

test('a failed run is retried only when it changed and sent nothing', () => {
  assert.equal(judgeRun(facts({ error: 'model unavailable', ledger: ledger(2, 2) })).retryable, true);
  assert.equal(judgeRun(facts({ error: 'model unavailable', ledger: ledger(2, 2, { effects: 1 }) })).retryable, false, 'a run that already wrote something would be repeated');
  assert.equal(judgeRun(facts({ text: 'Status: not done — the site was down', ledger: ledger(1, 1, { effects: 2 }) })).retryable, false);
});

test('through the runner: a failure that changed something is not retried; one that did not is, once', async () => {
  /* It wrote a file, then the run blew up. */
  const writes = activeRule({ operations: ['filesystem.read', 'filesystem.write'], maxRisk: 'medium', confirm: 'never', limits: { maxActions: 6, maxMinutes: 5, maxRetries: 2 } });
  const a = await run(writes.id, 1, async (h) => {
    await tools.invoke('filesystem', { action: 'write', path: P(DIRS.docs, 'once.md'), content: 'x' }, h);
    throw new Error('the model went away');
  });
  assert.equal(a.status, 'failed');
  let queued = (await jobs.list()).filter((j) => j.ruleId === writes.id && j.status === 'scheduled');
  assert.equal(queued.length, 0, 'a run that had already written a file was queued to run again');
  assert.equal(fsCalls.filter((c) => c.action === 'write').length, 1);

  /* It only read, then blew up: one more try, marked as such. */
  const reads = activeRule({ limits: { maxActions: 6, maxMinutes: 5, maxRetries: 1 } });
  const b = await run(reads.id, 1, async (h) => { await readNotes(h); throw new Error('the model went away'); });
  assert.match(b.result!, /trying once more/);
  queued = (await jobs.list()).filter((j) => j.ruleId === reads.id && j.status === 'scheduled');
  assert.deepEqual(queued.map((j) => j.attempt), [1]);

  /* The retry fails the same way: it is not tried a third time. */
  _runner.setExecute(async (h) => { await readNotes(h); throw new Error('the model went away'); });
  await jobs.update(queued[0].id, { runAt: new Date(Date.now() - 1000).toISOString() });
  await _runner.runJob(queued[0]);
  assert.equal((await jobs.get(queued[0].id))!.status, 'failed');
  assert.equal((await jobs.list()).filter((j) => j.ruleId === reads.id && j.status === 'scheduled').length, 0);
});

test('a tool that reports its own failure is a failed action, not a completed one', async () => {
  const rule = activeRule();
  fsRespond = () => ({ success: false, error: 'the file could not be opened' });
  const job = await run(rule.id, 1, async (h) => { await readNotes(h); return 'Status: done — summarised'; });
  assert.deepEqual([job.evidence!.allowed, job.evidence!.succeeded, job.evidence!.failed], [1, 0, 1]);
  assert.equal(job.status, 'failed');
});

/* ─── RULES ON THE CLOCK ──────────────────────────────────────────── */

test('an active scheduled rule has exactly one waiting job; suspending or revoking it removes the job', async () => {
  const rule = activeRule({ trigger: { type: 'schedule', time: '07:30', repeat: 'daily' } });
  await syncRuleJobs();
  await syncRuleJobs();
  let waiting = (await jobs.list()).filter((j) => j.ruleId === rule.id && j.status === 'scheduled');
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0].ruleVersion, 1);
  assert.equal(new Date(waiting[0].runAt).getHours() * 60 + new Date(waiting[0].runAt).getMinutes(), 7 * 60 + 30);
  assert.ok(new Date(waiting[0].runAt).getTime() > Date.now());

  suspendRule(rule.id, OWNER);
  await syncRuleJobs();
  waiting = (await jobs.list()).filter((j) => j.ruleId === rule.id && j.status === 'scheduled');
  assert.equal(waiting.length, 0);
});

test('a manual rule can be run now — still unattended, still bound to the rule', async () => {
  const rule = activeRule();
  let principal = '';
  _runner.setExecute(async (h) => { principal = h.security!.principal.kind; await readNotes(h); return { text: 'Status: done — read' }; });
  const job = await runRuleNow(rule.id);
  for (let i = 0; i < 100 && (await jobs.get(job.id))!.status !== 'done'; i++) await sleep(20);
  assert.equal((await jobs.get(job.id))!.status, 'done');
  assert.equal(principal, 'scheduled-job');
  await assert.rejects(() => runRuleNow('00000000-0000-4000-8000-000000000000'), /not in force/);
});

test('telling the owner is not asking them: a notification changes nothing about what may run', async () => {
  const rule = activeRule({ operations: ['filesystem.read', 'filesystem.write'], maxRisk: 'medium', confirm: 'writes' });
  const { hub } = await import('../events/emitter.js');
  const sent: string[] = [];
  const realEmit = hub.emit.bind(hub);
  (hub as any).emit = (type: string, payload: any, channel?: string) => { if (type === 'notification') sent.push(payload.message); return realEmit(type as any, payload, channel); };
  try {
    const job = await run(rule.id, 1, async (h) => {
      await tools.invoke('filesystem', { action: 'write', path: P(DIRS.docs, 'n.md'), content: 'x' }, h);
      return 'Status: done — x';
    });
    assert.equal(job.status, 'needs_you');
    assert.ok(sent.some((m) => /needs you/i.test(m)), 'the owner was not told');
  } finally { (hub as any).emit = realEmit; }
  assert.equal(fsCalls.length, 0);
  /* A context for the same rule, afterwards, is judged from scratch — the notification granted nothing. */
  const again = admitScheduled({ id: 'after', title: 't', ruleId: rule.id, ruleVersion: 1 }) as { context: RequestContext };
  const h = fakeHandle();
  await supervised(h, again.context, 'x', async () => {
    const t = await guard({ tool: 'filesystem', args: { action: 'write', path: P(DIRS.docs, 'n.md'), content: 'x' }, origin: 'agent', signal: signal(), context: again.context, agent: null, correlationId: h.id });
    assert.deepEqual([t.allowed, t.decision.reasonCode], [false, 'NEEDS_USER']);
  });
});
