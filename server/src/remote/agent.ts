import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import fs from 'node:fs/promises';
import { captureScreen } from './capture.js';
import { screenHelper, NoHelper } from './screenHelper.js';
import { inputHelper } from './inputHelper.js';
import { isWindowsLocked } from './power/index.js';
import { screenPulse } from './screenActivity.js';

/* Who is driving the input right now. The phone's own mirror marks its
   clicks 'phone', so the edge glow on the laptop says so instead of
   claiming Sakhi is at the controls. */
let inputSource: string | undefined;
export async function asInputFrom<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const prev = inputSource;
  inputSource = label;
  try { return await fn(); } finally { inputSource = prev; }
}
/* The edge glow means "Sakhi is at the controls". Your own taps from the
   phone's mirror are you, not Sakhi — they used to light it on every touch. */
const touched = () => { if (inputSource !== 'phone') screenPulse('acting', inputSource); };

const run = promisify(execFile);

/**
 * Thrown when the screen cannot be read because the machine is locked.
 *
 * Windows draws the lock screen on the secure desktop, which no ordinary
 * process may capture — GDI answers "The handle is invalid". That is not a
 * fault to retry or to dump at the user as a PowerShell stack; it is a state
 * with one cure (sign in), so it gets its own type and its own message.
 */
export class ScreenLockedError extends Error {
  readonly code = 'locked';
  constructor() {
    super('This computer is locked, so its screen cannot be shown. Unlock it to carry on mirroring.');
    this.name = 'ScreenLockedError';
  }
}

/* A lock check costs a `tasklist` spawn, so the answer is reused for a moment.
   Frames fail in bursts when locked and we do not want a process per failure. */
let lockedAt = 0;
let lockedValue = false;
async function lockedNow(): Promise<boolean> {
  const now = Date.now();
  if (now - lockedAt < 2_000) return lockedValue;
  lockedValue = await isWindowsLocked();
  lockedAt = now;
  return lockedValue;
}

/**
 * Live screen: one screen grab per request, not a persistent recorder.
 *
 * The obvious design — one PowerShell held open, streaming frames — is exactly
 * what Windows Defender's script scanner blocks: a long-lived process that
 * loops capturing the screen is, to a heuristic, a screen-recording RAT, and
 * it is killed on launch. A per-request capture is what every screenshot tool
 * does and draws no such flag. The cost is frame rate: a spawn is ~300–500ms,
 * so the phone gets a few frames a second, not video. For seeing what is on
 * the laptop and clicking things that is enough; smooth video would need a
 * signed helper the AV already trusts, which is a later, separate piece of
 * work.
 *
 * Input (below) is likewise one small process per action, for the same reason
 * and with the same MemberDefinition pattern the app's existing click uses.
 *
 * Windows only. `available()` is false elsewhere and the routes say so.
 */

class ScreenAgent {
  private size: { sw: number; sh: number } | null = null;

  available(): boolean { return process.platform === 'win32'; }

  /**
   * One capture, scaled to `width` and JPEG-encoded to a temp file, which Node
   * then reads and deletes. The capture itself runs from a named script file
   * (see capture.ts) so a security product does not mistake it for injected
   * spyware; a scanner refusing it surfaces as {@link AvBlockedError}, which
   * the route turns into a clear message on the phone.
   */
  async frame(width: number, quality: number): Promise<{ b64: string; sw: number; sh: number; jpg?: Buffer }> {
    if (!this.available()) throw new Error('Live screen mirroring is available on Windows only for now.');

    /* Fast path: the persistent native helper (~30fps). It handles its own
       compile-and-spawn and reports NoHelper when it cannot run here (no
       compiler, or Smart App Control refusing the binary), in which case we
       drop to the per-frame PowerShell capture below. A runtime failure of the
       helper (e.g. it was killed) also falls back for this frame. */
    if (screenHelper.available()) {
      try {
        const r = await screenHelper.frame(width, quality);
        this.size = { sw: r.sw, sh: r.sh };
        return r;
      } catch (e) {
        if (!(e instanceof NoHelper)) {
          /* Helper ran but failed this frame. The usual cause is that the
             machine locked: the secure desktop cannot be captured by anything
             running as the user. Falling back to PowerShell then costs a ~400ms
             process spawn only to fail the same way, every frame — which is
             what made a locked mirror feel broken rather than simply locked.
             So check once and say so instead. */
          if (await lockedNow()) throw new ScreenLockedError();
        }
      }
    }

    const dir = await this.tmpDir();
    const file = path.join(dir, `sakhi-frame-${process.pid}-${Date.now()}.jpg`);
    try {
      const { width: sw, height: sh } = await captureScreen({
        outFile: file, scriptDir: dir, width, quality, format: 'jpeg',
      });
      const buf = await fs.readFile(file);
      this.size = { sw, sh };
      return { b64: buf.toString('base64'), sw, sh, jpg: buf };
    } catch (e) {
      /* Same story as above: on a locked machine CopyFromScreen fails with
         "The handle is invalid". Report the state, not the stack trace. */
      if (await lockedNow()) throw new ScreenLockedError();
      throw e;
    } finally {
      await fs.unlink(file).catch(() => {});
    }
  }

  /**
   * The mirror's stream: the next frame that differs from the last one, or
   * null when nothing moved within `waitMs`. Without the native helper it is
   * simply a fresh frame each time (the slow PowerShell path).
   */
  async nextFrame(width: number, quality: number, waitMs: number): Promise<{ sw: number; sh: number; jpg: Buffer } | null> {
    if (screenHelper.available()) {
      try {
        const r = await screenHelper.nextFrame(width, quality, waitMs);
        if (r) this.size = { sw: r.sw, sh: r.sh };
        return r && r.jpg ? { sw: r.sw, sh: r.sh, jpg: r.jpg } : null;
      } catch (e) {
        if (!(e instanceof NoHelper) && await lockedNow()) throw new ScreenLockedError();
        if (!(e instanceof NoHelper)) throw e;
      }
    }
    const f = await this.frame(width, quality);
    return { sw: f.sw, sh: f.sh, jpg: f.jpg ?? Buffer.from(f.b64, 'base64') };
  }

  private async tmpDir(): Promise<string> {
    const dir = path.resolve(process.cwd(), '.data');
    await fs.mkdir(dir, { recursive: true });
    return dir;
  }

  /** Screen pixel size, cached from the last frame; captured fresh if unknown. */
  async screenSize(): Promise<{ sw: number; sh: number }> {
    if (this.size) return this.size;
    const f = await this.frame(64, 20);
    return { sw: f.sw, sh: f.sh };
  }

  stop() { screenHelper.stop(); }
}

export const screenAgent = new ScreenAgent();

/* ─── INPUT ───────────────────────────────────────────────────────── */

/**
 * Synthetic input, one small process per action.
 *
 * Each of these is the same MemberDefinition + `mouse_event`/`keybd_event`
 * pattern the app's existing click code uses (os.ts), which Defender allows
 * because on its own it is an ordinary macro. Keeping input OUT of the
 * capture process is the whole point — see the note at the top.
 */

function psRun(script: string, timeout = 8_000) {
  return run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout });
}

/**
 * The fast path: the resident input helper (inputHelper.ts) does each action
 * in milliseconds and in order. False means it is not available here and the
 * caller should use its PowerShell way instead.
 */
async function viaHelper(cmd: string): Promise<boolean> {
  if (!inputHelper.available()) return false;
  try {
    return !(await inputHelper.send(cmd)).startsWith('err');
  } catch {
    return false;
  }
}

/**
 * What has keyboard focus now — after a tap, whether it is a text box the
 * phone should open its keyboard for. Null when it cannot be told.
 */
export async function focusInfo(): Promise<{ editable: boolean; password?: boolean; name?: string; type?: string } | null> {
  if (!inputHelper.available()) return null;
  try {
    const j = JSON.parse(await inputHelper.send('F', 2500));
    return typeof j?.editable === 'boolean' ? j : null;
  } catch {
    return null;
  }
}

const MOUSE_MEMBERS =
  '[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);\n' +
  '[DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, int d, System.UIntPtr e);';

/* Mouse positioning is ABSOLUTE and NORMALISED, not pixel-based.
 *
 * `SetCursorPos(px, py)` takes pixels in the *virtualised* coordinate space of
 * the calling process, which on any screen running at a display scale other
 * than 100% (the common case on laptops — 125%, 150%…) does NOT match the real
 * screen resolution the capture reports. The old code multiplied the phone's
 * 0..1 tap by the real resolution and fed that to SetCursorPos, so at 150%
 * scaling every tap landed ~1.5× too far down-right — usually off-screen, which
 * looks exactly like "nothing happens".
 *
 * `mouse_event` with MOUSEEVENTF_ABSOLUTE maps 0..65535 across the primary
 * monitor regardless of DPI, resolution, or scaling. So we send the phone's
 * normalised coordinate straight through — no screen size needed, and it is
 * correct on every display. */
const ABS = 0x8000 | 0x0001; // MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_MOVE
const norm = (v: number) => Math.max(0, Math.min(65535, Math.round(Math.max(0, Math.min(1, v)) * 65535)));

/** Move the cursor to a normalised (0..1) point on the primary screen. */
export async function moveMouse(nx: number, ny: number): Promise<void> {
  if (await viaHelper(`M ${norm(nx)} ${norm(ny)}`)) return;
  await psRun(
    `$s = @"\n${MOUSE_MEMBERS}\n"@\n$m = Add-Type -MemberDefinition $s -Name Move -Namespace Sakhi -PassThru\n$m::mouse_event(${ABS},${norm(nx)},${norm(ny)},0,[System.UIntPtr]::Zero)`,
    6_000,
  );
}

/** Click at a normalised (0..1) point on the primary screen. */
export async function clickMouse(nx: number, ny: number, button: 'left' | 'right', count: number): Promise<void> {
  touched();
  const n = Math.max(1, Math.min(2, count | 0));
  if (await viaHelper(`C ${norm(nx)} ${norm(ny)} ${button === 'right' ? 'R' : 'L'} ${n}`)) return;
  const [down, up] = button === 'right' ? [0x08, 0x10] : [0x02, 0x04];
  const clicks = Array.from({ length: n }, () =>
    `$m::mouse_event(${down},0,0,0,[System.UIntPtr]::Zero); $m::mouse_event(${up},0,0,0,[System.UIntPtr]::Zero); Start-Sleep -Milliseconds 40`).join('\n');
  await psRun(
    `$s = @"\n${MOUSE_MEMBERS}\n"@\n$m = Add-Type -MemberDefinition $s -Name Click -Namespace Sakhi -PassThru\n$m::mouse_event(${ABS},${norm(nx)},${norm(ny)},0,[System.UIntPtr]::Zero); Start-Sleep -Milliseconds 20\n${clicks}`,
  );
}

/** Move the pointer BY a few pixels — the phone's trackpad. */
export async function nudgeMouse(dx: number, dy: number): Promise<void> {
  const x = Math.max(-400, Math.min(400, Math.round(dx))), y = Math.max(-400, Math.min(400, Math.round(dy)));
  if (!x && !y) return;
  if (await viaHelper(`N ${x} ${y}`)) return;
  await psRun(`$s = @"
${MOUSE_MEMBERS}
"@
$m = Add-Type -MemberDefinition $s -Name Nudge -Namespace Sakhi -PassThru
$m::mouse_event(1,${x >>> 0},${y >>> 0},0,[System.UIntPtr]::Zero)`, 6_000);
}

/** Click where the pointer already is (trackpad tap). */
export async function clickHere(button: 'left' | 'right', count: number): Promise<void> {
  touched();
  const n = Math.max(1, Math.min(2, count | 0));
  if (await viaHelper(`H ${button === 'right' ? 'R' : 'L'} ${n}`)) return;
  const [down, up] = button === 'right' ? [0x08, 0x10] : [0x02, 0x04];
  const clicks = Array.from({ length: n }, () => `$m::mouse_event(${down},0,0,0,[System.UIntPtr]::Zero); $m::mouse_event(${up},0,0,0,[System.UIntPtr]::Zero); Start-Sleep -Milliseconds 40`).join('\n');
  await psRun(`$s = @"
${MOUSE_MEMBERS}
"@
$m = Add-Type -MemberDefinition $s -Name ClickHere -Namespace Sakhi -PassThru
${clicks}`);
}

/** Hold or let go of a mouse button (dragging from the trackpad). */
export async function mouseButton(button: 'left' | 'right', down: boolean): Promise<void> {
  touched();
  if (await viaHelper(`B ${button === 'right' ? 'R' : 'L'} ${down ? 'd' : 'u'}`)) return;
  const f = button === 'right' ? (down ? 0x08 : 0x10) : (down ? 0x02 : 0x04);
  await psRun(`$s = @"
${MOUSE_MEMBERS}
"@
$m = Add-Type -MemberDefinition $s -Name Btn -Namespace Sakhi -PassThru
$m::mouse_event(${f},0,0,0,[System.UIntPtr]::Zero)`);
}

export async function wheelMouse(dx: number, dy: number): Promise<void> {
  touched();
  if ((dx || dy) && await viaHelper(`W ${dx | 0} ${dy | 0}`)) return;
  const lines: string[] = [];
  if (dy) lines.push(`$m::mouse_event(0x0800,0,0,${dy | 0},[System.UIntPtr]::Zero)`);
  if (dx) lines.push(`$m::mouse_event(0x1000,0,0,${dx | 0},[System.UIntPtr]::Zero)`);
  if (!lines.length) return;
  await psRun(
    `$s = @"\n${MOUSE_MEMBERS}\n"@\n$m = Add-Type -MemberDefinition $s -Name Wheel -Namespace Sakhi -PassThru\n${lines.join('\n')}`,
    6_000,
  );
}

const KEY_MEMBER = '[DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, System.UIntPtr e);';

/** A key with optional modifiers held around it, by virtual-key code. */
export async function pressCombo(vks: number[], mods: number[]): Promise<void> {
  if (!vks.length) return;
  touched();
  if (await viaHelper(`K ${vks.join(',')} ${mods.length ? mods.join(',') : '-'}`)) return;
  const down = (vk: number) => `$k::keybd_event(${vk},0,0,[System.UIntPtr]::Zero)`;
  const up = (vk: number) => `$k::keybd_event(${vk},0,2,[System.UIntPtr]::Zero)`;
  const body = [
    ...mods.map(down),
    ...vks.flatMap((v) => [down(v), 'Start-Sleep -Milliseconds 12', up(v)]),
    ...[...mods].reverse().map(up),
  ].join('\n');
  await psRun(`$s = @"\n${KEY_MEMBER}\n"@\n$k = Add-Type -MemberDefinition $s -Name Keys -Namespace Sakhi -PassThru\n${body}`);
}

/** Types literal text into the focused window. Uses SendKeys, escaped. */
export async function typeText(text: string): Promise<void> {
  if (!text) return;
  touched();
  /* Unicode keystrokes: any character, no SendKeys escaping, in order. */
  if (await viaHelper(`T ${Buffer.from(text, 'utf8').toString('base64')}`)) return;
  const body = sendKeysEscape(text);
  if (!body) return;
  await psRun(
    `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${body.replace(/'/g, "''")}')`,
  );
}

/* ─── KEY NAMES ───────────────────────────────────────────────────── */

const VK: Record<string, number> = {
  enter: 0x0D, return: 0x0D, tab: 0x09, escape: 0x1B, esc: 0x1B, backspace: 0x08, delete: 0x2E, space: 0x20,
  up: 0x26, down: 0x28, left: 0x25, right: 0x27, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
  win: 0x5B, meta: 0x5B, ctrl: 0x11, control: 0x11, alt: 0x12, shift: 0x10,
  f1: 0x70, f2: 0x71, f3: 0x72, f4: 0x73, f5: 0x74, f6: 0x75, f7: 0x76, f8: 0x77, f9: 0x78, f10: 0x79, f11: 0x7A, f12: 0x7B,
};

export function vkFor(name: string): number | null {
  const k = String(name ?? '').trim().toLowerCase();
  if (VK[k] !== undefined) return VK[k];
  if (/^[a-z]$/.test(k)) return k.toUpperCase().charCodeAt(0);
  if (/^[0-9]$/.test(k)) return k.charCodeAt(0);
  return null;
}

/* SendKeys treats these as syntax; a literal one must be braced. */
export function sendKeysEscape(text: string): string {
  return String(text).replace(/[+^%~(){}[\]]/g, (c) => `{${c}}`).replace(/\r?\n/g, '{ENTER}');
}
