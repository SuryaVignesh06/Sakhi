import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ToolContext } from './registry.js';
import { controlSpotify } from './desktopControl.js';

const execFileAsync = promisify(execFile);

/**
 * Media transport control — pause, skip, volume.
 *
 * This sends media keys or directly targets player applications like Spotify,
 * VLC, or the web browser.
 */

export type MediaAction =
  | 'play_pause' | 'pause' | 'play' | 'next' | 'previous'
  | 'stop' | 'volume_up' | 'volume_down' | 'mute';

export interface MediaArgs {
  action: MediaAction;
  /** Optional target app, e.g. "spotify". */
  app?: string;
  /** For volume_up / volume_down: how many steps. Each step is ~2%. */
  steps?: number;
}

/**
 * Windows virtual-key codes for the media keys.
 *
 * There is no separate "pause" and "play" key — the hardware sends one toggle,
 * so both map to it. Saying "pause" while something is already paused will
 * therefore start it; that is what the keyboard button does too, and pretending
 * otherwise would need us to know the player's state, which we cannot.
 */
const VK: Record<MediaAction, number> = {
  play_pause: 0xb3,
  pause: 0xb3,
  play: 0xb3,
  stop: 0xb2,
  next: 0xb0,
  previous: 0xb1,
  volume_up: 0xaf,
  volume_down: 0xae,
  mute: 0xad,
};

/** Names the platform's own tooling understands, for macOS and Linux. */
const MAC_KEY: Partial<Record<MediaAction, number>> = {
  play_pause: 16, pause: 16, play: 16, next: 17, previous: 18,
};

async function sendWindows(action: MediaAction, steps: number): Promise<void> {
  const vk = VK[action];
  /* keybd_event is the ancient API, and it is the right one here: it posts to
     the foreground input queue the way real hardware does, so applications
     that only listen for genuine media keys still respond. */
  const script =
    '$sig = @"\n' +
    '[DllImport("user32.dll")]\n' +
    'public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, System.UIntPtr dwExtraInfo);\n' +
    '"@\n' +
    '$k = Add-Type -MemberDefinition $sig -Name MediaKeys -Namespace Sakhi -PassThru\n' +
    `for ($i = 0; $i -lt ${steps}; $i++) {\n` +
    `  $k::keybd_event(${vk}, 0, 0, [System.UIntPtr]::Zero)\n` +
    `  $k::keybd_event(${vk}, 0, 2, [System.UIntPtr]::Zero)\n` +
    '  Start-Sleep -Milliseconds 30\n' +
    '}';

  await execFileAsync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    timeout: 8000,
    windowsHide: true,
  });
}

async function sendMac(action: MediaAction, steps: number): Promise<void> {
  const code = MAC_KEY[action];
  if (code !== undefined) {
    await execFileAsync('osascript', [
      '-e', `tell application "System Events" to key code ${code}`,
    ], { timeout: 8000 });
    return;
  }
  const delta = action === 'volume_down' ? -steps : steps;
  const script =
    action === 'mute'
      ? 'set volume output muted (not (output muted of (get volume settings)))'
      : `set volume output volume (output volume of (get volume settings) + ${delta * 6})`;
  await execFileAsync('osascript', ['-e', script], { timeout: 8000 });
}

async function sendLinux(action: MediaAction, steps: number): Promise<void> {
  /* playerctl speaks MPRIS, which every modern Linux player implements. */
  const map: Partial<Record<MediaAction, string>> = {
    play_pause: 'play-pause', pause: 'pause', play: 'play',
    next: 'next', previous: 'previous', stop: 'stop',
  };
  const verb = map[action];
  if (verb) {
    await execFileAsync('playerctl', [verb], { timeout: 8000 });
    return;
  }
  const arg =
    action === 'mute' ? 'toggle'
    : action === 'volume_up' ? `${2 * steps}%+`
    : `${2 * steps}%-`;
  await execFileAsync('pactl', ['set-sink-volume', '@DEFAULT_SINK@', arg], { timeout: 8000 });
}

const SPOKEN: Record<MediaAction, string> = {
  play_pause: 'Toggled playback',
  pause: 'Paused',
  play: 'Resumed playback',
  stop: 'Stopped playback',
  next: 'Skipped to the next track',
  previous: 'Went back to the previous track',
  volume_up: 'Turned the volume up',
  volume_down: 'Turned the volume down',
  mute: 'Toggled mute',
};

export async function runMedia(args: MediaArgs, ctx: ToolContext): Promise<string> {
  const action = args.action;
  if (!action || !(action in VK)) {
    return JSON.stringify({
      success: false,
      error: `Unknown media action "${action}".`,
      actions: Object.keys(VK),
    });
  }

  const steps = Math.min(10, Math.max(1, Math.round(args.steps ?? 1)));
  ctx.progress?.(40, SPOKEN[action] + '…');

  if (args.app?.toLowerCase() === 'spotify') {
    const sRes = await controlSpotify(action as any);
    if (sRes.success) {
      ctx.progress?.(100, 'Done.');
      return JSON.stringify({ success: true, action, message: sRes.message });
    }
  }

  try {
    if (process.platform === 'win32') {
      // First try Spotify directly if it's playback action
      if (['play', 'pause', 'play_pause', 'next', 'previous'].includes(action)) {
        const sRes = await controlSpotify(action as any);
        if (sRes.success) {
          ctx.progress?.(100, 'Done.');
          return JSON.stringify({ success: true, action, message: sRes.message });
        }
      }
      await sendWindows(action, steps);
    }
    else if (process.platform === 'darwin') await sendMac(action, steps);
    else await sendLinux(action, steps);

    ctx.progress?.(100, 'Done.');
    return JSON.stringify({ success: true, action, message: SPOKEN[action] + '.' });
  } catch (e) {
    const msg = (e as Error).message;
    return JSON.stringify({
      success: false,
      action,
      error:
        process.platform === 'linux' && /ENOENT/.test(msg)
          ? 'Media control on Linux needs `playerctl` (and `pactl` for volume) installed.'
          : msg,
    });
  }
}

export const MEDIA_SCHEMA = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: Object.keys(VK),
      description:
        'play_pause toggles whatever is currently playing anywhere on the computer — ' +
        'use it for "pause the video", "pause the music", "resume". next/previous skip ' +
        'tracks. volume_up/volume_down/mute control system volume.',
    },
    steps: {
      type: 'number',
      description: 'For volume_up/volume_down: how many steps, 1-10. Defaults to 1.',
    },
  },
  required: ['action'],
} as const;
