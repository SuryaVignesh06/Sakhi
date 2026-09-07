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
import { db } from '../db/client.js';
import { setActiveProject } from '../tools/memory.js';
import { determineMode } from '../mode/connectivity.js';
import { runAgenticCrawl } from '../crawler/Frontier.js';
import { retrieveContext } from '../rag/Retriever.js';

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
  const isAction = routeHint !== null;
  const smallTalk = isSmallTalk(input.message);
  const needsContext = !isAction && !smallTalk;

  /* Reading the live web is the expensive half and now has to be earned —
     see `needsFreshSources`. Local retrieval below still runs on every
     question, because it is an embedding and a vector search, not a network
     round trip, and it surfaces whatever was already crawled. */
  if (modeStatus.mode === 'online' && needsContext && needsFreshSources(input.message)) {
    h.emit('planner.stage', { stage: 'Analyzing Context', description: 'Reading current sources' });
    await runAgenticCrawl({
      query: input.message, maxSources: 5, maxHops: 2,
      projectId: input.projectId,
      /* So the search trace lands on this turn's stream rather than always on
         the main one — see CrawlOptions.channel. */
      channel: h.channel,
    });
  }

  let augmentedMessage = input.message;
  const ragChunks = [];
  if (needsContext) {
    if (input.projectId) {
      // In a project, get project-specific chunks and also book chunks
      const projContext = await retrieveContext(input.message, 5, input.projectId, undefined, 'project');
      const bookContext = await retrieveContext(input.message, 3, undefined, undefined, 'book');
      ragChunks.push(...projContext, ...bookContext);
    } else {
      // In general chat, get general project chunks and book chunks
      const genContext = await retrieveContext(input.message, 5, undefined, undefined, 'project');
      const bookContext = await retrieveContext(input.message, 5, undefined, undefined, 'book');
      ragChunks.push(...genContext, ...bookContext);
    }
  }

  if (ragChunks.length > 0) {
    if (modeStatus.mode === 'offline') {
      const urls = Array.from(new Set(ragChunks.map(c => c.url)));
      h.emit('local_rag_retrieval', { chunk_count: urls.length, sources: urls });
    }

    const contextText = ragChunks.map((c, i) => `[Source ${i + 1}: ${c.url}]\n${c.text}`).join('\n\n');
    augmentedMessage = `User Query: ${input.message}\n\nRetrieved Context:\n${contextText}\n\nPlease answer the query thoroughly using the context provided.`;
  }

  /* ── Hand off to the Supervisor ──────────────────────────────────
     The loop that used to live here now lives in agents/specialist.ts, run
     once per specialist. This function keeps what is genuinely per-turn —
     provider choice, memory, persistence — and stops being the thing that
     also does the work. */
  const outcome = await supervise(h, {
    message: augmentedMessage,
    rawMessage: input.message,
    routeHint,
    toolsAllowed: modelCanUseTools,
    provider,
    model,
    baseSystem,
    history,
  });

  let finalText = outcome.text;
  if (ragChunks.length > 0) {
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
