import { execFile } from 'node:child_process';
import { hub } from '../events/emitter.js';
import { orchestrator, type RequestHandle } from '../orchestrator/orchestrator.js';
import { db } from '../db/client.js';
import { events } from '../workspace/store.js';
import { jobs, type Job, type JobStatus } from './jobs.js';
import { friendlyWhen, type Schedule } from './when.js';
import { JOB_CHANNEL_PREFIX } from './channel.js';
import { verdict } from './verdict.js';
import { admitScheduled, ledgerFor, supervised, type Ledger } from '../trust/supervisor.js';
import type { RequestContext } from '../trust/context.js';
import { approvedSpec, expireDue, getRule, listRules, onRulesChanged, recordRun } from '../learning/rules.js';
import { logTrust } from '../trust/vault.js';
import { policyFileExists, updatePolicy } from '../gateway/policy.js';

/**
 * Runs scheduled jobs when their time comes — with the user at the computer
 * or not — and tells them how it went.
 *
 * A job runs as an ordinary turn: the same planner, agents and tools as a
 * typed message, so anything Sakhi can do while watched it can do on a
 * schedule. What changes is that nobody is there to answer:
 *
 *   - A question back (ask_user, "which Chrome profile?") ends the run as
 *     `needs_you`, with the question kept for when the user returns.
 *   - Scheduling a job is consent to the ordinary actions it implies —
 *     typing, clicking, submitting a form. Destructive actions (deleting,
 *     overwriting) still need a human and stop the run instead. See
 *     tools/registry.ts.
 *   - Its events go on their own `job:<id>` channel, so a run never paints
 *     over whatever the user has open in the main chat. Only the result is
 *     announced there.
 *
 * Jobs run one at a time. There is one mouse, one keyboard and one browser.
 *
 * ── Runs bound to a rule ────────────────────────────────────────────
 * A job created from an approved rule (learning/rules.ts) carries the rule's
 * id and version. Before it starts the Security Supervisor checks the rule is
 * still in force; while it runs the gateway checks every action against the
 * rule as it stands at that moment; and when it ends, how it went is read
 * from the gateway's ledger of what actually happened, with the agent's own
 * "Status: done" treated as a claim to be checked rather than the answer.
 *
 * A run that reaches something only the owner may approve stops there and
 * waits as `needs_you`. Nothing times out into a yes: the owner re-runs it
 * while present, or it stays stopped.
 */

const TICK_MS = 15_000;
/** A job this far past its time when Sakhi comes back still runs; older is `missed`. */
const GRACE_MS = 6 * 3_600_000;
const RUN_CEILING_MS = 15 * 60_000;


/** Appended to the system prompt of an unattended run. */
export const UNATTENDED_BRIEF =
  'This is a SCHEDULED TASK the user set up earlier. They are probably away from the computer ' +
  'right now, so nobody can answer questions or click anything for you. Carry the task out ' +
  'completely, end to end, using your tools — do not just describe what you would do. Only if ' +
  'something is genuinely impossible without the user (a missing password, a choice only they ' +
  'can make) ask a question, and the run will stop there.\n\n' +
  'Finish with one last line in exactly this form:\n' +
  'Status: done — <one sentence on what you did>\n' +
  'or\n' +
  'Status: not done — <one sentence on what stopped you>';

/* Events in the calendar the user wrote for Sakhi: "Sakhi: register for …". */
const CALENDAR_TASK = /^\s*sakhi\s*[:,\-–]\s*(.+)$/i;

const titleOf = (instruction: string) => {
  const t = instruction.replace(/\s+/g, ' ').trim();
  const cut = t.length > 70 ? `${t.slice(0, 70).replace(/\s+\S*$/, '')}…` : t;
  return cut.charAt(0).toUpperCase() + cut.slice(1);
};

/** Puts a job on the list, and on the calendar so it can be seen and moved. */
export async function scheduleJob(s: Schedule): Promise<Job> {
  const title = titleOf(s.instruction);
  let eventId: string | undefined;
  try {
    const ev = await events.create({
      title: s.kind === 'remind' ? `Reminder: ${title}` : `Sakhi: ${title}`,
      startsAt: s.runAt,
      notes: s.kind === 'remind'
        ? 'Sakhi will remind you.'
        : 'Sakhi will do this at this time, even if you are away, and report back.',
    });
    eventId = ev.id;
  } catch (e) {
    /* The job still runs without its calendar entry. */
    console.warn('[scheduler] no calendar entry:', (e as Error).message);
  }
  return jobs.add({ kind: s.kind, title, instruction: s.instruction, runAt: s.runAt.toISOString(), repeat: s.repeat, eventId });
}

export async function cancelJob(id: string): Promise<Job | undefined> {
  const job = await jobs.get(id);
  if (!job || job.status !== 'scheduled') return job;
  if (job.eventId) await events.remove(job.eventId).catch(() => {});
  return jobs.update(id, { status: 'cancelled', finishedAt: new Date().toISOString(), seen: true });
}

/* ─── Reporting ─────────────────────────────────────────────────────── */

const LEVEL: Record<JobStatus, 'success' | 'warn' | 'error' | 'info'> = {
  done: 'success', needs_you: 'warn', failed: 'error', missed: 'warn',
  scheduled: 'info', running: 'info', cancelled: 'info',
};

function headline(job: Job): string {
  if (job.kind === 'remind') return `Reminder: ${job.instruction}`;
  const lead =
    job.status === 'done' ? 'Scheduled task done'
    : job.status === 'needs_you' ? 'Scheduled task needs you'
    : job.status === 'missed' ? 'Scheduled task missed'
    : 'Scheduled task failed';
  const why = (job.result ?? '').replace(/\s+/g, ' ').trim().slice(0, 220);
  return `${lead}: ${job.title}${why ? ` — ${why}` : ''}`;
}

/** Best effort: a Windows toast, so a result is seen with Sakhi minimised. */
function toast(title: string, body: string) {
  if (process.platform !== 'win32' || process.env.SAKHI_NO_TOAST) return;
  const esc = (s: string) => s.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`).slice(0, 240);
  const xml = `<toast><visual><binding template="ToastGeneric"><text>${esc(title)}</text><text>${esc(body)}</text></binding></visual></toast>`;
  const script =
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null;' +
    '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null;' +
    '$x = New-Object Windows.Data.Xml.Dom.XmlDocument;' +
    `$x.LoadXml('${xml.replace(/'/g, "''")}');` +
    /* PowerShell's own app id: toasts need a registered one and this always is. */
    "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($x))";
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true }, () => {});
}

/** Tells every open Sakhi window; unseen if none is open, so it is told on the next connect. */
function announce(job: Job) {
  const message = headline(job);
  hub.emit('notification', { level: LEVEL[job.status], message });
  const seen = hub.clientCount > 0;
  void jobs.update(job.id, { seen });
  toast(job.kind === 'remind' ? 'Sakhi reminder' : 'Sakhi', message);
}

/** Called when a window connects: anything that finished while it was closed. */
export async function announceUnseen(): Promise<void> {
  for (const job of await jobs.list()) {
    if (job.seen || job.status === 'scheduled' || job.status === 'running') continue;
    hub.emit('notification', { level: LEVEL[job.status], message: `While you were away — ${headline(job)}` });
    await jobs.update(job.id, { seen: true });
  }
}

/* ─── Running ───────────────────────────────────────────────────────── */

async function finish(job: Job, status: JobStatus, result: string) {
  const updated = await jobs.update(job.id, { status, result, finishedAt: new Date().toISOString() });
  if (!updated) return;
  if (updated.eventId) {
    const mark = status === 'done' ? 'Done' : status === 'needs_you' ? 'Needs you' : status === 'missed' ? 'Missed' : 'Not done';
    await events.update(updated.eventId, { notes: `${mark} — ${result}` }).catch(() => {});
  }
  announce(updated);
  await scheduleNext(updated);
}

async function scheduleNext(job: Job) {
  if (!job.repeat) return;
  const step = job.repeat === 'daily' ? 86_400_000 : 7 * 86_400_000;
  let next = new Date(job.runAt).getTime() + step;
  while (next <= Date.now()) next += step;
  if (job.ruleId) {
    /* The next run is put on the clock under whatever version is approved
       NOW — and not at all if the rule has stopped being in force. */
    const rule = getRule(job.ruleId);
    const spec = rule && approvedSpec(rule);
    if (!rule || rule.state !== 'ACTIVE' || !spec || spec.trigger.type !== 'schedule') return;
    await jobs.add({
      kind: 'task', title: titleOf(spec.name), instruction: spec.objective, runAt: new Date(next).toISOString(),
      repeat: spec.trigger.repeat, ruleId: rule.id, ruleVersion: rule.approvedVersion!,
    });
    return;
  }
  await scheduleJob({ kind: job.kind, instruction: job.instruction, runAt: new Date(next), repeat: job.repeat });
}

/* ─── Rules on the clock ────────────────────────────────────────────── */

function nextAt(time: string, from = Date.now()): Date {
  const [hh, mm] = time.split(':').map(Number);
  const d = new Date(from);
  d.setHours(hh, mm, 0, 0);
  if (d.getTime() <= from) d.setDate(d.getDate() + 1);
  return d;
}

let syncing: Promise<void> = Promise.resolve();
/**
 * Keeps the job list in step with the rules: one waiting job for each active
 * scheduled rule, on its approved version, and none for a rule that has been
 * suspended, revoked or has expired.
 */
export function syncRuleJobs(): Promise<void> {
  syncing = syncing.then(async () => {
    expireDue();
    const rules = new Map(listRules().map((r) => [r.id, r]));
    const waiting = (await jobs.list()).filter((j) => j.ruleId && j.status === 'scheduled');
    for (const job of waiting) {
      const rule = rules.get(job.ruleId!);
      const spec = rule && approvedSpec(rule);
      const live = rule?.state === 'ACTIVE' && spec?.trigger.type === 'schedule';
      if (!live || job.ruleVersion !== rule!.approvedVersion) {
        await jobs.update(job.id, {
          status: 'cancelled', finishedAt: new Date().toISOString(), seen: true,
          result: live ? 'Replaced: its rule changed.' : 'Its rule is no longer in force.',
        });
      }
    }
    const still = new Set((await jobs.list()).filter((j) => j.ruleId && (j.status === 'scheduled' || j.status === 'running')).map((j) => j.ruleId));
    for (const rule of rules.values()) {
      const spec = approvedSpec(rule);
      if (rule.state !== 'ACTIVE' || !spec || spec.kind !== 'workflow' || spec.trigger.type !== 'schedule' || still.has(rule.id)) continue;
      await jobs.add({
        kind: 'task', title: titleOf(spec.name), instruction: spec.objective,
        runAt: nextAt(spec.trigger.time).toISOString(), repeat: spec.trigger.repeat,
        ruleId: rule.id, ruleVersion: rule.approvedVersion!,
      });
    }
  }).catch((e) => console.warn('[scheduler] rule sync:', (e as Error).message));
  return syncing;
}

/** Runs an approved rule once, now — unattended, and bound to the rule like any scheduled run of it. */
export async function runRuleNow(ruleId: string): Promise<Job> {
  const rule = getRule(ruleId);
  const spec = rule && approvedSpec(rule);
  if (!rule || rule.state !== 'ACTIVE' || !spec || spec.kind !== 'workflow') throw new Error('That rule is not in force.');
  const job = await jobs.add({
    kind: 'task', title: titleOf(spec.name), instruction: spec.objective, runAt: new Date().toISOString(), repeat: null,
    ruleId: rule.id, ruleVersion: rule.approvedVersion!,
  });
  void tick();
  return job;
}

/**
 * Runs a stopped task again with the owner present, as an ordinary turn of
 * theirs: approval cards appear, and every action is judged afresh. This is
 * the only way a `needs_you` run goes further — nothing resumes it unasked.
 */
export async function rerunAttended(id: string): Promise<{ instruction: string } | null> {
  const job = await jobs.get(id);
  if (!job || job.kind !== 'task' || (job.status !== 'needs_you' && job.status !== 'failed')) return null;
  await jobs.update(id, { seen: true });
  return { instruction: job.instruction };
}

/** Refusals that mean "the owner has to decide", as opposed to "this is not allowed". */
const WAITS_FOR_OWNER = new Set(['NEEDS_USER', 'OWNER_AUTH_REQUIRED', 'APPROVAL_REQUIRED', 'APPROVAL_EXPIRED', 'OUTSIDE_APPROVED_SCOPE']);

export interface RunFacts {
  /** A question the run stopped on. */
  asked?: string;
  /** A refusal seen on the event stream (kept for runs that have no ledger). */
  blocked?: string;
  error?: string;
  /** The run hit its time ceiling. */
  cancelled: boolean;
  /** What the agent wrote last. A claim, not a result. */
  text: string;
  ledger?: Pick<Ledger, 'allowed' | 'succeeded' | 'failed' | 'effects' | 'denied'>;
  /** Present for a rule-bound run. */
  rule?: { maxMinutes: number };
}

export interface RunJudgement {
  status: JobStatus;
  result: string;
  waiting?: { operation: string; reason: string };
  /** A failure that changed and sent nothing, so trying again cannot do something twice. */
  retryable: boolean;
}

/**
 * How a scheduled run went.
 *
 * Read from the gateway's ledger first — what was allowed, what completed,
 * what was refused — and only then from what the agent said. The order of
 * the checks is the policy:
 *
 *   it asked a question, or reached something only the owner may approve
 *       → it stopped and waits (`needs_you`). Never "done", and never run
 *         later on the strength of having waited.
 *   it was refused something outside its scope → it failed, with the reason
 *   it ran out of time → it failed. Time passing is not an answer.
 *   it says "done" but nothing it tried completed → it failed
 *   otherwise, what it reported
 */
export function judgeRun(f: RunFacts): RunJudgement {
  const l = f.ledger;
  const counts = l && f.rule ? ` (${l.succeeded} of ${l.allowed} actions completed${l.denied.length ? `, ${l.denied.length} refused` : ''})` : '';
  const safeToRepeat = (l?.effects ?? 0) === 0;
  const waits = l?.denied.find((d) => WAITS_FOR_OWNER.has(d.reasonCode));
  const refused = l?.denied.find((d) => !WAITS_FOR_OWNER.has(d.reasonCode));

  if (f.asked) return { status: 'needs_you', result: `It stopped to ask: ${f.asked}`, waiting: { operation: 'question', reason: f.asked.slice(0, 200) }, retryable: false };
  if (waits) return { status: 'needs_you', result: `Waiting for you: ${waits.message}`, waiting: { operation: waits.key, reason: waits.message.slice(0, 200) }, retryable: false };
  if (refused) return { status: 'failed', result: `Stopped: ${refused.message}`, retryable: false };
  if (f.blocked) return { status: 'needs_you', result: f.blocked, retryable: false };
  if (f.error) return { status: 'failed', result: f.error, retryable: safeToRepeat };
  if (f.cancelled) {
    return {
      status: 'failed', retryable: false,
      result: f.rule ? `It ran past the rule's ${f.rule.maxMinutes}-minute limit and was stopped${counts}.` : 'It ran for more than 15 minutes and was stopped.',
    };
  }
  const v = verdict(f.text);
  if (v.status === 'done' && l && l.allowed > 0 && l.succeeded === 0) {
    return { status: 'failed', result: `It reported success, but none of its ${l.allowed} actions completed.`, retryable: false };
  }
  if (v.status === 'failed') return { status: 'failed', result: (v.report || 'It did not finish.') + counts, retryable: safeToRepeat };
  return { status: 'done', result: (v.report || 'Finished.') + counts, retryable: false };
}

/**
 * Carries out a job's instruction. The planner, in the app. Replaceable so
 * the runner's own behaviour — admission, the per-action checks, how an
 * outcome is judged — can be exercised without a model or a database.
 */
type Execute = (h: RequestHandle, job: Job, ctx: RequestContext, conversationId: string) => Promise<{ text: string }>;
const planIt: Execute = async (h, job, ctx, conversationId) => {
  const { plan } = await import('../planner/planner.js');
  return plan(h, {
    message: job.instruction, conversationId, unattended: true,
    privacy: ctx.privacy, allowedTools: ctx.tools ?? undefined,
  });
};
let execute: Execute = planIt;

async function runJob(job0: Job) {
  /* The job as the store has it now, not as the tick read it, taken in one
     step: a job that was cancelled, is not due, or that something else
     already started does not run — and cannot be started twice. */
  const job = await jobs.claim(job0.id);
  if (!job) return;

  if (job.kind === 'remind') {
    await finish(job, 'done', job.instruction);
    return;
  }

  /* ── The Security Supervisor ─────────────────────────────────────
     A rule that was revoked, suspended, edited or has expired since this job
     was put on the clock means the job does not start. */
  const rule = job.ruleId ? getRule(job.ruleId) : undefined;
  const spec = rule && approvedSpec(rule);
  const admission = admitScheduled({ id: job.id, title: job.title, ruleId: job.ruleId, ruleVersion: job.ruleVersion, maxMinutes: spec?.limits.maxMinutes });
  if (admission.outcome !== 'route') {
    await jobs.update(job.id, {
      status: 'cancelled', seen: false, finishedAt: new Date().toISOString(),
      result: `Did not run: ${admission.outcome === 'deny' ? admission.message : 'it needs you.'}`,
    });
    hub.emit('notification', { level: 'warn', message: `Scheduled task did not run: ${job.title} — ${admission.outcome === 'deny' ? admission.message : 'it needs you.'}` });
    return;
  }
  const ctx = admission.context;

  hub.emit('notification', { level: 'info', message: `Starting scheduled task: ${job.title}` });
  const convo = await db.newConversation(`Scheduled: ${job.title}`);
  await jobs.update(job.id, { conversationId: convo.id });

  let asked: string | undefined;
  let blocked: string | undefined;
  const run = await orchestrator.run(
    async (h0) => {
      /* Watch what the run says without changing what it does. */
      const h: RequestHandle = Object.create(h0, {
        emit: {
          value: ((type: string, payload: any) => {
            if (type === 'clarify.required' && payload?.question) asked = String(payload.question);
            if (type === 'tool.failed' && /needs you|approval|denied|permission/i.test(String(payload?.error ?? ''))) {
              blocked = String(payload.error);
            }
            h0.emit(type as any, payload);
          }) as RequestHandle['emit'],
        },
      });
      return supervised(h, ctx, job.instruction, () => execute(h, job, ctx, convo.id));
    },
    { channel: `${JOB_CHANNEL_PREFIX}${job.id}`, maxMs: spec ? spec.limits.maxMinutes * 60_000 : RUN_CEILING_MS }
  );

  /* ── What actually happened ──────────────────────────────────────
     Read from the gateway's ledger for this run. The agent's closing
     "Status: done" is what it believes; this is what was allowed, what
     completed and what was refused. Where they disagree, the ledger wins. */
  const ledger = ledgerFor(run.handle.id);
  const evidence = ledger
    ? { allowed: ledger.allowed, succeeded: ledger.succeeded, failed: ledger.failed, denied: ledger.denied.length, effects: ledger.effects }
    : undefined;
  if (evidence) await jobs.update(job.id, { evidence });

  const judged = judgeRun({
    asked, blocked, error: run.error?.message, cancelled: run.handle.state === 'cancelled',
    text: run.result?.text ?? '', ledger, rule: spec ? { maxMinutes: spec.limits.maxMinutes } : undefined,
  });

  /* ── One more try ────────────────────────────────────────────────
     Only for a rule that allows it, and only when the failed attempt changed
     and sent nothing. A run that already wrote a file or submitted a form is
     never repeated by itself: the second attempt would do it twice. */
  const attempt = job.attempt ?? 0;
  if (judged.status === 'failed' && judged.retryable && job.ruleId && spec && attempt < spec.limits.maxRetries) {
    await jobs.update(job.id, {
      status: 'failed', seen: true, finishedAt: new Date().toISOString(),
      result: `Attempt ${attempt + 1} did not finish (${judged.result}); trying once more.`,
    });
    await jobs.add({
      kind: 'task', title: job.title, instruction: job.instruction, runAt: new Date(Date.now() + 60_000).toISOString(),
      repeat: null, ruleId: job.ruleId, ruleVersion: job.ruleVersion, attempt: attempt + 1,
    });
    /* The retry is a one-off; the rule's ordinary cadence carries on from this run. */
    await scheduleNext(job);
    return;
  }

  if (judged.waiting) await jobs.update(job.id, { waiting: judged.waiting });
  if (job.ruleId) {
    recordRun(job.ruleId, judged.status === 'done', judged.result);
    logTrust({
      tool: 'autonomy', operation: `run.${judged.status}`, failed: judged.status === 'failed',
      decision: judged.status === 'needs_you' ? 'REQUIRE_APPROVAL' : 'ALLOW',
      reasonCode: judged.status === 'needs_you' ? 'NEEDS_USER' : 'ALLOWED_BY_POLICY',
      principal: { kind: 'scheduled-job', id: job.id, label: `Scheduled: ${job.title}`.slice(0, 80) }, trust: 'unattended',
      rule: `${job.ruleId}@${job.ruleVersion}`, correlationId: run.handle.id,
      message: `"${job.title}" ${judged.status === 'done' ? 'finished' : judged.status === 'needs_you' ? 'stopped and is waiting for the owner' : 'did not finish'}: ${judged.result}`,
    });
  }
  return finish(job, judged.status, judged.result);
}

/** For tests: the runner's moving parts, with the planner replaceable. */
export const _runner = {
  runJob,
  setExecute(fn: Execute | null) { execute = fn ?? planIt; },
};

/** Calendar entries titled "Sakhi: …" become jobs when their time comes. */
async function adoptCalendarTasks() {
  const now = Date.now();
  const due = await events.list({ from: new Date(now - GRACE_MS), to: new Date(now) });
  if (!due.length) return;
  const known = new Set((await jobs.list()).map((j) => j.eventId).filter(Boolean));
  for (const ev of due) {
    const m = ev.title.match(CALENDAR_TASK);
    if (!m || known.has(ev.id)) continue;
    const extra = ev.notes && !/^(?:sakhi will|done —|not done —|needs you —|missed —)/i.test(ev.notes) ? ` (${ev.notes})` : '';
    await jobs.add({
      kind: 'task', title: titleOf(m[1]), instruction: `${m[1].trim()}${extra}`,
      runAt: new Date(ev.startsAt).toISOString(), repeat: null, eventId: ev.id,
    });
  }
}

let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    await adoptCalendarTasks().catch((e) => console.warn('[scheduler] calendar:', (e as Error).message));
    const now = Date.now();
    for (const job of await jobs.list()) {
      if (job.status !== 'scheduled') continue;
      const due = new Date(job.runAt).getTime();
      if (due > now) continue;
      if (now - due > GRACE_MS) {
        await finish(job, 'missed', `Sakhi wasn't running ${friendlyWhen(new Date(due))}, so it didn't happen.`);
        continue;
      }
      await runJob(job).catch((e) => finish(job, 'failed', (e as Error).message));
    }
  } finally {
    ticking = false;
  }
}

/**
 * First start after the approved-rule switch arrived.
 *
 * A machine with no saved policy gets the new default — rules required — and
 * for a new installation that is the whole story. But a machine that already
 * has tasks its owner scheduled would have them all stop without a word. So
 * if such tasks exist and nothing has been saved yet, the choice is recorded
 * as not yet made: those tasks are limited to reading (see the gateway)
 * until the owner picks, and the Security panel asks them to.
 */
export async function settleRuleChoice(): Promise<'new' | 'pending' | 'kept'> {
  if (policyFileExists()) return 'kept';
  const mine = (await jobs.list()).some((j) => j.kind === 'task' && !j.ruleId && (j.status === 'scheduled' || Boolean(j.repeat)));
  if (!mine) return 'new';
  /* Not "rules required" — that would stop them outright. Undecided: they keep
     running, limited to reading, until the owner picks. */
  updatePolicy({ scheduled: { requireRule: false, ruleChoice: 'unset' } }, () => false);
  logTrust({ tool: 'autonomy', operation: 'rule-choice.pending', decision: 'REQUIRE_APPROVAL', reasonCode: 'NEEDS_USER',
    message: 'Existing scheduled tasks have no approved rule. They are limited to reading until the owner chooses how they should run.' });
  return 'pending';
}

/** Starts the clock. Called once, after the server is listening. */
export async function startScheduler(): Promise<void> {
  /* A run that was in progress when Sakhi closed did not finish. */
  for (const job of await jobs.list()) {
    if (job.status === 'running') {
      await jobs.update(job.id, {
        status: 'failed', seen: false, finishedAt: new Date().toISOString(),
        result: 'Sakhi was closed while this was running.',
      });
    }
  }
  await jobs.prune();
  await settleRuleChoice();
  await syncRuleJobs();
  onRulesChanged(() => void syncRuleJobs());
  const t = setInterval(() => void tick(), TICK_MS);
  t.unref?.();
  void tick();
}
