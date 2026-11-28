import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { browserBridge } from '../browser/bridge.js';
import { keepFullSpeed } from '../system/fullSpeed.js';

const run = promisify(execFile);

/**
 * Now-playing metadata and transport control, kept deliberately separate from
 * the screen/input helper in agent.ts.
 *
 * The reason is antivirus, not tidiness. A single long-lived script that both
 * captures the screen and synthesises keystrokes is, byte for byte, the shape
 * of a keylogging RAT, and Defender's script scanner blocks it on sight. This
 * module reads Windows' media-session layer and asks the displayed session
 * directly to play, pause or skip. Only volume still uses media keys.
 *
 * `nowPlaying` reflects whatever holds the session — Spotify, a video player,
 * or a YouTube tab in Chrome/Edge — which is exactly the "play a song on
 * YouTube and control it from my phone" case.
 */

export function available(): boolean { return process.platform === 'win32'; }

export interface NowPlaying {
  active: boolean;
  title?: string; artist?: string; album?: string; app?: string; artwork?: string; sessionId?: string;
  status?: string; position?: number; duration?: number;
  canNext?: boolean; canPrev?: boolean;
  /** When `position` was true (ms since epoch), so a client can move the bar smoothly between updates. */
  positionAt?: number;
  canSeek?: boolean;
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
  $best = $s; $bestScore = -1
  foreach ($candidate in $mgr.GetSessions()) {
    $state = [string]$candidate.GetPlaybackInfo().PlaybackStatus
    $score = 0
    if ($state -eq 'Playing') { $score = 100 }
    elseif ($state -eq 'Paused') { $score = 20 }
    if ($s -and $candidate.SourceAppUserModelId -eq $s.SourceAppUserModelId) { $score += 5 }
    if ($score -gt $bestScore) { $best = $candidate; $bestScore = $score }
  }
  $s = $best
  if ($s -eq $null) { '{"active":false}'; return }
  $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  $pb = $s.GetPlaybackInfo(); $tl = $s.GetTimelineProperties()
  $o = [ordered]@{
    active = $true; title = [string]$p.Title; artist = [string]$p.Artist; album = [string]$p.AlbumTitle
    app = [string]$s.SourceAppUserModelId; sessionId = [string]$s.SourceAppUserModelId; status = [string]$pb.PlaybackStatus
    position = [double]$tl.Position.TotalSeconds; duration = [double]$tl.EndTime.TotalSeconds
    canNext = [bool]$pb.Controls.IsNextEnabled; canPrev = [bool]$pb.Controls.IsPreviousEnabled
  }
  # Optional extras: a player that cannot report them still reports playback.
  try { $o.positionAt = [double]$tl.LastUpdatedTime.ToUnixTimeMilliseconds() } catch { }
  try { $o.canSeek = [bool]$pb.Controls.IsPlaybackPositionEnabled } catch { }
  # Browser media sessions often report only Chrome/Edge. Match the exact
  # current track against an exposed window title before assigning a service.
  if ($o.app -match 'chrome|msedge|firefox|brave|opera' -and $p.Title) {
    $match = Get-Process -ErrorAction SilentlyContinue | Where-Object {
      $_.MainWindowTitle -and $_.MainWindowTitle.IndexOf([string]$p.Title, [StringComparison]::OrdinalIgnoreCase) -ge 0
    } | Select-Object -First 1
    if ($match.MainWindowTitle -match 'YouTube') { $o.app = 'YouTube' }
    elseif ($match.MainWindowTitle -match 'Spotify') { $o.app = 'Spotify' }
  }
  # Artwork is optional: a player without a thumbnail must still report playback.
  try {
    if ($p.Thumbnail) {
      [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType=WindowsRuntime] | Out-Null
      $stream = Await ($p.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
      # PowerShell receives an unprojected COM object here. Convert it through
      # the typed WinRT stream adapter instead of reading COM properties.
      $asStream = ([System.IO.WindowsRuntimeStreamExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsStreamForRead' -and $_.GetParameters().Count -eq 1 })[0]
      $netStream = $asStream.Invoke($null, @($stream))
      if ($netStream.Length -gt 0 -and $netStream.Length -lt 8388608) {
        $memory = [System.IO.MemoryStream]::new()
        $netStream.CopyTo($memory)
        $bytes = $memory.ToArray()
        $memory.Dispose()
        $mime = ''
        if ($bytes.Length -ge 12) {
          if ($bytes[0] -eq 255 -and $bytes[1] -eq 216) { $mime = 'image/jpeg' }
          elseif ($bytes[0] -eq 137 -and $bytes[1] -eq 80 -and $bytes[2] -eq 78 -and $bytes[3] -eq 71) { $mime = 'image/png' }
          elseif ([Text.Encoding]::ASCII.GetString($bytes, 0, 3) -eq 'GIF') { $mime = 'image/gif' }
          elseif ([Text.Encoding]::ASCII.GetString($bytes, 0, 2) -eq 'BM') { $mime = 'image/bmp' }
          elseif ([Text.Encoding]::ASCII.GetString($bytes, 0, 4) -eq 'RIFF' -and [Text.Encoding]::ASCII.GetString($bytes, 8, 4) -eq 'WEBP') { $mime = 'image/webp' }
        }
        if ($mime -match '^image/(jpeg|jpg|png|webp|bmp|gif)$') {
          $o.artwork = 'data:' + $mime + ';base64,' + [Convert]::ToBase64String($bytes)
        }
      }
      $netStream.Dispose()
    }
  } catch { }
  $o | ConvertTo-Json -Compress
} catch { '{"active":false}' }
`;

// One resident reader avoids launching PowerShell on every widget refresh.
// Playback changes are checked every 200ms; artwork is reused for the same
// track, and the widget receives changes over its authenticated SSE channel.
const WATCH_SCRIPT = `function ReadMedia {\n${NOW_SCRIPT
  .replace('  # Artwork is optional:', `  $trackKey = $o.sessionId + '|' + $o.title + '|' + $o.artist + '|' + $o.album\n  if ($script:lastTrack -eq $trackKey) { $o.artwork = $script:lastArtwork }\n  # Artwork is optional:`)
  .replace('if ($p.Thumbnail) {', 'if ($p.Thumbnail -and $script:lastTrack -ne $trackKey) {')
  .replace('  $o | ConvertTo-Json -Compress', '  $script:lastTrack = $trackKey; $script:lastArtwork = $o.artwork\n  $o | ConvertTo-Json -Compress')}\n}\n$previous = ''; while ($true) { $next = ReadMedia; if ($next -ne $previous) { [Console]::Out.WriteLine($next); [Console]::Out.Flush(); $previous = $next }; Start-Sleep -Milliseconds 200 }`;

let watcher: ChildProcess | undefined;
let latest: NowPlaying | undefined;
let first: Promise<void> | undefined;
let restart: ReturnType<typeof setTimeout> | undefined;
let lease: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<(media: NowPlaying) => void>();

export function stopMediaMonitor() {
  clearTimeout(restart); clearTimeout(lease);
  restart = lease = undefined;
  const child = watcher; watcher = undefined; first = undefined; latest = undefined;
  child?.kill();
}

function startMediaMonitor() {
  if (!available()) return;
  clearTimeout(lease);
  if (!listeners.size) lease = setTimeout(stopMediaMonitor, 30_000);
  if (watcher) return;
  let ready = () => {};
  first = new Promise<void>(resolve => { ready = resolve; });
  const child = watcher = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WATCH_SCRIPT], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  keepFullSpeed(child.pid);
  let pending = '';
  child.stdout!.setEncoding('utf8');
  child.stdout!.on('data', (chunk: string) => {
    pending += chunk;
    if (pending.length > (16 << 20)) { pending = ''; return; }
    let cut: number;
    while ((cut = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, cut).trim(); pending = pending.slice(cut + 1);
      try {
        const media = JSON.parse(line) as NowPlaying;
        if (typeof media.active !== 'boolean' || watcher !== child) continue;
        latest = media; ready();
        for (const listener of listeners) listener(media);
      } catch { /* Ignore diagnostic lines, never publish guessed state. */ }
    }
  });
  const ended = () => {
    if (watcher !== child) return;
    watcher = undefined; first = undefined; latest = undefined; ready();
    for (const listener of listeners) listener({ active: false });
    if (listeners.size) restart = setTimeout(startMediaMonitor, 1000);
  };
  child.on('error', ended); child.on('exit', ended);
}

export function subscribeNowPlaying(listener: (media: NowPlaying) => void): () => void {
  listeners.add(listener); startMediaMonitor();
  if (latest) listener(latest);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) { clearTimeout(lease); lease = setTimeout(stopMediaMonitor, 30_000); }
  };
}

export async function nowPlaying(): Promise<NowPlaying> {
  if (!available()) return { active: false };
  startMediaMonitor();
  if (first && !latest) await Promise.race([first, new Promise<void>(resolve => {
    const timer = setTimeout(resolve, 4000); timer.unref();
  })]);
  if (latest) return latest;
  try {
    const { stdout } = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', NOW_SCRIPT], {
      timeout: 12_000, windowsHide: true, maxBuffer: 12 << 20,
    });
    const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? '{"active":false}';
    const media = JSON.parse(line) as NowPlaying;
    // The installed helper can identify a web player even when Windows
    // reports only a browser name. Match the current track before using it.
    if (media.active && media.title && /chrome|msedge|edge|firefox|brave|opera/i.test(media.app ?? '')) {
      const tab = browserBridge.status().browsers.map(browser => browser.tab).find(tab =>
        tab?.title.toLowerCase().includes(media.title!.toLowerCase()));
      if (tab) {
        try {
          const host = new URL(tab.url).hostname;
          if (/(^|\.)youtube\.com$/.test(host)) {
            media.app = 'YouTube';
            const videoId = new URL(tab.url).searchParams.get('v');
            if (!media.artwork && videoId && /^[\w-]{11}$/.test(videoId)) media.artwork = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
          }
          else if (/(^|\.)spotify\.com$/.test(host)) media.app = 'Spotify';
        } catch { /* A missing service URL keeps the browser icon. */ }
      }
    }
    if (media.active && media.title && !media.artwork &&
        /chrome|msedge|firefox|brave|opera/i.test(media.sessionId ?? media.app ?? '') && browserBridge.connected()) {
      try {
        const snapshot = await browserBridge.call<{ title: string; artwork: string } | null>('mediaSnapshot', { title: media.title }, 3000);
        if (snapshot?.title?.trim().toLowerCase() === media.title.trim().toLowerCase() &&
            typeof snapshot.artwork === 'string' && snapshot.artwork.length < (12 << 20) &&
            /^(https?:\/\/|data:image\/(png|jpeg|jpg|webp|gif|bmp);base64,)/i.test(snapshot.artwork)) {
          media.artwork = snapshot.artwork;
        }
      } catch { /* Older or disconnected helpers leave native metadata intact. */ }
    }
    return media;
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

const SESSION_METHOD: Record<string, string> = {
  playpause: 'TryTogglePlayPauseAsync', play: 'TryPlayAsync', pause: 'TryPauseAsync',
  next: 'TrySkipNextAsync', previous: 'TrySkipPreviousAsync', stop: 'TryStopAsync',
};

const controlScript = (op: string, sessionId?: string, seconds = 0) => String.raw`
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + '`' + String.raw`1' })[0]
  function Await($op, $t) { $x = $asTask.MakeGenericMethod($t).Invoke($null, @($op)); $x.Wait(-1) | Out-Null; $x.Result }
  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime] | Out-Null
  $mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
  $wanted = '${(sessionId ?? '').replace(/'/g, "''")}'
  $current = $mgr.GetCurrentSession(); $best = $null; $bestScore = -1
  foreach ($s in $mgr.GetSessions()) {
    if ($wanted -and $s.SourceAppUserModelId -ne $wanted) { continue }
    $state = [string]$s.GetPlaybackInfo().PlaybackStatus
    $score = 0
    if ($state -eq 'Playing') { $score = 100 } elseif ($state -eq 'Paused') { $score = 20 }
    if ($current -and $s.SourceAppUserModelId -eq $current.SourceAppUserModelId) { $score += 5 }
    if ($score -gt $bestScore) { $best = $s; $bestScore = $score }
  }
  if (!$best) { '{"done":false}'; return }
  $done = Await ($best.${op === 'seek' ? `TryChangePlaybackPositionAsync([long]${Math.max(0, Math.round(seconds * 10_000_000))})` : `${SESSION_METHOD[op]}()`}) ([bool])
  @{ done = [bool]$done } | ConvertTo-Json -Compress
} catch { '{"done":false}' }
`;

export async function control(op: string, sessionId?: string, seconds?: number): Promise<boolean> {
  if (!available()) return false;
  if (SESSION_METHOD[op] || op === 'seek') {
    if (op === 'seek' && !(Number.isFinite(seconds) && (seconds as number) >= 0)) return false;
    const { stdout } = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', controlScript(op, sessionId, seconds)], { timeout: 12_000, windowsHide: true });
    return JSON.parse(stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? '{}').done === true;
  }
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

export const _internals = { NOW_SCRIPT, controlScript };
