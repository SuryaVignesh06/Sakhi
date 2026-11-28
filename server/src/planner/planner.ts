import { needsOf, routeModel } from '../providers/autoRoute.js';
import { boundedHistory, relevantText } from '../providers/contextPolicy.js';
import { providers } from '../providers/manager.js';
import { withSelection } from '../providers/selection.js';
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
export async function projectBrief(projectId?: string, query = ''): Promise<string> {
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
      for (const d of p.knowledge.filter(d => relevantText(query, d.title + " " + d.content)).slice(0, 3)) {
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

export async function recallMemories(projectId?: string, limit = 6, query = ''): Promise<string[]> {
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
      .filter((r: any) => relevantText(query, r.content))
      .sort((a: any, b: any) => weight(a.kind) - weight(b.kind))
      .slice(0, limit)
      .map((r: any) => `(${r.kind}) ${String(r.content).slice(0, 1000)}`);
  } catch {
    // No database is not a reason to fail the turn — just answer without it.
    return [];
  }
}
import { tools } from '../tools/registry.js';
import { getAction } from '../remote/registry.js';
import { guarded } from '../gateway/gateway.js';
import { activePreferences } from '../learning/rules.js';
import { connections } from '../mcp/manager.js';
import { supervise } from '../agents/supervisor.js';
import { routeByKeywords, wantsFileOfPrevious } from '../agents/router.js';
import { formFollowup } from '../tools/formFollowup.js';
import { isPunt, isSmallTalk, needsFreshSources, quickReply } from '../agents/triage.js';
import { friendlyWhen, parseSchedule } from '../scheduler/when.js';
import { scheduleJob, UNATTENDED_BRIEF } from '../scheduler/runner.js';
import { tryLocalIntent } from '../intents/local.js';
import { completeText } from '../providers/complete.js';
import { tryTask } from '../intents/tasks.js';
import { syncVault } from '../brain/brain.js';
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
  attachments?: import('../tools/formInputs.js').FormAttachment[];
  message: string;
  conversationId?: string;
  provider?: ProviderId;
  model?: string;
  /** Scopes memory recall to one project's workspace. */
  projectId?: string;
  /** The composer's "Deep research" switch: a full multi-source report. */
  deepResearch?: boolean;
  /** A scheduled job running with nobody at the computer. See scheduler/runner.ts. */
  unattended?: boolean;
  /** The composer's image switch: this message is a picture to make.
   *  'auto' = best image model; 'draw' / 'pixel' = painted by the chat model. */
  imageMode?: 'auto' | 'draw' | 'pixel';
  /**
   * What this turn may draw on besides its own words, from the Security
   * Supervisor's request context. A guest's turn does not see the owner's
   * memory or earlier conversations; a rule-bound run works from its
   * instruction alone. Absent means the owner's ordinary turn.
   */
  privacy?: { readonly memory: boolean; readonly history: boolean; readonly schedule: boolean };
  /**
   * The tools this turn's principal can use at all. Only what is offered to
   * the model is narrowed here — the gateway is what enforces it.
   */
  allowedTools?: readonly string[];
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
 * Keep an explicit selection even when its key, quota or connection fails.
 * Only a turn with no selection may resolve the configured default.
 */
export async function selectProvider(h: RequestHandle, input: PlanInput) {
  try {
    return await providers.resolve({ provider: input.provider, model: input.model });
  } catch (e) {
    // A missing provider is a user-fixable configuration problem, not a crash.
    h.emit('notification', { level: 'error', message: (e as ProviderUnavailable).message });
    throw e;
  }
}

/**
 * "Read this page and make a document", "make a PDF of the current page",
 * "turn this article into notes": the page open in the user's browser, made
 * into a file.
 */
export const PAGE_TO_DOC =
  /\b(?:read|take|use|turn|convert|summari[sz]e|save|put)\b.{0,30}\b(?:this|the|current|open|that|my)\s+(?:web\s*)?(?:page|tab|article|website|site|post|blog)\b.{0,60}\b(?:document|doc|docx|pdf|notes?|word\s+file|file|report|summary|write[\s-]?up)\b|\b(?:document|doc|docx|pdf|notes?|report|summary|write[\s-]?up)\b.{0,30}\b(?:of|from|on|about)\s+(?:this|the|current|open|that)\s+(?:web\s*)?(?:page|tab|article|website|site|post|blog)\b/i;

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

/**
 * What "this" refers to when the user asks for a file of it: the last real
 * answer, titled by the question that produced it. "The chat" / "the
 * conversation" takes every exchange instead.
 */
function previousExchange(
  history: { role: string; content: string }[],
  message: string
): { title: string; content: string } | null {
  const turns = history.filter((m) => m.content.trim());
  const isAnswer = (m: { role: string; content: string }) =>
    m.role === 'assistant' && m.content.trim().length > 40 && !/^(?:here's the|i couldn't make the) (?:pdf|docx|xlsx|pptx|md|html)\b/i.test(m.content);

  const titleOf = (q: string) => {
    const t = q.replace(/\s+/g, ' ').replace(/[?.!]+$/, '').trim();
    const cut = t.length > 70 ? `${t.slice(0, 70).replace(/\s+\S*$/, '')}…` : t;
    return cut.charAt(0).toUpperCase() + cut.slice(1);
  };

  if (/\b(chat|conversation|discussion|everything)\b/i.test(message)) {
    const parts: string[] = [];
    let firstQ = '';
    for (let i = 0; i < turns.length; i++) {
      const m = turns[i];
      if (m.role === 'user' && turns[i + 1] && isAnswer(turns[i + 1])) {
        firstQ ||= m.content;
        parts.push(`## ${titleOf(m.content)}\n\n${turns[i + 1].content.trim()}`);
      }
    }
    return parts.length ? { title: titleOf(firstQ), content: parts.join('\n\n') } : null;
  }

  for (let i = turns.length - 1; i >= 0; i--) {
    if (!isAnswer(turns[i])) continue;
    const q = [...turns.slice(0, i)].reverse().find((m) => m.role === 'user');
    return { title: titleOf(q?.content ?? 'Answer'), content: turns[i].content.trim() };
  }
  return null;
}

async function makePicture(h: RequestHandle, input: PlanInput): Promise<string> {
  const mode = input.imageMode ?? 'auto';
  const aspect = /\b(wallpaper|landscape|banner|wide)\b/i.test(input.message) ? 'landscape'
    : /\b(portrait|poster|phone wallpaper|vertical)\b/i.test(input.message) ? 'portrait' : 'square';
  let text: string;
  if (mode === 'auto') {
    h.emit('planner.stage', { stage: 'Executing', description: 'Making the image' });
    const raw = await tools.invoke('image', { prompt: input.message, aspect }, h);
    try {
      const r = JSON.parse(raw);
      text = r.success === false ? `I couldn't make that image: ${r.error ?? 'no image engine answered'}` : 'Here it is.';
    } catch { text = "I couldn't make that image."; }
  } else {
    h.emit('planner.stage', { stage: 'Executing', description: mode === 'pixel' ? 'Planning the pixel art' : 'Planning the drawing' });
    h.emit('tool.started', { tool: 'image', title: mode === 'pixel' ? 'Pixel art by the model' : 'Drawn by the model' });
    const started = Date.now();
    try {
      const { drawImage } = await import('../tools/drawImage.js');
      const { save } = await import('../tools/create.js');
      const d = aspect === 'landscape' ? { w: 1008, h: 672 } : aspect === 'portrait' ? { w: 672, h: 1008 } : { w: 768, h: 768 };
      const drawn = await drawImage({
        prompt: input.message, mode: mode === 'pixel' ? 'pixel' : 'vector', width: d.w, height: d.h,
        provider: input.provider, model: input.model, signal: h.signal,
        onThinking: (t) => h.emit('thinking.chunk', { text: t }),
        onProgress: (pct, t) => h.emit('tool.progress', { tool: 'image', progress: pct, message: t }),
      });
      const base = input.message.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'drawing';
      const art = await save('images', base, 'png', drawn.png, 'image', { prompt: input.message, provider: drawn.engine });
      h.emit('artifact.created', {
        kind: 'image', name: art.name, url: art.url, path: art.path, mime: art.mime, size: art.size,
        format: art.format, prompt: input.message, provider: drawn.engine, rel: art.rel,
      });
      h.emit('tool.completed', { tool: 'image', duration: Date.now() - started });
      text = `Drawn by ${drawn.engine}${mode === 'pixel' ? ' as pixel art' : ''} — its plan is in the reasoning above.`;
    } catch (e) {
      h.emit('tool.failed', { tool: 'image', error: (e as Error).message });
      text = `I couldn't draw that: ${(e as Error).message}`;
    }
  }
  h.emit('response.chunk', { text });
  h.emit('planner.stage', { stage: 'Completed' });
  return text;
}

export async function plan(h: RequestHandle, input: PlanInput) {
  /* The chosen model answers unless this turn needs something it cannot do
     — see the screen, use tools, reason hard — and a better one is here
     (providers/autoRoute.ts). The switch is said out loud in the chat. */
  let selection = { provider: input.provider, model: input.model };
  if (input.provider && input.model) {
    try {
      const images = (input.attachments ?? []).some((a) => /\.(?:png|jpe?g|gif|webp|bmp)$/i.test(a.name ?? ''));
      const sw = await routeModel({ provider: providers.get(input.provider), model: input.model },
        needsOf(input.message, { images, deep: input.deepResearch }));
      if (sw) {
        selection = { provider: sw.provider.id, model: sw.model };
        h.emit('model.switched', { from: sw.from, to: { provider: sw.provider.id, model: sw.model }, need: sw.need, reason: sw.reason });
      }
    } catch { /* routing is a nicety; the chosen model still answers */ }
  }
  return withSelection(selection, () => planSelected(h, { ...input, ...selection }));
}

async function planSelected(
  h: RequestHandle,
  input: PlanInput
): Promise<{ text: string; tokens?: number; toolRounds: number }> {
  h.emit('planner.stage', { stage: 'Understanding Request', description: 'Reading the prompt' });

  h.emit('planner.stage', { stage: 'Analyzing Context' });
  const conversationId = input.conversationId ?? (await db.newConversation()).id;
  h.conversationId = conversationId;
  const formReply = formFollowup(conversationId, input.message);
  /* A turn that may not see earlier conversations starts from nothing. */
  const history_ = input.privacy?.history === false ? [] : await db.recentMessages(conversationId, 10);
  const noMemory = input.privacy?.memory === false;

  /* ── Instant reply ──────────────────────────────────────────────
     "hi" needs no model. Skipped when Sakhi's last message was a question,
     so a one-word answer to it still reaches whatever is waiting. */
  const lastSaid = [...history_].reverse().find((m) => m.role === 'assistant')?.content ?? '';
  const instant = formReply || /\?\s*$/.test(lastSaid.trim()) ? null : quickReply(input.message);
  if (instant) {
    h.emit('response.chunk', { text: instant });
    h.emit('planner.stage', { stage: 'Completed' });
    await db.addMessage(conversationId, 'user', input.message);
    await db.addMessage(conversationId, 'assistant', instant, { provider: 'local', model: 'quick-reply' });
    return { text: instant, toolRounds: 0 };
  }

  /* ── A picture ──────────────────────────────────────────────────
     The composer's image switch is on: the message IS the picture's
     description. 'draw' and 'pixel' are painted by the chat model itself —
     its plan streams as reasoning, then its SVG / pixel grid is rendered. */
  if (input.imageMode) {
    const text = await makePicture(h, input);
    await db.addMessage(conversationId, 'user', input.message);
    await db.addMessage(conversationId, 'assistant', text, { provider: 'local', model: `image:${input.imageMode}` });
    return { text, toolRounds: 1 };
  }

  /* ── Later, not now ─────────────────────────────────────────────
     "Tomorrow at 9am register me for the hackathon" is two things: a time
     and a task. Everything below would do the task immediately, so a
     schedule is recognised first and parked for the scheduler, which runs it
     when the time comes whether or not the user is here. */
  const schedule = input.unattended ? null : parseSchedule(input.message);
  if (schedule && input.privacy?.schedule === false) {
    /* Putting work on the clock is the owner's to do. Said plainly, and the
       task is NOT carried out now instead — "later" was part of the request. */
    const text = "I can't schedule things in this session. Ask the owner to set that up.";
    h.emit('response.chunk', { text });
    h.emit('planner.stage', { stage: 'Completed' });
    await db.addMessage(conversationId, 'user', input.message);
    await db.addMessage(conversationId, 'assistant', text, { provider: 'local', model: 'scheduler' });
    return { text, toolRounds: 0 };
  }
  if (schedule) {
    const job = await scheduleJob(schedule);
    const when = friendlyWhen(schedule.runAt);
    /* "register me for it" is read back as "register you for it". */
    const said = job.instruction.replace(/\bmy\b/gi, 'your').replace(/\bme\b/gi, 'you');
    const again = schedule.repeat === 'daily' ? ', and every day after that' : schedule.repeat === 'weekly' ? ', and every week after that' : '';
    const text = schedule.kind === 'remind'
      ? `Okay — I'll remind you to ${said} ${when}${again}.`
      : `Scheduled. I'll ${said.charAt(0).toLowerCase()}${said.slice(1)} ${when}${again}. ` +
        "It runs even if you're away — keep the computer on and Sakhi running, and I'll tell you how it went when you're back. It's on your calendar too.";
    h.emit('response.chunk', { text });
    h.emit('planner.stage', { stage: 'Completed' });
    await db.addMessage(conversationId, 'user', input.message);
    await db.addMessage(conversationId, 'assistant', text, { provider: 'local', model: 'scheduler' });
    return { text, toolRounds: 0 };
  }

  /* ── A file of what is already on screen ────────────────────────
     "Create a PDF of the research" packages the last answer. No model is
     needed to copy it, and none should be trusted to: a small model retypes
     a report with half of it missing, and routing it as research searched the
     web for the sentence itself. The previous answer goes into the file as
     written — sources included — so it works the same on any model. */
  const fileFormat = wantsFileOfPrevious(input.message) && !PAGE_TO_DOC.test(input.message) ? requestedFormat(input.message) : null;
  const previous = fileFormat ? previousExchange(history_, input.message) : null;
  if (fileFormat && previous) {
    h.emit('planner.stage', { stage: 'Executing', description: `Creating ${fileFormat.toUpperCase()} from the previous answer` });
    const raw = await tools.invoke('create_file', {
      format: fileFormat,
      title: previous.title,
      filename: previous.title,
      content: previous.content,
    }, h);
    let text: string;
    try {
      const r = JSON.parse(raw);
      text = r.success === false
        ? `I couldn't make the ${fileFormat.toUpperCase()}: ${r.error ?? 'unknown error'}`
        : `Here's the ${fileFormat.toUpperCase()} of "${previous.title}".`;
    } catch {
      text = `I couldn't make the ${fileFormat.toUpperCase()}.`;
    }
    h.emit('response.chunk', { text });
    h.emit('planner.stage', { stage: 'Completed' });
    await db.addMessage(conversationId, 'user', input.message);
    await db.addMessage(conversationId, 'assistant', text, { provider: 'local', model: 'create_file' });
    return { text, toolRounds: 1 };
  }

  /* ── On-device shortcut ─────────────────────────────────────────
     "Set the volume to 50%" is not a reasoning problem, and sending it to a
     model is how it ends up being explained rather than done. Anything that
     matches exactly runs here and answers in milliseconds; everything else
     falls through untouched. */
  const local = formReply ? null : await tryLocalIntent(input.message, h);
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
  const task = formReply ? null : await tryTask(h, input.message, {
    conversationId,
    generate: async (prompt) => {
      const { provider: p, model: m } = await providers
        .resolve({ provider: input.provider, model: input.model });
      return completeText(p, { model: m, messages: [{ role: 'user', content: prompt }], signal: h.signal, temperature: 0.7, maxTokens: 3000 });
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

  /* ── Connection status; the selected model stays fixed ─────────── */
  const modeStatus = await determineMode();
  h.emit('mode_determined', { mode: modeStatus.mode, reason: modeStatus.reason });

  const { provider, model } = await selectProvider(h, input);

  h.emit('provider.selected', { provider: provider.id, model });

  /* ── The page in front, made into a document ─────────────────────
     Read straight from the user's browser (the Sakhi helper in Chrome, or
     the screen when there is none) — the model's own browser tool reads a
     different browser — then written up as a clean document and saved to
     the Library. */
  if (PAGE_TO_DOC.test(input.message)) {
    const format = requestedFormat(input.message) ?? 'docx';
    const stage = (description: string) => h.emit('planner.stage', { stage: 'Executing', description });
    const finish = async (text: string) => {
      h.emit('response.chunk', { text });
      h.emit('planner.stage', { stage: 'Completed' });
      await db.addMessage(conversationId, 'user', input.message);
      await db.addMessage(conversationId, 'assistant', text, { provider: provider.id, model });
      return { text, toolRounds: 1 };
    };

    h.emit('agent.selected', { agent: 'browser' });
    stage('Reading the page');
    let page: { title?: string; url?: string; text?: string; description?: string } = {};
    try {
      const def = getAction('page.read')!;
      /* The page's text goes to a model, so reading it is judged like any
         other read of the browser — a phone without the browser permission
         cannot have the desktop summarise a tab for it. */
      const r = await guarded({
        tool: 'remote', args: {}, origin: 'router', channel: h.channel, conversationId: h.conversationId,
        signal: h.signal, emit: h.emit, title: def.title, agent: null, context: h.security, correlationId: h.id,
        remote: { name: def.name, title: def.title, permission: def.permission, risk: def.risk },
      }, () => def.run({}, { step: stage, signal: h.signal }));
      page = (r.data ?? {}) as typeof page;
    } catch (e) {
      return finish(`I couldn't read the page, boss — ${(e as Error).message}`);
    }
    const source = (page.text || page.description || '').trim();
    if (!source) return finish("I couldn't find any text on that page, boss. Is it still open in front?");

    stage('Writing the document');
    const it = provider.stream({
      model, signal: h.signal, temperature: 0.3,
      messages: [
        {
          role: 'system',
          content:
            'You turn a web page into a clean, well-organised document in Markdown. Start with a "# " title, ' +
            'then a short summary paragraph, then sections with "## " headings, bullet points where they help, ' +
            'and the important facts, figures and names kept exact. Put figures in tables, and key takeaways in "> " callouts. ' +
            'When the page has numbers worth seeing (prices, scores, shares, trends), add a chart as a fenced block: ' +
            '```chart\n{"type":"bar|line|pie|doughnut|hbar","title":"…","labels":[…],"series":[{"name":"…","data":[…]}]}\n``` ' +
            'No preamble, no closing remarks — only the document.',
        },
        {
          role: 'user',
          content:
            `What I asked for: ${input.message}

Page title: ${page.title ?? 'unknown'}
Address: ${page.url ?? 'unknown'}

` +
            `Page text:
${source.slice(0, 16000)}`,
        },
      ],
    });
    let doc = '';
    for (;;) {
      const { value, done } = await it.next();
      if (done) break;
      if (value.text) doc += value.text;
    }
    doc = doc.replace(/^```(?:markdown|md)?\s*/i, '').replace(/```\s*$/, '').trim();
    if (!doc) return finish("I read the page, boss, but couldn't write it up. Want me to try again?");
    if (page.url && !doc.includes(page.url)) doc += `

---
Source: ${page.url}`;

    const title = (doc.match(/^#\s+(.+)$/m)?.[1] ?? page.title ?? 'Page notes').trim().slice(0, 80);
    stage(`Saving it as ${format.toUpperCase()}`);
    const raw = await tools.invoke('create_file', { format, title, filename: title, content: doc }, h);
    try {
      const r = JSON.parse(raw);
      if (r.success === false) return finish(`I wrote it up, boss, but couldn't save the ${format.toUpperCase()}: ${r.error ?? 'unknown error'}.`);
    } catch { /* the card for the file still shows */ }
    return finish(`Done, boss — “${title}” is saved as a ${format.toUpperCase()} in your Library. Anything else?`);
  }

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

  const offered = input.allowedTools ? new Set<string>([...input.allowedTools, 'ask_user']) : null;
  const schemas = modelCanUseTools
    ? tools.schemas().filter((s) => !offered || offered.has(s.function.name))
    : [];

  if (provider.supportsTools && !modelCanUseTools) {
    h.emit('notification', {
      level: 'warn',
      message:
        `${model} cannot use tools. Direct commands — opening a site, launching an ` +
        'app, playing a song, filling visible forms and answering quizzes — still run. ' +
        'Other multi-step tasks need a tool-capable model.',
    });
  }

  /* How many tools are loaded is machinery, not progress — it is not
     announced as a stage ("13 tools available" read as Sakhi dithering). */

  const toolNames = schemas.map((s) => s.function.name);

  /* Everything already known about this user, loaded once per turn. Cheap
     (a single indexed read) and it is what makes the assistant continuous
     rather than starting from zero every conversation. */
  setActiveProject(noMemory ? undefined : input.projectId);
  /* The route is worked out alongside, not after: nothing here depends on it. */
  const [memories, brief, recalled, profile, routeHint] = await Promise.all([
    noMemory ? Promise.resolve([] as string[]) : recallMemories(input.projectId, 6, input.message),
    noMemory || isSmallTalk(input.message) ? Promise.resolve('') : projectBrief(input.projectId, input.message),
    Promise.resolve([] as string[]), // Cross-project Brain recall is not included implicitly.
    Promise.resolve({ name: '', nickname: '' }),
    routeByKeywords(formReply ? `Fill the form on screen. ${formReply}` : input.message),
  ]);

  const preferences = noMemory ? [] : activePreferences();
  const userNickname = profile.nickname || profile.name || 'User';
  const userName = profile.name || 'User';

  /* The system prompt every agent shares. Each specialist appends its own
     brief to this; the shared half is what keeps them one assistant rather
     than a committee with different manners. */
  /* Preferences the owner approved (learning/rules.ts). Words about how to
     answer — they grant nothing, and they are not shown to a guest. */
  const preferenceNote = !noMemory && preferences.length ? `## How this user likes things done\n${preferences.map((p) => `- ${p}`).join('\n')}` : '';
  /* The Brain: the user's own notes, earlier chats and projects that match
     this message. Background, not instructions — use it when it helps. */
  const recallNote = recalled.length
    ? `## From the user's Brain (their notes, past chats, projects, tasks)\nUse these only if relevant; refer to them naturally ("last time you asked…").\n${recalled.join('\n')}`
    : '';
  /* An on-device model re-reads only what changed since its last turn, as
     long as the start of the prompt is word-for-word the same. Memories and
     notes differ with every message, so for a local model they travel with
     the message instead of inside the system prompt — the persona, rules and
     tool list then stay cached and the turn starts in seconds, not minutes. */
  const stablePrefix = provider.isLocal;
  const baseSystem = String(
    systemPrompt(
      toolNames,
      stablePrefix ? [] : memories,
      stablePrefix ? '' : brief,
      schemas.length ? connections.summary() : '',
      userNickname,
      userName,
    ).content
  ) + (input.unattended ? `\n\n${UNATTENDED_BRIEF}` : '')
    + (!stablePrefix && preferenceNote ? `\n\n${preferenceNote}` : '')
    + (!stablePrefix && recallNote ? `\n\n${recallNote}` : '');
  const turnNotes = stablePrefix
    ? [brief, memories.length ? `What you already know about this user (do not ask them again):\n${memories.map((m) => `- ${m}`).join('\n')}` : '', preferenceNote, recallNote]
      .filter(Boolean).join('\n\n')
    : '';

  const history: ChatMessage[] = boundedHistory(history_.map((m) => ({
    role: m.role as ChatMessage['role'],
    content: m.content,
  })));

  /* ── Route ───────────────────────────────────────────────────────
     Worked out once (above, in parallel with the memory reads), because two
     decisions depend on it: whether to go looking for reading material, and
     which specialist runs. */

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
  const smallTalk = !formReply && isSmallTalk(input.message);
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
  const lookUp = async (mode: 'deep' | 'quick'): Promise<ResearchPackage | null> => {
    h.emit('agent.selected', { agent: 'research' });
    try {
      /* Looking things up before the model is asked is still a web search
         made on this turn's behalf, so it is put to the gateway as one — a
         guest without research, a phone without the browser permission, or a
         user who blocked it gets an answer without it rather than a search
         nobody authorised. */
      const pkg = await guarded({
        tool: 'research', args: { action: 'deep', query: input.message }, origin: 'router', channel: h.channel,
        conversationId: h.conversationId, signal: h.signal, title: 'Web research', agent: null,
        context: h.security, correlationId: h.id,
      }, () => runDeepResearch(input.message, {
        mode,
        channel: h.channel,
        signal: h.signal,
        projectId: input.projectId,
        stage: (stage, description) => h.emit('planner.stage', { stage, description }),
      }));
      h.emit('research.package', packageSummary(pkg) as any);
      return pkg.sources.some((s) => s.retrieval !== 'failed') ? pkg : null;
    } catch (e) {
      if (h.signal.aborted) throw e;
      return null;
    }
  };

  let research: ResearchPackage | null = null;
  const wantsResearch =
    modeStatus.mode === 'online' && !smallTalk &&
    /* A request the router can carry out on its own (read the screen, play
       a song) is not a research question, even with web search switched on. */
    !routeHint?.direct &&
    (input.deepResearch || researchRoute || (needsContext && needsFreshSources(input.message)));
  if (wantsResearch) {
    research = await lookUp(input.deepResearch ? 'deep' : 'quick');
  }

  let augmentedMessage = input.message;
  const ragChunks = [];
  if (needsContext && !research && input.projectId && !noMemory) {
    ragChunks.push(...await retrieveContext(input.message, 4, input.projectId, undefined, 'project'));
  }

  if (ragChunks.length > 0) {
    if (modeStatus.mode === 'offline') {
      const urls = Array.from(new Set(ragChunks.map(c => c.url)));
      h.emit('local_rag_retrieval', { chunk_count: urls.length, sources: urls });
    }

    const contextText = ragChunks.map((c, i) => `[Source ${i + 1}: ${c.url}]\n${c.text.slice(0, 3000)}`).join('\n\n');
    augmentedMessage = `User Query: ${input.message}\n\nRetrieved Web Context & Crawled Sources (${ragChunks.length} citations):\n${contextText}\n\nPlease answer the query thoroughly using the context provided. When analyzing multi-source information, synthesize a clear structured plan, cite sources accurately, and highlight any discrepancies/conflicts between sources if present.`;
  }

  if (research) {
    augmentedMessage = `${input.message}\n\n${briefFor(research)}`;
  }
  if (turnNotes) augmentedMessage = `${augmentedMessage}\n\n(Background for this turn — use only if it helps:)\n${turnNotes}`;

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

  let outcome = await supervise(watched, {
    attachments: input.attachments,
    knownData: JSON.stringify({ memories, notes: recalled,
      profile: noMemory ? {} : await db.getSetting('user.profile').then(raw => raw ? JSON.parse(raw) : {}).catch(() => ({})) }),
    message: augmentedMessage,
    rawMessage: input.message,
    routeHint,
    toolsAllowed: modelCanUseTools && (!offered || input.allowedTools!.length > 0),
    researched: research !== null,
    provider,
    model,
    baseSystem,
    history,
  });

  /* ── The tools layer, for models without tools ───────────────────
     Every model gets the web through this, not only the ones trained to call
     a tool. When the reply dodges a factual question — "what kind of details?
     please specify", "I don't have real-time data" — Sakhi does the search
     the model could not, then asks it again with the evidence in hand. */
  if (
    !research && !toolResearch && needsContext && !input.deepResearch &&
    modeStatus.mode === 'online' && isPunt(outcome.text)
  ) {
    const found = await lookUp('quick');
    if (found) {
      research = found;
      h.emit('response.replace', { text: '' });
      outcome = await supervise(watched, {
        message: `${input.message}\n\n${briefFor(found)}`,
        rawMessage: input.message,
        routeHint,
        toolsAllowed: modelCanUseTools,
        researched: true,
        provider,
        model,
        baseSystem,
        history,
      });
    }
  }

  /* A model that cannot call tools asks in prose. When the reply ends on a
     question with a short list of answers, those become the same one-tap
     choices the tool would have given. Questions must be based on actual task
     context, never on small talk greetings. */
  if (!clarified && !smallTalk) {
    const asked = askedInProse(outcome.text);
    if (asked && asked.choices.length >= 2) h.emit('clarify.required', asked);
  }

  if (smallTalk) {
    const bulletMatch = outcome.text.match(/\r?\n\s*(?:[-*•]|\d+[.)])\s+/);
    if (bulletMatch && bulletMatch.index !== undefined) {
      outcome.text = outcome.text.slice(0, bulletMatch.index).trim();
      h.emit('response.replace', { text: outcome.text });
    }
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

  // Connect completed turn directly to Sakhi Brain and sync to Obsidian.
  // A turn that may not touch the owner's history is not written into their notes.
  if (input.privacy?.history !== false) void syncVault().catch(() => {});

  return { text: finalText, tokens, toolRounds: rounds };
}
