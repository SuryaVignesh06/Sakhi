import type { RequestHandle } from '../orchestrator/orchestrator.js';
import type { ChatMessage, ProviderId } from '../providers/types.js';
import { systemPrompt } from '../providers/openaiCompatible.js';
import { projectBrief, recallMemories, selectProvider } from '../planner/planner.js';
import { supervise } from '../agents/supervisor.js';
import { routeByKeywords } from '../agents/router.js';
import { needsFreshSources } from '../agents/triage.js';
import { retrieveContext } from '../rag/Retriever.js';
import { runAgenticCrawl } from '../crawler/Frontier.js';
import { determineMode } from '../mode/connectivity.js';
import { setActiveProject } from '../tools/memory.js';
import { connections } from '../mcp/manager.js';
import { tools } from '../tools/registry.js';
import { db } from '../db/client.js';

/**
 * "Ask Sakhi about this selection."
 *
 * A side conversation about one passage of a reply. It runs through the same
 * Supervisor, the same specialists, the same permission gate and the same
 * event protocol as an ordinary turn — the only differences are where its
 * events go (a private channel, so the answer does not stream into the middle
 * of the main conversation) and what it is told to treat as the subject.
 *
 * What it must NOT do is quietly become a second assistant with its own
 * prompt, its own memory rules and its own idea of what a project is. Every
 * piece of context below is built by the same function the main planner uses.
 */

/** Everything a contextual turn needs. `threadId` is assigned by the caller. */
export interface ContextAskInput {
  threadId: string;
  question: string;
  selectedText: string;
  sourceMessage: string;
  conversationId: string;
  projectId?: string;
  provider?: ProviderId;
  model?: string;
  /** Earlier turns of THIS contextual thread, oldest first. */
  history: ChatMessage[];
}

/** How much of the source reply to show around the selection. */
const SOURCE_BUDGET = 4000;
/** A selection longer than this is trimmed in the middle, not at the end. */
const SELECTION_BUDGET = 6000;
/** How much of the passage to re-quote directly above the question. */
const INLINE_QUOTE_BUDGET = 500;

/**
 * The message actually sent as the user's turn.
 *
 * The passage is quoted immediately above the question as well as stated in
 * the system framing, and the duplication is deliberate. "Explain this in one
 * sentence" is not a self-contained request: the referent lives in the system
 * prompt, and a small model asked to resolve it across that distance answers
 * "the task is to explain the passage" instead of explaining anything. Quoting
 * inline makes every turn readable on its own.
 *
 * The system copy still earns its place — it is what keeps the passage present
 * on follow-up turns like "why?", where only the first message carries a quote.
 */
function buildUserMessage(question: string, selectedText: string): string {
  const quote = clampMiddle(selectedText.trim(), INLINE_QUOTE_BUDGET);
  return `About this passage:\n\n"""\n${quote}\n"""\n\n${question}`;
}

/** Keeps both ends of an over-long passage — the middle is what is skippable. */
function clampMiddle(text: string, budget: number): string {
  if (text.length <= budget) return text;
  const half = Math.floor((budget - 40) / 2);
  return `${text.slice(0, half)}\n\n[…${text.length - budget} characters omitted…]\n\n${text.slice(-half)}`;
}

/**
 * The context hierarchy, written down — as SYSTEM framing, not as the message.
 *
 * This block used to be prepended to the user's message, which put four
 * hundred words of meta-instruction in front of the eight words the user
 * actually typed. The specialist then wrapped the whole thing as "Your task:
 * …", and a small model reading it answered "the user's question is not
 * provided" — the question was there, at the bottom, behind five bullets about
 * how to answer.
 *
 * Framing belongs in the system prompt, which is where every other part of
 * this app puts it. The user's message stays the user's message, which also
 * means triage and routing see the real question rather than a wall of prose.
 *
 * Order is the point: the selection is stated as the subject before anything
 * else, because a model handed several blocks of text otherwise answers about
 * whichever one is longest.
 */
function buildFraming(input: ContextAskInput, rag: string): string {
  const parts: string[] = [
    '# The user is asking about a passage they selected',
    '',
    'Everything the user says in this conversation is a question ABOUT the ' +
      'passage below. Read it as the subject of every message.',
    '',
    '## The selected passage — this is the subject of the question',
    '"""',
    clampMiddle(input.selectedText, SELECTION_BUDGET),
    '"""',
  ];

  if (input.sourceMessage.trim()) {
    parts.push(
      '',
      '## The reply the passage was taken from — background only',
      '"""',
      clampMiddle(input.sourceMessage, SOURCE_BUDGET),
      '"""'
    );
  }

  if (rag) {
    parts.push('', '## Retrieved reference material', rag);
  }

  parts.push(
    '',
    '## How to answer',
    '- The selected passage is the subject. Answer about it, not about the ' +
      'surrounding reply, unless the question asks you to widen the frame.',
    '- Do not claim the passage says something it does not. If it is too short ' +
      'or too vague to settle the question, say exactly that and say what ' +
      'would settle it.',
    '- If the user asks whether the passage is correct, evaluate the claim it ' +
      'actually makes. Distinguish "this is wrong" from "this is incomplete".',
    "- Be brief. This is a margin note on a conversation, not a fresh essay.",
    '- Reach for a tool only if answering genuinely depends on this machine, a ' +
      'specific page, or something current. Explaining or evaluating the ' +
      'passage does not.'
  );

  if (input.projectId) {
    parts.push(
      '- This selection belongs to a project. Answer in terms of THAT ' +
        "project's stack, constraints and prior decisions — a generic " +
        'comparison is not an answer here.'
    );
  }

  return parts.join('\n');
}

export interface ContextAskResult {
  text: string;
  provider: string;
  model: string;
}

export async function askAboutSelection(
  h: RequestHandle,
  input: ContextAskInput
): Promise<ContextAskResult> {
  h.emit('planner.stage', { stage: 'Understanding Request', description: 'Reading the selection' });

  const modeStatus = await determineMode();
  h.emit('mode_determined', { mode: modeStatus.mode, reason: modeStatus.reason });

  const { provider, model } = await selectProvider(h, {
    message: input.question,
    provider: input.provider,
    model: input.model,
    projectId: input.projectId,
  });
  h.emit('provider.selected', { provider: provider.id, model });

  const modelCanUseTools = provider.supportsTools
    ? (await provider.modelSupportsTools?.(model)) ?? true
    : false;
  const schemas = modelCanUseTools ? tools.schemas() : [];

  /* Project isolation is enforced here as well as at the route: memory recall
     and the project brief are both scoped by the same id, so a thread opened
     inside project A cannot read project B's material even if the thread row
     were somehow mislabelled. */
  setActiveProject(input.projectId);
  const [memories, brief] = await Promise.all([
    recallMemories(input.projectId),
    projectBrief(input.projectId),
  ]);

  const baseSystem = String(
    systemPrompt(
      schemas.map((s) => s.function.name),
      memories,
      brief,
      schemas.length ? connections.summary() : ''
    ).content
  );

  /**
   * Reference material — only when the question actually calls for it.
   *
   * Retrieval runs against the QUESTION, not the passage: the passage is
   * already in the prompt verbatim, and searching for it would mostly return
   * the reply it came from.
   *
   * The gate matters more here than anywhere. The store is a cache of pages
   * crawled for unrelated earlier questions, and it always returns its closest
   * chunks. Retrieving into "explain this in one sentence" put cached pages
   * about Krishna and YouTube in front of the model under the heading
   * "reference material", and it dutifully answered about those instead of the
   * selection. Explaining a passage needs no sources, so it gets none.
   */
  let ragText = '';
  let chunks: Awaited<ReturnType<typeof retrieveContext>> = [];

  if (needsFreshSources(input.question)) {
    if (modeStatus.mode === 'online') {
      h.emit('planner.stage', { stage: 'Analyzing Context', description: 'Reading current sources' });
      await runAgenticCrawl({
        query: input.question,
        maxSources: 3,
        maxHops: 1,
        projectId: input.projectId,
        /* The panel that asked is the panel that shows the favicons. */
        channel: h.channel,
      });
    }
    chunks = await retrieveContext(input.question, 4, input.projectId);
    if (chunks.length) {
      ragText = chunks.map((c, i) => `[Source ${i + 1}: ${c.url}]\n${c.text}`).join('\n\n');
    }
  }

  /* Framing goes into the system prompt, alongside the shared base. The user's
     question is sent as the user's question, untouched. */
  const framing = buildFraming(input, ragText);

  /* Routed through the Supervisor rather than straight to a provider, so a
     contextual question that genuinely needs a specialist — "check whether
     this is still true in the latest version" — gets one, with the same
     permission prompts as anywhere else. */
  const outcome = await supervise(h, {
    message: buildUserMessage(input.question, input.selectedText),
    /* Triage and routing read the bare question — the quote above it is
       context, and letting a 500-character passage decide whether this is
       small talk or a browser job would route on the wrong text. */
    rawMessage: input.question,
    toolsAllowed: modelCanUseTools,
    provider,
    model,
    baseSystem: `${baseSystem}\n\n${framing}`,
    history: input.history,
    routeHint: await routeByKeywords(input.question),
  });

  /* The sources are deliberately NOT appended to the answer text.
     The panel renders them itself from the crawl events — favicons, domains,
     an expandable list — so pasting a markdown copy underneath every reply
     showed the same links twice, once styled and once as raw bullets. */
  h.emit('planner.stage', { stage: 'Completed' });
  return { text: outcome.text, provider: provider.id, model };
}

/* ── Persistence ──────────────────────────────────────────────────────
   Local-first, in the same SQLite file as everything else, and never mixed
   across projects. */

export const contextStore = {
  /**
   * Finds the thread for this passage, or starts one.
   *
   * Matched on (conversation, source message, passage) so selecting the same
   * sentence twice reopens the discussion you already had rather than starting
   * a second one beside it.
   */
  async findOrCreate(args: {
    conversationId: string;
    projectId?: string;
    sourceMessageId: string;
    selectedText: string;
    sourceMessage: string;
  }) {
    const existing = await db.raw.contextThread.findFirst({
      where: {
        conversationId: args.conversationId,
        sourceMessageId: args.sourceMessageId,
        selectedText: args.selectedText,
        /* `null` and "not set" are different queries in Prisma, and getting
           this wrong is precisely how a global thread would surface inside a
           project. */
        projectId: args.projectId ?? null,
      },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    if (existing) return existing;

    return db.raw.contextThread.create({
      data: {
        conversationId: args.conversationId,
        projectId: args.projectId ?? null,
        sourceMessageId: args.sourceMessageId,
        selectedText: args.selectedText,
        sourceMessage: args.sourceMessage,
      },
      include: { messages: true },
    });
  },

  async get(id: string, projectId?: string) {
    const t = await db.raw.contextThread.findUnique({
      where: { id },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    if (!t) return null;
    // Isolation is checked on read, not assumed from the id.
    if ((t.projectId ?? null) !== (projectId ?? null)) return null;
    return t;
  },

  async list(conversationId: string, projectId?: string) {
    return db.raw.contextThread.findMany({
      where: { conversationId, projectId: projectId ?? null },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
      orderBy: { updatedAt: 'desc' },
      take: 50,
    });
  },

  async addMessage(
    threadId: string,
    role: 'user' | 'assistant',
    content: string,
    meta?: { provider?: string; model?: string }
  ) {
    const [msg] = await db.raw.$transaction([
      db.raw.contextMessage.create({
        data: { threadId, role, content, provider: meta?.provider, model: meta?.model },
      }),
      db.raw.contextThread.update({ where: { id: threadId }, data: { updatedAt: new Date() } }),
    ]);
    return msg;
  },

  async remove(id: string) {
    await db.raw.contextThread.delete({ where: { id } });
  },
};
