import { readdir } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import path from 'node:path';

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
    const programData = process.env.ProgramData ?? 'C:/ProgramData';
    return [
      { dir: path.join(appData, 'Microsoft/Windows/Start Menu/Programs'), ext: '.lnk' },
      { dir: path.join(programData, 'Microsoft/Windows/Start Menu/Programs'), ext: '.lnk' },
      { dir: path.join(home, 'Desktop'), ext: '.lnk' },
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

/* Cached for the process. Installing an app mid-session is rare enough that a
   five-minute window is not worth a filesystem watcher, and the alternative —
   walking three trees on every message — is a router that costs more than the
   planning call it replaces. */
let cache: { at: number; apps: InstalledApp[] } | null = null;
const TTL_MS = 5 * 60_000;

export async function installedApps(): Promise<InstalledApp[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.apps;

  const out: InstalledApp[] = [];
  await Promise.all(scanRoots().map((r) => walk(r.dir, r.ext, 0, out)));

  /* One entry per app: the Start Menu happily lists the same program in a
     vendor folder and at the top level. */
  const seen = new Set<string>();
  const apps = out.filter((a) => a.key && !seen.has(a.key) && seen.add(a.key));

  cache = { at: Date.now(), apps };
  return apps;
}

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
  return (
    apps.find((a) => a.key === key) ??
    apps.find((a) => a.key.startsWith(key)) ??
    apps.find((a) => a.key.includes(key)) ??
    null
  );
}

/** Drops the cache, so a freshly installed app is visible without a restart. */
export function forgetInstalledApps(): void {
  cache = null;
}
