import os from 'node:os';
import { db } from '../db/client.js';

/**
 * Who this machine is, and what workspace it hosts.
 *
 * Sakhi is local-first: there is no cloud account, so the desktop that holds
 * the SQLite file *is* the workspace. This module is the one place that fact
 * is written down — everything else asks it for the workspace id and the host
 * device id rather than assuming "default".
 */

export const WORKSPACE_ID = 'default';

/** Cached after the first call; the row never changes during a run. */
let hostDeviceId: string | null = null;

function prettyHostName(): string {
  const raw = os.hostname().replace(/\.local$/i, '');
  const user = os.userInfo().username;
  // "SURYA-PC" reads worse than "Surya's Desktop", and the device list is a
  // thing the user reads rather than a thing the machine parses.
  if (user && /^[a-z]+$/i.test(user)) {
    const name = user.charAt(0).toUpperCase() + user.slice(1);
    return `${name}'s Desktop`;
  }
  return `${raw} Desktop`;
}

function platformLabel(): string {
  switch (process.platform) {
    case 'win32': return `Windows ${os.release().startsWith('10.0.2') ? '11' : ''}`.trim();
    case 'darwin': return 'macOS';
    case 'linux': return 'Linux';
    default: return process.platform;
  }
}

/**
 * Ensures the workspace row and the host device row exist.
 *
 * Safe to call repeatedly — it is called on boot and again lazily by anything
 * that needs an id before boot has finished.
 */
export async function ensureWorkspace(): Promise<string> {
  if (hostDeviceId) return hostDeviceId;

  await db.raw.workspace.upsert({
    where: { id: WORKSPACE_ID },
    update: {},
    create: { id: WORKSPACE_ID, name: 'My Workspace' },
  });

  /* The host is looked up by kind rather than by a fixed id so that renaming
     the machine does not create a second desktop in the device list. */
  const existing = await db.raw.device.findFirst({
    where: { workspaceId: WORKSPACE_ID, kind: 'desktop', revokedAt: null },
    orderBy: { createdAt: 'asc' },
  });

  if (existing) {
    hostDeviceId = existing.id;
    await db.raw.device.update({
      where: { id: existing.id },
      data: { name: prettyHostName(), platform: platformLabel(), lastSeenAt: new Date() },
    });
    return hostDeviceId;
  }

  const created = await db.raw.device.create({
    data: {
      workspaceId: WORKSPACE_ID,
      name: prettyHostName(),
      kind: 'desktop',
      platform: platformLabel(),
      lastSeenAt: new Date(),
      /* The host grants itself everything. It is the machine the user is
         sitting at; a permission prompt to let a computer use itself would be
         theatre. Phones get the conservative defaults instead. */
      permissions: JSON.stringify({
        browser: true, keyboard: true, mouse: true, screen: true,
        screenshot: true, apps: true, files: false, clipboard: true,
      }),
    },
  });
  hostDeviceId = created.id;
  return hostDeviceId;
}

/** The host device row id. Throws only if the database is unreachable. */
export async function hostDevice(): Promise<string> {
  return hostDeviceId ?? (await ensureWorkspace());
}

/**
 * The LAN addresses a phone can reach this machine on.
 *
 * localhost is useless in a QR code — the phone would dial itself. Loopback
 * and link-local (169.254.x) are filtered for the same reason: they are
 * addresses the phone cannot route to.
 */
export function lanAddresses(): string[] {
  const n = networkFacts();
  return [...n.lan, ...n.tunnel];
}

/* Adapters that exist only inside this machine: a phone can never reach them. */
const VIRTUAL = /vethernet|virtualbox|vmware|hyper-v|docker|wsl|loopback|bluetooth|npcap|host-only/i;
const TUNNEL = /vpn|tun\b|tap\b|wintun|wireguard|tailscale|zerotier|hamachi|hotspot ?shield|nord|proton|openvpn|warp|ppp/i;

export interface NetworkFacts {
  /** Addresses on a real wifi or wired network — the ones a phone on that network can reach. */
  lan: string[];
  /** Addresses that belong to a VPN tunnel. Reachable only from a phone on the same VPN. */
  tunnel: string[];
  /** The VPN adapter's name while one is connected, for saying so on screen. */
  vpn: string | null;
}

/**
 * Which of this machine's addresses a phone could actually use.
 *
 * "Any address that is not loopback" was the old answer, and it is how a
 * pairing QR came to carry a VPN adapter's address: the wifi had dropped, the
 * tunnel adapter still had one, and the phone was sent to an address that
 * exists only inside this computer. A tunnel is told apart by its adapter —
 * no hardware address, or a VPN's name — and by the carrier-grade range VPNs
 * hand out (100.64.0.0/10). Order is fixed, so the QR does not change when
 * the system lists its adapters differently.
 */
export function networkFacts(interfaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces()): NetworkFacts {
  const lan: string[] = [], tunnel: string[] = [];
  let vpn: string | null = null;
  for (const [name, ifaces] of Object.entries(interfaces)) {
    for (const i of ifaces ?? []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      if (i.address.startsWith('169.254.')) continue;
      if (VIRTUAL.test(name)) continue;
      const cgnat = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(i.address);
      if (TUNNEL.test(name) || cgnat || !i.mac || i.mac === '00:00:00:00:00:00') { tunnel.push(i.address); vpn ??= name; }
      else lan.push(i.address);
    }
  }
  /* The usual home and hotspot range first, then the other private ranges. */
  const rank = (a: string) =>
    a.startsWith('192.168.') ? 0 : a.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(a) ? 2 : 3;
  const order = (a: string, b: string) => rank(a) - rank(b) || a.localeCompare(b, 'en', { numeric: true });
  return { lan: lan.sort(order), tunnel: tunnel.sort(order), vpn };
}

/** The base URL a phone should open, or null when this machine is not on a LAN. */
export function lanBaseUrl(uiPort: number): string | null {
  const ip = lanAddresses()[0];
  return ip ? `http://${ip}:${uiPort}` : null;
}
