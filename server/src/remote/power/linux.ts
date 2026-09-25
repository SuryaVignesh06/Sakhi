import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  PowerFailed, PowerUnsupported,
  type PowerCapability, type PowerOperation, type PowerProvider, type PowerRequest,
} from './types.js';

const run = promisify(execFile);

/**
 * Power control on Linux.
 *
 * systemd is assumed and then verified, not assumed and hoped for. On a
 * systemd machine `systemctl suspend` and friends go through logind, which
 * means they work as the logged-in user with no sudo and no polkit prompt;
 * on anything else they are simply absent, and every operation reports that
 * rather than failing at the moment the user presses the button.
 *
 * Locking is separate: it belongs to the session, not the system, and
 * `loginctl lock-session` is the only route that works across desktop
 * environments. Where it is not available the capability is reported
 * unsupported — screensaver-specific fallbacks would work on one desktop and
 * silently do nothing on the next.
 */

async function has(binary: string): Promise<boolean> {
  try {
    await run('which', [binary], { timeout: 4000 });
    return true;
  } catch {
    return false;
  }
}

let probe: Promise<{ systemctl: boolean; loginctl: boolean; hibernate: boolean }> | null = null;

function capabilities0() {
  if (!probe) {
    probe = (async () => {
      const [systemctl, loginctl] = await Promise.all([has('systemctl'), has('loginctl')]);
      /* `systemctl hibernate` exists everywhere systemd does, but it fails at
         run time without swap large enough to hold memory. logind answers the
         question up front. */
      let hibernate = false;
      if (systemctl) {
        try {
          const { stdout } = await run('systemctl', ['hibernate', '--dry-run'], { timeout: 5000 });
          hibernate = !/not supported|Failed/i.test(stdout);
        } catch {
          hibernate = false;
        }
      }
      return { systemctl, loginctl, hibernate };
    })();
  }
  return probe;
}

const NO_SYSTEMD = 'This computer does not use systemd, so Sakhi cannot control its power state.';

/* logind acts at once, so unlike Windows there is no pending shutdown waiting
   to be called off. Reported as a missing capability rather than as a button
   that reliably does nothing. */
const NO_DELAY = 'Restarts and shutdowns here take effect immediately, so there is nothing to call off.';

export class LinuxPowerProvider implements PowerProvider {
  readonly id = 'os-linux';
  readonly label = 'Linux';

  async capabilities(): Promise<PowerCapability[]> {
    const p = await capabilities0();
    const sys = (operation: PowerOperation): PowerCapability =>
      p.systemctl ? { operation, supported: true } : { operation, supported: false, reason: NO_SYSTEMD };

    return [
      p.loginctl
        ? { operation: 'lock', supported: true }
        : { operation: 'lock', supported: false, reason: 'loginctl is not available, so the session cannot be locked.' },
      sys('sleep'),
      p.hibernate
        ? { operation: 'hibernate', supported: true }
        : { operation: 'hibernate', supported: false, reason: 'Hibernation is not configured on this computer.' },
      sys('restart'),
      sys('shutdown'),
      {
        operation: 'cancel',
        supported: false,
        reason: NO_DELAY,
      },
      {
        operation: 'wake',
        supported: false,
        reason: 'A running operating system cannot wake a computer that is already awake.',
      },
    ];
  }

  async perform(request: PowerRequest): Promise<void> {
    const p = await capabilities0();

    switch (request.operation) {
      case 'lock':
        if (!p.loginctl) {
          throw new PowerUnsupported('lock', 'loginctl is not available, so the session cannot be locked.');
        }
        await this.exec('lock', 'loginctl', ['lock-session']);
        return;

      case 'sleep':
        this.requireSystemd(p.systemctl, 'sleep');
        await this.exec('sleep', 'systemctl', ['suspend']);
        return;

      case 'hibernate':
        if (!p.hibernate) {
          throw new PowerUnsupported('hibernate', 'Hibernation is not configured on this computer.');
        }
        await this.exec('hibernate', 'systemctl', ['hibernate']);
        return;

      case 'restart':
        this.requireSystemd(p.systemctl, 'restart');
        await this.exec('restart', 'systemctl', ['reboot']);
        return;

      case 'shutdown':
        this.requireSystemd(p.systemctl, 'shutdown');
        await this.exec('shutdown', 'systemctl', ['poweroff']);
        return;

      case 'cancel':
        throw new PowerUnsupported('cancel', NO_DELAY);

      case 'wake':
        throw new PowerUnsupported(
          'wake',
          'A running operating system cannot wake a computer that is already awake.'
        );
    }
  }

  private requireSystemd(ok: boolean, operation: PowerOperation): void {
    if (!ok) throw new PowerUnsupported(operation, NO_SYSTEMD);
  }

  private async exec(op: PowerOperation, file: string, args: string[]): Promise<void> {
    try {
      await run(file, args, { timeout: 15_000 });
    } catch (e) {
      const err = e as Error & { stderr?: string };
      throw new PowerFailed(op, (err.stderr || err.message || 'The system refused the request.').trim());
    }
  }
}
