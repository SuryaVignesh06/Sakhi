import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findInstalledApp } from './installed.js';

const execFileAsync = promisify(execFile);
const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const IS_LINUX = process.platform === 'linux';

export interface DesktopWindow {
  pid: number;
  process: string;
  app: string;
  title: string;
}

const COMMON_APP_NAMES: Record<string, string> = {
  chrome: 'Google Chrome',
  msedge: 'Microsoft Edge',
  brave: 'Brave Browser',
  firefox: 'Mozilla Firefox',
  code: 'Visual Studio Code',
  notepad: 'Notepad',
  calc: 'Calculator',
  calculator: 'Calculator',
  spotify: 'Spotify',
  discord: 'Discord',
  slack: 'Slack',
  teams: 'Microsoft Teams',
  explorer: 'File Explorer',
  vlc: 'VLC Media Player',
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
};

function friendlyName(proc: string): string {
  const p = proc.toLowerCase().replace(/\.exe$/i, '');
  return COMMON_APP_NAMES[p] || (p.charAt(0).toUpperCase() + p.slice(1));
}

/** Escapes text for PowerShell single-quoted strings. */
function psLiteral(s: string): string {
  return `'${String(s ?? '').replace(/'/g, "''")}'`;
}

/** Escapes text for .NET SendKeys syntax. */
export function escapeSendKeys(text: string): string {
  return String(text ?? '')
    .replace(/[+^%~(){}[\]]/g, (c) => `{${c}}`)
    .replace(/\r?\n/g, '{ENTER}');
}

/**
 * Executes a PowerShell command with timeout and hidden window.
 */
async function runPowerShell(script: string, timeout = 12_000): Promise<string> {
  const { stdout } = await execFileAsync(
    'powershell',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { timeout, windowsHide: true }
  );
  return stdout.trim();
}

/**
 * Discovers visible application windows on the desktop.
 */
export async function listDesktopWindows(): Promise<DesktopWindow[]> {
  if (IS_WIN) {
    const script = `
$sig = @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public class WinLister {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumDesktopWindows(IntPtr hDesktop, EnumWindowsProc lpfn, IntPtr lParam);
    [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);
    [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr hDesktop);
    [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    public static string[] List() {
        var list = new List<string>();
        IntPtr hDesk = OpenInputDesktop(0, false, 0x01FF);
        if (hDesk != IntPtr.Zero) {
            EnumDesktopWindows(hDesk, (hWnd, lParam) => {
                if (IsWindowVisible(hWnd)) {
                    var sb = new StringBuilder(512);
                    GetWindowText(hWnd, sb, 512);
                    string title = sb.ToString().Trim();
                    if (title.Length > 0 && !title.Equals("Program Manager")) {
                        uint pid;
                        GetWindowThreadProcessId(hWnd, out pid);
                        list.Add(pid + ":::" + title);
                    }
                }
                return true;
            }, IntPtr.Zero);
            CloseDesktop(hDesk);
        }
        return list.ToArray();
    }
}
"@
Add-Type -TypeDefinition $sig -ErrorAction SilentlyContinue
$items = [WinLister]::List()
$procs = Get-Process -ErrorAction SilentlyContinue | Group-Object -Property Id -AsHashTable
$results = @()
foreach ($item in $items) {
    $parts = $item -split ":::", 2
    $pidNum = [int]$parts[0]
    $title = $parts[1]
    $procName = if ($procs.ContainsKey($pidNum)) { $procs[$pidNum].ProcessName } else { "app" }
    $results += [PSCustomObject]@{ pid = $pidNum; process = $procName; title = $title }
}
$results | ConvertTo-Json -Compress
`;

    try {
      const out = await runPowerShell(script);
      if (!out) return [];
      const parsed = JSON.parse(out);
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      return arr.map((item: any) => ({
        pid: item.pid || 0,
        process: item.process || '',
        app: friendlyName(item.process || ''),
        title: item.title || '',
      }));
    } catch {
      // Fallback using simple Get-Process
      try {
        const fbScript = `Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object Id, ProcessName, MainWindowTitle | ConvertTo-Json -Compress`;
        const fbOut = await runPowerShell(fbScript, 6000);
        if (!fbOut) return [];
        const parsed = JSON.parse(fbOut);
        const arr = Array.isArray(parsed) ? parsed : [parsed];
        return arr.map((item: any) => ({
          pid: item.Id || 0,
          process: item.ProcessName || '',
          app: friendlyName(item.ProcessName || ''),
          title: item.MainWindowTitle || '',
        }));
      } catch {
        return [];
      }
    }
  }

  if (IS_MAC) {
    try {
      const script =
        'tell application "System Events" to get {name, id} of (processes whose background only is false and visible is true)';
      const { stdout } = await execFileAsync('osascript', ['-e', script], { timeout: 8000 });
      return stdout
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((name) => ({ pid: 0, process: name, app: name, title: name }));
    } catch {
      return [];
    }
  }

  return [];
}

/**
 * Restores and focuses a window matching process name, app name, or title.
 */
export async function focusApp(target: string): Promise<{ success: boolean; app?: string; title?: string; error?: string }> {
  const norm = String(target ?? '').trim().toLowerCase();
  if (!norm) return { success: false, error: 'Target application name or title is required.' };

  if (IS_WIN) {
    const script = `
$sig = @"
using System;
using System.Text;
using System.Runtime.InteropServices;

public class WinFocus {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumDesktopWindows(IntPtr hDesktop, EnumWindowsProc lpfn, IntPtr lParam);
    [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);
    [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr hDesktop);
    [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);

    public static string Focus(string match) {
        match = match.ToLower();
        IntPtr hDesk = OpenInputDesktop(0, false, 0x01FF);
        IntPtr hit = IntPtr.Zero;
        string hitTitle = "";
        uint hitPid = 0;

        if (hDesk != IntPtr.Zero) {
            EnumDesktopWindows(hDesk, (hWnd, lParam) => {
                if (IsWindowVisible(hWnd)) {
                    var sb = new StringBuilder(512);
                    GetWindowText(hWnd, sb, 512);
                    string title = sb.ToString().Trim();
                    if (title.Length > 0 && !title.Equals("Program Manager")) {
                        uint pid;
                        GetWindowThreadProcessId(hWnd, out pid);
                        string tLower = title.ToLower();
                        if (tLower.Contains(match) || match.Contains(tLower)) {
                            hit = hWnd;
                            hitTitle = title;
                            hitPid = pid;
                            return false;
                        }
                    }
                }
                return true;
            }, IntPtr.Zero);
            CloseDesktop(hDesk);
        }

        if (hit != IntPtr.Zero) {
            ShowWindowAsync(hit, 9); // SW_RESTORE
            SetForegroundWindow(hit);
            return hitPid + ":::" + hitTitle;
        }
        return "";
    }
}
"@
Add-Type -TypeDefinition $sig -ErrorAction SilentlyContinue
$target = ${psLiteral(norm)}
$res = [WinFocus]::Focus($target)

if (-not $res) {
    # If not found by title, check process names & aliases
    $candidates = @($target)
    if ($target -like '*claude*') { $candidates += @('claude', 'claude-desktop') }
    if ($target -like '*code*' -or $target -like '*vscode*') { $candidates += @('code', 'code.exe') }
    if ($target -like '*spotify*') { $candidates += @('spotify') }

    foreach ($c in $candidates) {
        $p = Get-Process | Where-Object { $_.ProcessName -like "*$c*" -or $c -like "*$($_.ProcessName)*" } | Select-Object -First 1
        if ($p) {
            if ($p.MainWindowHandle -ne 0) {
                $sig2 = @"
                [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
                [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
"@
                $w2 = Add-Type -MemberDefinition $sig2 -Name "WinFocus_$([Guid]::NewGuid().ToString('N'))" -Namespace Sakhi -PassThru
                $w2::ShowWindowAsync($p.MainWindowHandle, 9)
                $w2::SetForegroundWindow($p.MainWindowHandle)
                $res = "$($p.Id):::$($p.MainWindowTitle)"
                break
            } else {
                # UWP / Electron processes often have MainWindowHandle == 0
                $ws = New-Object -ComObject WScript.Shell
                if ($ws.AppActivate([int]$p.Id) -or $ws.AppActivate($c)) {
                    $res = "$($p.Id):::$c"
                    break
                }
            }
        }
    }
}
Write-Output $res
`;

    try {
      const out = await runPowerShell(script);
      if (out && out.includes(':::')) {
        const parts = out.split(':::');
        return { success: true, app: friendlyName(norm), title: parts[1] };
      }
      return { success: false, error: `Could not find an open window matching "${target}".` };
    } catch (e) {
      return { success: false, error: (e as Error).message };
    }
  }

  if (IS_MAC) {
    try {
      const script = `tell application ${JSON.stringify(target)} to activate`;
      await execFileAsync('osascript', ['-e', script], { timeout: 8000 });
      return { success: true, app: target };
    } catch (e) {
      return { success: false, error: (e as Error).message };
    }
  }

  return { success: false, error: 'focusApp is not supported on this platform.' };
}

/**
 * Gracefully asks an application window to close.
 */
export async function closeApp(target: string): Promise<{ success: boolean; message: string }> {
  const norm = String(target ?? '').trim().toLowerCase();
  if (!norm) return { success: false, message: 'Target name is required.' };

  if (IS_WIN) {
    const script = `
$target = ${psLiteral(norm)}
$closed = 0
Get-Process | Where-Object {
    $_.ProcessName -like "*$target*" -or
    $_.MainWindowTitle -like "*$target*" -or
    $target -like "*$($_.ProcessName)*"
} | ForEach-Object {
    if ($_.CloseMainWindow()) { $closed++ }
}
Write-Output "CLOSED $closed"
`;
    try {
      const out = await runPowerShell(script);
      const m = out.match(/CLOSED\s+(\d+)/);
      const count = m ? Number(m[1]) : 0;
      return {
        success: count > 0,
        message: count > 0 ? `Closed ${target}.` : `No open window found for "${target}".`,
      };
    } catch (e) {
      return { success: false, message: `Could not close ${target}: ${(e as Error).message}` };
    }
  }

  if (IS_MAC) {
    try {
      await execFileAsync('osascript', ['-e', `tell application ${JSON.stringify(target)} to quit`], { timeout: 8000 });
      return { success: true, message: `Asked ${target} to quit.` };
    } catch (e) {
      return { success: false, message: `Could not quit ${target}: ${(e as Error).message}` };
    }
  }

  return { success: false, message: 'closeApp is not supported on this platform.' };
}

const WIN_INPUT_CSHARP = `
$sig = @"
using System;
using System.Runtime.InteropServices;
using System.Threading;

public class WinInput {
    [DllImport("user32.dll")]
    public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT {
        public uint type;
        public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    public const uint INPUT_KEYBOARD = 1;
    public const uint KEYEVENTF_KEYDOWN = 0x0000;
    public const uint KEYEVENTF_KEYUP = 0x0002;
    public const uint KEYEVENTF_UNICODE = 0x0004;

    public static void SendKey(byte vk) {
        keybd_event(vk, 0, KEYEVENTF_KEYDOWN, UIntPtr.Zero);
        Thread.Sleep(25);
        keybd_event(vk, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
    }

    public static void SendShortcut(byte[] mods, byte key) {
        for (int i = 0; i < mods.Length; i++) {
            keybd_event(mods[i], 0, KEYEVENTF_KEYDOWN, UIntPtr.Zero);
            Thread.Sleep(15);
        }
        keybd_event(key, 0, KEYEVENTF_KEYDOWN, UIntPtr.Zero);
        Thread.Sleep(25);
        keybd_event(key, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
        Thread.Sleep(15);
        for (int i = mods.Length - 1; i >= 0; i--) {
            keybd_event(mods[i], 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
            Thread.Sleep(15);
        }
    }

    public static void TypeUnicode(string text) {
        int structSize = Marshal.SizeOf(typeof(INPUT));
        foreach (char c in text) {
            if (c == '\\r') continue;
            if (c == '\\n') {
                SendKey(0x0D);
                continue;
            }
            INPUT[] inputs = new INPUT[2];
            inputs[0].type = INPUT_KEYBOARD;
            inputs[0].ki.wScan = (ushort)c;
            inputs[0].ki.dwFlags = KEYEVENTF_UNICODE;

            inputs[1].type = INPUT_KEYBOARD;
            inputs[1].ki.wScan = (ushort)c;
            inputs[1].ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;

            SendInput(2, inputs, structSize);
            Thread.Sleep(8);
        }
    }
}
"@
`;

export const WIN_VK_MAP: Record<string, number> = {
  enter: 0x0D,
  return: 0x0D,
  space: 0x20,
  tab: 0x09,
  escape: 0x1B,
  esc: 0x1B,
  backspace: 0x08,
  delete: 0x2E,
  del: 0x2E,
  up: 0x26,
  down: 0x28,
  left: 0x25,
  right: 0x27,
  home: 0x24,
  end: 0x23,
  pageup: 0x21,
  pgup: 0x21,
  pagedown: 0x22,
  pgdn: 0x22,
  insert: 0x2D,

  // Media keys
  media_play_pause: 0xB3,
  play_pause: 0xB3,
  play: 0xB3,
  pause: 0xB3,
  media_next: 0xB0,
  next: 0xB0,
  next_track: 0xB0,
  media_prev: 0xB1,
  previous: 0xB1,
  prev_track: 0xB1,
  media_stop: 0xB2,
  volume_mute: 0xAD,
  mute: 0xAD,
  volume_down: 0xAE,
  volume_up: 0xAF,

  // Function keys
  f1: 0x70, f2: 0x71, f3: 0x72, f4: 0x73, f5: 0x74, f6: 0x75,
  f7: 0x76, f8: 0x77, f9: 0x78, f10: 0x79, f11: 0x7A, f12: 0x7B,

  // Modifiers
  ctrl: 0x11,
  control: 0x11,
  alt: 0x12,
  shift: 0x10,
  win: 0x5B,
  windows: 0x5B,
  meta: 0x5B,
  cmd: 0x5B,
};

function resolveWinVk(key: string): number {
  const norm = key.trim().toLowerCase();
  if (WIN_VK_MAP[norm] !== undefined) return WIN_VK_MAP[norm];
  if (norm.length === 1) {
    if (norm >= 'a' && norm <= 'z') return norm.toUpperCase().charCodeAt(0);
    if (norm >= '0' && norm <= '9') return norm.charCodeAt(0);
  }
  return 0;
}

/**
 * Types text into whatever currently has focus, optionally focusing an app first.
 */
export async function typeTextIntoApp(text: string, targetApp?: string): Promise<void> {
  const body = String(text ?? '');
  if (!body) return;

  if (targetApp) {
    await focusApp(targetApp);
    await new Promise((r) => setTimeout(r, 200));
  }

  if (IS_WIN) {
    const script = `
${WIN_INPUT_CSHARP}
Add-Type -TypeDefinition $sig -ErrorAction SilentlyContinue
[WinInput]::TypeUnicode(${psLiteral(body)})
`;
    await runPowerShell(script);
    return;
  }

  if (IS_MAC) {
    await execFileAsync('osascript', [
      '-e', `tell application "System Events" to keystroke ${JSON.stringify(body)}`,
    ], { timeout: 10_000 });
    return;
  }

  if (IS_LINUX) {
    await execFileAsync('xdotool', ['type', '--delay', '12', body], { timeout: 10_000 });
  }
}

/**
 * Presses a special key (e.g. Enter, Space, Tab, Escape, Up, Down, Left, Right).
 */
export async function sendKey(key: string, targetApp?: string): Promise<void> {
  const k = String(key ?? '').trim().toLowerCase();

  if (targetApp) {
    await focusApp(targetApp);
    await new Promise((r) => setTimeout(r, 200));
  }

  if (IS_WIN) {
    const vk = resolveWinVk(k);
    if (!vk) return;
    const script = `
${WIN_INPUT_CSHARP}
Add-Type -TypeDefinition $sig -ErrorAction SilentlyContinue
[WinInput]::SendKey(${vk})
`;
    await runPowerShell(script);
    return;
  }

  if (IS_MAC) {
    const macKeyCodes: Record<string, number> = {
      enter: 36, space: 49, tab: 48, escape: 53, esc: 53, backspace: 51,
      delete: 117, up: 126, down: 125, left: 123, right: 124,
    };
    const code = macKeyCodes[k];
    if (code !== undefined) {
      await execFileAsync('osascript', ['-e', `tell application "System Events" to key code ${code}`], { timeout: 8000 });
    }
    return;
  }

  if (IS_LINUX) {
    await execFileAsync('xdotool', ['key', k], { timeout: 8000 });
  }
}

/**
 * Sends a keyboard shortcut (e.g. "ctrl+f", "ctrl+l", "ctrl+s", "alt+f4").
 */
export async function sendShortcut(shortcut: string, targetApp?: string): Promise<void> {
  const raw = String(shortcut ?? '').trim().toLowerCase();
  if (!raw) return;

  if (targetApp) {
    await focusApp(targetApp);
    await new Promise((r) => setTimeout(r, 250));
  }

  if (IS_WIN) {
    const parts = raw.split('+').map((p) => p.trim());
    const mainKey = parts[parts.length - 1];
    const modParts = parts.slice(0, -1);

    const modBytes: number[] = [];
    for (const m of modParts) {
      if (m === 'ctrl' || m === 'control') modBytes.push(0x11);
      else if (m === 'alt') modBytes.push(0x12);
      else if (m === 'shift') modBytes.push(0x10);
      else if (m === 'win' || m === 'windows' || m === 'meta' || m === 'cmd') modBytes.push(0x5B);
    }

    const keyVk = resolveWinVk(mainKey);
    if (!keyVk) return;

    const modArrayParam = modBytes.length > 0
      ? `@(${modBytes.map((b) => `[byte]${b}`).join(', ')})`
      : `@()`;

    const script = `
${WIN_INPUT_CSHARP}
Add-Type -TypeDefinition $sig -ErrorAction SilentlyContinue
[WinInput]::SendShortcut(${modArrayParam}, [byte]${keyVk})
`;
    await runPowerShell(script);
    return;
  }

  if (IS_MAC) {
    const hasCtrl = raw.includes('ctrl') || raw.includes('control');
    const hasCmd = raw.includes('cmd') || raw.includes('command') || raw.includes('meta');
    const hasAlt = raw.includes('alt') || raw.includes('opt') || raw.includes('option');
    const hasShift = raw.includes('shift');
    const key = raw.split('+').pop()?.trim() || '';

    const mods: string[] = [];
    if (hasCmd || hasCtrl) mods.push('command down');
    if (hasAlt) mods.push('option down');
    if (hasShift) mods.push('shift down');

    const using = mods.length ? ` using {${mods.join(', ')}}` : '';
    await execFileAsync('osascript', [
      '-e', `tell application "System Events" to keystroke "${key}"${using}`,
    ], { timeout: 8000 });
  }
}

/**
 * Performs a mouse click, optionally focusing a target app first.
 */
export async function clickMouse(x?: number, y?: number, button: 'left' | 'right' = 'left', targetApp?: string): Promise<void> {
  if (targetApp) {
    await focusApp(targetApp);
    await new Promise((r) => setTimeout(r, 200));
  }

  if (IS_WIN) {
    const hasCoords = typeof x === 'number' && typeof y === 'number';
    const [down, up] = button === 'right' ? [0x08, 0x10] : [0x02, 0x04];

    const script = [
      '$sig = @"',
      '[DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);',
      '[DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, System.UIntPtr e);',
      '"@',
      '$m = Add-Type -MemberDefinition $sig -Name MouseCtrl -Namespace Sakhi -PassThru -ErrorAction SilentlyContinue',
      hasCoords ? `$m::SetCursorPos(${Math.round(x!)}, ${Math.round(y!)})` : '',
      'Start-Sleep -Milliseconds 30',
      `$m::mouse_event(${down}, 0, 0, 0, [System.UIntPtr]::Zero)`,
      `$m::mouse_event(${up}, 0, 0, 0, [System.UIntPtr]::Zero)`,
    ].filter(Boolean).join('\n');

    await runPowerShell(script);
    return;
  }

  if (IS_MAC && typeof x === 'number' && typeof y === 'number') {
    await execFileAsync('osascript', [
      '-e', `tell application "System Events" to click at {${Math.round(x)}, ${Math.round(y)}}`,
    ], { timeout: 8000 });
  }
}

/**
 * Scrolls the active window.
 */
export async function scrollDesktop(direction: 'up' | 'down' = 'down', steps = 5, targetApp?: string): Promise<void> {
  if (targetApp) {
    await focusApp(targetApp);
    await new Promise((r) => setTimeout(r, 200));
  }

  const s = Math.max(1, Math.min(20, Math.round(steps)));
  const down = direction === 'down';

  if (IS_WIN) {
    const script = [
      '$sig = @"',
      '[DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, int d, System.UIntPtr e);',
      '"@',
      '$m = Add-Type -MemberDefinition $sig -Name ScrollCtrl -Namespace Sakhi -PassThru -ErrorAction SilentlyContinue',
      `for ($i = 0; $i -lt ${s}; $i++) { $m::mouse_event(0x0800, 0, 0, ${down ? -120 : 120}, [System.UIntPtr]::Zero); Start-Sleep -Milliseconds 20 }`,
    ].join('\n');
    await runPowerShell(script);
    return;
  }

  if (IS_MAC) {
    await execFileAsync('osascript', [
      '-e', `tell application "System Events" to key code ${down ? 121 : 116}`,
    ], { timeout: 8000 });
  }
}

/**
 * Discovers screen context: active foreground window and open windows.
 */
export async function inspectScreen(opts: { requireForeground?: boolean } = {}): Promise<{
  activeWindow: { title: string; process: string; pid: number } | null;
  openWindows: DesktopWindow[];
}> {
  const windows = await listDesktopWindows();
  let activeWindow: { title: string; process: string; pid: number } | null = null;

  if (IS_WIN) {
    const script = `
$sig = @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class FgInfo {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    public static string Get() {
        IntPtr h = GetForegroundWindow();
        if (h == IntPtr.Zero) return "";
        var sb = new StringBuilder(512);
        GetWindowText(h, sb, 512);
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        return pid + ":::" + sb.ToString();
    }
}
"@
Add-Type -TypeDefinition $sig -ErrorAction SilentlyContinue
[FgInfo]::Get()
`;
    try {
      const out = await runPowerShell(script, 5000);
      if (out && out.includes(':::')) {
        const parts = out.split(':::');
        const pid = Number(parts[0]) || 0;
        const title = parts[1] || '';
        const matchWin = windows.find((w) => w.pid === pid);
        activeWindow = {
          pid,
          process: matchWin?.process || 'unknown',
          title: title || matchWin?.title || '',
        };
      }
    } catch {}
  }

  if (!activeWindow && !opts.requireForeground && windows.length > 0) {
    activeWindow = {
      pid: windows[0].pid,
      process: windows[0].process,
      title: windows[0].title,
    };
  }

  return { activeWindow, openWindows: windows };
}

/* ──────────────────────────────────────────────────────────────────────────
   HIGH-LEVEL APP CONTROLLER: SPOTIFY
   ────────────────────────────────────────────────────────────────────────── */

export interface SpotifyOptions {
  query?: string;
  index?: number;
  /** What the query names: playlist, track, album, artist — picks the right result. */
  kind?: string;
}

/**
 * Complete control driver for Spotify desktop application:
 * play, pause, play_pause, next, previous, search, search_and_play, select_track.
 */
export async function controlSpotify(
  command: 'play' | 'pause' | 'play_pause' | 'next' | 'previous' | 'search' | 'search_and_play' | 'select' | 'volume_up' | 'volume_down',
  opts?: SpotifyOptions
): Promise<{ success: boolean; message: string }> {
  // Check if Spotify is installed
  const installed = await findInstalledApp('spotify');
  if (!installed && command === 'search_and_play') {
    // If not installed, will still attempt protocol launch as fallback
  }

  if (command === 'search_and_play') {
    const q = opts?.query ? opts.query.trim() : '';
    if (!q) return { success: false, message: 'A song or artist name is required to search and play.' };

    if (IS_WIN) {
      /* Search for the name, press the matching result's Play button, and
         confirm it is playing (tools/spotify.ts). */
      const { spotifyPlay } = await import('./spotify.js');
      const kinds = ['playlist', 'track', 'album', 'artist'];
      const k = String(opts?.kind ?? '').toLowerCase().replace(/^song$/, 'track');
      const clean = q.replace(/\+/g, ' ').replace(/\s+(?:playlist|album|song)$/i, '').trim();
      const r = await spotifyPlay({ query: clean || q, kind: (kinds.includes(k) ? k : /playlist/i.test(q) ? 'playlist' : 'any') as any });
      return { success: r.ok, message: r.message };
    }

    if (false) {
      // 1. Launch / navigate Spotify to search URL
      const searchUri = `spotify:search:${encodeURIComponent(q)}`;
      await execFileAsync('cmd', ['/c', 'start', '', searchUri], { windowsHide: true, timeout: 10_000 });

      // 2. Wait briefly for Spotify to render search results
      await new Promise((r) => setTimeout(r, 1200));

      // 3. Ensure Spotify has focus
      await focusApp('spotify');
      await new Promise((r) => setTimeout(r, 300));

      // 4. Send Enter or Down + Enter to play the top result
      await sendKey('enter');
      await new Promise((r) => setTimeout(r, 200));
      // Fallback nudge if top result needs Down arrow
      await sendKey('down');
      await sendKey('enter');

      return { success: true, message: `Playing "${q}" on Spotify.` };
    }

    if (IS_MAC) {
      const searchUri = `spotify:search:${encodeURIComponent(q)}`;
      await execFileAsync('open', [searchUri], { timeout: 10_000 });
      await new Promise((r) => setTimeout(r, 1000));
      await focusApp('spotify');
      await sendKey('enter');
      return { success: true, message: `Playing "${q}" on Spotify.` };
    }
  }

  if (command === 'search') {
    const q = opts?.query ? opts.query.trim() : '';
    if (!q) return { success: false, message: 'Search query is required.' };

    if (IS_WIN) {
      const searchUri = `spotify:search:${encodeURIComponent(q)}`;
      await execFileAsync('cmd', ['/c', 'start', '', searchUri], { windowsHide: true, timeout: 10_000 });
      await focusApp('spotify');
      return { success: true, message: `Searched for "${q}" in Spotify.` };
    }

    if (IS_MAC) {
      const searchUri = `spotify:search:${encodeURIComponent(q)}`;
      await execFileAsync('open', [searchUri], { timeout: 10_000 });
      return { success: true, message: `Searched for "${q}" in Spotify.` };
    }
  }

  if (command === 'select') {
    const idx = Math.max(1, Math.min(20, opts?.index || 1));
    await focusApp('spotify');
    await new Promise((r) => setTimeout(r, 200));

    // Send Down arrow 'idx' times then Enter
    for (let i = 0; i < idx; i++) {
      await sendKey('down');
      await new Promise((r) => setTimeout(r, 80));
    }
    await sendKey('enter');
    return { success: true, message: `Selected track #${idx} in Spotify.` };
  }

  // Media commands: play, pause, play_pause, next, previous, volume
  if (IS_WIN) {
    // Windows WM_APPCOMMAND messages to Spotify window or media keys
    const appCommands: Record<string, number> = {
      play_pause: 14,
      play: 14,
      pause: 14,
      next: 11,
      previous: 12,
    };

    const cmdNum = appCommands[command];
    if (cmdNum !== undefined) {
      const script = `
$sig = @"
using System;
using System.Runtime.InteropServices;
public class SpotifyCmd {
    [DllImport("user32.dll")] public static extern IntPtr FindWindow(string lpClassName, string lpWindowName);
    [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    public const uint WM_APPCOMMAND = 0x0319;

    public static bool Send(int cmd) {
        IntPtr hWnd = FindWindow("SpotifyMainWindow", null);
        if (hWnd != IntPtr.Zero) {
            SendMessage(hWnd, WM_APPCOMMAND, IntPtr.Zero, (IntPtr)(cmd << 16));
            return true;
        }
        return false;
    }
}
"@
Add-Type -TypeDefinition $sig -ErrorAction SilentlyContinue
$ok = [SpotifyCmd]::Send(${cmdNum})
Write-Output "SENT: $ok"
`;
      try {
        const out = await runPowerShell(script, 6000);
        if (out.includes('SENT: True')) {
          const actionText =
            command === 'next' ? 'Skipped to next track' :
            command === 'previous' ? 'Went back to previous track' :
            command === 'pause' ? 'Paused Spotify' :
            command === 'play' ? 'Resumed Spotify' : 'Toggled playback';
          return { success: true, message: `${actionText}.` };
        }
      } catch {}
    }

    // Fallback: send system media keys or bring Spotify into focus
    const mediaKeyMap: Record<string, string> = {
      play_pause: 'media_play_pause',
      play: 'media_play_pause',
      pause: 'media_play_pause',
      next: 'media_next',
      previous: 'media_prev',
      volume_up: 'volume_up',
      volume_down: 'volume_down',
    };

    const mappedKey = mediaKeyMap[command];
    if (mappedKey) {
      await sendKey(mappedKey);
      const actionText =
        command === 'next' ? 'Skipped to next track' :
        command === 'previous' ? 'Went back to previous track' :
        command === 'pause' ? 'Paused media playback' :
        command === 'play' ? 'Resumed media playback' :
        command === 'volume_up' ? 'Turned volume up' :
        command === 'volume_down' ? 'Turned volume down' : 'Toggled media playback';
      return { success: true, message: `${actionText}.` };
    }
  }

  if (IS_MAC) {
    const verbs: Record<string, string> = {
      play_pause: 'playpause',
      play: 'play',
      pause: 'pause',
      next: 'next track',
      previous: 'previous track',
    };
    const v = verbs[command];
    if (v) {
      try {
        await execFileAsync('osascript', ['-e', `tell application "Spotify" to ${v}`], { timeout: 8000 });
        return { success: true, message: `Executed ${command} on Spotify.` };
      } catch (e) {
        return { success: false, message: (e as Error).message };
      }
    }
  }

  return { success: false, message: `Unknown Spotify command "${command}".` };
}

/* ──────────────────────────────────────────────────────────────────────────
   HIGH-LEVEL APP CONTROLLER: GENERIC APPS
   ────────────────────────────────────────────────────────────────────────── */

export async function controlGenericApp(
  appName: string,
  command: string,
  opts?: { text?: string; query?: string; shortcut?: string; key?: string }
): Promise<{ success: boolean; message: string }> {
  const normApp = appName.trim().toLowerCase();
  const cmd = command.trim().toLowerCase();

  // 1. Focus the app first
  const focusRes = await focusApp(normApp);
  if (!focusRes.success) {
    // If not open, attempt to launch it
    const installed = await findInstalledApp(normApp);
    if (installed) {
      if (IS_WIN) {
        await execFileAsync('cmd', ['/c', 'start', '', installed.path], { windowsHide: true, timeout: 10_000 });
      } else {
        await execFileAsync('open', [installed.path], { timeout: 10_000 });
      }
      await new Promise((r) => setTimeout(r, 1000));
      await focusApp(normApp);
    } else {
      return { success: false, message: `Application "${appName}" is neither open nor found on this machine.` };
    }
  }

  await new Promise((r) => setTimeout(r, 200));

  // 2. Execute app command
  if (cmd === 'type') {
    const textToType = opts?.text || opts?.query || '';
    if (!textToType) return { success: false, message: 'Text to type is required.' };
    await typeTextIntoApp(textToType);
    return { success: true, message: `Typed text into ${appName}.` };
  }

  if (cmd === 'press_key') {
    const k = opts?.key || 'enter';
    await sendKey(k);
    return { success: true, message: `Pressed ${k} in ${appName}.` };
  }

  if (cmd === 'shortcut') {
    const s = opts?.shortcut || '';
    if (!s) return { success: false, message: 'Shortcut is required.' };
    await sendShortcut(s);
    return { success: true, message: `Sent shortcut ${s} to ${appName}.` };
  }

  if (cmd === 'save') {
    await sendShortcut('ctrl+s');
    return { success: true, message: `Saved in ${appName}.` };
  }

  if (cmd === 'new') {
    await sendShortcut('ctrl+n');
    return { success: true, message: `Created new item in ${appName}.` };
  }

  if (cmd === 'select_all') {
    await sendShortcut('ctrl+a');
    return { success: true, message: `Selected all in ${appName}.` };
  }

  if (cmd === 'close_tab') {
    await sendShortcut('ctrl+w');
    return { success: true, message: `Closed tab in ${appName}.` };
  }

  if (cmd === 'new_tab') {
    await sendShortcut('ctrl+t');
    return { success: true, message: `Opened new tab in ${appName}.` };
  }

  if (cmd === 'search') {
    const q = opts?.query || opts?.text || '';
    // Use Ctrl+F or Ctrl+L
    if (/chrome|edge|firefox|browser/i.test(normApp)) {
      await sendShortcut('ctrl+l');
      await new Promise((r) => setTimeout(r, 150));
      if (q) {
        await typeTextIntoApp(q);
        await sendKey('enter');
      }
    } else {
      await sendShortcut('ctrl+f');
      await new Promise((r) => setTimeout(r, 150));
      if (q) {
        await typeTextIntoApp(q);
        await sendKey('enter');
      }
    }
    return { success: true, message: `Searched for "${q}" in ${appName}.` };
  }

  return { success: true, message: `Focused ${appName}.` };
}
