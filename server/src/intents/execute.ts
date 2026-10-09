import { projects, tasks, notes, events, type Actor, type ProjectDTO } from '../workspace/store.js';
import { enqueue, ActionRejected } from '../remote/queue.js';
import type { RemoteActionView } from '../remote/bus.js';
import { deviceBus } from '../remote/bus.js';
import { hostDevice } from '../workspace/identity.js';
import { listDevices } from '../devices/registry.js';
import type { Plan, PlannedStep, PlannerContext } from './workspaceIntent.js';

/**
 * Running a plan.
 *
 * Deterministic on purpose. The model decided what should happen; nothing here
 * asks it anything. Each step maps to one store call or one registry action,
 * and every outcome is reported in words the person can check against what
 * they see on screen.
 *
 * Steps run in order and share a running context, which is what makes
 * "create a project called Smart Waste and add a note to it" work: the note
 * step reads the project the previous step just created.
 */

export interface StepOutcome {
  intent: string;
  ok: boolean;
  /** One line, written for the person. */
  message: string;
  /** Present when the step needs an answer before it can proceed. */
  question?: string;
  entity?: { type: string; id: string; name: string };
  action?: RemoteActionView;
  data?: Record<string, unknown>;
}

export interface ExecutionResult {
  outcomes: StepOutcome[];
  /** True when at least one step actually changed the workspace. */
  changed: boolean;
  /** Set when a step could not proceed without the user answering. */
  question?: string;
  /** The reply to speak or show. */
  reply: string;
  /** Carried into the next turn so pronouns resolve. */
  lastEntity?: { type: string; id: string; name: string };
  /** True when the plan was just conversation and the caller should answer. */
  conversational: boolean;
}

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v.trim() : fallback);

/**
 * Resolves a project the person named in speech.
 *
 * Three answers, all of them useful: the project, a question when several
 * match, or nothing when they named none. Guessing between two projects is the
 * one thing this must not do — filing a note under the wrong project is
 * invisible until the person goes looking for it.
 */
async function resolveProject(
  spoken: string | undefined,
  ctx: RunContext
): Promise<{ project: ProjectDTO | null; question?: string }> {
  const name = str(spoken);
  if (!name) {
    /* No project named. Fall back to the one just created in this plan, then
       to the project the conversation is inside. */
    if (ctx.lastProject) return { project: ctx.lastProject };
    if (ctx.base.currentProjectId) {
      const p = await projects.get(ctx.base.currentProjectId);
      if (p) return { project: p };
    }
    return { project: null };
  }

  if (ctx.lastProject && ctx.lastProject.name.toLowerCase() === name.toLowerCase()) {
    return { project: ctx.lastProject };
  }

  const { match, candidates } = await projects.resolve(name);
  if (match) return { project: match };
  if (candidates.length > 1) {
    return {
      project: null,
      question: `Which project did you mean — ${candidates.slice(0, 4).map((c) => c.name).join(', ')}?`,
    };
  }
  return { project: null };
}

interface RunContext {
  base: PlannerContext;
  actor: Actor;
  lastProject: ProjectDTO | null;
  lastEntity: { type: string; id: string; name: string } | null;
  /** The desktop action queued by the previous step — the next one waits for it. */
  lastActionId?: string | null;
}

export async function executePlan(
  plan: Plan,
  base: PlannerContext,
  actor: Actor = {}
): Promise<ExecutionResult> {
  if (plan.clarify) {
    return {
      outcomes: [], changed: false, question: plan.clarify,
      reply: plan.clarify, conversational: false,
    };
  }

  const conversational =
    plan.steps.length === 1 && plan.steps[0].intent === 'GENERAL_CHAT';

  if (conversational) {
    return { outcomes: [], changed: false, reply: '', conversational: true };
  }

  const ctx: RunContext = { base, actor, lastProject: null, lastEntity: null };
  const outcomes: StepOutcome[] = [];

  for (const step of plan.steps) {
    if (step.intent === 'GENERAL_CHAT') continue;
    try {
      const outcome = await runStep(step, ctx);
      outcomes.push(outcome);
      if (outcome.entity) ctx.lastEntity = outcome.entity;
      /* A question stops the plan. Continuing past "which project did you
         mean" would file the remaining steps somewhere arbitrary. */
      if (outcome.question) break;
    } catch (e) {
      outcomes.push({
        intent: step.intent, ok: false,
        message: (e as Error).message || 'That did not work.',
      });
    }
  }

  const question = outcomes.find((o) => o.question)?.question;
  const changed = outcomes.some((o) => o.ok && o.entity);

  return {
    outcomes,
    changed,
    question,
    reply: question ?? (outcomes.some(o => !o.ok) ? summarise(outcomes) : plan.speak ?? summarise(outcomes)),
    lastEntity: ctx.lastEntity ?? undefined,
    conversational: false,
  };
}

function summarise(outcomes: StepOutcome[]): string {
  if (!outcomes.length) return '';
  return outcomes.map((o) => o.message).join('\n');
}

async function runStep(step: PlannedStep, ctx: RunContext): Promise<StepOutcome> {
  const f = step.fields;

  switch (step.intent) {
    /* ── PROJECTS ─────────────────────────────────────────────── */
    case 'CREATE_PROJECT': {
      const name = str(f.name);
      if (!name) return { intent: step.intent, ok: false, message: 'A project needs a name.' };

      /* Creating a second project with the same name is almost always a
         misheard repeat rather than an intention. */
      const { match } = await projects.resolve(name);
      if (match && match.name.toLowerCase() === name.toLowerCase()) {
        ctx.lastProject = match;
        return {
          intent: step.intent, ok: true,
          message: `${match.name} already exists — I'll use that one.`,
          entity: { type: 'project', id: match.id, name: match.name },
        };
      }

      const project = await projects.create(
        { name, description: str(f.description) || undefined },
        ctx.actor
      );
      ctx.lastProject = project;
      return {
        intent: step.intent, ok: true,
        message: `Created the project ${project.name}.`,
        entity: { type: 'project', id: project.id, name: project.name },
        data: { project },
      };
    }

    case 'UPDATE_PROJECT': {
      const { project, question } = await resolveProject(str(f.project), ctx);
      if (question) return { intent: step.intent, ok: false, message: question, question };
      if (!project) return { intent: step.intent, ok: false, message: 'I could not find that project.' };

      const updated = await projects.update(project.id, {
        ...(f.name !== undefined ? { name: str(f.name) } : {}),
        ...(f.description !== undefined ? { description: str(f.description) } : {}),
        ...(f.instructions !== undefined ? { instructions: str(f.instructions) } : {}),
      }, ctx.actor);
      ctx.lastProject = updated;
      return {
        intent: step.intent, ok: true,
        message: `Updated ${updated.name}.`,
        entity: { type: 'project', id: updated.id, name: updated.name },
        data: { project: updated },
      };
    }

    case 'DELETE_PROJECT': {
      const { project, question } = await resolveProject(str(f.project), ctx);
      if (question) return { intent: step.intent, ok: false, message: question, question };
      if (!project) return { intent: step.intent, ok: false, message: 'I could not find that project.' };

      /* Deleting a project is never done by a plan. The confirmation UI needs
         to show what is about to be lost, and the count is not something the
         model should be trusted to report. */
      const contents = await projects.contents(project.id);
      const ask =
        `Delete ${project.name}? It has ${contents.tasks.length} task${contents.tasks.length === 1 ? '' : 's'} ` +
        `and ${contents.notes.length} note${contents.notes.length === 1 ? '' : 's'}.`;
      return {
        intent: step.intent, ok: false, message: ask, question: ask,
        data: {
          confirm: {
            kind: 'delete_project',
            projectId: project.id,
            name: project.name,
            tasks: contents.tasks.length,
            notes: contents.notes.length,
          },
        },
      };
    }

    /* ── TASKS ────────────────────────────────────────────────── */
    case 'CREATE_TASK': {
      const title = str(f.title);
      if (!title) return { intent: step.intent, ok: false, message: 'A task needs a title.' };

      const { project, question } = await resolveProject(str(f.project), ctx);
      if (question) return { intent: step.intent, ok: false, message: question, question };

      const dueAt = parseWhen(f.dueAt);
      const task = await tasks.create({
        title,
        description: str(f.description) || undefined,
        projectId: project?.id ?? null,
        dueAt,
        priority: normalisePriority(f.priority),
        subtasks: Array.isArray(f.subtasks)
          ? (f.subtasks as unknown[]).map((s) => ({ title: String(s) })).filter((s) => s.title)
          : undefined,
      }, ctx.actor);

      const where = project ? ` in ${project.name}` : '';
      const when = dueAt ? ` for ${friendlyWhen(dueAt)}` : '';
      return {
        intent: step.intent, ok: true,
        message: `Added “${task.title}”${where}${when}.`,
        entity: { type: 'task', id: task.id, name: task.title },
        data: { task },
      };
    }

    case 'UPDATE_TASK': {
      const { task, question } = await findTask(str(f.task), ctx);
      if (question) return { intent: step.intent, ok: false, message: question, question };
      if (!task) return { intent: step.intent, ok: false, message: 'I could not find that task.' };

      let projectId: string | null | undefined;
      if (f.project !== undefined) {
        const r = await resolveProject(str(f.project), ctx);
        if (r.question) return { intent: step.intent, ok: false, message: r.question, question: r.question };
        projectId = r.project?.id ?? null;
      }

      const updated = await tasks.update(task.id, {
        ...(f.title !== undefined ? { title: str(f.title) } : {}),
        ...(f.description !== undefined ? { description: str(f.description) } : {}),
        ...(projectId !== undefined ? { projectId } : {}),
        ...(f.priority !== undefined ? { priority: normalisePriority(f.priority) } : {}),
        ...(f.dueAt !== undefined ? { dueAt: parseWhen(f.dueAt) } : {}),
        ...(f.addSubtask !== undefined ? { addSubtask: str(f.addSubtask) } : {}),
      }, ctx.actor);

      return {
        intent: step.intent, ok: true,
        message: describeTaskUpdate(updated.title, f),
        entity: { type: 'task', id: updated.id, name: updated.title },
        data: { task: updated },
      };
    }

    case 'COMPLETE_TASK': {
      const { task, question } = await findTask(str(f.task), ctx);
      if (question) return { intent: step.intent, ok: false, message: question, question };
      if (!task) return { intent: step.intent, ok: false, message: 'I could not find that task.' };
      const updated = await tasks.update(task.id, { status: 'done' }, ctx.actor);
      return {
        intent: step.intent, ok: true,
        message: `Marked “${updated.title}” complete.`,
        entity: { type: 'task', id: updated.id, name: updated.title },
        data: { task: updated },
      };
    }

    case 'DELETE_TASK': {
      const { task, question } = await findTask(str(f.task), ctx);
      if (question) return { intent: step.intent, ok: false, message: question, question };
      if (!task) return { intent: step.intent, ok: false, message: 'I could not find that task.' };
      await tasks.remove(task.id, ctx.actor);
      return { intent: step.intent, ok: true, message: `Deleted “${task.title}”.`, data: { taskId: task.id } };
    }

    /* ── NOTES ────────────────────────────────────────────────── */
    case 'CREATE_NOTE': {
      const content = str(f.content);
      if (!content) return { intent: step.intent, ok: false, message: 'There was nothing to save.' };

      const { project, question } = await resolveProject(str(f.project), ctx);
      if (question) return { intent: step.intent, ok: false, message: question, question };

      const note = await notes.create({
        content,
        title: str(f.title) || undefined,
        projectId: project?.id ?? null,
      }, ctx.actor);

      return {
        intent: step.intent, ok: true,
        message: project ? `Saved a note in ${project.name}.` : 'Saved that as a note.',
        entity: { type: 'note', id: note.id, name: note.title },
        data: { note },
      };
    }

    /* ── CALENDAR ─────────────────────────────────────────────── */
    case 'CREATE_EVENT': {
      const title = str(f.title);
      const startsAt = parseWhen(f.startsAt);
      if (!title || !startsAt) {
        return { intent: step.intent, ok: false, message: 'An event needs a title and a time.' };
      }
      const { project } = await resolveProject(str(f.project), ctx);
      const event = await events.create({
        title, startsAt,
        endsAt: parseWhen(f.endsAt),
        projectId: project?.id ?? null,
      }, ctx.actor);
      return {
        intent: step.intent, ok: true,
        message: `Put “${event.title}” on your calendar for ${friendlyWhen(new Date(event.startsAt))}.`,
        entity: { type: 'calendar', id: event.id, name: event.title },
        data: { event },
      };
    }

    /* ── QUESTIONS ────────────────────────────────────────────── */
    case 'QUERY_TASKS': {
      const scope = str(f.scope, 'today');
      const { due, overdue } = await tasks.today();
      if (scope === 'overdue') {
        return {
          intent: step.intent, ok: true,
          message: overdue.length
            ? `${overdue.length} overdue:\n` + overdue.map((t) => `• ${t.title}`).join('\n')
            : 'Nothing is overdue.',
          data: { tasks: overdue },
        };
      }
      if (scope === 'all') {
        const all = await tasks.list({ status: 'open' });
        return {
          intent: step.intent, ok: true,
          message: all.length ? `${all.length} open tasks.` : 'No open tasks.',
          data: { tasks: all },
        };
      }
      const lines: string[] = [];
      if (overdue.length) lines.push(`${overdue.length} overdue`);
      lines.push(due.length ? `${due.length} due today` : 'nothing due today');
      const list = [...overdue, ...due];
      return {
        intent: step.intent, ok: true,
        message: `You have ${lines.join(' and ')}.` + (list.length ? '\n' + list.map((t) => `• ${t.title}`).join('\n') : ''),
        data: { tasks: list, due, overdue },
      };
    }

    case 'QUERY_PROJECTS': {
      const list = await projects.list();
      return {
        intent: step.intent, ok: true,
        message: list.length
          ? 'Current work:\n' + list.slice(0, 8).map((p) => `• ${p.name}`).join('\n')
          : 'You have no projects yet.',
        data: { projects: list },
      };
    }

    case 'QUERY_CALENDAR': {
      const from = parseWhen(f.from) ?? new Date();
      const to = parseWhen(f.to) ?? new Date(from.getTime() + 7 * 86_400_000);
      const list = await events.list({ from, to });
      return {
        intent: step.intent, ok: true,
        message: list.length
          ? list.map((e) => `• ${e.title} — ${friendlyWhen(new Date(e.startsAt))}`).join('\n')
          : 'Nothing on the calendar in that window.',
        data: { events: list },
      };
    }

    case 'SEARCH_WORKSPACE': {
      const query = str(f.query);
      const [noteHits, taskHits, projectList] = await Promise.all([
        notes.search(query, 10),
        tasks.list({ limit: 200 }),
        projects.list(),
      ]);
      const q = query.toLowerCase();
      const matchedTasks = taskHits.filter((t) => t.title.toLowerCase().includes(q));
      const matchedProjects = projectList.filter((p) => p.name.toLowerCase().includes(q));

      const parts: string[] = [];
      if (matchedProjects.length) parts.push(`Projects: ${matchedProjects.map((p) => p.name).join(', ')}`);
      if (matchedTasks.length) parts.push(`Tasks:\n` + matchedTasks.slice(0, 6).map((t) => `• ${t.title}`).join('\n'));
      if (noteHits.length) parts.push(`Notes:\n` + noteHits.slice(0, 6).map((n) => `• ${n.title}`).join('\n'));

      return {
        intent: step.intent, ok: true,
        message: parts.length ? parts.join('\n\n') : `Nothing in your workspace mentions “${query}”.`,
        data: { notes: noteHits, tasks: matchedTasks, projects: matchedProjects },
      };
    }

    case 'DEVICE_STATUS': {
      const devices = await listDevices();
      const host = await hostDevice();
      const lines = devices.map((d) => {
        const online = d.id === host || deviceBus.isOnline(d.id);
        return `${online ? '●' : '○'} ${d.name} — ${online ? 'active now' : lastSeen(d.lastSeenAt)}`;
      });
      return { intent: step.intent, ok: true, message: lines.join('\n'), data: { devices } };
    }

    /* ── DESKTOP ──────────────────────────────────────────────── */
    case 'DESKTOP_ACTION': {
      const name = str(f.action);
      if (!name) return { intent: step.intent, ok: false, message: 'I am not sure what to do on the desktop.' };

      const { action: _drop, ...params } = f as Record<string, unknown>;
      try {
        const action = await enqueue({
          action: name,
          params,
          originDeviceId: ctx.actor.deviceId ?? null,
          originDeviceName: ctx.actor.deviceName ?? null,
          after: name === 'system.openApplication' ? null : ctx.lastActionId ?? null,
        });
        ctx.lastActionId = action.id;
        return {
          intent: step.intent, ok: true,
          message: ctx.base.desktopOnline
            ? `${action.title} on your desktop…`
            : 'Your desktop is offline — I have queued that for when it comes back.',
          action,
        };
      } catch (e) {
        if (e instanceof ActionRejected) {
          return { intent: step.intent, ok: false, message: e.message };
        }
        throw e;
      }
    }

    default:
      return { intent: step.intent, ok: false, message: 'I did not understand that.' };
  }
}

/* ─── HELPERS ─────────────────────────────────────────────────────── */

async function findTask(spoken: string, ctx: RunContext) {
  /* "mark that task done" with no name refers to whatever was just created. */
  if (!spoken && ctx.lastEntity?.type === 'task') {
    const t = await tasks.get(ctx.lastEntity.id);
    if (t) return { task: t, question: undefined };
  }
  if (!spoken) return { task: null, question: 'Which task did you mean?' };

  const { match, candidates } = await tasks.resolve(spoken);
  if (match) return { task: match, question: undefined };
  if (candidates.length > 1) {
    return {
      task: null,
      question: `Which one — ${candidates.slice(0, 4).map((c) => `“${c.title}”`).join(', ')}?`,
    };
  }
  return { task: null, question: undefined };
}

function normalisePriority(v: unknown): 'low' | 'normal' | 'high' | undefined {
  const s = String(v ?? '').toLowerCase();
  if (s === 'high' || s === 'urgent') return 'high';
  if (s === 'low') return 'low';
  if (s === 'normal' || s === 'medium') return 'normal';
  return undefined;
}

/**
 * Parses whatever the model put in a date field.
 *
 * It is told to emit ISO, and usually does. When it does not, a handful of
 * plain phrases are understood rather than the task silently losing its due
 * date — a reminder with no time is not a reminder.
 */
function parseWhen(v: unknown): Date | null {
  if (!v) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;

  const s = String(v).trim();
  if (!s) return null;

  const direct = new Date(s);
  if (!Number.isNaN(direct.getTime())) return direct;

  const now = new Date();
  const lower = s.toLowerCase();
  const timeMatch = lower.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/);
  const applyTime = (d: Date) => {
    if (!timeMatch) { d.setHours(9, 0, 0, 0); return d; }
    let hour = Number(timeMatch[1]);
    const minute = Number(timeMatch[2] ?? 0);
    const meridiem = timeMatch[3];
    if (meridiem === 'pm' && hour < 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
    d.setHours(hour, minute, 0, 0);
    return d;
  };

  if (lower.startsWith('today') || lower.startsWith('tonight')) {
    const d = new Date(now);
    if (lower.startsWith('tonight') && !timeMatch) { d.setHours(20, 0, 0, 0); return d; }
    return applyTime(d);
  }
  if (lower.startsWith('tomorrow')) {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    return applyTime(d);
  }
  return null;
}

function friendlyWhen(d: Date): string {
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const isTomorrow = d.toDateString() === tomorrow.toDateString();

  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (sameDay) return `today at ${time}`;
  if (isTomorrow) return `tomorrow at ${time}`;
  return `${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} at ${time}`;
}

function describeTaskUpdate(title: string, f: Record<string, unknown>): string {
  if (f.priority !== undefined) return `Set “${title}” to ${normalisePriority(f.priority) ?? 'normal'} priority.`;
  if (f.dueAt !== undefined) {
    const d = parseWhen(f.dueAt);
    return d ? `Moved “${title}” to ${friendlyWhen(d)}.` : `Cleared the due date on “${title}”.`;
  }
  if (f.addSubtask !== undefined) return `Added a subtask to “${title}”.`;
  if (f.project !== undefined) return `Moved “${title}” to another project.`;
  return `Updated “${title}”.`;
}

function lastSeen(iso: string | null): string {
  if (!iso) return 'never seen';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (mins < 1) return 'active just now';
  if (mins < 60) return `active ${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `active ${hours}h ago`;
  return `last seen ${Math.round(hours / 24)}d ago`;
}
