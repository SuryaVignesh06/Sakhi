import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  PowerFailed, PowerUnsupported,
  type PowerCapability, type PowerOperation, type PowerProvider, type PowerRequest,
} from './types.js';

const run = promisify(execFile);

/**
 * Power control on Windows.
 *
 * Everything goes through `execFile` with an argument array. No parameter from
 * a phone reaches any of these commands: the only caller-supplied values are a
 * delay, which is clamped to a number, and a boolean. That is deliberate — a
 * power command assembled from remote text would be the one place in this
 * codebase where a sentence could become a shell.
 */

/**
 * Whether hibernation is actually available.
 *
 * `powercfg /a` reports what the firmware and the current configuration allow.
 * Hibernation is off by default on many laptops with modern standby, and a
 * Hibernate button that silently does nothing is worse than no button.
 *
 * Cached: it is a firmware and policy fact, not something that changes while
 * the process runs.
 */
let hibernateSupported: boolean | null = null;

async function canHibernate(): Promise<boolean> {
  if (hibernateSupported !== null) return hibernateSupported;
  try {
    const { stdout } = await run('powercfg', ['/a'], { windowsHide: true, timeout: 5000 });
    /* The report lists available states first, then an "unavailable" section.
       Only the part before that heading counts as available. */
    const available = stdout.split(/The following sleep states are not available/i)[0];
    hibernateSupported = /Hibernate/i.test(available);
  } catch {
    hibernateSupported = false;
  }
  return hibernateSupported;
}

/** Seconds, clamped. `shutdown /t` rejects anything outside 0–315360000. */
function delay(request: PowerRequest, fallback: number): number {
  const raw = request.delaySeconds;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(0, Math.min(600, Math.round(raw)));
}

export class WindowsPowerProvider implements PowerProvider {
  readonly id = 'os-windows';
  readonly label = 'Windows';

  async capabilities(): Promise<PowerCapability[]> {
    const hibernate = await canHibernate();
    return [
      { operation: 'lock', supported: true },
      { operation: 'sleep', supported: true },
      {
        operation: 'hibernate',
        supported: hibernate,
        reason: hibernate ? undefined : 'Hibernation is turned off on this computer.',
      },
      { operation: 'restart', supported: true },
      { operation: 'shutdown', supported: true },
      { operation: 'cancel', supported: true },
      {
        operation: 'wake',
        supported: false,
        reason: 'A running operating system cannot wake a computer that is already awake.',
      },
    ];
  }

  async perform(request: PowerRequest): Promise<void> {
    switch (request.operation) {
      case 'lock':
        /* The documented way, and the only one that does not depend on a
           desktop session policy: user32's own LockWorkStation. */
        await this.exec('lock', 'rundll32.exe', ['user32.dll,LockWorkStation']);
        return;

      case 'sleep':
        /* Not `rundll32 powrprof.dll,SetSuspendState`: that one hibernates
           instead of sleeping whenever hibernation is enabled, which is the
           opposite of what the user pressed. SetSuspendState('Suspend', …)
           asks for sleep specifically.

           The second argument is `force`, and it must be TRUE. With false,
           Windows merely *requests* sleep and any application may veto it
           silently — a media player, a browser holding an audio/display power
           request, a backup mid-flight. The user then taps Sleep on their phone,
           nothing happens, and nothing anywhere says why. That is exactly the
           "sleep does not work" symptom, and it is far more likely on a Modern
           Standby (S0) laptop, where the machine stays network-connected and
           background work is normal. Forcing suspends without asking.

           Not awaited to completion either — see `launch` below. */
        await this.launch('sleep', 'powershell.exe', [
          '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
          "Add-Type -AssemblyName System.Windows.Forms; " +
          "[System.Windows.Forms.Application]::SetSuspendState('Suspend', $true, $false)",
        ]);
        return;

      case 'hibernate': {
        if (!(await canHibernate())) {
          throw new PowerUnsupported('hibernate', 'Hibernation is turned off on this computer.');
        }
        await this.exec('hibernate', 'shutdown', ['/h']);
        return;
      }

      case 'restart':
        await this.exec('restart', 'shutdown', [
          '/r', '/t', String(delay(request, 5)),
          ...(request.force ? ['/f'] : []),
        ]);
        return;

      case 'shutdown':
        await this.exec('shutdown', 'shutdown', [
          '/s', '/t', String(delay(request, 5)),
          ...(request.force ? ['/f'] : []),
        ]);
        return;

      case 'cancel':
        /* Only meaningful while a timed shutdown is pending, which is exactly
           why the shutdown above carries a delay. Windows returns 1116 when
           there is nothing to abort; that is reported as the plain fact it is
           rather than as a failure. */
        try {
          await this.exec('cancel', 'shutdown', ['/a']);
        } catch (e) {
          if (/1116/.test((e as Error).message)) {
            throw new PowerFailed('cancel', 'There was no shutdown waiting to be called off.');
          }
          throw e;
        }
        return;

      case 'wake':
        throw new PowerUnsupported(
          'wake',
          'A running operating system cannot wake a computer that is already awake.'
        );
    }
  }

  /**
   * Starts a command and waits only long enough to see it fail.
   *
   * `SetSuspendState` does not return when the machine goes to sleep — it
   * returns when the machine WAKES UP, which may be tomorrow. Awaiting it the
   * ordinary way meant the 15-second timeout fired, the action was recorded as
   * failed, and the phone showed "that did not work" about a computer that was
   * asleep exactly as asked.
   *
   * So: launch it, and give it a moment. An error inside that moment is a real
   * error — PowerShell missing, the assembly unavailable, the request refused
   * — and is reported. Silence is success, because the next thing that happens
   * is the machine suspending.
   */
  private launch(op: PowerOperation, file: string, args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = execFile(file, args, { windowsHide: true }, () => {
        /* Callback ignored: by the time it runs the machine has already been
           asleep and woken again, and nothing is left that wants the result. */
      });

      const settle = setTimeout(() => {
        child.removeAllListeners('error');
        child.removeAllListeners('exit');
        resolve();
      }, 1200);

      child.once('error', (e) => {
        clearTimeout(settle);
        reject(new PowerFailed(op, e.message));
      });

      child.once('exit', (code) => {
        if (code === 0 || code === null) return; // Slept, or still going.
        clearTimeout(settle);
        reject(new PowerFailed(op, `Windows refused the request (exit code ${code}).`));
      });
    });
  }

  private async exec(op: PowerOperation, file: string, args: string[]): Promise<void> {
    try {
      await run(file, args, { windowsHide: true, timeout: 15_000 });
    } catch (e) {
      const err = e as Error & { stderr?: string };
      throw new PowerFailed(
        op,
        (err.stderr || err.message || 'The operating system refused the request.').trim()
      );
    }
  }
}
