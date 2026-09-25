import { readdir } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * What is actually installed on this machine.
 *
 * The routing question "is WhatsApp a website or an app?" has no universal
 * answer — it depends entirely on whose machine you are standing in front of.
 * Spotify, WhatsApp, Slack, Notion and Teams all ship as desktop applications
 * that are also web properties, so a router that hard-codes either answer is
 * wrong for half its users.
 *
 * So we look. The Start Menu (Windows), /Applications (macOS) and the
 * freedesktop entries (Linux) are the OS's own record of what a person can
 * launch, and reading them is cheap. If the name is there it is an app and the
 * Desktop agent takes it; if it is not, it is a website and the Browser agent
 * takes it.
 *
 * `tools/apps.ts` answers a different question — whether a *developer* tool's
 * CLI works — and probes by running it. This one enumerates, because it has to
 * answer for names nobody listed in advance.
 */

export interface InstalledApp {
  /** As the Start Menu / Applications folder shows it. */
  name: string;
  /** Lower-cased and stripped, for matching. */
  key: string;
  /** The shortcut or bundle the OS knows how to open. */
  path: string;
}

const IS_WIN = platform() === 'win32';
const IS_MAC = platform() === 'darwin';

/** Directory trees worth walking, and the extension that marks an entry. */
function scanRoots(): { dir: string; ext: string }[] {
  const home = homedir();

  if (IS_WIN) {
    const appData = process.env.APPDATA ?? path.join(home, 'AppData/Roaming');
    const localAppData = process.env.LOCALAPPDATA ?? path.join(home, 'AppData/Local');
    const programData = process.env.ProgramData ?? 'C:/ProgramData';
    return [
      { dir: path.join(appData, 'Microsoft/Windows/Start Menu/Programs'), ext: '.lnk' },
      { dir: path.join(programData, 'Microsoft/Windows/Start Menu/Programs'), ext: '.lnk' },
      { dir: path.join(home, 'Desktop'), ext: '.lnk' },
      { dir: path.join(localAppData, 'Microsoft/WindowsApps'), ext: '.exe' },
      { dir: path.join(localAppData, 'Programs'), ext: '.lnk' },
      { dir: path.join(localAppData, 'Programs'), ext: '.exe' },
    ];
  }

  if (IS_MAC) {
    return [
      { dir: '/Applications', ext: '.app' },
      { dir: '/System/Applications', ext: '.app' },
      { dir: path.join(home, 'Applications'), ext: '.app' },
    ];
  }

  return [
    { dir: '/usr/share/applications', ext: '.desktop' },
    { dir: '/var/lib/flatpak/exports/share/applications', ext: '.desktop' },
    { dir: path.join(home, '.local/share/applications'), ext: '.desktop' },
  ];
}

/**
 * Normalises a name to something two spellings of the same app agree on.
 *
 * "WhatsApp", "whats app" and "WhatsApp Desktop" all have to collapse onto one
 * key, or the check fires for the spelling the user did not use.
 */
export function appKey(raw: string): string {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/\.(lnk|app|desktop|exe)$/i, '')
    .replace(/\b(desktop|app|application|for windows|beta|preview|x64|64[- ]bit|32[- ]bit)\b/g, '')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

/** Walks one tree, shallowly. Start Menus nest one folder deep, not ten. */
async function walk(dir: string, ext: string, depth: number, out: InstalledApp[]): Promise<void> {
  if (depth > 2 || out.length > 600) return;

  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return; /* Missing or unreadable — that is an answer, not an error. */
  }

  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);

    /* A macOS bundle is a directory that IS the app, so it is matched before
       being descended into — otherwise every .app becomes a folder to walk. */
    if (e.name.toLowerCase().endsWith(ext)) {
      const name = e.name.slice(0, -ext.length);
      out.push({ name, key: appKey(name), path: full });
      continue;
    }

    if (e.isDirectory()) await walk(full, ext, depth + 1, out);
  }
}

/**
 * Windows' own list of launchable apps, Store apps included.
 *
 * Store (MSIX) apps — Claude, WhatsApp, Spotify from the Store, the new
 * Notepad — have no .lnk in any Start Menu folder, so the walk above never
 * sees them and "open claude app" was answered with "not installed" on a
 * machine that had it. `Get-StartApps` is what the Start menu itself reads;
 * its AppID opens through `shell:AppsFolder`.
 */
async function startApps(out: InstalledApp[]): Promise<void> {
  try {
    const { stdout } = await execFileAsync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', 'Get-StartApps | ForEach-Object { "$($_.Name)`t$($_.AppID)" }'],
      { windowsHide: true, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 }
    );
    for (const line of stdout.split(/\r?\n/)) {
      const [name, id] = line.split('\t').map((s) => s?.trim());
      /* Plain paths are already covered by the .lnk walk with a better target. */
      if (!name || !id || /^[a-z]:\\/i.test(id) || /^https?:/i.test(id)) continue;
      out.push({ name, key: appKey(name), path: `shell:AppsFolder\\${id}` });
    }
  } catch { /* no Get-StartApps (old Windows) — the walk still stands */ }
}

/* Cached for the process. Installing an app mid-session is rare enough that a
   five-minute window is not worth a filesystem watcher, and the alternative —
   walking three trees on every message — is a router that costs more than the
   planning call it replaces. */
let cache: { at: number; apps: InstalledApp[] } | null = null;
const TTL_MS = 5 * 60_000;

export async function installedApps(): Promise<InstalledApp[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.apps;

  const out: InstalledApp[] = [];
  await Promise.all([
    ...scanRoots().map((r) => walk(r.dir, r.ext, 0, out)),
    IS_WIN ? startApps(out) : Promise.resolve(),
  ]);

  /* One entry per app: the Start Menu happily lists the same program in a
     vendor folder and at the top level. */
  const seen = new Set<string>();
  /* A real shortcut beats an AppsFolder id for the same app: it carries the
     program's own arguments and working directory. */
  out.sort((a, b) => Number(a.path.startsWith('shell:')) - Number(b.path.startsWith('shell:')));
  const apps = out.filter((a) => a.key && !seen.has(a.key) && seen.add(a.key));

  cache = { at: Date.now(), apps };
  return apps;
}

/** `claude-ssh-proxy`, `code-tunnel`, `spotify_cli`: command-line executables, not apps anyone opens. */
const CLI_LIKE = /^[a-z0-9]+(?:[-_][a-z0-9]+)+$/;

/** Start-menu entries that sit next to an app but are not it. */
const HELPER =
  /\b(uninstall|uninstaller|askpass|helper|updater|update|setup|installer|readme|read me|help|documentation|docs|license|website|release notes|manual|crash|reporter|repair|safe mode|debug|console|command line|cli|config|configuration|migration|tool ?kit|sdk)\b|[-_](askpass|helper|updater|setup|uninstall)\b/i;

/**
 * The installed app a name refers to, or null.
 *
 * Exact key first, then prefix, then substring — in that order, so "code" does
 * not resolve to "Visual Studio Code Insiders" while a plain "Visual Studio
 * Code" is sitting there.
 */
export async function findInstalledApp(name: string): Promise<InstalledApp | null> {
  const key = appKey(name);
  if (key.length < 3) return null; /* Two letters match half the Start Menu. */

  const apps = await installedApps();
  /* A prefix or substring match must be the app itself, not something that
     ships beside it. "claude" used to resolve to "claude-ssh-askpass" — a
     credential helper — and "open claude app" launched that. Of what is
     left, the shortest name is the closest to what was said. */
  const real = apps.filter((a) => !HELPER.test(a.name) && !CLI_LIKE.test(a.name));
  const shortest = (list: InstalledApp[]) => list.sort((a, b) => a.key.length - b.key.length)[0];
  const found =
    apps.find((a) => a.key === key) ??
    shortest(real.filter((a) => a.key.startsWith(key))) ??
    shortest(real.filter((a) => a.key.includes(key))) ??
    null;

  if (found) return found;

  /* Check if system has the binary or protocol handler (e.g. Spotify, Slack) */
  try {
    if (IS_WIN) {
      const { stdout } = await execFileAsync('where.exe', [key], { windowsHide: true, timeout: 2000 });
      /* PATH is mostly command-line tools. `where claude` finds the Claude
         Code CLI in ~/.local/bin, and "open claude app" must not answer that
         by starting a console — only an installed program's own .exe counts. */
      const first = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) =>
          /\.exe$/i.test(l) &&
          /\\(Program Files( \(x86\))?|WindowsApps|AppData\\Local\\Programs)\\/i.test(l) &&
          !/\\(bin|node_modules|npm|scripts)\\/i.test(l));
      if (first) {
        const title = name.trim().charAt(0).toUpperCase() + name.trim().slice(1);
        return { name: title, key, path: first };
      }
    } else {
      const { stdout } = await execFileAsync('which', [key], { timeout: 2000 });
      const first = stdout.split(/\r?\n/)[0]?.trim();
      if (first) {
        const title = name.trim().charAt(0).toUpperCase() + name.trim().slice(1);
        return { name: title, key, path: first };
      }
    }
  } catch {
    /* not in PATH */
  }

  if (IS_WIN) {
    try {
      await execFileAsync('reg', ['query', `HKCR\\${key}`], { windowsHide: true, timeout: 2000 });
      const title = name.trim().charAt(0).toUpperCase() + name.trim().slice(1);
      return { name: title, key, path: `${key}:` };
    } catch {
      /* protocol not registered */
    }
  }

  return null;
}

/** Drops the cache, so a freshly installed app is visible without a restart. */
export function forgetInstalledApps(): void {
  cache = null;
}
