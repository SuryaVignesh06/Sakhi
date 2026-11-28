import { isLocked, onLock } from './session.js';
import { getProtection } from './protection.js';
import { logTrust } from './vault.js';
import * as media from '../remote/media.js';
import type { NowPlaying } from '../remote/media.js';

/**
 * When Sakhi locks, whatever is playing is paused — through Windows' own
 * media sessions (the same ones the volume flyout shows: YouTube in Chrome or
 * Edge, Spotify, a film), never by pressing keys at whatever has focus. The
 * pause is confirmed by reading the session again. Nothing resumes by itself
 * on unlock: the lock screen offers it, and the person chooses.
 *
 * Test runs never touch real playback: `SAKHI_MEDIA_CONTROL=off` (set by the
 * test isolation) makes it unavailable, and tests replace `lockMediaSystem`.
 */
export const lockMediaSystem = {
  available: (): boolean => process.env.SAKHI_MEDIA_CONTROL !== 'off' && media.available(),
  nowPlaying: (): Promise<NowPlaying> => media.nowPlaying(),
  control: (op: string, sessionId?: string): Promise<boolean> => media.control(op, sessionId),
};

export interface PausedMedia { app: string; sessionId?: string; at: number }
let paused: PausedMedia[] = [];
export const pausedByLock = (): PausedMedia[] => paused.map((p) => ({ ...p }));

const playing = (n: NowPlaying | null | undefined) => Boolean(n?.active && /playing/i.test(n.status ?? ''));

export async function pauseMediaForLock(): Promise<{ paused: boolean; app?: string; reason: string }> {
  if (!getProtection().media.pauseOnLock) return { paused: false, reason: 'off' };
  if (!lockMediaSystem.available()) return { paused: false, reason: 'unsupported' };
  let now: NowPlaying;
  try { now = await lockMediaSystem.nowPlaying(); } catch { return { paused: false, reason: 'unreadable' }; }
  if (!playing(now)) return { paused: false, reason: 'nothing-playing' };
  const app = String(now.app ?? 'media').slice(0, 60);
  let done = false;
  try { done = await lockMediaSystem.control('pause', now.sessionId); } catch { /* reported below */ }
  let after: NowPlaying | null = null;
  try { after = await lockMediaSystem.nowPlaying(); } catch { /* unknown */ }
  const confirmed = done && !(playing(after) && after?.sessionId === now.sessionId);
  if (confirmed) paused = [{ app, sessionId: now.sessionId, at: Date.now() }];
  logTrust({
    operation: confirmed ? 'media.paused' : 'media.pause-unconfirmed', args: { app },
    message: confirmed ? `Playback in ${app} was paused when Sakhi locked.` : `Playback in ${app} could not be confirmed paused. The lock is in place regardless.`,
  });
  return { paused: confirmed, app, reason: confirmed ? 'paused' : 'unconfirmed' };
}

/** Only on request, only once unlocked, only what the lock paused. */
export async function resumeMediaAfterUnlock(): Promise<boolean> {
  if (isLocked() || !paused.length) return false;
  const p = paused[0];
  paused = [];
  let ok = false;
  try { ok = await lockMediaSystem.control('play', p.sessionId); } catch { /* reported */ }
  logTrust({ operation: ok ? 'media.resumed' : 'media.resume-failed', args: { app: p.app }, message: ok ? `Playback in ${p.app} was resumed at your request.` : `Playback in ${p.app} could not be resumed.` });
  return ok;
}

export function forgetPausedMedia() { paused = []; }

onLock(() => { void pauseMediaForLock().catch(() => { /* the lock stands either way */ }); });
