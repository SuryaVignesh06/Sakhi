import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/**
 * Remote unlock — signing in to the Windows lock screen from the phone, with
 * the PIN or the password.
 *
 * ── The three ways in ──
 *
 * A laptop with Windows Hello set up has three sign-in methods: fingerprint,
 * PIN and password. The lock screen shows ONE of them — usually the last one
 * used, and after a fingerprint sign-in that is the fingerprint prompt, which
 * has no text field at all. Typing a password into that screen does nothing,
 * which is exactly what the first version of this did.
 *
 * So the helper is told WHICH method the secret is for, and it navigates the
 * lock screen first: *Sign-in options* → the PIN or Password tile → the field,
 * using UI Automation on the secure desktop, then types. The laptop's own
 * fingerprint reader cannot be driven remotely (it needs a finger on it); the
 * phone's fingerprint stands in for it by releasing a PIN or password the
 * phone keeps in its own secure storage — that part lives in the phone app
 * and never touches this server.
 *
 * ── Why this needs a privileged helper ──
 *
 * A locked Windows session shows LogonUI on the **secure desktop**
 * (`Winsta0\Winlogon`). That desktop is deliberately walled off: a normal
 * user-level process — which is what the Sakhi server is — cannot capture it
 * (GDI returns black) and cannot inject keystrokes into it (`SendInput` goes
 * to the caller's own desktop, not Winlogon). This is the exact wall that stops
 * malware from reading a password prompt, and it stops us the same way. So the
 * old build was right that the *server* cannot unlock the machine.
 *
 * What CAN reach the secure desktop is a process running as **LocalSystem in
 * the interactive session**, which may `SetThreadDesktop(Winlogon)` and then
 * `SendInput`. That is how every remote-desktop product (TeamViewer, AnyDesk)
 * does it, and it is what our optional helper is: a tiny SYSTEM task, installed
 * once with admin rights (`scripts/install-unlock-helper.ps1`), that listens on
 * a local named pipe and types whatever password we hand it into LogonUI.
 *
 * This module is the unprivileged half. It:
 *   1. wakes the display so the password field is showing, then
 *   2. hands the password to the helper over the pipe, if the helper is there,
 *   3. or reports `needs_helper` so the phone can offer to install it.
 *
 * It NEVER stores or logs the password, and the password only ever travels the
 * loopback pipe to the helper — never to disk, never off the machine.
 *
 * ── Honest status ──
 *
 * The helper path cannot be exercised from CI or a normal dev run (it needs an
 * admin install and a genuinely locked machine), so treat it as experimental.
 * Smart App Control, if on, blocks the unsigned helper binary from running at
 * all — the same block that forces screen capture onto its slow path — so on a
 * machine with SAC on, unlock reports `needs_helper` and cannot work until SAC
 * is turned off.
 */

const PIPE_PATH = '\\\\.\\pipe\\sakhi_unlock';

/** Which lock-screen credential the secret is. */
export type UnlockMethod = 'password' | 'pin';
const PIPE_TIMEOUT_MS = 6_000;

export class UnlockUnsupported extends Error {
  code = 'unsupported' as const;
  constructor(msg: string) { super(msg); this.name = 'UnlockUnsupported'; }
}
export class UnlockNeedsHelper extends Error {
  code = 'needs_helper' as const;
  constructor(msg: string) { super(msg); this.name = 'UnlockNeedsHelper'; }
}
export class UnlockRejected extends Error {
  code = 'rejected' as const;
  constructor(msg: string) { super(msg); this.name = 'UnlockRejected'; }
}

export function unlockAvailable(): boolean {
  return process.platform === 'win32';
}

/**
 * Nudge the machine awake so LogonUI is drawn and the password field is live
 * before we type. A lone key press on our own desktop won't reach Winlogon,
 * but the monitor-wake it triggers does apply to the whole session, and the
 * helper needs the field present to type into. Best-effort; failure is ignored.
 */
async function wakeDisplay(): Promise<void> {
  try {
    await run('powershell', [
      '-NoProfile', '-NonInteractive', '-Command',
      // A no-op keystroke (F15, which nothing binds) wakes the display without
      // disturbing anything if the machine is already awake.
      "$s=New-Object -ComObject WScript.Shell; $s.SendKeys([char]0x7E)",
    ], { windowsHide: true, timeout: 4_000 });
  } catch { /* waking is a nicety, not a requirement */ }
}

/**
 * True if the SYSTEM helper service is installed and running.
 *
 * This used to open the helper's pipe and hang up. The helper reads every
 * connection as a sign-in request, so each probe — including every status
 * refresh from the phone — started an empty sign-in ("secretLength=0" in
 * C:\ProgramData\Sakhi\unlock.log), and the helper was busy with it when the
 * real request arrived. The service's own status answers the question without
 * touching the pipe.
 */
let presentCache: { at: number; ok: boolean } | null = null;
export async function helperPresent(): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  if (presentCache && Date.now() - presentCache.at < 10_000) return presentCache.ok;
  let ok = false;
  try {
    const { stdout } = await run('sc.exe', ['query', 'SakhiUnlock'], { windowsHide: true, timeout: 4_000 });
    ok = /STATE\s+:\s+\d+\s+RUNNING/i.test(stdout);
  } catch { ok = false; }
  presentCache = { at: Date.now(), ok };
  return ok;
}

/**
 * Send the password to the helper over the loopback pipe and wait for its
 * verdict. The helper answers a single JSON line: `{"ok":true}` on a successful
 * sign-in, or `{"ok":false,"error":"…"}` (e.g. a wrong password).
 */
function sendToHelper(method: UnlockMethod, secret: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(PIPE_PATH);
    let buf = '';
    const fail = (e: Error) => { sock.destroy(); reject(e); };
    const timer = setTimeout(() => fail(new UnlockNeedsHelper('The unlock helper did not respond.')), PIPE_TIMEOUT_MS);

    sock.once('connect', () => {
      /* `password` is kept alongside `method`/`secret` so a helper built from
         the previous source still signs in with a password. */
      sock.write(JSON.stringify({ method, secret, password: secret }) + '\n');
    });
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      clearTimeout(timer);
      sock.destroy();
      try {
        const res = JSON.parse(buf.slice(0, nl)) as { ok?: boolean; error?: string };
        if (res.ok) resolve();
        else reject(new UnlockRejected(res.error || 'Windows would not accept that password.'));
      } catch {
        reject(new UnlockRejected('The unlock helper sent something unexpected.'));
      }
    });
    sock.once('error', () => { clearTimeout(timer); reject(new UnlockNeedsHelper('The unlock helper is not running.')); });
  });
}

/**
 * Attempt to unlock this computer with the given PIN or password.
 *
 * Throws {@link UnlockUnsupported} off Windows, {@link UnlockNeedsHelper} when
 * the privileged helper is not installed/running, and {@link UnlockRejected}
 * when the helper ran but Windows refused the credential.
 */
export async function unlock(secret: string, method: UnlockMethod = 'password'): Promise<void> {
  if (!unlockAvailable()) {
    throw new UnlockUnsupported('Remote unlock is available on Windows only for now.');
  }
  if (!secret) throw new UnlockRejected(method === 'pin' ? 'No PIN was provided.' : 'No password was provided.');
  if (method === 'pin' && (secret.length < 4 || /[\r\n\t]/.test(secret))) {
    /* Windows Hello PINs may carry letters and symbols when "Include letters
       and symbols" is on, so only length and control characters are checked. */
    throw new UnlockRejected('A Windows Hello PIN is at least four characters.');
  }

  if (!(await helperPresent())) {
    throw new UnlockNeedsHelper(
      'Remote unlock needs the one-time Sakhi unlock helper installed on this ' +
      'computer (it runs the sign-in with system rights, which Windows requires ' +
      'to reach the lock screen).',
    );
  }

  await wakeDisplay();
  await sendToHelper(method, secret);
}
