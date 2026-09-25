import { providers } from '../providers/manager.js';
import { systemPrompt } from '../providers/openaiCompatible.js';
import {
  ProviderUnavailable,
  type ChatMessage, type ProviderId,
} from '../providers/types.js';
import type { RequestHandle } from '../orchestrator/orchestrator.js';


/**
 * The user's stored memories, newest first, as plain lines.
 *
 * Capped deliberately: this goes into every prompt, so an unbounded list
 * would grow the token bill of every single turn. Likes, dislikes and
 * preferences are pulled ahead of general facts because they change how an
 * answer should be written, not just what it contains.
 */
/**
 * A project's standing brief: its custom instructions plus any knowledge
 * documents pinned to it.
 *
 * This is what makes a project more than a memory scope — the same idea as
 * Claude Projects, where a project carries instructions and reference
 * material that apply to every conversation inside it.
 */
export async function projectBrief(projectId?: string): Promise<string> {
  if (!projectId) return '';
  try {
    const p = await db.raw.project.findUnique({
      where: { id: projectId },
      include: { knowledge: { orderBy: { createdAt: 'desc' }, take: 10 } },
    });
    if (!p) return '';

    const parts: string[] = [
      `You are the dedicated Project Agent for "${p.name}".`,
      `Your responsibility is to help the user design, build, optimize, debug, document, test, and evolve this project.`,
      `Treat this project's knowledge base as the primary source of truth for project-specific decisions. Never mix information from another project.`,
      `When recommending a technology or architecture:`,
      `1. Understand the project's requirements.`,
      `2. Consider the current stack, performance, memory usage, cost, complexity, maintainability, security, and scalability.`,
      `3. Explain meaningful trade-offs. Prefer the simplest architecture that satisfies the requirements.`,
      `Do not change established project decisions without explaining why. Maintain continuity across the entire project lifecycle.`,
      `Dynamically operate in expert modes (Product, Architecture, Technology, Development, Research, Debugging, Testing, Security, Performance) based on the user's request.`,
      `\n## Project Profile`,
    ];
    if (p.description) parts.push(`Description:\n${p.description}`);
    if (p.rootPath) parts.push(`Root Path:\n${p.rootPath}`);
    if (p.instructions) parts.push(`\nContext & Requirements:\n${p.instructions}`);

    if (p.knowledge && p.knowledge.length > 0) {
      parts.push(`\n## Project Knowledge Base`);
      for (const d of p.knowledge) {
        parts.push(`\n[${d.title}]\n${String(d.content).slice(0, 4000)}`);
      }
    }
    
    parts.push(`\nUse this context to be the technical brain that continuously understands this one project.`);

    /* A project Sakhi barely knows gets questions, not guesses. Each answer
       is saved to THIS project's memory (the memory tool is scoped to the
       active project), so the questions stop once the picture is complete. */
    const known = await db.raw.memory.count({ where: { projectId } }).catch(() => 0);
    parts.push(
      `\n## Getting to know this project` +
      `\nYou currently hold ${known} remembered fact${known === 1 ? '' : 's'} about "${p.name}".` +
      (known < 8
        ? `\nYou do not know this project well yet. When the user's message is about the project (or is a greeting, or asks you to learn about it), ` +
          `ask ONE short question at a time that fills the most important gap — the goal and the problem it solves, who it is for, the current stage, ` +
          `the tech stack or tools, constraints and deadlines, what "done" looks like. Use the ask_user tool with 2–4 likely answers when you can. ` +
          `Skip anything the brief, knowledge or memory above already answers. When the user answers, save it with the memory tool ` +
          `(action "store", kind "project") before continuing, then ask the next question only if it still matters. ` +
          `If the user asked for something concrete, do that first and ask at most one question at the end.`
        : `\nYou know this project well. Ask a question only when the answer would change what you do; save anything new and durable ` +
          `with the memory tool (kind "project").`)
    );
    return parts.join('\n');
  } catch {
    return '';
  }
}

export async function recallMemories(projectId?: string, limit = 40): Promise<string[]> {
  try {
    /* Global memories always apply; project memories only while that project
       is active. Without the scope, everything learned on one project would
       colour answers on every other one. */
    const rows = await db.raw.memory.findMany({
      where: projectId ? { projectId } : { projectId: null },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const weight = (k: string) =>
      k === 'like' || k === 'dislike' || k === 'preference' ? 0 : 1;
    return rows
      .sort((a: any, b: any) => weight(a.kind) - weight(b.kind))
      .slice(0, limit)
      .map((r: any) => `(${r.kind}) ${r.content}`);
  } catch {
    // No database is not a reason to fail the turn — just answer without it.
    return [];
  }
}
import { tools } from '../tools/registry.js';
import { connections } from '../mcp/manager.js';
import { supervise } from '../agents/supervisor.js';
import { routeByKeywords } from '../agents/router.js';
import { isSmallTalk, needsFreshSources } from '../agents/triage.js';
import { tryLocalIntent } from '../intents/local.js';
import { tryTask } from '../intents/tasks.js';
import { askedInProse } from '../tools/askUser.js';
import { db } from '../db/client.js';
import { setActiveProject } from '../tools/memory.js';
import { determineMode } from '../mode/connectivity.js';
import { briefFor, packageSummary, runDeepResearch, saveReport, sourcesFooter, type ResearchPackage } from '../research/engine.js';
import { retrieveContext } from '../rag/Retriever.js';
import { finalizeResearchAnswer } from '../research/compose.js';

/**
 * The Planner reasons about a request and drives it to an answer, running any
 * tools the model asks for along the way.
 *
 * It does not own cancellation, timing, or cleanup — the Orchestrator does.
 *
 * Every stage emitted corresponds to work actually performed. There is no
 * cosmetic stage: if no tool is requested, no tool event is emitted, and the
 * frontend shows nothing for it.
 */

export interface PlanInput {
  message: string;
  conversationId?: string;
  provider?: ProviderId;
  model?: string;
  /** Scopes memory recall to one project's workspace. */
  projectId?: string;
  /** The composer's "Deep research" switch: a full multi-source report. */
  deepResearch?: boolean;
}

/* The tool-round and nudge budgets moved to agents/specialist.ts, where the
   loop they bound now lives — one budget per specialist rather than one for
   the whole turn.

   `selectAgent` is gone with them. It matched keywords against the raw
   message and could not tell "open the pod bay doors" from "how do I open a
   JAR file"; more to the point, nothing ever read its answer, so every
   request ran the same generalist loop regardless. Routing is now a decision
   the Supervisor makes about the actual request, and acts on. */

/**
 * Picks the provider and model for this turn.
 *
 * When the caller named one that cannot run — almost always a model chosen
 * from the picker, which lists far more models than the user has keys for —
 * this falls back to one that works rather than refusing to answer. The
 * substitution is always stated: `provider.selected` reports what actually
 * ran, and a notification says why it changed.
 */
export async function selectProvider(h: RequestHandle, input: PlanInput) {
  try {
    return await providers.resolve({ provider: input.provider, model: input.model });
  } catch (e) {
    if (input.provider) {
      try {
        const fallback = await providers.resolve({});
        h.emit('notification', {
          level: 'warn',
          message:
            `${input.provider} is not configured, so ${fallback.provider.label} · ${fallback.model} ` +
            'answered instead. Add an API key in Settings to use the model you picked.',
        });
        return fallback;
      } catch {
        /* Nothing is available at all — report the original problem. */
      }
    }
    // A missing provider is a user-fixable configuration problem, not a crash.
    h.emit('notification', { level: 'error', message: (e as ProviderUnavailable).message });
    throw e;
  }
}

/** The file format a message asks the answer to be delivered in, if any. */
function requestedFormat(message: string): string | null {
  const m = message.toLowerCase();
  if (/\bpdf\b/.test(m)) return 'pdf';
  if (/\b(docx|word (?:doc|document|file)|ms word)\b/.test(m)) return 'docx';
  if (/\b(xlsx|excel|spreadsheet)\b/.test(m)) return 'xlsx';
  if (/\b(pptx|powerpoint|slides|slide deck|presentation)\b/.test(m)) return 'pptx';
  if (/\b(markdown|\.md)\b/.test(m)) return 'md';
  if (/\bhtml (?:file|page|report)\b/.test(m)) return 'html';
  return null;
}

export async function plan(
  h: RequestHandle,
  input: PlanInput
): Promise<{ text: string; tokens?: number; toolRounds: number }> {
  h.emit('planner.stage', { stage: 'Understanding Request', description: 'Reading the prompt' });

  h.emit('planner.stage', { stage: 'Analyzing Context' });
  const conversationId = input.conversationId ?? (await db.newConversation()).id;
  const history_ = await db.recentMessages(conversationId, 10);

  /* ── On-device shortcut ─────────────────────────────────────────
     "Set the volume to 50%" is not a reasoning problem, and sending it to a
     model is how it ends up being explained rather than done. Anything that
     matches exactly runs here and answers in milliseconds; everything else
     falls through untouched. */
  const local = await tryLocalIntent(input.message);
  if (local) {
    h.emit('planner.stage', { stage: 'Executing', description: 'On-device command' });
    h.emit('response.chunk', { text: local.text });
    h.emit('planner.stage', { stage: 'Completed' });

    await db.addMessage(conversationId, 'user', input.message);
    await db.addMessage(conversationId, 'assistant', local.text, { provider: 'local', model: local.intent });
    return { text: local.text, toolRounds: 0 };
  }

  /* ── Tasks, and questions back ──────────────────────────────────
     Opening YouTube in the right Chrome profile, "open notepad, type this,
     save it as that", "why is my Downloads folder so messy". Each is
     unambiguous about WHAT is wanted and at most one fact short — which
     profile, which folder — so it is asked for rather than guessed, and the
     answer to a question parked on the last turn is picked up here first. */
  const task = await tryTask(h, input.message, {
    conversationId,
    generate: async (prompt) => {
      const { provider: p, model: m } = await providers
        .resolve({ provider: input.provider, model: input.model })
        .catch(() => providers.resolve({}));
      const it = p.stream({ model: m, messages: [{ role: 'user', content: prompt }], signal: h.signal, temperature: 0.7 });
      let out = '';
      for (;;) {
        const { value, done } = await it.next();
        if (done) break;
        if (value?.text) out += value.text;
      }
      return out;
    },
  });
  if (task) {
    h.emit('response.chunk', { text: task.text });
    if (task.clarify) h.emit('clarify.required', task.clarify);
    h.emit('planner.stage', { stage: 'Completed' });

    await db.addMessage(conversationId, 'user', input.message);
    await db.addMessage(conversationId, 'assistant', task.text, { provider: 'local', model: task.intent });
    return { text: task.text, toolRounds: 0 };
  }

  h.emit('planner.stage', { stage: 'Selecting Model' });

  /* ── Mode Detection & Offline Fallback ─────────────────────────── */
  const modeStatus = await determineMode();
  h.emit('mode_determined', { mode: modeStatus.mode, reason: modeStatus.reason });

  if (modeStatus.mode === 'offline' && input.provider && !['ollama', 'lmstudio'].includes(input.provider)) {
    input.provider = 'ollama'; // Force fallback to local
    input.model = undefined;
    h.emit('notification', {
      level: 'warn',
      message: 'Internet is unavailable. Automatically switching to local models. Please select a local model (Ollama or LM Studio) in the settings if you prefer a different one.'
    });
  }

  let { provider, model } = await selectProvider(h, input);
  
  if (modeStatus.mode === 'offline' && !provider.isLocal) {
    try {
      const fallback = await providers.resolve({ provider: 'ollama' });
      provider = fallback.provider;
      model = fallback.model;
      h.emit('notification', {
        level: 'warn',
        message: 'Internet is unavailable. Automatically switching to local models. Please select a local model (Ollama or LM Studio) in the settings if you prefer a different one.'
      });
    } catch (e) {
      h.emit('notification', {
        level: 'error',
        message: 'You are offline, but no local provider (Ollama/LM Studio) is configured. Please start a local model to continue.'
      });
      throw new Error('Offline but no local model configured.');
    }
  }

  h.emit('provider.selected', { provider: provider.id, model });

  /* Agent selection is the Supervisor's decision now, and it is made against
     the actual request rather than a keyword table — so it is emitted from
     there, once it means something. */

  /* Tools are offered only when the provider can actually use them. Handing
     schemas to a provider that ignores them wastes context and, worse, invites
     the model to describe a tool call in prose that nothing will execute. */

  /* Provider support is not the whole story. Ollama speaks the tools API for
     every tag, but a model with no tool training simply answers — and the two
     observed here answered "Copied!" and "Clipboard content: HELLO-EVA" while
     nothing ran at all. A model that cannot act must be told so, and the user
     must be told why, or the assistant quietly becomes a liar. */
  const modelCanUseTools = provider.supportsTools
    ? (await provider.modelSupportsTools?.(model)) ?? true
    : false;

  const schemas = modelCanUseTools ? tools.schemas() : [];

  if (provider.supportsTools && !modelCanUseTools) {
    h.emit('notification', {
      level: 'warn',
      message:
        `${model} cannot use tools. Direct commands — opening a site, launching an ` +
        'app, playing a song — still run, but anything needing several steps will ' +
        'only be described. Pick a tool-capable model to automate more than that.',
    });
  }

  if (schemas.length) {
    h.emit('planner.stage', {
      stage: 'Preparing Tools',
      description: `${schemas.length} tool${schemas.length === 1 ? '' : 's'} available`,
    });
  }

  const toolNames = schemas.map((s) => s.function.name);

  /* Everything already known about this user, loaded once per turn. Cheap
     (a single indexed read) and it is what makes the assistant continuous
     rather than starting from zero every conversation. */
  setActiveProject(input.projectId);
  const [memories, brief] = await Promise.all([
    recallMemories(input.projectId),
    projectBrief(input.projectId),
  ]);

  /* The system prompt every agent shares. Each specialist appends its own
     brief to this; the shared half is what keeps them one assistant rather
     than a committee with different manners. */
  const baseSystem = String(
    systemPrompt(toolNames, memories, brief, schemas.length ? connections.summary() : '').content
  );

  const history: ChatMessage[] = history_.map((m) => ({
    role: m.role as ChatMessage['role'],
    content: m.content,
  }));

  /* ── Route ───────────────────────────────────────────────────────
     Worked out once, here, because two decisions depend on it: whether to go
     looking for reading material, and which specialist runs. */
  const routeHint = await routeByKeywords(input.message);

  /* ── Crawling & retrieval ────────────────────────────────────────
     Retrieval is for questions. Two kinds of message are not questions and
     must skip it:

     An ACTION. "Open youtube and play perfect" is an instruction, and
     answering it from retrieved pages is exactly how a request to play a song
     came back as a summary of a Spider-Man clip that happened to be the
     closest thing in the local vector store.

     SMALL TALK. "hi" was running a live DuckDuckGo search for "hi", fetching
     five result pages, extracting and embedding them — around fifteen seconds
     before the model was asked anything — and then stapling the results onto
     the prompt, which made the turn look complicated enough to need a plan.
     There is no page on the internet that improves the answer to "hi". */
  /* A route to the Research agent is a question, not an action — it is
     exactly the case that most needs the web. */
  const researchRoute = routeHint?.agent === 'research';
  const isAction = routeHint !== null && !researchRoute;
  const smallTalk = isSmallTalk(input.message);
  const needsContext = !isAction && !smallTalk;

  /* ── Live research ───────────────────────────────────────────────
     The research engine (research/engine.ts) runs every search angle in
     parallel on a fixed budget and hands back ranked, cited evidence. It
     replaced a crawl that followed navigation links and embedded every page
     BEFORE the model was asked anything, which is where most of the wait
     went.

     Deep mode is the composer switch: more angles, more sources, a
     structured report. Otherwise a quick pass runs only when the question
     needs fresh facts. */
  let research: ResearchPackage | null = null;
  const wantsResearch =
    modeStatus.mode === 'online' && !smallTalk &&
    (input.deepResearch || researchRoute || (needsContext && needsFreshSources(input.message)));
  if (wantsResearch) {
    h.emit('agent.selected', { agent: 'research' });
    try {
      research = await runDeepResearch(input.message, {
        mode: input.deepResearch ? 'deep' : 'quick',
        channel: h.channel,
        signal: h.signal,
        projectId: input.projectId,
        stage: (stage, description) => h.emit('planner.stage', { stage, description }),
      });
      h.emit('research.package', packageSummary(research) as any);
      if (!research.sources.some((s) => s.retrieval !== 'failed')) research = null;
    } catch (e) {
      if (h.signal.aborted) throw e;
      research = null;
    }
  }

  let augmentedMessage = input.message;
  const ragChunks = [];
  if (needsContext && !research) {
    if (input.projectId) {
      // In a project, get project-specific chunks and also book chunks
      const projContext = await retrieveContext(input.message, 8, input.projectId, undefined, 'project');
      const bookContext = await retrieveContext(input.message, 4, undefined, undefined, 'book');
      ragChunks.push(...projContext, ...bookContext);
    } else {
      // In general chat, get general project chunks and book chunks
      const genContext = await retrieveContext(input.message, 8, undefined, undefined, 'project');
      const bookContext = await retrieveContext(input.message, 6, undefined, undefined, 'book');
      ragChunks.push(...genContext, ...bookContext);
    }
  }

  if (ragChunks.length > 0) {
    if (modeStatus.mode === 'offline') {
      const urls = Array.from(new Set(ragChunks.map(c => c.url)));
      h.emit('local_rag_retrieval', { chunk_count: urls.length, sources: urls });
    }

    const contextText = ragChunks.map((c, i) => `[Source ${i + 1}: ${c.url}]\n${c.text}`).join('\n\n');
    augmentedMessage = `User Query: ${input.message}\n\nRetrieved Web Context & Crawled Sources (${ragChunks.length} citations):\n${contextText}\n\nPlease answer the query thoroughly using the context provided. When analyzing multi-source information, synthesize a clear structured plan, cite sources accurately, and highlight any discrepancies/conflicts between sources if present.`;
  }

  if (research) {
    augmentedMessage = `${input.message}\n\n${briefFor(research)}`;
  }

  /* ── Hand off to the Supervisor ──────────────────────────────────
     The loop that used to live here now lives in agents/specialist.ts, run
     once per specialist. This function keeps what is genuinely per-turn —
     provider choice, memory, persistence — and stops being the thing that
     also does the work. */
  /* Noticed so a question asked in prose (below) is not offered twice when
     the ask_user tool already put choices on screen. */
  let clarified = false;
  /* Research a specialist ran through the tool, rather than the planner. */
  let toolResearch: ResearchPackage | null = null;
  let madeFile = false;
  const watched: RequestHandle = Object.create(h, {
    emit: {
      value: ((type: any, payload: any) => {
        if (type === 'clarify.required') clarified = true;
        if (type === 'research.package') toolResearch = payload as ResearchPackage;
        if (type === 'artifact.created') madeFile = true;
        h.emit(type, payload);
      }) as RequestHandle['emit'],
    },
  });

  const outcome = await supervise(watched, {
    message: augmentedMessage,
    rawMessage: input.message,
    routeHint,
    toolsAllowed: modelCanUseTools,
    researched: research !== null,
    provider,
    model,
    baseSystem,
    history,
  });

  /* A model that cannot call tools asks in prose. When the reply ends on a
     question with a short list of answers, those become the same one-tap
     choices the tool would have given. */
  if (!clarified) {
    const asked = askedInProse(outcome.text);
    if (asked && asked.choices.length >= 2) h.emit('clarify.required', asked);
  }

  let finalText = outcome.text;
  if (!research && toolResearch) research = toolResearch;
  if (research) {
    /* The answer layer: whatever the model wrote is cleaned of the research
       note, and rebuilt from the package if it leaked raw data, came back
       empty or is too thin to be an answer. What streamed is then replaced
       when it had to change, so the raw version never stays on screen. */
    const final = finalizeResearchAnswer(outcome.text, research);
    const footer = sourcesFooter(research, final.text);
    finalText = final.text + footer;
    if (final.text !== outcome.text.trim()) {
      h.emit('response.replace', { text: finalText });
    } else if (footer) {
      h.emit('response.chunk', { text: footer });
    }
    void saveReport(research, finalText);

    /* "Research X and give me a PDF": the report IS the file's content, so
       it is written straight from the answer rather than asking the model to
       repeat the whole report into a tool call. */
    const format = requestedFormat(input.message);
    if (format && outcome.text.trim() && !madeFile) {
      await tools.invoke('create_file', { format, title: research.plan.core, filename: research.plan.core, content: finalText }, h);
    }
  } else if (ragChunks.length > 0) {
    const urls = Array.from(new Set(ragChunks.map(c => c.url)));
    finalText += `\n\n**Sources Consulted:**\n` + urls.map(url => {
      try { return `- [${new URL(url).hostname}](${url})`; } 
      catch { return `- ${url}`; }
    }).join('\n');
  }

  const rounds = outcome.toolRounds;
  const tokens: number | undefined = undefined;
  const leadAgent = outcome.agentsUsed[0] ?? 'planner';

  h.emit('planner.stage', { stage: 'Completed' });

  await db.addMessage(conversationId, 'user', input.message);
  await db.addMessage(conversationId, 'assistant', finalText, {
    provider: provider.id,
    model,
    tokens,
  });
  await db.logAgent(conversationId, leadAgent, provider.id, model);

  return { text: finalText, tokens, toolRounds: rounds };
}
