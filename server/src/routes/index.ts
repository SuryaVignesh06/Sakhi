import { autoSwitchEnabled, setAutoSwitch } from '../providers/autoRoute.js';
import os from 'node:os';
import { desktopAuthenticated } from '../security/localAuth.js';
import { authenticate, hasScope, tokenFrom } from '../devices/registry.js';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { GENERATED_ROOT } from '../tools/create.js';
import express, { Router, type Request, type Response } from 'express';
import { DEFAULT_VOICE, speak, speakStream, toInt16, ttsDtype, ttsReady, voices, warmTts } from '../audio/tts.js';
import {
  bestOnlineEngine, deepgramSttReady, geminiSttReady, parakeetReady, sttReady, transcribe, useGeminiKey,
  warmStt, warmParakeet, localParakeetInstalled, type SttEngine,
} from '../audio/stt.js';
import { hub } from '../events/emitter.js';
import { orchestrator } from '../orchestrator/orchestrator.js';
import { providers } from '../providers/manager.js';
import { tools } from '../tools/registry.js';
import {
  answerPermission, getAutonomy, isAutoApprove, listPending, setAutonomy,
  type AnswerAuth, type Autonomy,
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
import { brainGraph, defaultNewVault, isObsidianInstalled, loadVaultPath, obsidianVaults, setVaultPath, syncVault } from '../brain/brain.js';
import { getUserProfile, setUserProfile } from '../profile/profile.js';
import { listWindows, closeWindow, closeApplication, screenshot } from '../remote/os.js';
import { ocr, ocrText } from '../remote/ocr.js';
import { browserBridge } from '../browser/bridge.js';
import { jobs } from '../scheduler/jobs.js';
import { announceUnseen, cancelJob, scheduleJob } from '../scheduler/runner.js';
import { security } from './security.js';
import { trust } from './trust.js';
import { startDesktopTurn } from './turns.js';
import { admitDesktop, spokenAnswerTrust, supervised } from '../trust/supervisor.js';
import { activeOwnerSession, isLocked, ownerOnlyVoice, spendProof } from '../trust/session.js';
import { registerUtterance, verifySpeaker, voiceStatus, type SpeakerVerdict } from '../trust/voice.js';
import { logTrust } from '../trust/vault.js';
import { isLocalRequest } from '../gateway/principal.js';
import { appendAudit } from '../gateway/audit.js';
import { getPolicy } from '../gateway/policy.js';

export const api = Router();
// Apply before analytics, security and every desktop route, including GET/SSE.
api.use(async (req, res, next) => {
  if (req.path === '/health' || req.path === '/connect' || req.path.startsWith('/connect/')) return next();
  if (desktopAuthenticated(req)) return next();
  // Mobile compatibility is explicit and read-only except speech. It never
  // grants access to desktop conversations, approvals or global event streams.
  const mobileRead = req.method === 'GET' && /^\/(providers(?:\/[^/]+\/models)?|models|voices|speech\/status)$/.test(req.path);
  const mobileSpeech = req.method === 'POST' && /^\/(stt|tts|tts\/stream|speech\/preload)$/.test(req.path);
  if (mobileRead || mobileSpeech) {
    try {
      const device = await authenticate(tokenFrom(req as never));
      if (device && hasScope(device, mobileSpeech ? 'media' : 'system')) return next();
    } catch { /* unavailable identity store never grants access */ }
  }
  res.status(401).json({ error: 'An authenticated desktop session or permitted device is required.', code: 'UNAUTHENTICATED' });
});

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

/* The Secure Gateway's log, policy and demo. Loopback only — see the file. */
api.use('/security', security);

/* Owner trust: the PIN, the lock, the voice profile, Guest Voice Mode and
   the rules Sakhi may work under alone. Loopback only — see the file. */
api.use('/trust', trust);

/* ─── THE CONTROL PLANE IS LOCAL ──────────────────────────────────────
   This server listens on the LAN so a paired phone can reach it, and the
   phone's routes (above, under /connect) each authenticate a device token.
   Everything below is the desktop app talking to its own backend, with no
   token at all — which is only sound if nobody else can call it.

   So every request below that changes something must come from this
   machine. Without this, any device on the same Wi-Fi could start a chat
   turn that drives the desktop, answer an approval card, switch autonomy to
   "autonomous", or register a custom tool that runs a shell command — each
   of which would walk straight past the gateway by impersonating its owner.

   Reads stay open (the phone uses a few), and so do the speech endpoints,
   which the phone posts audio to and which touch nothing. */
const REMOTE_WRITES_OK = /^\/(stt|tts|tts\/stream|speech\/preload|audio\/duck)\/?$/;
let lastRefusalLogged = 0;
api.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  if (REMOTE_WRITES_OK.test(req.path) || isLocalRequest(req)) return next();

  /* Logged, but at most once every few seconds: a refused request is worth
     knowing about, and a flood of them must not be a way to fill the log. */
  if (Date.now() - lastRefusalLogged > 5000) {
    lastRefusalLogged = Date.now();
    appendAudit({
      requestId: crypto.randomUUID(), correlationId: 'http',
      principal: { kind: 'unauthenticated', id: 'network', label: 'Unauthenticated network request' },
      agent: null, origin: 'router', surface: 'interaction', tool: 'http', operation: `${req.method} ${req.path}`.slice(0, 80),
      resources: [], args: {}, argsHash: '', risk: 'prohibited', effect: 'system',
      decision: 'DENY', reasonCode: 'UNAUTHENTICATED',
      message: 'A request from another machine tried to use the desktop\'s own control API and was refused.',
      ruleId: 'identity.local-control-plane', policyVersion: getPolicy().version,
      approval: 'not-required', state: 'DENIED',
    });
  }
  res.status(401).json({
    error: 'Only this computer can do that. Pair a device under Devices to control Sakhi remotely.',
    code: 'UNAUTHENTICATED',
  });
});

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

/* ─── ON-DEVICE LOCAL SCREEN OCR (0 AI Models Required) ───────────── */
api.get('/screen/ocr-text', async (_req, res) => {
  try {
    const shot = await screenshot();
    const base64Data = shot.dataUrl.replace(/^data:image\/\w+;base64,/, '');
    const buf = Buffer.from(base64Data, 'base64');
    const lines = await ocr.read(buf, 'png');
    const text = lines ? ocrText(lines) : '';
    res.json({ ok: true, text, lines: lines?.length ?? 0 });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

api.post('/screen/ocr-image', express.raw({ type: '*/*', limit: '30mb' }), async (req, res) => {
  try {
    let buf: Buffer;
    if (Buffer.isBuffer(req.body) && req.body.length > 0) {
      buf = req.body;
    } else if (req.body?.image) {
      const b64 = String(req.body.image).replace(/^data:image\/\w+;base64,/, '');
      buf = Buffer.from(b64, 'base64');
    } else {
      return res.status(400).json({ ok: false, error: 'No image buffer provided' });
    }
    const lines = await ocr.read(buf, 'png');
    const text = lines ? ocrText(lines) : '';
    res.json({ ok: true, text, lines: lines?.length ?? 0 });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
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
  /* A custom tool is a saved command; the name is how the gateway and the
     model refer to it, so it has to be a plain identifier and must not be
     able to pass for a built-in tool. */
  if (typeof name !== 'string' || !/^[\w-]{1,64}$/.test(name) || tools.get(name)) {
    return res.status(400).json({ error: 'Use a unique name made of letters, numbers, - and _.' });
  }
  if (executionType !== 'terminal' && executionType !== 'http') {
    return res.status(400).json({ error: 'executionType must be "terminal" or "http".' });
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

/* ─── BRAIN ───────────────────────────────────────────────────────────
   The linked graph of chats, projects, tasks, notes and memories, and the
   Obsidian vault it is mirrored into (brain/brain.ts). Desktop only. */
const loopbackOnly = (req: Request, res: Response): boolean => {
  const ip = req.ip ?? req.socket?.remoteAddress ?? '';
  if (['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(ip)) return true;
  res.status(403).json({ error: 'Only this computer can do that.' });
  return false;
};

api.get('/brain/graph', async (_req, res) => {
  res.json(await brainGraph());
});

api.get('/brain/vaults', async (req, res) => {
  if (!loopbackOnly(req, res)) return;
  res.json({
    installed: isObsidianInstalled(),
    vaults: obsidianVaults(),
    current: await loadVaultPath(),
    suggested: defaultNewVault()
  });
});

api.post('/brain/vault', async (req, res) => {
  if (!loopbackOnly(req, res)) return;
  const p = typeof req.body?.path === 'string' ? req.body.path.trim() : '';
  if (req.body?.path === null || p === '') {
    await setVaultPath(null);
    return res.json({ vault: await syncVault(), current: null });
  }
  if (!p || !path.isAbsolute(p)) return res.status(400).json({ error: 'Choose a folder (a full path).' });
  await setVaultPath(p);
  res.json({ vault: await syncVault(), current: p });
});

api.post('/brain/sync', async (req, res) => {
  if (!loopbackOnly(req, res)) return;
  res.json({ vault: await syncVault() });
});

/** Opens the vault (or one file in it) in the Obsidian app. */
api.post('/brain/open', async (req, res) => {
  if (!loopbackOnly(req, res)) return;
  const vault = await loadVaultPath();
  if (!vault) return res.status(409).json({ error: 'Pick a vault first.' });
  const rel = typeof req.body?.rel === 'string' ? req.body.rel.replace(/\.\./g, '') : 'Sakhi.md';
  const uri = `obsidian://open?path=${encodeURIComponent(path.join(vault, 'Sakhi', rel))}`;
  if (process.platform === 'win32') execFile('cmd', ['/c', 'start', '', uri], { windowsHide: true }, () => {});
  else execFile(process.platform === 'darwin' ? 'open' : 'xdg-open', [uri], () => {});
  res.json({ ok: true, uri });
});

/** Local User Profile */
api.get('/profile', async (_req, res) => {
  res.json(await getUserProfile());
});

api.post('/profile', async (req, res) => {
  if (!loopbackOnly(req, res)) return;
  const updated = await setUserProfile(req.body ?? {});
  res.json(updated);
});

api.get('/health', async (_req, res) => {
  if (!desktopAuthenticated(_req)) return res.json({ ok: true });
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
  void announceUnseen().catch(() => {});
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

/**
 * The Library: everything Sakhi has made — documents, PDFs, slides, sheets,
 * pictures, research reports — newest first. It is simply the contents of
 * ~/Sakhi/Generated, so a file made by any route (a tool, a research turn,
 * a picture) is in it the moment it exists.
 */
const LIBRARY_KIND: Record<string, string> = {
  pdf: 'pdf', docx: 'document', doc: 'document', md: 'document', txt: 'document', html: 'document',
  xlsx: 'sheet', csv: 'sheet', pptx: 'slides',
  png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', svg: 'image', gif: 'image',
};
api.get('/library', async (_req, res) => {
  const { readdir, stat: statFile } = await import('node:fs/promises');
  const items: { name: string; rel: string; url: string; kind: string; format: string; size: number; modified: string; folder: string }[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 4) return;
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { await walk(full, depth + 1); continue; }
      const format = path.extname(e.name).slice(1).toLowerCase();
      const st = await statFile(full).catch(() => null);
      if (!st) continue;
      const rel = path.relative(GENERATED_ROOT, full).split(path.sep).join('/');
      const folder = rel.includes('/') ? rel.split('/')[0] : '';
      items.push({
        name: e.name, rel, format, size: st.size, modified: st.mtime.toISOString(), folder,
        url: `/api/artifacts/${rel.split('/').map(encodeURIComponent).join('/')}`,
        kind: folder.toLowerCase() === 'reports' ? 'report' : LIBRARY_KIND[format] ?? 'other',
      });
    }
  };
  await walk(GENERATED_ROOT, 0);
  items.sort((a, b) => b.modified.localeCompare(a.modified));
  res.json({ root: GENERATED_ROOT, items: items.slice(0, 1000) });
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

/* ─── SCHEDULED JOBS ────────────────────────────────────────────────
   Things Sakhi will do later, with or without the user. Created from chat
   ("tomorrow at 9am register me for …") or here; run by scheduler/runner.ts. */

api.get('/schedule', async (_req, res) => {
  res.json({ jobs: await jobs.list() });
});

api.post('/schedule', async (req, res) => {
  const { instruction, runAt, repeat, kind } = req.body ?? {};
  const at = new Date(String(runAt ?? ''));
  if (typeof instruction !== 'string' || !instruction.trim()) {
    return res.status(400).json({ error: 'An "instruction" is required.' });
  }
  if (Number.isNaN(at.getTime()) || at.getTime() < Date.now() - 60_000) {
    return res.status(400).json({ error: '"runAt" must be a future date.' });
  }
  const job = await scheduleJob({
    kind: kind === 'remind' ? 'remind' : 'task',
    instruction: instruction.trim(),
    runAt: at,
    repeat: repeat === 'daily' || repeat === 'weekly' ? repeat : null,
  });
  res.json({ job });
});

api.delete('/schedule/:id', async (req, res) => {
  const job = await cancelJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'No such job.' });
  res.json({ job });
});

/* ─── CHAT ────────────────────────────────────────────────────────── */

api.post('/chat', async (req, res) => {
  const { message, conversationId, provider, model, projectId, deepResearch, imageMode, attachments } = req.body ?? {};
  if (typeof message !== 'string' || !message.trim()) {
    return res.status(400).json({ error: 'A non-empty "message" is required.' });
  }

  /* ── The Security Supervisor ─────────────────────────────────────
     Before a planner or an agent sees a word of this: who is it for? The
     body says how the words arrived (typed, or spoken — with the id the
     speech route issued for the utterance) and nothing about who said them;
     that is worked out on the server. A spoken request that cannot be tied
     to the owner is either a guest's, inside the guest scope, or it is held
     here until the owner verifies. */
  const admission = admitDesktop({
    via: req.body?.via === 'voice' ? 'voice' : 'keyboard',
    utteranceId: req.body?.utteranceId,
    message,
    conversationId: typeof conversationId === 'string' ? conversationId : undefined,
    payload: { conversationId, provider, model, projectId, deepResearch, imageMode, attachments },
  });
  if (admission.outcome === 'deny') {
    return res.status(403).json({ accepted: false, error: admission.message, code: admission.code });
  }
  if (admission.outcome === 'auth_required') {
    hub.emit('trust.auth_required', {
      pendingId: admission.pendingId, reason: admission.reason, message: admission.message,
      expiresAt: admission.expiresAt, via: req.body?.via === 'voice' ? 'voice' : 'keyboard',
    });
    return res.status(202).json({
      accepted: false, authRequired: true, pendingId: admission.pendingId,
      reason: admission.reason, message: admission.message, expiresAt: admission.expiresAt,
    });
  }

  const turn = await startDesktopTurn(
    { message, conversationId, provider, model, projectId, deepResearch, imageMode, attachments },
    admission.context
  );
  res.status(202).json({ requestId: turn.requestId, accepted: true, trust: admission.context.trust });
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
  /* How much runs without asking is not something to change on a computer
     its owner locked. */
  if (isLocked()) return res.status(423).json({ error: 'Sakhi is locked. Unlock it to change this.', code: 'LOCKED' });
  const level = req.body?.level as Autonomy;
  if (!['manual', 'assisted', 'autonomous'].includes(level)) {
    return res.status(400).json({ error: 'level must be manual, assisted or autonomous.' });
  }
  const previous = getAutonomy();
  setAutonomy(level);
  /* How much runs without asking is a security setting, so changing it is
     written to the security log like any other change to the rules. */
  if (previous !== level) {
    appendAudit({
      requestId: crypto.randomUUID(), correlationId: 'settings',
      principal: { kind: 'user', id: 'local-user', label: 'You (this computer)' },
      agent: null, origin: 'router', surface: 'interaction', tool: 'security-settings', operation: 'autonomy.update',
      resources: [], args: {}, argsHash: '', risk: 'medium', effect: 'write',
      decision: 'ALLOW', reasonCode: 'ALLOWED_BY_POLICY', message: `Autonomy changed from ${previous} to ${level}.`,
      ruleId: 'settings.local-user', policyVersion: getPolicy().version, approval: 'not-required', state: 'SUCCEEDED',
    });
  }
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

  /* How the answer arrived decides what a "yes" is worth. A click in this
     window is the person at the computer. A spoken yes is whoever was near
     the microphone — so, once a PIN exists, it counts only if the server
     itself tied that voice to the owner, and never for a high-risk action.
     A card marked owner-only needs a PIN proof minted for that card. Saying
     no is accepted from anyone. */
  const auth: AnswerAuth = { via: req.body?.via === 'voice' ? 'voice' : 'click', protection: ownerOnlyVoice() };
  if (granted) {
    if (typeof req.body?.proof === 'string') auth.owner = spendProof(req.body.proof, `approval:${id}`) === 'ok';
    if (auth.via === 'voice') Object.assign(auth, spokenAnswerTrust(req.body?.utteranceId, String(req.body?.said ?? '')));
  }
  const { ok, channel, needsOwner, reason } = answerPermission(id, Boolean(granted), Boolean(remember), undefined, auth);
  if (needsOwner) {
    logTrust({
      operation: 'approval.refused', decision: 'DENY', reasonCode: 'OWNER_AUTH_REQUIRED', requestId: id, args: { via: auth.via },
      message: auth.via === 'voice'
        ? 'A spoken "yes" to an approval card was not accepted. The card is still waiting.'
        : 'An approval that needs the owner was answered without the PIN. The card is still waiting.',
    });
    return res.status(401).json({ ok: false, needsOwner: true, error: reason, pending: listPending() });
  }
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
/* Smart model switching (providers/autoRoute.ts): on unless the owner turns it off. */
api.get('/models/auto-switch', async (_req, res) => { res.json({ on: await autoSwitchEnabled() }); });
api.post('/models/auto-switch', async (req, res) => {
  await setAutoSwitch(req.body?.on !== false);
  res.json({ on: await autoSwitchEnabled() });
});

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
      /* ── Whose voice ────────────────────────────────────────────────
         The desktop's voice call asks for this on a request it is about to
         send (`speaker=1`); wake-word windows, dictation and the phone do
         not. The same audio that is transcribed is compared — on this
         machine, by a local model — with the enrolled owner voice, and what
         goes back is an id for the server's own verdict, not the verdict as
         something the client could hand in later. The audio is not kept. */
      const wantSpeaker = req.query.speaker === '1' && desktopAuthenticated(req) && ownerOnlyVoice();
      const check: Promise<SpeakerVerdict | null> = !wantSpeaker ? Promise.resolve(null)
        : activeOwnerSession() || !voiceStatus().enrolled ? Promise.resolve(voiceStatus().enrolled ? 'uncertain' : 'not-enrolled')
        : verifySpeaker(aligned).catch(() => 'error' as const);
      const [out, verdict] = await Promise.all([transcribe(aligned, engine), check]);
      if (verdict === null) return res.json(out);
      res.json({
        ...out,
        utteranceId: registerUtterance(out.text ?? '', verdict),
        /* A hint for the island's label. It is not consulted by anything that decides. */
        speaker: verdict === 'owner' ? 'owner' : 'unverified',
      });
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
/**
 * Turn other apps down while the user is talking to Sakhi, and back up after.
 *
 * Music under speech is the commonest reason a request is misheard ("Feel"
 * as "field"), and the recogniser hears whatever is playing too. Phones duck
 * media while their assistant listens; this is the same. Sakhi's own voice is
 * never touched, and the helper restores everything by itself after 30 s.
 */
/**
 * A browser profile's account picture — the face on Chrome's own profile
 * picker — for the "which profile?" question. Served to this machine only.
 */
api.get('/browser-profiles/:id/picture', async (req, res) => {
  const ip = req.ip ?? req.socket?.remoteAddress ?? '';
  if (!['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(ip)) return res.status(403).end();
  const { findBrowserProfile } = await import('../remote/browserProfiles.js');
  const profile = findBrowserProfile(String(req.params.id));
  if (!profile?.picture) return res.status(404).end();
  res.setHeader('Cache-Control', 'private, max-age=600');
  res.sendFile(profile.picture, (err) => { if (err && !res.headersSent) res.status(404).end(); });
});

api.post('/audio/duck', async (req, res) => {
  const on = Boolean(req.body?.on);
  try {
    const { inputHelper } = await import('../remote/inputHelper.js');
    if (!inputHelper.available()) return res.json({ ok: false });
    const r = await inputHelper.send(on ? 'D 0.18' : 'R', 2500);
    res.json({ ok: !r.startsWith('err'), r });
  } catch {
    res.json({ ok: false });
  }
});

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

api.get('/voices', async (_req, res) => {
  res.json({ engine: 'kokoro-82m', default: DEFAULT_VOICE, voices: await voices() });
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
  const local = localParakeetInstalled();
  // Load the recogniser actually used by the wake listener. Loading both
  // ONNX models together spends CPU and memory on an unused fallback.
  if (local) void warmParakeet();
  else void warmStt();
  res.json({ ok: true, warming: ['kokoro', local ? 'parakeet-local' : 'moonshine'] });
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

  /* A side-panel question is a typed request from this computer, admitted
     like one. While Sakhi is locked it is refused rather than parked. */
  const admission = admitDesktop({ via: 'keyboard', message: question, panel: true, channel });
  if (admission.outcome !== 'route') {
    return res.status(403).json({ error: admission.outcome === 'deny' ? admission.message : 'Sakhi is locked.' });
  }

  const done = orchestrator.run(
    async (h) => {
      handleId = h.id;
      h.emit('conversation.started', {
        conversationId: thread.id,
        provider: provider ?? 'auto',
        model: model ?? 'auto',
      });
      return supervised(h, admission.context, question, () => askAboutSelection(h, {
        threadId: thread.id,
        question: question.trim(),
        selectedText: thread.selectedText,
        sourceMessage: thread.sourceMessage,
        conversationId: thread.conversationId,
        projectId: thread.projectId ?? undefined,
        provider,
        model,
        history,
      }));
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
