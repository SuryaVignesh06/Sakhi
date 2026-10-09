import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stripCourtesy } from '../intents/music.js';

const run = promisify(execFile);

/**
 * "Continue the video", "pause the music", "next song", "skip ahead 10
 * seconds" — said about whatever is already playing.
 *
 * Every player Windows knows about — YouTube in Chrome or Edge, Spotify, a
 * video player — registers a media session with the OS. This picks the one
 * the sentence is about ("video" → a browser or video player, "song" →
 * Spotify) and, among those, the one in the right state (continue → the
 * paused one, pause → the playing one), then asks it directly: play, pause,
 * next, previous, seek. No window has to be in front, nothing is clicked, and
 * nothing asks "where should I continue the video?".
 *
 * The old commands sent Spotify a window message, so "continue the video"
 * resumed Spotify — and only matched bare phrases, so "can you continue the
 * video" went to a model that had no idea what was playing.
 */

export type TransportOp = 'play' | 'pause' | 'toggle' | 'next' | 'previous' | 'stop' | 'seek';
export interface Transport { op: TransportOp; hint: 'video' | 'music' | null; seconds?: number }

const THING = String.raw`(?:the\s+|my\s+|this\s+|that\s+)?(?:video|videos|music|song|songs|track|playback|youtube|spotify|movie|film|episode|clip|audio|podcast|it|this|that)`;
const NUMBER: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, five: 5, ten: 10, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, few: 5 };

/** What the sentence asks the playing media to do, or null when it is not about that. */
export function parseTransport(text: string): Transport | null {
  const t = stripCourtesy(text).toLowerCase().replace(/[.?!,]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 80) return null;
  const hint: Transport['hint'] = /\b(?:video|videos|youtube|movie|film|episode|clip)\b/.test(t) ? 'video'
    : /\b(?:music|song|songs|track|spotify|playlist|podcast|audio)\b/.test(t) ? 'music' : null;

  /* Seek: "skip ahead 10 seconds", "go back 30 secs", "rewind a minute". */
  const seek = t.match(/^(?:skip|go|jump|move|fast\s?forward|forward|rewind|seek)\s*(ahead|forward|back(?:ward)?s?)?\s*(?:by\s+)?(\d+|a|one|two|three|five|ten|fifteen|twenty|thirty|forty|fifty|sixty|a\s+few|few)?\s*(seconds?|secs?|minutes?|mins?)?(?:\s+(?:in|on)\s+.*)?$/);
  if (seek && (seek[2] || /rewind|fast\s?forward/.test(t))) {
    const n = seek[2] ? (Number(seek[2]) || NUMBER[seek[2].replace(/^a\s+/, '')] || 10) : 10;
    const unit = seek[3]?.startsWith('min') ? 60 : 1;
    const back = /back|rewind/.test(t);
    return { op: 'seek', hint, seconds: (back ? -1 : 1) * n * unit };
  }

  if (new RegExp(String.raw`^(?:resume|continue|unpause|keep\s+playing|start\s+playing|play)(?:\s+${THING})?(?:\s+(?:again|playing|back|now|from\s+where\s+(?:it|i|we)\s+(?:left|stopped)(?:\s+off)?))?$`).test(t)) {
    return { op: 'play', hint };
  }
  if (new RegExp(String.raw`^(?:pause|stop|hold|freeze|halt)(?:\s+${THING})?(?:\s+(?:for\s+(?:a\s+)?(?:moment|sec|second|bit)|now))?$`).test(t)) {
    return { op: 'pause', hint };
  }
  if (/^(?:next|skip)(?:\s+(?:to\s+)?(?:the\s+)?(?:next\s+)?(?:video|song|track|one|episode|clip))?(?:\s+please)?$/.test(t) ||
      /^play\s+(?:the\s+)?next(?:\s+(?:video|song|track|one|episode))?$/.test(t)) {
    return { op: 'next', hint };
  }
  if (/^(?:previous|last)(?:\s+(?:video|song|track|one|episode))?$/.test(t) ||
      /^(?:play|go\s+back\s+to)\s+(?:the\s+)?(?:previous|last)(?:\s+(?:video|song|track|one|episode))?$/.test(t)) {
    return { op: 'previous', hint };
  }
  return null;
}

const SCRIPT = (tr: Transport) => String.raw`
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + '`' + String.raw`1' })[0]
  function Await($op, $t) { $x = $asTask.MakeGenericMethod($t).Invoke($null, @($op)); $x.Wait(-1) | Out-Null; $x.Result }
  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime] | Out-Null
  $mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
  $all = @($mgr.GetSessions())
  if ($all.Count -eq 0) { '{"ok":false,"error":"none"}'; return }
  $cur = $mgr.GetCurrentSession()
  $op = '${tr.op}'; $hint = '${tr.hint ?? ''}'
  $best = $null; $bestScore = -999
  foreach ($s in $all) {
    $app = [string]$s.SourceAppUserModelId
    $st = [string]$s.GetPlaybackInfo().PlaybackStatus
    $sc = 0
    if ($cur -and $app -eq [string]$cur.SourceAppUserModelId) { $sc += 3 }
    $music = $app -match 'spotify|music|groove|zune|itunes|deezer|tidal|amazon|wynk|gaana|jiosaavn'
    $video = ($app -match 'chrome|msedge|firefox|brave|opera|vivaldi|arc|vlc|mpc|movies|video|netflix|prime|player|potplayer')
    if ($hint -eq 'video') { if ($video) { $sc += 6 } elseif ($music) { $sc -= 5 } }
    if ($hint -eq 'music') { if ($music) { $sc += 6 } elseif ($video) { $sc -= 2 } }
    if ($op -eq 'play' -and $st -eq 'Paused') { $sc += 4 }
    if ($op -eq 'pause' -and $st -eq 'Playing') { $sc += 4 }
    if ($op -ne 'play' -and $op -ne 'pause' -and $st -eq 'Playing') { $sc += 3 }
    if ($sc -gt $bestScore) { $best = $s; $bestScore = $sc }
  }
  $ok = $false
  switch ($op) {
    'play' { $ok = Await ($best.TryPlayAsync()) ([bool]) }
    'pause' { $ok = Await ($best.TryPauseAsync()) ([bool]) }
    'toggle' { $ok = Await ($best.TryTogglePlayPauseAsync()) ([bool]) }
    'stop' { $ok = Await ($best.TryStopAsync()) ([bool]) }
    'next' { $ok = Await ($best.TrySkipNextAsync()) ([bool]) }
    'previous' { $ok = Await ($best.TrySkipPreviousAsync()) ([bool]) }
    'seek' {
      $tl = $best.GetTimelineProperties()
      $to = [long]($tl.Position.Ticks + ${Math.round((tr.seconds ?? 0) * 10_000_000)})
      if ($to -lt 0) { $to = 0 }
      $ok = Await ($best.TryChangePlaybackPositionAsync($to)) ([bool])
    }
  }
  $p = Await ($best.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  @{ ok = [bool]$ok; app = [string]$best.SourceAppUserModelId; title = [string]$p.Title; artist = [string]$p.Artist } | ConvertTo-Json -Compress
} catch { @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress }
`;

const KEY: Partial<Record<TransportOp, number>> = { play: 0xB3, pause: 0xB3, toggle: 0xB3, next: 0xB0, previous: 0xB1, stop: 0xB2 };

/** Do it to the right player. Returns a sentence for the reply. */
export async function transport(tr: Transport): Promise<{ ok: boolean; message: string }> {
  if (process.platform !== 'win32') return { ok: false, message: 'Media control is set up for Windows only.' };
  let r: any = null;
  try {
    const { stdout } = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT(tr)], { windowsHide: true, timeout: 15_000 });
    r = JSON.parse(stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? '{}');
  } catch { r = null; }

  const what = r?.title ? `“${String(r.title).slice(0, 60)}”` : tr.hint === 'video' ? 'the video' : tr.hint === 'music' ? 'the music' : 'it';
  if (r?.error === 'none') return { ok: false, message: 'Nothing is playing on the laptop right now.' };
  if (!r?.ok) {
    /* Retry through the shared session controller and report its real result. */
    const vk = KEY[tr.op];
    if (vk !== undefined) {
      const { control } = await import('./media.js');
      const done = await control(tr.op === 'toggle' ? 'playpause' : tr.op).catch(() => false);
      if (done) return { ok: true, message: tr.op === 'next' ? 'Skipped.' : tr.op === 'previous' ? 'Went back.' : 'Done.' };
      return { ok: false, message: `That player could not accept the ${tr.op} control.` };
    }
    return { ok: false, message: `I couldn't move ${what} — that player doesn't allow seeking from outside.` };
  }
  const secs = Math.abs(tr.seconds ?? 0);
  const span = secs >= 60 && secs % 60 === 0 ? `${secs / 60} minute${secs === 60 ? '' : 's'}` : `${secs} seconds`;
  const msg = tr.op === 'play' ? `Continuing ${what}.`
    : tr.op === 'pause' ? `Paused ${what}.`
    : tr.op === 'next' ? `Skipped to the next one${r?.title ? '' : ''}.`
    : tr.op === 'previous' ? 'Went back to the previous one.'
    : tr.op === 'seek' ? `${(tr.seconds ?? 0) < 0 ? 'Went back' : 'Skipped ahead'} ${span} in ${what}.`
    : 'Done.';
  return { ok: true, message: msg };
}
export const _internals = { SCRIPT };
