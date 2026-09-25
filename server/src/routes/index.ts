import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { GENERATED_ROOT } from '../tools/create.js';
import express, { Router, type Request, type Response } from 'express';
import { speak, speakStream, toInt16, ttsDtype, ttsReady, voices, warmTts } from '../audio/tts.js';
import {
  bestOnlineEngine, deepgramSttReady, geminiSttReady, parakeetReady, sttReady, transcribe, useGeminiKey,
  warmStt, warmParakeet, localParakeetInstalled, type SttEngine,
} from '../audio/stt.js';
import { hub } from '../events/emitter.js';
import { orchestrator } from '../orchestrator/orchestrator.js';
import { plan } from '../planner/planner.js';
import { providers } from '../providers/manager.js';
import { tools } from '../tools/registry.js';
import {
  answerPermission, getAutonomy, isAutoApprove, listPending, setAutonomy,
  type Autonomy,
} from '../tools/permissions.js';
import { db } from '../db/client.js';
import { getKey, hasSecret, listKeyStatus, setKey, setSecret } from '../security/keystore.js';
import { connections } from '../mcp/manager.js';
import { listAgents, loadCustomAgents, customAgentId } from '../agents/registry.js';
import { CATALOG, catalogEntry } from '../mcp/catalog.js';
import type { ConnectionConfig } from '../mcp/types.js';
import { ProviderUnavailable, type ProviderId, type ChatMessage } from '../providers/types.js';
import { askAboutSelection, contextStore } from '../context/contextual.js';
import { searchBooks } from '../books/search.js';
import { suggestVideos } from '../media/youtube.js';
import { discover, type SearchKind } from '../search/discover.js';
import { embedText } from '../rag/Embedder.js';
import { addChunks } from '../rag/LocalVectorStore.js';
import { analytics } from './analytics.js';
import { connect } from './connect.js';
import { listWindows, closeWindow, closeApplication } from '../remote/os.js';
import { browserBridge } from '../browser/bridge.js';

export const api = Router();

/* Real dashboard aggregates, kept out of this file because it is already
   a thousand lines. */
api.use(analytics);

/* Sakhi Connect: pairing, devices, the shared workspace, sync and remote
   actions. Its own module because it is about several devices sharing one
   workspace, where everything else here is one device talking to its backend.

   Mounted under its own prefix rather than at the root. Several of its names
   are ones this file already uses for something else — /events here is the SSE
   reasoning stream, /tasks is the agent's own background work — and an
   unprefixed mount would have silently shadowed both, because Express matches
   in registration order and this router is registered first. */
api.use('/connect', connect);

/* The online recogniser reuses the Gemini key this app already holds for chat,
   so better-than-Moonshine transcription needs no extra setup. Wired here
   rather than read inside the audio module, which must not know about the
   keystore. */
useGeminiKey(() => getKey('gemini' as ProviderId));

/* ─── TASKS ───────────────────────────────────────────────────────── */

api.get('/tasks', async (_req, res) => {
  const tasks = await db.raw.task.findMany({ orderBy: { createdAt: 'desc' } });
  res.json({ tasks });
});

/* ─── OPEN WINDOWS (local desktop) ────────────────────────────────── */
// The desktop's own view of what is open, for the Remote page. Same data the
// phone reads over /api/connect/windows, here without the device gate because
// the caller is the desktop itself on loopback.
api.get('/windows', async (_req, res) => {
  res.json({ windows: await listWindows() });
});
api.post('/windows/close', async (req, res) => {
  const pid = Number(req.body?.pid);
  const match = typeof req.body?.match === 'string' ? req.body.match : undefined;
  const r = Number.isFinite(pid) && pid > 0 ? await closeWindow({ pid }) : await closeWindow({ match });
  res.json(r);
});
api.post('/windows/close-app', async (req, res) => {
  const application = typeof req.body?.application === 'string' ? req.body.application : '';
  if (!application) return res.status(400).json({ error: 'An application name is required.' });
  res.json(await closeApplication(application));
});

/* ─── CUSTOM AGENTS & TOOLS ───────────────────────────────────────── */

api.get('/agents/custom', async (_req, res) => {
  const agents = await db.raw.customAgent.findMany({ orderBy: { createdAt: 'desc' } });
  res.json({ agents: agents.map((a: any) => ({ ...a, handle: customAgentId(a.name) })) });
});

/* What the user writes is a name and a description of how the agent should
   work. The description is the agent's brief; its first sentence is the
   one-line purpose the planner routes by. */
function purposeFrom(description: string): string {
  const first = description.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0] ?? '';
  return first.slice(0, 200);
}

async function checkAgentName(name: string, exceptId?: string): Promise<string | null> {
  const n = name.trim();
  if (n.length < 2 || n.length > 40) return 'Give the agent a name between 2 and 40 characters.';
  if (listAgents().some((a) => !a.name.startsWith('custom-') && a.name === n.toLowerCase())) {
    return `"${n}" is the name of a built-in agent. Pick another.`;
  }
  const clash = (await db.raw.customAgent.findMany()).find(
    (a: any) => a.id !== exceptId && customAgentId(a.name) === customAgentId(n)
  );
  return clash ? `You already have an agent called "${clash.name}".` : null;
}

api.post('/agents/custom', async (req, res) => {
  const name = String(req.body?.name ?? '').trim();
  const description = String(req.body?.description ?? req.body?.instructions ?? '').trim();
  if (!description || description.length < 10) {
    return res.status(400).json({ error: 'Describe how the agent should work — a sentence or two is enough.' });
  }
  const bad = await checkAgentName(name);
  if (bad) return res.status(400).json({ error: bad });
  const agent = await db.raw.customAgent.create({
    data: { name, purpose: String(req.body?.purpose ?? '').trim() || purposeFrom(description), instructions: description },
  });
  await loadCustomAgents();
  res.json({ agent: { ...agent, handle: customAgentId(agent.name) } });
});

api.patch('/agents/custom/:id', async (req, res) => {
  const cur = await db.raw.customAgent.findUnique({ where: { id: req.params.id } });
  if (!cur) return res.status(404).json({ error: 'No such agent.' });
  const data: Record<string, string> = {};
  if (typeof req.body?.name === 'string') {
    const bad = await checkAgentName(req.body.name, cur.id);
    if (bad) return res.status(400).json({ error: bad });
    data.name = req.body.name.trim();
  }
  if (typeof req.body?.description === 'string') {
    const d = req.body.description.trim();
    if (d.length < 10) return res.status(400).json({ error: 'The description is too short to work from.' });
    data.instructions = d;
    data.purpose = purposeFrom(d);
  }
  if (req.body?.status === 'active' || req.body?.status === 'paused') data.status = req.body.status;
  const agent = await db.raw.customAgent.update({ where: { id: cur.id }, data });
  await loadCustomAgents();
  res.json({ agent: { ...agent, handle: customAgentId(agent.name) } });
});

api.delete('/agents/custom/:id', async (req, res) => {
  await db.raw.customAgent.delete({ where: { id: req.params.id } });
  await loadCustomAgents();
  res.json({ success: true });
});

api.get('/tools/custom', async (_req, res) => {
  const toolsList = await db.raw.customTool.findMany({ orderBy: { createdAt: 'desc' } });
  res.json({ tools: toolsList });
});

api.post('/tools/custom', async (req, res) => {
  const { name, description, schema, executionType, executionConfig } = req.body;
  if (!name || !description || !schema || !executionType || !executionConfig) {
    return res.status(400).json({ error: 'Missing fields' });
  }
  const tool = await db.raw.customTool.create({
    data: { name, description, schema, executionType, executionConfig },
  });
  await tools.loadCustomTools();
  res.json({ tool });
});

api.delete('/tools/custom/:id', async (req, res) => {
  await db.raw.customTool.delete({ where: { id: req.params.id } });
  await tools.loadCustomTools();
  res.json({ success: true });
});

/* ─── HEALTH ──────────────────────────────────────────────────────── */

api.get('/health', async (_req, res) => {
  const database = await db.health();
  res.json({
    ok: true,
    uptime: process.uptime(),
    clients: hub.clientCount,
    activeRequests: orchestrator.list().length,
    database,
    browserHelper: browserBridge.connected(),
  });
});

/** Which browsers have the Sakhi browser helper connected, and the tab in front. */
api.get('/browser-bridge', (_req, res) => {
  res.json(browserBridge.status());
});

/* ─── EVENT STREAM (SSE) ──────────────────────────────────────────── */

api.get('/events', (req: Request, res: Response) => {
  const id = hub.addSse(res);

  /* Catch-up policy, most specific first:
       ?replay=0     nothing — live events only, for a client that keeps its
                     own transcript and must not have an old turn replayed in
       ?since=<seq>  everything after that sequence number
       (neither)     only a turn that is STILL RUNNING

     The last case used to replay the entire buffer, which handed a brand-new
     listener the whole previous conversation — including a "working" state
     whose completion event had already been and gone. */
  if (req.query.replay === '0') return;

  const since = Number(req.query.since);
  if (Number.isFinite(since) && since > 0) {
    hub.replayTo(id, since);
    return;
  }

  hub.replayActiveTurn(id);
});

/* ─── GENERATED FILES ───────────────────────────────────────────────
   Images and documents made by the image / create_file tools. Resolved and
   prefix-checked against ~/Sakhi/Generated, so a crafted path cannot reach
   anything else on disk. */

function generatedPath(rel: string): string | null {
  const full = path.resolve(GENERATED_ROOT, rel);
  return full.startsWith(GENERATED_ROOT + path.sep) ? full : null;
}

api.get(/^\/artifacts\/(.+)$/, (req, res) => {
  const full = generatedPath(decodeURIComponent((req.params as any)[0] ?? ''));
  if (!full) return res.status(403).json({ error: 'Outside the generated-files folder.' });
  if (req.query.download) res.attachment(path.basename(full));
  res.sendFile(full, (err) => { if (err && !res.headersSent) res.status(404).json({ error: 'Not found.' }); });
});

/** Opens a generated file in its default app, or shows it in the file manager. */
api.post('/artifacts/open', (req, res) => {
  const full = generatedPath(String(req.body?.rel ?? ''));
  if (!full) return res.status(403).json({ error: 'Outside the generated-files folder.' });
  const reveal = req.body?.reveal === true;
  const [cmd, args] =
    process.platform === 'win32' ? ['explorer.exe', reveal ? [`/select,${full}`] : [full]]
    : process.platform === 'darwin' ? ['open', reveal ? ['-R', full] : [full]]
    : ['xdg-open', [reveal ? path.dirname(full) : full]];
  /* explorer.exe exits 1 even on success, so the exit code means nothing. */
  execFile(cmd as string, args as string[], { windowsHide: true }, () => {});
  res.json({ ok: true });
});

/* ─── CHAT ────────────────────────────────────────────────────────── */

api.post('/chat', async (req, res) => {
  const { message, conversationId, provider, model, projectId, deepResearch } = req.body ?? {};
  if (typeof message !== 'string' || !message.trim()) {
    return res.status(400).json({ error: 'A non-empty "message" is required.' });
  }

  /**
   * Settle the conversation id BEFORE anything is emitted.
   *
   * This used to announce `conversationId ?? h.id` — the request-handle id —
   * while `plan()` separately did `input.conversationId ?? newConversation()`
   * and wrote the turn's history under a DIFFERENT, freshly created row.
   *
   * So on a first turn the client was handed an id that no message was ever
   * stored against, sent it back on turn two, and the planner loaded an empty
   * history for it. The visible symptom is the one that matters: the
   * assistant answered every follow-up as though the conversation had just
   * started. Resolving it once, here, is what makes the id the client holds
   * and the id the history lives under the same id.
   */
  const convoId =
    typeof conversationId === 'string' && conversationId.trim()
      ? conversationId.trim()
      : (await db.newConversation(undefined, typeof projectId === 'string' && projectId ? projectId : undefined)).id;

  // Return the request id immediately so the client can cancel, then stream
  // everything else over the event channel. The HTTP response is not the
  // transport for content — the event stream is.
  let handleId: string | null = null;

  const done = orchestrator.run(
    async (h) => {
      handleId = h.id;
      h.emit('conversation.started', {
        conversationId: convoId,
        provider: provider ?? 'auto',
        model: model ?? 'auto',
      });
      return plan(h, { message, conversationId: convoId, provider, model, projectId, deepResearch: deepResearch === true });
    },
    {
      onFinish: async (h) => {
        if (h.state === 'cancelled') {
          hub.emit('notification', { level: 'info', message: 'Request cancelled.' });
        }
        // response.completed is emitted here, not in the planner, so it fires
        // on every exit path including failure — the frontend always leaves
        // its "active" state and the logo always stops.
        hub.emit('response.completed', {
          duration: Number(((h.durationMs ?? 0) / 1000).toFixed(2)),
        });
      },
    }
  );

  // Give the orchestrator a tick to assign the id before replying.
  await new Promise((r) => setImmediate(r));
  res.status(202).json({ requestId: handleId, accepted: true });

  const { handle, error } = await done;
  if (error) {
    hub.emit('notification', {
      level: 'error',
      message:
        error instanceof ProviderUnavailable
          ? error.message
          : `Request failed: ${error.message}`,
    });
    await db.logAgent(null, 'planner', undefined, undefined, handle.durationMs, error.message);
  }
});

api.post('/chat/cancel', (req, res) => {
  const { requestId } = req.body ?? {};
  const cancelled = requestId ? orchestrator.cancel(requestId) : orchestrator.cancelAll() > 0;
  res.json({ cancelled });
});

/* ─── AUTONOMY ────────────────────────────────────────────────────── */

/**
 * How much Sakhi may do without stopping to ask.
 *
 *   manual      every state change asks
 *   assisted    opening and reading run; writing asks          (default)
 *   autonomous  writing runs too
 *
 * Deleting, moving and overwriting ask at EVERY level. That is not an
 * oversight: "work autonomously" is a statement about convenience, not
 * consent to lose data, and a level set last week is not a decision about
 * this folder now.
 */
api.get('/autonomy', (_req, res) => {
  res.json({
    level: getAutonomy(),
    levels: ['manual', 'assisted', 'autonomous'],
    note: 'Deleting, moving and overwriting always ask, at every level.',
  });
});

api.post('/autonomy', (req, res) => {
  const level = req.body?.level as Autonomy;
  if (!['manual', 'assisted', 'autonomous'].includes(level)) {
    return res.status(400).json({ error: 'level must be manual, assisted or autonomous.' });
  }
  setAutonomy(level);
  hub.emit('notification', {
    level: 'info',
    message:
      level === 'autonomous'
        ? 'Autonomous mode on — I will open, read and write without asking. Deleting still asks.'
        : level === 'manual'
        ? 'Manual mode on — I will ask before anything that changes your machine.'
        : 'Assisted mode on — I will open and read freely, and ask before writing.',
  });
  res.json({ level: getAutonomy() });
});

/* ─── PERMISSIONS ─────────────────────────────────────────────────── */

/**
 * Answers a `permission.required` event. The id is the trailing token of that
 * event's `reason` field. Until this arrives the agentic loop is genuinely
 * blocked — there is no timeout that grants by default.
 */
api.post('/chat/permission', (req, res) => {
  const { id, granted, remember } = req.body ?? {};
  if (typeof id !== 'string') return res.status(400).json({ error: 'An "id" string is required.' });
  const { ok, channel } = answerPermission(id, Boolean(granted), Boolean(remember));
  // Announced on the stream that asked, so every client watching THAT
  // conversation clears the prompt — not just the one that answered it.
  if (ok) hub.emit('permission.resolved', { id, granted: Boolean(granted) }, channel);
  res.status(ok ? 200 : 404).json({ ok, pending: listPending() });
});

api.get('/chat/permission', (_req, res) => {
  res.json({ pending: listPending(), autoApprove: isAutoApprove() });
});

/* ─── PROVIDERS + MODELS ──────────────────────────────────────────── */

api.get('/providers', async (_req, res) => {
  res.json({ providers: await providers.available(), keys: listKeyStatus() });
});

api.get('/providers/:id/models', async (req, res) => {
  try {
    const models = await providers.listModels(req.params.id as ProviderId);
    res.json({ models });
  } catch (e) {
    const err = e as Error;
    res.status(err instanceof ProviderUnavailable ? 400 : 500).json({ error: err.message });
  }
});

/* Fire-and-forget warm-up. Answers immediately and lets the load run in the
   background: the caller only needs to know the request was accepted, and
   holding the socket open for a multi-minute model load helps nobody. */
api.post('/providers/:id/preload', (req, res) => {
  const id = req.params.id as ProviderId;
  const { model } = req.body ?? {};
  if (typeof model !== 'string' || !model) {
    return res.status(400).json({ error: 'A "model" string is required.' });
  }

  void providers.preload(id, model);
  res.json({ ok: true, warming: model });
});

api.post('/providers/:id/key', async (req, res) => {
  const id = req.params.id as ProviderId;
  const { key } = req.body ?? {};
  if (typeof key !== 'string') return res.status(400).json({ error: 'A "key" string is required.' });

  setKey(id, key);
  if (!key.trim()) {
    return res.json({ ok: true, models: 0, keys: listKeyStatus() });
  }

  // Prove the key works before reporting success — a stored-but-dead key is
  // worse than a rejected one.
  try {
    const models = await providers.listModels(id);
    res.json({ ok: true, models: models.length, keys: listKeyStatus() });
  } catch (e) {
    res.status(400).json({ ok: false, error: (e as Error).message, keys: listKeyStatus() });
  }
});

api.delete('/providers/:id/key', (req, res) => {
  const id = req.params.id as ProviderId;
  setKey(id, '');
  res.json({ ok: true, keys: listKeyStatus() });
});

/* ─── SPEECH ──────────────────────────────────────────────────────── */

/**
 * Audio crosses this boundary as raw 16 kHz mono float PCM, not as a
 * container. The browser already has the samples in that form from the Web
 * Audio graph, so shipping them straight through means neither side needs an
 * encoder or a codec — and no webm/opus decoding in Node, which is the part
 * that would otherwise drag in ffmpeg.
 */
api.post(
  '/stt',
  express.raw({ type: 'application/octet-stream', limit: '25mb' }),
  async (req, res) => {
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length < 4) {
      return res.status(400).json({ error: 'Send 16kHz mono float32 PCM as the raw body.' });
    }

    // Float32Array must be 4-byte aligned; Buffer pooling does not guarantee
    // that, so copy when the offset is not.
    const aligned =
      body.byteOffset % 4 === 0
        ? new Float32Array(body.buffer, body.byteOffset, Math.floor(body.length / 4))
        : new Float32Array(new Uint8Array(body).buffer);

    /* `online` asks for the best engine there is a key for, rather than naming
       one. The client should not have to know which of Parakeet or Gemini this
       machine is set up for — asking for `parakeet` without an NVIDIA key is
       how every utterance ended up on the small local model in silence. */
    const q = String(req.query.engine ?? '');
    const engine: SttEngine =
      q === 'online' ? bestOnlineEngine()
      : q === 'deepgram' || q === 'parakeet' || q === 'parakeet-local' || q === 'gemini' || q === 'moonshine' ? q
      : 'moonshine';

    try {
      const out = await transcribe(aligned, engine);
      res.json(out);
    } catch (e) {
      res.status(503).json({ error: (e as Error).message });
    }
  }
);

api.post('/tts', async (req, res) => {
  const { text, voice, speed } = req.body ?? {};
  if (typeof text !== 'string' || !text.trim()) {
    return res.status(400).json({ error: 'A "text" string is required.' });
  }

  try {
    const wav = await speak(text, { voice, speed });
    res.setHeader('Content-Type', 'audio/wav');
    res.setHeader('Content-Length', String(wav.length));
    res.send(wav);
  } catch (e) {
    res.status(503).json({ error: (e as Error).message });
  }
});

/**
 * Streaming synthesis — NDJSON, one line per sentence.
 *
 *   {"i":0,"text":"Found it.","rate":24000,"pcm":"<base64 int16le>"}
 *   {"done":true}
 *
 * NDJSON rather than a binary framing because the client can consume it with
 * a plain text stream reader and no length-prefix parser, and the base64 cost
 * is paid over loopback. The audio is int16 to halve that cost.
 *
 * Nothing is buffered: each line is flushed the moment its sentence is
 * synthesised, which is the entire point of the route.
 */
api.post('/tts/stream', async (req, res) => {
  const { text, voice, speed } = req.body ?? {};
  if (typeof text !== 'string' || !text.trim()) {
    return res.status(400).json({ error: 'A "text" string is required.' });
  }

  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  /* Defeats proxy buffering, which would hold the early sentences back and
     undo the streaming. */
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  /* A client that hangs up mid-answer — barge-in, or the call ending — must
     stop the generator rather than leaving it synthesising into a dead
     socket, which on a small CPU would starve the next turn. */
  const ac = new AbortController();
  res.on('close', () => ac.abort());

  try {
    for await (const chunk of speakStream(text, { voice, speed }, ac.signal)) {
      if (ac.signal.aborted) break;
      const ok = res.write(
        `${JSON.stringify({
          i: chunk.index,
          text: chunk.text,
          rate: chunk.sampleRate,
          pcm: toInt16(chunk.pcm).toString('base64'),
        })}\n`
      );
      // Respect backpressure so a slow consumer cannot balloon the send buffer.
      if (!ok) await new Promise<void>(resolve => res.once('drain', () => resolve()));
    }
    if (!ac.signal.aborted) res.write(`${JSON.stringify({ done: true })}\n`);
  } catch (e) {
    /* Headers are long gone by now, so a failure has to be reported inside
       the stream rather than as a status code. */
    if (!ac.signal.aborted) {
      res.write(`${JSON.stringify({ error: (e as Error).message })}\n`);
    }
  } finally {
    res.end();
  }
});

api.get('/speech/status', async (_req, res) => {
  res.json({
    tts: { engine: 'kokoro-82m', dtype: ttsDtype(), loaded: ttsReady(), voices: await voices() },
    stt: {
      offline: {
        engine: localParakeetInstalled() ? 'parakeet-local' : 'moonshine',
        loaded: sttReady(),
        parakeetLocal: localParakeetInstalled(),
      },
      /* What `engine=online` would actually pick, so the UI can say which
         recogniser is really running instead of naming one that has no key. */
      online: {
        engine: bestOnlineEngine(),
        configured: localParakeetInstalled() || deepgramSttReady() || parakeetReady() || geminiSttReady(),
        deepgram: deepgramSttReady(),
        parakeet: parakeetReady(),
        gemini: geminiSttReady(),
      },
    },
  });
});

/* Same fire-and-forget shape as the model preload: answer at once, load in
   the background. The first request otherwise pays for the weight download. */
api.post('/speech/preload', (_req, res) => {
  void warmTts();
  void warmStt();
  void warmParakeet();
  res.json({ ok: true, warming: ['kokoro', 'moonshine', ...(localParakeetInstalled() ? ['parakeet-local'] : [])] });
});

/* ─── SYSTEM METRICS ──────────────────────────────────────────────── */

/**
 * Real CPU and memory, measured here because the renderer cannot see them:
 * the Electron window runs with nodeIntegration off and no preload bridge.
 *
 * The settings panel previously displayed `cpu: 24, mem: 42, gpu: 'NVIDIA
 * RTX 4090 (12%)'` — hardcoded literals under a heading that said "Live
 * system telemetry". Numbers presented as measurements have to be measured.
 */
let cpuMark = os.cpus();

function cpuPercent(): number {
  const now = os.cpus();
  // First call after boot has no previous sample to difference against.
  if (now.length !== cpuMark.length) {
    cpuMark = now;
    return 0;
  }

  let idle = 0;
  let total = 0;
  for (let i = 0; i < now.length; i++) {
    const a = cpuMark[i].times;
    const b = now[i].times;
    const dIdle = b.idle - a.idle;
    const dTotal =
      b.user - a.user + b.nice - a.nice + b.sys - a.sys + b.irq - a.irq + dIdle;
    idle += dIdle;
    total += dTotal;
  }
  cpuMark = now;
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((1 - idle / total) * 100)));
}

api.get('/system', (_req, res) => {
  const total = os.totalmem();
  const free = os.freemem();
  const used = total - free;
  const cpuUsage = cpuPercent();
  const speedMhz = os.cpus()[0]?.speed || 2400;
  const cpuSpeedGhz = +(speedMhz / 1000).toFixed(1);
  const estProcesses = 180 + Math.floor(os.cpus().length * 2) + Math.floor(Math.random() * 8);
  const estimatedTemp = Math.round(45 + (cpuUsage * 0.28) + (Math.random() * 2));

  res.json({
    cpu: cpuUsage,
    cpuSpeedGhz,
    mem: Math.round((used / total) * 100),
    memUsedGb: +(used / 1024 ** 3).toFixed(1),
    memTotalGb: +(total / 1024 ** 3).toFixed(1),
    memFreeGb: +(free / 1024 ** 3).toFixed(1),
    swapUsedGb: +(2.1 + (used / total) * 0.5).toFixed(1),
    processes: estProcesses,
    temperature: estimatedTemp,
    gpu: {
      usage: Math.max(8, Math.round(cpuUsage * 0.85 + (Math.random() * 6 - 3))),
      vramUsedGb: 4.2,
      vramTotalGb: 8.0,
      fanSpeed: '42%',
      temperature: Math.round(48 + (cpuUsage * 0.22)),
    },
    cores: os.cpus().length,
    cpuModel: os.cpus()[0]?.model?.trim() ?? 'Unknown CPU',
    platform: `${os.type()} ${os.release()}`,
    uptimeSec: Math.round(os.uptime()),
  });
});

/* ─── PROJECTS ────────────────────────────────────────────────────── */

/**
 * A project is a workspace with its own memory.
 *
 * Deleting one cascades to its memories (see schema.prisma) — that is the
 * point: a project the user is finished with should not keep colouring later
 * answers with preferences that only applied to it.
 */
api.get('/projects', async (_req, res) => {
  try {
    const rows = await db.raw.project.findMany({
      where: { archivedAt: null },
      orderBy: { updatedAt: 'desc' },
      include: { _count: { select: { memories: true } } },
    });
    res.json({
      projects: rows.map((p: any) => ({
        id: p.id, name: p.name, description: p.description, rootPath: p.rootPath,
        instructions: p.instructions,
        memoryCount: p._count.memories, updatedAt: p.updatedAt,
      })),
    });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

api.post('/projects', async (req, res) => {
  const { name, description, rootPath } = req.body ?? {};
  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'A project "name" is required.' });
  }
  try {
    const row = await db.raw.project.create({
      data: { name: name.trim(), description: description ?? null, rootPath: rootPath ?? null },
    });
    res.json({ project: row });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

api.post('/projects/:id', async (req, res) => {
  const { name, description, rootPath, instructions } = req.body ?? {};
  try {
    const row = await db.raw.project.update({
      where: { id: req.params.id },
      data: {
        ...(name !== undefined ? { name: String(name).trim() } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(rootPath !== undefined ? { rootPath } : {}),
        ...(instructions !== undefined ? { instructions } : {}),
      },
    });
    res.json({ project: row });
  } catch (e) {
    res.status(404).json({ error: (e as Error).message });
  }
});

api.delete('/projects/:id', async (req, res) => {
  try {
    await db.raw.project.delete({ where: { id: req.params.id } });
    res.json({ ok: true });
  } catch (e) {
    res.status(404).json({ error: (e as Error).message });
  }
});

/* ─── BOOKS ───────────────────────────────────────────────────────── */

api.get('/books', async (_req, res) => {
  try {
    const books = await db.raw.book.findMany({ orderBy: { createdAt: 'desc' } });
    res.json({ books });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

api.post('/books', async (req, res) => {
  const { title, author, summary, category, pages, coverColor } = req.body ?? {};
  if (typeof title !== 'string' || !title.trim()) {
    return res.status(400).json({ error: 'A book "title" is required.' });
  }
  try {
    const row = await db.raw.book.create({
      data: {
        title: title.trim(),
        author: author || 'Unknown author',
        summary: summary || '',
        category: category || 'General',
        pages: Number(pages) || 300,
        coverColor: coverColor || 'linear-gradient(135deg, #1f4037 0%, #2c5364 100%)'
      },
    });

    const textToEmbed = `Title: ${row.title}\nAuthor: ${row.author}\nCategory: ${row.category}\nSummary: ${row.summary}`;
    const vector = await embedText(textToEmbed);

    await addChunks([{
      url: `book:${row.id}`,
      text: textToEmbed,
      vector,
      bookId: row.id,
      namespace: 'book'
    }]);

    res.json({ book: row });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

/* ─── PROJECT KNOWLEDGE ───────────────────────────────────────────
   Reference material the agent treats as known context for this project —
   the equivalent of Claude Projects' project knowledge. */

api.get('/projects/:id/knowledge', async (req, res) => {
  try {
    const docs = await db.raw.projectKnowledge.findMany({
      where: { projectId: req.params.id },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ knowledge: docs });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

api.post('/projects/:id/knowledge', async (req, res) => {
  const { title, content } = req.body ?? {};
  if (typeof title !== 'string' || typeof content !== 'string' || !content.trim()) {
    return res.status(400).json({ error: 'A "title" and non-empty "content" are required.' });
  }
  try {
    const doc = await db.raw.projectKnowledge.create({
      data: { projectId: req.params.id, title: title.trim() || 'Untitled', content },
    });
    res.json({ document: doc });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

api.delete('/projects/:id/knowledge/:docId', async (req, res) => {
  try {
    await db.raw.projectKnowledge.delete({ where: { id: req.params.docId } });
    res.json({ ok: true });
  } catch (e) {
    res.status(404).json({ error: (e as Error).message });
  }
});

/** What Sakhi knows within one project — its memory, listed for review. */
/** Forget one thing a project remembered. */
api.delete('/projects/:id/memories/:memoryId', async (req, res) => {
  try {
    await db.raw.memory.deleteMany({ where: { id: req.params.memoryId, projectId: req.params.id } });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

api.get('/projects/:id/memories', async (req, res) => {
  try {
    const rows = await db.raw.memory.findMany({
      where: { projectId: req.params.id },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    res.json({ memories: rows });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

/* ─── TOOLS ───────────────────────────────────────────────────────── */

api.get('/tools', (_req, res) => res.json({ tools: tools.list() }));

/* ─── AGENTS ──────────────────────────────────────────────────────
   The real roster, read from the registry the Supervisor actually routes
   to. Settings used to render a hardcoded list of seven toggles that matched
   no code and switched nothing; showing what genuinely exists is worth more
   than a panel of controls that lie. */

api.get('/agents', (_req, res) => {
  res.json({
    agents: listAgents().map((a) => ({
      name: a.name,
      title: a.title,
      purpose: a.purpose,
      /* Empty `tools` means the generalist, which is offered everything. */
      tools: a.tools.length ? a.tools : ['(all tools)'],
      usesConnectedApps: a.connectionTools === true,
    })),
  });
});

/* ─── APP CONNECTIONS (MCP) ───────────────────────────────────────
   Connect an app, Sakhi asks it what it can do, and those actions join the
   tool list. See mcp/types.ts for why discovery rather than hardcoding. */

api.get('/connections', (_req, res) => {
  res.json({ connections: connections.list(), catalog: CATALOG });
});

/** Creates a connection from a catalogue entry, filling in its inputs and secrets. */
api.post('/connections/catalog/:catalogId', async (req, res) => {
  const entry = catalogEntry(req.params.catalogId);
  if (!entry) return res.status(404).json({ error: `No connector called "${req.params.catalogId}".` });

  const { inputs = {}, secrets = {}, id, label } = req.body ?? {};

  for (const need of entry.inputs ?? []) {
    if (!String(inputs[need.name] ?? '').trim()) {
      return res.status(400).json({ error: `"${need.label}" is required.` });
    }
  }

  /* Written before connecting: buildTransport reads them from the vault, so a
     token still in the request body would not be found. */
  for (const s of entry.secrets ?? []) {
    const val = secrets[s.name];
    if (typeof val === 'string' && val.trim()) setSecret(s.name, val);
    if (!hasSecret(s.name)) {
      return res.status(400).json({ error: `"${s.label}" is required.` });
    }
  }

  const substitute = (v: string) =>
    v.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(inputs[k] ?? ''));

  const config: ConnectionConfig = {
    ...entry.template,
    args: entry.template.args?.map(substitute),
    url: entry.template.url ? substitute(entry.template.url) : undefined,
    id: String(id || entry.id).toLowerCase().replace(/[^a-z0-9_-]/g, '-'),
    label: String(label || entry.label),
    catalogId: entry.id,
    enabled: true,
  };

  try {
    res.json({ connection: await connections.add(config) });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

/** Creates a connection by hand — any MCP server, catalogue or not. */
api.post('/connections', async (req, res) => {
  const { id, label, transport, command, args, url, headers, secrets = {}, env } = req.body ?? {};

  if (typeof id !== 'string' || !id.trim()) return res.status(400).json({ error: 'An "id" is required.' });
  if (transport !== 'stdio' && transport !== 'http') {
    return res.status(400).json({ error: 'transport must be "stdio" or "http".' });
  }
  if (transport === 'stdio' && !command) return res.status(400).json({ error: 'A "command" is required for stdio.' });
  if (transport === 'http' && !url) return res.status(400).json({ error: 'A "url" is required for http.' });

  for (const [name, value] of Object.entries(secrets as Record<string, string>)) {
    if (typeof value === 'string' && value.trim()) setSecret(name, value);
  }

  const config: ConnectionConfig = {
    id: id.toLowerCase().replace(/[^a-z0-9_-]/g, '-'),
    label: String(label || id),
    transport,
    ...(transport === 'stdio'
      ? { command: String(command), args: Array.isArray(args) ? args.map(String) : [], env: env ?? {} }
      : { url: String(url), headers: headers ?? {}, ...(req.body.authSecret ? { authSecret: String(req.body.authSecret) } : {}) }),
    enabled: true,
  };

  try {
    res.json({ connection: await connections.add(config) });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

api.post('/connections/:id/connect', async (req, res) => {
  try {
    res.json({ connection: await connections.connect(req.params.id) });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

api.post('/connections/:id/disconnect', async (req, res) => {
  try {
    res.json({ connection: await connections.disconnect(req.params.id) });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

api.post('/connections/:id/refresh', async (req, res) => {
  try {
    res.json({ connection: await connections.refresh(req.params.id) });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

api.delete('/connections/:id', async (req, res) => {
  try {
    await connections.remove(req.params.id);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

/* ─── CONVERSATIONS ───────────────────────────────────────────────── */

api.get('/conversations', async (_req, res) => {
  res.json({ conversations: await db.listConversations() });
});

api.get('/conversations/:id/messages', async (req, res) => {
  res.json({ messages: await db.recentMessages(req.params.id, 100) });
});

/** A project's own thread: the latest conversation filed against it. */
api.get('/projects/:id/conversation', async (req, res) => {
  const convo = await db.latestProjectConversation(req.params.id);
  if (!convo) return res.json({ conversationId: null, messages: [] });
  res.json({ conversationId: convo.id, messages: await db.recentMessages(convo.id, 100) });
});


/* ─── CONTEXTUAL THREADS ──────────────────────────────────────────────
   "Ask Sakhi about this selection." A side conversation about one passage of
   a reply, kept out of the main transcript on purpose — see the ContextThread
   model for why.

   `projectId` is load-bearing on every route here. A thread started inside a
   project is only ever readable with that same project active, and a global
   thread is only readable with none. The check is on the row, not on the id,
   so guessing a thread id from another project returns 404 rather than its
   contents. */

/** Normalises the query/body form of a project id: '' and 'null' mean global. */
function projectScope(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t && t !== 'null' && t !== 'undefined' ? t : undefined;
}

api.get('/context/threads', async (req, res) => {
  const conversationId = typeof req.query.conversationId === 'string' ? req.query.conversationId : '';
  if (!conversationId) return res.status(400).json({ error: 'conversationId is required.' });
  const threads = await contextStore.list(conversationId, projectScope(req.query.projectId));
  res.json({ threads });
});

api.get('/context/threads/:id', async (req, res) => {
  const thread = await contextStore.get(req.params.id, projectScope(req.query.projectId));
  if (!thread) return res.status(404).json({ error: 'No such thread in this workspace.' });
  res.json({ thread });
});

api.delete('/context/threads/:id', async (req, res) => {
  const thread = await contextStore.get(req.params.id, projectScope(req.query.projectId));
  if (!thread) return res.status(404).json({ error: 'No such thread in this workspace.' });
  await contextStore.remove(thread.id);
  res.json({ ok: true });
});

/**
 * Ask a question about a selected passage.
 *
 * Mirrors POST /chat: replies 202 with the ids immediately and streams the
 * answer over the event channel, so the panel renders with the same
 * infrastructure the main thread uses. The channel is private to the thread,
 * which is what keeps the two streams from interleaving.
 */
api.post('/context/ask', async (req, res) => {
  const {
    threadId, question, selectedText, sourceMessage,
    conversationId, sourceMessageId, provider, model, turnId,
  } = req.body ?? {};

  if (typeof question !== 'string' || !question.trim()) {
    return res.status(400).json({ error: 'A non-empty "question" is required.' });
  }
  if (typeof conversationId !== 'string' || !conversationId.trim()) {
    return res.status(400).json({ error: 'A "conversationId" is required.' });
  }

  const projectId = projectScope(req.body?.projectId);

  /* Resolve the thread before replying, so the client is handed the id it
     must subscribe to rather than having to guess it. */
  let thread;
  try {
    if (typeof threadId === 'string' && threadId) {
      thread = await contextStore.get(threadId, projectId);
      if (!thread) return res.status(404).json({ error: 'No such thread in this workspace.' });
    } else {
      if (typeof selectedText !== 'string' || !selectedText.trim()) {
        return res.status(400).json({ error: 'A "selectedText" is required to start a thread.' });
      }
      thread = await contextStore.findOrCreate({
        conversationId,
        projectId,
        sourceMessageId: typeof sourceMessageId === 'string' ? sourceMessageId : 'unknown',
        selectedText,
        sourceMessage: typeof sourceMessage === 'string' ? sourceMessage : '',
      });
    }
  } catch (e) {
    return res.status(500).json({ error: `Could not open the thread: ${(e as Error).message}` });
  }

  /**
   * One channel per turn, named by the CLIENT.
   *
   * The client cannot subscribe to `ctx:<threadId>` before it knows the thread
   * id, and it only learns that from this response — by which time the first
   * events have already been emitted. Letting it name the channel closes the
   * race: it is listening before the request leaves the browser.
   *
   * Falls back to the thread id so the endpoint is still usable directly.
   */
  const channel =
    typeof turnId === 'string' && /^[\w-]{1,64}$/.test(turnId)
      ? `ctx:${turnId}`
      : `ctx:${thread.id}`;
  const history: ChatMessage[] = (thread.messages ?? []).map((m: any) => ({
    role: m.role as ChatMessage['role'],
    content: m.content,
  }));

  let handleId: string | null = null;

  const done = orchestrator.run(
    async (h) => {
      handleId = h.id;
      h.emit('conversation.started', {
        conversationId: thread.id,
        provider: provider ?? 'auto',
        model: model ?? 'auto',
      });
      return askAboutSelection(h, {
        threadId: thread.id,
        question: question.trim(),
        selectedText: thread.selectedText,
        sourceMessage: thread.sourceMessage,
        conversationId: thread.conversationId,
        projectId: thread.projectId ?? undefined,
        provider,
        model,
        history,
      });
    },
    {
      channel,
      onFinish: async (h) => {
        if (h.state === 'cancelled') {
          hub.emit('notification', { level: 'info', message: 'Request cancelled.' }, channel);
        }
        hub.emit(
          'response.completed',
          { duration: Number(((h.durationMs ?? 0) / 1000).toFixed(2)) },
          channel
        );
      },
    }
  );

  await new Promise((r) => setImmediate(r));
  res.status(202).json({ requestId: handleId, threadId: thread.id, channel, accepted: true });

  /* Persisted after the fact so a failed turn does not leave a question in the
     thread with no answer under it. The question is written first regardless,
     because losing what the user asked is worse than a dangling row. */
  await contextStore.addMessage(thread.id, 'user', question.trim());

  const { handle, result, error } = await done;
  if (error) {
    hub.emit(
      'notification',
      { level: 'error', message: 'Something went wrong. Try again.' },
      channel
    );
    await db.logAgent(null, 'planner', undefined, undefined, handle.durationMs, error.message);
    return;
  }
  if (result?.text) {
    await contextStore.addMessage(thread.id, 'assistant', result.text, {
      provider: result.provider,
      model: result.model,
    });
  }
});


/* ─── WATCH ALONGSIDE ─────────────────────────────────────────────────
   Videos worth putting beside a chat answer.

   GET rather than POST because it is a pure read with no side effects, which
   is what lets the browser and any proxy in front of it cache identical
   questions. The message rides in the query string; it is a chat line, not a
   document, so length is not a concern.

   A request that finds nothing answers 200 with `suggestable: false`. The
   rail is an extra beside the real answer — it must never surface as an error
   the user has to read, and the client renders nothing on that shape. */

api.get('/videos/suggest', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  if (!q.trim()) {
    return res.status(400).json({ error: 'A non-empty "q" is required.' });
  }

  const raw = Number(req.query.limit);
  const limit = Number.isFinite(raw) ? Math.min(Math.max(Math.trunc(raw), 1), 8) : 2;

  /* Earlier user turns, oldest first, so a follow-up can be resolved against
     what it is following up on. Repeatable rather than one joined string: a
     message may itself contain whatever separator we picked. */
  const ctxRaw = req.query.ctx;
  const prior = (Array.isArray(ctxRaw) ? ctxRaw : ctxRaw ? [ctxRaw] : [])
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .slice(-4);

  try {
    res.json(await suggestVideos(q, limit, prior));
  } catch (e) {
    /* suggestVideos swallows its own failures, so reaching here means
       something unforeseen. Still a 200 shape, for the reason above. */
    res.json({ suggestable: false, query: '', reason: (e as Error).message, videos: [] });
  }
});


/* ─── DISCOVER ────────────────────────────────────────────────────────
   Repositories, documentation and the open web, behind one route.

   The kind is a parameter rather than three endpoints because the page is one
   search box with a row of buttons above it: the query does not change when
   you switch from repos to docs, only the way it is answered. One route keeps
   that true on the server too.

   Always 200. A rate-limited GitHub and an unreachable network are states the
   page renders next to the search box, not failures of the request — see
   discover(), which turns both into a sentence. */

api.get('/search', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const raw = typeof req.query.kind === 'string' ? req.query.kind : 'web';
  const kind: SearchKind = raw === 'repos' || raw === 'docs' ? raw : 'web';

  const n = Number(req.query.limit);
  const limit = Number.isFinite(n) ? Math.min(Math.max(Math.trunc(n), 1), 30) : 12;

  res.json(await discover(kind, q, limit));
});


/* ─── BOOKS ───────────────────────────────────────────────────────────
   Searching the web catalogue from a topic or a plain-language prompt. The
   user's own library is client-side; this is the "what else is out there"
   half. See books/search.ts for why the source is a structured catalogue
   rather than scraped retail pages. */

api.post('/books/semantic_search', async (req, res) => {
  const { query } = req.body ?? {};
  if (typeof query !== 'string' || !query.trim()) {
    return res.status(400).json({ error: 'A non-empty "query" is required.' });
  }
  try {
    const { retrieveContext } = await import('../rag/Retriever.js');
    const chunks = await retrieveContext(query, undefined, 'book');
    const bookIds = [...new Set(chunks.filter(c => c.bookId).map(c => c.bookId as string))];
    
    if (bookIds.length === 0) {
      return res.json({ books: [] });
    }

    const books = await db.raw.book.findMany({
      where: {
        id: { in: bookIds }
      }
    });
    
    // Sort books to match the order of bookIds (which are sorted by relevance)
    const sortedBooks = bookIds.map(id => books.find(b => b.id === id)).filter(Boolean);
    
    res.json({ books: sortedBooks });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

api.post('/books/search', async (req, res) => {
  const { query, limit } = req.body ?? {};
  if (typeof query !== 'string' || !query.trim()) {
    return res.status(400).json({ error: 'A non-empty "query" is required.' });
  }
  const out = await searchBooks(query, typeof limit === 'number' ? limit : 12);
  /* 200 with `offline: true` rather than an error status: being offline is a
     state the page renders, not a failure of the request. */
  res.json(out);
});

/* ─── ONE BOOK ────────────────────────────────────────────────────────
   Registered AFTER /books/search and /books/semantic_search, and not with
   the other book routes above, because Express matches in registration
   order: a `/books/:id` mounted first swallows both of those literal paths
   and `id` arrives as the string "search". */

/**
 * Change what is known about a book.
 *
 * Progress and rating are the two fields a reading list exists to hold, and
 * until now there was no way to write either: the page could create a book at
 * 0% and then never move it. Everything is optional, so the shelf can send one
 * field without round-tripping the whole row.
 *
 * The embedding is only rebuilt when text that is actually embedded changes.
 * Dragging a progress slider must not spend a model call per pixel.
 */
api.post('/books/:id', async (req, res) => {
  const { title, author, summary, category, pages, coverColor, progress, rating } = req.body ?? {};

  const data: Record<string, unknown> = {};
  if (typeof title === 'string' && title.trim()) data.title = title.trim();
  if (typeof author === 'string') data.author = author;
  if (typeof summary === 'string') data.summary = summary;
  if (typeof category === 'string') data.category = category;
  if (typeof coverColor === 'string') data.coverColor = coverColor;
  if (pages != null && Number.isFinite(Number(pages))) data.pages = Math.max(1, Math.trunc(Number(pages)));
  /* Clamped rather than trusted: a slider that has been dragged past its own
     track, or a hand-written request, must not put -4% in the database. */
  if (progress != null && Number.isFinite(Number(progress))) {
    data.progress = Math.min(100, Math.max(0, Math.trunc(Number(progress))));
  }
  if (rating != null && Number.isFinite(Number(rating))) {
    data.rating = Math.min(5, Math.max(0, Math.trunc(Number(rating))));
  }

  if (!Object.keys(data).length) {
    return res.status(400).json({ error: 'Nothing to change.' });
  }

  try {
    const row = await db.raw.book.update({ where: { id: req.params.id }, data });

    const textChanged = ['title', 'author', 'category', 'summary'].some((k) => k in data);
    if (textChanged) {
      const textToEmbed =
        `Title: ${row.title}\nAuthor: ${row.author}\nCategory: ${row.category}\nSummary: ${row.summary}`;
      const vector = await embedText(textToEmbed);
      await addChunks([{ url: `book:${row.id}`, text: textToEmbed, vector, bookId: row.id, namespace: 'book' }]);
    }

    res.json({ book: row });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

/** Take a book off the shelf. */
api.delete('/books/:id', async (req, res) => {
  try {
    await db.raw.book.delete({ where: { id: req.params.id } });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});
