import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { WindowsPowerProvider } from './windows.js';
import { MacOSPowerProvider } from './macos.js';
import { LinuxPowerProvider } from './linux.js';
import { selfWakeArmed, selfWakeTargets } from './wol.js';

const run = promisify(execFile);
import {
  EXPECTED_STATE, PowerUnsupported,
  type PowerCapability, type PowerOperation, type PowerProvider,
  type PowerRequest, type PowerState,
} from './types.js';

export * from './types.js';
export { magicPacket, parseMac, selfWakeTargets, sendMagicPacket, WakeOnLanProvider } from './wol.js';

/**
 * The power layer, assembled.
 *
 * One provider is chosen for the machine this process is running on. The
 * Wake-on-LAN provider is deliberately NOT in that chain: it cannot act on the
 * machine it is running on, and folding it in would produce a capability list
 * claiming this computer can wake itself. Its details are published separately,
 * under `wakeOnLan` below, for a client that can use them.
 */

function chooseProvider(): PowerProvider | null {
  switch (process.platform) {
    case 'win32': return new WindowsPowerProvider();
    case 'darwin': return new MacOSPowerProvider();
    case 'linux': return new LinuxPowerProvider();
    default: return null;
  }
}

const provider = chooseProvider();

const UNSUPPORTED_PLATFORM =
  `Sakhi does not know how to control power on ${process.platform}.`;

/**
 * What this machine was last asked to become, and when.
 *
 * This is the only claim the desktop can honestly make about its own sleep or
 * shutdown: it can report the request and the time of it. It cannot report
 * arrival, because arriving means it is no longer running to report anything.
 *
 * In memory on purpose. A shutdown ends this process, so persisting it would
 * describe a machine that has since been switched back on — and the row would
 * be read by the very boot that disproves it. The phone keeps its own copy,
 * which is the copy that survives, because the phone is the device still
 * running when this one is not.
 */
let intent: { state: PowerState; operation: PowerOperation; at: string } | null = null;

export function lastPowerIntent() {
  return intent;
}

/**
 * The state of this machine as it can actually be observed from inside it.
 *
 * The process runs whether the machine is online or merely locked — sleep and
 * shutdown are the states the *phone* infers when it can no longer reach this
 * server, which is why the rest of the model lives in `types.ts`.
 *
 * `locked` is the one live state this process CAN see, and now does: on
 * Windows a session lock brings up `LogonUI.exe` on the secure desktop, and
 * its presence is a reliable, unprivileged signal that the machine is locked.
 * The difference matters to a phone deciding whether typing into the desktop
 * can land — and to showing the lock control as the current state rather than
 * an action that has already happened. The check is via the signed `tasklist`,
 * so Smart App Control does not block it the way it blocks screen capture.
 */
export async function observedState(): Promise<PowerState> {
  if (process.platform !== 'win32') return 'online';
  return (await isWindowsLocked()) ? 'locked' : 'online';
}

export async function isWindowsLocked(): Promise<boolean> {
  try {
    const { stdout } = await run(
      'tasklist',
      ['/FI', 'IMAGENAME eq LogonUI.exe', '/NH', '/FO', 'CSV'],
      { windowsHide: true, timeout: 5_000 },
    );
    return /logonui\.exe/i.test(stdout);
  } catch {
    /* If the query itself fails, do not invent a lock — a machine wrongly
       shown as locked is worse than one shown online, since online at least
       lets the controls be tried. */
    return false;
  }
}

export interface PowerStatus {
  /** The provider acting on this machine, or null on an unsupported platform. */
  provider: string | null;
  platform: NodeJS.Platform;
  state: PowerState;
  capabilities: PowerCapability[];
  /** The last thing this machine was asked to do to itself, if anything. */
  intent: { state: PowerState; operation: PowerOperation; at: string } | null;
  wakeOnLan: {
    /**
     * False on the browser client, and the reason says why. Kept as structured
     * data rather than a thrown error because the phone renders the reason.
     */
    availableFromThisApp: false;
    reason: string;
    /** This machine's own wake details, for a client that can open a socket. */
    targets: { mac: string; address: string; broadcast: string; interface: string }[];
    /** Whether the network card is configured to wake. null means unknown. */
    armed: boolean | null;
  };
}

export async function powerStatus(): Promise<PowerStatus> {
  const [capabilities, armed] = await Promise.all([
    provider
      ? provider.capabilities()
      : Promise.resolve(
          (['lock', 'sleep', 'hibernate', 'restart', 'shutdown', 'cancel', 'wake'] as PowerOperation[])
            .map((operation) => ({ operation, supported: false, reason: UNSUPPORTED_PLATFORM }))
        ),
    selfWakeArmed(),
  ]);

  return {
    provider: provider?.id ?? null,
    platform: process.platform,
    state: await observedState(),
    capabilities,
    intent,
    wakeOnLan: {
      availableFromThisApp: false,
      reason:
        'Sakhi is served by this computer, so when it is off there is nothing for your phone ' +
        'to send a wake request to. A magic packet has to come from a device that is already ' +
        'on the network — the Sakhi mobile app can send one; a web browser cannot open the ' +
        'kind of connection it needs.',
      targets: selfWakeTargets(),
      armed,
    },
  };
}

export async function can(operation: PowerOperation): Promise<PowerCapability> {
  const status = await powerStatus();
  return (
    status.capabilities.find((c) => c.operation === operation) ?? {
      operation,
      supported: false,
      reason: UNSUPPORTED_PLATFORM,
    }
  );
}

/**
 * Carries out a power operation on this machine.
 *
 * The intent is recorded BEFORE the provider is called. For sleep and shutdown
 * there is no "after": the process may not survive long enough to write
 * anything, and an intent written only on success would be missing in exactly
 * the cases it exists for.
 */
export async function performPower(request: PowerRequest): Promise<{ expected: PowerState }> {
  if (!provider) throw new PowerUnsupported(request.operation, UNSUPPORTED_PLATFORM);

  const capability = await can(request.operation);
  if (!capability.supported) {
    throw new PowerUnsupported(request.operation, capability.reason ?? UNSUPPORTED_PLATFORM);
  }

  const expected = EXPECTED_STATE[request.operation];
  intent = { state: expected, operation: request.operation, at: new Date().toISOString() };

  try {
    await provider.perform(request);
  } catch (e) {
    /* It did not happen, so the intent must not stand — otherwise a failed
       shutdown leaves the phone showing a computer it thinks is off. */
    intent = null;
    throw e;
  }

  return { expected };
}
