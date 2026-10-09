import crypto from 'node:crypto';
import { desktopAuthenticated } from '../security/localAuth.js';
import type { NextFunction, Request, Response } from 'express';
import { db } from '../db/client.js';
import { WORKSPACE_ID, hostDevice } from '../workspace/identity.js';
import { DEFAULT_GRANTS, parseGrants, serialiseGrants, type Scope, type ScopeGrants } from './permissions.js';

/**
 * Device identity and authentication.
 *
 * A paired device holds one bearer token. We store only its SHA-256, so the
 * database is not a list of working credentials — revoking a device is a
 * single field write that takes effect on the very next request, because every
 * authenticated route looks the row up rather than trusting a signed claim
 * that would stay valid until it expired.
 *
 * That lookup is the reason there are no JWTs here. Instant revocation is
 * worth one indexed read.
 */

export interface AuthedDevice {
  id: string;
  name: string;
  kind: string;
  platform: string;
  grants: ScopeGrants;
}

/** Express request with the device attached by `requireDevice`. */
export interface DeviceRequest extends Request {
  device?: AuthedDevice;
}

function hash(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** 32 bytes of CSPRNG, url-safe. Never derived from anything guessable. */
export function mintToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export async function createDevice(input: {
  name: string;
  kind: string;
  platform: string;
  grants?: Partial<ScopeGrants>;
}): Promise<{ device: AuthedDevice; token: string }> {
  const token = mintToken();
  const row = await db.raw.device.create({
    data: {
      workspaceId: WORKSPACE_ID,
      name: input.name,
      kind: input.kind,
      platform: input.platform,
      tokenHash: hash(token),
      permissions: serialiseGrants(input.grants ?? DEFAULT_GRANTS),
      lastSeenAt: new Date(),
    },
  });
  return {
    device: {
      id: row.id, name: row.name, kind: row.kind,
      platform: row.platform, grants: parseGrants(row.permissions),
    },
    token,
  };
}

/**
 * Resolves a bearer token to a device, or null.
 *
 * `lastSeenAt` is written on every successful lookup — that field is what the
 * device list means by "Active 2 min ago", and there is no other moment we can
 * honestly claim to have heard from the device.
 */
/** A phone that has not been heard from for this long has to be paired again. */
export const DEVICE_IDLE_MS = Number(process.env.SAKHI_DEVICE_IDLE_DAYS ?? 30) * 86_400_000;

export async function authenticate(token: string | undefined): Promise<AuthedDevice | null> {
  if (!token) return null;
  const row = await db.raw.device.findUnique({ where: { tokenHash: hash(token) } });
  if (!row || row.revokedAt) return null;
  /* A session that sat unused expires: a token lifted from an old backup or
     a phone left in a drawer is not a standing key to this computer. */
  const seen = (row.lastSeenAt ?? row.createdAt)?.getTime?.();
  if (Number.isFinite(seen) && Date.now() - seen > DEVICE_IDLE_MS) return null;

  /* Fire-and-forget: a device should not wait on a bookkeeping write to get
     its answer, and losing one heartbeat is invisible. */
  void db.raw.device
    .update({ where: { id: row.id }, data: { lastSeenAt: new Date() } })
    .catch(() => {});

  return {
    id: row.id, name: row.name, kind: row.kind,
    platform: row.platform, grants: parseGrants(row.permissions),
  };
}

/** Reads the bearer token from the header, or the `token` query for EventSource. */
export function tokenFrom(req: { headers: Record<string, unknown>; query?: Record<string, unknown> }): string | undefined {
  const header = req.headers['authorization'];
  if (typeof header === 'string' && header.toLowerCase().startsWith('bearer ')) {
    return header.slice(7).trim();
  }
  /* The header is the only place a token is read from. It used to be
     accepted in the query string as well, for EventSource — which put a
     long-lived credential into URLs. The phone's streams now go through the
     encrypted channel, which carries headers like any other request. */
  return undefined;
}

/**
 * Gate for device-authenticated routes.
 *
 * Requests from the desktop UI itself carry no token: it is the host, talking
 * to its own backend over loopback, and making it mint a token to reach its
 * own database would be a ceremony that protects nothing. Those are attributed
 * to the host device.
 */
export async function requireDevice(req: DeviceRequest, res: Response, next: NextFunction) {
  const token = tokenFrom(req as never);
  if (token) {
    const device = await authenticate(token);
    if (!device) return res.status(401).json({ error: 'This device is not paired, or has been disconnected.' });
    req.device = device;
    return next();
  }

  if (isLoopback(req)) {
    req.device = await hostAsDevice();
    return next();
  }

  res.status(401).json({ error: 'A device token is required.' });
}

/**
 * Same as `requireDevice` but never rejects — used by routes the desktop shell
 * reads freely and a phone reads with a token.
 */
export async function attachDevice(req: DeviceRequest, _res: Response, next: NextFunction) {
  const token = tokenFrom(req as never);
  if (token) req.device = (await authenticate(token)) ?? undefined;
  else if (isLoopback(req)) req.device = await hostAsDevice();
  next();
}

export function isLoopback(req: Request): boolean {
  return desktopAuthenticated(req);
}

export async function hostAsDevice(): Promise<AuthedDevice> {
  const id = await hostDevice();
  const row = await db.raw.device.findUnique({ where: { id } });
  return {
    id,
    name: row?.name ?? 'This Desktop',
    kind: 'desktop',
    platform: row?.platform ?? process.platform,
    grants: parseGrants(row?.permissions),
  };
}

export async function listDevices() {
  const rows = await db.raw.device.findMany({
    where: { workspaceId: WORKSPACE_ID, revokedAt: null },
    orderBy: [{ kind: 'asc' }, { createdAt: 'asc' }],
  });
  const host = await hostDevice();
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind,
    platform: r.platform,
    isHost: r.id === host,
    lastSeenAt: r.lastSeenAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    permissions: parseGrants(r.permissions),
  }));
}

export async function setPermissions(deviceId: string, grants: Partial<ScopeGrants>) {
  const row = await db.raw.device.findUnique({ where: { id: deviceId } });
  if (!row || row.revokedAt) return null;
  const merged = { ...parseGrants(row.permissions), ...grants };
  const updated = await db.raw.device.update({
    where: { id: deviceId },
    data: { permissions: serialiseGrants(merged) },
  });
  return parseGrants(updated.permissions);
}

/**
 * Disconnects a device.
 *
 * The token hash is cleared as well as the revocation stamp being set. Two
 * independent reasons the credential stops working, because "revoked" that
 * depends on one boolean being read correctly everywhere is a security
 * property resting on a code review.
 */
export async function revokeDevice(deviceId: string): Promise<boolean> {
  const host = await hostDevice();
  if (deviceId === host) return false; // The machine cannot disconnect itself.
  const row = await db.raw.device.findUnique({ where: { id: deviceId } });
  if (!row || row.revokedAt) return false;
  await db.raw.device.update({
    where: { id: deviceId },
    data: { revokedAt: new Date(), tokenHash: null, tokenVersion: { increment: 1 } },
  });
  /* The connections it already holds end now, not at their next request. */
  for (const fn of revokeHooks) { try { fn(deviceId); } catch { /* a hook must not undo the revocation */ } }
  return true;
}

const revokeHooks = new Set<(deviceId: string) => void>();
/** Called with a device id when it is revoked or its permissions change, so open streams and sockets can be closed. */
export function onDeviceChanged(fn: (deviceId: string) => void): () => void { revokeHooks.add(fn); return () => revokeHooks.delete(fn); }
export function deviceChanged(deviceId: string) { for (const fn of revokeHooks) { try { fn(deviceId); } catch { /* as above */ } } }

export function hasScope(device: AuthedDevice | undefined, scope: Scope): boolean {
  if (!device) return false;
  return device.grants[scope] === true;
}
