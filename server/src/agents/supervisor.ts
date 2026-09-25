import type { RequestHandle } from '../orchestrator/orchestrator.js';
import type { ChatMessage, Provider } from '../providers/types.js';
import type { AgentName } from '../events/protocol.js';
import { tools, type ToolName } from '../tools/registry.js';
import { getAgent, roster } from './registry.js';
import { routeByKeywords, type RouteHint } from './router.js';
import { isConversational, isSmallTalk } from './triage.js';
import { runAgent, type RunOptions } from './specialist.js';
import { providers } from '../providers/manager.js';
import { isUnusable, markUnusable } from '../providers/unusable.js';
import type { AgentDefinition, AgentResult, AgentTask } from './types.js';

/**
 * The Supervisor.
 *
 * It coordinates; it does not do the work. Its job is to decide what the user
 * is actually after, choose who should handle it, sequence them, read what
 * came back, and decide whether the objective has been met.
 *
 * The topology is a star and stays one. Specialists are invoked from here and
 * return here; they cannot address each other, so a result only ever reaches
 * another agent as `context` that this file chose to pass on. That is what
 * makes the state here the single source of truth rather than one opinion
 * among several.
 */

/** Hard cap on agent dispatches. Stops a plan from grinding indefinitely. */
const MAX_AGENT_STEPS = 4;

export interface SupervisorInput {
  message: string;
  provider: Provider;
  model: string;
  baseSystem: string;
  history: ChatMessage[];
  /**
   * Whether the chosen model can actually issue tool calls.
   *
   * Provider support is not the same question: Ollama speaks the tools API for
   * every tag it serves, while `gemma3n:e2b` has no tool training and simply
   * answers. The Planner establishes this per model; the specialists need it,
   * because handing schemas to a model that ignores them is how a turn ends
   * with the assistant describing an action nobody performed.
   */
  toolsAllowed?: boolean;
  /** What the user actually typed, before any retrieved context was appended. */
  rawMessage?: string;
  /**
   * The keyword route, when the caller already worked it out.
   *
   * The Planner needs the same answer — an action request must not have web
   * context stapled to it — so it computes the route once and passes it here
   * rather than having it derived twice from the same string. `null` means
   * "asked, and nothing matched"; omitted means "not asked".
   */
  routeHint?: RouteHint | null;
  /** The planner already ran the research engine; `message` carries the brief. */
  researched?: boolean;
}

export interface SupervisorOutcome {
  text: string;
  agentsUsed: AgentName[];
  toolRounds: number;
}

/* ─── FAILURE IS AN ANSWER TOO ────────────────────────────────────────
   `runAgent` reports a provider failure properly: status 'failed', the
   message in `error`, and no text. Every call site here then returned
   `r.text` alone and dropped it, so a rate-limited model, an unreachable
   one and a misconfigured one all reached the user as the same thing —
   nothing — which the frontend rendered as "the turn ended without a
   reply". In a voice call it was worse: silence, and no way to find out why.

   Two changes. A model that cannot answer is retried once on whatever IS
   configured, because the user asked a question and deserves an answer more
   than they deserve the model they picked. If that fails too, the reason is
   said out loud, briefly, and the full text goes to the notification
   channel. */

type AgentRun = AgentResult & { text: string };

/** A model/provider problem, as opposed to the user declining something. */
function isProviderFailure(r: AgentRun): boolean {
  if (r.error === 'denied') return false;
  if (r.status === 'failed' && Boolean(r.error) && !r.text.trim()) return true;
  if (!r.text.trim()) {
    /* Empty prose is only a PROVIDER failure when the agent also achieved
       nothing. An agent that ran its tools and finished — "open YouTube and
       play X", where the work is the point and there is no essay to write —
       legitimately returns no text, and `answer()` below turns its summary
       into the reply. Treating that as a dead model sent the turn into the
       fallback path, which then crashed on the error string it assumed was
       there, and the user got "I could not answer that one" for a request that
       had in fact just been carried out. */
    return r.status !== 'success' && r.rounds === 0;
  }
  return false;
}

/**
 * Why it failed, in one speakable sentence.
 *
 * This is read aloud in a voice call, so it says what to DO rather than
 * quoting a status code at someone who cannot see the screen.
 */
function explain(error: string): string {
  const e = error.toLowerCase();
  if (e.includes('429') || e.includes('rate limit') || e.includes('quota') || e.includes('too many requests')) {
    return 'That model has hit its rate limit. Pick a different model and try again.';
  }
  if (e.includes('401') || e.includes('403') || e.includes('api key') || e.includes('not configured') || e.includes('unauthor')) {
    return 'That model rejected the request. Check its API key in Settings.';
  }
  if (e.includes('timeout') || e.includes('fetch failed') || e.includes('network') || e.includes('enotfound') || e.includes('econnrefused')) {
    return 'I could not reach that model. Check your connection, or switch to a local model.';
  }
  if (e.includes('404') || e.includes('not found') || e.includes('no endpoints')) {
    return 'That model is not available right now. Pick a different one.';
  }
  return 'The model did not return an answer. Try again, or pick a different model.';
}

/** Turns a specialist result into the turn's answer, failure included. */
function answer(h: RequestHandle, r: AgentRun, agentsUsed: AgentName[]): SupervisorOutcome {
  if (r.text.trim()) {
    return { text: r.text, agentsUsed, toolRounds: r.rounds };
  }

  let said = '';
  if (r.summary && r.summary !== `${r.agent} completed the task.` && r.summary.length > 20) {
    said = r.summary;
  } else if (r.error) {
    said = explain(r.error);
    h.emit('notification', { level: 'error', message: r.error });
  } else {
    said = 'I completed the request steps, but the selected model could not generate the final reply. Try asking again or selecting another model in Settings.';
  }

  h.emit('response.chunk', { text: said });
  return { text: said, agentsUsed, toolRounds: r.rounds };
}

/** Provider errors arrive as a wall of JSON; a notification wants a sentence.
 *  Tolerates a missing error: a run can be judged a failure without one, and a
 *  crash while explaining a failure loses the whole turn for the user. */
function short(error: string | undefined | null): string {
  if (!error) return 'no response';
  const m = error.match(/"(?:message|error)"\s*:\s*"([^"]{4,160})"/);
  return (m ? m[1] : error).replace(/\s+/g, ' ').slice(0, 160);
}

/** How many substitutes to try before giving up. Each one costs a round trip. */
const MAX_FALLBACKS = 2;

/**
 * Models worth trying after the chosen one failed, best first.
 *
 * A provider that is merely *configured* is not necessarily working, so the
 * one that just failed is excluded outright and the rest are ordered by how
 * likely they are to answer: the resolved default first, then anything else
 * configured. Deduplicated, because retrying the same pair is not a fallback.
 */
async function fallbackCandidates(
  opts: RunOptions
): Promise<{ provider: Provider; model: string }[]> {
  const out: { provider: Provider; model: string }[] = [];
  const seen = new Set([`${opts.provider.id}/${opts.model}`]);

  const add = (provider: Provider, model: string | null) => {
    if (!model || out.length >= MAX_FALLBACKS) return;
    // A different model on the provider that just failed is still worth a go,
    // but never the identical pair.
    const key = `${provider.id}/${model}`;
    if (seen.has(key)) return;
    // A 402/403 will say the same thing on the retry; spending a round trip
    // and a warning toast on it twice per turn helps nobody.
    if (isUnusable(provider.id, model)) return;
    seen.add(key);
    out.push({ provider, model });
  };

  try {
    const def = await providers.resolve({});
    add(def.provider, def.model);
  } catch { /* nothing resolvable; the loop below may still find one */ }

  for (const p of providers.all()) {
    if (out.length >= MAX_FALLBACKS) break;
    if (p.id === opts.provider.id) continue;
    if (!(await p.isConfigured().catch(() => false))) continue;
    add(p, await providers.firstModel(p).catch(() => null));
  }

  return out;
}

/**
 * Run a specialist; if the model itself could not answer, try one that can.
 *
 * The substitution is always announced — an unseen swap is worse than the
 * failure, and it is the same rule `selectProvider` already follows for a
 * provider that was never configured.
 */
async function runOrFallback(
  h: RequestHandle,
  agent: AgentDefinition,
  task: AgentTask,
  opts: RunOptions
): Promise<AgentRun> {
  const first = await runAgent(h, agent, task, opts);
  if (!isProviderFailure(first)) return first;
  markUnusable(opts.provider.id, opts.model, first.error);

  /* More than one candidate, because the obvious one is often no better: a
     rate-limited free model fell back to the default, which turned out to be
     an Ollama `:cloud` tag that answers 403 without a subscription. Two dead
     models in a row is still silence as far as the user is concerned. */
  for (const alt of await fallbackCandidates(opts)) {
    h.emit('notification', {
      level: 'warn',
      message:
        `${opts.model} could not answer (${short(first.error!)}). ` +
        `Retrying with ${alt.provider.label} · ${alt.model}.`,
    });

    const retry = await runAgent(h, agent, task, { ...opts, provider: alt.provider, model: alt.model });
    if (!isProviderFailure(retry)) return retry;

    /* Remembered before the notice, so the next turn quietly skips it rather
       than repeating this same pair of toasts. */
    const permanent = markUnusable(alt.provider.id, alt.model, retry.error);

    h.emit('notification', {
      level: 'warn',
      message:
        `${alt.provider.label} · ${alt.model} also failed: ${short(retry.error!)}` +
        (permanent ? ' It will not be offered again this session.' : ''),
    });
  }

  // The answer names the model the user actually chose, not a substitute.
  return first;
}

/** Collects a non-streamed completion. Used for the planning calls. */
async function complete(
  provider: Provider,
  model: string,
  messages: ChatMessage[],
  signal: AbortSignal
): Promise<string> {
  const it = provider.stream({ model, messages, signal, temperature: 0 });
  let out = '';
  while (true) {
    const { value, done } = await it.next();
    if (done) break;
    if (value.text) out += value.text;
  }
  return out;
}

/** Pulls the first JSON object out of a reply that may be fenced or prefaced. */
function extractJson(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : raw;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}

interface Plan {
  mode: 'direct' | 'delegate';
  steps: { agent: AgentName; objective: string; successCriteria?: string }[];
}

/**
 * Decides who should do the work.
 *
 * Returns a plan, not an answer. Asking for both in one call reliably produced
 * the answer and an empty plan — the model would rather help immediately than
 * describe how it would help.
 */
async function makePlan(
  h: RequestHandle,
  input: SupervisorInput
): Promise<Plan> {
  const prompt: ChatMessage[] = [
    {
      role: 'system',
      content:
        'You route a personal assistant\'s work to specialists. Reply with JSON only.\n\n' +
        `Specialists available:\n${roster()}\n\n` +
        'Reply in this shape:\n' +
        '{"mode":"direct"} — the request is conversation, an explanation, or something ' +
        'you can answer from knowledge alone, needing no action on the computer.\n' +
        '{"mode":"delegate","steps":[{"agent":"browser","objective":"…","successCriteria":"…"}]} — ' +
        'the request needs action.\n\n' +
        'Use one step when one specialism covers it. Use several, in order, only when ' +
        'later work genuinely depends on what earlier work produces. Never exceed ' +
        `${MAX_AGENT_STEPS} steps. Write each objective as an outcome, not as tool calls.`,
    },
    ...input.history.slice(-4),
    { role: 'user', content: input.message },
  ];

  let parsed: unknown = null;
  try {
    parsed = extractJson(await complete(input.provider, input.model, prompt, h.signal));
  } catch {
    /* Planning failed — fall through to the generalist below. */
  }

  const p = parsed as Partial<Plan> | null;

  if (p?.mode === 'delegate' && Array.isArray(p.steps) && p.steps.length) {
    const steps = p.steps
      .filter((s) => s && typeof s.objective === 'string' && getAgent(s.agent))
      .slice(0, MAX_AGENT_STEPS);
    if (steps.length) return { mode: 'delegate', steps };
  }

  /* Anything unparseable becomes a direct answer rather than an error. A
     router that cannot decide must not be the reason the turn fails. */
  return { mode: 'direct', steps: [] };
}

/**
 * Runs a routed action without a model in the loop.
 *
 * Reached only when the router already determined the whole call and the
 * chosen model cannot issue tool calls at all. The alternative on such a model
 * is a turn that talks about opening YouTube while nothing opens, which is the
 * exact failure this path exists to remove.
 */
async function runFallback(
  h: RequestHandle,
  hint: RouteHint & { fallback: NonNullable<RouteHint['fallback']> }
): Promise<SupervisorOutcome> {
  const agent = getAgent(hint.agent);
  h.emit('agent.selected', { agent: hint.agent });
  h.emit('planner.stage', {
    stage: 'Executing',
    description: `${agent?.title ?? hint.agent} agent — ${hint.why}`,
  });

  const raw = await tools.invoke(hint.fallback.tool as ToolName, hint.fallback.args, h);

  let ok = true;
  let detail = '';
  try {
    const parsed = JSON.parse(raw);
    ok = parsed?.success !== false && !parsed?.denied;
    detail = String(parsed?.message ?? parsed?.error ?? '');
  } catch {
    detail = raw.slice(0, 300);
  }

  const text = ok
    ? `${hint.why}.${detail ? ` ${detail}` : ''}`
    : `I couldn't finish that.${detail ? ` ${detail}` : ''}`;

  h.emit('response.chunk', { text });
  return { text, agentsUsed: [hint.agent], toolRounds: 1 };
}

export async function supervise(
  h: RequestHandle,
  input: SupervisorInput
): Promise<SupervisorOutcome> {
  /* `Understanding Request` is emitted by the caller, which owns the start of
     the turn. Emitting it here too put the stage on screen twice. */
  const generalist = getAgent('planner')!;

  /**
   * Triage reads what the user typed, never the augmented message.
   *
   * `input.message` may have retrieved web context appended to it. Testing the
   * fast paths against that was the bug behind "hi" taking seventeen seconds:
   * the wrapper is long and full of URLs, so it failed every check here and
   * bought a planning round-trip to decide who should say hello back.
   */
  const asked = input.rawMessage ?? input.message;

  /* ── Small talk ────────────────────────────────────────────────
     "hi", "thanks", "ok". No plan, no specialist, and no tools — a greeting
     that reaches for a tool has misunderstood the greeting. Tools are forced
     off rather than merely discouraged, because a prompt asking a model not
     to use tools is a request, and the schemas are still in front of it. */
  if (isSmallTalk(asked)) {
    const r = await runOrFallback(
      h, generalist,
      { id: crypto.randomUUID(), agent: 'planner', objective: asked },
      { provider: input.provider, model: input.model, stream: true,
        baseSystem:
          `${input.baseSystem}\n\n` +
          'The user is making conversation. Reply briefly and warmly, in one or ' +
          'two sentences. Do not offer a list of what you can do unless asked.',
        history: input.history, toolsAllowed: false }
    );
    return answer(h, r, ['planner']);
  }

  /* ── Researched question ───────────────────────────────────────
     The evidence is already in the message, ranked and cited. What remains
     is writing it up, so there is no routing call and no tool round: letting
     the model call `research` again here doubled the wait and, on local
     coder models, produced shell calls printed as text instead. */
  if (input.researched) {
    const researcher = getAgent('research') ?? generalist;
    h.emit('agent.selected', { agent: researcher.name });
    h.emit('planner.stage', { stage: 'Writing report', description: 'Synthesising cited findings' });
    const r = await runOrFallback(
      h, researcher,
      { id: crypto.randomUUID(), agent: researcher.name, objective: input.message },
      { provider: input.provider, model: input.model, stream: true,
        baseSystem: input.baseSystem, history: input.history, toolsAllowed: false, temperature: 0.3 }
    );
    return answer(h, r, [researcher.name]);
  }

  /* ── Keyword route ─────────────────────────────────────────────
     Matched against what the user typed, not against the retrieved-context
     wrapper the Planner may have built around it. "Open youtube and play
     perfect" is a browser job on any machine and in any model's opinion;
     asking a model to confirm that costs a round trip, and on a small local
     model it is a round trip that comes back as prose and routes nowhere.

     Anything ambiguous still returns null here and goes to `makePlan`. */
  const routed =
    input.routeHint !== undefined
      ? input.routeHint
      : await routeByKeywords(asked);
  if (routed) {
    const agent = getAgent(routed.agent);
    if (agent) {
      /* A model that cannot call tools cannot be the thing that acts. Where
         the wording already determined the call, run it. */
      if (routed.fallback && (input.toolsAllowed === false || routed.direct)) {
        return runFallback(h, routed as RouteHint & { fallback: NonNullable<RouteHint['fallback']> });
      }

      h.emit('agent.selected', { agent: routed.agent });
      h.emit('planner.stage', {
        stage: 'Executing',
        description: `${agent.title} agent — ${routed.why}`,
      });

      const r = await runOrFallback(
        h, agent,
        { id: crypto.randomUUID(), agent: routed.agent, objective: routed.objective },
        { provider: input.provider, model: input.model, stream: true,
          baseSystem: input.baseSystem, history: input.history,
          toolsAllowed: input.toolsAllowed }
      );

      /* A specialist that produced nothing is not an answer. Falling back to
         the generalist keeps a failed route from costing the user their turn. */
      if (r.status !== 'failed' || r.error === 'denied') {
        return answer(h, r, [routed.agent]);
      }
    }
  }

  /* ── Fast path ─────────────────────────────────────────────────
     Conversation goes straight to the generalist, streaming, with no
     planning call in front of it. Judged on what was asked, not on the
     augmented message — see `asked` above. */
  if (isConversational(asked)) {
    const r = await runOrFallback(
      h, generalist,
      { id: crypto.randomUUID(), agent: 'planner', objective: input.message },
      { provider: input.provider, model: input.model, stream: true,
        /* Tools stay available in case the heuristic misjudged, but the
           default is reversed: asked the capital of Japan, the generalist
           otherwise ran a web search before answering "Tokyo" — correct, and
           four seconds slower than it needed to be. */
        baseSystem:
          `${input.baseSystem}\n\n` +
          'This looks like conversation or a question you can answer from what you ' +
          'already know. Answer directly. Reach for a tool only if the answer truly ' +
          'depends on this machine, on a specific page, or on something recent.',
        history: input.history, toolsAllowed: input.toolsAllowed }
    );
    return answer(h, r, ['planner']);
  }

  h.emit('planner.stage', { stage: 'Planning', description: 'Deciding who should handle this' });
  const plan = await makePlan(h, input);

  if (plan.mode === 'direct') {
    const r = await runOrFallback(
      h, generalist,
      { id: crypto.randomUUID(), agent: 'planner', objective: input.message },
      { provider: input.provider, model: input.model, stream: true,
        baseSystem: input.baseSystem, history: input.history,
        toolsAllowed: input.toolsAllowed }
    );
    return answer(h, r, ['planner']);
  }

  /* ── Single specialist ─────────────────────────────────────────
     One agent, so its words are the answer: stream them, and skip the
     composition call entirely. */
  if (plan.steps.length === 1) {
    const step = plan.steps[0];
    const agent = getAgent(step.agent)!;
    h.emit('agent.selected', { agent: step.agent });
    h.emit('planner.stage', { stage: 'Executing', description: `${agent.title} agent` });

    const r = await runOrFallback(
      h, agent,
      { id: crypto.randomUUID(), agent: step.agent, objective: step.objective,
        successCriteria: step.successCriteria },
      { provider: input.provider, model: input.model, stream: true,
        baseSystem: input.baseSystem, history: input.history,
        toolsAllowed: input.toolsAllowed }
    );
    return answer(h, r, [step.agent]);
  }

  /* ── Several specialists ───────────────────────────────────────
     Run in order, each seeing what the previous ones established — passed
     through here, never agent to agent. */
  const results: AgentResult[] = [];
  const used: AgentName[] = [];
  let totalRounds = 0;

  for (const [i, step] of plan.steps.entries()) {
    const agent = getAgent(step.agent);
    if (!agent) continue;

    h.emit('agent.selected', { agent: step.agent });
    h.emit('planner.stage', {
      stage: 'Executing',
      description: `${agent.title} agent (${i + 1} of ${plan.steps.length})`,
    });

    const task: AgentTask = {
      id: crypto.randomUUID(),
      agent: step.agent,
      objective: step.objective,
      successCriteria: step.successCriteria,
      context: results.length
        ? results.map((r) => `${r.agent}: ${r.summary}`).join('\n')
        : undefined,
    };

    const r = await runAgent(h, agent, task, {
      provider: input.provider,
      model: input.model,
      stream: false,
      baseSystem: input.baseSystem,
      toolsAllowed: input.toolsAllowed,
    });

    results.push(r);
    used.push(step.agent);
    totalRounds += r.rounds;

    /* A specialist asked the user something. The rest of the plan depends on
       the answer, so it stops here and the question is the reply. */
    if (r.asked) {
      h.emit('response.chunk', { text: r.asked.question });
      return { text: r.asked.question, agentsUsed: used, toolRounds: totalRounds };
    }

    /* A refusal ends the plan. Later steps were premised on this one, and
       running them anyway produces confident work built on nothing. */
    if (r.error === 'denied') break;
  }

  h.emit('planner.stage', { stage: 'Generating Response', description: 'Pulling it together' });

  const text = await compose(h, input, results);
  return { text, agentsUsed: used, toolRounds: totalRounds };
}

/**
 * Turns what the specialists did into one answer.
 *
 * The statuses are stated plainly in the prompt so a partial run is reported
 * as partial. A composer given only the prose tends to narrate a clean success
 * regardless of what actually happened — which is the failure mode this whole
 * architecture exists to avoid.
 */
async function compose(
  h: RequestHandle,
  input: SupervisorInput,
  results: AgentResult[]
): Promise<string> {
  const record = results
    .map((r) => `[${r.agent} — ${r.status}] ${r.summary}${r.error ? ` (error: ${r.error})` : ''}`)
    .join('\n\n');

  const messages: ChatMessage[] = [
    {
      role: 'system',
      content:
        `${input.baseSystem}\n\n` +
        'Several specialists worked on this request. Below is what each one reported. ' +
        'Tell the user what actually happened, in a sentence or two, in your own voice.\n' +
        '- Report anything marked failed or partial as exactly that. Never describe a ' +
        'failed step as done.\n' +
        '- If a step was declined by the user, say plainly that nothing was changed.\n' +
        '- Do not list the agents or narrate the process; the user cares about the outcome.',
    },
    { role: 'user', content: `The request was: ${input.message}\n\nWhat the specialists reported:\n${record}` },
  ];

  let out = '';
  try {
    const it = input.provider.stream({
      model: input.model,
      messages,
      signal: h.signal,
    });
    while (true) {
      const { value, done } = await it.next();
      if (done) break;
      if (value.text) {
        out += value.text;
        h.emit('response.chunk', { text: value.text });
      }
    }
  } catch (e) {
    h.emit('notification', { level: 'error', message: (e as Error).message });
  }

  if (out.trim()) return out;

  /* The composing call failed or said nothing — but the specialists already
     did the work, and their summaries are right here. Reporting those is far
     better than ending a turn that genuinely ran in silence. */
  const fallback = results
    .map((r) => (r.status === 'success' ? r.summary : `${r.summary} (${r.status})`))
    .join(' ')
    .trim();
  const text = fallback || 'I ran the steps but could not put together a summary.';
  h.emit('response.chunk', { text });
  return text;
}
