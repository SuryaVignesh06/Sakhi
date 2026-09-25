import crypto from 'node:crypto';
import { Router, type Response } from 'express';
import { db } from '../db/client.js';
import {
  claimCode, collect, confirm, cancelSession, openSession, readSession,
  PairingError, setPairingUiPort,
} from '../devices/pairing.js';
import {
  attachDevice, hasScope, hostAsDevice, isLoopback, listDevices, requireDevice,
  revokeDevice, setPermissions, tokenFrom, authenticate,
  type DeviceRequest,
} from '../devices/registry.js';
import { powerStatus } from '../remote/power/index.js';
import {
  unlock as unlockMachine, unlockAvailable, helperPresent,
  UnlockUnsupported, UnlockNeedsHelper, UnlockRejected, type UnlockMethod,
} from '../remote/power/unlock.js';
import { listBrowserProfiles } from '../remote/browserProfiles.js';
import { listWindows } from '../remote/os.js';
import { systemInfo } from '../remote/sysinfo.js';
import { SCOPES, SCOPE_LABELS, isScope } from '../devices/permissions.js';
import { deviceBus } from '../remote/bus.js';
import { hostDevice, lanAddresses, WORKSPACE_ID } from '../workspace/identity.js';
import { events, notes, projects, snapshot, tasks, Conflict } from '../workspace/store.js';
import { head, since as syncSince } from '../sync/log.js';
import { audit, readAudit } from '../workspace/audit.js';
import {
  answerAction, cancelAction, confirmAction, enqueue, getActionView, listActionsFor,
  pendingCount, ActionRejected,
} from '../remote/queue.js';
import { listActions } from '../remote/registry.js';
import { runCommand } from '../intents/command.js';
import express from 'express';
import * as files from '../remote/files.js';
import {
  screenAgent, moveMouse, clickMouse, wheelMouse, pressCombo, typeText as agentType, vkFor,
} from '../remote/agent.js';
import * as media from '../remote/media.js';
import {
  getFrame as getPhoneFrame, getStatus as getPhoneStatus, putFrame as putPhoneFrame,
  putStatus as putPhoneStatus, sanitiseInput as sanitisePhoneInput,
} from '../remote/deviceScreen.js';
import { smartAppControlOn } from '../remote/capture.js';

/**
 * Sakhi Connect — the cross-device API.
 *
 * Kept out of routes/index.ts, which is already a thousand lines and is about
 * one device talking to its own backend. Everything here is about several
 * devices sharing one workspace.
 *
 * Authentication: a phone sends `Authorization: Bearer <token>`; the desktop
 * shell sends nothing and is recognised as the host because it is on loopback.
 * See devices/registry.ts for why that is not a hole.
 */

export const connect = Router();

setPairingUiPort(Number(process.env.VITE_PORT ?? 5173));

/* ─── PAIRING ─────────────────────────────────────────────────────── */

/**
 * Desktop opens a pairing window.
 *
 * Loopback only. A phone on the LAN must not be able to conjure a pairing code
 * out of the desktop and then read it back — the code is shown on the screen
 * the user is sitting in front of, and that is the second factor.
 */
connect.post('/pair/session', async (req, res) => {
  if (!isLoopback(req)) return res.status(403).json({ error: 'Pairing starts on the desktop.' });
  try {
    res.json({ session: await openSession() });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

connect.get('/pair/session/:id', async (req, res) => {
  const session = await readSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'That pairing session no longer exists.' });
  res.json({ session });
});

connect.delete('/pair/session/:id', async (req, res) => {
  await cancelSession(req.params.id);
  res.json({ ok: true });
});

/** Phone enters or scans the code. Grants nothing on its own. */
connect.post('/pair/claim', async (req, res) => {
  const { code, name, kind, platform } = req.body ?? {};
  if (typeof code !== 'string') return res.status(400).json({ error: 'A code is required.' });
  try {
    const session = await claimCode(code, {
      name: String(name || 'A phone').slice(0, 60),
      kind: kind === 'tablet' ? 'tablet' : 'mobile',
      platform: String(platform || 'unknown').slice(0, 60),
    });
    res.json({ session, desktop: { name: (await hostAsDevice()).name, platform: (await hostAsDevice()).platform } });
  } catch (e) {
    if (e instanceof PairingError) return res.status(400).json({ error: e.message, code: e.code });
    res.status(500).json({ error: (e as Error).message });
  }
});

/**
 * Either side says yes.
 *
 * The host side is loopback-gated for the same reason the session is: the
 * desktop's consent must come from the desktop.
 */
connect.post('/pair/confirm', async (req, res) => {
  const { sessionId, side } = req.body ?? {};
  if (typeof sessionId !== 'string' || (side !== 'host' && side !== 'client')) {
    return res.status(400).json({ error: 'sessionId and side are required.' });
  }
  if (side === 'host' && !isLoopback(req)) {
    return res.status(403).json({ error: 'Only the desktop can confirm on its own behalf.' });
  }
  /* Grants ride along with the host's yes only. The phone's confirm carries
     none, whatever it sends — a device cannot widen its own scopes here any
     more than it can via /devices/:id/permissions. */
  let grants: Record<string, boolean> | undefined;
  if (side === 'host' && req.body?.grants && typeof req.body.grants === 'object') {
    grants = {};
    for (const [k, v] of Object.entries(req.body.grants as Record<string, unknown>)) {
      if (isScope(k) && typeof v === 'boolean') grants[k] = v;
    }
  }
  try {
    res.json({ session: await confirm(sessionId, side, grants) });
  } catch (e) {
    if (e instanceof PairingError) return res.status(400).json({ error: e.message, code: e.code });
    res.status(500).json({ error: (e as Error).message });
  }
});

/** Phone collects its token. Single use. */
connect.post('/pair/collect', async (req, res) => {
  const { sessionId } = req.body ?? {};
  if (typeof sessionId !== 'string') return res.status(400).json({ error: 'sessionId is required.' });
  const result = await collect(sessionId);
  if (!result) return res.status(409).json({ error: 'There is no token to collect — confirm on both devices first.' });

  const device = await db.raw.device.findUnique({ where: { id: result.deviceId } });
  const host = await hostAsDevice();
  res.json({
    token: result.token,
    device: device ? { id: device.id, name: device.name, kind: device.kind, platform: device.platform } : null,
    desktop: { id: await hostDevice(), name: host.name, platform: host.platform },
    workspaceId: WORKSPACE_ID,
  });
  void broadcastPresence();
});

/* ─── DEVICES ─────────────────────────────────────────────────────── */

connect.get('/devices', attachDevice, async (req: DeviceRequest, res) => {
  const host = await hostDevice();
  const devices = (await listDevices()).map((d) => ({
    ...d,
    online: d.id === host || deviceBus.isOnline(d.id),
    isSelf: d.id === req.device?.id,
  }));
  res.json({ devices, scopes: SCOPES.map((s) => ({ id: s, label: SCOPE_LABELS[s] })) });
});

connect.post('/devices/:id/permissions', requireDevice, async (req: DeviceRequest, res) => {
  /* Only the desktop changes permissions. A phone that could widen its own
     grants would make the whole permission model decorative. */
  if (req.device?.kind !== 'desktop') {
    return res.status(403).json({ error: 'Permissions are changed on the desktop.' });
  }
  const patch: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(req.body ?? {})) {
    if (isScope(k) && typeof v === 'boolean') patch[k] = v;
  }
  const grants = await setPermissions(req.params.id, patch);
  if (!grants) return res.status(404).json({ error: 'No such device.' });

  const target = await db.raw.device.findUnique({ where: { id: req.params.id } });
  await audit({
    deviceId: req.params.id, deviceName: target?.name, kind: 'permission',
    summary: `Permissions changed for ${target?.name ?? 'a device'}`,
    detail: Object.entries(patch).map(([k, v]) => `${k}: ${v ? 'on' : 'off'}`).join(', '),
  });
  void broadcastPresence();
  res.json({ permissions: grants });
});

connect.delete('/devices/:id', requireDevice, async (req: DeviceRequest, res) => {
  if (req.device?.kind !== 'desktop' && req.device?.id !== req.params.id) {
    return res.status(403).json({ error: 'A device can only disconnect itself.' });
  }
  const target = await db.raw.device.findUnique({ where: { id: req.params.id } });
  const ok = await revokeDevice(req.params.id);
  if (!ok) return res.status(400).json({ error: 'That device cannot be disconnected.' });
  await audit({
    deviceId: req.params.id, deviceName: target?.name, kind: 'device',
    summary: `${target?.name ?? 'A device'} was disconnected`,
  });
  void broadcastPresence();
  res.json({ ok: true });
});

/* ─── MOBILE DEVICE REMOTE CONTROL & APP LOCK ─────────────────────── */

function hashPasskey(pin: string): string {
  return crypto.createHash('sha256').update(`sakhi-salt:${pin.trim()}`).digest('hex');
}

async function getDeviceLockInfo(deviceId: string) {
  const lockJson = await db.getSetting(`mobile:lock:${deviceId}`);
  const passkeyHash = (await db.getSetting(`mobile:passkey:${deviceId}`)) || (await db.getSetting('mobile:passkey:global'));
  let lockData: { locked: boolean; lockedAt: string | null; lockedBy: string | null } = {
    locked: false,
    lockedAt: null,
    lockedBy: null,
  };
  if (lockJson) {
    try {
      const parsed = JSON.parse(lockJson);
      lockData = { ...lockData, ...parsed };
    } catch {}
  }
  return {
    locked: Boolean(lockData.locked),
    hasPasskey: Boolean(passkeyHash),
    lockedAt: lockData.lockedAt,
    lockedBy: lockData.lockedBy,
  };
}

/** Read current lock status and whether a passkey has been set. */
connect.get('/devices/:id/lock-status', requireDevice, async (req: DeviceRequest, res) => {
  const status = await getDeviceLockInfo(req.params.id);
  res.json(status);
});

/** Lock the mobile app from laptop or mobile. */
connect.post('/devices/:id/lock', requireDevice, async (req: DeviceRequest, res) => {
  const targetId = req.params.id;
  const target = await db.raw.device.findUnique({ where: { id: targetId } });
  if (!target) return res.status(404).json({ error: 'Device not found.' });

  const { passkey } = req.body ?? {};
  if (typeof passkey === 'string' && passkey.trim().length >= 4) {
    await db.setSetting(`mobile:passkey:${targetId}`, hashPasskey(passkey));
  }

  const now = new Date().toISOString();
  await db.setSetting(`mobile:lock:${targetId}`, JSON.stringify({
    locked: true,
    lockedAt: now,
    lockedBy: isLoopback(req) ? 'laptop' : (req.device?.name ?? 'device'),
  }));

  deviceBus.broadcast({
    type: 'device.control',
    deviceId: targetId,
    command: 'lock',
    payload: { locked: true, lockedAt: now },
  });

  void audit({
    ...actorOf(req),
    kind: 'device',
    summary: `Locked ${target.name} with passkey protection`,
    detail: 'Mobile app locked remotely from laptop. Requires passkey to unlock.',
  });

  res.json({ ok: true, locked: true });
});

/** Unlock the mobile app with passkey verification. */
connect.post('/devices/:id/unlock', requireDevice, async (req: DeviceRequest, res) => {
  const targetId = req.params.id;
  const target = await db.raw.device.findUnique({ where: { id: targetId } });
  if (!target) return res.status(404).json({ error: 'Device not found.' });

  const passkeyHash = (await db.getSetting(`mobile:passkey:${targetId}`)) || (await db.getSetting('mobile:passkey:global'));
  const { passkey } = req.body ?? {};

  // If a passkey is configured and this request is not from the loopback host
  if (passkeyHash && !isLoopback(req)) {
    if (!passkey || typeof passkey !== 'string' || hashPasskey(passkey) !== passkeyHash) {
      return res.status(401).json({ error: 'Incorrect passkey. Access denied.' });
    }
  }

  await db.setSetting(`mobile:lock:${targetId}`, JSON.stringify({ locked: false }));

  deviceBus.broadcast({
    type: 'device.control',
    deviceId: targetId,
    command: 'unlock',
    payload: { locked: false },
  });

  void audit({
    ...actorOf(req),
    kind: 'device',
    summary: `Unlocked ${target.name}`,
    detail: isLoopback(req) ? 'Unlocked from laptop' : 'Unlocked with passkey',
  });

  res.json({ ok: true, locked: false });
});

/** Set or update the device passkey. */
connect.post('/devices/:id/passkey', requireDevice, async (req: DeviceRequest, res) => {
  const targetId = req.params.id;
  const { passkey, currentPasskey } = req.body ?? {};
  if (typeof passkey !== 'string' || passkey.trim().length < 4) {
    return res.status(400).json({ error: 'Passkey must be at least 4 characters or digits.' });
  }

  const existingHash = (await db.getSetting(`mobile:passkey:${targetId}`)) || (await db.getSetting('mobile:passkey:global'));
  if (existingHash && !isLoopback(req)) {
    if (!currentPasskey || hashPasskey(currentPasskey) !== existingHash) {
      return res.status(401).json({ error: 'Current passkey is incorrect.' });
    }
  }

  const hashed = hashPasskey(passkey);
  await db.setSetting(`mobile:passkey:${targetId}`, hashed);
  await db.setSetting('mobile:passkey:global', hashed);

  void audit({
    ...actorOf(req),
    kind: 'device',
    summary: `Updated passkey for mobile devices`,
  });

  res.json({ ok: true, hasPasskey: true });
});

/** General mobile control: ping/ring phone, alert notification banner, clipboard text. */
connect.post('/devices/:id/control', requireDevice, async (req: DeviceRequest, res) => {
  const targetId = req.params.id;
  const { command, payload } = req.body ?? {};
  if (!command || typeof command !== 'string') {
    return res.status(400).json({ error: 'A command is required.' });
  }

  deviceBus.broadcast({
    type: 'device.control',
    deviceId: targetId,
    command: command as any,
    payload,
  });

  if (command === 'ring') {
    void audit({ ...actorOf(req), kind: 'device', summary: `Ringing mobile device` });
  } else if (command === 'alert') {
    void audit({ ...actorOf(req), kind: 'device', summary: `Sent alert message to mobile: ${payload?.message ?? ''}` });
  }

  res.json({ ok: true });
});

/** A phone checks whether its token still works — cheap, and the only honest
    way for it to discover it has been revoked. */
connect.get('/devices/me', async (req, res) => {
  const device = await authenticate(tokenFrom(req as never));
  if (!device) return res.status(401).json({ error: 'Not paired.' });
  const host = await hostAsDevice();
  res.json({
    device,
    desktop: { id: await hostDevice(), name: host.name, platform: host.platform, online: true },
    addresses: lanAddresses(),
  });
});

/* ─── LIVE CHANNEL ────────────────────────────────────────────────── */

/**
 * The device event stream (SSE).
 *
 * A phone browser that has been backgrounded reconnects far more reliably over
 * SSE than over a WebSocket the OS quietly killed, so this is the default path
 * for mobile; the socket at /device-events is there for the desktop.
 */
connect.get('/stream', async (req, res: Response) => {
  const token = tokenFrom(req);
  const device = token ? await authenticate(token) : (isLoopback(req) ? await hostAsDevice() : null);
  if (!device) return res.status(401).json({ error: 'A device token is required.' });

  const id = deviceBus.addSse(res, device.id);
  deviceBus.sendTo(id, { type: 'hello', deviceId: device.id, seq: await head() });
  void broadcastPresence();
});

/* ─── SYNC ────────────────────────────────────────────────────────── */

/** Everything, for a device that has just paired or has been away too long. */
connect.get('/workspace', requireDevice, async (_req, res) => {
  res.json(await snapshot());
});

/** Incremental catch-up. This is the path used almost every time. */
connect.get('/sync', requireDevice, async (req, res) => {
  const cursor = Number(req.query.since ?? 0);
  const from = Number.isFinite(cursor) && cursor > 0 ? cursor : 0;
  const records = await syncSince(from);
  res.json({ records, head: await head() });
});

/* ─── WORKSPACE WRITES ────────────────────────────────────────────── */

function actorOf(req: DeviceRequest) {
  return { deviceId: req.device?.id ?? null, deviceName: req.device?.name ?? null };
}

function handleWriteError(e: unknown, res: Response) {
  if (e instanceof Conflict) {
    /* 409 with both sides. The client shows the conflict UI rather than
       picking a winner — see section 34 of the brief, and the general rule
       that newer data must never be destroyed silently. */
    return res.status(409).json({ error: e.message, current: e.current, attempted: e.attempted });
  }
  res.status(400).json({ error: (e as Error).message });
}

connect.get('/projects', requireDevice, async (_req, res) => {
  res.json({ projects: await projects.list() });
});

connect.post('/projects', requireDevice, async (req: DeviceRequest, res) => {
  try {
    const { name, description, instructions, rootPath } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim()) return res.status(400).json({ error: 'A name is required.' });
    res.json({ project: await projects.create({ name, description, instructions, rootPath }, actorOf(req)) });
  } catch (e) { handleWriteError(e, res); }
});

connect.patch('/projects/:id', requireDevice, async (req: DeviceRequest, res) => {
  try {
    res.json({ project: await projects.update(req.params.id, req.body ?? {}, actorOf(req)) });
  } catch (e) { handleWriteError(e, res); }
});

connect.delete('/projects/:id', requireDevice, async (req: DeviceRequest, res) => {
  try {
    await projects.remove(req.params.id, actorOf(req));
    res.json({ ok: true });
  } catch (e) { handleWriteError(e, res); }
});

connect.get('/projects/:id/contents', requireDevice, async (req, res) => {
  res.json(await projects.contents(req.params.id));
});

connect.get('/tasks', requireDevice, async (req, res) => {
  const status = req.query.status === 'done' ? 'done' : req.query.status === 'open' ? 'open' : undefined;
  res.json({
    tasks: await tasks.list({
      status,
      projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined,
    }),
  });
});

connect.get('/tasks/today', requireDevice, async (_req, res) => {
  res.json(await tasks.today());
});

connect.post('/tasks', requireDevice, async (req: DeviceRequest, res) => {
  try {
    const { title } = req.body ?? {};
    if (typeof title !== 'string' || !title.trim()) return res.status(400).json({ error: 'A title is required.' });
    res.json({ task: await tasks.create(req.body, actorOf(req)) });
  } catch (e) { handleWriteError(e, res); }
});

connect.patch('/tasks/:id', requireDevice, async (req: DeviceRequest, res) => {
  try {
    res.json({ task: await tasks.update(req.params.id, req.body ?? {}, actorOf(req)) });
  } catch (e) { handleWriteError(e, res); }
});

connect.delete('/tasks/:id', requireDevice, async (req: DeviceRequest, res) => {
  try {
    await tasks.remove(req.params.id, actorOf(req));
    res.json({ ok: true });
  } catch (e) { handleWriteError(e, res); }
});

connect.get('/notes', requireDevice, async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  res.json({
    notes: q
      ? await notes.search(q)
      : await notes.list({ projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined }),
  });
});

connect.post('/notes', requireDevice, async (req: DeviceRequest, res) => {
  try {
    const { content } = req.body ?? {};
    if (typeof content !== 'string' || !content.trim()) return res.status(400).json({ error: 'A note needs content.' });
    res.json({ note: await notes.create(req.body, actorOf(req)) });
  } catch (e) { handleWriteError(e, res); }
});

connect.patch('/notes/:id', requireDevice, async (req: DeviceRequest, res) => {
  try {
    res.json({ note: await notes.update(req.params.id, req.body ?? {}, actorOf(req)) });
  } catch (e) { handleWriteError(e, res); }
});

connect.delete('/notes/:id', requireDevice, async (req: DeviceRequest, res) => {
  try {
    await notes.remove(req.params.id, actorOf(req));
    res.json({ ok: true });
  } catch (e) { handleWriteError(e, res); }
});

connect.get('/events', requireDevice, async (req, res) => {
  const from = typeof req.query.from === 'string' ? new Date(req.query.from) : undefined;
  const to = typeof req.query.to === 'string' ? new Date(req.query.to) : undefined;
  res.json({ events: await events.list({ from, to }) });
});

connect.post('/events', requireDevice, async (req: DeviceRequest, res) => {
  try {
    const { title, startsAt } = req.body ?? {};
    if (!title || !startsAt) return res.status(400).json({ error: 'A title and a start time are required.' });
    res.json({ event: await events.create(req.body, actorOf(req)) });
  } catch (e) { handleWriteError(e, res); }
});

connect.patch('/events/:id', requireDevice, async (req: DeviceRequest, res) => {
  try {
    res.json({ event: await events.update(req.params.id, req.body ?? {}, actorOf(req)) });
  } catch (e) { handleWriteError(e, res); }
});

connect.delete('/events/:id', requireDevice, async (req: DeviceRequest, res) => {
  try {
    await events.remove(req.params.id, actorOf(req));
    res.json({ ok: true });
  } catch (e) { handleWriteError(e, res); }
});

/* ─── COMMANDS ────────────────────────────────────────────────────── */

/**
 * The command endpoint. Natural language in, work done.
 *
 * Returns `conversational: true` when the request was not an instruction — the
 * client then sends it down the ordinary chat pipeline, which already knows
 * how to reason, use tools and stream.
 */
connect.post('/command', requireDevice, async (req: DeviceRequest, res) => {
  const { message, conversationId, projectId, provider, model } = req.body ?? {};
  if (typeof message !== 'string' || !message.trim()) {
    return res.status(400).json({ error: 'A non-empty message is required.' });
  }
  try {
    const result = await runCommand(
      { message, conversationId, projectId, provider, model },
      actorOf(req)
    );
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

/* ─── REMOTE ACTIONS ──────────────────────────────────────────────── */

connect.get('/actions/catalogue', requireDevice, (_req, res) => {
  res.json({ actions: listActions() });
});

connect.get('/actions', requireDevice, async (req, res) => {
  const limit = Number(req.query.limit ?? 30);
  res.json({
    actions: await listActionsFor({ limit: Number.isFinite(limit) ? limit : 30 }),
    pending: await pendingCount(),
  });
});

connect.post('/actions', requireDevice, async (req: DeviceRequest, res) => {
  const { action, params, conversationId, confirmed } = req.body ?? {};
  if (typeof action !== 'string') return res.status(400).json({ error: 'An action name is required.' });
  try {
    const view = await enqueue({
      action,
      params: (params && typeof params === 'object' ? params : {}) as Record<string, unknown>,
      originDeviceId: req.device?.id ?? null,
      originDeviceName: req.device?.name ?? null,
      conversationId: typeof conversationId === 'string' ? conversationId : null,
      confirmed: Boolean(confirmed),
    });
    res.status(202).json({ action: view });
  } catch (e) {
    if (e instanceof ActionRejected) return res.status(e.reason === 'permission' ? 403 : 400).json({ error: e.message });
    res.status(500).json({ error: (e as Error).message });
  }
});

connect.get('/actions/:id', requireDevice, async (req, res) => {
  const view = await getActionView(req.params.id);
  if (!view) return res.status(404).json({ error: 'No such action.' });
  res.json({ action: view });
});

connect.post('/actions/:id/confirm', requireDevice, async (req, res) => {
  const granted = req.body?.granted !== false;
  const view = await confirmAction(req.params.id, granted);
  if (!view) return res.status(409).json({ error: 'That action is not waiting for confirmation.' });
  res.json({ action: view });
});

/** Answers a question an action stopped on (state waiting_for_input). */
connect.post('/actions/:id/answer', requireDevice, async (req, res) => {
  const value = typeof req.body?.value === 'string' ? req.body.value : '';
  if (!value) return res.status(400).json({ error: 'An answer is required.' });
  const view = await answerAction(req.params.id, value);
  if (!view) return res.status(409).json({ error: 'That action is not waiting for an answer, or that is not one of its choices.' });
  res.json({ action: view });
});

/**
 * The user's real browsers and their profiles, for the phone to show when an
 * action asks "which profile?" and for a command that names one up front.
 */
connect.get('/browser/profiles', requireDevice, (_req, res) => {
  res.json({ profiles: listBrowserProfiles() });
});

/**
 * What is open on the desktop right now — one row per window, with its app and
 * title. Read directly (not through the action queue) so the phone's "open
 * apps" panel can refresh cheaply. Behind the `apps` scope, the same one that
 * governs launching and closing applications.
 */
connect.get('/windows', requireDevice, async (req: DeviceRequest, res) => {
  if (!hasScope(req.device, 'apps')) {
    return res.status(403).json({ error: 'This device cannot see open windows.', code: 'scope_apps' });
  }
  res.json({ windows: await listWindows() });
});

connect.post('/actions/:id/cancel', requireDevice, async (req, res) => {
  res.json({ cancelled: await cancelAction(req.params.id) });
});

/* ─── SYSTEM STATUS ───────────────────────────────────────────────── */

/**
 * Everything the phone's device card shows, in one request.
 *
 * One endpoint rather than three, because the card is one thing: a dashboard
 * that polls separately renders a machine whose CPU was read at one instant,
 * whose battery was read at another, and whose capabilities may already have
 * changed between them.
 *
 * Both halves are permissioned separately, and a device that lacks a scope
 * gets `null` for that half with a reason — not a 403 for the whole request.
 * The card degrades to what this device is allowed to see, which is the point
 * of having scopes at all.
 */
connect.get('/system', requireDevice, async (req: DeviceRequest, res) => {
  const maySeeSystem = hasScope(req.device, 'system');
  const maySeePower = hasScope(req.device, 'power');

  res.json({
    system: maySeeSystem ? await systemInfo() : null,
    systemReason: maySeeSystem ? null : 'This device does not have permission to read system information.',
    power: maySeePower ? await powerStatus() : null,
    powerReason: maySeePower ? null : 'This device does not have permission to control power.',
    desktop: { id: await hostDevice(), name: (await hostAsDevice()).name },
    at: new Date().toISOString(),
  });
});

/* ─── FILES ───────────────────────────────────────────────────────── */

/**
 * The laptop's files, from the phone.
 *
 * Every route here is behind the `files` scope, which a new phone does not
 * have: the desktop switches it on in Devices. Listings are not audited — a
 * person browsing folders would drown the action history — but every byte
 * that leaves the machine and every write to it is.
 *
 * `/files/content` accepts the token as `?token=` as well as a header, because
 * an <img>, <video> or a browser download cannot set headers. tokenFrom()
 * already reads both.
 */
function requireFiles(req: DeviceRequest, res: Response, next: () => void) {
  if (!hasScope(req.device, 'files')) {
    return res.status(403).json({
      error: 'This device does not have file access. Turn on "File access" for it under Devices on the desktop.',
      code: 'scope_files',
    });
  }
  next();
}

function fileError(e: unknown, res: Response) {
  if (e instanceof files.FileError) return res.status(e.status).json({ error: e.message });
  res.status(500).json({ error: (e as Error)?.message ?? 'File operation failed.' });
}

connect.get('/files/roots', requireDevice, requireFiles, async (_req, res) => {
  try { res.json({ roots: await files.roots() }); } catch (e) { fileError(e, res); }
});

connect.get('/files/list', requireDevice, requireFiles, async (req, res) => {
  try {
    const dir = files.normalise(req.query.path);
    res.json(await files.list(dir, req.query.hidden === '1'));
  } catch (e) { fileError(e, res); }
});

connect.get('/files/stat', requireDevice, requireFiles, async (req, res) => {
  try { res.json({ entry: await files.stat(files.normalise(req.query.path)) }); } catch (e) { fileError(e, res); }
});

connect.get('/files/search', requireDevice, requireFiles, async (req, res) => {
  try {
    const root = files.normalise(req.query.path);
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    res.json({ entries: await files.search(root, q) });
  } catch (e) { fileError(e, res); }
});

/** Streams a file. Supports Range so video and audio scrub on the phone. */
connect.get('/files/content', requireDevice, requireFiles, async (req: DeviceRequest, res) => {
  try {
    const p = files.normalise(req.query.path);
    const { entry, type, stream } = await files.open(p);
    const download = req.query.download === '1';
    const name = encodeURIComponent(entry.name).replace(/['()]/g, escape);
    res.setHeader('Content-Type', type);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${name}`);

    void audit({
      ...actorOf(req), kind: 'action',
      summary: `${download ? 'Downloaded' : 'Opened'} ${entry.name}`,
      detail: entry.path,
    });

    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
    if (range && entry.size > 0) {
      const start = range[1] ? Number(range[1]) : 0;
      const end = range[2] ? Math.min(Number(range[2]), entry.size - 1) : entry.size - 1;
      if (start > end || start >= entry.size) {
        res.status(416).setHeader('Content-Range', `bytes */${entry.size}`);
        return res.end();
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${entry.size}`);
      res.setHeader('Content-Length', end - start + 1);
      return stream({ start, end }).on('error', () => res.destroy()).pipe(res);
    }
    res.setHeader('Content-Length', entry.size);
    stream().on('error', () => res.destroy()).pipe(res);
  } catch (e) { fileError(e, res); }
});

/**
 * Upload from the phone. Raw bytes, name and folder in the query — a phone
 * sending one photo does not need multipart, and the 24MB JSON limit does not
 * apply here because this is not JSON.
 */
connect.post('/files/upload', requireDevice, requireFiles,
  express.raw({ type: () => true, limit: '512mb' }),
  async (req: DeviceRequest, res) => {
    try {
      const dir = files.normalise(req.query.path);
      const name = typeof req.query.name === 'string' ? req.query.name : '';
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const entry = await files.write(dir, name, body, req.query.overwrite === '1');
      void audit({ ...actorOf(req), kind: 'action', summary: `Uploaded ${entry.name} (${entry.size} bytes)`, detail: entry.path });
      deviceBus.broadcast({ type: 'files.changed', path: dir });
      res.status(201).json({ entry });
    } catch (e) { fileError(e, res); }
  });

connect.post('/files/mkdir', requireDevice, requireFiles, async (req: DeviceRequest, res) => {
  try {
    const parent = files.normalise(req.body?.path);
    const entry = await files.mkdir(parent, req.body?.name);
    void audit({ ...actorOf(req), kind: 'action', summary: `Created folder ${entry.name}`, detail: entry.path });
    deviceBus.broadcast({ type: 'files.changed', path: parent });
    res.status(201).json({ entry });
  } catch (e) { fileError(e, res); }
});

connect.post('/files/rename', requireDevice, requireFiles, async (req: DeviceRequest, res) => {
  try {
    const from = files.normalise(req.body?.path);
    const entry = await files.rename(from, req.body?.name);
    void audit({ ...actorOf(req), kind: 'action', summary: `Renamed ${from} to ${entry.name}`, detail: entry.path });
    deviceBus.broadcast({ type: 'files.changed', path: entry.path.slice(0, -entry.name.length) });
    res.json({ entry });
  } catch (e) { fileError(e, res); }
});

connect.delete('/files', requireDevice, requireFiles, async (req: DeviceRequest, res) => {
  try {
    const p = files.normalise(req.query.path);
    await files.remove(p);
    void audit({ ...actorOf(req), kind: 'action', summary: `Deleted ${p}`, detail: 'Sent to the Recycle Bin where the OS supports it.' });
    deviceBus.broadcast({ type: 'files.changed', path: p });
    res.json({ ok: true });
  } catch (e) { fileError(e, res); }
});

/* ─── SCREEN MIRRORING & CONTROL ──────────────────────────────────── */

/**
 * Live screen and control, behind the `remote` scope.
 *
 * The phone polls `/screen/frame` several times a second and posts input to
 * `/screen/input`. It is deliberately HTTP request/response rather than the
 * device SSE bus: frames are large and bursty, the phone wants the newest one
 * and nothing older, and a request it can abort when it navigates away is a
 * cleaner lifecycle than a stream that has to be torn down.
 *
 * Coordinates arrive **normalised** — x and y in 0..1 — and are mapped to
 * screen pixels here against the size the capture reports. That is what makes
 * a tap land in the right place whatever the phone's own aspect ratio is, and
 * it means the client never needs to know the desktop's resolution.
 */
function requireRemote(req: DeviceRequest, res: Response, next: () => void) {
  if (!hasScope(req.device, 'remote')) {
    return res.status(403).json({
      error: 'This device cannot see or control the screen. Turn on "Screen mirroring & control" for it under Devices on the desktop.',
      code: 'scope_remote',
    });
  }
  if (!screenAgent.available()) {
    return res.status(501).json({ error: 'Live screen mirroring is available on Windows only for now.', code: 'unsupported' });
  }
  next();
}

function agentError(e: unknown, res: Response) {
  /* A locked machine is a state, not a failure: the phone shows "locked" with
     a way to sign in, rather than a PowerShell stack it cannot act on. */
  if ((e as { code?: string })?.code === 'locked') {
    return res.status(409).json({ error: (e as Error).message, code: 'locked' });
  }
  /* A security product refusing the capture is not a server fault, and the
     phone must hear the actual reason so it can tell the user to add an
     exclusion rather than showing a raw PowerShell error dump. */
  if ((e as { code?: string })?.code === 'av_blocked') {
    return res.status(502).json({ error: (e as Error).message, code: 'av_blocked', sac: (e as { sac?: boolean }).sac === true });
  }
  res.status(500).json({ error: (e as Error)?.message ?? 'The screen helper failed.' });
}

connect.get('/screen/frame', requireDevice, requireRemote, async (req, res) => {
  try {
    const width = clamp(Number(req.query.w ?? 1024), 240, 1920);
    const quality = clamp(Number(req.query.q ?? 50), 20, 90);
    const f = await screenAgent.frame(width, quality);
    res.json({ image: `data:image/jpeg;base64,${f.b64}`, width: f.sw, height: f.sh });
  } catch (e) { agentError(e, res); }
});

/**
 * One input event, or a small batch. The body is `{ events: [...] }`, each
 * event a click / move / wheel / key / text. Batching lets the phone send a
 * drag as its samples without a request per pixel. Coordinates arrive
 * normalised (0..1) and are mapped to pixels against the real screen size.
 */
connect.post('/screen/input', requireDevice, requireRemote, async (req: DeviceRequest, res) => {
  try {
    const events = Array.isArray(req.body?.events) ? req.body.events : [req.body];
    /* Coordinates are normalised (0..1) and forwarded straight to the agent,
       which positions the cursor with an ABSOLUTE mouse event — correct on any
       resolution or display-scaling. No screen-size lookup is needed, which
       also removes a capture round-trip from the hot path.
       `remote` is itself "screen mirroring PLUS mouse/keyboard control" (see
       permissions.ts), so a device granted it may drive input inside the
       mirror; the standalone mouse/keyboard scopes gate the assistant's own
       control, a separate axis. Granting the mirror its own input is what the
       user turned the toggle on for. */
    for (const ev of events) {
      switch (ev.type) {
        case 'move':
          await moveMouse(Number(ev.x), Number(ev.y));
          break;
        case 'click':
          await clickMouse(Number(ev.x), Number(ev.y), ev.button === 'right' ? 'right' : 'left', ev.count === 2 ? 2 : 1);
          break;
        case 'wheel':
          await wheelMouse(Math.round(Number(ev.dx) || 0), Math.round(Number(ev.dy) || 0));
          break;
        case 'text':
          await agentType(String(ev.text ?? ''));
          break;
        case 'key': {
          const vks = (Array.isArray(ev.keys) ? ev.keys : [ev.key]).map((k: string) => vkFor(k)).filter((v: number | null): v is number => v !== null);
          const mods = (Array.isArray(ev.mods) ? ev.mods : []).map((k: string) => vkFor(k)).filter((v: number | null): v is number => v !== null);
          if (vks.length) await pressCombo(vks, mods);
          break;
        }
      }
    }
    res.json({ ok: true });
  } catch (e) { agentError(e, res); }
});

/* ─── REMOTE UNLOCK ───────────────────────────────────────────────── */

/**
 * Whether this computer can be unlocked from the phone, and whether the
 * privileged helper that makes it possible is installed. The phone reads this
 * to decide between offering the unlock prompt and offering to install the
 * helper. Behind the `power` scope, since unlocking is the deepest access a
 * paired device can be granted.
 */
connect.get('/power/unlock/status', requireDevice, async (req: DeviceRequest, res) => {
  if (!hasScope(req.device, 'power')) {
    return res.status(403).json({ error: 'This device does not have permission to control power.', code: 'scope_power' });
  }
  const supported = unlockAvailable();
  const [helper, sac] = supported
    ? await Promise.all([helperPresent(), smartAppControlOn()])
    : [false, false];
  res.json({ supported, helper, sac });
});

/**
 * Unlock the computer with the sign-in PIN or password.
 *
 * Body: `{ method: 'pin' | 'password', secret }` (`{ password }` still works
 * and means the password). The secret is used once, in memory, to feed the
 * local SYSTEM helper over a loopback pipe, and is never persisted or logged —
 * the audit records only that an unlock was attempted and by which method,
 * never the secret. See remote/power/unlock.ts for why a helper is required
 * (the Windows secure desktop) and how the lock screen is navigated to the
 * right tile first.
 */
connect.post('/power/unlock', requireDevice, async (req: DeviceRequest, res) => {
  if (!hasScope(req.device, 'power')) {
    return res.status(403).json({ error: 'This device does not have permission to control power.', code: 'scope_power' });
  }
  const method: UnlockMethod = req.body?.method === 'pin' ? 'pin' : 'password';
  const secret = typeof req.body?.secret === 'string' ? req.body.secret
    : typeof req.body?.password === 'string' ? req.body.password : '';
  try {
    await unlockMachine(secret, method);
    void audit({ ...actorOf(req), kind: 'action', summary: `Unlocked the computer from a paired device (${method}).`, detail: `Sign-in ${method} entered remotely; the secret itself is never stored.` });
    res.json({ ok: true });
  } catch (e) {
    if (e instanceof UnlockUnsupported) return res.status(501).json({ error: e.message, code: e.code });
    if (e instanceof UnlockNeedsHelper) return res.status(409).json({ error: e.message, code: e.code });
    if (e instanceof UnlockRejected) return res.status(401).json({ error: e.message, code: e.code });
    res.status(500).json({ error: (e as Error)?.message ?? 'Unlock failed.' });
  }
});

/* ─── MEDIA ───────────────────────────────────────────────────────── */

/**
 * Whatever is playing anywhere on the machine — a song in Spotify, a video in
 * a browser tab, a film in the player — and control of it, behind the `media`
 * scope.
 *
 * This is Windows' own media-session layer (the same one the volume flyout
 * shows), so it works for YouTube in Chrome or Edge without a browser
 * automation step: play the video once and the phone controls it from then on.
 * Where a session cannot be read the controls fall back to the media keys,
 * which every media app honours.
 */
function requireMedia(req: DeviceRequest, res: Response, next: () => void) {
  if (!hasScope(req.device, 'media')) {
    return res.status(403).json({ error: 'This device cannot control media playback.', code: 'scope_media' });
  }
  if (!media.available()) {
    return res.status(501).json({ error: 'Media control is available on Windows only for now.', code: 'unsupported' });
  }
  next();
}

connect.get('/media/now', requireDevice, requireMedia, async (_req, res) => {
  res.json(await media.nowPlaying());
});

const MEDIA_OPS = new Set(['playpause', 'play', 'pause', 'next', 'previous', 'volumeup', 'volumedown', 'mute']);
connect.post('/media/:op', requireDevice, requireMedia, async (req: DeviceRequest, res) => {
  const op = req.params.op;
  if (!MEDIA_OPS.has(op)) return res.status(400).json({ error: `Unknown media action ${op}.` });
  try {
    const done = await media.control(op);
    void audit({ ...actorOf(req), kind: 'action', summary: `Media: ${op}` });
    res.json({ ok: true, done });
  } catch (e) { agentError(e, res); }
});

function clamp(n: number, lo: number, hi: number): number {
  return !Number.isFinite(n) ? lo : Math.max(lo, Math.min(hi, n));
}

/* ─── AUDIT ───────────────────────────────────────────────────────── */

connect.get('/audit', requireDevice, async (req, res) => {
  const limit = Number(req.query.limit ?? 100);
  res.json({ entries: await readAudit(Number.isFinite(limit) ? limit : 100) });
});

/* ─── PRESENCE ────────────────────────────────────────────────────── */

/**
 * Tells everyone who is online.
 *
 * Registered as the bus's presence hook so a connect or disconnect updates
 * every other device's status dot without anything polling.
 */
export async function broadcastPresence() {
  try {
    const host = await hostDevice();
    const devices = (await listDevices()).map((d) => ({
      id: d.id, name: d.name, kind: d.kind,
      online: d.id === host || deviceBus.isOnline(d.id),
    }));
    deviceBus.broadcast({ type: 'presence', devices });
  } catch {
    /* Presence is cosmetic; never let it throw into a connection handler. */
  }
}

deviceBus.setPresenceHook(broadcastPresence);


/* ═══════════════════════════════════════════════════════════════════════
   THE PHONE'S SCREEN, ON THE LAPTOP
   ═══════════════════════════════════════════════════════════════════════
   The mirror above runs the other way: the desktop captures itself and the
   phone watches. This is the reverse, and it is built differently because
   the two sides are not symmetrical.

   The desktop can read its own framebuffer through a native helper. The
   phone cannot — it is a web app, in a browser tab or a WebView, and the only
   pixels it can offer are the ones the platform hands it. So the phone is the
   ACTIVE side here: the laptop asks, the phone decides whether it can, and
   the phone pushes frames. Nothing in this file reaches into the phone.

   Which is also the consent model, and a better one than a scope toggle: the
   phone streams only after its own user has answered a system prompt, and
   stops the moment they revoke it. No setting on this machine can turn a
   phone's camera onto itself.

   ── Who may look ──────────────────────────────────────────────────────
   Reading a phone's screen and driving it is restricted to loopback: the
   desktop shell, sitting in front of the person who owns both devices. A
   second paired phone must not be able to watch the first. `requireDevice`
   authenticates; `requireHost` is what says only THIS machine may watch.

   ── Which device is speaking ──────────────────────────────────────────
   On the push routes the device id comes from the token, never from the
   body. A phone may only ever publish its own screen. */

function requireHost(req: DeviceRequest, res: Response, next: () => void) {
  if (!isLoopback(req)) {
    return res.status(403).json({
      error: 'Only this computer can view a paired phone screen.',
      code: 'host_only',
    });
  }
  next();
}

/** Which phone the laptop is asking about. */
function targetId(req: DeviceRequest): string {
  const q = req.query?.deviceId ?? req.body?.deviceId;
  return typeof q === 'string' ? q : '';
}

/* ─── THE PHONE PUSHES ────────────────────────────────────────────────── */

/**
 * One frame from the phone.
 *
 * POST with a body rather than a socket for the same reason the desktop
 * mirror polls: frames are large, bursty, and only the newest one matters. A
 * request the phone can abandon when it navigates away is a cleaner lifecycle
 * than a stream someone has to remember to tear down.
 */
connect.post('/device-screen/frame', requireDevice, (req: DeviceRequest, res) => {
  const me = req.device?.id;
  if (!me) return res.status(401).json({ error: 'Not paired.' });

  const { image, width, height, mode } = req.body ?? {};
  if (typeof image !== 'string' || !image) {
    return res.status(400).json({ error: 'A base64 "image" is required.' });
  }

  /* Accepts a bare base64 payload or a full data: URL, and stores the bare
     one. Which prefix a client sends is not something the store should have
     an opinion about. */
  const bare = image.startsWith('data:') ? image.slice(image.indexOf(',') + 1) : image;

  const ok = putPhoneFrame(me, {
    image: bare,
    width: Number(width) || 0,
    height: Number(height) || 0,
    mode: mode === 'display' ? 'display' : 'app',
  });
  if (!ok) return res.status(413).json({ error: 'That frame is too large.' });

  res.json({ ok: true });
});

/**
 * What the phone can and cannot do, in its own words.
 *
 * Posted when streaming starts, when it stops, and when it fails. The reason
 * string matters: "the screen prompt was declined", "this browser has no
 * screen capture" and "the phone went away" call for three different things
 * from the user, and only the phone can tell them apart.
 */
connect.post('/device-screen/status', requireDevice, (req: DeviceRequest, res) => {
  const me = req.device?.id;
  if (!me) return res.status(401).json({ error: 'Not paired.' });

  const { streaming, mode, reason } = req.body ?? {};
  putPhoneStatus(me, {
    streaming: streaming === true,
    mode: mode === 'display' || mode === 'app' ? mode : null,
    reason: typeof reason === 'string' && reason ? reason.slice(0, 300) : null,
  });

  res.json({ ok: true });
});

/* ─── THE LAPTOP LOOKS ────────────────────────────────────────────────── */

connect.get('/device-screen/status', requireDevice, requireHost, (req: DeviceRequest, res) => {
  const id = targetId(req);
  if (!id) return res.status(400).json({ error: 'A "deviceId" is required.' });
  res.json(getPhoneStatus(id));
});

/**
 * The newest frame, or 204 when there is not one.
 *
 * 204 rather than 404: "nothing new to show yet" is an ordinary state of a
 * live view — the phone has not started, or the last frame aged out — not a
 * missing resource. The client polls this and a 404 in the console every
 * 400ms would bury anything that actually went wrong.
 */
connect.get('/device-screen/frame', requireDevice, requireHost, (req: DeviceRequest, res) => {
  const id = targetId(req);
  if (!id) return res.status(400).json({ error: 'A "deviceId" is required.' });

  const f = getPhoneFrame(id);
  if (!f) return res.status(204).end();

  res.json({
    image: `data:image/jpeg;base64,${f.image}`,
    width: f.width,
    height: f.height,
    mode: f.mode,
    at: f.at,
  });
});

/* ─── THE LAPTOP ASKS ─────────────────────────────────────────────────── */

/**
 * Start or stop the phone mirroring itself.
 *
 * A request, not a command. It rides the device bus to that one phone, which
 * answers by posting a status — and may answer that it cannot. A delivery
 * failure here means the phone is not connected at all, which is worth saying
 * plainly rather than leaving the laptop waiting for frames that were never
 * going to come.
 */
connect.post('/device-screen/request', requireDevice, requireHost, async (req: DeviceRequest, res) => {
  const id = targetId(req);
  if (!id) return res.status(400).json({ error: 'A "deviceId" is required.' });

  const action = req.body?.action === 'stop' ? 'stop' : 'start';
  const fps = Math.min(8, Math.max(1, Number(req.body?.fps) || 3));
  const quality = Math.min(90, Math.max(20, Number(req.body?.quality) || 55));
  const width = Math.min(1080, Math.max(240, Number(req.body?.width) || 540));

  const delivered = deviceBus.send(id, {
    type: 'device.control',
    deviceId: id,
    command: action === 'stop' ? 'screen.stop' : 'screen.start',
    payload: { fps, quality, width },
  });

  if (!delivered) {
    return res.status(409).json({
      error: 'That phone is not connected right now. Open Sakhi on it and try again.',
      code: 'offline',
    });
  }

  if (action === 'stop') putPhoneStatus(id, { streaming: false, mode: null, reason: null });

  void audit({
    ...actorOf(req),
    kind: 'device',
    summary: action === 'stop' ? 'Stopped mirroring a phone screen' : 'Started mirroring a phone screen',
  });

  res.json({ ok: true });
});

/**
 * Drive the phone from the laptop.
 *
 * Coordinates are normalised 0..1 of the frame, so neither side needs the
 * other's pixel size or display scaling, and a phone that rotates mid-session
 * does not invalidate anything already in flight.
 *
 * What a tap can actually reach depends on how the phone is capturing. Mirror
 * the whole device and the laptop is looking at other apps it cannot touch —
 * a web page cannot dispatch events outside itself, and no server route
 * changes that. The phone applies what it can and the panel says which mode
 * it is in, so the limit is visible rather than a tap that silently does
 * nothing.
 */
connect.post('/device-screen/input', requireDevice, requireHost, (req: DeviceRequest, res) => {
  const id = targetId(req);
  if (!id) return res.status(400).json({ error: 'A "deviceId" is required.' });

  const events = sanitisePhoneInput(req.body?.events);
  if (!events.length) return res.status(400).json({ error: 'No usable events in that batch.' });

  const delivered = deviceBus.send(id, {
    type: 'device.control',
    deviceId: id,
    command: 'screen.input',
    payload: { events },
  });

  if (!delivered) {
    return res.status(409).json({ error: 'That phone is not connected right now.', code: 'offline' });
  }

  res.json({ ok: true, sent: events.length });
});
