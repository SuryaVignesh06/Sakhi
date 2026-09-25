import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { captureScreen } from './capture.js';

const execFileAsync = promisify(execFile);

/**
 * The operating-system primitives the remote action registry needs and the
 * existing tools do not have: closing an application, taking a screenshot, and
 * synthetic keyboard/mouse input.
 *
 * Everything here goes through `execFile` with an argument array, never a
 * shell string, and every parameter that reaches PowerShell is either a number
 * this module produced or a string escaped by `psLiteral`. A remote command
 * arriving from a phone is the exact threat model this file exists under.
 */

/**
 * Escapes a string into a PowerShell single-quoted literal.
 *
 * Single quotes in PowerShell suppress every form of interpolation — `$`,
 * backtick, subexpressions — so doubling the quote character is the complete
 * escape. Anything built by concatenating into a double-quoted PowerShell
 * string is a command injection waiting for a filename with a `$(` in it.
 */
export function psLiteral(s: string): string {
  return `'${String(s).replace(/'/g, "''")}'`;
}

/* ─── APPLICATIONS ────────────────────────────────────────────────── */

/** Names people say, mapped to what the OS actually calls the process. */
const PROCESS_ALIASES: Record<string, { win: string; mac: string; linux: string }> = {
  chrome: { win: 'chrome', mac: 'Google Chrome', linux: 'chrome' },
  'google chrome': { win: 'chrome', mac: 'Google Chrome', linux: 'chrome' },
  edge: { win: 'msedge', mac: 'Microsoft Edge', linux: 'microsoft-edge' },
  firefox: { win: 'firefox', mac: 'Firefox', linux: 'firefox' },
  brave: { win: 'brave', mac: 'Brave Browser', linux: 'brave' },
  'vs code': { win: 'Code', mac: 'Visual Studio Code', linux: 'code' },
  vscode: { win: 'Code', mac: 'Visual Studio Code', linux: 'code' },
  code: { win: 'Code', mac: 'Visual Studio Code', linux: 'code' },
  notepad: { win: 'notepad', mac: 'TextEdit', linux: 'gedit' },
  spotify: { win: 'Spotify', mac: 'Spotify', linux: 'spotify' },
  slack: { win: 'slack', mac: 'Slack', linux: 'slack' },
  discord: { win: 'Discord', mac: 'Discord', linux: 'discord' },
  terminal: { win: 'WindowsTerminal', mac: 'Terminal', linux: 'gnome-terminal' },
  explorer: { win: 'explorer', mac: 'Finder', linux: 'nautilus' },
};

function processName(app: string): string {
  const key = app.trim().toLowerCase().replace(/\.exe$/i, '');
  const alias = PROCESS_ALIASES[key];
  if (alias) {
    return process.platform === 'win32' ? alias.win : process.platform === 'darwin' ? alias.mac : alias.linux;
  }
  return app.trim().replace(/\.exe$/i, '');
}

export interface CloseResult {
  success: boolean;
  closed: number;
  message: string;
}

/**
 * Closes an application.
 *
 * Windows gets `/IM` without `/F` first: a graceful close lets an editor
 * prompt about unsaved work, and a remote "close Chrome" that discards
 * somebody's unsaved document is a far worse outcome than one that leaves a
 * dialog on screen. The forceful path is never taken automatically.
 */
export async function closeApplication(app: string): Promise<CloseResult> {
  const name = processName(app);
  if (!name || /[\\/]/.test(name)) {
    return { success: false, closed: 0, message: 'That is not a valid application name.' };
  }

  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync(
        'taskkill', ['/IM', `${name}.exe`],
        { timeout: 10_000, windowsHide: true }
      );
      const closed = (stdout.match(/SUCCESS/gi) ?? []).length;
      return {
        success: closed > 0,
        closed,
        message: closed > 0
          ? `Asked ${app} to close (${closed} window${closed === 1 ? '' : 's'}).`
          : `${app} did not appear to be running.`,
      };
    }

    if (process.platform === 'darwin') {
      await execFileAsync('osascript', ['-e', `tell application ${JSON.stringify(name)} to quit`], { timeout: 10_000 });
      return { success: true, closed: 1, message: `Asked ${app} to quit.` };
    }

    await execFileAsync('pkill', ['-f', name], { timeout: 10_000 });
    return { success: true, closed: 1, message: `Asked ${app} to close.` };
  } catch (e) {
    const msg = (e as Error).message;
    /* taskkill exits non-zero when nothing matched. That is an answer, not an
       error — the user asked for the app to be closed and it is not open. */
    if (/not found|no running|no such process|not running/i.test(msg)) {
      return { success: true, closed: 0, message: `${app} was not running.` };
    }
    return { success: false, closed: 0, message: `Could not close ${app}: ${msg}` };
  }
}

export interface OpenWindow {
  /** The owning process id — what closeWindow targets. */
  pid: number;
  /** The executable name without .exe, e.g. "chrome", "Code". */
  process: string;
  /** A friendlier app name where we know one. */
  app: string;
  /** The window's title bar — for a browser this is the active tab. */
  title: string;
}

/** Common process → app names, so the phone shows "Chrome" not "chrome". */
const APP_NAMES: Record<string, string> = {
  chrome: 'Chrome', msedge: 'Edge', brave: 'Brave', firefox: 'Firefox',
  code: 'VS Code', explorer: 'File Explorer', notepad: 'Notepad',
  winword: 'Word', excel: 'Excel', powerpnt: 'PowerPoint', outlook: 'Outlook',
  spotify: 'Spotify', discord: 'Discord', slack: 'Slack', teams: 'Teams',
  acrobat: 'Acrobat', acrord32: 'Acrobat Reader', vlc: 'VLC',
  whatsapp: 'WhatsApp', telegram: 'Telegram', obsidian: 'Obsidian',
};
const appName = (proc: string): string => APP_NAMES[proc.toLowerCase()] ?? proc;

/**
 * Every top-level window that has a title bar, with its owning process.
 *
 * This is "what is open on the laptop" as a person would point at it: one row
 * per visible window. For a browser the title is the active tab, which is the
 * most useful single line we can show without driving the browser. True
 * per-tab enumeration needs the browser's own automation and is deliberately
 * out of scope — the honest unit here is the window.
 */
export async function listWindows(): Promise<OpenWindow[]> {
  try {
    if (process.platform === 'win32') {
      const script =
        "Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | " +
        "Sort-Object ProcessName | Select-Object Id, ProcessName, MainWindowTitle | ConvertTo-Json -Compress";
      const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
        timeout: 10_000, windowsHide: true,
      });
      const raw = stdout.trim();
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      return arr
        .map((w: { Id: number; ProcessName: string; MainWindowTitle: string }) => ({
          pid: w.Id,
          process: w.ProcessName,
          app: appName(w.ProcessName),
          title: (w.MainWindowTitle ?? '').trim(),
        }))
        .filter((w) => w.title);
    }
    if (process.platform === 'darwin') {
      const script =
        'tell application "System Events" to get name of (processes whose background only is false and visible is true)';
      const { stdout } = await execFileAsync('osascript', ['-e', script], { timeout: 8000 });
      return stdout.split(',').map((s) => s.trim()).filter(Boolean)
        .map((name) => ({ pid: 0, process: name, app: name, title: name }));
    }
    return [];
  } catch {
    return [];
  }
}

/**
 * Ask one window to close — gracefully, like clicking its X. Targets a single
 * process id (one window), or every window whose title contains `match` (used
 * to close a file we just opened, by its name).
 */
export async function closeWindow(opts: { pid?: number; match?: string }): Promise<CloseResult> {
  try {
    if (process.platform === 'win32') {
      let script: string;
      if (typeof opts.pid === 'number' && opts.pid > 0) {
        script = `$p = Get-Process -Id ${opts.pid} -ErrorAction SilentlyContinue; if ($p) { $n = $p.CloseMainWindow(); Write-Output ("CLOSED " + [int]$n) }`;
      } else if (opts.match) {
        script =
          `$c = 0; Get-Process | Where-Object { $_.MainWindowTitle -like ${psLiteral('*' + opts.match + '*')} } | ` +
          `ForEach-Object { if ($_.CloseMainWindow()) { $c++ } }; Write-Output ("CLOSED " + $c)`;
      } else {
        return { success: false, closed: 0, message: 'Nothing was specified to close.' };
      }
      const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
        timeout: 10_000, windowsHide: true,
      });
      const m = stdout.match(/CLOSED\s+(\d+)/);
      const closed = m ? Number(m[1]) : 0;
      return {
        success: closed > 0,
        closed,
        message: closed > 0 ? 'Asked it to close.' : 'That window was not found or would not close.',
      };
    }
    return { success: false, closed: 0, message: 'Closing a single window is only supported on Windows for now.' };
  } catch (e) {
    return { success: false, closed: 0, message: `Could not close it: ${(e as Error).message}` };
  }
}

/** Which of the named applications are currently running. */
export async function runningApps(): Promise<string[]> {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync('tasklist', ['/FO', 'CSV', '/NH'], { timeout: 10_000, windowsHide: true });
      const names = new Set<string>();
      for (const line of stdout.split(/\r?\n/)) {
        const m = line.match(/^"([^"]+)"/);
        if (m) names.add(m[1].replace(/\.exe$/i, ''));
      }
      return [...names];
    }
    const { stdout } = await execFileAsync('ps', ['-A', '-o', 'comm='], { timeout: 10_000 });
    return [...new Set(stdout.split(/\r?\n/).map((l) => path.basename(l.trim())).filter(Boolean))];
  } catch {
    return [];
  }
}

/* ─── SCREENSHOT ──────────────────────────────────────────────────── */

export interface Screenshot {
  /** A data: URL, ready to drop into an <img> on the phone. */
  dataUrl: string;
  width: number;
  height: number;
  bytes: number;
}

/**
 * Captures the primary screen as PNG.
 *
 * The file is written to the OS temp directory and deleted as soon as it has
 * been read. A screenshot is the most sensitive thing this app produces and
 * leaving a copy of the user's screen lying around on disk after it has been
 * delivered would be careless.
 */
export async function screenshot(): Promise<Screenshot> {
  const file = path.join(os.tmpdir(), `sakhi-shot-${Date.now()}.png`);
  try {
    if (process.platform === 'win32') {
      /* Runs from a named script file (capture.ts) rather than an inline
         command, so a security product does not read it as injected spyware
         and refuse it. */
      const { width, height } = await captureScreen({
        outFile: file, scriptDir: os.tmpdir(), format: 'png',
      });
      return await readShot(file, width, height);
    }

    if (process.platform === 'darwin') {
      await execFileAsync('screencapture', ['-x', file], { timeout: 20_000 });
      return await readShot(file, 0, 0);
    }

    /* Linux has no single answer; try the two that are usually present. */
    try {
      await execFileAsync('gnome-screenshot', ['-f', file], { timeout: 20_000 });
    } catch {
      await execFileAsync('import', ['-window', 'root', file], { timeout: 20_000 });
    }
    return await readShot(file, 0, 0);
  } finally {
    await fs.unlink(file).catch(() => {});
  }
}

async function readShot(file: string, width: number, height: number): Promise<Screenshot> {
  const buf = await fs.readFile(file);
  return {
    dataUrl: `data:image/png;base64,${buf.toString('base64')}`,
    width, height, bytes: buf.byteLength,
  };
}

/* ─── SYNTHETIC INPUT ─────────────────────────────────────────────── */

/**
 * Types text into whatever has focus.
 *
 * Windows uses SendKeys, whose syntax treats `+^%~(){}[]` as control
 * characters. They are brace-escaped rather than stripped — a password or a
 * search query containing a `+` must arrive as a `+`.
 */
export async function typeText(text: string): Promise<void> {
  const body = String(text ?? '');
  if (!body) return;

  if (process.platform === 'win32') {
    const escaped = body.replace(/[+^%~(){}[\]]/g, (c) => `{${c}}`);
    const script =
      'Add-Type -AssemblyName System.Windows.Forms; ' +
      `[System.Windows.Forms.SendKeys]::SendWait(${psLiteral(escaped)})`;
    await execFileAsync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 20_000, windowsHide: true,
    });
    return;
  }

  if (process.platform === 'darwin') {
    await execFileAsync('osascript', [
      '-e', `tell application "System Events" to keystroke ${JSON.stringify(body)}`,
    ], { timeout: 20_000 });
    return;
  }

  await execFileAsync('xdotool', ['type', '--delay', '12', body], { timeout: 20_000 });
}

/** Named keys people ask for by name, e.g. "press enter". */
const WIN_KEYS: Record<string, string> = {
  enter: '{ENTER}', return: '{ENTER}', tab: '{TAB}', escape: '{ESC}', esc: '{ESC}',
  backspace: '{BACKSPACE}', delete: '{DELETE}', space: ' ',
  up: '{UP}', down: '{DOWN}', left: '{LEFT}', right: '{RIGHT}',
  home: '{HOME}', end: '{END}', pageup: '{PGUP}', pagedown: '{PGDN}',
};

const MAC_KEYS: Record<string, number> = {
  enter: 36, return: 36, tab: 48, escape: 53, esc: 53, backspace: 51, delete: 117,
  space: 49, up: 126, down: 125, left: 123, right: 124, home: 115, end: 119,
  pageup: 116, pagedown: 121,
};

export async function pressKey(key: string): Promise<boolean> {
  const k = String(key ?? '').trim().toLowerCase();
  if (process.platform === 'win32') {
    const seq = WIN_KEYS[k];
    if (!seq) return false;
    const script =
      'Add-Type -AssemblyName System.Windows.Forms; ' +
      `[System.Windows.Forms.SendKeys]::SendWait(${psLiteral(seq)})`;
    await execFileAsync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 10_000, windowsHide: true,
    });
    return true;
  }
  if (process.platform === 'darwin') {
    const code = MAC_KEYS[k];
    if (code === undefined) return false;
    await execFileAsync('osascript', ['-e', `tell application "System Events" to key code ${code}`], { timeout: 10_000 });
    return true;
  }
  if (!/^[a-z0-9_+]+$/.test(k)) return false;
  await execFileAsync('xdotool', ['key', k], { timeout: 10_000 });
  return true;
}

/** Moves the pointer and clicks. Coordinates are screen pixels. */
export async function clickAt(x: number, y: number, button: 'left' | 'right' = 'left'): Promise<void> {
  const px = Math.round(Number(x));
  const py = Math.round(Number(y));
  if (!Number.isFinite(px) || !Number.isFinite(py)) throw new Error('Click needs numeric x and y.');

  if (process.platform === 'win32') {
    /* mouse_event flags: down/up pairs, 0x02/0x04 left and 0x08/0x10 right. */
    const [down, up] = button === 'right' ? [0x08, 0x10] : [0x02, 0x04];
    const script = [
      '$sig = @"',
      '[DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);',
      '[DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, System.UIntPtr e);',
      '"@',
      '$m = Add-Type -MemberDefinition $sig -Name Mouse -Namespace Sakhi -PassThru',
      `$m::SetCursorPos(${px}, ${py})`,
      'Start-Sleep -Milliseconds 40',
      `$m::mouse_event(${down}, 0, 0, 0, [System.UIntPtr]::Zero)`,
      `$m::mouse_event(${up}, 0, 0, 0, [System.UIntPtr]::Zero)`,
    ].join("\n");
    await execFileAsync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 10_000, windowsHide: true,
    });
    return;
  }

  if (process.platform === 'darwin') {
    await execFileAsync('osascript', [
      '-e', `tell application "System Events" to click at {${px}, ${py}}`,
    ], { timeout: 10_000 });
    return;
  }

  await execFileAsync('xdotool', ['mousemove', String(px), String(py), 'click', button === 'right' ? '3' : '1'], { timeout: 10_000 });
}

/** Scrolls the focused window. Positive `amount` scrolls down. */
export async function scrollBy(amount: number): Promise<void> {
  const steps = Math.min(20, Math.max(1, Math.round(Math.abs(Number(amount) || 3))));
  const down = (Number(amount) || 3) > 0;

  if (process.platform === 'win32') {
    const script = [
      '$sig = @"',
      '[DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, int d, System.UIntPtr e);',
      '"@',
      '$m = Add-Type -MemberDefinition $sig -Name Scroll -Namespace Sakhi -PassThru',
      `for ($i = 0; $i -lt ${steps}; $i++) { $m::mouse_event(0x0800, 0, 0, ${down ? -120 : 120}, [System.UIntPtr]::Zero); Start-Sleep -Milliseconds 30 }`,
    ].join("\n");
    await execFileAsync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 10_000, windowsHide: true,
    });
    return;
  }

  if (process.platform === 'darwin') {
    await execFileAsync('osascript', [
      '-e', `tell application "System Events" to key code ${down ? 121 : 116}`,
    ], { timeout: 10_000 });
    return;
  }

  await execFileAsync('xdotool', ['click', '--repeat', String(steps), down ? '5' : '4'], { timeout: 10_000 });
}

/** The title of the window that currently has focus — cheap screen context. */
export async function foregroundWindow(): Promise<string | null> {
  try {
    if (process.platform === 'win32') {
      const script = [
        '$sig = @"',
        '[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();',
        '[DllImport("user32.dll")] public static extern int GetWindowText(System.IntPtr h, System.Text.StringBuilder s, int n);',
        '"@',
        '$w = Add-Type -MemberDefinition $sig -Name Win -Namespace Sakhi -PassThru',
        '$sb = New-Object System.Text.StringBuilder 512',
        '$null = $w::GetWindowText($w::GetForegroundWindow(), $sb, 512)',
        '$sb.ToString()',
      ].join("\n");
      const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
        timeout: 8000, windowsHide: true,
      });
      return stdout.trim() || null;
    }
    if (process.platform === 'darwin') {
      const { stdout } = await execFileAsync('osascript', [
        '-e', 'tell application "System Events" to get name of first application process whose frontmost is true',
      ], { timeout: 8000 });
      return stdout.trim() || null;
    }
    const { stdout } = await execFileAsync('xdotool', ['getactivewindow', 'getwindowname'], { timeout: 8000 });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}
