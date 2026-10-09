import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

/**
 * The user's real browsers, with their real profiles.
 *
 * "Open YouTube" from the phone used to start Playwright's own Chromium: a
 * fresh, signed-out window with no history, no extensions and none of the
 * user's accounts — a guest browser, in effect. That is fine for the assistant
 * to drive a page it has to read back, and wrong for the person who just
 * wanted their YouTube, in their Chrome, signed in as them.
 *
 * So the browser actions now ask *which profile* before opening anything,
 * and this module is what makes that question answerable: it reads each
 * installed browser's `Local State` file (the same JSON Chrome's own profile
 * picker reads) and opens a URL in a chosen profile with
 * `--profile-directory=<dir>`, which Chrome honours whether or not it is
 * already running.
 *
 * Nothing is written to any profile. Nothing here needs a browser driver.
 */

export interface BrowserProfile {
  /** Stable id the phone sends back, e.g. `chrome:Default`, `edge:Profile 1`. */
  id: string;
  browser: 'chrome' | 'edge' | 'brave';
  browserName: string;
  /** The on-disk directory name Chrome expects in --profile-directory. */
  directory: string;
  /** What the person called it, or Chrome's default label. */
  name: string;
  /** The signed-in Google/Microsoft account, if any. */
  email: string | null;
  /** The account's display name, when different from the profile name. */
  accountName: string | null;
  /** True for the profile Chrome opened most recently. */
  lastUsed: boolean;
  /** The account picture the browser itself shows for this profile, if it has one on disk. */
  picture: string | null;
}

/** The pseudo-profile that keeps the old behaviour available as a choice. */
export const SAKHI_BROWSER_ID = 'sakhi';

interface Vendor {
  browser: BrowserProfile['browser'];
  browserName: string;
  userData: () => string[];
  exe: () => string[];
}

const home = os.homedir();
const local = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
const pf = process.env.ProgramFiles ?? 'C:\\Program Files';
const pf86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';

const VENDORS: Vendor[] = [
  {
    browser: 'chrome', browserName: 'Chrome',
    userData: () => process.platform === 'win32'
      ? [path.join(local, 'Google', 'Chrome', 'User Data')]
      : process.platform === 'darwin'
        ? [path.join(home, 'Library', 'Application Support', 'Google', 'Chrome')]
        : [path.join(home, '.config', 'google-chrome')],
    exe: () => process.platform === 'win32'
      ? [
        path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ]
      : process.platform === 'darwin'
        ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
        : ['google-chrome', 'google-chrome-stable', 'chrome'],
  },
  {
    browser: 'edge', browserName: 'Edge',
    userData: () => process.platform === 'win32'
      ? [path.join(local, 'Microsoft', 'Edge', 'User Data')]
      : process.platform === 'darwin'
        ? [path.join(home, 'Library', 'Application Support', 'Microsoft Edge')]
        : [path.join(home, '.config', 'microsoft-edge')],
    exe: () => process.platform === 'win32'
      ? [
        path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ]
      : process.platform === 'darwin'
        ? ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
        : ['microsoft-edge', 'microsoft-edge-stable'],
  },
  {
    browser: 'brave', browserName: 'Brave',
    userData: () => process.platform === 'win32'
      ? [path.join(local, 'BraveSoftware', 'Brave-Browser', 'User Data')]
      : process.platform === 'darwin'
        ? [path.join(home, 'Library', 'Application Support', 'BraveSoftware', 'Brave-Browser')]
        : [path.join(home, '.config', 'BraveSoftware', 'Brave-Browser')],
    exe: () => process.platform === 'win32'
      ? [
        path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
        path.join(pf86, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      ]
      : process.platform === 'darwin'
        ? ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser']
        : ['brave-browser', 'brave'],
  },
];

function firstExisting(candidates: string[]): string | null {
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch { /* unreadable */ }
  }
  return null;
}

/**
 * Reads one browser's profiles from its `Local State`.
 *
 * `profile.info_cache` is keyed by directory name — `Default`, `Profile 1` —
 * and each entry carries the display name and the signed-in account. It is
 * the file Chrome's own "Who's using Chrome?" picker is built from, so what
 * the phone lists is exactly what the user sees on the laptop.
 */
function readVendor(v: Vendor): BrowserProfile[] {
  const dir = firstExisting(v.userData());
  if (!dir) return [];
  let state: any;
  try {
    state = JSON.parse(fs.readFileSync(path.join(dir, 'Local State'), 'utf8'));
  } catch {
    return [];
  }
  const cache = state?.profile?.info_cache;
  if (!cache || typeof cache !== 'object') return [];
  const lastUsed: string = typeof state?.profile?.last_used === 'string' ? state.profile.last_used : 'Default';

  const out: BrowserProfile[] = [];
  for (const [directory, raw] of Object.entries<any>(cache)) {
    if (!fs.existsSync(path.join(dir, directory))) continue; // stale cache entry
    const name = typeof raw?.name === 'string' && raw.name.trim() ? raw.name.trim() : directory;
    const email = typeof raw?.user_name === 'string' && raw.user_name ? raw.user_name : null;
    const gaia = typeof raw?.gaia_name === 'string' && raw.gaia_name ? raw.gaia_name : null;
    /* The same picture the browser's own profile picker shows. */
    const picture = ['Google Profile Picture.png', 'Edge Profile Picture.png']
      .map((f) => path.join(dir, directory, f))
      .find((f) => { try { return fs.existsSync(f); } catch { return false; } }) ?? null;
    out.push({
      picture,
      id: `${v.browser}:${directory}`,
      browser: v.browser,
      browserName: v.browserName,
      directory,
      name,
      email,
      accountName: gaia && gaia !== name ? gaia : null,
      lastUsed: directory === lastUsed,
    });
  }
  /* Last-used first, then Default, then by name — the order a person expects
     to find their own profile in. */
  return out.sort((a, b) =>
    Number(b.lastUsed) - Number(a.lastUsed) ||
    Number(b.directory === 'Default') - Number(a.directory === 'Default') ||
    a.name.localeCompare(b.name));
}

let cache: { at: number; profiles: BrowserProfile[] } | null = null;

/** Every profile of every installed browser. Cached briefly; a new profile shows up within seconds. */
export function listBrowserProfiles(): BrowserProfile[] {
  if (cache && Date.now() - cache.at < 5_000) return cache.profiles;
  const profiles = VENDORS.flatMap((v) => (firstExisting(v.exe()) || process.platform !== 'win32' ? readVendor(v) : []));
  cache = { at: Date.now(), profiles };
  return profiles;
}

export function findBrowserProfile(id: string): BrowserProfile | null {
  return listBrowserProfiles().find((p) => p.id === id) ?? null;
}

const httpOnly = (raw: string): string => {
  const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  const parsed = new URL(url);
  if (!/^https?:$/.test(parsed.protocol)) throw new Error(`Refusing to open a ${parsed.protocol} URL.`);
  return parsed.toString();
};

/**
 * Opens a URL in the chosen profile of the user's own browser.
 *
 * `--profile-directory` is the documented way to pick a profile from the
 * command line; if that browser is already running the existing process picks
 * the request up and opens a tab in the right window, otherwise a window for
 * that profile is started. Either way the person lands in *their* browser.
 */
export async function openInProfile(profile: BrowserProfile, rawUrl: string): Promise<void> {
  const url = httpOnly(rawUrl);
  const vendor = VENDORS.find((v) => v.browser === profile.browser)!;
  const exe = firstExisting(vendor.exe()) ?? vendor.exe()[0];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(exe, [`--profile-directory=${profile.directory}`, url], {
      detached: true, stdio: 'ignore', windowsHide: false,
    });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

/**
 * The first real video for a YouTube search — without a browser.
 *
 * Playing "in my Chrome" means we cannot drive the page, so the search is
 * resolved here instead: the results page embeds its data as JSON, and the
 * first `videoRenderer` in it is the first video the person would have seen
 * (channels, playlists and shelves use other renderer names, which is why the
 * match is on that key and not on the first `videoId` in the file).
 */
export async function resolveYouTube(query: string): Promise<{ videoId: string; title: string } | null> {
  return (await resolveYouTubeList(query, 1))[0] ?? null;
}

/** The first `limit` videos of a YouTube search, in the order the page lists them. */
export async function resolveYouTubeList(query: string, limit = 10): Promise<{ videoId: string; title: string }[]> {
  try {
    const res = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
        // Skips the consent interstitial that would otherwise replace the results.
        Cookie: 'CONSENT=YES+; SOCS=CAI',
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return [];
    const html = await res.text();
    const out: { videoId: string; title: string }[] = [];
    const seen = new Set<string>();
    const re = /"videoRenderer":\{"videoId":"([A-Za-z0-9_-]{11})"[\s\S]{0,4000}?"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/g;
    for (let m = re.exec(html); m && out.length < limit; m = re.exec(html)) {
      if (seen.has(m[1])) continue;
      seen.add(m[1]);
      let title = m[2];
      try { title = JSON.parse(`"${m[2]}"`); } catch { /* keep the raw text */ }
      out.push({ videoId: m[1], title });
    }
    return out;
  } catch {
    return [];
  }
}
