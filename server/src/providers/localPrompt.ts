import type { ChatMessage, ToolSchema } from './types.js';

/**
 * Keeping prompts for on-device models small enough to read, and whole.
 *
 * Measured on the owner's laptop (Ollama on CPU, Core Ultra 7): a local model
 * reads a prompt at 60–85 tokens a second. Sakhi's full tool list alone is
 * about 6,300 tokens, so a turn spent close to two minutes before the first
 * word. Worse, Ollama's default window is 4,096 tokens: its log showed
 * "truncating input prompt … prompt=8275 new=2051", i.e. the model was handed
 * only the LAST quarter of the prompt — no persona, no tool list, no rules —
 * which is why local models answered oddly or called tools that do not exist.
 *
 * Two fixes live here:
 *  - `compactTools` keeps every tool and every parameter, but trims the prose
 *    a large hosted model benefits from and a small one mostly cannot use.
 *  - `contextFor` asks Ollama for a window the prompt actually fits in, in a
 *    few fixed sizes that only ever grow, so the weights are not reloaded for
 *    a different size on every turn.
 */

const firstSentences = (text: string, max: number): string => {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const end = cut.lastIndexOf('. ');
  return end > max * 0.4 ? cut.slice(0, end + 1) : `${cut.replace(/\s+\S*$/, '')}…`;
};

/**
 * An enum property whose description explains each value ("launch_app opens
 * an app. read_screen looks at the screen…") keeps one short clause per value
 * — that is what lets a small model pick the right action — and drops the rest.
 */
function compactEnumGuide(description: string, values: string[]): string {
  const sentences = description.replace(/\s+/g, ' ').split(/(?<=[.;])\s+(?=[a-z_]+\b)/);
  const kept: string[] = [];
  for (const value of values) {
    const s = sentences.find((x) => x.startsWith(`${value} `));
    if (s) kept.push(firstSentences(s.replace(/\s*(?:—|: use it\b|\(e\.g\.).*$/, ''), 90));
  }
  return kept.length ? kept.join(' ') : firstSentences(description, 300);
}

function compactProperty(prop: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...prop };
  const values = Array.isArray(prop.enum) ? (prop.enum as unknown[]).map(String) : null;
  if (typeof prop.description === 'string') {
    out.description = values && prop.description.length > 400
      ? compactEnumGuide(prop.description, values)
      : firstSentences(prop.description, 90);
  }
  if (prop.items && typeof prop.items === 'object') out.items = compactProperty(prop.items as Record<string, unknown>);
  if (prop.properties && typeof prop.properties === 'object') {
    out.properties = Object.fromEntries(Object.entries(prop.properties as Record<string, Record<string, unknown>>)
      .map(([k, v]) => [k, compactProperty(v)]));
  }
  return out;
}

const compacted = new WeakMap<ToolSchema, ToolSchema>();

/** The same tools with shorter wording. Names, parameters, types and enums are untouched. */
export function compactTools(tools: ToolSchema[]): ToolSchema[] {
  return tools.map((t) => {
    const hit = compacted.get(t);
    if (hit) return hit;
    const next: ToolSchema = {
      type: 'function',
      function: {
        name: t.function.name,
        description: firstSentences(t.function.description || '', 180),
        parameters: compactProperty(t.function.parameters as Record<string, unknown>),
      },
    };
    compacted.set(t, next);
    return next;
  });
}

/** A rough token count — about 3.3 characters a token for English prose and JSON. */
export function estimateTokens(messages: ChatMessage[], tools?: ToolSchema[]): number {
  let chars = 0;
  for (const m of messages) {
    chars += (m.content?.length ?? 0) + 8;
    if (m.toolCalls?.length) chars += JSON.stringify(m.toolCalls).length;
    /* An image costs a few hundred tokens whatever its size. */
    if (m.images?.length) chars += m.images.length * 900;
  }
  if (tools?.length) chars += JSON.stringify(tools).length;
  return Math.ceil(chars / 3.3);
}

const BUCKETS = [12288, 16384, 24576, 32768, 65536];
const chosen = new Map<string, number>();

/** The smallest window (from a few fixed sizes) that holds this prompt and its answer; never shrinks for a model. */
export function contextFor(model: string, promptTokens: number, answerTokens: number): number {
  const floor = Number(process.env.OLLAMA_NUM_CTX) || 0;
  const need = Math.max(floor, promptTokens + answerTokens + 256);
  const size = BUCKETS.find((b) => b >= need) ?? BUCKETS[BUCKETS.length - 1];
  const next = Math.max(size, chosen.get(model) ?? 0);
  chosen.set(model, next);
  return next;
}

/** The window a model was last given (for loading it ahead of the first turn). */
export function currentContext(model: string): number {
  return chosen.get(model) ?? Math.max(Number(process.env.OLLAMA_NUM_CTX) || 0, BUCKETS[0]);
}
