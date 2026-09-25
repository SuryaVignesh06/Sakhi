import dgram from 'node:dgram';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  PowerFailed, PowerUnsupported,
  type PowerCapability, type PowerProvider, type PowerRequest,
} from './types.js';

const run = promisify(execFile);

/**
 * Wake-on-LAN.
 *
 * Read the limitation before the code, because it is the whole shape of this
 * file.
 *
 * Sakhi is local-first: the desktop is what serves the phone's app. So when
 * the desktop is off, the phone has nothing to send a wake request *to*. This
 * provider therefore cannot be the thing that wakes this computer on the
 * phone's behalf — that is not a bug to fix later, it follows from there being
 * no cloud relay.
 *
 * What it can honestly do, and does:
 *
 *   1. Wake a DIFFERENT machine on the LAN, on request — a second desktop, a
 *      home server. That is a real capability with a real caller.
 *   2. Publish this machine's own wake details (MAC address and broadcast
 *      address) to a paired device, so a client that can open a UDP socket —
 *      a native mobile app, not a browser — can send the packet itself while
 *      the desktop is off.
 *
 * The browser client cannot do (2): a web page has no UDP. It is told so, by
 * name, rather than shown a Wake button that does nothing.
 */

export interface WakeTarget {
  /** Any common spelling: aa:bb:cc:dd:ee:ff, AA-BB-CC-DD-EE-FF, aabbccddeeff. */
  mac: string;
  /** Defaults to the LAN broadcast address for the interface that MAC is on. */
  broadcast?: string;
  /** 9 is the discard port and the convention; 7 also works on some firmware. */
  port?: number;
}

/** Parses a MAC in any of the usual spellings into its six bytes. */
export function parseMac(mac: string): Buffer {
  const hex = String(mac).replace(/[^0-9a-f]/gi, '');
  if (hex.length !== 12) {
    throw new PowerFailed('wake', `“${mac}” is not a MAC address.`);
  }
  return Buffer.from(hex, 'hex');
}

/**
 * The magic packet: six 0xFF bytes, then the target MAC sixteen times.
 *
 * 102 bytes, defined by AMD in 1995 and unchanged since. There is no
 * authentication in it, which is why it only works inside a LAN.
 */
export function magicPacket(mac: string): Buffer {
  const addr = parseMac(mac);
  const parts: Buffer[] = [Buffer.alloc(6, 0xff)];
  for (let i = 0; i < 16; i++) parts.push(addr);
  return Buffer.concat(parts);
}

/**
 * This machine's own wake details, so a native client can store them.
 *
 * Returns every non-internal IPv4 interface that has a MAC, because which one
 * the router will carry the packet on is not knowable from here.
 */
export function selfWakeTargets(): { mac: string; address: string; broadcast: string; interface: string }[] {
  const out: { mac: string; address: string; broadcast: string; interface: string }[] = [];
  for (const [name, ifaces] of Object.entries(os.networkInterfaces())) {
    for (const i of ifaces ?? []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      if (!i.mac || i.mac === '00:00:00:00:00:00') continue;
      if (i.address.startsWith('169.254.')) continue;
      out.push({ mac: i.mac, address: i.address, broadcast: broadcastFor(i.address, i.netmask), interface: name });
    }
  }
  return out;
}

/** The directed broadcast address for an interface, from its address and mask. */
function broadcastFor(address: string, netmask: string): string {
  const a = address.split('.').map(Number);
  const m = netmask.split('.').map(Number);
  if (a.length !== 4 || m.length !== 4 || [...a, ...m].some((n) => !Number.isFinite(n))) {
    return '255.255.255.255';
  }
  return a.map((octet, i) => (octet & m[i]) | (~m[i] & 0xff)).join('.');
}

/** Sends one magic packet. Fire-and-forget by nature: nothing acknowledges it. */
export async function sendMagicPacket(target: WakeTarget): Promise<{ broadcast: string; port: number }> {
  const packet = magicPacket(target.mac);
  const port = target.port ?? 9;
  const broadcast = target.broadcast ?? selfWakeTargets()[0]?.broadcast ?? '255.255.255.255';

  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    const fail = (e: Error) => {
      socket.close();
      reject(new PowerFailed('wake', e.message));
    };

    socket.once('error', fail);
    socket.bind(() => {
      try {
        socket.setBroadcast(true);
      } catch (e) {
        return fail(e as Error);
      }
      /* Sent three times, a few milliseconds apart. A magic packet is
         unacknowledged UDP to a network card that is only half awake; one
         dropped frame is the single most common reason Wake-on-LAN "does not
         work", and three packets cost nothing. */
      let sent = 0;
      const shoot = () => {
        socket.send(packet, 0, packet.length, port, broadcast, (err) => {
          if (err) return fail(err);
          if (++sent < 3) return setTimeout(shoot, 40);
          socket.close();
          resolve({ broadcast, port });
        });
      };
      shoot();
    });
  });
}

/**
 * Whether this machine's own network card is configured to be woken.
 *
 * Reported, not assumed. On Windows the driver answers; elsewhere the answer
 * needs root or a driver-specific tool, so it is left unknown rather than
 * guessed — an unknown that says so is more useful than a confident wrong yes.
 */
export async function selfWakeArmed(): Promise<boolean | null> {
  if (process.platform !== 'win32') return null;
  try {
    const { stdout } = await run(
      'powershell.exe',
      [
        '-NoProfile', '-NonInteractive', '-Command',
        '(Get-CimInstance -ClassName MSPower_DeviceWakeEnable -Namespace root/wmi | ' +
        'Where-Object { $_.Enable -eq $true } | Measure-Object).Count',
      ],
      { windowsHide: true, timeout: 8000 }
    );
    return Number(stdout.trim()) > 0;
  } catch {
    return null;
  }
}

/**
 * The provider face of Wake-on-LAN.
 *
 * `wake` is the only operation it has. Everything else belongs to a running
 * operating system, and saying so is more useful than a silent false.
 */
export class WakeOnLanProvider implements PowerProvider {
  readonly id = 'wake-on-lan';
  readonly label = 'Wake-on-LAN';

  constructor(private readonly target?: WakeTarget) {}

  async capabilities(): Promise<PowerCapability[]> {
    const reason = 'Wake-on-LAN can only wake a machine, not change the state of one that is running.';
    const haveTarget = Boolean(this.target?.mac);
    return [
      {
        operation: 'wake',
        supported: haveTarget,
        reason: haveTarget
          ? undefined
          : 'No MAC address has been recorded for the machine to wake.',
      },
      { operation: 'lock', supported: false, reason },
      { operation: 'sleep', supported: false, reason },
      { operation: 'hibernate', supported: false, reason },
      { operation: 'restart', supported: false, reason },
      { operation: 'shutdown', supported: false, reason },
      { operation: 'cancel', supported: false, reason },
    ];
  }

  async perform(request: PowerRequest): Promise<void> {
    if (request.operation !== 'wake') {
      throw new PowerUnsupported(
        request.operation,
        'Wake-on-LAN can only wake a machine, not change the state of one that is running.'
      );
    }
    if (!this.target?.mac) {
      throw new PowerUnsupported('wake', 'No MAC address has been recorded for the machine to wake.');
    }
    await sendMagicPacket(this.target);
  }
}
