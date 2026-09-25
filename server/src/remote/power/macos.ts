import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import {
  PowerFailed, PowerUnsupported,
  type PowerCapability, type PowerOperation, type PowerProvider, type PowerRequest,
} from './types.js';

const run = promisify(execFile);

/**
 * Power control on macOS.
 *
 * Restart and shutdown go through System Events rather than `shutdown -r`,
 * because the AppleScript route asks running applications to save first and
 * does not need root. The trade is that macOS may show the user a prompt if an
 * application refuses — which is the correct outcome for a machine someone
 * else is sitting at, and is reported rather than forced.
 */

const CGSESSION =
  '/System/Library/CoreServices/Menu Extras/User.menu/Contents/Resources/CGSession';

let lockSupported: boolean | null = null;

/**
 * Whether the session-switch binary is present.
 *
 * Apple has moved it before, and on a machine where it is gone the lock button
 * would fail silently. Checked once, reported as a reason rather than a crash.
 */
async function canLock(): Promise<boolean> {
  if (lockSupported !== null) return lockSupported;
  lockSupported = await fs.access(CGSESSION).then(() => true, () => false);
  return lockSupported;
}

export class MacOSPowerProvider implements PowerProvider {
  readonly id = 'os-macos';
  readonly label = 'macOS';

  async capabilities(): Promise<PowerCapability[]> {
    const lock = await canLock();
    return [
      {
        operation: 'lock',
        supported: lock,
        reason: lock ? undefined : 'This version of macOS does not expose the session-lock helper.',
      },
      { operation: 'sleep', supported: true },
      {
        operation: 'hibernate',
        supported: false,
        reason: 'macOS manages hibernation itself; it is not a command an application can issue.',
      },
      { operation: 'restart', supported: true },
      { operation: 'shutdown', supported: true },
      {
        operation: 'cancel',
        supported: false,
        reason: 'macOS shutdowns take effect immediately, so there is nothing to call off.',
      },
      {
        operation: 'wake',
        supported: false,
        reason: 'A running operating system cannot wake a computer that is already awake.',
      },
    ];
  }

  async perform(request: PowerRequest): Promise<void> {
    switch (request.operation) {
      case 'lock': {
        if (!(await canLock())) {
          throw new PowerUnsupported('lock', 'This version of macOS does not expose the session-lock helper.');
        }
        await this.exec('lock', CGSESSION, ['-suspend']);
        return;
      }

      case 'sleep':
        await this.exec('sleep', 'pmset', ['sleepnow']);
        return;

      case 'restart':
        await this.exec('restart', 'osascript', ['-e', 'tell application "System Events" to restart']);
        return;

      case 'shutdown':
        await this.exec('shutdown', 'osascript', ['-e', 'tell application "System Events" to shut down']);
        return;

      case 'hibernate':
        throw new PowerUnsupported(
          'hibernate',
          'macOS manages hibernation itself; it is not a command an application can issue.'
        );

      case 'cancel':
        throw new PowerUnsupported(
          'cancel',
          'macOS shutdowns take effect immediately, so there is nothing to call off.'
        );

      case 'wake':
        throw new PowerUnsupported(
          'wake',
          'A running operating system cannot wake a computer that is already awake.'
        );
    }
  }

  private async exec(op: PowerOperation, file: string, args: string[]): Promise<void> {
    try {
      await run(file, args, { timeout: 15_000 });
    } catch (e) {
      const err = e as Error & { stderr?: string };
      throw new PowerFailed(op, (err.stderr || err.message || 'macOS refused the request.').trim());
    }
  }
}
