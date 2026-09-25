import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { ToolContext } from './registry.js';
import { listProfiles, openChrome, setDefaultProfile } from './chrome.js';
import { findInstalledApp } from './installed.js';
import { clickElement, listElements, typeInto } from './uiAutomation.js';
import {
  listDesktopWindows,
  focusApp,
  closeApp,
  typeTextIntoApp,
  sendKey,
  sendShortcut,
  clickMouse,
  scrollDesktop,
  inspectScreen,
  controlSpotify,
  controlGenericApp,
} from './desktopControl.js';

const execFileAsync = promisify(execFile);

export interface FileMatch {
  name: string;
  path: string;
}

async function searchLocalFiles(query: string): Promise<FileMatch[]> {
  const normQuery = query.toLowerCase().trim().replace(/^['"]|['"]$/g, '');
  if (!normQuery) return [];

  const searchDirs = [
    path.join(homedir(), 'Desktop'),
    path.join(homedir(), 'Documents'),
    path.join(homedir(), 'Downloads'),
    process.cwd(),
  ];

  const matches: FileMatch[] = [];
  const seenPaths = new Set<string>();

  for (const dir of searchDirs) {
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const fullPath = path.join(dir, entry.name);
        const nameLower = entry.name.toLowerCase();

        if (nameLower.includes(normQuery) || normQuery.includes(nameLower)) {
          if (!seenPaths.has(fullPath)) {
            seenPaths.add(fullPath);
            matches.push({ name: entry.name, path: fullPath });
          }
        }
      }
    } catch {
      /* ignore unreadable directory */
    }
  }

  return matches;
}

async function openPathWithOS(targetPath: string, signal?: AbortSignal) {
  if (process.platform === 'win32' && /^shell:AppsFolder\\/i.test(targetPath)) {
    /* Store apps (Claude, WhatsApp, the new Notepad) open by AppID through
       Explorer. Explorer exits 1 even when it succeeds, so its exit code says
       nothing — the launch verifier is what checks the window appeared. */
    await execFileAsync('explorer.exe', [targetPath], { shell: false, windowsHide: true, timeout: 15_000, signal })
      .catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') throw e; });
  } else if (process.platform === 'win32') {
    await execFileAsync('cmd', ['/c', 'start', '', targetPath], { shell: false, windowsHide: true, timeout: 15_000, signal });
  } else if (process.platform === 'darwin') {
    await execFileAsync('open', [targetPath], { shell: false, timeout: 15_000, signal });
  } else {
    await execFileAsync('xdg-open', [targetPath], { shell: false, timeout: 15_000, signal });
  }
}

export async function openFileOrPath(query: string, ctx: ToolContext): Promise<string> {
  const trimmed = query.trim().replace(/^['"]|['"]$/g, '');
  if (!trimmed) return JSON.stringify({ success: false, error: 'File name or path is required.' });

  ctx.progress?.(20, `Searching for "${trimmed}"…`);

  // Direct path check first
  try {
    const isAbsolute = path.isAbsolute(trimmed);
    const resolvedPath = isAbsolute ? trimmed : path.resolve(trimmed);
    const st = await stat(resolvedPath).catch(() => null);
    if (st) {
      ctx.progress?.(60, `Opening ${path.basename(resolvedPath)}…`);
      await openPathWithOS(resolvedPath, ctx.signal);
      return JSON.stringify({
        success: true,
        opened: path.basename(resolvedPath),
        path: resolvedPath,
        message: `Opened ${path.basename(resolvedPath)}.`,
      });
    }
  } catch {}

  // Search matching files across Desktop, Documents, Downloads, CWD
  const matches = await searchLocalFiles(trimmed);

  if (matches.length === 1) {
    const hit = matches[0];
    ctx.progress?.(60, `Opening ${hit.name}…`);
    await openPathWithOS(hit.path, ctx.signal);
    return JSON.stringify({
      success: true,
      opened: hit.name,
      path: hit.path,
      message: `Opened ${hit.name}.`,
    });
  }

  if (matches.length > 1) {
    ctx.progress?.(100, 'Multiple matching files found.');
    return JSON.stringify({
      success: false,
      ambiguous: true,
      message: `Found ${matches.length} files matching "${trimmed}". Ask the user which of these files they would like to open: ${matches.map(m => m.name).join(', ')}.`,
      choices: matches.map((m, idx) => `${idx + 1}. ${m.name} (${m.path})`),
    });
  }

  // Fallback: try opening with OS directly
  try {
    ctx.progress?.(50, `Attempting OS launch for "${trimmed}"…`);
    await openPathWithOS(trimmed, ctx.signal);
    return JSON.stringify({
      success: true,
      opened: trimmed,
      message: `Opened ${trimmed}.`,
    });
  } catch (e) {
    return JSON.stringify({
      success: false,
      error: `Could not find or open any file matching "${trimmed}".`,
    });
  }
}

/**
 * Desktop control — launching applications.
 *
 * SECURITY: the app name originates from the model, which is influenced by user
 * input and (once the browser tool lands) by page content. It is therefore
 * untrusted. Two rules follow, and neither is negotiable:
 *
 *   1. Never build a shell string. `execFile` with an argv array and
 *      `shell: false` means metacharacters (; | & ` $() etc.) are inert —
 *      they are passed as literal characters, not interpreted.
 *   2. Never launch an arbitrary path. Only names in ALLOWED resolve, so a
 *      prompt injection cannot reach an unlisted binary even if it defeats
 *      everything else.
 *
 * A string-interpolated `exec("start \"\" \"" + appName + "\"")` fails both:
 * an app_name of `x" & calc & "` would run calc.
 */

interface AppTarget {
  win32?: { file: string; args: string[] };
  darwin?: { file: string; args: string[] };
  linux?: { file: string; args: string[] };
}

/* Each entry names a real launcher and its arguments separately. Nothing here
   is concatenated, so nothing here can be escaped out of. */
const ALLOWED: Record<string, AppTarget> = {
  browser: {
    win32: { file: 'cmd', args: ['/c', 'start', '', 'https://'] },
    darwin: { file: 'open', args: ['-a', 'Safari'] },
    linux: { file: 'xdg-open', args: ['https://'] },
  },
  chrome: {
    win32: { file: 'cmd', args: ['/c', 'start', '', 'chrome'] },
    darwin: { file: 'open', args: ['-a', 'Google Chrome'] },
    linux: { file: 'google-chrome', args: [] },
  },
  firefox: {
    win32: { file: 'cmd', args: ['/c', 'start', '', 'firefox'] },
    darwin: { file: 'open', args: ['-a', 'Firefox'] },
    linux: { file: 'firefox', args: [] },
  },
  code: {
    win32: { file: 'cmd', args: ['/c', 'start', '', 'code'] },
    darwin: { file: 'open', args: ['-a', 'Visual Studio Code'] },
    linux: { file: 'code', args: [] },
  },
  terminal: {
    win32: { file: 'cmd', args: ['/c', 'start', '', 'wt'] },
    darwin: { file: 'open', args: ['-a', 'Terminal'] },
    linux: { file: 'gnome-terminal', args: [] },
  },
  notepad: {
    win32: { file: 'notepad', args: [] },
    darwin: { file: 'open', args: ['-a', 'TextEdit'] },
    linux: { file: 'gedit', args: [] },
  },
  calculator: {
    win32: { file: 'cmd', args: ['/c', 'start', '', 'calc'] },
    darwin: { file: 'open', args: ['-a', 'Calculator'] },
    linux: { file: 'gnome-calculator', args: [] },
  },
  explorer: {
    win32: { file: 'explorer', args: [] },
    darwin: { file: 'open', args: ['-a', 'Finder'] },
    linux: { file: 'nautilus', args: [] },
  },
  spotify: {
    win32: { file: 'cmd', args: ['/c', 'start', '', 'spotify'] },
    darwin: { file: 'open', args: ['-a', 'Spotify'] },
    linux: { file: 'spotify', args: [] },
  },
};

/** Common ways a model might name an app, mapped onto a canonical key. */
const ALIASES: Record<string, string> = {
  'vs code': 'code',
  vscode: 'code',
  'visual studio code': 'code',
  'google chrome': 'chrome',
  'web browser': 'browser',
  safari: 'browser',
  edge: 'browser',
  'microsoft edge': 'browser',
  'file explorer': 'explorer',
  finder: 'explorer',
  files: 'explorer',
  calc: 'calculator',
  'text editor': 'notepad',
  textedit: 'notepad',
  cmd: 'terminal',
  powershell: 'terminal',
  'command prompt': 'terminal',
};

export function listApps(): string[] {
  const p = process.platform as keyof AppTarget;
  return Object.entries(ALLOWED)
    .filter(([, t]) => t[p])
    .map(([name]) => name);
}

function resolve(raw: string): { key: string; target: AppTarget[keyof AppTarget] } | null {
  const norm = String(raw ?? '').trim().toLowerCase();
  const key = ALIASES[norm] ?? norm;
  const entry = ALLOWED[key];
  if (!entry) return null;
  const target = entry[process.platform as keyof AppTarget];
  return target ? { key, target } : null;
}

export interface DesktopArgs {
  action:
    | 'launch_app' | 'list_apps' | 'open_url' | 'open_file' | 'notify'
    | 'list_profiles' | 'set_default_profile' | 'open_in_profile'
    | 'focus_window' | 'list_windows' | 'close_window' | 'type_text'
    | 'press_key' | 'shortcut' | 'click' | 'scroll' | 'inspect_screen'
    | 'control_app' | 'click_element' | 'type_into' | 'list_elements'
    | 'page' | 'screen_click';
  /** For page with command click: what is being counted (video, result, link, button, any). */
  kind?: string;
  /** For click_element: the visible name to click. */
  target?: string;
  /** For type_into: which text box, when there are several. */
  field?: string;
  /** For type_into: press Enter afterwards. */
  submit?: boolean;
  /** For open_url: which browser to use, e.g. "chrome". */
  browser?: string;
  /** For launch_app on Chrome: which signed-in profile to open. */
  profile?: string;
  app_name?: string;
  file_path?: string;
  url?: string;
  query?: string;
  text?: string;
  command?: string;
  key?: string;
  shortcut?: string;
  direction?: 'up' | 'down';
  index?: number;
  x?: number;
  y?: number;
  button?: 'left' | 'right';
  steps?: number;
  message?: string;
  title?: string;
}

/**
 * Opens a URL in the default browser.
 *
 * The scheme allow-list is the whole security control here: without it,
 * `file:///C:/...` would exfiltrate local files into a browser window and
 * `javascript:` / custom protocol handlers would be reachable from a prompt.
 */
async function openUrl(raw: string, ctx: ToolContext): Promise<string> {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed || trimmed === 'about:blank') {
    return JSON.stringify({
      success: false,
      error: 'CRITICAL: No valid URL provided. Do not retry or guess the URL. Stop tool execution and ask the user for clarification.',
    });
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return JSON.stringify({
      success: false,
      error: `"${raw}" is not a valid absolute URL. Include the scheme, e.g. https://example.com. Do not guess or retry blindly.`,
    });
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return JSON.stringify({
      success: false,
      error: `Only http and https URLs can be opened (got "${url.protocol}").`,
    });
  }

  ctx.progress(50, `Opening ${url.hostname}…`);

  // Passed as an argv element, never interpolated into a command line.
  const target: Record<string, { file: string; args: string[] }> = {
    win32: { file: 'cmd', args: ['/c', 'start', '', url.href] },
    darwin: { file: 'open', args: [url.href] },
    linux: { file: 'xdg-open', args: [url.href] },
  };
  const t = target[process.platform] ?? target.linux;

  try {
    await execFileAsync(t.file, t.args, { shell: false, windowsHide: true, timeout: 15_000, signal: ctx.signal });
  } catch (e) {
    return JSON.stringify({ success: false, error: `Could not open the URL: ${(e as Error).message}` });
  }

  ctx.progress(100, 'Opened.');
  return JSON.stringify({ success: true, message: `Opened ${url.href} in the default browser.`, url: url.href });
}

/**
 * A desktop notification.
 *
 * Windows has no notification binary to exec, so this goes through PowerShell —
 * which means the text IS interpolated into a script. It is therefore escaped
 * for single-quoted PowerShell (doubling `'`) and length-capped, and the script
 * body contains no other expansion point.
 */
async function notify(title: string, message: string, ctx: ToolContext): Promise<string> {
  const t = String(title || 'Sakhi').slice(0, 80);
  const m = String(message ?? '').slice(0, 300);
  if (!m.trim()) return JSON.stringify({ success: false, error: 'A "message" is required.' });

  const psq = (s: string) => s.replace(/'/g, "''");
  ctx.progress(50, 'Sending notification…');

  try {
    if (process.platform === 'win32') {
      const script =
        `[void][System.Reflection.Assembly]::LoadWithPartialName('System.Windows.Forms');` +
        `$n = New-Object System.Windows.Forms.NotifyIcon;` +
        `$n.Icon = [System.Drawing.SystemIcons]::Information;` +
        `$n.BalloonTipTitle = '${psq(t)}';` +
        `$n.BalloonTipText = '${psq(m)}';` +
        `$n.Visible = $true; $n.ShowBalloonTip(6000); Start-Sleep -Seconds 6; $n.Dispose()`;
      await execFileAsync(
        'powershell',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script],
        { shell: false, windowsHide: true, timeout: 20_000, signal: ctx.signal }
      );
    } else if (process.platform === 'darwin') {
      await execFileAsync(
        'osascript',
        ['-e', `display notification "${m.replace(/"/g, '\\"')}" with title "${t.replace(/"/g, '\\"')}"`],
        { shell: false, timeout: 15_000, signal: ctx.signal }
      );
    } else {
      await execFileAsync('notify-send', [t, m], { shell: false, timeout: 15_000, signal: ctx.signal });
    }
  } catch (e) {
    return JSON.stringify({ success: false, error: `Could not show the notification: ${(e as Error).message}` });
  }

  ctx.progress(100, 'Notified.');
  return JSON.stringify({ success: true, message: `Showed a desktop notification: "${m}"` });
}

export async function runDesktop(args: DesktopArgs, ctx: ToolContext): Promise<string> {
  if (args.action === 'list_apps') {
    return JSON.stringify({ success: true, apps: listApps() });
  }

  if (args.action === 'open_file') {
    const fileTarget = args.file_path || args.app_name || '';
    return openFileOrPath(fileTarget, ctx);
  }

  if (args.action === 'open_url') {
    /* "Open it in Chrome" has to actually mean Chrome. Without this the URL
       went to the OS default browser regardless of what was asked for. */
    const want = String(args.browser ?? '').trim().toLowerCase();
    if (/^(chrome|google\s*chrome)$/.test(want)) {
      const res = await openChrome({ profile: args.profile, url: args.url });
      if (!res.ok) return JSON.stringify({ success: false, error: res.error, profiles: res.choices });
      return JSON.stringify({
        success: true,
        opened: args.url,
        browser: 'chrome',
        profile: res.profile?.name ?? null,
      });
    }
    return openUrl(args.url ?? '', ctx);
  }

  /* The user's own browser, in the profile they picked — never the
     automated guest window. `profile` is an id from listBrowserProfiles
     ("chrome:Profile 1"), or a display name / email as a model reads it. */
  if (args.action === 'open_in_profile') {
    const { listBrowserProfiles, openInProfile } = await import('../remote/browserProfiles.js');
    const want = String(args.profile ?? '').trim().toLowerCase();
    const all = listBrowserProfiles();
    const hit =
      all.find((p) => p.id.toLowerCase() === want) ??
      all.find((p) => p.name.toLowerCase() === want || p.email?.toLowerCase() === want) ??
      all.find((p) => want && p.name.toLowerCase().includes(want));
    if (!hit) {
      return JSON.stringify({
        success: false,
        error: `No browser profile matches "${args.profile ?? ''}".`,
        profiles: all.map((p) => ({ id: p.id, name: p.name, email: p.email })),
      });
    }
    ctx.progress(50, `Opening in ${hit.browserName} as ${hit.name}…`);
    try {
      await openInProfile(hit, String(args.url ?? ''));
    } catch (e) {
      return JSON.stringify({ success: false, error: `Could not open ${hit.browserName}: ${(e as Error).message}` });
    }
    ctx.progress(100, 'Opened.');
    return JSON.stringify({
      success: true,
      url: args.url,
      browser: hit.browserName,
      profile: hit.name,
      message: `Opened in ${hit.browserName} (${hit.name}).`,
    });
  }

  /* Remembering which account to use, so it only has to be asked once. */
  if (args.action === 'set_default_profile') {
    const name = String(args.profile ?? '').trim();
    if (!name) return JSON.stringify({ success: false, error: 'A "profile" is required.' });
    const profiles = await listProfiles();
    const hit = profiles.find(
      (p) =>
        p.directory.toLowerCase() === name.toLowerCase() ||
        p.name.toLowerCase() === name.toLowerCase() ||
        p.name.toLowerCase().includes(name.toLowerCase())
    );
    if (!hit) {
      return JSON.stringify({ success: false, error: `No Chrome profile matches "${name}".`, profiles });
    }
    await setDefaultProfile(hit.directory);
    return JSON.stringify({
      success: true,
      message: `Chrome will open as ${hit.name}${hit.email ? ` (${hit.email})` : ''} from now on.`,
    });
  }

  if (args.action === 'notify') {
    return notify(args.title ?? 'Sakhi', args.message ?? '', ctx);
  }

  /* Chrome's accounts, so the agent can ask which one rather than guessing
     and landing in a guest window. */
  if (args.action === 'list_profiles') {
    const profiles = await listProfiles();
    return JSON.stringify({
      success: true,
      profiles,
      message: profiles.length
        ? 'Ask the user which of these to open, then pass its name as `profile`.'
        : 'No Chrome profiles found on this machine.',
    });
  }

  if (args.action === 'list_windows') {
    ctx.progress(30, 'Listing desktop windows…');
    const windows = await listDesktopWindows();
    ctx.progress(100, 'Windows listed.');
    return JSON.stringify({
      success: true,
      windows,
      count: windows.length,
      message: windows.length ? `Found ${windows.length} open window(s).` : 'No open windows found.',
    });
  }

  if (args.action === 'focus_window') {
    const target = args.app_name || args.title || '';
    ctx.progress(40, `Focusing ${target}…`);
    const res = await focusApp(target);
    ctx.progress(100, res.success ? 'Focused.' : 'Not focused.');
    return JSON.stringify({
      success: res.success,
      app: res.app,
      title: res.title,
      message: res.success ? `Switched to ${res.title || res.app}.` : (res.error || `Could not find open window for ${target}.`),
      error: res.error,
    });
  }

  if (args.action === 'close_window') {
    const target = args.app_name || args.title || '';
    ctx.progress(40, `Closing ${target}…`);
    const res = await closeApp(target);
    ctx.progress(100, 'Done.');
    return JSON.stringify(res);
  }

  /* ── Inside another app: by what things are called, not where they are ── */
  if (args.action === 'click_element') {
    const app = args.app_name || '';
    const target = args.target || args.query || args.text || '';
    if (!app || !target) return JSON.stringify({ success: false, error: 'click_element needs app_name and target (the visible name to click).' });
    ctx.progress(30, `Finding "${target}" in ${app}…`);
    const r = await clickElement(app, target);
    ctx.progress(100, r.ok ? 'Clicked.' : 'Not found.');
    return JSON.stringify(r.ok
      ? { success: true, message: `Clicked "${r.clicked}" in ${app}.` }
      : { success: false, error: `${r.error}.`, visible: r.candidates, hint: 'Call list_elements to see what can be clicked, then retry with one of those names.' });
  }

  if (args.action === 'type_into') {
    const app = args.app_name || '';
    const body = args.text || args.query || '';
    if (!app || !body) return JSON.stringify({ success: false, error: 'type_into needs app_name and text.' });
    ctx.progress(30, `Typing into ${app}…`);
    const r = await typeInto(app, body, { field: args.field, submit: args.submit === true });
    ctx.progress(100, r.ok ? 'Typed.' : 'Failed.');
    return JSON.stringify(r.ok
      ? { success: true, message: `Typed into ${app}'s ${r.field}${args.submit ? ' and sent it' : ''}.` }
      : { success: false, error: r.error });
  }

  /* ── The web page in front ──
     Runs the same actions the phone uses (remote/registry.ts): through the
     browser helper in the user's own browser, Sakhi's browser, or by looking
     at the screen. Imported lazily — the registry imports this module. */
  if (args.action === 'page' || args.action === 'screen_click') {
    const { getAction } = await import('../remote/registry.js');
    const op = String(args.command || 'read').toLowerCase();
    const MEDIA = ['play', 'pause', 'toggle', 'next', 'previous', 'mute', 'unmute', 'forward', 'rewind'];
    const name = args.action === 'screen_click' ? 'screen.click' : MEDIA.includes(op) ? 'page.media' : `page.${op}`;
    const def = getAction(name);
    if (!def) return JSON.stringify({ success: false, error: `Unknown page command "${op}". Use click, type, search, read, scroll, back, play, pause or next.` });
    const params: Record<string, unknown> = {
      nth: args.index, kind: args.kind, target: args.target, text: args.text, submit: args.submit,
      query: args.query, direction: args.direction, command: MEDIA.includes(op) ? op : undefined,
    };
    for (const k of Object.keys(params)) if (params[k] === undefined || params[k] === '') delete params[k];
    try {
      const r = await def.run(params, { step: (t) => ctx.progress(50, t), signal: ctx.signal });
      ctx.progress(100, r.summary);
      return JSON.stringify({ success: true, message: r.summary, ...(r.data ?? {}) });
    } catch (e) {
      return JSON.stringify({ success: false, error: (e as Error).message });
    }
  }

  if (args.action === 'list_elements') {
    const app = args.app_name || '';
    if (!app) return JSON.stringify({ success: false, error: 'list_elements needs app_name.' });
    ctx.progress(30, `Reading ${app}'s window…`);
    const r = await listElements(app);
    ctx.progress(100, 'Done.');
    return JSON.stringify(r.ok ? { success: true, app, elements: r.elements } : { success: false, error: r.error });
  }

  if (args.action === 'type_text') {
    const body = args.text || args.query || '';
    ctx.progress(40, `Typing text…`);
    await typeTextIntoApp(body, args.app_name);
    ctx.progress(100, 'Typed.');
    return JSON.stringify({
      success: true,
      message: args.app_name ? `Typed into ${args.app_name}.` : 'Typed text into active window.',
    });
  }

  if (args.action === 'press_key') {
    const key = args.key || 'enter';
    ctx.progress(40, `Pressing ${key}…`);
    await sendKey(key, args.app_name);
    ctx.progress(100, 'Done.');
    return JSON.stringify({
      success: true,
      message: `Pressed ${key}${args.app_name ? ` in ${args.app_name}` : ''}.`,
    });
  }

  if (args.action === 'shortcut') {
    const s = args.shortcut || '';
    ctx.progress(40, `Sending shortcut ${s}…`);
    await sendShortcut(s, args.app_name);
    ctx.progress(100, 'Done.');
    return JSON.stringify({
      success: true,
      message: `Sent shortcut ${s}${args.app_name ? ` to ${args.app_name}` : ''}.`,
    });
  }

  if (args.action === 'click') {
    ctx.progress(40, 'Clicking…');
    await clickMouse(args.x, args.y, args.button, args.app_name);
    ctx.progress(100, 'Clicked.');
    return JSON.stringify({
      success: true,
      message: args.app_name ? `Clicked in ${args.app_name}.` : 'Clicked.',
    });
  }

  if (args.action === 'scroll') {
    ctx.progress(40, `Scrolling ${args.direction || 'down'}…`);
    await scrollDesktop(args.direction || 'down', args.steps, args.app_name);
    ctx.progress(100, 'Scrolled.');
    return JSON.stringify({
      success: true,
      message: `Scrolled ${args.direction || 'down'}.`,
    });
  }

  if (args.action === 'inspect_screen') {
    ctx.progress(30, 'Inspecting screen…');
    const screen = await inspectScreen();
    ctx.progress(100, 'Done.');
    return JSON.stringify({
      success: true,
      activeWindow: screen.activeWindow,
      openWindows: screen.openWindows,
      message: screen.activeWindow
        ? `Active window is "${screen.activeWindow.title}" (${screen.activeWindow.process}). ${screen.openWindows.length} window(s) open.`
        : `Found ${screen.openWindows.length} open window(s).`,
    });
  }

  if (args.action === 'control_app') {
    const app = (args.app_name || '').trim().toLowerCase();
    const cmd = (args.command || '').trim().toLowerCase();
    ctx.progress(30, `Controlling ${app || 'app'}…`);

    if (app === 'spotify' || cmd.includes('play') || cmd.includes('pause') || cmd.includes('track') || cmd.includes('select')) {
      const res = await controlSpotify(cmd as any, { query: args.query, index: args.index });
      ctx.progress(100, res.success ? 'Done.' : 'Failed.');
      return JSON.stringify(res);
    }

    const res = await controlGenericApp(args.app_name || '', cmd, {
      text: args.text,
      query: args.query,
      shortcut: args.shortcut,
      key: args.key,
    });
    ctx.progress(100, res.success ? 'Done.' : 'Failed.');
    return JSON.stringify(res);
  }

  if (args.action !== 'launch_app') {
    return JSON.stringify({
      success: false,
      error: `Unsupported action "${args.action}".`,
      actions: [
        'launch_app', 'list_apps', 'open_url', 'open_file', 'notify', 'list_profiles', 'set_default_profile',
        'focus_window', 'list_windows', 'close_window', 'type_text', 'press_key', 'shortcut', 'click', 'scroll',
        'inspect_screen', 'control_app',
      ],
    });
  }

  const raw = args.app_name ?? '';
  ctx.progress(10, `Resolving "${raw}"…`);

  /* Chrome takes its own path: `start chrome` lets the shell decide which
     window to open, which is how it ends up in a guest profile. */
  if (/^(google\s*)?chrome$/i.test(raw.trim())) {
    const res = await openChrome({ profile: args.profile });
    if (!res.ok) {
      return JSON.stringify({ success: false, error: res.error, profiles: res.choices });
    }
    ctx.progress(100, 'Chrome opened.');
    return JSON.stringify({
      success: true,
      app: 'chrome',
      profile: res.profile?.name ?? null,
      profiles: res.choices,
      message: res.profile
        ? `Opened Chrome as ${res.profile.name}${res.profile.email ? ` (${res.profile.email})` : ''}.`
        : 'Opened Chrome. Ask which account to use, then pass it as `profile`.',
    });
  }

  const hit = resolve(raw);
  if (!hit) {
    /* Not allow-listed. Before falling back to a file search, ask the OS what
       it has: the allow-list covers a dozen programs, while a real machine has
       hundreds, and the desktop builds of web apps — Spotify, WhatsApp, Slack,
       Teams — are precisely the ones a person means when they say "open X" and
       precisely the ones a fixed list will never contain.

       This stays within the security rule at the top of this file: the path
       comes from the OS's own Start Menu, never from the model, and it is
       still passed as an argv element to a shell-less execFile. */
    const installed = await findInstalledApp(raw);
    if (installed) {
      ctx.progress(55, `Launching ${installed.name}…`);
      try {
        let targetPath = installed.path;
        if (installed.key === 'spotify' && args.query) {
          const res = await controlSpotify('search_and_play', { query: args.query });
          ctx.progress(100, 'Playing.');
          return JSON.stringify({ success: true, app: 'Spotify', message: res.message });
        }
        await openPathWithOS(targetPath, ctx.signal);
        ctx.progress(100, 'Launched.');
        return JSON.stringify({
          success: true,
          app: installed.name,
          message: `Launched ${installed.name}.`,
        });
      } catch (e) {
        return JSON.stringify({
          success: false,
          error: `Found ${installed.name} but could not launch it: ${(e as Error).message}`,
        });
      }
    }

    // If it is an obvious app name rather than a filename, mark as notInstalled
    if (!/\.[a-z0-9]{2,5}$/i.test(raw)) {
      return JSON.stringify({
        success: false,
        notInstalled: true,
        error: `App "${raw}" is not installed on this machine.`,
      });
    }

    // Otherwise treat it as a file: search the user's folders, then OS launch.
    return openFileOrPath(raw, ctx);
  }

  ctx.progress(55, `Launching ${hit.key}…`);

  try {
    let file = hit.target!.file;
    let fileArgs = [...hit.target!.args];
    if (hit.key === 'spotify') {
      if (args.query) {
        const res = await controlSpotify('search_and_play', { query: args.query });
        ctx.progress(100, 'Playing.');
        return JSON.stringify({ success: true, app: 'Spotify', message: res.message });
      }
      if (process.platform === 'win32') {
        file = 'cmd';
        fileArgs = ['/c', 'start', '', 'spotify:'];
      } else if (process.platform === 'darwin') {
        file = 'open';
        fileArgs = ['spotify:'];
      } else {
        file = 'spotify';
        fileArgs = [];
      }
    }

    await execFileAsync(file, fileArgs, {
      // The two settings that make this safe. Do not change them.
      shell: false,
      windowsHide: true,
      timeout: 15_000,
      signal: ctx.signal,
    });
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    // `start` detaches, so a non-zero exit here usually means the app is
    // genuinely missing rather than that the launch failed.
    if (err.code === 'ENOENT') {
      return JSON.stringify({
        success: false,
        notInstalled: true,
        error: `${hit.key} is allow-listed but not installed on this machine.`,
      });
    }
    if (err.name === 'AbortError') {
      return JSON.stringify({ success: false, error: 'Cancelled before launch.' });
    }
    return JSON.stringify({ success: false, error: `Could not launch ${hit.key}: ${err.message}` });
  }

  ctx.progress(100, 'Launched.');
  return JSON.stringify({ success: true, message: `Launched ${hit.key}.`, app: hit.key });
}

export const DESKTOP_SCHEMA = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: [
        'launch_app', 'list_apps', 'open_url', 'open_file', 'notify', 'list_profiles', 'set_default_profile',
        'open_in_profile', 'focus_window', 'list_windows', 'close_window', 'type_text', 'press_key', 'shortcut',
        'click', 'scroll', 'inspect_screen', 'control_app', 'click_element', 'type_into', 'list_elements',
        'page', 'screen_click',
      ],
      description:
        'launch_app opens an installed application. control_app controls any application (e.g. Spotify: play, pause, next, previous, search, search_and_play, select; Notepad: type, save; Chrome: search, new_tab, close_tab). focus_window switches/brings any window to front. list_windows lists all open windows on the desktop. close_window closes an app window. type_text types text into the active or target app. press_key presses a key (enter, space, tab, escape, up, down). shortcut sends keyboard shortcuts (ctrl+f, ctrl+l, ctrl+s, ctrl+a, etc.). click clicks mouse at coordinates or in an app. scroll scrolls up/down. inspect_screen inspects what window and controls are currently on screen. ' +
        'click_element clicks a button, tab, link or menu item INSIDE an app by its visible name (e.g. app_name "claude", target "Projects") — use it to navigate within apps. ' +
        'type_into types into an app text box — its chat input, search box or editor (e.g. app_name "claude", text "hello"); set submit true to press Enter and send. ' +
        'list_elements lists what can be clicked or typed into in an app — call it when click_element cannot find something. ' +
        'page acts on the WEB PAGE open in the browser, with command: click (index = which one, 1 = first, -1 = last, kind = video|result|link|button|any; or target = visible text), ' +
        'type (text, submit), search (query — searches the open site), read, scroll (direction), back, play, pause, next, previous, mute, unmute. ' +
        'Use page for "open the first video", "click the second result", "search for X on this site", "pause the video". ' +
        'screen_click clicks something on screen described in words (target), for apps that are not web pages.',
    },
    app_name: {
      type: 'string',
      description:
        'Target application name or title (e.g. "spotify", "chrome", "notepad", "calculator", "code"). Required or used for launch_app, focus_window, close_window, control_app, type_text, etc.',
    },
    command: {
      type: 'string',
      description:
        'For control_app. Command to execute: "play", "pause", "play_pause", "next", "previous", "search", "search_and_play", "select", "type", "save", "new", "search", "close_tab", etc.',
    },
    query: {
      type: 'string',
      description: 'Song name, search query, or text parameter (e.g. "Bohemian Rhapsody", "meeting notes").',
    },
    text: {
      type: 'string',
      description: 'Text to type into the focused or target application.',
    },
    target: {
      type: 'string',
      description: 'For click_element: the visible name of what to click inside the app, e.g. "Projects", "New chat", "Settings". For page click / screen_click: the visible text of what to click.',
    },
    kind: {
      type: 'string',
      enum: ['video', 'result', 'link', 'button', 'any'],
      description: 'For page click with index: what is being counted.',
    },
    field: {
      type: 'string',
      description: 'For type_into: which text box, when an app has several, e.g. "search" or "message". Omit for the main input.',
    },
    submit: {
      type: 'boolean',
      description: 'For type_into: press Enter afterwards to send or submit.',
    },
    key: {
      type: 'string',
      description: 'Key name for press_key: "enter", "space", "tab", "escape", "up", "down", "left", "right", "backspace", "delete".',
    },
    shortcut: {
      type: 'string',
      description: 'Key combination for shortcut: "ctrl+f", "ctrl+k", "ctrl+l", "ctrl+s", "ctrl+a", "ctrl+c", "ctrl+v", "alt+f4", etc.',
    },
    direction: {
      type: 'string',
      enum: ['up', 'down'],
      description: 'Scroll direction for scroll action ("up" or "down").',
    },
    steps: {
      type: 'number',
      description: 'Number of scroll steps (1 to 20). Defaults to 5.',
    },
    index: {
      type: 'number',
      description: '1-based index for track or item selection in search results (e.g. 1 for first song, 2 for second song).',
    },
    x: {
      type: 'number',
      description: 'X screen coordinate for mouse click.',
    },
    y: {
      type: 'number',
      description: 'Y screen coordinate for mouse click.',
    },
    button: {
      type: 'string',
      enum: ['left', 'right'],
      description: 'Mouse button for click: "left" or "right".',
    },
    file_path: {
      type: 'string',
      description: 'For open_file: the file name, document title, or path to open (e.g. "report.pdf" or "documents/notes.txt").',
    },
    url: {
      type: 'string',
      description: 'For open_url. An absolute http or https URL, e.g. https://github.com. Do NOT guess or use "about:blank".',
    },
    browser: {
      type: 'string',
      description:
        'For open_url: which browser to open it in, e.g. "chrome". Omit to use the system default browser.',
    },
    title: { type: 'string', description: 'Window title or notification heading.' },
    message: { type: 'string', description: 'For notify: notification body.' },
    profile: {
      type: 'string',
      description:
        'For launch_app on Chrome: which account to open, by display name or email. Get the list from list_profiles first.',
    },
  },
  required: ['action'],
} as const;

export const _internals = { resolve, ALLOWED, ALIASES };
