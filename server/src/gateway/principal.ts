import os from 'node:os';
import type { Principal } from './types.js';

/**
 * Who is asking.
 *
 * A principal is derived from the session a request arrived on — the event
 * channel its route opened, the device row its bearer token resolved to — and
 * never from a field in the request body or a tool call. An agent has no way
 * to describe itself as someone more trusted, because nothing it writes is
 * read here.
 *
 * Channels are named by server code:
 *   main, ctx:<thread>          the person at this computer
 *   mobile:<deviceId>:<turn>    a paired phone, driving the desktop assistant
 *   job:<jobId>                 a scheduled task, with nobody watching
 */

export const LOCAL_USER: Principal = { kind: 'user', id: 'local-user', label: 'You (this computer)', interactive: true };

export const UNAUTHENTICATED: Principal = {
  kind: 'unauthenticated', id: 'unknown', label: 'Unauthenticated request', interactive: false,
};

interface DeviceRow { id: string; name: string; permissions: string | null; revokedAt: Date | null }

/** Swapped out in tests; in the app this reads the device table. */
let lookupDevice: (id: string) => Promise<DeviceRow | null> = async (id) => {
  const { db } = await import('../db/client.js');
  return db.raw.device.findUnique({ where: { id } }) as Promise<DeviceRow | null>;
};
export function setDeviceLookup(fn: typeof lookupDevice) { lookupDevice = fn; }

/**
 * A device principal with its CURRENT grants.
 *
 * Read from the database at the moment of the decision, not carried from when
 * the turn started: switching a phone's file access off on the desktop takes
 * effect on the very next tool call, including for a turn already running.
 */
export async function devicePrincipal(deviceId: string): Promise<Principal> {
  try {
    const row = await lookupDevice(deviceId);
    if (!row || row.revokedAt) return { ...UNAUTHENTICATED, id: deviceId, label: 'A disconnected device' };
    const { parseGrants } = await import('../devices/permissions.js');
    return { kind: 'device', id: row.id, label: row.name, scopes: parseGrants(row.permissions), interactive: true };
  } catch {
    /* A database that cannot be read is not a reason to trust the caller. */
    return { ...UNAUTHENTICATED, id: deviceId, label: 'A device that could not be verified' };
  }
}

export async function principalForChannel(channel: string | undefined): Promise<Principal> {
  const c = channel ?? 'main';
  if (c.startsWith('job:')) {
    return { kind: 'scheduled-job', id: c.slice(4) || 'job', label: 'Scheduled task', interactive: false };
  }
  if (c.startsWith('mobile:')) {
    const deviceId = c.split(':')[1] ?? '';
    return deviceId ? devicePrincipal(deviceId) : UNAUTHENTICATED;
  }
  if (c.startsWith('unauth:')) return UNAUTHENTICATED;
  return LOCAL_USER;
}

/**
 * Is this HTTP request from this computer?
 *
 * Loopback, or one of this machine's own interface addresses — the desktop
 * app opened through its LAN address is still the desktop app. A different
 * machine cannot complete a TCP handshake from an address that routes back
 * here, so the source address is a sound test on a local network.
 */
export function isLocalRequest(req: { ip?: string; socket?: { remoteAddress?: string }; headers?: Record<string, unknown> }): boolean {
  /* Forwarded by the LAN listener: it reached us over loopback, and it is not local. */
  if (req.headers?.['x-sakhi-tunnel'] !== undefined) return false;
  const raw = (req.ip ?? req.socket?.remoteAddress ?? '').toLowerCase();
  const ip = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  if (ip === '::1' || ip === '127.0.0.1' || ip.startsWith('127.')) return true;
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list ?? []) if (i.address.toLowerCase() === ip) return true;
  }
  return false;
}
