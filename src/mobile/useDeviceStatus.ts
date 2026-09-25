import { useCallback, useEffect, useRef, useState } from 'react';
import { connect, type PowerOperation, type PowerState, type SystemStatus } from '../connect/api';

/**
 * What the desktop is doing, and — when it stops answering — what it is
 * probably doing instead.
 *
 * The second half is the whole reason this file exists.
 *
 * Sakhi has no cloud relay: the desktop is what serves this app. So the moment
 * the user taps Shut down and it works, this phone loses the only thing that
 * could tell it what happened. A naive client shows "Offline", which is true
 * and useless — it is the same word it would show for a dropped wifi, a closed
 * laptop lid, or a backend that crashed.
 *
 * So the phone remembers. When a power action succeeds it records what the
 * desktop was asked to become and when. If the connection then drops within a
 * plausible window, that memory names the state: POWERED OFF, you asked for it
 * at 14:52. Outside the window, or with no memory, it says OFFLINE and does
 * not pretend to know why.
 */

const MEMORY_KEY = 'sakhi.device.powerIntent';

/**
 * How long a recorded intent is allowed to explain a disconnection.
 *
 * Three minutes. Long enough to cover a slow Windows shutdown with a dialog
 * asking about unsaved work; short enough that an intent recorded this morning
 * cannot explain a wifi drop this afternoon. Beyond it the phone stops
 * claiming to know, which is the correct thing to do with stale evidence.
 */
const INTENT_TTL_MS = 3 * 60_000;

interface Intent {
  state: PowerState;
  operation: PowerOperation;
  at: string;
}

function readIntent(): Intent | null {
  try {
    const raw = localStorage.getItem(MEMORY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Intent;
    return parsed?.state && parsed?.at ? parsed : null;
  } catch {
    return null;
  }
}

/** Called by the UI the moment a power action completes. */
export function rememberPowerIntent(operation: PowerOperation, state: PowerState) {
  try {
    localStorage.setItem(MEMORY_KEY, JSON.stringify({ operation, state, at: new Date().toISOString() }));
  } catch {
    /* Private browsing. The status degrades to plain "Offline", which is the
       honest fallback rather than a broken one. */
  }
}

export function forgetPowerIntent() {
  try { localStorage.removeItem(MEMORY_KEY); } catch { /* nothing to do */ }
}

export interface DeviceStatus {
  status: SystemStatus | null;
  /** The state to render. Observed while reachable, inferred while not. */
  state: PowerState;
  /** Present only when the state was inferred rather than observed. */
  inferredFrom: Intent | null;
  reachable: boolean;
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

/**
 * Polls, rather than riding the device stream.
 *
 * The stream carries workspace changes and action transitions — things that
 * happen. CPU load is not an event; pushing it would mean the desktop
 * broadcasting a reading every second to every device whether or not anyone
 * has the panel open. The phone asks while it is looking, and stops when it
 * is not, which is also what makes it cheap on mobile data.
 */
export function useDeviceStatus(enabled: boolean, intervalMs = 5000): DeviceStatus {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [reachable, setReachable] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [intent, setIntent] = useState<Intent | null>(readIntent);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await connect.system();
      setStatus(next);
      setReachable(true);
      setError(null);
      /* Reachable means it is running, whatever we thought. Clearing here and
         not on a timer is what stops a stale "powered off" surviving the
         machine being switched back on. */
      forgetPowerIntent();
      setIntent(null);
    } catch (e) {
      setReachable(false);
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;

    let stopped = false;
    const tick = async () => {
      await load();
      if (!stopped) timer.current = setTimeout(tick, intervalMs);
    };
    void tick();

    /* A backgrounded phone should not keep polling a desktop nobody is
       looking at, and should be current the instant it comes back. */
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      stopped = true;
      if (timer.current) clearTimeout(timer.current);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, intervalMs, load]);

  const fresh =
    intent && Date.now() - new Date(intent.at).getTime() < INTENT_TTL_MS ? intent : null;

  const state: PowerState = reachable
    ? status?.power?.state ?? 'online'
    : fresh
      ? fresh.state
      : 'offline';

  return {
    status,
    state,
    inferredFrom: reachable ? null : fresh,
    reachable,
    loading,
    error,
    refresh: () => { void load(); },
  };
}

/* ─── PRESENTATION HELPERS ────────────────────────────────────────── */

export const STATE_LABEL: Record<PowerState, string> = {
  online: 'ONLINE',
  locked: 'LOCKED',
  sleeping: 'SLEEPING',
  hibernating: 'HIBERNATING',
  shutting_down: 'SHUTTING DOWN',
  restarting: 'RESTARTING',
  powered_off: 'POWERED OFF',
  waking: 'WAKING',
  booting: 'BOOTING',
  offline: 'OFFLINE',
  unknown: 'UNKNOWN',
};

/**
 * What the user should understand from a state, in one sentence.
 *
 * Every one of these says what is NOT possible right now, because that is the
 * question a person has when they open this screen and the buttons are grey.
 */
export function stateExplanation(state: PowerState, inferred: Intent | null): string | null {
  const when = inferred ? ` You asked for this at ${clock(inferred.at)}.` : '';
  switch (state) {
    case 'online':
      return null;
    case 'sleeping':
      return `Your computer is asleep, so it cannot run anything until it wakes.${when}`;
    case 'hibernating':
      return `Your computer is hibernating. Everything is saved and will come back when it starts.${when}`;
    case 'powered_off':
      return `Your computer is off, so Sakhi is not running on it.${when}`;
    case 'restarting':
      return `Your computer is restarting. It should come back in a moment.${when}`;
    case 'shutting_down':
      return `Your computer is shutting down.${when}`;
    case 'locked':
      return 'Your computer is locked. It is running, but it needs its password before anything can be typed into it.';
    case 'offline':
      return 'Sakhi cannot reach your computer. It may be asleep, off, or on a different network — there is no way to tell from here.';
    default:
      return null;
  }
}

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 GB';
  const gb = bytes / 1024 ** 3;
  if (gb >= 1000) return `${(gb / 1024).toFixed(1)} TB`;
  return gb >= 10 ? `${Math.round(gb)} GB` : `${gb.toFixed(1)} GB`;
}

export function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}
