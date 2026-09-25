import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/**
 * Now-playing metadata and transport control, kept deliberately separate from
 * the screen/input helper in agent.ts.
 *
 * The reason is antivirus, not tidiness. A single long-lived script that both
 * captures the screen and synthesises keystrokes is, byte for byte, the shape
 * of a keylogging RAT, and Defender's script scanner blocks it on sight. This
 * module does neither: it reads Windows' own media-session layer and, to
 * control playback, presses the standard media keys. That is what every media
 * app already honours and what the volume flyout itself does, so it draws no
 * such flag and needs no exclusion.
 *
 * `nowPlaying` reflects whatever holds the session — Spotify, a video player,
 * or a YouTube tab in Chrome/Edge — which is exactly the "play a song on
 * YouTube and control it from my phone" case.
 */

export function available(): boolean { return process.platform === 'win32'; }

export interface NowPlaying {
  active: boolean;
  title?: string; artist?: string; album?: string; app?: string;
  status?: string; position?: number; duration?: number;
  canNext?: boolean; canPrev?: boolean;
}

/* Read-only. Touches no input API and no screen, so it carries none of the
   signature that gets a script blocked. */
const NOW_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`+"`"+`1' })[0]
  function Await($op, $t) { $x = $asTask.MakeGenericMethod($t).Invoke($null, @($op)); $x.Wait(-1) | Out-Null; $x.Result }
  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime] | Out-Null
  $mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
  $s = $mgr.GetCurrentSession()
  if ($s -eq $null) { '{"active":false}'; return }
  $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  $pb = $s.GetPlaybackInfo(); $tl = $s.GetTimelineProperties()
  $o = [ordered]@{
    active = $true; title = [string]$p.Title; artist = [string]$p.Artist; album = [string]$p.AlbumTitle
    app = [string]$s.SourceAppUserModelId; status = [string]$pb.PlaybackStatus
    position = [double]$tl.Position.TotalSeconds; duration = [double]$tl.EndTime.TotalSeconds
    canNext = [bool]$pb.Controls.IsNextEnabled; canPrev = [bool]$pb.Controls.IsPreviousEnabled
  }
  $o | ConvertTo-Json -Compress
} catch { '{"active":false}' }
`;

export async function nowPlaying(): Promise<NowPlaying> {
  if (!available()) return { active: false };
  try {
    const { stdout } = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', NOW_SCRIPT], {
      timeout: 12_000, windowsHide: true, maxBuffer: 1 << 20,
    });
    const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? '{"active":false}';
    return JSON.parse(line) as NowPlaying;
  } catch {
    return { active: false };
  }
}

/**
 * Transport control by media key.
 *
 * A single `keybd_event` for a virtual media key is not a keylogger signature —
 * it presses one already-published key, the same as tapping the button on a
 * headset. Kept to the transport and volume keys the OS defines.
 */
const MEDIA_VK: Record<string, number> = {
  playpause: 0xB3, play: 0xB3, pause: 0xB3, next: 0xB0, previous: 0xB1, stop: 0xB2,
  volumeup: 0xAF, volumedown: 0xAE, mute: 0xAD,
};

export async function control(op: string): Promise<boolean> {
  if (!available()) return false;
  const vk = MEDIA_VK[op];
  if (vk === undefined) return false;
  const script =
    '$s = @"\n' +
    '[DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, System.UIntPtr e);\n' +
    '"@\n' +
    '$k = Add-Type -MemberDefinition $s -Name Media -Namespace Sakhi -PassThru\n' +
    `$k::keybd_event(${vk}, 0, 0, [System.UIntPtr]::Zero); $k::keybd_event(${vk}, 0, 2, [System.UIntPtr]::Zero)`;
  await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    timeout: 8_000, windowsHide: true,
  });
  return true;
}
