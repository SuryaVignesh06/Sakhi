import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import fs from 'node:fs/promises';

const run = promisify(execFile);

/**
 * One screen capture, run from a real script file rather than an inline
 * command.
 *
 * Both screen features — the live mirror (agent.ts) and the one-off screenshot
 * (os.ts) — go through here. They used to each pass a screen-grab one-liner to
 * `powershell -Command`, and on some machines a security product answers that
 * with "ScriptContainedMaliciousContent" and kills it before it runs: a dense
 * inline command that reads the framebuffer is the exact shape of fileless
 * spyware to a command-line heuristic.
 *
 * The fix is to stop hiding the capture inside a command string. The script
 * lives on disk as a plainly named, readable `.ps1` with named parameters —
 * how a person would write a screenshot script — and is invoked with `-File`.
 * That is an ordinary PowerShell invocation, not an obfuscated one, and it is
 * far less likely to trip the heuristic. The file is written once and reused.
 *
 * If a scanner still refuses it, that is a false positive on the user's own
 * software doing a feature they asked for, and the honest resolution is an
 * antivirus exclusion for this app — which `AvBlockedError` tells them.
 */

/**
 * Thrown when the capture was refused by a Windows security control, not by a
 * bug. Carries whether Smart App Control is the cause, because that changes the
 * only thing that can fix it: Smart App Control hardens AMSI so the capture is
 * blocked no matter how it is written, and — this is the part that trips
 * people up — it makes Windows *ignore* Defender exclusions, so the usual
 * "add an exclusion" advice does nothing. The honest answer there is that the
 * feature cannot run until Smart App Control is turned off, which is a real,
 * one-way decision that belongs to the person at the machine.
 */
export class AvBlockedError extends Error {
  readonly code = 'av_blocked';
  readonly sac: boolean;
  constructor(sac: boolean) {
    super(
      sac
        ? 'Smart App Control on your computer is blocking Sakhi from reading ' +
          'the screen. While it is on, Windows blocks this and ignores ' +
          'antivirus exclusions, so the only way to use screen mirroring is ' +
          'to turn Smart App Control off (Windows Security → App & browser ' +
          'control → Smart App Control) — a change Windows will not let you ' +
          'undo without reinstalling, so it is your call.'
        : 'Your antivirus blocked Sakhi from reading the screen. It is a false ' +
          'positive on your own computer — add an exclusion for the Sakhi ' +
          'folder (Windows Security → Virus & threat protection → Manage ' +
          'settings → Exclusions), then try again.',
    );
    this.name = 'AvBlockedError';
    this.sac = sac;
  }
}

/**
 * Whether Smart App Control is enforced. Read once from the registry via the
 * signed `reg.exe` (itself allowed) and cached — it cannot change without a
 * reboot. `1` means enforced; `2` is evaluation mode, which also blocks.
 */
let sacPromise: Promise<boolean> | null = null;
export function smartAppControlOn(): Promise<boolean> {
  if (process.platform !== 'win32') return Promise.resolve(false);
  if (!sacPromise) {
    sacPromise = run('reg', [
      'query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy',
      '/v', 'VerifiedAndReputablePolicyState',
    ], { windowsHide: true, timeout: 5_000 })
      .then(({ stdout }) => {
        const m = stdout.match(/VerifiedAndReputablePolicyState\s+REG_DWORD\s+0x([0-9a-f]+)/i);
        const v = m ? parseInt(m[1], 16) : 0;
        return v === 1 || v === 2;
      })
      .catch(() => false);
  }
  return sacPromise;
}

/* Windows PowerShell that captures the primary screen, optionally scales it,
   draws the cursor, and saves it as PNG or JPEG. Named parameters, one clear
   step per line — deliberately readable. */
const CAPTURE_PS1 = `param(
  [int]$Width = 0,
  [int]$Quality = 45,
  [string]$Format = 'jpeg',
  [Parameter(Mandatory = $true)][string]$Out
)

$ErrorActionPreference = 'Stop'

# Become DPI-aware BEFORE measuring or copying the screen.
#
# Without this, on a display scaled above 100% (150%, 200% — the norm on a
# high-DPI laptop) the process reports the screen's PHYSICAL size but CopyFromScreen
# reads in the smaller VIRTUALISED coordinate space, so only the top-left corner
# is captured and the rest is blank — at 200% that is exactly one quarter of the
# screen. Declaring per-monitor-v2 awareness makes both agree in real pixels, so
# the whole screen is captured at native resolution (also sharper). Must run
# before any Windows.Forms / GDI call, hence before the Add-Type lines below.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class SakhiDpi {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int value);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public static void Enable() {
    try { if (SetProcessDpiAwarenessContext((IntPtr)(-4))) return; } catch {}   // PER_MONITOR_AWARE_V2
    try { SetProcessDpiAwareness(2); return; } catch {}                          // PROCESS_PER_MONITOR_DPI_AWARE
    try { SetProcessDPIAware(); } catch {}                                       // System DPI aware (fallback)
  }
}
'@
[SakhiDpi]::Enable()

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$shot = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
$graphics = [System.Drawing.Graphics]::FromImage($shot)
$graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)

try {
  $cursor = [System.Windows.Forms.Cursor]::Position
  $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), 2
  $graphics.DrawEllipse($pen, $cursor.X - 7, $cursor.Y - 7, 14, 14)
  $pen.Dispose()
} catch { }

$graphics.Dispose()
$image = $shot

if ($Width -gt 0 -and $Width -lt $bounds.Width) {
  $height = [int][Math]::Round($bounds.Height * $Width / $bounds.Width)
  $image = New-Object System.Drawing.Bitmap $Width, $height
  $resizer = [System.Drawing.Graphics]::FromImage($image)
  $resizer.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::Bilinear
  $resizer.DrawImage($shot, 0, 0, $Width, $height)
  $resizer.Dispose()
  $shot.Dispose()
}

if ($Format -eq 'png') {
  $image.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
} else {
  $encoder = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
    Where-Object { $_.MimeType -eq 'image/jpeg' }
  $settings = New-Object System.Drawing.Imaging.EncoderParameters 1
  $settings.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter (
    [System.Drawing.Imaging.Encoder]::Quality, [long]$Quality)
  $image.Save($Out, $encoder, $settings)
}

$image.Dispose()
Write-Output "$($bounds.Width)x$($bounds.Height)"
`;

let scriptPathPromise: Promise<string> | null = null;

/** Writes the capture script once and returns its path, reused thereafter. */
function ensureScript(dir: string): Promise<string> {
  if (!scriptPathPromise) {
    scriptPathPromise = (async () => {
      await fs.mkdir(dir, { recursive: true });
      const file = path.join(dir, 'sakhi-capture.ps1');
      /* Rewritten every boot so an edit to CAPTURE_PS1 always takes effect and
         a corrupted file cannot wedge capture forever. */
      await fs.writeFile(file, CAPTURE_PS1, 'utf8');
      return file;
    })().catch((e) => { scriptPathPromise = null; throw e; });
  }
  return scriptPathPromise;
}

/** A scanner refusing the script surfaces this way; recognised so the caller
    can tell the user it was their AV, not a bug. */
function isAvBlock(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes('malicious') ||
    m.includes('scriptcontainedmaliciouscontent') ||
    m.includes('blocked by your antivirus') ||
    m.includes('this script contains')
  );
}

export interface CaptureResult {
  /** Screen pixel size the capture reported. */
  width: number;
  height: number;
}

/**
 * Captures the primary screen to `outFile`. Windows only; the caller checks
 * the platform. Throws {@link AvBlockedError} when a security product refuses
 * it, and the raw error otherwise.
 */
export async function captureScreen(opts: {
  outFile: string;
  scriptDir: string;
  width?: number;
  quality?: number;
  format?: 'png' | 'jpeg';
}): Promise<CaptureResult> {
  const script = await ensureScript(opts.scriptDir);
  const width = Math.max(0, Math.round(opts.width ?? 0));
  const quality = Math.max(20, Math.min(90, Math.round(opts.quality ?? 45)));
  const format = opts.format ?? 'jpeg';

  try {
    const { stdout } = await run(
      'powershell',
      [
        '-NoProfile', '-NonInteractive',
        '-File', script,
        '-Width', String(width),
        '-Quality', String(quality),
        '-Format', format,
        '-Out', opts.outFile,
      ],
      { windowsHide: true, timeout: 20_000 },
    );
    const line = stdout.trim().split(/\r?\n/).pop() ?? '0x0';
    const [w, h] = line.split('x').map(Number);
    return { width: w || 0, height: h || 0 };
  } catch (e) {
    const err = e as Error & { stderr?: string };
    const detail = `${err.message ?? ''} ${err.stderr ?? ''}`;
    if (isAvBlock(detail)) throw new AvBlockedError(await smartAppControlOn());
    throw err;
  }
}
