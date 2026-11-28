import { plainActivity } from '../gateway/plainLog.js';
import crypto from 'node:crypto';
import path from 'node:path';
import { guard } from '../gateway/gateway.js';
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
import { orchestrator } from '../orchestrator/orchestrator.js';
import { plan } from '../planner/planner.js';
import { answerPermission, onApprovalEvent } from '../tools/permissions.js';
import express from 'express';
import * as files from '../remote/files.js';
import { screenAgent, focusInfo } from '../remote/agent.js';
import { applyScreenInput } from '../remote/screenInput.js';
import * as media from '../remote/media.js';
import {
  getFrame as getPhoneFrame, getStatus as getPhoneStatus, putFrame as putPhoneFrame,
  putStatus as putPhoneStatus, sanitiseInput as sanitisePhoneInput,
} from '../remote/deviceScreen.js';
import { smartAppControlOn } from '../remote/capture.js';
import { appendAudit } from '../gateway/audit.js';
import { getPolicy } from '../gateway/policy.js';
import { scrub } from '../gateway/redact.js';
import { connectSecurity } from './connectSecurity.js';
import { hub } from '../events/emitter.js';
import { ensureLan } from '../connect/channel/service.js';
import { deviceChanged } from '../devices/registry.js';
import { appLock, checkPasskeyShape, passkeyMessage, PasskeyRejected } from '../devices/appLock.js';
import { admitMobile, supervised } from '../trust/supervisor.js';
import { authStatus, onAuthFailure, verifyMessage, verifyPin } from '../trust/pin.js';
import { AccessRejected, accessRequestsForPhone, answerAccessFromPhone, approveAccessWithPin, onAccessRequest } from '../trust/accessRequests.js';
import { endGuestStartedBy } from '../trust/guest.js';
import { isLocked, issueProof, lock as lockSakhi, ownerOnlyVoice, spendProof, unlock as unlockSakhi } from '../trust/session.js';
import { logTrust } from '../trust/vault.js';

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
// Only the claim/confirm/collect handshake is public. Session IDs are random
// capabilities; host confirmation still requires the desktop credential.
connect.use((req, res, next) => {
  if (/^\/pair\/(claim|confirm|collect)$/.test(req.path) && req.method === 'POST') return next();
  if (/^\/pair\/session\/[a-zA-Z0-9-]+$/.test(req.path) && req.method === 'GET') return next();
  if (req.path === '/pair/session' && isLoopback(req)) return next();
  void requireDevice(req, res, next).catch(() => res.status(401).json({ error: 'Device authentication unavailable.' }));
});

/* ─── DIRECT DEVICE OPERATIONS, IN THE SECURITY LOG ───────────────────
   The routes below are a person on a paired phone acting directly — pulling
   a file, unlocking the machine — rather than an agent calling a tool. Each
   one authenticates the device and checks its scope where it is declared.

   What this adds is the record: every refusal (a missing token, a revoked
   device, a scope that is switched off, a protected location) and every
   operation that moves data off the machine or changes it, written to the
   same local log as the agents' tool calls. Browsing a folder and moving the
   mirrored mouse are not recorded — they would bury everything else. */
const RECORDED = /^\/(files\/(content|upload|mkdir|rename)|files|power\/unlock|devices\/[^/]+\/(control|lock|unlock|permissions)|devices\/[^/]+)$/;
const recentRefusals = new Map<string, number>();
connect.use((req: DeviceRequest, res, next) => {
  res.on('finish', () => {
    const refused = res.statusCode === 401 || res.statusCode === 403;
    const canonical = req.path.toLowerCase().replace(/\/+$/, '') || '/';
    const write = req.method !== 'GET' || canonical === '/files/content';
    if (!refused && !(write && RECORDED.test(canonical))) return;
    if (refused) {
      const key = `${req.device?.id ?? req.ip}:${req.path}`;
      if (Date.now() - (recentRefusals.get(key) ?? 0) < 3000) return;
      if (recentRefusals.size > 500) recentRefusals.clear();
      recentRefusals.set(key, Date.now());
    }
    const target = typeof req.query.path === 'string' ? req.query.path : typeof req.body?.path === 'string' ? req.body.path : '';
    const d = req.device;
    appendAudit({
      requestId: crypto.randomUUID(), correlationId: 'device-api',
      principal: !d ? { kind: 'unauthenticated', id: 'network', label: 'Unauthenticated network request' }
        : d.kind === 'desktop' ? { kind: 'user', id: 'local-user', label: 'You (this computer)' }
        : { kind: 'device', id: d.id, label: d.name },
      agent: null, origin: 'router', surface: 'remote-control', tool: 'device-api',
      operation: `${req.method} ${req.path.replace(/\/[0-9a-f-]{20,}/gi, '/:id')}`.slice(0, 80),
      resources: target ? [scrub(target)] : [], args: {}, argsHash: '',
      risk: refused ? 'prohibited' : req.method === 'DELETE' ? 'high' : 'medium',
      effect: req.method === 'GET' ? 'read' : req.method === 'DELETE' ? 'destroy' : 'write',
      decision: refused ? 'DENY' : 'ALLOW',
      reasonCode: res.statusCode === 401 ? 'UNAUTHENTICATED' : refused ? 'DEVICE_SCOPE_MISSING' : 'ALLOWED_BY_POLICY',
      message: res.statusCode === 401 ? 'The request carried no valid device token, so it was refused.'
        : refused ? 'This device is not permitted to do that, so it was refused.'
        : 'Done directly from a paired device.',
      ruleId: refused ? 'device.direct.refused' : 'device.direct', policyVersion: getPolicy().version,
      approval: 'not-required', state: refused ? 'DENIED' : res.statusCode < 400 ? 'SUCCEEDED' : 'FAILED',
    });
  });
  next();
});

// Device grants do not bypass the tool policy or its resource restrictions.
// Routes without an approval UI stop on REQUIRE_APPROVAL instead of inventing consent.
connect.use(async (req: DeviceRequest, res, next) => {
  /* Routes match without regard to case or a trailing slash, so the path is
     judged the same way: `/FILES/content` and `/files/rename/` are the routes
     they reach, not something this check has never heard of. */
  const p = req.path.toLowerCase().replace(/\/+$/, '') || '/';
  if (!req.device || !/^\/(files(?:\/|$)|screen\/|media\/|power\/unlock$)/.test(p)) return next();
  const channel = req.device.kind === 'desktop' ? 'main' : `mobile:${req.device.id}:direct`;
  let input: Parameters<typeof guard>[0] = {
    tool: 'remote', args: {}, origin: 'router', channel,
    signal: new AbortController().signal, noPrompt: true,
  };
  if (p.startsWith('/files')) {
    const source = String(req.query.path ?? req.body?.path ?? '');
    const name = String(req.query.name ?? req.body?.name ?? '');
    const action = p === '/files/content' ? 'read' : p === '/files/upload' ? 'write'
      : p === '/files/mkdir' ? 'mkdir' : p === '/files/rename' ? 'move'
      : req.method === 'DELETE' ? 'delete' : p === '/files/search' ? 'find' : p === '/files/stat' ? 'info' : 'list';
    if (p === '/files/roots') {
      input.remote = { name: 'files.listRoots', title: 'List file roots', permission: 'files', risk: 'low' };
    } else {
      input.tool = 'filesystem';
      input.args = { action, path: ['write', 'mkdir'].includes(action) ? path.join(source, name) : source,
        ...(action === 'move' ? { to: path.join(path.dirname(source), name) } : {}),
        ...(action === 'write' ? { content: '' } : {}), ...(action === 'find' ? { name: String(req.query.q ?? '') } : {}) };
    }
  } else {
    const screen = p.startsWith('/screen/'), media = p.startsWith('/media/');
    input.remote = { name: `${screen ? 'screen' : media ? 'media' : 'power'}.${req.method === 'GET' ? 'read' : 'control'}`,
      title: 'Direct paired-device operation', permission: screen ? 'remote' : media ? 'media' : 'power', risk: !screen && !media ? 'high' : 'medium' };
    input.args = req.method === 'GET' ? {} : req.body ?? {};
  }
  try {
    const ticket = await guard(input);
    if (!ticket.allowed) return res.status(403).json({ error: ticket.decision.message, code: ticket.decision.reasonCode });
    res.on('finish', () => ticket.finish({ ok: res.statusCode < 400 }));
    next();
  } catch { res.status(503).json({ error: 'Authorization could not be completed.' }); }
});

setPairingUiPort(Number(process.env.VITE_PORT ?? 5173));

/* ─── A WRONG PIN IS HEARD ABOUT ON THE PHONE ─────────────────────────
   Someone guessing at the laptop is something its owner should learn of on
   the phone in their pocket. Every paired phone gets a notice — now if it is
   connected, otherwise the moment it next connects. It says where and how
   many times; it never carries what was typed. */
export function wrongPinNotice(f: { failures: number; why: string; lockedForMs: number; at: number }) {
  const onPhone = /\(phone\)$/.test(f.why);
  const wait = f.lockedForMs >= 120_000 ? `${Math.round(f.lockedForMs / 60_000)} minutes` : `${Math.round(f.lockedForMs / 1000)} seconds`;
  return {
    kind: 'wrong-pin' as const,
    title: onPhone ? 'Wrong Sakhi PIN on a paired phone' : 'Wrong Sakhi PIN on your laptop',
    message: `A wrong PIN was entered ${onPhone ? 'on a paired phone' : 'on your laptop'} (attempt ${f.failures}).`
      + (f.lockedForMs ? ` Further attempts are blocked for ${wait}.` : ''),
    attempt: f.failures,
    at: new Date(f.at).toISOString(),
  };
}
/* Every paired phone hears of it, as every paired phone hears of a wrong PIN:
   it used to go only to phones with "Security controls" switched on, which a
   newly paired phone never has, so the request reached nobody. */
onAccessRequest(async (r) => {
  let told = 0;
  try {
    for (const d of await listDevices()) {
      if (d.isHost) continue;
      deviceBus.notify(d.id, { type: 'device.control', deviceId: d.id, command: 'alert', payload: {
        kind: 'access-request', title: 'Your laptop is asking to be unlocked',
        message: `Request from the lock screen: "${r.reason || 'no reason given'}". Approve or decline it here.`, requestId: r.id, at: new Date(r.createdAt).toISOString() } });
      told += 1;
    }
  } catch { /* the request stands */ }
  return told;
});
onAuthFailure((f) => {
  void (async () => {
    const payload = wrongPinNotice(f);
    for (const d of await listDevices()) {
      if (d.isHost) continue;
      deviceBus.notify(d.id, { type: 'device.control', deviceId: d.id, command: 'alert', payload });
    }
    void audit({ kind: 'device', summary: payload.title, detail: payload.message });
  })().catch(() => { /* a notice that cannot be sent must not change the PIN check */ });
});

/* ─── SOMETHING IS WAITING FOR A YES: SAY SO ON THE PHONE ─────────────
   A card that is answered at the computer within a few seconds never
   reaches a phone. One that is still waiting after that does: the owner is
   probably not at the keyboard. A phone allowed to manage security is told
   what is being asked and can answer with the PIN; any other phone is told
   only that something is waiting, and where to answer it. The phone whose
   own turn raised the card is told what it is, because it already knows. */
const APPROVAL_NOTICE_MS = Number(process.env.SAKHI_APPROVAL_NOTICE_MS ?? 6000);
const approvalTimers = new Map<string, NodeJS.Timeout>();
const approvalsTold = new Set<string>();
const isApprovalNotice = (id: string) => (e: { type: string; payload?: unknown }) =>
  e.type === 'device.control' && (e.payload as { kind?: string; id?: string } | undefined)?.kind === 'approval' && (e.payload as { id?: string }).id === id;

async function tellPhonesOfApproval(e: { id: string; reason: string; channel?: string }) {
  const asker = /^mobile:([^:]+):/.exec(e.channel ?? '')?.[1];
  const keepMs = getPolicy().approvalTtlSeconds * 1000;
  approvalsTold.add(e.id);
  for (const d of await listDevices()) {
    if (d.isHost) continue;
    const oversees = d.permissions.security === true;
    deviceBus.notify(d.id, { type: 'device.control', deviceId: d.id, command: 'alert', payload: {
      kind: 'approval', id: e.id, at: new Date().toISOString(), canApprove: oversees,
      title: 'Sakhi is waiting for your approval',
      message: oversees || d.id === asker ? e.reason : 'Something on your laptop is waiting for a yes or a no.',
    } }, keepMs);
  }
}
onApprovalEvent((e) => {
  if (e.status === 'pending') {
    const t = setTimeout(() => { approvalTimers.delete(e.id); void tellPhonesOfApproval(e).catch(() => { /* the card stands */ }); }, APPROVAL_NOTICE_MS);
    t.unref?.();
    approvalTimers.set(e.id, t);
    return;
  }
  const t = approvalTimers.get(e.id);
  if (t) { clearTimeout(t); approvalTimers.delete(e.id); }
  if (!approvalsTold.delete(e.id)) return;
  /* Answered, cancelled or expired: the notice on each phone goes with it. */
  deviceBus.forget(isApprovalNotice(e.id));
  deviceBus.broadcast({ type: 'device.control', deviceId: '', command: 'alert', payload: { kind: 'approval-resolved', id: e.id } });
});

/* ─── THE LOCK SCREEN ASKING THIS PHONE ───────────────────────────────
   Any paired phone sees the request and may decline it. Saying yes opens
   Sakhi only when the owner has switched that on at the computer; this
   computer's own window can never answer for a phone. */
connect.get('/access-requests', (req: DeviceRequest, res) => {
  if (!req.device || req.device.kind === 'desktop') return res.json({ requests: [], canApprove: false, minutes: 0 });
  res.json(accessRequestsForPhone());
});
connect.post('/access-requests/:id', async (req: DeviceRequest, res) => {
  const d = req.device;
  if (!d || d.kind === 'desktop') return res.status(403).json({ ok: false, error: 'Only a paired phone can answer an access request.' });
  const by = { kind: 'device' as const, id: d.id, label: d.name };
  try {
    /* A yes with the owner's PIN, typed on the phone: checked here, against
       the same attempt counter as the computer, and the PIN is not kept. */
    if (req.body?.granted === true && typeof req.body?.pin === 'string') {
      const v = await verifyPin(req.body.pin, 'access (phone)');
      res.setHeader('Cache-Control', 'no-store');
      if (!v.ok) return res.status(v.reason === 'locked' ? 429 : v.reason === 'unavailable' ? 503 : 401).json({ ok: false, error: verifyMessage(v), retryAfterMs: v.retryAfterMs ?? 0 });
      const r = approveAccessWithPin(req.params.id, by);
      void audit({ deviceId: d.id, deviceName: d.name, kind: 'device', summary: `${d.name} unlocked Sakhi with the PIN, answering a lock screen request` });
      return res.json({ ok: true, status: r.status });
    }
    const r = answerAccessFromPhone(req.params.id, req.body?.granted === true, by);
    void audit({ deviceId: d.id, deviceName: d.name, kind: 'device', summary: `${d.name} ${r.status === 'approved' ? 'unlocked Sakhi from the lock screen request' : 'declined a lock screen access request'}` });
    res.json({ ok: true, status: r.status, grantUntil: r.grantUntil });
  } catch (e) {
    if (e instanceof AccessRejected) return res.status(e.code === 'unknown' ? 404 : e.code === 'policy' || e.code === 'owner' ? 403 : 409).json({ ok: false, error: e.message, code: e.code });
    res.status(500).json({ ok: false, error: (e as Error).message });
  }
});

/* Whether Sakhi's own lock is on. A paired phone runs into the lock on every
   request anyway; this lets it say so once, with the way to open it. */
connect.get('/lock-state', requireDevice, (_req: DeviceRequest, res) => {
  res.json({ locked: isLocked(), canUnlock: authStatus().configured, pinSet: authStatus().configured });
});

/* Any paired phone may lock Sakhi: it only ever takes access away. */
connect.post('/lock-sakhi', requireDevice, (req: DeviceRequest, res) => {
  const d = req.device!;
  const r = lockSakhi(d.kind === 'desktop' ? undefined : { kind: 'device', id: d.id, label: d.name });
  res.status(r.ok ? 200 : 400).json({ ok: r.ok, error: r.error, locked: isLocked() });
});

/* Unlocking takes the owner's PIN, typed on the phone and checked here —
   the same check and the same attempt counter as at the computer. */
connect.post('/unlock-sakhi', requireDevice, async (req: DeviceRequest, res) => {
  const d = req.device!;
  const by = d.kind === 'desktop' ? undefined : { kind: 'device' as const, id: d.id, label: d.name };
  res.setHeader('Cache-Control', 'no-store');
  const v = await verifyPin(typeof req.body?.pin === 'string' ? req.body.pin : '', 'unlock (phone)');
  if (!v.ok) return res.status(v.reason === 'locked' ? 429 : v.reason === 'unavailable' ? 503 : 401).json({ ok: false, error: verifyMessage(v), retryAfterMs: v.retryAfterMs ?? 0 });
  if (!isLocked()) return res.json({ ok: true, locked: false });
  const r = unlockSakhi(issueProof('unlock', by?.id ?? 'local-user'), by);
  res.status(r.ok ? 200 : 400).json({ ok: r.ok, error: r.error, locked: isLocked() });
});

/* Trust and rules, for a phone the desktop has allowed to manage security. */
connect.use('/security', connectSecurity);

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
    /* Opening a pairing window is what brings the network listener up: the
       encrypted channel a phone pairs and then works through. */
    await ensureLan();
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
  /* Letting a phone manage security is itself a security decision. Once a
     PIN exists, handing that over takes the PIN — being at the keyboard is
     not enough. Taking it away never does. */
  if (patch.security === true && authStatus().configured && spendProof(typeof req.body?.proof === 'string' ? req.body.proof : undefined, 'settings') !== 'ok') {
    return res.status(401).json({ error: 'Verify with your PIN to let this phone manage security.', code: 'OWNER_AUTH_REQUIRED' });
  }
  const grants = await setPermissions(req.params.id, patch);
  if (!grants) return res.status(404).json({ error: 'No such device.' });
  /* A permission taken away ends what it was already letting the phone hold open. */
  if (Object.values(patch).some((v) => v === false)) deviceChanged(req.params.id);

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
  /* A guest session this phone started ends with it. */
  endGuestStartedBy(req.params.id);
  logTrust({ operation: 'device.revoke', deviceId: req.params.id, args: { device: target?.name ?? 'a device' },
    message: `${target?.name ?? 'A device'} was disconnected. Its token no longer works.` });
  await audit({
    deviceId: req.params.id, deviceName: target?.name, kind: 'device',
    summary: `${target?.name ?? 'A device'} was disconnected`,
  });
  void broadcastPresence();
  res.json({ ok: true });
});

/* ─── MOBILE DEVICE REMOTE CONTROL & APP LOCK ─────────────────────── */

/* The passkey verifier lives in devices/appLock.ts. It reads the settings
   table directly rather than through `db.getSetting`, which answers "nothing
   there" when the database cannot be read — and a passkey that vanishes when
   storage hiccups is a lock that opens by itself. */
const locks = appLock({
  get: async (key) => (await db.raw.setting.findUnique({ where: { key } }))?.value || null,
  set: async (key, value) => { await db.setSetting(key, value); },
});

/**
 * Who may lock, unlock or signal a phone: the desktop, or that phone itself.
 *
 * These routes used to accept any paired device for any target, so one phone
 * could lock another, set its passkey, ring it or write to its clipboard.
 */
function ownDeviceOnly(req: DeviceRequest, res: Response): boolean {
  if (req.device?.kind === 'desktop' || req.device?.id === req.params.id) return true;
  res.status(403).json({ error: 'A phone can only manage itself. Do this from the desktop.', code: 'DEVICE_SCOPE_MISSING' });
  return false;
}

async function lockState(deviceId: string) {
  const raw = (await db.raw.setting.findUnique({ where: { key: `mobile:lock:${deviceId}` } }))?.value;
  let data: { locked?: unknown; lockedAt?: unknown; lockedBy?: unknown } = {};
  /* A lock record that is there and cannot be parsed reads as locked. */
  if (raw) { try { data = JSON.parse(raw); } catch { data = { locked: true }; } }
  return {
    locked: Boolean(data.locked),
    lockedAt: typeof data.lockedAt === 'string' ? data.lockedAt : null,
    lockedBy: typeof data.lockedBy === 'string' ? data.lockedBy : null,
  };
}

/** Read current lock status and whether a passkey has been set. */
connect.get('/devices/:id/lock-status', requireDevice, async (req: DeviceRequest, res) => {
  if (!ownDeviceOnly(req, res)) return;
  const passkey = await locks.status(req.params.id);
  res.json({ ...(await lockState(req.params.id)), hasPasskey: passkey !== 'none', passkeyUnavailable: passkey === 'unavailable' });
});

/** Lock the mobile app, from the desktop or from the phone itself. */
connect.post('/devices/:id/lock', requireDevice, async (req: DeviceRequest, res) => {
  if (!ownDeviceOnly(req, res)) return;
  const targetId = req.params.id;
  const target = await db.raw.device.findUnique({ where: { id: targetId } });
  if (!target) return res.status(404).json({ error: 'Device not found.' });

  /* Only the desktop sets a passkey while locking. A phone changes its own
     through /passkey, which asks for the current one. */
  const { passkey } = req.body ?? {};
  if (passkey !== undefined && passkey !== null && passkey !== '') {
    if (req.device?.kind !== 'desktop') return res.status(403).json({ error: 'Set the passkey from the desktop, or change it with the current one.' });
    try { await locks.set(targetId, passkey); }
    catch (e) { if (e instanceof PasskeyRejected) return res.status(400).json({ error: e.message }); throw e; }
  }

  const now = new Date().toISOString();
  await db.setSetting(`mobile:lock:${targetId}`, JSON.stringify({
    locked: true, lockedAt: now, lockedBy: req.device?.kind === 'desktop' ? 'laptop' : (req.device?.name ?? 'device'),
  }));
  deviceBus.send(targetId, { type: 'device.control', deviceId: targetId, command: 'lock', payload: { locked: true, lockedAt: now } });
  void audit({ ...actorOf(req), kind: 'device', summary: `Locked ${target.name}`, detail: 'The Sakhi app on that phone needs its passkey to open.' });
  res.json({ ok: true, locked: true });
});

/** Unlock the mobile app: with the passkey from the phone, or outright from the desktop. */
connect.post('/devices/:id/unlock', requireDevice, async (req: DeviceRequest, res) => {
  if (!ownDeviceOnly(req, res)) return;
  const targetId = req.params.id;
  const target = await db.raw.device.findUnique({ where: { id: targetId } });
  if (!target) return res.status(404).json({ error: 'Device not found.' });

  /* The desktop is the recovery path: it can open a phone whose passkey was
     forgotten or whose stored verifier is damaged. The phone itself always
     has to prove the passkey — including when the stored one cannot be read,
     which is a refusal, never a free pass. */
  if (req.device?.kind !== 'desktop') {
    const status = await locks.status(targetId);
    if (status !== 'none') {
      const r = await locks.verify(targetId, req.body?.passkey);
      if (!r.ok) {
        appendAudit({
          requestId: crypto.randomUUID(), correlationId: 'app-lock', principal: { kind: 'device', id: targetId, label: target.name },
          agent: null, origin: 'router', surface: 'trust', tool: 'trust', operation: 'app-lock.verify', resources: [], args: { result: r.reason },
          argsHash: '', risk: 'prohibited', effect: 'system', decision: 'DENY', reasonCode: 'OWNER_AUTH_REQUIRED',
          message: `A passkey attempt on ${target.name} was refused (${r.reason}).`, ruleId: 'trust.app-lock', policyVersion: getPolicy().version,
          approval: 'not-required', state: 'DENIED', deviceId: targetId,
        });
        return res.status(r.reason === 'locked' ? 429 : r.reason === 'unavailable' ? 503 : 401)
          .json({ error: passkeyMessage(r), code: r.reason, retryAfterMs: r.retryAfterMs ?? 0 });
      }
    }
  }

  await db.setSetting(`mobile:lock:${targetId}`, JSON.stringify({ locked: false }));
  deviceBus.send(targetId, { type: 'device.control', deviceId: targetId, command: 'unlock', payload: { locked: false } });
  void audit({ ...actorOf(req), kind: 'device', summary: `Unlocked ${target.name}`, detail: req.device?.kind === 'desktop' ? 'Unlocked from the desktop' : 'Unlocked with the passkey' });
  res.json({ ok: true, locked: false });
});

/** Set or change a phone's passkey. The desktop sets it outright (enrollment, recovery); the phone needs the current one. */
connect.post('/devices/:id/passkey', requireDevice, async (req: DeviceRequest, res) => {
  if (!ownDeviceOnly(req, res)) return;
  const targetId = req.params.id;
  const { passkey, currentPasskey } = req.body ?? {};
  try {
    checkPasskeyShape(passkey);
    if (req.device?.kind !== 'desktop' && (await locks.status(targetId)) !== 'none') {
      const r = await locks.verify(targetId, currentPasskey);
      if (!r.ok) return res.status(r.reason === 'locked' ? 429 : r.reason === 'unavailable' ? 503 : 401).json({ error: passkeyMessage(r), code: r.reason, retryAfterMs: r.retryAfterMs ?? 0 });
    }
    await locks.set(targetId, passkey);
  } catch (e) {
    if (e instanceof PasskeyRejected) return res.status(400).json({ error: e.message });
    throw e;
  }
  void audit({ ...actorOf(req), kind: 'device', summary: 'Updated a phone app passkey' });
  res.json({ ok: true, hasPasskey: true });
});

/** Ring a phone, show it a notice, or hand it clipboard text — from the desktop, or the phone to itself. */
connect.post('/devices/:id/control', requireDevice, async (req: DeviceRequest, res) => {
  if (!ownDeviceOnly(req, res)) return;
  const targetId = req.params.id;
  const { command, payload } = req.body ?? {};
  if (!['ring', 'alert', 'clipboard'].includes(command)) return res.status(400).json({ error: 'That is not a command a phone accepts here.' });

  deviceBus.send(targetId, { type: 'device.control', deviceId: targetId, command, payload });
  if (command === 'ring') void audit({ ...actorOf(req), kind: 'device', summary: 'Ringing mobile device' });
  else if (command === 'alert') void audit({ ...actorOf(req), kind: 'device', summary: `Sent alert message to mobile: ${String(payload?.message ?? '').slice(0, 120)}` });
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
  /* A lock stops requests from every person, whichever device they are holding. */
  if (isLocked()) return res.status(423).json({ error: 'Sakhi is locked. Unlock it from Security, or at the computer.', code: 'LOCKED' });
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
// Full desktop assistant fallback, isolated to the requesting phone's turn.
connect.post('/chat', requireDevice, async (req: DeviceRequest, res) => {
  if (!hasScope(req.device!, 'remote')) return res.status(403).json({ error: 'Enable screen control for this phone under Manage to use the full desktop assistant.' });
  const { message, conversationId, turnId } = req.body ?? {};
  if (typeof message !== 'string' || !message.trim() || typeof turnId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(turnId)) {
    return res.status(400).json({ error: 'A message and turnId are required.' });
  }
  /* The Security Supervisor: this turn is the phone's, start to finish. The
     device that the token resolved to becomes the principal of everything it
     does on the desktop — it does not turn into "the local user" by running
     here — and its permissions are re-read at each tool call. */
  const admission = admitMobile({ device: { id: req.device!.id, name: req.device!.name }, turnId, conversationId: typeof conversationId === 'string' ? conversationId : undefined });
  if (admission.outcome !== 'route') {
    return res.status(423).json({ error: admission.outcome === 'deny' ? admission.message : 'Sakhi is locked.', code: 'LOCKED' });
  }
  const channel = admission.context.channel;
  const convoId = typeof conversationId === 'string' && conversationId ? conversationId : (await db.newConversation()).id;
  let requestId: string | undefined;
  const done = orchestrator.run(async h => {
    requestId = h.id;
    h.emit('conversation.started', { conversationId: convoId, provider: 'auto', model: 'auto' });
    try { return await supervised(h, admission.context, message, () => plan(h, { message, conversationId: convoId })); }
    catch (error) { h.emit('notification', { level: 'error', message: (error as Error).message }); throw error; }
  }, { channel, maxMs: 10 * 60_000, onFinish: h => {
    h.emit('response.completed', { duration: (h.durationMs ?? 0) / 1000 });
  }, onTimeout: h => h.emit('notification', { level: 'error', message: 'The desktop task timed out.' }) });
  await new Promise(resolve => setImmediate(resolve));
  res.status(202).json({ accepted: true, requestId, conversationId: convoId, channel });
  void done;
});

/**
 * The events of one of this phone's own turns, and nothing else.
 *
 * The desktop's event stream carries every conversation on the machine, so a
 * phone is never attached to it. This subscribes the phone to exactly one
 * channel — `mobile:<its own id>:<turn>` — built from the device the token
 * resolved to, so naming another phone's turn, or the desktop's, yields an
 * empty stream rather than someone else's conversation.
 */
connect.get('/chat/stream', requireDevice, (req: DeviceRequest, res) => {
  if (!hasScope(req.device!, 'remote')) return res.status(403).json({ error: 'Enable screen control for this phone under Manage to use the full desktop assistant.' });
  const turnId = String(req.query.turnId ?? '');
  if (!/^[a-zA-Z0-9-]{1,80}$/.test(turnId)) return res.status(400).json({ error: 'turnId is required.' });
  const channel = `mobile:${req.device!.id}:${turnId}`;
  hub.addSse(res, (e) => e.channel === channel);
});

connect.post('/chat/permission', requireDevice, (req: DeviceRequest, res) => {
  const { id, granted, turnId } = req.body ?? {};
  if (typeof turnId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(turnId)) return res.status(400).json({ error: 'turnId is required.' });
  /* A phone answers the cards its own turn raised, and only those: the
     channel is rebuilt from the device the token resolved to, so one phone
     cannot answer another's — or the desktop's — by naming its card. */
  const channel = `mobile:${req.device!.id}:${turnId}`;
  const answered = answerPermission(String(id), granted === true, false, channel, { via: 'device', deviceId: req.device!.id, protection: ownerOnlyVoice() });
  res.json({ answered });
});

connect.get('/actions/catalogue', requireDevice, (_req, res) => {
  res.json({ actions: listActions() });
});

connect.get('/actions', requireDevice, async (req: DeviceRequest, res) => {
  const limit = Number(req.query.limit ?? 30);
  const actions = await listActionsFor({ limit: Number.isFinite(limit) ? limit : 30, viewer: req.device });
  res.json({
    actions,
    /* A phone's count is of its own; only the computer's is of everything. */
    pending: req.device?.kind === 'desktop' ? await pendingCount()
      : actions.filter((a) => ['queued', 'waiting_for_permission', 'waiting_for_input'].includes(a.state)).length,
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
      /* Only the computer's own window confirms in the same breath. A phone's
         "confirmed" is its own word about its own request, and is not read. */
      confirmed: confirmed === true && req.device?.kind === 'desktop',
    });
    res.status(202).json({ action: view });
  } catch (e) {
    if (e instanceof ActionRejected) return res.status(e.reason === 'permission' ? 403 : 400).json({ error: e.message });
    res.status(500).json({ error: (e as Error).message });
  }
});

connect.get('/actions/:id', requireDevice, async (req: DeviceRequest, res) => {
  const view = await getActionView(req.params.id, req.device);
  if (!view) return res.status(404).json({ error: 'No such action.' });
  res.json({ action: view });
});

/**
 * Says yes or no to an action that is waiting.
 *
 * No is taken from whoever the action concerns. Yes is the owner's: a click
 * at the computer, or — from a phone allowed to manage security — a PIN
 * proof minted for this action on this phone (`/security/verify` with
 * `action:<id>`). The phone that asked for the action has no shortcut.
 */
connect.post('/actions/:id/confirm', requireDevice, async (req: DeviceRequest, res) => {
  const granted = req.body?.granted !== false;
  const id = req.params.id;
  try {
    const view = await confirmAction(id, granted, req.device,
      () => spendProof(typeof req.body?.proof === 'string' ? req.body.proof : undefined, `action:${id}`, req.device!.id) === 'ok');
    if (!view) return res.status(409).json({ error: 'That action is not waiting for confirmation.' });
    res.json({ action: view });
  } catch (e) {
    if (e instanceof ActionRejected) {
      logTrust({ operation: 'action.approval-refused', decision: 'DENY', reasonCode: 'OWNER_AUTH_REQUIRED', requestId: id,
        principal: { kind: 'device', id: req.device!.id, label: req.device!.name }, deviceId: req.device!.id,
        message: `${req.device!.name} tried to approve a waiting action without the owner's verification. It is still waiting.` });
      return res.status(e.reason === 'owner' ? 401 : 403).json({ error: e.message, code: 'OWNER_AUTH_REQUIRED', needsPin: e.reason === 'owner' });
    }
    throw e;
  }
});

/** Answers a question an action stopped on (state waiting_for_input). */
connect.post('/actions/:id/answer', requireDevice, async (req: DeviceRequest, res) => {
  const value = typeof req.body?.value === 'string' ? req.body.value : '';
  if (!value) return res.status(400).json({ error: 'An answer is required.' });
  const view = await answerAction(req.params.id, value, req.device);
  if (!view) return res.status(409).json({ error: 'That action is not waiting for an answer, or that is not one of its choices.' });
  res.json({ action: view });
});

/**
 * The user's real browsers and their profiles, for the phone to show when an
 * action asks "which profile?" and for a command that names one up front.
 */
connect.get('/browser/profiles', requireDevice, (_req, res) => {
  res.json({ profiles: listBrowserProfiles().map(({ picture: _picture, ...p }) => p) });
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

connect.post('/actions/:id/cancel', requireDevice, async (req: DeviceRequest, res) => {
  res.json({ cancelled: await cancelAction(req.params.id, req.device) });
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
    /* Sakhi's own lock, which a paired phone runs into on every request while
       it is on. Said here so the phone can show one plain "locked" with the
       way to open it, rather than each screen failing separately. */
    sakhi: { locked: isLocked(), canUnlock: req.device?.kind === 'desktop' || hasScope(req.device, 'security') },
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

/* The same frame as the JPEG itself — a third smaller than base64 in JSON and
   nothing for the phone to parse. The desktop's real size rides in headers. */
connect.get('/screen/frame.jpg', requireDevice, requireRemote, async (req, res) => {
  try {
    const width = clamp(Number(req.query.w ?? 1024), 240, 1920);
    const quality = clamp(Number(req.query.q ?? 50), 20, 90);
    const f = await screenAgent.frame(width, quality);
    res.set({
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'no-store',
      'X-Screen-Width': String(f.sw),
      'X-Screen-Height': String(f.sh),
      'Access-Control-Expose-Headers': 'X-Screen-Width, X-Screen-Height',
    });
    res.end(f.jpg ?? Buffer.from(f.b64, 'base64'));
  } catch (e) { agentError(e, res); }
});

/**
 * One input event, or a small batch: `{ events: [...] }`, each a click /
 * move / wheel / key / text, applied in order (see remote/screenInput.ts).
 * The mirror's socket carries the same events without a request each; this
 * route stays for older phones.
 */
connect.post('/screen/input', requireDevice, requireRemote, async (req: DeviceRequest, res) => {
  try {
    const events = Array.isArray(req.body?.events) ? req.body.events : [req.body];
    const clicked = await applyScreenInput(events, { deviceId: req.device!.kind === 'desktop' ? null : req.device!.id });
    /* A tap may have put the caret in a text box on the laptop. Say so, and
       the phone opens its keyboard by itself — whatever is typed there goes
       straight into that box. */
    let focus = null;
    if (clicked) {
      await new Promise((r) => setTimeout(r, 180));
      focus = await focusInfo();
    }
    res.json({ ok: true, ...(focus ? { focus } : {}) });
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

connect.get('/media/stream', requireDevice, requireMedia, (_req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  const unsubscribe = media.subscribeNowPlaying(current => {
    if (!res.destroyed) res.write(`data: ${JSON.stringify(current)}\n\n`);
  });
  const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 15_000);
  res.on('close', () => { clearInterval(heartbeat); unsubscribe(); });
});

const MEDIA_OPS = new Set(['playpause', 'play', 'pause', 'stop', 'seek', 'next', 'previous', 'volumeup', 'volumedown', 'mute']);
connect.post('/media/:op', requireDevice, requireMedia, async (req: DeviceRequest, res) => {
  const op = req.params.op;
  if (!MEDIA_OPS.has(op)) return res.status(400).json({ error: `Unknown media action ${op}.` });
  try {
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId.slice(0, 512) : undefined;
    const done = await media.control(op, sessionId, op === 'seek' ? Number(req.body?.seconds) : undefined);
    void audit({ ...actorOf(req), kind: 'action', summary: `Media: ${op}` });
    res.json({ ok: true, done });
  } catch (e) { agentError(e, res); }
});

function clamp(n: number, lo: number, hi: number): number {
  return !Number.isFinite(n) ? lo : Math.max(lo, Math.min(hi, n));
}

/* ─── AUDIT ───────────────────────────────────────────────────────── */

connect.get('/audit', requireDevice, async (req: DeviceRequest, res) => {
  const limit = Number(req.query.limit ?? 100);
  /* The computer reads the whole history. A phone reads its own part of it,
     unless it is one allowed to oversee. */
  const all = req.device?.kind === 'desktop' || hasScope(req.device, 'security');
  res.json({ entries: await readAudit(Number.isFinite(limit) ? limit : 100, all ? undefined : req.device!.id) });
});

/**
 * What Sakhi did on the laptop, in plain words, for the phone's home screen.
 * Same rule as /audit: the whole picture for a phone allowed to oversee
 * security, otherwise only what this phone itself asked for.
 */
connect.get('/activity', requireDevice, (req: DeviceRequest, res) => {
  const all = req.device?.kind === 'desktop' || hasScope(req.device, 'security');
  const limit = Number(req.query.limit);
  const { items, summary } = plainActivity({ limit: Number.isFinite(limit) ? limit : 40,
    since: new Date(Date.now() - 2 * 86_400_000).toISOString(), deviceId: all ? undefined : req.device!.id });
  res.json({ items, summary, limited: !all });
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

/* ─── PHONE FILES ─────────────────────────────────────────────────────
   The laptop browsing a paired phone's storage. The request goes down the
   phone's device stream; the phone answers with a POST. Only this computer
   may ask, only the phone that was asked may answer, and the phone itself
   asks its owner once before it answers at all (src/mobile/phoneFiles.ts). */
const pendingPhoneFiles = new Map<string, { deviceId: string; resolve: (v: unknown) => void; timer: NodeJS.Timeout }>();

connect.post('/phone-files/request', requireDevice, requireHost, async (req: DeviceRequest, res) => {
  const id = targetId(req);
  if (!id) return res.status(400).json({ error: 'A "deviceId" is required.' });
  const op = req.body?.op === 'read' ? 'read' : 'list';
  const path = typeof req.body?.path === 'string' ? req.body.path : '';
  const requestId = crypto.randomUUID();
  const answer = new Promise<unknown>((resolve) => {
    const timer = setTimeout(() => {
      pendingPhoneFiles.delete(requestId);
      resolve({ ok: false, code: 'timeout', error: 'The phone did not answer. Keep Sakhi open on it and try again.' });
    }, op === 'read' ? 60_000 : 20_000);
    pendingPhoneFiles.set(requestId, { deviceId: id, resolve, timer });
  });
  const delivered = deviceBus.send(id, { type: 'device.control', deviceId: id, command: 'files.request', payload: { requestId, op, path } });
  if (!delivered) {
    const p = pendingPhoneFiles.get(requestId);
    if (p) { clearTimeout(p.timer); pendingPhoneFiles.delete(requestId); }
    return res.status(409).json({ ok: false, code: 'offline', error: 'That phone is not connected right now. Open Sakhi on it and try again.' });
  }
  res.json(await answer);
});

connect.post('/phone-files/response', requireDevice, (req: DeviceRequest, res) => {
  const requestId = String(req.body?.requestId ?? '');
  const p = pendingPhoneFiles.get(requestId);
  if (!p || p.deviceId !== req.device?.id) return res.status(404).json({ error: 'No such request.' });
  clearTimeout(p.timer);
  pendingPhoneFiles.delete(requestId);
  const { ok, data, error, code } = req.body ?? {};
  p.resolve({ ok: ok === true, data, error, code });
  res.json({ ok: true });
});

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
