import { providerFetch } from './transport.js';
import { privateBody } from '../security/secrets.js';
import {
  errorText, ProviderUnavailable,
  type ChatMessage, type ModelInfo, type Provider,
  type StreamDelta, type StreamOptions, type StreamResult, type ToolCall,
} from './types.js';
import { withSystemLayer } from './systemLayer.js';
import { compactTools, contextFor, currentContext, estimateTokens } from './localPrompt.js';
import { assertSelection } from './selection.js';

/**
 * Ollama over its NATIVE /api/chat endpoint rather than the OpenAI-compatible
 * /v1 shim.
 *
 * This is not a stylistic preference. Measured on this machine with
 * phi4-mini:latest and one tool schema:
 *
 *   POST /v1/chat/completions  ->  content: "", tool_calls: absent, 61 tokens
 *   POST /api/chat             ->  content: "", tool_calls: [{ desktop, {...} }]
 *
 * The shim consumed the tool call and returned an empty turn, so the agentic
 * loop saw "no tools requested" and stopped. Every local model was therefore
 * incapable of automating anything, no matter how good the registry was.
 *
 * Two further differences the native endpoint gives us:
 *   - arguments arrive as a parsed object, not a JSON string streamed in
 *     fragments, so there is nothing to reassemble
 *   - thinking models expose `message.thinking` as its own field
 */

/** Frames are newline-delimited JSON, not SSE. */
async function* ndjson(res: Response, signal?: AbortSignal): AsyncGenerator<any, void, void> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';

  try {
    while (true) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });

      let idx: number;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        try {
          yield JSON.parse(line);
        } catch {
          /* A partial frame cannot happen here — we split on newlines — so a
             parse failure means a malformed line. Skipping beats crashing. */
        }
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

export class OllamaProvider implements Provider {
  readonly id = 'ollama' as const;
  readonly label = 'Ollama';
  readonly isLocal = true;
  readonly supportsTools = true;

  /**
   * How long Ollama keeps a model resident after a request finishes.
   *
   * Keep recently used weights warm, but let inactive models expire instead
   * of pinning every model the user has tried indefinitely.
   */
  private readonly keepAlive: string | number;

  constructor(private readonly root = 'http://localhost:11434') {
    const raw = process.env.OLLAMA_KEEP_ALIVE;
    this.keepAlive = raw ? (/^-?\d+$/.test(raw) ? Number(raw) : raw) : '5m';
  }

  /**
   * Reads the weights into memory without generating anything.
   *
   * `/api/generate` with an empty prompt is Ollama's documented load-only
   * call: it returns once the model is resident. Called when a local model is
   * picked, so the disk read overlaps with the user typing rather than with
   * them waiting on an answer.
   */
  private warming = new Map<string, Promise<boolean>>();
  private warmRequests = new Map<string, AbortController>();
  private lastWarmModel?: string;
  private active = new Map<string, number>();
  private pendingRelease = new Set<string>();

  private async release(model: string): Promise<void> {
    if (this.active.get(model)) { this.pendingRelease.add(model); return; }
    try {
      await fetch(`${this.root}/api/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: privateBody({ model, prompt: '', stream: false, keep_alive: 0 }), signal: AbortSignal.timeout(3000) });
    } catch { /* Inactive models also expire via keep_alive. */ }
  }

  preload(model: string): Promise<boolean> {
    const existing = this.warming.get(model);
    if (existing && !this.warmRequests.get(model)?.signal.aborted) return existing;
    const previous = this.lastWarmModel;
    this.lastWarmModel = model;
    if (previous && previous !== model) {
      this.warmRequests.get(previous)?.abort();
      // Only release a model this instance explicitly warmed, never sweep
      // other apps' loaded models. Ongoing generations finish first.
      void this.release(previous);
    }
    this.pendingRelease.delete(model);
    const controller = new AbortController();
    this.warmRequests.set(model, controller);
    const job = (async () => { try {
      const r = await fetch(`${this.root}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        /* Loaded at the window the turns will ask for, or Ollama loads the
           weights a second time for the first real request. */
        body: privateBody({ model, prompt: '', stream: false, keep_alive: this.keepAlive, options: { num_ctx: currentContext(model) } }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]),
      });
      return r.ok;
    } catch {
      return false;
    } finally {
      if (this.warmRequests.get(model) === controller) {
        this.warmRequests.delete(model);
        this.warming.delete(model);
      }
    } })();
    this.warming.set(model, job);
    return job;
  }

  async isConfigured(): Promise<boolean> {
    try {
      const r = await fetch(`${this.root}/api/tags`, { signal: AbortSignal.timeout(1500) });
      return r.ok;
    } catch {
      return false;
    }
  }

  /** /api/tags carries capabilities, size and quantisation; /v1/models does not. */
  async listModels(): Promise<ModelInfo[]> {
    const r = await fetch(`${this.root}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) throw new ProviderUnavailable('ollama', await errorText(r));
    const j: any = await r.json();

    return (j.models ?? []).map((m: any): ModelInfo => {
      const caps: string[] = m.capabilities ?? [];
      const nameLower = String(m.name ?? '').toLowerCase();
      const hasTools = caps.length > 0 ? caps.includes('tools') : !/embed/i.test(nameLower);
      const hasThinking = caps.length > 0 ? caps.includes('thinking') : /think|reason|deepseek-r1|qwq/i.test(nameLower);
      const hasVision = caps.length > 0 ? caps.includes('vision') : /vision|llava|bakllava/i.test(nameLower);
      return {
        id: m.name,
        name: m.name,
        contextWindow: m.details?.context_length,
        supportsTools: hasTools,
        supportsThinking: hasThinking,
        supportsVision: hasVision || undefined,
      };
    });
  }

  /**
   * Per-tag tool capability, cached for the process.
   *
   * `/api/tags` is the only place this is exposed, and it does not change
   * while the app runs unless a model is pulled — so one lookup is enough.
   */
  private toolCaps: Map<string, boolean> | null = null;
  private visionCaps = new Map<string, boolean>();
  async modelSupportsVision(model: string): Promise<boolean | undefined> {
    if (this.visionCaps.has(model)) return this.visionCaps.get(model);
    const nameLower = String(model || '').toLowerCase();
    const fallbackVision = /vision|llava|bakllava|vl/i.test(nameLower);
    try {
      const res = await fetch(`${this.root}/api/show`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: privateBody({ model }), signal: AbortSignal.timeout(3000) });
      if (!res.ok) {
        this.visionCaps.set(model, fallbackVision);
        return fallbackVision;
      }
      const info = await res.json() as { capabilities?: string[] };
      if (!info.capabilities || !Array.isArray(info.capabilities)) {
        this.visionCaps.set(model, fallbackVision);
        return fallbackVision;
      }
      const enabled = info.capabilities.includes('vision');
      this.visionCaps.set(model, enabled);
      return enabled;
    } catch {
      this.visionCaps.set(model, fallbackVision);
      return fallbackVision;
    }
  }

  async modelSupportsTools(model: string): Promise<boolean | undefined> {
    try {
      if (this.toolCaps?.has(model)) return this.toolCaps.get(model);
      const response = await fetch(`${this.root}/api/show`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: privateBody({ model }), signal: AbortSignal.timeout(3000),
      });
      if (response.ok) {
        const info = await response.json() as { capabilities?: string[] };
        if (Array.isArray(info.capabilities)) {
          const enabled = info.capabilities.includes('tools');
          this.toolCaps ||= new Map();
          this.toolCaps.set(model, enabled);
          this.visionCaps.set(model, info.capabilities.includes('vision'));
          return enabled;
        }
      }
      if (!this.toolCaps) {
        const list = await this.listModels();
        this.toolCaps = new Map(list.map((m) => [m.id, Boolean(m.supportsTools)]));
      }
      return this.toolCaps.get(model);
    } catch {
      return undefined; // cannot tell — do not block the turn over it
    }
  }

  /** Our ChatMessage shape -> Ollama's native message shape. */
  private wireMessages(messages: ChatMessage[]) {
    return messages.map((m) => {
      if (m.role === 'tool') {
        // Ollama matches tool results positionally and by name; it has no
        // tool_call_id field, so the name is what correlates.
        return { role: 'tool', content: m.content, tool_name: m.name };
      }
      if (m.toolCalls?.length) {
        return {
          role: 'assistant',
          content: m.content ?? '',
          tool_calls: m.toolCalls.map((t) => ({
            function: { name: t.name, arguments: t.args },
          })),
        };
      }
      return { role: m.role, content: m.content, ...(m.role === 'user' && m.images?.length ? { images: m.images.map(i => i.data) } : {}) };
    });
  }

  async *stream(opts: StreamOptions): AsyncGenerator<StreamDelta, StreamResult, void> {
    assertSelection(this.id, opts.model);
    this.active.set(opts.model, (this.active.get(opts.model) || 0) + 1);
    try {
    const messages = withSystemLayer(opts.messages);
    const tools = opts.tools?.length ? compactTools(opts.tools) : undefined;
    const answerTokens = opts.maxTokens ?? 2048;
    /* Without this Ollama uses a 4,096-token window and silently keeps only
       the end of a longer prompt — the rules and the tool list are lost. */
    const numCtx = contextFor(opts.model, estimateTokens(messages, tools), answerTokens);
    const res = await providerFetch(this.id, `${this.root}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: opts.signal,
      body: privateBody({
        model: opts.model,
        messages: this.wireMessages(messages),
        stream: true,
        // Avoid minutes of hidden reasoning before a short desktop command.
        think: process.env.OLLAMA_THINK === 'true',
        // Keeps the weights resident between turns — see `keepAlive` above.
        keep_alive: this.keepAlive,
        ...(opts.responseFormat ? { format: opts.responseFormat } : {}),
        options: {
          temperature: opts.temperature ?? 0.7,
          num_predict: answerTokens,
          num_ctx: numCtx,
        },
        ...(tools
          ? {
              tools: tools.map((t) => ({
                type: 'function',
                function: {
                  name: t.function.name,
                  description: t.function.description,
                  parameters: t.function.parameters,
                },
              })),
            }
          : {}),
      }),
    });

    if (!res.ok) throw new ProviderUnavailable('ollama', await errorText(res));

    const calls: ToolCall[] = [];
    let tokens: number | undefined;
    let finishReason: string | undefined;

    for await (const frame of ndjson(res, opts.signal)) {
      if (frame.error) throw new ProviderUnavailable('ollama', String(frame.error));

      const msg = frame.message;
      if (msg) {
        // Thinking models put reasoning in its own field on the native API.
        if (msg.thinking) yield { thinking: String(msg.thinking) };
        if (msg.content) yield { text: String(msg.content) };

        for (const tc of msg.tool_calls ?? []) {
          const name = tc.function?.name;
          if (!name) continue;
          const raw = tc.function?.arguments;
          // Usually an object already; a few builds send a JSON string.
          let args: Record<string, unknown> = {};
          if (typeof raw === 'string') {
            try { args = JSON.parse(raw); } catch { args = { __parseError: raw }; }
          } else if (raw && typeof raw === 'object') {
            args = raw as Record<string, unknown>;
          }
          calls.push({ id: tc.id || crypto.randomUUID(), name, args });
        }
      }

      if (frame.done) {
        if (typeof frame.eval_count === 'number') tokens = frame.eval_count;
        finishReason = calls.length ? 'tool_calls' : frame.done_reason ?? 'stop';
      }
    }

    return { tokens, finishReason, ...(calls.length ? { toolCalls: calls } : {}) };
    } finally {
      const remaining = (this.active.get(opts.model) || 1) - 1;
      if (remaining) this.active.set(opts.model, remaining);
      else {
        this.active.delete(opts.model);
        if (this.pendingRelease.delete(opts.model) && opts.model !== this.lastWarmModel) void this.release(opts.model);
      }
    }
  }
}
