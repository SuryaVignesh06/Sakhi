import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { MusicKind } from '../intents/music.js';
import { closestKnown, rememberSpotifyNames } from '../intents/music.js';

const run = promisify(execFile);
const IS_WIN = process.platform === 'win32';

/**
 * Play something in the Spotify desktop app — and know that it played.
 *
 * The old way opened a search and pressed Enter, Down, Enter blind; whether
 * anything played was luck, and the reply said "Playing" either way. Now:
 *
 *   1. Spotify searches for the NAME only ("Feel"), correctly encoded.
 *   2. Its accessibility tree (switched on the way a screen reader does) is
 *      read for the "Play …" buttons on the results; the one whose name best
 *      matches — and is the right kind — is pressed.
 *   3. Playing is confirmed from Spotify's window title, which becomes
 *      "Song - Artist" while music plays.
 *   4. If the tree is not readable, a vision model points at the Play button.
 *
 * Names seen on the results are remembered (intents/music.ts), so a misheard
 * "field playlist" finds "Feel" next time.
 */

export interface SpotifyPlayResult { ok: boolean; message: string; playing?: string; picked?: string; via?: string }

const lit = (s: string) => `'${String(s).replace(/'/g, "''")}'`;

/* One PowerShell: wait for Spotify's results, pick the best Play button, press
   it, and read back the window title. Output: one JSON line. */
function uiaScript(target: string, kind: MusicKind, waitMs: number): string {
  return `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @"
using System; using System.Text; using System.Runtime.InteropServices;
public class SkSp {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint t, out IntPtr r);
  public static void Wake(IntPtr top) {
    EnumChildWindows(top, (h, l) => {
      var sb = new StringBuilder(256); GetClassName(h, sb, 256);
      if (sb.ToString().StartsWith("Chrome_RenderWidgetHostHWND")) { IntPtr r; SendMessageTimeout(h, 0x003D, IntPtr.Zero, new IntPtr(-4), 2, 500, out r); }
      return true; }, IntPtr.Zero);
  }
  public static double Sim(string a, string b) {
    a = a.ToLower().Trim(); b = b.ToLower().Trim();
    if (a.Length == 0 || b.Length == 0) return 0; if (a == b) return 1;
    var d = new int[b.Length + 1]; for (int j = 0; j <= b.Length; j++) d[j] = j;
    for (int i = 1; i <= a.Length; i++) { int prev = d[0]; d[0] = i;
      for (int j = 1; j <= b.Length; j++) { int t = d[j]; d[j] = Math.Min(Math.Min(d[j] + 1, d[j-1] + 1), prev + (a[i-1] == b[j-1] ? 0 : 1)); prev = t; } }
    return 1.0 - (double)d[b.Length] / Math.Max(a.Length, b.Length);
  }
}
"@
$target = ${lit(target)}
$kind = ${lit(kind)}
$deadline = (Get-Date).AddMilliseconds(${waitMs})
$best = $null; $bestScore = 0; $seen = @{}; $woke = $false; $h = [IntPtr]::Zero
while ((Get-Date) -lt $deadline) {
  if ($h -eq [IntPtr]::Zero) {
    $p = Get-Process -Name Spotify -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
    if ($p) { $h = $p.MainWindowHandle }
  }
  if ($h -ne [IntPtr]::Zero) {
    if (-not $woke) { [SkSp]::Wake($h); $woke = $true; Start-Sleep -Milliseconds 400 }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($h)
    $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
    $buttons = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
    $order = 0
    foreach ($b in $buttons) {
      $n = $b.Current.Name
      if (-not $n -or -not $n.StartsWith('Play ')) { continue }
      $order++
      $item = $n.Substring(5).Trim()
      $title = $item; $by = ''
      $i = $item.IndexOf(' by ')
      if ($i -gt 0) { $title = $item.Substring(0, $i); $by = $item.Substring($i + 4) }
      $seen[$title] = 1
      $s = [SkSp]::Sim($title, $target)
      $full = [SkSp]::Sim($item, $target)
      if ($full -gt $s) { $s = $full }
      if ($title.ToLower().StartsWith($target.ToLower()) -and $target.Length -ge 3) { $s = [Math]::Max($s, 0.8) }
      # tracks are announced "Play X by Y"; playlists, albums and artists are not
      if ($kind -eq 'track' -and $by) { $s += 0.08 }
      if (($kind -eq 'playlist' -or $kind -eq 'album' -or $kind -eq 'artist') -and -not $by) { $s += 0.08 }
      $s -= $order * 0.004
      if ($s -gt $bestScore) { $best = $b; $bestScore = $s }
    }
    if ($best -and $bestScore -ge 0.62) { break }
  }
  Start-Sleep -Milliseconds 350
}
$names = @($seen.Keys | Select-Object -First 60)
if ($h -eq [IntPtr]::Zero) { @{ ok = $false; error = 'spotify window not found'; names = $names } | ConvertTo-Json -Compress; exit }
if (-not $best -or $bestScore -lt 0.45) { @{ ok = $false; error = 'no matching result'; names = $names; score = $bestScore } | ConvertTo-Json -Compress; exit }
$picked = $best.Current.Name.Substring(5)
$before = (Get-Process -Name Spotify | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).MainWindowTitle
$pressed = $false
try { $best.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); $pressed = $true } catch {}
$title = ''
for ($k = 0; $k -lt 14; $k++) {
  Start-Sleep -Milliseconds 220
  $title = (Get-Process -Name Spotify | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).MainWindowTitle
  if ($title -and $title -notmatch '^Spotify( Premium| Free)?$' -and $title -ne $before) { break }
}
@{ ok = $pressed; picked = $picked; score = $bestScore; title = $title; before = $before; names = $names } | ConvertTo-Json -Compress
`;
}

async function ps(script: string, timeout: number): Promise<any> {
  try {
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024,
    });
    const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? '';
    return JSON.parse(line);
  } catch (e) {
    return { ok: false, error: (e as Error).message.slice(0, 200) };
  }
}

async function spotifyTitle(): Promise<string> {
  const r = await ps(`$p = Get-Process -Name Spotify -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; @{ t = [string]$p.MainWindowTitle } | ConvertTo-Json -Compress`, 8000);
  return String(r?.t ?? '');
}
const isPlayingTitle = (t: string) => Boolean(t) && !/^Spotify( Premium| Free)?$/.test(t);

export async function spotifyPlay(req: { query: string; kind: MusicKind; mine?: boolean }): Promise<SpotifyPlayResult> {
  if (!IS_WIN) return { ok: false, message: 'Playing in the Spotify app is set up for Windows only.' };
  let query = req.query.trim();
  /* A name heard close to one already seen in Spotify ("field" → "Feel"). */
  const known = closestKnown(query, req.kind === 'playlist' || req.mine ? 0.5 : 0.7);
  if (known) query = known;

  const uri = `spotify:search:${encodeURIComponent(query)}`;
  await run('cmd', ['/c', 'start', '', uri], { windowsHide: true, timeout: 10_000 }).catch(() => {});

  /* Long enough for a cold Spotify to start and draw its results. */
  const r = await ps(uiaScript(query, req.kind, 9000), 25_000);
  if (Array.isArray(r?.names)) rememberSpotifyNames(r.names);
  if (r?.ok) {
    const playing = isPlayingTitle(r.title) ? String(r.title) : undefined;
    return {
      ok: true, picked: r.picked, playing, via: 'uia',
      message: playing ? `Playing ${r.picked} on Spotify — ${playing}.` : `Started ${r.picked} on Spotify.`,
    };
  }

  /* The tree was not readable: look at the screen instead. */
  try {
    const { locateOnScreen } = await import('../remote/vision.js');
    const { clickMouse } = await import('../remote/agent.js');
    const what = req.kind === 'any' ? `"${query}"` : `the ${req.kind} "${query}"`;
    const spot = await locateOnScreen(
      `the round green Play button for ${what} in Spotify's search results (prefer the Top result if it is ${what}); ` +
      'if there is no green button, the row or card for it',
    );
    if (spot) {
      await clickMouse(spot.nx, spot.ny, 'left', 1);
      await new Promise((res) => setTimeout(res, 1600));
      const t = await spotifyTitle();
      if (isPlayingTitle(t)) return { ok: true, playing: t, via: 'vision', message: `Playing on Spotify — ${t}.` };
    }
  } catch { /* fall through */ }

  return {
    ok: false,
    message: `I opened Spotify's search for “${query}” but couldn't start it${r?.error === 'no matching result' ? ' — nothing in the results matched' : ''}. Tap the one you want and I'll remember it.`,
  };
}
