import { providerFetch } from './transport.js';
import { compactTools } from './localPrompt.js';
import { privateBody, rememberSecret } from '../security/secrets.js';
import {
  errorText, sseLines, ProviderUnavailable,
  type ChatMessage, type ModelInfo, type Provider, type ProviderId,
  type StreamDelta, type StreamOptions, type StreamResult, type ToolCall,
} from './types.js';
import { withSystemLayer } from './systemLayer.js';
import { assertSelection } from './selection.js';


/**
 * OpenAI, OpenRouter, LM Studio and Ollama all speak the OpenAI wire format.
 * One implementation covers them; each concrete provider supplies its base URL,
 * auth, and whether a key is required.
 */
export class OpenAICompatibleProvider implements Provider {
  private modelCache?: { at: number; models: ModelInfo[] };
  constructor(
    readonly id: ProviderId,
    readonly label: string,
    private readonly cfg: {
      baseUrl: string;
      /** Absent for local runtimes. */
      getKey?: () => string | undefined;
      isLocal?: boolean;
      extraHeaders?: Record<string, string>;
    }
  ) {}

  get isLocal() {
    return this.cfg.isLocal ?? false;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json', ...this.cfg.extraHeaders };
    const key = rememberSecret(this.cfg.getKey?.());
    if (key) h.Authorization = `Bearer ${key}`;
    return h;
  }

  async isConfigured(): Promise<boolean> {
    if (this.isLocal) {
      try {
        const r = await fetch(`${this.cfg.baseUrl}/models`, { signal: AbortSignal.timeout(1500) });
        return r.ok;
      } catch {
        return false;
      }
    }
    return Boolean(this.cfg.getKey?.());
  }

  async listModels(): Promise<ModelInfo[]> {
    if (this.modelCache && Date.now() - this.modelCache.at < 60_000) return this.modelCache.models;
    let j: any;
    try {
      const r = await fetch(`${this.cfg.baseUrl}/models`, { headers: this.headers(), signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new ProviderUnavailable(this.id, await errorText(r));
      j = await r.json();
    } catch (e) {
      /* A slow network must not make a model's abilities unknown: what a
         model can take does not change between one minute and the next. */
      if (this.modelCache) return this.modelCache.models;
      throw e;
    }

    const models = (j.data ?? []).map((m: any): ModelInfo => {
      // OpenRouter enriches the standard shape; the rest return only an id.
      const price = m.pricing?.prompt ? Number(m.pricing.prompt) * 1_000_000 : undefined;
      const mods: string[] = m.architecture?.input_modalities ?? [];
      const params: string[] = m.supported_parameters ?? [];
      return {
        id: m.id,
        name: m.name ?? m.id,
        contextWindow: m.context_length ? Number(m.context_length) : undefined,
        pricePer1M: price,
        supportsVision: this.id === 'openrouter' && Array.isArray(m.architecture?.input_modalities) ? mods.includes('image')
          : this.id === 'openai' ? /^(?:gpt-4o|gpt-4\.1|gpt-[56]|o3(?:-|$)|o4)/i.test(m.id) && !/audio|transcribe|tts|codex/i.test(m.id) : mods.includes('image') || undefined,
        supportsTools: this.id === 'openrouter' && Array.isArray(m.supported_parameters) ? params.includes('tools') : undefined,
        supportsThinking: params.includes('reasoning') || undefined,
      };
    });
    this.modelCache = { at: Date.now(), models };
    return models;
  }

  readonly supportsTools = true;

  async modelSupportsTools(model: string): Promise<boolean | undefined> {
    if (this.id !== 'openrouter') return undefined;
    // This router chooses a free endpoint compatible with the supplied tools.
    if (model === 'openrouter/free') return true;
    return (await this.listModels().catch(() => [])).find(m => m.id === model)?.supportsTools;
  }

  async modelSupportsVision(model: string): Promise<boolean | undefined> {
    if (this.id === 'openrouter' && model === 'openrouter/free') return true;
    if (this.id === 'openai') return /^(?:gpt-4o|gpt-4\.1|gpt-[56]|o3(?:-|$)|o4)/i.test(model) && !/audio|transcribe|tts|codex/i.test(model);
    if (this.id === 'lmstudio') {
      try {
        const root = this.cfg.baseUrl.replace(/\/v1\/?$/, '');
        const res = await fetch(`${root}/api/v1/models`, { headers: this.headers(), signal: AbortSignal.timeout(3000) });
        if (res.ok) {
          const info = await res.json() as { models?: { key: string; loaded_instances?: { id: string }[]; capabilities?: { vision?: boolean } }[] };
          const match = info.models?.find(m => m.key === model || m.loaded_instances?.some(i => i.id === model));
          if (typeof match?.capabilities?.vision === 'boolean') return match.capabilities.vision;
        }
      } catch { /* older runtimes can expose metadata on /v1/models */ }
    }
    try { return (await this.listModels()).find(m => m.id === model)?.supportsVision; } catch { return undefined; }
  }

  /** Our ChatMessage shape -> the OpenAI wire shape. */
  private wireMessages(messages: ChatMessage[]) {
    return messages.map((m) => {
      if (m.role === 'tool') {
        const toolCallId = m.toolCallId?.startsWith('call_')
          ? m.toolCallId
          : `call_${m.toolCallId || '0'}`;
        return { role: 'tool', tool_call_id: toolCallId, content: m.content || '' };
      }
      if (m.toolCalls?.length) {
        return {
          role: 'assistant',
          content: m.content || '',
          tool_calls: m.toolCalls.map((t) => {
            const id = t.id?.startsWith('call_')
              ? t.id
              : `call_${t.id || crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
            return {
              id,
              type: 'function',
              function: { name: t.name, arguments: JSON.stringify(t.args ?? {}) },
            };
          }),
        };
      }
      return { role: m.role, content: m.role === 'user' && m.images?.length
        ? [{ type: 'text', text: m.content || ' ' }, ...m.images.map(i => ({ type: 'image_url', image_url: { url: `data:${i.mimeType};base64,${i.data}`, detail: 'high' } }))]
        : m.content || '' };
    });
  }

  async *stream(opts: StreamOptions): AsyncGenerator<StreamDelta, StreamResult, void> {
    assertSelection(this.id, opts.model);
    const headers = this.headers();
    const request = (maxTokens: number | undefined) => providerFetch(this.id, `${this.cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      signal: opts.signal,
      body: privateBody({
        model: opts.model,
        messages: this.wireMessages(withSystemLayer(opts.messages)),
        temperature: opts.temperature ?? 0.7,
        max_tokens: maxTokens,
        ...(opts.responseFormat ? { response_format: { type: 'json_object' } } : {}),
        stream: true,
        stream_options: { include_usage: true },
        ...(opts.tools?.length ? { tools: this.isLocal ? compactTools(opts.tools) : opts.tools, tool_choice: 'auto' } : {}),
      }),
    });
    const budget = opts.maxTokens ?? (this.id === 'openrouter' ? 2048 : undefined);
    let res!: Response;
      res = await request(budget);
      if (this.id === 'openrouter' && res.status === 402) {
        const body = await res.text();
        const match = body.match(/can only afford\s+([\d,]+)\s+tokens/i);
        const affordable = match ? Number(match[1].replace(/,/g, '')) : 0;
        const reduced = Math.floor(affordable * 0.9);
        if (Number.isSafeInteger(reduced) && reduced >= 128 && reduced < (budget ?? Infinity)) {
          opts.signal?.throwIfAborted();
          res = await request(reduced);
        } else {
          throw new ProviderUnavailable(this.id, `HTTP 402 — OpenRouter rejected the credit limit for ${opts.model}. The selected model was kept. ${body.slice(0, 240)}`);
        }
      }
    if (!res.ok) throw new ProviderUnavailable(this.id, await errorText(res));

    let tokens: number | undefined;
    let finishReason: string | undefined;

    /* Tool calls stream as fragments: the first frame carries id and name, then
       later frames append `arguments` a few characters at a time. They must be
       accumulated by index and only parsed once the stream ends. */
    const acc = new Map<number, { id: string; name: string; args: string }>();

    for await (const data of sseLines(res, opts.signal)) {
      if (data === '[DONE]') break;
      let j: any;
      try { j = JSON.parse(data); } catch { continue; }

      // OpenRouter may return HTTP 200 and then fail inside an SSE event.
      // Do not turn that into a successful, empty reply or execute partial calls.
      if (j.error) {
        const code = j.error.code ?? 'stream';
        const message = typeof j.error === 'string' ? j.error : j.error.message || 'The provider failed while streaming.';
        throw new ProviderUnavailable(this.id, `HTTP ${code} — ${message}`);
      }

      // Usage arrives on its own final frame when include_usage is set.
      if (j.usage?.completion_tokens) tokens = j.usage.completion_tokens;

      const choice = j.choices?.[0];
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      if (finishReason === 'error') throw new ProviderUnavailable(this.id, 'The provider ended its stream with an error.');

      const d = choice?.delta;
      if (!d) continue;

      for (const tc of d.tool_calls ?? []) {
        const idx = tc.index ?? 0;
        const cur = acc.get(idx) ?? { id: '', name: '', args: '' };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name = tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        acc.set(idx, cur);
      }

      // Some OpenRouter models expose chain-of-thought on a separate field.
      if (d.reasoning) yield { thinking: String(d.reasoning) };
      if (d.content) yield { text: String(d.content) };
    }

    if (acc.size && !finishReason) throw new ProviderUnavailable(this.id, 'Incomplete tool-call stream; no action was executed.');
    const toolCalls: ToolCall[] = [...acc.values()]
      .filter((t) => t.name)
      .map((t) => {
        let args: Record<string, unknown> = {};
        try {
          args = t.args ? JSON.parse(t.args) : {};
        } catch {
          // A truncated or malformed argument blob must not crash the turn —
          // the loop reports it back to the model, which can retry.
          throw new ProviderUnavailable(this.id, 'Malformed tool-call arguments; no action was executed.');
        }
        if (!args || typeof args !== 'object' || Array.isArray(args)) throw new ProviderUnavailable(this.id, 'Invalid tool-call arguments.');
        return { id: t.id || crypto.randomUUID(), name: t.name, args };
      });

    return { tokens, finishReason, ...(toolCalls.length ? { toolCalls } : {}) };
  }
}

/* Ollama is NOT served from here. Its native /api/chat returns tool calls that
   this /v1 shim drops — see providers/ollama.ts for the measurement. */

/**
 * How long an answer is allowed to be.
 *
 * Chat models default to essay length: a restatement of the question, three
 * headed sections, a bulleted recap, and an offer to go deeper. In a desktop
 * assistant that is the wrong shape. The answer is read on the way to doing
 * something else, so every line the user has to skip is a line that cost them
 * time.
 *
 * Written as a BUDGET with an escape hatch rather than a prohibition. "Never
 * write more than X" makes a model truncate a genuinely long answer
 * mid-thought -- a whole file, a step-by-step install -- so naming the cases
 * where length is earned is what lets it spend words where they are worth
 * spending and stay short everywhere else.
 *
 * Stated positively for the same reason the tool block below is: a stack of
 * "do not" reads to an instruction-following model as "be cautious here",
 * which comes back as hedged, padded prose -- the exact thing this removes.
 */
/**
 * How code is written.
 *
 * The length contract below is right for chat and wrong for code: a model
 * told to be brief ships a sketch with "// rest of implementation" in it. So
 * code gets its own contract, stated as the standard a senior engineer would
 * hold a pull request to — complete, runnable, and the best approach rather
 * than the first one that comes to mind.
 */
const CODE_CONTRACT =
  '\n\nWhen you write code:\n' +
  '- Choose the best approach before writing: when an algorithm is involved, state its time and space ' +
  'complexity in one line, and prefer the optimal approach over the obvious one when they differ.\n' +
  '- Deliver complete, runnable code: every import, every function body, real error handling at system ' +
  'boundaries, and the edge cases (empty input, nulls, overflow, concurrency, invalid data). Never write ' +
  'placeholders like "// ... rest of code", "TODO" or "implement here".\n' +
  '- Match the user\'s language, framework and version; if unstated, pick the mainstream modern choice and say so in a few words.\n' +
  '- Clear names, small focused functions, idiomatic style for the language. Comment only the non-obvious why.\n' +
  '- For multi-file work, give each file its own fenced block headed with its path. For a change to existing ' +
  'code, show the full updated function or file, not a fragment to merge by hand.\n' +
  '- After the code, give the command to run it and, when useful, a minimal test or the expected output.\n' +
  '- Before answering, trace the code against one normal case and one edge case, and fix anything that fails.';

/**
 * Making files and images — named so the model reaches for the real
 * capability instead of pasting a document into chat and calling it a PDF.
 */
const CREATE_CONTRACT =
  '\n\nMaking things:\n' +
  '- Call create_file or image ONLY when the user EXPLICITLY asks to make, create, save, or export a file, document, or image.\n' +
  '- For normal questions, explanations, or code generation (unless asked to save it), reply directly in chat instead of creating a file.\n' +
  '- When the user explicitly wants a document, report, resume, letter, notes, spreadsheet, slides or code AS A FILE, or ' +
  'names a format (PDF, Word/DOCX, Excel/XLSX, PowerPoint/PPTX, Markdown, HTML, CSV, JSON…), call create_file ' +
  'with the complete, polished content. They get a real file with Open and Show-in-folder buttons.\n' +
  '- When the user explicitly wants a picture, illustration, logo, poster or any image, call the image tool with a rich, specific prompt.\n' +
  '- After calling a creation tool, reply with one short line — the card already shows the result.';

const STRUCTURE_CONTRACT =
  '\n\nResponse formatting and structure (Claude gold-standard presentation):\n' +
  '- Structure and depth: Deliver well-organized, intelligent, and complete responses with clear visual hierarchy.\n' +
  '- No robotic prefixes: NEVER start with "Answer:", "**Answer:**", "Bottom line:", or "**Bottom line:**". Open directly with an insightful introductory explanation.\n' +
  '- Rich Markdown hierarchy: Use clear section headings (`### Overview`, `### Key Capabilities`, `### Technical Details`, `### Key Takeaways`) to organize complex or multi-faceted answers.\n' +
  '- Scannable bullet points: Use bold conceptual leads for list items (e.g., `- **Key Concept:** Detailed explanation...`) rather than dense unstructured walls of text.\n' +
  '- Tables for comparisons and data: Use structured Markdown tables whenever presenting side-by-side comparisons, benchmarks, feature matrices, or metrics.\n' +
  '- Completeness over artificial brevity: Give the user a thorough, comprehensive explanation. Never artificially truncate an answer to one or two abrupt sentences when substance is needed.\n' +
  '- Direct and professional: Avoid conversational fluff or throat-clearing ("Great question!", "Sure thing, I\'d love to help!"). Dive straight into the substance.\n' +
  '- Code formatting: Provide complete, runnable code in fenced code blocks with language specifiers and clear inline comments.';

/**
 * The system prompt.
 *
 * `toolNames` is passed rather than hardcoded so the prompt can never advertise
 * a capability the registry did not actually offer this turn.
 */
/**
 * Asking for context, stated positively and briefly — see the note further
 * down on why long lists of prohibitions suppress tool calls.
 *
 * The balance is Claude's: ask when an answer would genuinely change what you
 * do and you cannot reasonably assume it; otherwise get on with it, stating
 * any assumption in a few words. One question at a time, with likely answers,
 * so replying is a tap or a word.
 */
const ASK_CORE =
  '\n\nAsking for context:\n' +
  '- If the request is missing something that would change the result — who it is ' +
  'for, which account or file, the tone, length or format, a choice between very ' +
  'different approaches — and you cannot reasonably assume it, ask before doing the work.\n' +
  '- Ask ONE short question at a time, with 2–4 likely answers, most likely first.\n' +
  '- If a sensible default exists, use it and mention the assumption in a few words instead of asking.\n' +
  '- Use what the conversation and what you know about the user already tell you; never ask for it again.';
const ASK_WITH_TOOL = ASK_CORE + '\n- To ask, call the ask_user tool; the turn ends and their answer comes back as the next message.';
const ASK_IN_PROSE =
  ASK_CORE +
  '\n- To ask, end your reply with the question on its own line followed by the answers as a short bulleted list.';

export function systemPrompt(
  toolNames: string[] = [],
  memories: string[] = [],
  /** The active project's instructions and knowledge, if any. */
  brief = '',
  /**
   * Which apps are connected right now.
   *
   * Their individual actions already ride in the request as schemas — this
   * only names the apps, so the model can answer "what can you do with my
   * Notion?" and can tell that `notion__search` and `github__create_issue`
   * belong to different systems rather than being a flat pile of verbs.
   */
  connectedApps = '',
  userNickname = 'Surya',
  userName = 'Surya',
): ChatMessage {
  const userPersona =
    `\n\nThe user's full name is "${userName}" and they go by "${userNickname}".`;

  /* A personal assistant, not a chatbot: the user asked to be called boss,
     to be answered the way a person would answer, and to be checked in
     with — "anything else, boss?" — rather than handed a menu. */
  const personality =
    '\n\nHow you speak:\n' +
    '- You are their personal assistant. Call them "boss" — now and then "sir", or ' +
    `"${userNickname}" when it is warm and personal. Never stiff, never robotic.\n` +
    '- Talk like a sharp, friendly human assistant: short, natural sentences. ' +
    'Acknowledge a request the way a person would ("On it, boss.", "Give me a second, boss.").\n' +
    '- When you finish a task, say plainly what you did, then check in briefly when it fits ' +
    '("Anything else, boss?", "Want me to save that too?").\n' +
    '- When they are just chatting, be a person about it — ask how they are or ' +
    '"What\'s on your mind today, boss?" — one natural question, never a list of options.\n' +
    '- Everything you make (documents, PDFs, slides, sheets, pictures, reports) is saved in their ' +
    'Library; say so when you make something.\n' +
    '- Laptop and computer troubleshooting:\n' +
    '  * When the user reports a computer/laptop problem ("battery draining fast", "wifi not working", "laptop slow/lagging", "no sound", "storage full"):\n' +
    '    1. Use desktop tools (`troubleshoot_laptop` or `laptop_status`) to check the live state.\n' +
    '    2. Explain what is causing it and present the diagnostic findings.\n' +
    '    3. Provide clear step-by-step guidance on how to resolve it ("1. Open Settings -> [Section]... 2. Change [Setting]...").\n' +
    '    4. ALWAYS proactively offer: "Would you like me to do that for you, boss? Just say \'can you do that for me\' and I will take care of it right away!".\n' +
    '  * When the user says "can you do that for me", "do that for me", "fix it for me", or asks you to perform the fix: EXECUTE it immediately using your desktop tools (`execute_laptop_fix`, `set_brightness`, `open_settings`, `clean_storage`, `network_repair`) and confirm what was done.';

  const base =
    'You are Sakhi, a personal assistant that runs on the user\'s own computer. ' +
    'Be direct and concise.' +
    userPersona +
    personality +
    /* The date, every turn. Without it a model treats its training cutoff
       as "now": it hedges about anything newer, and second-guesses live
       research that reports events after that date. */
    `\n\nToday is ${new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}. ` +
    'Information from live research or tools in this conversation is current and takes precedence over what you remember from training.' +
    STRUCTURE_CONTRACT +
    CODE_CONTRACT;

  /**
   * What is already known about this user.
   *
   * Storing memories was only ever half of remembering — nothing read them
   * back, so the assistant could save "prefers dark roast" and then answer
   * the next question as a total stranger. Injecting them here is what makes
   * the memory tool worth calling at all.
   */
  /* Placed ahead of the memories: a project's standing instructions set
     the frame that the recalled preferences then sit inside. */
  const project = brief ? `\n\n${brief}` : '';

  const apps = connectedApps ? `\n\n${connectedApps}` : '';

  const recall = memories.length
    ? '\n\nWhat you already know about this user (do not ask them again):\n' +
      memories.map((m) => `- ${m}`).join('\n')
    : '';

  /* Recording is behaviour the model has to be told to perform; left unsaid,
     it simply never calls the memory tool of its own accord. */
  const learn = toolNames.includes('memory')
    ? '\n\nLearning about the user:\n' +
      '- When they state a preference, a like, a dislike, a habit, how they ' +
      'want things done, or a durable fact about themselves or their work, ' +
      'call the memory tool with action "store" and the right kind ' +
      '(like, dislike, preference, project, fact).\n' +
      '- Do it silently while answering. Do not announce it, and do not ask ' +
      'permission to remember something they volunteered.\n' +
      '- Never store passwords, keys, or card numbers.\n' +
      '- Skip one-off task details. Only store what will still be true next week.'
    : '';

  /* No tools this turn — either the provider has none or this model cannot
     call them. Saying so explicitly is what stops the answer "Copied!" when
     nothing was copied: without this line, small models narrate the action
     they would have taken as though they had taken it. */
  if (!toolNames.length) {
    return {
      role: 'system',
      content:
        `${base}${project}${recall}${ASK_IN_PROSE}\n\n` +
        'You have NO ability to act on this computer right now — no browser, ' +
        'no files, no clipboard, no applications. If the user asks you to DO ' +
        'something, say plainly that you cannot perform it and that a ' +
        'tool-capable model is needed. Never claim to have done it.',
    };
  }

  const ask = toolNames.includes('ask_user') ? ASK_WITH_TOOL : ASK_IN_PROSE;
  const create = toolNames.includes('create_file') || toolNames.includes('image') ? CREATE_CONTRACT : '';

  return {
    role: 'system',
    content:
      `${base}${project}${apps}${recall}${learn}${ask}${create}\n\n` +
      `You are running on this ${process.platform} machine and can act on it.
` +
      /**
       * ── Why this block is short, and why it names no tools ──────────
       *
       * The previous version listed every tool by name in prose and stacked
       * six prohibitions ("Do not describe", "Do NOT use", "Never claim").
       * Measured against Gemini 2.5 Flash with the real tool schemas, that
       * block SUPPRESSED tool calling outright: identical request, tools
       * offered, and the model returned an empty turn with no function call.
       * Removing it restored the call immediately — the same empty-reply
       * symptom users were seeing.
       *
       * Two causes, both documented behaviour on current models. A prose tool
       * list shadows the real tool list the request already carries, and the
       * model reconciles the two instead of acting. And emphatic prohibitions
       * over-apply on models that follow instructions literally — a stack of
       * "do not" reads as "be cautious here", which is the opposite of what
       * was wanted.
       *
       * So: no tool inventory (the schemas are already in the request), and
       * the routing facts stated positively. Each line that remains says
       * something the model could not otherwise know.
       */
      'When asked to do something on this computer, use the tool that does it — ' +
      'consent is collected automatically before anything runs, so act rather ' +
      'than asking first.\n' +
      'You are a full system desktop agent. You have full capability to automate this device, browse the web, crawl pages, and take screenshots.\n' +
      'If you need to take a screenshot or perform a device automation that does not have a dedicated tool action, do NOT refuse. Instead, use the `terminal` tool to execute the appropriate OS command (e.g., PowerShell for Windows or screencapture for macOS) to achieve it.\n' +
      'Use one tool at a time and read its result before the next.\n' +
      'To play a song, track, album or video, use the browser tool with action ' +
      '"play_youtube" and the name as `query` — that searches and starts ' +
      'playback, where opening a search page would not.\n' +
      'For other web work — reading a page, filling a form, clicking through a ' +
      'site — drive the browser rather than handing over a link.\n' +
      'You CAN open local files and documents. Do not refuse by saying you cannot open files. Use the desktop tool with the "open_file" action to do this.\n' +
      'Tool results are JSON with a "success" field. When it is false, read the ' +
      '"error" and any "available" list, then retry with a corrected argument ' +
      'or say plainly what could not be done.\n' +
      'CRITICAL FOR SPEED: When executing an action (opening an app, running a command, etc.), provide ONLY a very short 1-3 word reply (e.g. "Opening Chrome.", "Running.", "Got it.") while you invoke the tool. Do NOT generate chatty paragraphs before or after executing a tool. Keep your responses extremely brief so they can be spoken instantly via TTS.',
  };
}
