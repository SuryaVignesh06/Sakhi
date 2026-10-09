import { execFile } from 'node:child_process';

/**
 * Keep Sakhi's own processes out of Windows' efficiency mode.
 *
 * Windows 11 runs processes it considers "background" — anything without a
 * window in front, which is exactly what the backend, the speech worker and
 * the native helpers are — at low power, on efficiency cores (EcoQoS). For a
 * voice assistant that is the wrong trade: measured on this machine, Kokoro's
 * first spoken sentence took 6.5 s throttled and 1.0 s unthrottled, and a
 * two-sentence reply 10.4 s against 1.5 s. Recognition, screen capture and the
 * phone's input pay the same tax.
 *
 * Each process is opted out explicitly (SetProcessInformation,
 * ProcessPowerThrottling, execution speed: off). It changes scheduling, not
 * priority — Sakhi does not take the machine from anything else, it just stops
 * being parked on the slowest cores while someone is waiting on it.
 *
 * Node cannot make that call itself, so one PowerShell does it, batched: the
 * PIDs that arrive within a moment of each other share a run.
 */

const IS_WIN = process.platform === 'win32';
const pending = new Set<number>();
const done = new Set<number>();
let timer: ReturnType<typeof setTimeout> | null = null;

const SCRIPT = (pids: number[]) => `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class SakhiSpeed {
  [StructLayout(LayoutKind.Sequential)] public struct PT { public uint Version; public uint ControlMask; public uint StateMask; }
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool SetProcessInformation(IntPtr h, int infoClass, ref PT info, int size);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  public static bool Fast(int pid) {
    IntPtr h = OpenProcess(0x0200, false, pid);
    if (h == IntPtr.Zero) return false;
    var p = new PT(); p.Version = 1; p.ControlMask = 1; p.StateMask = 0;
    bool ok = SetProcessInformation(h, 4, ref p, Marshal.SizeOf(typeof(PT)));
    CloseHandle(h);
    return ok;
  }
}
"@
$n = 0
foreach ($id in @(${pids.join(',')})) { if ([SakhiSpeed]::Fast($id)) { $n++ } }
Write-Output $n
`;

function flush(): void {
  timer = null;
  const pids = [...pending].filter((p) => !done.has(p));
  pending.clear();
  if (!pids.length) return;
  for (const p of pids) done.add(p);
  execFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT(pids)],
    { windowsHide: true, timeout: 20_000 },
    (err) => {
      if (err) {
        /* Not fatal: everything still works, only slower. Allow a retry. */
        for (const p of pids) done.delete(p);
        console.warn('[speed] could not lift Windows efficiency mode:', err.message.slice(0, 160));
      }
    },
  );
}

/** Run `pid` at full speed (Windows only; a no-op elsewhere). Batched, never throws. */
export function keepFullSpeed(pid: number | undefined): void {
  if (!IS_WIN || !pid || done.has(pid)) return;
  pending.add(pid);
  if (!timer) timer = setTimeout(flush, 60);
}

/**
 * The same opt-out for the C# helpers, which make the call on themselves at
 * startup (compiled into their source).
 */
export const FULL_SPEED_CS = String.raw`
  [StructLayout(LayoutKind.Sequential)] struct PTHROTTLE { public uint Version; public uint ControlMask; public uint StateMask; }
  [DllImport("kernel32.dll")] static extern bool SetProcessInformation(IntPtr h, int infoClass, ref PTHROTTLE info, int size);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  static void FullSpeed() {
    try {
      var p = new PTHROTTLE(); p.Version = 1; p.ControlMask = 1; p.StateMask = 0;
      SetProcessInformation(GetCurrentProcess(), 4, ref p, Marshal.SizeOf(typeof(PTHROTTLE)));
    } catch { }
  }
`;
