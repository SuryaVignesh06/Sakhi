import type { Scope } from '../devices/permissions.js';
import { runDesktop, type DesktopArgs } from '../tools/desktop.js';
import { runBrowser, type BrowserArgs } from '../tools/browser.js';
import { runClipboard, type ClipboardArgs } from '../tools/clipboard.js';
import type { ToolContext } from '../tools/registry.js';
import { verifyLaunch } from '../tools/verify.js';
import {
  clickAt, closeApplication, foregroundWindow, pressKey,
  runningApps, screenshot, scrollBy, typeText, listWindows, closeWindow,
} from './os.js';
import { performPower, sendMagicPacket, type PowerRequest } from './power/index.js';
import { pressCombo, vkFor, clickMouse } from './agent.js';
import { systemInfo } from './sysinfo.js';
import { afterYouTubeOpened } from '../media/adWatch.js';
import {
  findBrowserProfile, listBrowserProfiles, openInProfile, resolveYouTube, resolveYouTubeList,
  SAKHI_BROWSER_ID, type BrowserProfile,
} from './browserProfiles.js';
import { pageAct, NoPageDriver, type PageOp, type PageResult } from '../browser/pageDriver.js';
import { currentSite, justOpenedHost, rememberedProfile, youtubeQueryOnScreen } from './screenContext.js';
import { describeScreen, locateOnScreen, visionAvailable } from './vision.js';
import { control as mediaControl } from './media.js';

/**
 * The desktop action registry.
 *
 * Everything a phone can make this computer do is declared here, once, and
 * nowhere else. The model never emits a command; it names an action from this
 * table and supplies parameters, which are validated before anything runs.
 * That separation is the whole security design: there is no path from a
 * sentence to a shell.
 *
 * Adding a capability means adding an entry. It does not mean touching the
 * planner, the permission gate, the queue, or the phone.
 */

export type Risk = 'low' | 'medium' | 'high';

export interface ActionContext {
  conversationId?: string;
  channel?: string;
  reasoner?: ToolContext['reasoner'];
  /** Reports a step, which streams to the phone's execution card. */
  step(text: string): void;
  signal: AbortSignal;
}

export interface ActionResult {
  /** One sentence, written for the person reading it on their phone. */
  summary: string;
  /** Anything structured worth keeping — a screenshot, page text, a list. */
  data?: Record<string, unknown>;
}

export interface ParamSpec {
  type: 'string' | 'number' | 'boolean';
  required?: boolean;
  description: string;
  /** A closed set. Anything outside it is rejected before execution. */
  enum?: string[];
  default?: unknown;
}

/** One answer the phone can give to a {@link NeedsInput} question. */
export interface InputChoice {
  id: string;
  label: string;
  detail?: string | null;
}

/**
 * Thrown by an executor that cannot proceed without the user picking
 * something — which Chrome profile, for instance. The queue parks the action
 * in `waiting_for_input`, the phone shows the choices, and the answer is
 * written into `params[param]` before the action is run again from the top.
 *
 * Throw it BEFORE any side effect: the executor will be re-entered, not
 * resumed.
 */
export class NeedsInput extends Error {
  constructor(
    readonly param: string,
    readonly question: string,
    readonly choices: InputChoice[],
  ) {
    super(question);
    this.name = 'NeedsInput';
  }
}

export interface ActionDefinition {
  name: string;
  /** Shown on the phone while it runs, e.g. "Opening Chrome". */
  title: string;
  description: string;
  /** The device permission this needs. Denied means it cannot even be queued. */
  permission: Scope;
  risk: Risk;
  params: Record<string, ParamSpec>;
  run(params: Record<string, unknown>, ctx: ActionContext): Promise<ActionResult>;
}

/* A ToolContext for the existing tools, which expect one. Progress percentages
   mean nothing on a card that shows named steps, so the message is what is
   forwarded and the number is dropped. */
function toolCtx(ctx: ActionContext): ToolContext {
  return {
    reasoner: ctx.reasoner,
    channel: ctx.channel, conversationId: ctx.conversationId,
    progress: (_pct: number, message?: string) => { if (message) ctx.step(message); },
    signal: ctx.signal,
  };
}

function parseJson(s: unknown): Record<string, unknown> {
  if (typeof s !== 'string') return (s as Record<string, unknown>) ?? {};
  try { return JSON.parse(s) as Record<string, unknown>; } catch { return { message: s }; }
}

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/**
 * Every power action, in one place.
 *
 * The summary is written by the caller, and its tense is load-bearing. Lock
 * and cancel finish while this process is still here to see them, so they
 * report in the past tense. Sleep, restart, hibernate and shutdown do not: the
 * machine that would confirm them is the machine being switched off, so they
 * state what was asked for, in the present. "Shut your computer down" would be
 * a claim made by a process about to stop existing — and on a refused shutdown
 * it would be a lie the user is sitting right in front of.
 *
 * `expectedState` travels with the result so the phone can hold onto it. When
 * the desktop goes unreachable a moment later, that is the difference between
 * "OFFLINE — check your wifi" and "POWERED OFF — you asked it to shut down".
 */
async function power(
  ctx: ActionContext,
  request: PowerRequest,
  summary: string
): Promise<ActionResult> {
  ctx.step(summary);
  const { expected } = await performPower(request);
  return {
    summary,
    data: { operation: request.operation, expectedState: expected, requestedAt: new Date().toISOString() },
  };
}

/**
 * Which browser, whose profile.
 *
 * Every action that opens a page for the person (not for the assistant to
 * read back) goes through here. With no `profile` in the params it stops and
 * asks — always, even when there is only one, because "it opened in the wrong
 * account" is invisible until something is missing, and a question that takes
 * one tap is cheaper than that. The assistant's own automated Chromium stays
 * on the list as the last choice, so what used to happen is still possible,
 * it just is not what happens by default.
 */
function chooseProfile(p: Record<string, unknown>): BrowserProfile | typeof SAKHI_BROWSER_ID {
  /* A profile picked earlier in this session is picked again: "open YouTube"
     then "now search GitHub" should not ask the same question twice. */
  const id = str(p.profile).trim() || rememberedProfile() || '';
  if (id === SAKHI_BROWSER_ID) return SAKHI_BROWSER_ID;
  if (id) {
    const found = findBrowserProfile(id);
    if (found) return found;
  }
  const profiles = listBrowserProfiles();
  if (!profiles.length) return SAKHI_BROWSER_ID; // nothing installed to choose between
  const choices: InputChoice[] = profiles.map((pr) => ({
    id: pr.id,
    label: profiles.some((o) => o !== pr && o.browser !== pr.browser) ? `${pr.name} · ${pr.browserName}` : pr.name,
    detail: pr.email ?? pr.accountName ?? (pr.lastUsed ? 'Last used' : null),
  }));
  choices.push({ id: SAKHI_BROWSER_ID, label: 'Sakhi’s own browser', detail: 'Automated, signed out' });
  throw new NeedsInput('profile', 'Which browser profile should this open in?', choices);
}

const PROFILE_PARAM: ParamSpec = {
  type: 'string',
  description: 'Browser profile id from /browser/profiles, or "sakhi" for the assistant’s own browser. Leave out to be asked.',
};

/* ─── THE PAGE IN FRONT ───────────────────────────────────────────── */

const ORDINALS = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
const ordinalWord = (n: number) => (n === -1 ? 'last' : ORDINALS[n] ?? `#${n}`);

const MEDIA_WORD: Record<string, string> = {
  play: 'Playing', pause: 'Paused', toggle: 'Toggled playback', next: 'Skipped to the next one',
  previous: 'Went to the previous one', mute: 'Muted', unmute: 'Unmuted', forward: 'Jumped ahead', rewind: 'Jumped back',
};

/** Runs a page op; null when no page driver is available (the caller falls back). */
async function onPage(op: PageOp, args: Record<string, unknown>, ctx: ActionContext): Promise<PageResult | null> {
  try {
    return await pageAct(op, args, { signal: ctx.signal, expectHost: justOpenedHost() });
  } catch (e) {
    if (e instanceof NoPageDriver) return null;
    throw e;
  }
}

/** Finds something on the screen with the vision model, reporting the step. */
async function lookFor(target: string, ctx: ActionContext) {
  ctx.step('Looking at the screen');
  return await locateOnScreen(target, ctx.signal, ctx.reasoner);
}

function cannotReach(what: string): string {
  return `I could not reach ${what}. Bring the target window into view and select or configure a model that can read screenshots. No browser helper is needed.`;
}

function siteName(url: unknown): string {
  try { return new URL(String(url)).hostname.replace(/^www\./, ''); } catch { return 'the web'; }
}

const SITE_SEARCH: Record<string, (q: string) => string> = {
  'youtube.com': (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
  'amazon.in': (q) => `https://www.amazon.in/s?k=${encodeURIComponent(q)}`,
  'amazon.com': (q) => `https://www.amazon.com/s?k=${encodeURIComponent(q)}`,
  'flipkart.com': (q) => `https://www.flipkart.com/search?q=${encodeURIComponent(q)}`,
  'github.com': (q) => `https://github.com/search?q=${encodeURIComponent(q)}`,
  'reddit.com': (q) => `https://www.reddit.com/search/?q=${encodeURIComponent(q)}`,
  'en.wikipedia.org': (q) => `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(q)}`,
  'open.spotify.com': (q) => `https://open.spotify.com/search/${encodeURIComponent(q)}`,
  'netflix.com': (q) => `https://www.netflix.com/search?q=${encodeURIComponent(q)}`,
};

function siteSearchUrl(site: string | null, q: string): string {
  const make = site ? SITE_SEARCH[site] : undefined;
  return make ? make(q) : `https://www.google.com/search?q=${encodeURIComponent(q)}`;
}

/* ─── DEFINITIONS ─────────────────────────────────────────────────── */

const DEFINITIONS: ActionDefinition[] = [
  /* ── system ─────────────────────────────────────────────────── */
  {
    name: 'app.write',
    title: 'Writing in an app',
    description:
      'Open an application and type text into it, optionally saving it — "open notepad and type hello", ' +
      '"open notepad, write a poem about rain and save it as rain". The text may ask for something to be written.',
    permission: 'keyboard',
    risk: 'high',
    params: {
      application: { type: 'string', required: true, description: 'The app, e.g. notepad.' },
      text: { type: 'string', required: true, description: 'What to type (may end with "and save it as NAME").' },
    },
    async run(p, ctx) {
      const app = str(p.application).trim();
      const text = str(p.text).trim();
      if (!app || !text) throw new Error('Say which app to open and what to type.');
      const { appWorkflow } = await import('../intents/tasks.js');
      const { JOB_CHANNEL_PREFIX } = await import('../scheduler/channel.js');
      const { providers } = await import('../providers/manager.js');
      /* The desktop workflow expects a chat turn; this is the same work asked
         from the phone, which has already confirmed it. Its steps stream to the
         phone's execution card. */
      const h = {
        id: `remote-${Date.now()}`, state: 'running', startedAt: Date.now(),
        channel: `${JOB_CHANNEL_PREFIX}phone`, signal: ctx.signal,
        emit: (type: string, payload: any) => {
          if (type === 'tool.started' && payload?.title) ctx.step(payload.title);
          else if (type === 'planner.stage' && payload?.description) ctx.step(payload.description);
        },
        cancel() {},
      } as any;
      const turn = await appWorkflow(h, `open ${app} and type ${text}`, {
        generate: async (prompt: string) => {
          const { provider, model } = ctx.reasoner || await providers.resolve({});
          const it = provider.stream({ model, messages: [{ role: 'user', content: prompt }], signal: ctx.signal, temperature: 0.7 });
          let out = '';
          for (;;) { const { value, done } = await it.next(); if (done) break; if (value?.text) out += value.text; }
          return out;
        },
      } as any);
      if (!turn) throw new Error(`I couldn't work out what to type into ${app}.`);
      return { summary: turn.text.replace(/\*\*/g, '') };
    },
  },
  {
    name: 'system.openApplication',
    title: 'Opening an application',
    description: 'Launch an application on the desktop by name (e.g. Spotify, Chrome, VS Code). If the app is not installed, automatically opens the web version in the browser.',
    permission: 'apps',
    risk: 'low',
    params: {
      application: { type: 'string', required: true, description: 'The application name, as a person would say it.' },
      query: { type: 'string', description: 'Optional playlist, track, search query, or document to open inside the app.' },
    },
    async run(p, ctx) {
      let app = str(p.application).trim();
      let query = str(p.query).trim();
      const inMatch = app.match(/^(.+?)\s+(?:folder\s+|project\s+|directory\s+|file\s+)?in\s+([a-z0-9 .+#-]{2,30})$/i);
      if (inMatch) {
        query = query || inMatch[1].trim();
        app = inMatch[2].trim();
      }
      /* "the first videos" reached here once and was looked up as an
         installed program. Something pointed at is on the screen, not an app. */
      if (/^(the|a|an|this|that|these|those)\s/i.test(app)) {
        throw new Error(`“${app}” sounds like something on the screen, not an app — say “open the first video” and I will click it on the page.`);
      }
      ctx.step(`Launching ${app}${query ? ` (${query})` : ''}`);
      const raw = await runDesktop({ action: 'launch_app', app_name: app, query } as DesktopArgs, toolCtx(ctx));
      const data = parseJson(raw);

      if (data.success === false) {
        // App is not installed or could not be launched on the OS — fallback to web version in browser!
        const key = app.toLowerCase().replace(/[^a-z0-9]/g, '');
        const WEB_FALLBACKS: Record<string, (q: string) => string> = {
          spotify: (q) => q ? `https://open.spotify.com/search/${encodeURIComponent(q)}` : 'https://open.spotify.com',
          youtube: (q) => q ? `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}` : 'https://www.youtube.com',
          whatsapp: () => 'https://web.whatsapp.com',
          slack: () => 'https://app.slack.com',
          discord: () => 'https://discord.com/app',
          teams: () => 'https://teams.microsoft.com',
          netflix: (q) => q ? `https://www.netflix.com/search?q=${encodeURIComponent(q)}` : 'https://www.netflix.com',
          notion: () => 'https://www.notion.so',
          amazon: (q) => q ? `https://www.amazon.com/s?k=${encodeURIComponent(q)}` : 'https://www.amazon.com',
          reddit: (q) => q ? `https://www.reddit.com/search/?q=${encodeURIComponent(q)}` : 'https://www.reddit.com',
          twitter: () => 'https://x.com',
          x: () => 'https://x.com',
        };

        const fallback = WEB_FALLBACKS[key];
        if (fallback) {
          const url = fallback(query);
          ctx.step(`${app} app not found on desktop — opening ${url} in browser`);
          const browserRes = await runDesktop({ action: 'open_url', url } as DesktopArgs, toolCtx(ctx));
          const browserData = parseJson(browserRes);
          return {
            summary: `Opened ${app} in your browser because the desktop app is not installed.`,
            data: { ...browserData, fallbackUrl: url, openedInBrowser: true },
          };
        }

        throw new Error(str(data.error, `Could not open ${app}.`));
      }

      const verified = await verifyLaunch({ action: 'launch_app', app_name: app }, raw, toolCtx(ctx));
      if (!verified.verified) throw new Error(verified.reason || `Could not confirm ${app} opened.`);
      ctx.step(verified.evidence);
      ctx.step(`${app} launched`);
      return { summary: `Opened ${app} on your desktop.`, data };
    },
  },
  {
    name: 'system.closeApplication',
    title: 'Closing an application',
    description: 'Ask a running application to close.',
    permission: 'apps',
    risk: 'medium',
    params: {
      application: { type: 'string', required: true, description: 'The application to close.' },
    },
    async run(p, ctx) {
      const app = str(p.application).trim();
      ctx.step(`Closing ${app}`);
      const r = await closeApplication(app);
      if (!r.success) throw new Error(r.message);
      return { summary: r.message, data: { closed: r.closed } };
    },
  },
  {
    name: 'system.openFile',
    title: 'Opening a file',
    description: 'Open a document, image or folder on the desktop by name or path.',
    permission: 'files',
    risk: 'medium',
    params: {
      path: { type: 'string', required: true, description: 'A file name or full path.' },
    },
    async run(p, ctx) {
      const target = str(p.path).trim();
      ctx.step(`Looking for ${target}`);
      const raw = await runDesktop({ action: 'open_file', file_path: target } as DesktopArgs, toolCtx(ctx));
      const data = parseJson(raw);
      if (data.success === false) throw new Error(str(data.error, `Could not open ${target}.`));
      return { summary: `Opened ${target}.`, data };
    },
  },
  {
    name: 'system.screenshot',
    title: 'Taking a screenshot',
    description: 'Capture the desktop screen and return it as an image.',
    permission: 'screenshot',
    risk: 'medium',
    params: {},
    async run(_p, ctx) {
      ctx.step('Capturing the screen');
      const shot = await screenshot();
      ctx.step(`Captured ${Math.round(shot.bytes / 1024)} KB`);
      return {
        summary: 'Took a screenshot of your desktop.',
        data: { image: shot.dataUrl, width: shot.width, height: shot.height },
      };
    },
  },
  {
    name: 'system.readScreen',
    title: 'Reading the screen',
    description:
      'Describe what is currently on the desktop screen: the focused window and a screenshot ' +
      'the assistant can look at.',
    permission: 'screen',
    risk: 'medium',
    params: {},
    async run(_p, ctx) {
      ctx.step('Looking at the screen');
      const [window, shot] = await Promise.all([foregroundWindow(), screenshot()]);
      /* With a vision model the screen is described, not just photographed —
         the phone gets "YouTube is open; the first video is …" in words. */
      let description: string | null = null;
      if (await visionAvailable(ctx.reasoner, ctx.signal)) {
        ctx.step('Reading what is on it');
        description = await describeScreen(undefined, ctx.signal, ctx.reasoner).catch(() => null);
      }
      return {
        summary: description ?? (window ? `Read the screen — ${window} is in front.` : 'Read the screen.'),
        data: { window, description, image: shot.dataUrl, width: shot.width, height: shot.height },
      };
    },
  },
  {
    name: 'system.listApps',
    title: 'Checking what is running',
    description: 'List the applications currently running on the desktop.',
    permission: 'apps',
    risk: 'low',
    params: {},
    async run(_p, ctx) {
      ctx.step('Checking running applications');
      const apps = await runningApps();
      return { summary: `${apps.length} applications are running.`, data: { apps } };
    },
  },
  {
    name: 'system.listWindows',
    title: 'Checking what is open',
    description: 'List the open windows on the desktop — the app and its title (for a browser, the active tab).',
    permission: 'apps',
    risk: 'low',
    params: {},
    async run(_p, ctx) {
      ctx.step('Looking at open windows');
      const windows = await listWindows();
      return { summary: `${windows.length} window${windows.length === 1 ? '' : 's'} open.`, data: { windows } };
    },
  },
  {
    name: 'system.closeWindow',
    title: 'Closing a window',
    description: 'Close one open window, by its process id or by a match on its title.',
    permission: 'apps',
    risk: 'medium',
    params: {
      pid: { type: 'number', description: 'The process id of the window to close.' },
      match: { type: 'string', description: 'Close windows whose title contains this text.' },
    },
    async run(p, ctx) {
      const pid = num(p.pid, 0);
      const match = str(p.match).trim();
      ctx.step('Closing the window');
      const r = await closeWindow(pid > 0 ? { pid } : { match });
      if (!r.success) throw new Error(r.message);
      return { summary: r.message, data: { closed: r.closed } };
    },
  },

  {
    name: 'system.info',
    title: 'Checking the computer',
    description:
      'Report how the desktop is doing: processor, memory, storage, battery, graphics, ' +
      'how long it has been on, and what operating system it runs.',
    permission: 'system',
    risk: 'low',
    params: {},
    async run(_p, ctx) {
      ctx.step('Reading system information');
      const info = await systemInfo();
      const gb = (b: number) => (b / 1024 ** 3).toFixed(1);
      const parts = [
        info.cpu.usage === null ? null : `CPU ${info.cpu.usage}%`,
        `RAM ${gb(info.memory.usedBytes)} / ${gb(info.memory.totalBytes)} GB`,
        info.battery ? `battery ${info.battery.percent}%` : null,
      ].filter(Boolean);
      return {
        summary: `${info.osName} — ${parts.join(', ')}.`,
        data: info as unknown as Record<string, unknown>,
      };
    },
  },

  /* ── power ──────────────────────────────────────────────────── */
  /* Each of these is one line because the decisions all live in the power
     providers: which operations this OS supports, why it does not support the
     rest, and what the machine is expected to become. An action that reasoned
     about platforms here would have to be rewritten for every new one. */
  {
    name: 'power.lock',
    title: 'Locking the computer',
    description: 'Lock the desktop, so it needs the password again. Nothing is closed.',
    permission: 'power',
    /* Medium, not high: it interrupts nothing, loses nothing, and asking a
       user to confirm twice for the safest thing on the list trains them to
       tap through the prompts that matter. */
    risk: 'medium',
    params: {},
    run: (_p, ctx) => power(ctx, { operation: 'lock' }, 'Locked your computer.'),
  },
  {
    name: 'power.sleep',
    title: 'Putting the computer to sleep',
    description: 'Send the desktop to sleep. Everything stays open and comes back on wake.',
    permission: 'power',
    risk: 'medium',
    params: {},
    run: (_p, ctx) => power(ctx, { operation: 'sleep' }, 'Putting your computer to sleep.'),
  },
  {
    name: 'power.hibernate',
    title: 'Hibernating the computer',
    description:
      'Write memory to disk and power down. Slower to wake than sleep, but uses no battery. ' +
      'Not available on every machine.',
    permission: 'power',
    risk: 'high',
    params: {},
    run: (_p, ctx) => power(ctx, { operation: 'hibernate' }, 'Hibernating your computer.'),
  },
  {
    name: 'power.restart',
    title: 'Restarting the computer',
    description: 'Restart the desktop. Applications are asked to close and unsaved work may be lost.',
    permission: 'power',
    risk: 'high',
    params: {
      delaySeconds: {
        type: 'number',
        description: 'Seconds to wait first, so it can still be called off. Defaults to 5.',
        default: 5,
      },
      force: {
        type: 'boolean',
        description: 'Close applications without waiting for them to agree.',
        default: false,
      },
    },
    run: (p, ctx) =>
      power(
        ctx,
        { operation: 'restart', delaySeconds: num(p.delaySeconds, 5), force: p.force === true },
        'Restarting your computer.'
      ),
  },
  {
    name: 'power.shutdown',
    title: 'Shutting the computer down',
    description: 'Power the desktop off. Applications are asked to close and unsaved work may be lost.',
    permission: 'power',
    risk: 'high',
    params: {
      delaySeconds: {
        type: 'number',
        description: 'Seconds to wait first, so it can still be called off. Defaults to 5.',
        default: 5,
      },
      force: {
        type: 'boolean',
        description: 'Close applications without waiting for them to agree.',
        default: false,
      },
    },
    run: (p, ctx) =>
      power(
        ctx,
        { operation: 'shutdown', delaySeconds: num(p.delaySeconds, 5), force: p.force === true },
        'Shutting your computer down.'
      ),
  },
  {
    name: 'power.cancel',
    title: 'Calling off the shutdown',
    description: 'Stop a restart or shutdown that has been asked for but has not happened yet.',
    permission: 'power',
    risk: 'low',
    params: {},
    run: (_p, ctx) => power(ctx, { operation: 'cancel' }, 'Called off the shutdown.'),
  },
  {
    name: 'power.wake',
    title: 'Waking a computer',
    description:
      'Send a Wake-on-LAN packet to another machine on this network, by its MAC address. ' +
      'This cannot wake the desktop running Sakhi — see the note in the power layer.',
    permission: 'power',
    risk: 'medium',
    params: {
      mac: { type: 'string', required: true, description: 'The MAC address of the machine to wake.' },
      broadcast: { type: 'string', description: 'The broadcast address to send to. Defaults to this network.' },
      port: { type: 'number', description: 'UDP port. 9 by convention.', default: 9 },
    },
    async run(p, ctx) {
      const mac = str(p.mac).trim();
      ctx.step(`Sending a wake packet to ${mac}`);
      const sent = await sendMagicPacket({
        mac,
        broadcast: str(p.broadcast) || undefined,
        port: num(p.port, 9),
      });
      /* Nothing acknowledges a magic packet, so this reports what was sent and
         stops short of claiming the machine woke up. Saying "it is awake"
         here would be inventing a fact the network never provided. */
      return {
        summary: `Sent a wake packet to ${mac}. If that machine has Wake-on-LAN enabled it should start now.`,
        data: { mac, ...sent },
      };
    },
  },

  /* ── browser ────────────────────────────────────────────────── */
  {
    name: 'browser.open',
    title: 'Opening a page',
    description: 'Open a URL in a browser the user can watch.',
    permission: 'browser',
    risk: 'low',
    params: {
      url: { type: 'string', required: true, description: 'The full URL to open.' },
      profile: PROFILE_PARAM,
    },
    async run(p, ctx) {
      const url = str(p.url).trim();
      const where = chooseProfile(p);
      if (where !== SAKHI_BROWSER_ID) {
        ctx.step(`Opening ${url} in ${where.browserName} as ${where.name}`);
        await openInProfile(where, url);
        return { summary: `Opened ${url} in ${where.browserName} (${where.name}).`, data: { url, profile: where.id } };
      }
      ctx.step(`Opening ${url}`);
      const raw = await runBrowser({ action: 'open', url } as BrowserArgs, toolCtx(ctx));
      const data = parseJson(raw);
      if (data.success === false) throw new Error(str(data.error, `Could not open ${url}.`));
      return { summary: `Opened ${url} on your desktop.`, data };
    },
  },
  {
    name: 'browser.search',
    title: 'Searching the web',
    description: 'Search the web in the desktop browser and report what came back.',
    permission: 'browser',
    risk: 'low',
    params: {
      query: { type: 'string', required: true, description: 'What to search for.' },
      profile: PROFILE_PARAM,
    },
    async run(p, ctx) {
      const query = str(p.query).trim();
      const where = chooseProfile(p);
      if (where !== SAKHI_BROWSER_ID) {
        const url = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
        ctx.step(`Searching in ${where.browserName} as ${where.name}`);
        await openInProfile(where, url);
        return { summary: `Searched for “${query}” in ${where.browserName} (${where.name}).`, data: { url, profile: where.id } };
      }
      ctx.step('Opening the browser');
      ctx.step(`Searching for “${query}”`);
      const raw = await runBrowser({ action: 'search', query } as BrowserArgs, toolCtx(ctx));
      const data = parseJson(raw);
      if (data.success === false) throw new Error(str(data.error, 'The search did not run.'));
      ctx.step('Results are on screen');
      return { summary: `Searched the web for “${query}” on your desktop.`, data };
    },
  },
  {
    name: 'browser.readPage',
    title: 'Reading the page',
    description: 'Read the text of the page currently open in the browser.',
    permission: 'browser',
    risk: 'low',
    params: {},
    async run(_p, ctx) {
      ctx.step('Reading the page');
      const raw = await runBrowser({ action: 'read' } as BrowserArgs, toolCtx(ctx));
      const data = parseJson(raw);
      if (data.success === false) throw new Error(str(data.error, 'Could not read the page.'));
      return { summary: 'Read the page that is open in your browser.', data };
    },
  },
  {
    name: 'browser.click',
    title: 'Clicking',
    description: 'Click something on the page by its visible text.',
    permission: 'browser',
    risk: 'medium',
    params: { target: { type: 'string', required: true, description: 'The visible label of the thing to click.' } },
    async run(p, ctx) {
      const target = str(p.target).trim();
      ctx.step(`Clicking “${target}”`);
      const raw = await runBrowser({ action: 'click', target } as BrowserArgs, toolCtx(ctx));
      const data = parseJson(raw);
      if (data.success === false) throw new Error(str(data.error, `Could not find “${target}” on the page.`));
      return { summary: `Clicked “${target}”.`, data };
    },
  },
  {
    name: 'browser.close',
    title: 'Closing the browser',
    description: 'Close the browser window Sakhi is driving.',
    permission: 'browser',
    risk: 'low',
    params: {},
    async run(_p, ctx) {
      ctx.step('Closing the browser');
      const raw = await runBrowser({ action: 'close' } as BrowserArgs, toolCtx(ctx));
      return { summary: 'Closed the browser on your desktop.', data: parseJson(raw) };
    },
  },
  {
    name: 'browser.playVideo',
    title: 'Playing a video',
    description: 'Search YouTube and play the first result.',
    permission: 'browser',
    risk: 'low',
    params: {
      query: { type: 'string', required: true, description: 'The song, track or video to play.' },
      profile: PROFILE_PARAM,
    },
    async run(p, ctx) {
      const query = str(p.query).trim();
      const where = chooseProfile(p);
      if (where !== SAKHI_BROWSER_ID) {
        ctx.step(`Finding “${query}” on YouTube`);
        const hit = await resolveYouTube(query);
        const url = hit
          ? `https://www.youtube.com/watch?v=${hit.videoId}`
          : `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
        ctx.step(hit ? `Opening “${hit.title}” in ${where.browserName} as ${where.name}` : `Opening YouTube results in ${where.browserName}`);
        await openInProfile(where, url);
        afterYouTubeOpened({ resolved: Boolean(hit), log: (l) => console.log('[youtube]', l) });
        return {
          summary: hit
            ? `Playing “${hit.title}” in ${where.browserName} (${where.name}).`
            : `Opened YouTube results for “${query}” in ${where.browserName} (${where.name}) — pick the video there.`,
          data: { url, profile: where.id, ...(hit ?? {}) },
        };
      }
      ctx.step(`Finding “${query}”`);
      const raw = await runBrowser({ action: 'play_youtube', query } as BrowserArgs, toolCtx(ctx));
      const data = parseJson(raw);
      if (data.success === false) throw new Error(str(data.error, `Could not play “${query}”.`));
      return { summary: `Playing “${query}” on your desktop.`, data };
    },
  },

  /* ── the page in front ──────────────────────────────────────────
     Follow-ups to whatever is open: "open the first video", "click
     Subscribe", "search for lofi", "scroll down", "go back", "pause".
     They act on the page through the browser helper (or Sakhi's own
     browser), and fall back to looking at the screen. */
  {
    name: 'page.click',
    title: 'Clicking on the page',
    description:
      'Click something on the web page that is open in the browser: the Nth video / result / link ' +
      '(nth: 1 = first, 2 = second, -1 = last; kind: video|result|link|button|any), or something by its ' +
      'visible text (target). Use this for "open the first video", "play the second one", "click Subscribe".',
    permission: 'browser',
    risk: 'low',
    params: {
      nth: { type: 'number', description: 'Which one, counting from 1 in reading order; -1 for the last.' },
      kind: { type: 'string', description: 'What is being counted.', enum: ['video', 'result', 'link', 'button', 'any'], default: 'any' },
      target: { type: 'string', description: 'The visible text or title of the thing to click, when not counting.' },
    },
    async run(p, ctx) {
      const nth = Math.trunc(num(p.nth, 0));
      const kind = str(p.kind, 'any');
      const target = str(p.target).trim();
      if (!nth && !target) throw new Error('Say what to click — for example "the first video" or "Subscribe".');
      const what = nth ? `the ${ordinalWord(nth)} ${kind === 'any' ? 'item' : kind}` : `“${target}”`;

      ctx.step(`Looking for ${what} on the page`);
      const r = await onPage('click', nth ? { nth, kind } : { text: target }, ctx);
      if (r && r.ok !== false) {
        if (r.title) ctx.step(`Now on “${r.title}”`);
        return {
          summary: r.clicked ? `Opened “${r.clicked}”.` : `Clicked ${what}.`,
          data: { url: r.url, title: r.title, clicked: r.clicked, via: r.via },
        };
      }

      /* No helper: a YouTube search on screen can still be answered exactly,
         from the same results the page shows, in the same browser profile. */
      if (!r && nth > 0 && nth <= 10 && (kind === 'video' || kind === 'any')) {
        const q = youtubeQueryOnScreen();
        const profileId = rememberedProfile();
        const profile = profileId ? findBrowserProfile(profileId) : null;
        if (q && profile) {
          ctx.step(`Finding result ${nth} for “${q}”`);
          const hit = (await resolveYouTubeList(q, nth))[nth - 1];
          if (hit) {
            const url = `https://www.youtube.com/watch?v=${hit.videoId}`;
            await openInProfile(profile, url);
            return { summary: `Playing “${hit.title}”.`, data: { url, title: hit.title, via: 'youtube-search' } };
          }
        }
      }

      const spot = await lookFor(
        nth ? `${what} in the main content of the page in front, counting in reading order and skipping adverts and menus` : target,
        ctx,
      );
      if (spot) {
        ctx.step(`Clicking ${spot.label}`);
        await clickMouse(spot.nx, spot.ny, 'left', 1);
        return { summary: `Clicked ${spot.label}.`, data: { via: 'screen', label: spot.label } };
      }
      throw new Error(r ? `I could not find ${what} on this page.` : cannotReach(what));
    },
  },
  {
    name: 'page.type',
    title: 'Typing on the page',
    description: 'Type text into a field on the web page in front (the search box unless a field is named), optionally pressing Enter.',
    permission: 'browser',
    risk: 'medium',
    params: {
      text: { type: 'string', required: true, description: 'What to type.' },
      submit: { type: 'boolean', description: 'Press Enter afterwards.', default: false },
      field: { type: 'string', description: 'The label or placeholder of the field, if not the obvious one.' },
      append: { type: 'boolean', description: 'Append to existing text instead of replacing it.', default: false },
    },
    async run(p, ctx) {
      const text = str(p.text);
      const submit = p.submit === true;
      ctx.step(`Typing “${text.slice(0, 60)}”`);
      const r = await onPage('type', { text, submit, field: str(p.field) || undefined, append: p.append === true }, ctx);
      if (r && r.ok !== false) {
        return { summary: submit ? `Typed “${text}” and pressed Enter.` : `Typed “${text}”.`, data: { url: r.url, title: r.title, via: r.via } };
      }
      if (r) throw new Error(r.error === 'ambiguous_field' ? 'More than one field matches. Please name the field more precisely.' : 'I could not find that editable field on this page.');
      const field = str(p.field);
      if (field) {
        const spot = await lookFor(`the text field labelled "${field}"`, ctx);
        if (!spot) throw new Error(`I could not find the “${field}” field.`);
        await clickMouse(spot.nx, spot.ny, 'left', 1);
        if (p.append !== true) await pressCombo([0x41], [0x11]);
      }
      await typeText(text);
      if (submit) await pressCombo([0x0D], []);
      return { summary: `Typed “${text}” where the cursor was.`, data: { via: 'keyboard' } };
    },
  },
  {
    name: 'page.search',
    title: 'Searching this site',
    description: 'Search within the site that is open (YouTube, Amazon, GitHub, Wikipedia…), using its own search; the web if nothing is open.',
    permission: 'browser',
    risk: 'low',
    params: {
      query: { type: 'string', required: true, description: 'What to search for.' },
      profile: PROFILE_PARAM,
    },
    async run(p, ctx) {
      const query = str(p.query).trim();
      ctx.step(`Searching for “${query}”`);
      const r = await onPage('search', { query }, ctx);
      if (r && r.ok !== false) {
        return { summary: `Searched ${siteName(r.url)} for “${query}”.`, data: { url: r.url, title: r.title, via: r.via } };
      }
      const url = siteSearchUrl(currentSite(), query);
      const where = chooseProfile(p);
      if (where === SAKHI_BROWSER_ID) {
        const raw = await runBrowser({ action: 'open', url } as BrowserArgs, toolCtx(ctx));
        const data = parseJson(raw);
        if (data.success === false) throw new Error(str(data.error, 'The search did not run.'));
        return { summary: `Searched for “${query}”.`, data: { ...data, url } };
      }
      await openInProfile(where, url);
      return { summary: `Searched ${siteName(url)} for “${query}” in ${where.browserName}.`, data: { url, profile: where.id } };
    },
  },
  {
    name: 'page.read',
    title: 'Reading the page',
    description: 'Read the page open in the browser — its title, headings and text — or, with no page, describe the screen.',
    permission: 'browser',
    risk: 'low',
    params: {},
    async run(_p, ctx) {
      ctx.step('Reading the page');
      const r = await onPage('read', { limit: 8000 }, ctx);
      if (r && r.ok !== false) {
        const text = str(r.text);
        return {
          summary: str(r.summary) ||
            `“${str(r.title) || siteName(r.url)}”${text ? ` — ${text.slice(0, 280)}${text.length > 280 ? '…' : ''}` : ''}`,
          data: { url: r.url, title: r.title, headings: r.headings, text, via: r.via },
        };
      }
      ctx.step('Looking at the screen');
      const description = await describeScreen(undefined, ctx.signal, ctx.reasoner).catch(() => null);
      if (!description) throw new Error(cannotReach('the page'));
      return { summary: description, data: { description, via: 'screen' } };
    },
  },
  {
    name: 'page.scroll',
    title: 'Scrolling the page',
    description: 'Scroll the page in front up, down, to the top or to the bottom.',
    permission: 'browser',
    risk: 'low',
    params: {
      direction: { type: 'string', description: 'Which way.', enum: ['down', 'up', 'top', 'bottom'], default: 'down' },
      amount: { type: 'number', description: 'Screens to scroll. Defaults to 1.', default: 1 },
      target: { type: 'string', description: 'Optional name of the scrollable panel.' },
    },
    async run(p, ctx) {
      const direction = str(p.direction, 'down');
      ctx.step(`Scrolling ${direction}`);
      const r = await onPage('scroll', { direction, amount: num(p.amount, 1), target: str(p.target) || undefined }, ctx);
      if (r?.ok === false) throw new Error('I could not find that scrollable panel.');
      if (!r && (direction === 'top' || direction === 'bottom')) await pressCombo([direction === 'top' ? 0x24 : 0x23], [0x11]);
      else if (!r) await scrollBy((direction === 'up' ? -1 : 1) * 5 * Math.max(1, num(p.amount, 1)));
      return { summary: `Scrolled ${direction}.` };
    },
  },
  {
    name: 'page.back',
    title: 'Going back',
    description: 'Go back to the previous page in the browser.',
    permission: 'browser',
    risk: 'low',
    params: {},
    async run(_p, ctx) {
      ctx.step('Going back');
      const r = await onPage('back', {}, ctx);
      if (!r) await pressCombo([0x25], [0x12]); // Alt+Left
      return { summary: r?.title ? `Back on “${r.title}”.` : 'Went back.', data: r ? { url: r.url, title: r.title } : undefined };
    },
  },
  {
    name: 'page.navigate',
    title: 'Navigating',
    description: 'Navigate the open browser page to a new URL.',
    permission: 'browser',
    risk: 'low',
    params: {
      url: { type: 'string', required: true, description: 'The URL to navigate to.' },
    },
    async run(p, ctx) {
      const url = str(p.url).trim();
      ctx.step(`Navigating to ${url}`);
      const r = await onPage('navigate', { url }, ctx).catch(() => null);
      if (r && r.ok !== false) {
        return { summary: `Navigated to ${url}.`, data: { url: r.url, title: r.title, via: r.via } };
      }
      const profileId = rememberedProfile();
      const profile = profileId ? findBrowserProfile(profileId) : null;
      if (profile) {
        await openInProfile(profile, url);
        return { summary: `Opened ${url} in ${profile.browserName}.`, data: { url, profile: profile.id } };
      }
      const raw = await runBrowser({ action: 'open', url } as BrowserArgs, toolCtx(ctx));
      const data = parseJson(raw);
      if (data.success === false) throw new Error(str(data.error, `Could not navigate to ${url}.`));
      return { summary: `Navigated to ${url}.`, data };
    },
  },
  {
    name: 'page.media',
    title: 'Controlling playback',
    description: 'Play, pause, skip to the next video, go to the previous one, mute, unmute, or jump forward/back in what is playing.',
    permission: 'browser',
    risk: 'low',
    params: {
      command: {
        type: 'string', required: true, description: 'What to do.',
        enum: ['play', 'pause', 'toggle', 'next', 'previous', 'mute', 'unmute', 'forward', 'rewind'],
      },
    },
    async run(p, ctx) {
      const command = str(p.command, 'toggle');
      ctx.step(MEDIA_WORD[command] ?? command);
      const r = await onPage('media', { command }, ctx).catch(() => null);
      if (r && r.ok !== false) return { summary: `${MEDIA_WORD[command] ?? command}.`, data: { via: r.via } };
      /* Nothing in a page to drive — the system media keys reach Spotify,
         a browser tab in the background, or anything else playing. */
      const key = ({ play: 'playpause', pause: 'playpause', toggle: 'playpause', next: 'next', previous: 'previous', mute: 'mute', unmute: 'mute' } as Record<string, string>)[command];
      if (!key || !(await mediaControl(key))) throw new Error('Nothing is playing that I can control.');
      return { summary: `${MEDIA_WORD[command] ?? command}.`, data: { via: 'media-keys' } };
    },
  },
  {
    name: 'media.session',
    title: 'Controlling what is playing',
    description: 'Play/continue, pause, next, previous or seek in whatever is playing on the laptop — a YouTube video in the browser, Spotify, a video player — chosen by what was asked about.',
    permission: 'browser',
    risk: 'low',
    params: {
      op: { type: 'string', required: true, description: 'What to do.', enum: ['play', 'pause', 'toggle', 'next', 'previous', 'stop', 'seek'] },
      hint: { type: 'string', description: 'video or music, when the request named one.' },
      seconds: { type: 'number', description: 'For seek: how far, negative to go back.' },
    },
    async run(p, ctx) {
      const { transport } = await import('./mediaSession.js');
      const op = str(p.op, 'toggle') as any;
      ctx.step(MEDIA_WORD[op] ?? op);
      const hint = p.hint === 'video' || p.hint === 'music' ? p.hint : null;
      const r = await transport({ op, hint, seconds: Number(p.seconds) || 0 });
      if (!r.ok) throw new Error(r.message);
      return { summary: r.message };
    },
  },
  {
    name: 'youtube.skipAd',
    title: 'Skipping the ad',
    description: 'Skip the advert playing on YouTube (presses Skip as soon as YouTube offers it).',
    permission: 'mouse',
    risk: 'low',
    params: {},
    async run(_p, ctx) {
      ctx.step('Looking for the Skip button');
      const { skipAdNow } = await import('../media/adWatch.js');
      const r = await skipAdNow(ctx.signal);
      return {
        summary: r === 'skipped' ? 'Skipped the ad.'
          : r === 'helper' ? 'The Sakhi browser helper skips YouTube ads by itself.'
          : r === 'unavailable' ? 'I could not look at the screen. Select or configure a model that can read screenshots in Settings.'
          : 'No ad is playing right now.',
      };
    },
  },
  {
    name: 'screen.click',
    title: 'Clicking on screen',
    description:
      'Click something visible on the desktop screen, described in words ("the Start button", "Send in WhatsApp"). ' +
      'For anything that is not a web page in the browser — use page.click for web pages.',
    permission: 'mouse',
    risk: 'medium',
    params: {
      target: { type: 'string', required: true, description: 'What to click, as a person would describe it.' },
    },
    async run(p, ctx) {
      const target = str(p.target).trim();
      const { ComputerUseEngine } = await import('../computerUse/engine.js');
      const result = await new ComputerUseEngine().execute(`Click the observed target: ${target}. Verify its effect or focus.`, toolCtx(ctx), { mode: 'desktop', maxSteps: 8, direct: { kind: 'click', target } });
      if (!result.success) throw new Error(result.error || 'The click could not be verified.');
      return { summary: result.reply || 'The click needs your input.', data: result as unknown as Record<string, unknown> };
    },
  },
  {
    name: 'screen.type',
    title: 'Typing on screen',
    description:
      'Type text into a box that is visible on the desktop screen, found by description ("the search box in Settings", ' +
      '"the message box in WhatsApp"). Clicks the box first, then types; optionally presses Enter.',
    permission: 'keyboard',
    /* Where the text lands is decided by looking, so it always confirms. */
    risk: 'high',
    params: {
      target: { type: 'string', required: false, description: 'The box to type into, as a person would describe it. Omit to type where the cursor is.' },
      text: { type: 'string', required: true, description: 'The text to type.' },
      submit: { type: 'boolean', required: false, description: 'Press Enter afterwards.' },
    },
    async run(p, ctx) {
      const text = str(p.text);
      if (!text) throw new Error('There was nothing to type.');
      const target = str(p.target).trim();
      const { ComputerUseEngine } = await import('../computerUse/engine.js');
      const result = await new ComputerUseEngine().execute(`Type the literal value ${JSON.stringify(text)} into ${target || 'the observed currently focused editable field'}. Verify the value.${p.submit === true ? ' Then request confirmation before pressing Enter.' : ''}`, toolCtx(ctx), { mode: 'desktop', maxSteps: 8,
        direct: { kind: 'type', target, text, finishAfter: p.submit !== true } });
      if (!result.success) throw new Error(result.error || 'The text could not be verified.');
      return { summary: result.reply || 'The input needs your clarification.', data: result as unknown as Record<string, unknown> };
    },
  },
  {
    name: 'screen.do',
    title: 'Working on screen',
    description:
      'Carry out a short task on the desktop by looking at the screen and clicking, typing, pressing keys and scrolling, ' +
      'one step at a time, until it is done — for anything no other action covers ("turn on dark mode in this app", ' +
      '"reply ok to the last WhatsApp message", "fill the name field with Surya"). At most 12 steps.',
    permission: 'mouse',
    risk: 'high',
    params: {
      goal: { type: 'string', required: true, description: 'What should be true on the screen when finished, in plain words.' },
    },
    async run(p, ctx) {
      const goal = str(p.goal).trim();
      if (!goal) throw new Error('What should I do on the screen?');
      const { ComputerUseEngine } = await import('../computerUse/engine.js');
      const result = await new ComputerUseEngine().execute(goal, toolCtx(ctx));
      if (!result.success) throw new Error(result.error || 'The screen task is incomplete.');
      return { summary: result.reply || 'The screen task needs your input.', data: result as unknown as Record<string, unknown> };
    },
  },

  /* ── input ──────────────────────────────────────────────────── */
  {
    name: 'input.type',
    title: 'Typing',
    description: 'Type text into whatever has focus on the desktop.',
    permission: 'keyboard',
    /* High because it goes wherever the cursor happens to be — including a
       terminal, a chat window or a password field. This one always confirms. */
    risk: 'high',
    params: { text: { type: 'string', required: true, description: 'The text to type.' } },
    async run(p, ctx) {
      const text = str(p.text);
      if (!text) throw new Error('There was nothing to type.');
      ctx.step(`Typing ${text.length} characters`);
      await typeText(text);
      return { summary: `Typed “${text.slice(0, 60)}${text.length > 60 ? '…' : ''}” on your desktop.` };
    },
  },
  {
    name: 'input.pressKey',
    title: 'Pressing a key',
    description: 'Press a named key such as Enter, Tab or Escape.',
    permission: 'keyboard',
    risk: 'medium',
    params: {
      key: {
        type: 'string', required: true, description: 'The key name.',
        enum: ['enter', 'tab', 'escape', 'backspace', 'delete', 'space', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown'],
      },
    },
    async run(p, ctx) {
      const key = str(p.key).toLowerCase();
      ctx.step(`Pressing ${key}`);
      const ok = await pressKey(key);
      if (!ok) throw new Error(`“${key}” is not a key I can press.`);
      return { summary: `Pressed ${key} on your desktop.` };
    },
  },
  {
    name: 'input.shortcut',
    title: 'Pressing a shortcut',
    description:
      'Press a keyboard shortcut with modifiers, such as ctrl+c, ctrl+z, alt+f4, win+d or ctrl+shift+t. ' +
      'Use this for anything with a modifier key; use input.pressKey for a single named key.',
    permission: 'keyboard',
    risk: 'medium',
    params: {
      keys: {
        type: 'string', required: true,
        description: 'The combination, joined with +, e.g. "ctrl+c", "alt+f4", "win+d".',
      },
    },
    async run(p, ctx) {
      if (process.platform !== 'win32') throw new Error('Shortcuts are only supported on Windows for now.');
      const parts = str(p.keys).toLowerCase().split('+').map((x) => x.trim()).filter(Boolean);
      if (!parts.length) throw new Error('A shortcut needs at least one key.');
      const MODS = new Set(['ctrl', 'control', 'alt', 'shift', 'win', 'meta']);
      const mods = parts.filter((k) => MODS.has(k)).map(vkFor).filter((v): v is number => v !== null);
      const keys = parts.filter((k) => !MODS.has(k)).map(vkFor).filter((v): v is number => v !== null);
      if (!keys.length && !mods.length) throw new Error(`“${str(p.keys)}” is not a shortcut I can press.`);
      const label = parts.join('+');
      ctx.step(`Pressing ${label}`);
      /* A modifier on its own (e.g. "win") is a tap of that key. */
      await pressCombo(keys.length ? keys : mods, keys.length ? mods : []);
      return { summary: `Pressed ${label} on your desktop.` };
    },
  },
  {
    name: 'input.click',
    title: 'Clicking',
    description: 'Click at a point on the desktop screen.',
    permission: 'mouse',
    risk: 'high',
    params: {
      x: { type: 'number', required: true, description: 'Horizontal screen pixel.' },
      y: { type: 'number', required: true, description: 'Vertical screen pixel.' },
      button: { type: 'string', description: 'left or right.', enum: ['left', 'right'], default: 'left' },
    },
    async run(p, ctx) {
      const x = num(p.x, -1), y = num(p.y, -1);
      if (x < 0 || y < 0) throw new Error('A click needs a positive x and y.');
      const button = str(p.button, 'left') === 'right' ? 'right' : 'left';
      ctx.step(`Clicking at ${x}, ${y}`);
      await clickAt(x, y, button);
      return { summary: `Clicked at ${x}, ${y} on your desktop.` };
    },
  },
  {
    name: 'input.scroll',
    title: 'Scrolling',
    description: 'Scroll the focused window up or down.',
    permission: 'mouse',
    risk: 'low',
    params: {
      direction: { type: 'string', description: 'up or down.', enum: ['up', 'down'], default: 'down' },
      amount: { type: 'number', description: 'How many notches. Defaults to 3.', default: 3 },
    },
    async run(p, ctx) {
      const dir = str(p.direction, 'down') === 'up' ? -1 : 1;
      const amount = Math.abs(num(p.amount, 3)) || 3;
      ctx.step(`Scrolling ${dir > 0 ? 'down' : 'up'}`);
      await scrollBy(dir * amount);
      return { summary: `Scrolled ${dir > 0 ? 'down' : 'up'} on your desktop.` };
    },
  },

  /* ── clipboard ──────────────────────────────────────────────── */
  {
    name: 'clipboard.read',
    title: 'Reading the clipboard',
    description: "Read what is on the desktop's clipboard.",
    permission: 'clipboard',
    risk: 'medium',
    params: {},
    async run(_p, ctx) {
      ctx.step('Reading the clipboard');
      const raw = await runClipboard({ action: 'read' } as ClipboardArgs, toolCtx(ctx));
      const data = parseJson(raw);
      return { summary: 'Read the clipboard on your desktop.', data };
    },
  },
  {
    name: 'clipboard.write',
    title: 'Copying to the clipboard',
    description: "Put text on the desktop's clipboard.",
    permission: 'clipboard',
    risk: 'low',
    params: { text: { type: 'string', required: true, description: 'The text to copy.' } },
    async run(p, ctx) {
      const text = str(p.text);
      ctx.step('Copying to the clipboard');
      const raw = await runClipboard({ action: 'write', text } as ClipboardArgs, toolCtx(ctx));
      return { summary: 'Copied that to your desktop clipboard.', data: parseJson(raw) };
    },
  },
];

/* ─── REGISTRY ────────────────────────────────────────────────────── */

const BY_NAME = new Map(DEFINITIONS.map((d) => [d.name, d]));

export function getAction(name: string): ActionDefinition | undefined {
  return BY_NAME.get(name);
}

export function listActions() {
  return DEFINITIONS.map((d) => ({
    name: d.name,
    title: d.title,
    description: d.description,
    permission: d.permission,
    risk: d.risk,
    params: d.params,
  }));
}

/** The registry as prose, for the action planner's prompt. */
export function actionCatalogue(): string {
  return DEFINITIONS.map((d) => {
    const params = Object.entries(d.params)
      .map(([k, s]) => `${k}${s.required ? '' : '?'}: ${s.type}${s.enum ? ` (${s.enum.join('|')})` : ''}`)
      .join(', ');
    return `- ${d.name}(${params}) — ${d.description}`;
  }).join('\n');
}

export class InvalidParams extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidParams';
  }
}

/**
 * Validates and coerces parameters against the declaration.
 *
 * Unknown keys are dropped rather than passed through. A model that invents an
 * extra field must not be able to smuggle it into an executor, and silently
 * ignoring it is friendlier than failing the whole action over a hallucinated
 * argument the executor would not have read anyway.
 */
export function validateParams(
  def: ActionDefinition,
  raw: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(def.params)) {
    let value = raw?.[key];

    if (value === undefined || value === null || value === '') {
      if (spec.default !== undefined) { out[key] = spec.default; continue; }
      if (spec.required) throw new InvalidParams(`${def.title} needs “${key}” (${spec.description})`);
      continue;
    }

    if (spec.type === 'number') {
      const n = typeof value === 'number' ? value : Number(String(value));
      if (!Number.isFinite(n)) throw new InvalidParams(`“${key}” must be a number.`);
      value = n;
    } else if (spec.type === 'boolean') {
      value = value === true || value === 'true';
    } else {
      value = String(value);
      if (spec.enum && !spec.enum.includes(value as string)) {
        throw new InvalidParams(`“${key}” must be one of: ${spec.enum.join(', ')}.`);
      }
    }
    out[key] = value;
  }
  return out;
}
