import { execFile } from 'node:child_process';
import { parseTransport, transport } from '../remote/mediaSession.js';
import { promisify } from 'node:util';
import { openFileOrPath } from '../tools/desktop.js';
import { guarded, GatewayDenied } from '../gateway/gateway.js';
import { performPower } from '../remote/power/index.js';
import { focusApp, closeApp, inspectScreen } from '../tools/desktopControl.js';
import {
  setBrightness,
  getDisplayInfo,
  getBatteryInfo,
  openWindowsSetting,
  cleanStorage,
  flushDns,
} from '../tools/laptopFeatures.js';

const run = promisify(execFile);
const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';

/**
 * Commands the machine can answer itself.
 *
 * "Set the volume to 50%" is not a reasoning problem. Routing it through a
 * model costs a network round trip, a planning call and a tool round to
 * arrive at an action that a regular expression could have identified
 * exactly — and it fails in the ways models fail: it can decide to explain
 * how to change the volume instead of changing it.
 *
 * So these run first, deterministically, and never reach the planner. The
 * bar for being in here is deliberately high: the phrasing has to be
 * unambiguous, and the action has to be one the machine can do directly. If
 * a request is anything less than certain, it falls through to the agents,
 * which is the behaviour that was there before.
 */

export interface LocalIntentResult {
  /** What to say back. Already phrased for the user. */
  text: string;
  /** Named so the transcript shows which capability ran. */
  intent: string;
}

/* ── Volume ────────────────────────────────────────────────────────────
   Windows exposes no command-line volume control, so this compiles a tiny
   COM wrapper around IAudioEndpointVolume on the fly. It is verbose, but it
   is the only way to set an ABSOLUTE level without shipping a helper binary;
   the SendKeys approach can only nudge up and down in fixed steps. */

const PS_VOLUME = `
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float fLevel, System.Guid pguidEventContext);
  int j();
  int GetMasterVolumeLevelScalar(out float pfLevel);
  int k(); int l();
  int SetMute(bool bMute, System.Guid pguidEventContext);
  int GetMute(out bool pbMute);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref System.Guid id, int clsCtx, int act, out IAudioEndpointVolume aev); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorComObject { }
public class Audio {
  static IAudioEndpointVolume Vol() {
    IMMDeviceEnumerator e = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
    IMMDevice dev; e.GetDefaultAudioEndpoint(0, 1, out dev);
    System.Guid g = typeof(IAudioEndpointVolume).GUID;
    IAudioEndpointVolume aev; dev.Activate(ref g, 23, 0, out aev);
    return aev;
  }
  public static float Get() { float v; Vol().GetMasterVolumeLevelScalar(out v); return v * 100; }
  public static void Set(float p) { Vol().SetMasterVolumeLevelScalar(p / 100, System.Guid.Empty); }
  public static void Mute(bool m) { Vol().SetMute(m, System.Guid.Empty); }
}
'@
`;

async function ps(script: string): Promise<string> {
  const { stdout } = await run(
    'powershell',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { timeout: 20_000, windowsHide: true }
  );
  return stdout.trim();
}

export async function setVolume(percent: number): Promise<string> {
  const p = Math.max(0, Math.min(100, Math.round(percent)));
  if (IS_WIN) {
    await ps(`${PS_VOLUME}; [Audio]::Set(${p}); [Audio]::Mute($false)`);
  } else if (IS_MAC) {
    await run('osascript', ['-e', `set volume output volume ${p}`], { timeout: 10_000 });
  } else {
    await run('amixer', ['-D', 'pulse', 'sset', 'Master', `${p}%`], { timeout: 10_000 });
  }
  return `Volume set to ${p}%.`;
}

export async function getVolume(): Promise<number> {
  if (IS_WIN) return Math.round(Number(await ps(`${PS_VOLUME}; [Audio]::Get()`)));
  if (IS_MAC) {
    return Math.round(Number(await run('osascript', ['-e', 'output volume of (get volume settings)'])
      .then((r) => r.stdout.trim())));
  }
  const { stdout } = await run('amixer', ['-D', 'pulse', 'sget', 'Master'], { timeout: 10_000 });
  return Number(stdout.match(/(\d+)%/)?.[1] ?? 0);
}

export async function setMute(muted: boolean): Promise<string> {
  if (IS_WIN) await ps(`${PS_VOLUME}; [Audio]::Mute($${muted ? 'true' : 'false'})`);
  else if (IS_MAC) await run('osascript', ['-e', `set volume ${muted ? 'with' : 'without'} output muted`]);
  else await run('amixer', ['-D', 'pulse', 'set', 'Master', muted ? 'mute' : 'unmute']);
  return muted ? 'Muted.' : 'Unmuted.';
}

/* ── Matching ──────────────────────────────────────────────────────────
   Each rule states its own phrasing. Anything that does not match exactly
   falls through to the agents rather than being guessed at — a local
   shortcut that fires on the wrong sentence is worse than no shortcut. */

type Rule = { name: string; test: RegExp; run: (m: RegExpMatchArray) => Promise<string> };

const RULES: Rule[] = [
  {
    name: 'youtube.skipAd',
    test: /^(?:(?:hey\s+)?sakhi[,\s]+)?(?:please\s+)?skip\s+(?:the\s+|this\s+)?(?:ad|ads|advert|advertisement)s?\s*[.!]?$/i,
    run: async () => {
      const { skipAdNow } = await import('../media/adWatch.js');
      const r = await skipAdNow();
      return r === 'skipped' ? 'Skipped the ad.'
        : r === 'helper' ? 'The Sakhi browser helper is skipping YouTube ads by itself.'
        : r === 'unavailable' ? 'I can\'t see the screen to find the Skip button. Select or configure a model that can read screenshots in Settings.'
        : 'No ad is playing right now.';
    },
  },
  {
    name: 'media.nextVideo',
    test: /^(?:(?:hey\s+)?sakhi[,\s]+)?(?:please\s+)?(?:skip\s+(?:this|the)\s+(?:video|song)|next\s+(?:video|song)|play\s+(?:the\s+)?next(?:\s+(?:video|song))?)\s*[.!]?$/i,
    run: async () => {
      const { getAction } = await import('../remote/registry.js');
      const def = getAction('page.media');
      if (!def) throw new Error('media control is not available');
      const r = await def.run({ command: 'next' }, { step: () => {}, signal: new AbortController().signal });
      return r.summary;
    },
  },
  {
    name: 'volume.set',
    /* "set/change/make the volume 50", "volume to 50 percent", "50% volume" */
    test: /\b(?:set|change|make|put|turn)?\s*(?:the\s+)?volume\s*(?:level\s*)?(?:to|at|=)?\s*(\d{1,3})\s*(?:%|percent)?\b/i,
    run: async (m) => setVolume(Number(m[1])),
  },
  {
    name: 'volume.relative',
    test: /\b(increase|decrease|raise|lower|turn\s+up|turn\s+down)\s+(?:the\s+)?volume(?:\s+(?:by\s+)?(\d{1,3})\s*(?:%|percent)?)?\b/i,
    run: async (m) => {
      const up = /increase|raise|up/i.test(m[1]);
      const step = m[2] ? Number(m[2]) : 10;
      const cur = await getVolume();
      return setVolume(up ? cur + step : cur - step);
    },
  },
  {
    name: 'volume.get',
    test: /\b(?:what(?:'s| is)?\s+(?:the\s+)?volume|how loud)\b/i,
    run: async () => `The volume is at ${await getVolume()}%.`,
  },
  {
    name: 'volume.mute',
    test: /\b(mute|unmute|silence)\b(?:\s+(?:the\s+)?(?:volume|sound|audio))?\s*$/i,
    run: async (m) => setMute(!/^un/i.test(m[1])),
  },
  {
    name: 'brightness.set',
    test: /\b(?:(?:set|change|make|put|turn)\s+(?:the\s+)?brightness\s*(?:level\s*)?(?:to|at|=)?\s*(\d{1,3})\s*(?:%|percent)?|brightness\s*(?:to\s*)?(\d{1,3})\s*(?:%|percent)?)\b/i,
    run: async (m) => {
      const val = Number(m[1] || m[2]);
      const res = await setBrightness(val);
      return res.message;
    },
  },
  {
    name: 'brightness.relative',
    test: /\b(increase|decrease|raise|lower|turn\s+up|turn\s+down)\s+(?:the\s+)?brightness(?:\s+(?:by\s+)?(\d{1,3})\s*(?:%|percent)?)?\b/i,
    run: async (m) => {
      const up = /increase|raise|up/i.test(m[1]);
      const step = m[2] ? Number(m[2]) : 15;
      const cur = await getDisplayInfo();
      const target = up ? cur.brightness + step : cur.brightness - step;
      const res = await setBrightness(target);
      return res.message;
    },
  },
  {
    name: 'brightness.get',
    test: /\b(?:what(?:'s| is)?\s+(?:the\s+)?brightness|check\s+(?:the\s+)?brightness)\b/i,
    run: async () => {
      const cur = await getDisplayInfo();
      return `Screen brightness is at ${cur.brightness}%.`;
    },
  },
  {
    name: 'battery.status',
    test: /\b(?:what(?:'s| is)?\s+(?:my\s+|the\s+)?battery(?:\s+(?:percentage|level|status|health))?|how\s+much\s+battery\s+(?:do\s+i\s+have|is\s+left)|is\s+(?:my\s+|the\s+)?(?:laptop|battery)\s+charging)\b/i,
    run: async () => {
      const b = await getBatteryInfo();
      if (!b.present) return 'Your computer is running on direct AC power (no battery detected).';
      const remaining = b.estimatedMinutesRemaining ? ` (${Math.round(b.estimatedMinutesRemaining / 60)}h ${b.estimatedMinutesRemaining % 60}m remaining)` : '';
      return `Battery is at ${b.percent}% — ${b.status}${remaining}.`;
    },
  },
  {
    name: 'settings.open',
    test: /\bopen\s+(?:the\s+)?(battery|powersleep|wifi|network|bluetooth|display|brightness|sound|volume|storage|apps|windowsupdate|notifications|troubleshoot|nightlight)\s+settings\b/i,
    run: async (m) => {
      const key = m[1].toLowerCase();
      const res = await openWindowsSetting(key);
      return res.message;
    },
  },
  {
    name: 'storage.clean',
    test: /\b(?:empty\s+(?:the\s+)?recycle\s*bin|clean\s+(?:up\s+)?(?:temporary|temp)\s+(?:files|cache)|clean\s+(?:up\s+)?(?:my\s+)?storage)\b/i,
    run: async () => {
      const res = await cleanStorage();
      return res.message;
    },
  },
  {
    name: 'network.flushDns',
    test: /\b(?:flush\s+dns|clear\s+dns(?:\s+cache)?)\b/i,
    run: async () => {
      const res = await flushDns();
      return res.message;
    },
  },
  {
    /* "Put my laptop to sleep", "keep my laptop to sleep", "sleep the
       computer", "send it to sleep". Said with a device in it, so "I want to
       sleep" stays a sentence about the user. A few seconds' grace lets the
       reply be heard first. */
    name: 'system.sleep',
    test: /^\s*(?:please\s+|can you\s+|could you\s+)?(?:(?:put|keep|send|make|set|take)\s+(?:my\s+|the\s+|this\s+)?(?:laptop|computer|pc|system|machine|it)\s+(?:to|in(?:to)?|on)\s+sleep(?:\s+mode)?|sleep\s+(?:my\s+|the\s+|this\s+)?(?:laptop|computer|pc|system|machine)|(?:my\s+|the\s+)?(?:laptop|computer|pc|system)\s+(?:to\s+)?sleep)(?:\s+(?:now|please))?\s*[.!]?\s*$/i,
    run: async () => {
      await performPower({ operation: 'sleep', delaySeconds: 3 });
      return 'Putting your laptop to sleep, boss. Good night!';
    },
  },
  {
    name: 'system.hibernate',
    test: /^\s*(?:please\s+)?(?:hibernate\s+(?:my\s+|the\s+|this\s+)?(?:laptop|computer|pc|system|machine)?|(?:put|send)\s+(?:my\s+|the\s+)?(?:laptop|computer|pc|system|it)\s+(?:to|into)\s+hibernat(?:e|ion))\s*[.!]?\s*$/i,
    run: async () => {
      await performPower({ operation: 'hibernate', delaySeconds: 3 });
      return 'Hibernating your laptop, boss.';
    },
  },
  {
    name: 'system.lock',
    /* "Lock my laptop", "lock the screen", "lock it", "lock my PC now". */
    test: /^\s*(?:please\s+|can you\s+|could you\s+)?lock\s+(?:up\s+)?(?:my\s+|the\s+|this\s+)?(?:screen|computer|pc|laptop|system|machine|device|it|windows)?(?:\s+(?:now|please))?\s*[.!]?\s*$/i,
    run: async () => {
      if (IS_WIN) await run('rundll32.exe', ['user32.dll,LockWorkStation'], { timeout: 10_000 });
      else if (IS_MAC) await run('pmset', ['displaysleepnow'], { timeout: 10_000 });
      else await run('loginctl', ['lock-session'], { timeout: 10_000 });
      return 'Locked, boss.';
    },
  },
  {
    name: 'system.time',
    test: /^\s*(?:what(?:'s| is)?\s+(?:the\s+)?time|what time is it)\s*\??\s*$/i,
    run: async () =>
      `It's ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`,
  },
  {
    name: 'file.open',
    test: /^\s*(?:please\s+)?open\s+(?:the\s+file\s+|file\s+|document\s+)?(["']?[\w\-. ]+\.[a-zA-Z0-9]{2,4}["']?)\s*$/i,
    run: async (m) => {
      const dummyCtx = { progress: () => {}, signal: new AbortController().signal };
      const raw = await openFileOrPath(m[1], dummyCtx);
      const res = JSON.parse(raw);
      if (res.success) return res.message || `Opened ${res.opened}.`;
      if (res.ambiguous) return `${res.message}\n` + (res.choices || []).join('\n');
      return res.error || `Could not open ${m[1]}.`;
    },
  },
  {
    name: 'app.switch',
    test: /^\s*(?:please\s+|hey\s+|ok(?:ay)?\s+)?(?:switch\s+to|focus|bring\s+up)\s+(?:the\s+)?([a-z0-9\s]+?)(?:\s+(?:app|window))?\s*[.!]?$/i,
    run: async (m) => {
      const target = m[1].trim();
      const res = await focusApp(target);
      return res.success
        ? `Switched to ${res.title || res.app || target}.`
        : `Could not find an open window for "${target}".`;
    },
  },
  {
    /* "Can you minimise the current window?" — the window the user is looking
       at, which is never Sakhi's own overlay or app. Instant, no model. */
    name: 'window.state',
    test: /^\s*(?:(?:yeah|yes|ok(?:ay)?|so|hey|please|sakhi|now|just|can\s+you|could\s+you|would\s+you|will\s+you)[\s,.]+)*(minimi[sz]e|maximi[sz]e|restore|close)\s+(?:this|the|my|that)?\s*(?:current\s+|active\s+|open\s+|front\s+)?(window|app|application|tab)?\s*(?:for\s+me|please|now)?\s*[.!?]*$/i,
    run: async (m) => {
      const verb = m[1].toLowerCase().replace('ise', 'ize');
      if (!m[2] && verb !== 'minimize' && verb !== 'maximize') throw new Error('FALLTHROUGH');
      const cmd = verb === 'minimize' ? 6 : verb === 'maximize' ? 3 : verb === 'restore' ? 9 : -1;
      const script = `
Add-Type @"
using System; using System.Text; using System.Diagnostics; using System.Runtime.InteropServices;
public class SkWin {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint c);
  [DllImport("user32.dll")] static extern IntPtr GetTopWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  static bool Mine(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); try { var n = Process.GetProcessById((int)p).ProcessName.ToLower(); return n == "electron" || n == "sakhi"; } catch { return true; } }
  static bool Real(IntPtr h) { var b = new StringBuilder(256); return IsWindowVisible(h) && !IsIconic(h) && GetWindowText(h, b, 256) > 0 && (GetWindowLong(h, -20) & 0x80) == 0; }
  public static string Act(int cmd) {
    IntPtr h = GetForegroundWindow();
    if (h == IntPtr.Zero || Mine(h) || !Real(h)) {
      for (h = GetTopWindow(IntPtr.Zero); h != IntPtr.Zero; h = GetWindow(h, 2)) if (Real(h) && !Mine(h)) break;
    }
    if (h == IntPtr.Zero) return "";
    var t = new StringBuilder(256); GetWindowText(h, t, 256);
    if (cmd < 0) PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero); else ShowWindow(h, cmd);
    return t.ToString();
  }
}
"@
[SkWin]::Act(${cmd})`;
      const { stdout } = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 12_000 });
      const title = stdout.trim().split(/\r?\n/).pop() ?? '';
      if (!title) return 'There is no window open to do that to.';
      const done = verb === 'minimize' ? 'Minimized' : verb === 'maximize' ? 'Maximized' : verb === 'restore' ? 'Restored' : 'Closed';
      return `${done} ${title.length > 60 ? title.slice(0, 57) + '…' : title}.`;
    },
  },
  {
    name: 'app.close',
    test: /^\s*(?:please\s+|hey\s+|ok(?:ay)?\s+)?(?:close|quit|exit)\s+(?:the\s+)?([a-z0-9\s]+?)(?:\s+(?:app|window))?\s*[.!]?$/i,
    run: async (m) => {
      const target = m[1].trim();
      if (/^(down|here|there|this|that|it|tab)$/i.test(target)) throw new Error('FALLTHROUGH');
      const res = await closeApp(target);
      return res.message;
    },
  },
  {
    name: 'screen.inspect',
    /* Only "which windows are open". Reading the screen — "what's on my
       screen", "read the screen" — needs eyes, not window titles, and goes
       to the router's read_screen route instead. */
    test: /^\s*(?:please\s+|hey\s+|ok(?:ay)?\s+)?what\s+(?:apps?|applications?|windows?|programs?)\s+(?:are\s+)?(?:open|running)(?:\s+(?:right\s+)?now)?\s*\??\s*$/i,
    run: async () => {
      const s = await inspectScreen();
      if (s.activeWindow) {
        return `You are currently looking at "${s.activeWindow.title}" (${s.activeWindow.process}). There are ${s.openWindows.length} application window(s) open on your desktop.`;
      }
      return `There are ${s.openWindows.length} open application window(s) on your desktop.`;
    },
  },
];

/**
 * Tries to answer without a model.
 *
 * Returns null when nothing matched, which is the normal case — the caller
 * then proceeds to the agents exactly as before.
 */
/**
 * Phrasings that describe an action rather than requesting it.
 *
 * "Write me a script that sets the volume to 50" matched the volume rule and
 * would have changed the volume instead of writing anything — the object of
 * the sentence is a script, not the speaker's audio. Anything framed as
 * write / explain / show / how-do-I belongs to the agents.
 */
const NOT_A_COMMAND =
  /\b(write|create|generate|make me|show me|explain|describe|how (?:do|would|can) (?:i|you)|what does|example|script|code|function|snippet|tutorial|why is|debug|fix)\b/i;

/** The part of a request these commands need: where it came from, and how to stop it. */
export interface LocalIntentTurn {
  /** The request handle's id, so the turn's security ledger counts these too. */
  id?: string;
  channel?: string;
  conversationId?: string;
  signal?: AbortSignal;
  emit?: (type: any, payload: any) => void;
  /** The request's trusted context: an on-device command is judged for whoever asked. */
  security?: import('../trust/context.js').RequestContext;
}

/**
 * Matches an exact on-device command and runs it — through the security
 * gateway, like everything else that touches the machine.
 *
 * These rules skip the model, not the gate. A shortcut that put the computer
 * to sleep for whoever sent the sentence would be a way round every device
 * permission and every scheduled-task limit, so each rule is a catalogued
 * operation (gateway/catalog.ts, `local`) judged for the principal the turn
 * belongs to.
 */
export async function tryLocalIntent(message: string, turn: LocalIntentTurn = {}): Promise<LocalIntentResult | null> {
  const text = message.trim();
  /* Long input is prose, not a command, however many keywords it contains. */
  if (!text || text.length > 120) return null;
  if (NOT_A_COMMAND.test(text)) return null;

  const gate = <T>(operation: string, args: Record<string, unknown>, work: () => Promise<T>) =>
    guarded({
      tool: 'local', args: { action: operation, ...args }, origin: 'local-intent',
      channel: turn.channel, conversationId: turn.conversationId, emit: turn.emit,
      signal: turn.signal ?? new AbortController().signal, title: 'On-device command',
      context: turn.security, correlationId: turn.id,
    }, work);

  /* "Continue the video", "pause the music", "next song", "skip ahead 10
     seconds": the player that is actually playing, chosen by what was said. */
  const tr = parseTransport(text);
  if (tr) {
    try {
      const r = await gate('media.transport', { command: tr.op }, () => transport(tr));
      return { text: r.message, intent: `media.${tr.op}` };
    } catch (e) {
      if (e instanceof GatewayDenied) return { text: e.message, intent: `media.${tr.op}` };
      throw e;
    }
  }

  for (const rule of RULES) {
    const m = text.match(rule.test);
    if (!m) continue;
    try {
      const args = rule.name === 'file.open' ? { target: String(m[1] ?? '').replace(/^["']|["']$/g, '') } : {};
      return { text: await gate(rule.name, args, () => rule.run(m)), intent: rule.name };
    } catch (e) {
      /* Refused by the gateway: said in the gateway's words, and nothing ran. */
      if (e instanceof GatewayDenied) return { text: e.message, intent: rule.name };
      if ((e as Error).message === 'FALLTHROUGH') return null;
      /* The machine refused. Say so rather than silently falling through to a
         model that will cheerfully claim it worked. */
      return {
        text: `I couldn't do that on this machine: ${(e as Error).message}`,
        intent: rule.name,
      };
    }
  }
  return null;
}

export const _internals = { RULES, getVolume, setVolume };
