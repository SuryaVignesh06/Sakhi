import type { RequestHandle } from '../orchestrator/orchestrator.js';
import { toAsked } from '../tools/askUser.js';
import type { ChatMessage, Provider, ToolCall } from '../providers/types.js';
import { tools, type ToolName } from '../tools/registry.js';
import { ProseToolGate } from '../planner/proseTools.js';
import { grantFor, toolsFor } from './registry.js';
import { runAsAgent } from '../gateway/context.js';
import type { AgentDefinition, AgentResult, AgentTask } from './types.js';

/**
 * Runs one specialist against one task.
 *
 * This is the agentic loop — stream, run any tools asked for, feed the results
 * back, repeat — scoped to a single agent's tool list and reporting a
 * structured outcome instead of raw prose.
 *
 * `stream` is the interesting parameter. When a single agent handles the whole
 * request its words are the answer, so they go straight to the user as they
 * arrive. When several agents are involved their output is working material
 * for the Supervisor, and streaming it would show the user three overlapping
 * half-answers before the real one.
 */

/** Per-agent cap. The Supervisor separately caps the number of agent steps. */
const MAX_TOOL_ROUNDS = 5;
const MAX_NUDGES = 2;
/** Gateway refusals one agent run may collect before it is stopped. */
const MAX_REFUSALS = 2;

/* Silence limits. A stream that stops producing anything — a dropped
   connection the socket never reports, a provider queue that never drains —
   used to hold the turn open indefinitely: "Processing… 1675s". A local
   model gets longer for its first token because Ollama may be loading it
   into memory; after that, every model gets the same gap between chunks. */
const FIRST_TOKEN_MS = 45_000;
const FIRST_TOKEN_LOCAL_MS = 120_000;
const IDLE_MS = 60_000;

export interface RunOptions {
  provider: Provider;
  model: string;
  /** Emit the agent's prose to the user as it is produced. */
  stream: boolean;
  /** Prepended context: the system prompt the whole turn shares. */
  baseSystem: string;
  /** Prior conversation, for the single-agent path. */
  history?: ChatMessage[];
  /**
   * Whether this model can issue tool calls.
   *
   * `provider.supportsTools` answers a coarser question — whether the wire
   * protocol has a tools field. Ollama's does for every tag, including tags
   * with no tool training that will happily answer "Copied!" without calling
   * anything. When the Planner has established the per-model answer it is
   * passed here; undefined means nobody knew, and the provider's answer stands.
   */
  toolsAllowed?: boolean;
  /** Overrides the provider default; report writing runs cooler to stay on the evidence. */
  temperature?: number;
}

/**
 * Stops a model that has fallen into a loop.
 *
 * Observed with Gemini 2.5 Flash writing a research report: a markdown table
 * separator became `|-----…` for 180,000 characters, and the turn never
 * ended. Runs of a single repeated character are cut to a sane length as
 * they stream, and a round that keeps producing them is ended.
 */
class RunawayGuard {
  private last = '';
  private run = 0;
  private dropped = 0;
  tripped = false;

  filter(chunk: string): string {
    let out = '';
    for (const c of chunk) {
      if (c === this.last && (c === '-' || c === '=' || c === '_' || c === '.' || c === '*' || c === '~')) {
        this.run++;
        if (this.run > 60) {
          this.dropped++;
          if (this.dropped > 400) this.tripped = true;
          continue;
        }
      } else {
        this.last = c;
        this.run = 1;
      }
      out += c;
    }
    return out;
  }
}

/**
 * Runs one specialist.
 *
 * The whole loop runs inside the agent's grant, so every tool call it makes
 * is judged as coming from this agent — set here, by the server, before the
 * model has produced anything.
 */
export function runAgent(
  h: RequestHandle,
  agent: AgentDefinition,
  task: AgentTask,
  opts: RunOptions
): Promise<AgentResult & { text: string }> {
  return runAsAgent(grantFor(agent), () => runAgentLoop(h, agent, task, opts));
}

async function runAgentLoop(
  h: RequestHandle,
  agent: AgentDefinition,
  task: AgentTask,
  opts: RunOptions
): Promise<AgentResult & { text: string }> {
  const { provider, model } = opts;

  h.emit('agent.selected', { agent: agent.name });

  const canUseTools = provider.supportsTools && opts.toolsAllowed !== false;
  const schemas = canUseTools ? toolsFor(agent) : [];

  /* The objective is stated as an outcome and the agent decides how. Handing
     it a procedure would make the Supervisor the thing doing the work, which
     is exactly the coupling the split is meant to remove. */
  let instruction = [
    task.context ? `What is already established:\n${task.context}` : '',
    `Your task: ${task.objective}`,
    task.successCriteria ? `Done means: ${task.successCriteria}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const history = [...(opts.history ?? [])];
  if (history.length > 0 && history[history.length - 1].role === 'user') {
    const prevUser = history.pop()!;
    instruction = `Previous user prompt: ${prevUser.content}\n\n${instruction}`;
  }

  const system: ChatMessage = {
    role: 'system',
    content: [opts.baseSystem, agent.brief].filter(Boolean).join('\n\n'),
  };

  const messages: ChatMessage[] = [
    system,
    ...history,
    { role: 'user', content: instruction },
  ];

  let text = '';
  let rounds = 0;
  let nudges = 0;
  let refusals = 0;
  let toolsEnabled = schemas.length > 0;
  let failure: string | undefined;

  const modelRejectsTools = (e: unknown) =>
    /does not support tools|tools?\b.*not supported|unsupported.*tool/i.test(
      (e as Error)?.message ?? ''
    );

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    let roundText = '';
    let result;
    let gate = new ProseToolGate(schemas);

    for (let attempt = 0; ; attempt++) {
      const runaway = new RunawayGuard();
      const roundStop = new AbortController();
      const streamSignal = AbortSignal.any([h.signal, roundStop.signal]);
      let stalled = false;
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      const arm = (ms: number) => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => { stalled = true; roundStop.abort(); }, ms);
      };
      /* Raced against every read, so a provider whose stream ignores the
         abort signal still cannot hold the turn. */
      const stopped = new Promise<never>((_, reject) => {
        if (streamSignal.aborted) reject(streamSignal.reason);
        else streamSignal.addEventListener('abort', () => reject(streamSignal.reason || new Error('stream stopped')), { once: true });
      });
      stopped.catch(() => {});
      try {
        gate = new ProseToolGate(schemas);
        const it = provider.stream({
          model,
          messages,
          signal: streamSignal,
          ...(toolsEnabled ? { tools: schemas } : {}),
          ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
        });
        arm(provider.isLocal ? FIRST_TOKEN_LOCAL_MS : FIRST_TOKEN_MS);

        while (true) {
          const { value, done } = await Promise.race([it.next(), stopped]);
          if (done) {
            result = value;
            break;
          }
          arm(IDLE_MS);
          if (value.thinking) h.emit('thinking.chunk', { text: value.thinking });
          if (value.text) {
            const clean = runaway.filter(value.text);
            const show = clean ? gate.push(clean) : '';
            if (show) {
              roundText += show;
              text += show;
              if (opts.stream) h.emit('response.chunk', { text: show });
            }
            if (runaway.tripped) {
              /* The model is looping; what it said before the loop is the
                 answer. Stop the stream rather than wait minutes for it. */
              roundStop.abort();
              result = { finishReason: 'stop' };
              break;
            }
          }
        }
        break;
      } catch (e) {
        if (stalled && !h.signal.aborted && !roundText.trim()) {
          /* Silent with nothing said: a failure the Supervisor can route to
             another model, not a blank answer. */
          failure = 'timeout: the model stopped responding';
          return {
            taskId: task.id,
            agent: agent.name,
            status: 'failed',
            summary: `${agent.title} could not run: ${failure}`,
            error: failure,
            rounds,
            text,
          };
        }
        if (roundStop.signal.aborted && !h.signal.aborted) {
          /* A runaway, or a stall after part of the answer: keep what came. */
          result = { finishReason: 'stop' };
          break;
        }
        if (attempt === 0 && toolsEnabled && modelRejectsTools(e)) {
          toolsEnabled = false;
          continue;
        }
        /* Reported, not thrown: one specialist failing is a result the
           Supervisor can route around, not the end of the turn. */
        failure = (e as Error).message;
        return {
          taskId: task.id,
          agent: agent.name,
          status: 'failed',
          summary: `${agent.title} could not run: ${failure}`,
          error: failure,
          rounds,
          text,
        };
      } finally {
        clearTimeout(watchdog);
      }
    }

    const tail = gate.end();
    if (tail.text) {
      roundText += tail.text;
      text += tail.text;
      if (opts.stream) h.emit('response.chunk', { text: tail.text });
    }

    if (tail.retry && !result?.toolCalls?.length && nudges < MAX_NUDGES) {
      nudges += 1;
      messages.push({
        role: 'user',
        content:
          'That was not a tool call — it was printed as text, so nothing ran. ' +
          (schemas.length
            ? `The only tools you have are: ${schemas.map((s) => s.function.name).join(', ')}. `
            : '') +
          'Issue one of those as a real tool call now, or if no tool is needed, answer in plain prose.',
      });
      continue;
    }

    const calls: ToolCall[] = result?.toolCalls?.length ? result.toolCalls : tail.calls;
    if (!calls.length) break;

    if (round === MAX_TOOL_ROUNDS) {
      return {
        taskId: task.id,
        agent: agent.name,
        status: 'partial',
        summary:
          `${agent.title} stopped after ${MAX_TOOL_ROUNDS} tool rounds without finishing. ` +
          (text.slice(0, 400) || 'It produced no conclusion.'),
        rounds,
        text,
      };
    }

    rounds += 1;
    messages.push({ role: 'assistant', content: roundText, toolCalls: calls });

    for (const call of calls) {
      /* Asking back ends the turn. The question is shown with its choices,
         spoken, and the answer arrives as the next message — with this
         question in the history, so the next turn resumes with context. */
      if (call.name === 'ask_user') {
        const asked = toAsked(call.args);
        if (asked) {
          h.emit('clarify.required', asked);
          const lead = roundText.trim() ? '\n\n' : '';
          if (opts.stream) h.emit('response.chunk', { text: lead + asked.question });
          return {
            taskId: task.id,
            agent: agent.name,
            status: 'success',
            summary: asked.question,
            rounds,
            text: `${text}${lead}${asked.question}`,
            asked,
          };
        }
      }

      const output = await tools.invoke(call.name as ToolName, call.args, h);
      messages.push({
        role: 'tool',
        toolCallId: call.id,
        name: call.name,
        content: output.slice(0, 8000),
      });

      try {
        const parsed = JSON.parse(output);
        if (parsed?.needsInput) {
          const asked = parsed.asked || { question: parsed.reply || 'Which details should I use?', choices: [] };
          h.emit('clarify.required', asked);
          if (opts.stream) h.emit('response.chunk', { text: (roundText.trim() ? '\n\n' : '') + asked.question });
          return { taskId: task.id, agent: agent.name, status: 'success', summary: asked.question,
            rounds, text: `${text}${roundText.trim() ? '\n\n' : ''}${asked.question}`, asked };
        }
        if (parsed?.denied) {
          refusals += 1;
          /* A refusal the model can act on — a malformed call, a tool it does
             not hold — goes back to it so it can correct course. One the user
             made, or a run that keeps walking into the gateway, ends here:
             an agent that is refused and tries again a different way is the
             behaviour the gateway exists to stop. */
          if (parsed.final !== false || refusals >= MAX_REFUSALS) {
            return {
              taskId: task.id,
              agent: agent.name,
              status: 'failed',
              summary: String(parsed.error || `${call.name} was not allowed, so nothing was changed.`),
              error: 'denied',
              rounds,
              text,
            };
          }
          continue;
        }
        if (parsed?.success === false) {
          if (parsed.profiles && Array.isArray(parsed.profiles)) {
            const choices = parsed.profiles.map((p: any, i: number) => ({
              id: `opt${i + 1}`,
              label: p.name || p.id,
              detail: p.email || undefined,
              kind: 'profile',
            }));
            const question = 'Which Chrome profile would you like to use?';
            const asked = { question, choices };
            h.emit('clarify.required', asked);
            const lead = roundText.trim() ? '\n\n' : '';
            if (opts.stream) h.emit('response.chunk', { text: lead + question });
            return {
              taskId: task.id,
              agent: agent.name,
              status: 'success',
              summary: question,
              rounds,
              text: `${text}${lead}${question}`,
              asked,
            };
          }
          if (parsed.ambiguous && parsed.choices && Array.isArray(parsed.choices)) {
            const choices = parsed.choices.map((c: string, i: number) => ({
              id: `opt${i + 1}`,
              label: String(c).slice(0, 80),
            }));
            const question = 'I found multiple matching files. Which one would you like to open?';
            const asked = { question, choices };
            h.emit('clarify.required', asked);
            const lead = roundText.trim() ? '\n\n' : '';
            if (opts.stream) h.emit('response.chunk', { text: lead + question });
            return {
              taskId: task.id,
              agent: agent.name,
              status: 'success',
              summary: question,
              rounds,
              text: `${text}${lead}${question}`,
              asked,
            };
          }
        }
      } catch {
        /* Not JSON — a normal string result. */
      }
    }
  }

  /* If tool rounds executed but the model emitted no prose synthesis (common with
     free tier models, vision models, or when role: 'tool' ends the stream):
     trigger a dedicated synthesis round without tools, or synthesize directly from
     the gathered tool outputs. */
  if (rounds > 0 && !text.trim()) {
    try {
      const synthPrompt: ChatMessage = {
        role: 'user',
        content:
          'Based on the tool results gathered above, provide a comprehensive, direct, and well-structured answer ' +
          `to the request: "${task.objective}". Do not call any tools; answer directly in clean markdown.`,
      };
      const synthIt = provider.stream({
        model,
        messages: [...messages, synthPrompt],
        signal: h.signal,
      });
      while (true) {
        const { value, done } = await synthIt.next();
        if (done) break;
        if (value.thinking) h.emit('thinking.chunk', { text: value.thinking });
        if (value.text) {
          text += value.text;
          if (opts.stream) h.emit('response.chunk', { text: value.text });
        }
      }
    } catch {
      /* Direct model synthesis failed or rate limited */
    }

    /* Fallback safety net: if the model still yielded no text, extract the gathered
       findings directly from the tool outputs rather than returning silence. */
    if (!text.trim()) {
      const toolOutputs = messages
        .filter((m) => m.role === 'tool' && m.content)
        .map((m) => m.content)
        .join('\n\n');

      /* Never the raw tool output: it is backend data (JSON, research
         notes), not an answer. A researched turn is rebuilt from its
         package by the planner's answer layer; anything else says plainly
         that the work ran but the model did not report on it. */
      if (toolOutputs.trim()) {
        const fallbackText = 'Done — the steps ran, but the model did not write a summary of the results.';
        text = fallbackText;
        if (opts.stream) h.emit('response.chunk', { text: fallbackText });
      }
    }
  }

  return {
    taskId: task.id,
    agent: agent.name,
    status: text.trim() ? 'success' : (rounds > 0 ? 'partial' : 'failed'),
    summary: text.trim() || `${agent.title} completed the task.`,
    rounds,
    text,
  };
}
