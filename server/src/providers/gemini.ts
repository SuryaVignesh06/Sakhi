import { providerFetch } from './transport.js';
import { privateBody, rememberSecret } from '../security/secrets.js';
import {
  errorText, sseLines, ProviderUnavailable,
  type ModelInfo, type Provider, type StreamDelta, type StreamOptions, type StreamResult,
} from './types.js';
import { withSystemLayer } from './systemLayer.js';
import { assertSelection } from './selection.js';

const ROOT = 'https://generativelanguage.googleapis.com/v1beta';

/**
 * Gemini's native API. It differs from OpenAI's in three ways that matter:
 * auth uses the x-goog-api-key header, the system prompt is a separate field rather than
 * a message, and roles are "user"/"model" instead of "user"/"assistant".
 */
/**
 * Strips a JSON Schema down to the subset Gemini's function calling accepts.
 *
 * Gemini validates `functionDeclarations[].parameters` strictly and rejects
 * the whole request — HTTP 400, no reply at all — on the first field it does
 * not recognise. Our tool schemas carry an `x-primary` extension (see
 * tools/browser.ts) that tells the prose parser which parameter an unlabelled
 * argument belongs to. It is meaningful to us and meaningless to Google, and
 * it was failing every single turn with:
 *
 *   Unknown name "x-primary" at 'tools[0].function_declarations[0].parameters'
 *
 * Rather than allow-listing one field, this keeps only what the OpenAPI
 * subset documents and drops everything else — so any future `x-` extension,
 * `$schema`, or `additionalProperties` cannot break tool calling again.
 */
const GEMINI_SCHEMA_KEYS = new Set([
  'type', 'format', 'description', 'nullable', 'enum',
  'items', 'properties', 'required', 'minItems', 'maxItems',
]);

function geminiSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(geminiSchema);
  if (!node || typeof node !== 'object') return node;

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (!GEMINI_SCHEMA_KEYS.has(k)) continue;
    if (k === 'properties' && v && typeof v === 'object') {
      // Property NAMES are arbitrary keys, not schema keywords — recurse into
      // the values without filtering the keys themselves.
      const props: Record<string, unknown> = {};
      for (const [name, sub] of Object.entries(v as Record<string, unknown>)) {
        props[name] = geminiSchema(sub);
      }
      out[k] = props;
    } else if (k === 'items' || k === 'enum') {
      out[k] = k === 'enum' ? v : geminiSchema(v);
    } else {
      out[k] = geminiSchema(v);
    }
  }
  return out;
}

function geminiDeclaration(fn: { name: string; description?: string; parameters?: unknown }) {
  return {
    name: fn.name,
    ...(fn.description ? { description: fn.description } : {}),
    ...(fn.parameters ? { parameters: geminiSchema(fn.parameters) } : {}),
  };
}

export class GeminiProvider implements Provider {
  readonly id = 'gemini' as const;
  readonly label = 'Gemini';
  readonly isLocal = false;
  readonly supportsTools = true;

  private modelCache?: { key: string; at: number; models: ModelInfo[] };

  constructor(private readonly getKey: () => string | undefined) {}

  async isConfigured() {
    return Boolean(this.getKey());
  }

  async listModels(): Promise<ModelInfo[]> {
    const key = rememberSecret(this.getKey());
    if (!key) throw new ProviderUnavailable('gemini', 'No API key configured.');

    if (this.modelCache?.key === key && Date.now() - this.modelCache.at < 60_000) return this.modelCache.models;
    const r = await providerFetch(this.id, `${ROOT}/models`, { headers: { 'x-goog-api-key': key } });
    if (!r.ok) throw new ProviderUnavailable('gemini', await errorText(r));
    const j: any = await r.json();

    const models = (j.models ?? [])
      // The list also carries embedding and TTS models that cannot chat.
      .filter((m: any) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
      .map((m: any): ModelInfo => {
        const id = String(m.name).replace(/^models\//, '');
        return {
          id,
          name: m.displayName || id,
          contextWindow: m.inputTokenLimit,
          supportsVision: true,
          supportsTools: true,
          supportsThinking: /2\.5|3\./.test(id),
        };
      });
    this.modelCache = { key, at: Date.now(), models };
    return models;
  }

  async *stream(opts: StreamOptions): AsyncGenerator<StreamDelta, StreamResult, void> {
    assertSelection(this.id, opts.model);
    const key = rememberSecret(this.getKey());
    if (!key) throw new ProviderUnavailable('gemini', 'No API key configured.');

    const layered = withSystemLayer(opts.messages);
    const system = layered.find((m) => m.role === 'system');
    
    type GeminiPart =
      | { text: string }
      | { inlineData: { mimeType: string; data: string } }
      | { functionCall: { name: string; args: Record<string, unknown> } }
      | { functionResponse: { name: string; response: unknown } };
    interface GeminiContent {
      role: 'user' | 'model';
      parts: GeminiPart[];
    }

    const rawContents: GeminiContent[] = layered
      .filter((m) => m.role !== 'system')
      .map((m) => {
        if (m.role === 'tool') {
          let responseObj: unknown = { content: m.content };
          try { responseObj = JSON.parse(m.content); } catch {}
          return {
            role: 'user',
            parts: [{ functionResponse: { name: m.name || m.toolCallId || 'tool', response: responseObj } }],
          };
        }
        if (m.toolCalls?.length) {
          return {
            role: 'model',
            parts: m.toolCalls.map(t => ({
              functionCall: { name: t.name, args: t.args }
            }))
          };
        }
        return {
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.content || ' ' }, ...(m.role === 'user' ? (m.images || []).map(i => ({ inlineData: i })) : [])],
        };
      });

    // Gemini API requires multi-turn requests to strictly alternate between user and model,
    // and must begin with a user turn. Merge consecutive same-role turns and drop leading model turns.
    const contents: GeminiContent[] = [];
    for (const c of rawContents) {
      if (!contents.length) {
        if (c.role === 'model') continue;
        contents.push(c);
      } else {
        const prev = contents[contents.length - 1];
        if (prev.role === c.role) {
          prev.parts.push(...c.parts);
        } else {
          contents.push(c);
        }
      }
    }

    if (!contents.length) {
      contents.push({ role: 'user', parts: [{ text: 'Hello' }] });
    }

    const url =
      `${ROOT}/models/${encodeURIComponent(opts.model)}:streamGenerateContent` +
      `?alt=sse`;

    let res!: Response;
      res = await providerFetch(this.id, url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        signal: opts.signal,
        body: privateBody({
          contents,
          ...(system ? { systemInstruction: { parts: [{ text: system.content }] } } : {}),
          ...(opts.tools?.length
            ? { tools: [{ functionDeclarations: opts.tools.map((t) => geminiDeclaration(t.function)) }] }
            : {}),
          generationConfig: {
            temperature: opts.temperature ?? 0.7,
            maxOutputTokens: opts.maxTokens ?? 8192,
          },
        }),
      });

    if (!res.ok) throw new ProviderUnavailable('gemini', await errorText(res));

    let tokens: number | undefined;
    const toolCalls: any[] = [];
    let finishReason: string | undefined;

    for await (const data of sseLines(res, opts.signal)) {
      let j: any;
      try { j = JSON.parse(data); } catch { continue; }

      if (j.usageMetadata?.candidatesTokenCount) tokens = j.usageMetadata.candidatesTokenCount;
      
      const candidate = j.candidates?.[0];
      if (candidate?.finishReason) finishReason = candidate.finishReason;

      for (const part of candidate?.content?.parts ?? []) {
        if (part.functionCall) {
          toolCalls.push({
            id: crypto.randomUUID(),
            name: part.functionCall.name,
            args: part.functionCall.args || {}
          });
        } else if (typeof part.text === 'string') {
          // 2.5+ marks reasoning parts; render those as thinking, not answer.
          if (part.thought) yield { thinking: part.text };
          else yield { text: part.text };
        }
      }
    }

    return { 
      tokens, 
      finishReason,
      ...(toolCalls.length ? { toolCalls } : {})
    };
  }
}
