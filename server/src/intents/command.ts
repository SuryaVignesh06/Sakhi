import { projects } from '../workspace/store.js';
import type { Actor } from '../workspace/store.js';
import type { ProviderId } from '../providers/types.js';
import { executePlan, type ExecutionResult } from './execute.js';
import { planWithModel, quickClassify, type Plan, type PlannerContext } from './workspaceIntent.js';
import { currentSite, screenSummary } from '../remote/screenContext.js';

/**
 * One sentence in, one thing done.
 *
 * This is the entry point every spoken or typed command goes through, from the
 * phone and from the desktop alike. It does three things in order:
 *
 *   1. Try the fast patterns. "Open Chrome" needs no model.
 *   2. Ask the model for a plan — what, not how.
 *   3. Run the plan deterministically against the workspace and the action
 *      registry.
 *
 * When the plan turns out to be ordinary conversation, this says so and does
 * nothing else: the caller sends the message down the existing chat pipeline,
 * which is where reasoning, tools and streaming already live. Reimplementing
 * that here would give the phone a second, worse assistant.
 */

export interface CommandInput {
  message: string;
  conversationId?: string;
  projectId?: string | null;
  provider?: ProviderId;
  model?: string;
  signal?: AbortSignal;
}

export interface CommandResult extends ExecutionResult {
  /** The plan that ran, so the client can show what was understood. */
  plan: Plan;
  /** How the plan was produced — useful in the trace, and in tests. */
  via: 'pattern' | 'model';
}

/**
 * Conversation memory, in process.
 *
 * What it holds is small and genuinely per-conversation: the project in scope
 * and the last thing created, so "add a note to it" has a referent. It is
 * deliberately not persisted — a pronoun that still resolves after a restart
 * three days later is a bug, not a feature.
 */
interface Thread {
  projectId?: string | null;
  lastEntity?: { type: string; id: string; name: string } | null;
  /** The last few turns, so "the first one" and "do that again" have a referent. */
  recent: { role: 'user' | 'assistant'; text: string }[];
  touchedAt: number;
}

const RECENT_TURNS = 8;

const threads = new Map<string, Thread>();
const THREAD_TTL = 6 * 60 * 60 * 1000;

function thread(id: string | undefined): Thread {
  const key = id ?? 'default';
  sweepThreads();
  let t = threads.get(key);
  if (!t) { t = { touchedAt: Date.now(), recent: [] }; threads.set(key, t); }
  t.touchedAt = Date.now();
  return t;
}

function sweepThreads() {
  const cutoff = Date.now() - THREAD_TTL;
  for (const [k, v] of threads) if (v.touchedAt < cutoff) threads.delete(k);
}

/** Clears a conversation's context — called when the user starts a new chat. */
export function forgetThread(conversationId: string) {
  threads.delete(conversationId);
}

export async function runCommand(input: CommandInput, actor: Actor = {}): Promise<CommandResult> {
  /* Without a conversation id, each device keeps its own thread — a phone's
     "the first video" must not resolve against the laptop's last command. */
  const t = thread(input.conversationId ?? (actor.deviceId ? `device:${actor.deviceId}` : undefined));
  if (input.projectId !== undefined) t.projectId = input.projectId;

  const list = await projects.list();
  const current = t.projectId ? list.find((p) => p.id === t.projectId) ?? null : null;

  /* The desktop is reachable whenever this code runs, because this process is
     the desktop — see the note in remote/queue.ts. Kept as a named value
     rather than inlined `true` so the planner prompt reads correctly and so
     there is one place to change if the host ever becomes a separate machine. */
  const desktopOnline = true;

  const ctx: PlannerContext = {
    projects: list.map((p) => ({ id: p.id, name: p.name })),
    currentProjectId: current?.id ?? null,
    currentProjectName: current?.name ?? null,
    lastEntity: t.lastEntity ?? null,
    desktopOnline,
    now: new Date(),
  };

  let plan = quickClassify(input.message, { site: currentSite() });
  const via: CommandResult['via'] = plan ? 'pattern' : 'model';
  if (!plan) {
    /* Only the model path pays for a look at the screen: the patterns above
       already know what they mean. */
    ctx.screen = await screenSummary().catch(() => '');
    ctx.recent = t.recent.slice(-RECENT_TURNS);
    plan = await planWithModel(input.message, ctx, {
      provider: input.provider, model: input.model, signal: input.signal,
    });
  }

  const result = await executePlan(plan, ctx, actor);

  t.recent.push({ role: 'user', text: input.message.trim().slice(0, 300) });
  const said = result.reply || result.outcomes.map((o) => o.message).join(' ');
  if (said && !result.conversational) t.recent.push({ role: 'assistant', text: said.slice(0, 300) });
  if (t.recent.length > RECENT_TURNS * 2) t.recent.splice(0, t.recent.length - RECENT_TURNS * 2);

  if (result.lastEntity) {
    t.lastEntity = result.lastEntity;
    /* Creating a project moves the conversation into it, which is what makes
       "add a note saying…" as the next sentence do the obvious thing. */
    if (result.lastEntity.type === 'project') t.projectId = result.lastEntity.id;
  }

  return { ...result, plan, via };
}

/** The project a conversation is currently working inside, if any. */
export function threadProject(conversationId: string | undefined): string | null {
  return thread(conversationId).projectId ?? null;
}
