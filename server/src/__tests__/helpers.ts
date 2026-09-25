import type { RequestHandle } from '../orchestrator/orchestrator.js';
import type { ChatMessage, Provider, StreamOptions, StreamDelta, StreamResult, ToolCall } from '../providers/types.js';
import { tools } from '../tools/registry.js';

/**
 * Test doubles for the agent pipeline.
 *
 * Nothing here touches the machine: the tool registry's `invoke` is replaced
 * by a recorder, and the model is a script. What is under test is the real
 * routing, planning and specialist loop in between.
 */

export interface Emitted { type: string; payload: any }

export function fakeHandle(): RequestHandle & { events: Emitted[] } {
  const abort = new AbortController();
  const events: Emitted[] = [];
  return {
    id: 'test',
    state: 'running',
    startedAt: Date.now(),
    channel: 'main',
    signal: abort.signal,
    events,
    emit: (type: string, payload: any) => { events.push({ type, payload }); },
    cancel: () => abort.abort(),
  } as any;
}

export interface Invocation { name: string; args: any }

/** Replaces tool execution for the duration of a test. Returns the call log and a restore. */
export function stubTools(respond: (name: string, args: any) => unknown = () => ({ success: true })) {
  const calls: Invocation[] = [];
  const original = tools.invoke;
  (tools as any).invoke = async (name: string, args: any) => {
    calls.push({ name, args });
    const out = respond(name, args);
    return typeof out === 'string' ? out : JSON.stringify(out);
  };
  return { calls, restore: () => { (tools as any).invoke = original; } };
}

export interface ModelTurn { text?: string; toolCalls?: ToolCall[] }

/**
 * A model whose every reply is decided by `script`, from exactly what the real
 * pipeline sent it. Every request is logged so a test can assert on what the
 * model was shown — which tools, which system prompt.
 */
export function fakeProvider(script: (opts: StreamOptions, n: number) => ModelTurn, supportsTools = true) {
  const requests: StreamOptions[] = [];
  const provider: Provider = {
    id: 'openai',
    label: 'Fake',
    isLocal: true,
    supportsTools,
    isConfigured: async () => true,
    listModels: async () => [],
    async *stream(opts: StreamOptions): AsyncGenerator<StreamDelta, StreamResult, void> {
      requests.push(opts);
      const turn = script(opts, requests.length);
      if (turn.text) yield { text: turn.text };
      return { toolCalls: turn.toolCalls, finishReason: turn.toolCalls?.length ? 'tool_calls' : 'stop' };
    },
  };
  return { provider, requests };
}

export const lastUser = (m: ChatMessage[]) => [...m].reverse().find((x) => x.role === 'user')?.content ?? '';
export const systemOf = (m: ChatMessage[]) => m.find((x) => x.role === 'system')?.content ?? '';
export const toolNames = (o: StreamOptions) => (o.tools ?? []).map((t) => t.function.name);
