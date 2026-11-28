// src/widget/sys-state.js — Single source of truth for Volume & Brightness (Prompt v4 Section 5)

export const sysState = {
  volume: {
    value: 72,
    muted: false,
    source: 'system', // 'system' | 'user'
    pendingSeq: 0,
    lastUserTs: 0
  },
  brightness: {
    value: 86,
    source: 'system',
    pendingSeq: 0,
    lastUserTs: 0
  }
};

const volumeSubscribers = new Set();
const brightnessSubscribers = new Set();
const hudTriggerSubscribers = new Set();

let volumeThrottleTimer = null;
let trailingVolumeSend = null;
let volumeReconcileTimer = null;

let brightnessThrottleTimer = null;
let trailingBrightnessSend = null;
let brightnessReconcileTimer = null;

export function subscribeVolume(cb) {
  volumeSubscribers.add(cb);
  cb({ ...sysState.volume });
  return () => volumeSubscribers.delete(cb);
}

export function subscribeBrightness(cb) {
  brightnessSubscribers.add(cb);
  cb({ ...sysState.brightness });
  return () => brightnessSubscribers.delete(cb);
}

export function onSystemHudTrigger(cb) {
  hudTriggerSubscribers.add(cb);
  return () => hudTriggerSubscribers.delete(cb);
}

function notifyVolume() {
  const data = { ...sysState.volume };
  for (const cb of volumeSubscribers) {
    try { cb(data); } catch (e) { console.error('[sysState] volume listener error:', e); }
  }
}

function notifyBrightness() {
  const data = { ...sysState.brightness };
  for (const cb of brightnessSubscribers) {
    try { cb(data); } catch (e) { console.error('[sysState] brightness listener error:', e); }
  }
}

function notifyHudTrigger(type, value, extra = {}) {
  for (const cb of hudTriggerSubscribers) {
    try { cb({ type, value, ...extra }); } catch (e) { console.error('[sysState] hud listener error:', e); }
  }
}

/**
 * Optimistic User Volume Update (0ms latency)
 * Throttles IPC sends to at most 20/s (50ms) with monotonic seq and trailing send.
 * 300ms echo suppression + 400ms reconciliation.
 */
export function setUserVolume(val, muted = null) {
  const clamped = Math.max(0, Math.min(100, Math.round(val)));
  sysState.volume.value = clamped;
  if (muted !== null) sysState.volume.muted = Boolean(muted);
  sysState.volume.source = 'user';
  sysState.volume.lastUserTs = performance.now();
  sysState.volume.pendingSeq++;

  notifyVolume();

  // Send IPC throttled
  const seq = sysState.volume.pendingSeq;
  trailingVolumeSend = { val: clamped, muted: sysState.volume.muted, seq };

  if (!volumeThrottleTimer) {
    sendVolumeIpc(trailingVolumeSend);
    trailingVolumeSend = null;
    volumeThrottleTimer = setTimeout(() => {
      volumeThrottleTimer = null;
      if (trailingVolumeSend) {
        sendVolumeIpc(trailingVolumeSend);
        trailingVolumeSend = null;
      }
    }, 50);
  }

  // Schedule reconciliation after 400ms idle
  clearTimeout(volumeReconcileTimer);
  volumeReconcileTimer = setTimeout(async () => {
    try {
      if (window.sakhi?.sys?.volume?.get) {
        const sysVal = await window.sakhi.sys.volume.get();
        if (typeof sysVal === 'number' && Math.abs(sysVal - sysState.volume.value) > 2) {
          sysState.volume.value = Math.max(0, Math.min(100, Math.round(sysVal)));
          notifyVolume();
        }
      }
    } catch {}
  }, 400);
}

function sendVolumeIpc(req) {
  if (window.sakhi?.sys?.volume?.set) {
    window.sakhi.sys.volume.set(req.val);
  } else if (window.sakhi?.sys?.setVolume) {
    window.sakhi.sys.setVolume(req.val);
  }
}

/**
 * Optimistic User Brightness Update (0ms latency)
 */
export function setUserBrightness(val) {
  const clamped = Math.max(0, Math.min(100, Math.round(val)));
  sysState.brightness.value = clamped;
  sysState.brightness.source = 'user';
  sysState.brightness.lastUserTs = performance.now();
  sysState.brightness.pendingSeq++;

  notifyBrightness();

  const seq = sysState.brightness.pendingSeq;
  trailingBrightnessSend = { val: clamped, seq };

  if (!brightnessThrottleTimer) {
    sendBrightnessIpc(trailingBrightnessSend);
    trailingBrightnessSend = null;
    brightnessThrottleTimer = setTimeout(() => {
      brightnessThrottleTimer = null;
      if (trailingBrightnessSend) {
        sendBrightnessIpc(trailingBrightnessSend);
        trailingBrightnessSend = null;
      }
    }, 50);
  }

  clearTimeout(brightnessReconcileTimer);
  brightnessReconcileTimer = setTimeout(async () => {
    try {
      if (window.sakhi?.sys?.brightness?.get) {
        const sysVal = await window.sakhi.sys.brightness.get();
        if (typeof sysVal === 'number' && Math.abs(sysVal - sysState.brightness.value) > 2) {
          sysState.brightness.value = Math.max(0, Math.min(100, Math.round(sysVal)));
          notifyBrightness();
        }
      }
    } catch {}
  }, 400);
}

function sendBrightnessIpc(req) {
  if (window.sakhi?.sys?.brightness?.set) {
    window.sakhi.sys.brightness.set(req.val);
  } else if (window.sakhi?.sys?.setBrightness) {
    window.sakhi.sys.setBrightness(req.val);
  }
}

/**
 * Handle incoming System Volume Broadcast
 */
export function handleIncomingSystemVolume(payload) {
  const val = typeof payload === 'number' ? payload : payload?.value;
  const muted = typeof payload === 'object' && payload !== null && 'muted' in payload ? payload.muted : undefined;

  // 60ms Echo Suppression (prevents dropping rapid keyboard or slider changes)
  if (performance.now() - sysState.volume.lastUserTs < 60) {
    return;
  }

  const prevVal = sysState.volume.value;
  const prevMuted = sysState.volume.muted;

  if (typeof val === 'number') {
    sysState.volume.value = Math.max(0, Math.min(100, Math.round(val)));
  }
  if (muted !== undefined) {
    sysState.volume.muted = Boolean(muted);
  }
  sysState.volume.source = 'system';

  notifyVolume();

  if (Math.abs(sysState.volume.value - prevVal) >= 1 || sysState.volume.muted !== prevMuted) {
    notifyHudTrigger('volume', sysState.volume.value, { muted: sysState.volume.muted });
  }
}

/**
 * Handle incoming System Brightness Broadcast
 */
export function handleIncomingSystemBrightness(val) {
  const num = typeof val === 'number' ? val : val?.value;
  if (typeof num !== 'number') return;

  // 60ms Echo Suppression
  if (performance.now() - sysState.brightness.lastUserTs < 60) {
    return;
  }

  const prev = sysState.brightness.value;
  sysState.brightness.value = Math.max(0, Math.min(100, Math.round(num)));
  sysState.brightness.source = 'system';

  notifyBrightness();

  if (Math.abs(sysState.brightness.value - prev) >= 1) {
    notifyHudTrigger('brightness', sysState.brightness.value);
  }
}

/**
 * Initialize listeners with window.sakhi and mock-bridge
 */
export function initSysStateSync() {
  if (typeof window === 'undefined') return;

  // Volume listeners
  if (window.sakhi?.sys?.volume?.onChange) {
    window.sakhi.sys.volume.onChange(handleIncomingSystemVolume);
  } else if (window.sakhi?.sys?.onVolumeChange) {
    window.sakhi.sys.onVolumeChange(handleIncomingSystemVolume);
  }

  // Brightness listeners
  if (window.sakhi?.sys?.brightness?.onChange) {
    window.sakhi.sys.brightness.onChange(handleIncomingSystemBrightness);
  } else if (window.sakhi?.sys?.onBrightnessChange) {
    window.sakhi.sys.onBrightnessChange(handleIncomingSystemBrightness);
  }

  // Initial fetch
  try {
    if (window.sakhi?.sys?.volume?.get) {
      window.sakhi.sys.volume.get().then(v => {
        if (typeof v === 'number') {
          sysState.volume.value = Math.max(0, Math.min(100, Math.round(v)));
          notifyVolume();
        }
      }).catch(() => {});
    }
    if (window.sakhi?.sys?.brightness?.get) {
      window.sakhi.sys.brightness.get().then(b => {
        if (typeof b === 'number') {
          sysState.brightness.value = Math.max(0, Math.min(100, Math.round(b)));
          notifyBrightness();
        }
      }).catch(() => {});
    }
  } catch {}
}
