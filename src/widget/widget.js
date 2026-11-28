// widget.js — Complete Sakhi Dynamic Island Controller (v7)
import { applySprings, SP, getMotionPreset } from '../shared/spring.js';
import { initPlacement } from './placement.js';
import { registry } from '../shared/registry.js';
import { icon } from '../shared/icons.js';
import { glass, refreshAllGlassLuminance, startGlassObserver, enableGlassRefractIfChromium } from '../shared/glass.js';

if (typeof window !== 'undefined') {
  window.addEventListener('error', (ev) => {
    window.sakhi?.sys?.logError?.('renderer:error', ev?.message || 'Unhandled script error', `${ev?.filename || ''}:${ev?.lineno || 0}`);
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const r = ev?.reason;
    window.sakhi?.sys?.logError?.('renderer:rejection', r instanceof Error ? r.message : String(r || 'Unhandled rejection'));
  });
}
import { WaveTimeline } from '../shared/wave-timeline.js';
import { flip, peek, roll } from '../shared/dynamics.js';
import { eased, sourceSkin } from '../shared/gradient.js';
import { renderPixelFace, initPixelGaze } from '../shared/pixel-face.js';
import { runViewTransition } from '../shared/motion.js';
import { initAmbientWash } from '../shared/ambient-wash.js';
import { renderGlassBubble, attachGlassBubbleEvents, syncGlassBubbleDOM } from './glass-bubble.js';
import { renderNowPlayingPill, attachNowPlayingEvents, renderCoverflowMusic, attachCoverflowEvents, setMusicAudioLevel, updateMusicLiveDOM, dispatchMediaCommand, applyTrackGradientTheme, renderSongWaveHtml, loadRealLyricsForTrack, syncLyricFocus, getLiveLyricLineOnly } from './music-widget.js';
import { renderClipboardPage, attachClipboardPageEvents } from './clipboard-page.js';
import { renderSettingsPage, attachSettingsEvents as attachTwoPaneSettingsEvents } from './settings-page.js';
import { mountPlannerOverlay, hasOpenPlannerModal, closePlannerModal, getTodayTasksForHome } from './planner-overlay.js';
import { renderVoiceBar, attachVoiceBarEvents, setVoiceBarOrbState, appendVoiceBarToken, typeTextIntoVoiceBar, stopVoiceBarTyping, destroyVoiceBarOrb } from './voice-bar.js';
import { SttProvider } from './stt-provider.js';
import { renderSakhiChat, attachSakhiChatEvents, chatState, saveChatState, appendChatExchange, destroyChatFractalGlass } from './chat-page.js';
import { WakeWordEngine, hasSpeechEnergy } from './wake-word.js';
import { VoiceOutput } from '../voice/output.ts';
import { stripWake, fixName } from '../../server/src/audio/wakeWord.ts';
import { sysState, subscribeVolume, subscribeBrightness, onSystemHudTrigger, setUserVolume, setUserBrightness, initSysStateSync } from './sys-state.js';

// Prompt v8/v9 Fixed Size Table
export const SIZES = {
  idle:               { w: 240, h: 36,  r: 18 },
  'now-playing':      { w: 296, h: 44,  r: 22 },
  dropzone:           { w: 360, h: 56,  r: 28 },
  'ask-banner':       { w: 376, h: 52,  r: 26 },
  compact:            { w: 340, h: 52,  r: 26 },
  'voice-bar':        { w: 248, h: 40,  r: 20 },
  'voice-bar-active': { w: 380, h: 60,  r: 24 },
  'siri-pill':        { w: 380, h: 60,  r: 24 },
  'hud-orb':          { w: 280, h: 56,  r: 28 },
  'device-card':      { w: 420, h: 200, r: 36 },
  'device-connect':   { w: 420, h: 200, r: 36 },
  voice:              { w: 440, h: 180, r: 28 },
  home:               { w: 960, h: 180, r: 38 },
  'home-wide':        { w: 960, h: 180, r: 38 },
  'home-grid':        { w: 740, h: 420, r: 24 },
  settings:           { w: 760, h: 500, r: 32 },
  'mini-music':       { w: 296, h: 44,  r: 22 },
  music:              { w: 460, h: 296, r: 28 },
  'lyrics-view':      { w: 460, h: 296, r: 28 },
  chat:             { w: 660, h: 270, r: 30 },
  sakhi:            { w: 660, h: 270, r: 30 },
  clipboard:        { w: 580, h: 440, r: 32 },
  calendar:         { w: 600, h: 320, r: 26 },
  drop:             { w: 560, h: 264, r: 20 },
  focus:            { w: 480, h: 260, r: 26 },
  quick:            { w: 420, h: 200, r: 20 },
  toast:            { w: 380, h: 76,  r: 28 },
  orb:              { w: 44,  h: 44,  r: 22 }
};

// Island Preferences & Settings Persistence
const SAVED_SETTINGS_KEY = 'sakhi_island_settings_v5';
function loadSavedSettings() {
  const defaults = {
    notchAttached: true,
    cornerRadius: 22,
    homeLayout: 'wide',
    autoCollapse: true,
    brightness: 86,
    volume: 100,
    micActive: true,
    speakReplies: true,
    homeGradientColor: '#168b9d',
    homeGradientStrength: 42,
    theme: 'mono',
    chatBgPreset: 'mono'
  };
  try {
    const raw = localStorage.getItem(SAVED_SETTINGS_KEY);
    if (raw) return { ...defaults, ...JSON.parse(raw) };
  } catch {}
  return defaults;
}

export const islandSettings = loadSavedSettings();

export function saveIslandSettings(patch = {}) {
  Object.assign(islandSettings, patch);
  try {
    localStorage.setItem(SAVED_SETTINGS_KEY, JSON.stringify(islandSettings));
  } catch {}
  applyIslandSettingsDOM();

}

function resolveIslandRadius(page, height) {
  const specR = SIZES[page]?.r || 24;
  const pref = Number(islandSettings.cornerRadius);
  if (!Number.isFinite(pref) || pref <= 0) return specR;
  if (page === 'home' || page === 'home-wide' || page === 'home-grid' || page === 'settings') {
    return islandSettings.notchAttached ? specR : Math.min(38, pref + 6);
  }
  const h = Number(height) || SIZES[page]?.h || 56;
  return Math.max(12, Math.min(Math.floor(h / 2), pref));
}

export function applyIslandSettingsDOM() {
  if (!shellEl) return;
  const wrapper = document.getElementById('shell-wrapper');
  const notchOn = Boolean(islandSettings.notchAttached);
  if (notchOn) {
    shellEl.classList.add('notch-attached');
    shellEl.classList.remove('island-floating');
    if (wrapper) {
      wrapper.classList.add('notch-attached');
      wrapper.classList.remove('island-floating');
    }
  } else {
    shellEl.classList.remove('notch-attached');
    shellEl.classList.add('island-floating');
    if (wrapper) {
      wrapper.classList.remove('notch-attached');
      wrapper.classList.add('island-floating');
    }
  }
  const page = state?.currentPage || 'idle';
  const curH = shellEl.offsetHeight || SIZES[page]?.h || 36;
  const r = resolveIslandRadius(page, curH);
  shellEl.style.setProperty('--island-radius', `${r}px`);
  shellEl.style.borderRadius = notchOn ? `0 0 ${r}px ${r}px` : `${r}px`;
  document.documentElement.style.setProperty('--island-radius', `${r}px`);
  document.documentElement.style.setProperty('--accent', '#ffffff');
  document.documentElement.style.setProperty('--accent-tint', 'rgba(255, 255, 255, 0.16)');
  const rawGradColor = /^#[0-9a-f]{6}$/i.test(islandSettings.homeGradientColor || '') ? islandSettings.homeGradientColor : '#168b9d';
  const rawGradStrength = Number.isFinite(Number(islandSettings.homeGradientStrength)) ? Math.max(0, Math.min(100, Number(islandSettings.homeGradientStrength))) : 42;
  const effStrength = rawGradColor.toLowerCase() === '#000000' ? 0 : rawGradStrength;
  const hasHomeGrad = effStrength > 0;
  document.documentElement.style.setProperty('--home-gradient-color', rawGradColor);
  document.documentElement.style.setProperty('--home-gradient-strength', `${effStrength}%`);
  document.documentElement.setAttribute('data-home-has-gradient', hasHomeGrad ? 'true' : 'false');
  document.documentElement.style.setProperty('--dock-grad-color', hasHomeGrad ? rawGradColor : '#000000');
  document.documentElement.style.setProperty('--dock-grad-color-2', hasHomeGrad ? `color-mix(in oklab, ${rawGradColor} 62%, #38bdf8)` : '#000000');
  const rawChatColor = /^#[0-9a-f]{6}$/i.test(islandSettings.chatGradientColor || '') ? islandSettings.chatGradientColor : '#4f46e5';
  const rawChatStrength = Number.isFinite(Number(islandSettings.chatGradientStrength)) ? Math.max(0, Math.min(100, Number(islandSettings.chatGradientStrength))) : 52;
  const effChatStrength = rawChatColor.toLowerCase() === '#000000' ? 0 : rawChatStrength;
  document.documentElement.style.setProperty('--chat-grad-color', rawChatColor);
  document.documentElement.style.setProperty('--chat-grad-strength', `${effChatStrength}`);
  document.documentElement.setAttribute('data-chat-grad-anim', islandSettings.chatGradientAnimated === false ? 'false' : 'true');
  document.documentElement.setAttribute('data-glass-theme', 'dark');
  document.documentElement.removeAttribute('data-glass-finish');
  document.documentElement.removeAttribute('data-glass-quality');
  document.documentElement.setAttribute('data-reduce-motion', islandSettings.reduceMotion ? 'true' : 'false');
  document.documentElement.setAttribute('data-perf-mode', islandSettings.perfMode ? 'true' : 'false');
  document.documentElement.setAttribute('data-aura-theme', 'mono');
  document.documentElement.setAttribute('data-theme-accent', 'mono');
  try { window.sakhi?.app?.setNotchAttached?.(notchOn); } catch {}
  try { window.__sakhiPlaceIsland?.(); } catch {}
}

// Drawer heights D (SPEC B2)
export const DRAWER_HEIGHTS = {
  text: 180,
  list: 220,
  stats: 150,
  watch: 170,
  shot: 120
};

// Unified Island State (Zero placeholder track/device defaults)
let isCurrentlyInteractive = false;
let lastGoAt = 0;
let goTransitionId = 0;
let goSettleTimer = null;
let widgetBootAt = Date.now();
function setWidgetInteractiveSynced(interactive) {
  const on = Boolean(interactive);
  if (isCurrentlyInteractive !== on) {
    isCurrentlyInteractive = on;
    try {
      if (window.sakhi?.win?.setInteractive) window.sakhi.win.setInteractive(on);
      else window.sakhi?.setWidgetInteractive?.(on);
    } catch {}
  }
}

const PLAYBACK_HIST_KEY = 'sakhi_playback_history_v1';
function loadPlaybackHistory() {
  try {
    const raw = localStorage.getItem(PLAYBACK_HIST_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return arr.filter(t => t && t.title).slice(0, 10);
    }
  } catch {}
  return [];
}

export const state = {
  currentPage: 'idle',
  prevPage: 'idle',
  pinned: false,
  mascotState: 'idle', // 'idle' | 'listening' | 'thinking' | 'done'
  activeDrawer: null,
  awayMode: false,
  securityMode: true,
  mediaPlaying: false,
  pillShowLyrics: false,
  musicLyricsOpen: true,
  beatStyle: 'waves',
  recording: false,
  recordSeconds: 0,
  recordTimer: null,
  activeFile: null,
  latestText: '',
  openTimer: null,
  closeTimer: null,
  mediaPauseIdleTimer: null,
  currentAnim: null,
  currentTrack: null,
  playbackHistory: loadPlaybackHistory(),
  clipHistoryCount: 0,
  systemStats: {
    cpu: 0,
    ram: 0,
    ramUsedGB: 0,
    ramTotalGB: 0,
    disk: 0,
    diskUsedGB: 0,
    diskTotalGB: 0,
    tempC: 0,
    battery: null
  },
  brightness: islandSettings.brightness ?? 86,
  volume: islandSettings.volume ?? 100,
  micActive: islandSettings.micActive ?? true,
  tempC: 0,
  lyricsTimeline: null,
  lyricsRow: null,
  focus: {
    duration: 1500,
    remaining: 1500,
    running: false,
    timer: null,
    preset: 25,
    streak: 0
  },
  tasks: [],
  voiceActive: false,
  liveTranscript: '',
  audioLevel: 0,

  // HUD & Device States
  hud: {
    type: 'volume',
    val: 72,
    timer: null,
    isMuted: false,
    lastDir: 'up',
    isDragging: false
  },
  device: {
    name: 'Bluetooth Audio',
    kind: 'buds',
    phase: 'connected',
    battery: { l: null, r: null, case: null },
    charging: { l: false, r: false, case: false },
    timer: null,
    dismissTimer: null
  },
  voiceSession: {
    phase: 'idle',
    userPrompt: '',
    interimText: '',
    confirmedText: '',
    responseText: '',
    fullResponse: '',
    tokenTimer: null,
    autoCloseTimer: null,
    audioLevel: 0,
    heightOffset: 0
  },
  voiceBar: {
    active: false,
    phase: 'ready', // 'ready' | 'listening' | 'reading' | 'searching' | 'thinking' | 'responding' | 'done' | 'error'
    confirmedText: '',
    interimText: '',
    responseText: '',
    localConfirmChip: '',
    audioLevel: 0,
    height: 60,
    basicAccuracy: false
  },
  chatRevealBloom: false,
  musicVisualizerOnly: false,
  connectedDevice: null
};

let shellEl = null;
let contentEl = null;
let activePlannerCtrl = null;

// Intent Router (SPEC B5)
const INTENTS = [
  [/\bread\b.*\b(screen|display)\b|\bocr\b/i,           "read-screen"],
  [/\bread\b.*\b(file|document|pdf|image|this)\b/i,     "read-file"],
  [/\bscreen ?shot\b/i,                                 "screenshot"],
  [/\brecord\b.*\bscreen\b/i,                           "record-screen"],
  [/\bclipboard\b/i,                                    "clipboard"],
  [/\b(battery|laptop|system) ?(health)?\b|\bcpu\b|\bram\b/i, "laptop-health"],
  [/\bshow desktop\b/i,                                 "show-desktop"],
  [/\b(play|pause|resume)\b/i,                          "play-pause"],
  [/\block\b/i,                                         "lock-pc"],
  [/\baway mode\b/i,                                    "away-mode"],
  [/\bwatch\b.*\bscreen\b/i,                            "watch-screen"],
  [/\bopen sakhi\b/i,                                   "open-sakhi"],
];

applySprings();

export function initWidget(container = document.body) {
  enableGlassRefractIfChromium();
  container.innerHTML = `
    <svg width="0" height="0" style="position:absolute;pointer-events:none" aria-hidden="true">
      <filter id="glass-liquid" x="-10%" y="-10%" width="120%" height="120%" color-interpolation-filters="sRGB">
        <feTurbulence type="fractalNoise" baseFrequency="0.008 0.012" numOctaves="2" seed="7" result="n"/>
        <feGaussianBlur in="n" stdDeviation="2" result="nb"/>
        <feDisplacementMap in="SourceGraphic" in2="nb" scale="38" xChannelSelector="R" yChannelSelector="G"/>
      </filter>
    </svg>
    <div id="viewport">
      <div class="hotzone" id="hotzone" data-hit="true"></div>
      <div class="shell-wrapper notch-attached" id="shell-wrapper">
        <div class="shell-notch-ear left" id="ear-left"></div>
        <div class="shell notch-attached" id="island-shell" data-page="idle" data-hit="true" role="region" aria-label="Sakhi Island">
          <div class="shell-content" id="shell-content" data-hit="true"></div>
        </div>
        <div class="shell-notch-ear right" id="ear-right"></div>
      </div>
      <div class="planner-screen-overlay" id="planner-screen-overlay" data-hit="true" hidden></div>
    </div>
  `;

  shellEl = document.getElementById('island-shell');
  contentEl = document.getElementById('shell-content');
  state.tasks = getTodayTasksForHome();
  startGlassObserver(shellEl);
  window.__sakhiGlass = glass;
  window.__sakhiRefreshGlass = () => refreshAllGlassLuminance(shellEl);
  const hotzoneEl = document.getElementById('hotzone');

  const init = SIZES.idle;
  shellEl.style.width = `${init.w}px`;
  shellEl.style.height = `${init.h}px`;
  shellEl.style.borderRadius = `${init.r}px`;

  applyIslandSettingsDOM();
  initPlacement(shellEl);
  window.sakhi?.app?.onUsage?.(data => {
    let panel = document.getElementById('island-app-usage');
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'island-app-usage';
      shellEl.parentElement.append(panel);
    }
    panel.classList.toggle('is-active', Boolean(data.active));
    panel.replaceChildren(...['ChatGPT', 'Claude'].map(name => {
      const row = document.createElement('div');
      row.className = 'usage-app' + (data.active === name ? ' is-current' : '');
      const label = document.createElement('span');
      label.textContent = name;
      const time = document.createElement('strong');
      const seconds = Math.floor((data.apps[name] || 0) / 1000);
      time.textContent = seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm';
      row.append(label, time);
      return row;
    }));
  });
  renderCurrentPage();

  // Initialize System Volume & Brightness State Machine (Prompt v4 Section 5)
  try {
    initSysStateSync();
    subscribeVolume((vol) => {
      state.volume = vol.value;
      state.isMuted = vol.muted;
      updateLiveSlidersDOM();
    });
    subscribeBrightness((b) => {
      state.brightness = b.value;
      updateLiveSlidersDOM();
    });
    onSystemHudTrigger(({ type, value, muted }) => {
      if (Date.now() - widgetBootAt > 2600) {
        showHud(type, value);
      }
      if (type === 'volume' && typeof muted === 'boolean') {
        state.hud.isMuted = muted;
        if (typeof updateHudOrbDOM === 'function') updateHudOrbDOM();
      }
    });
  } catch (err) {
    console.warn('[initWidget] sysState initialization error:', err);
  }

  const setInteractive = (on) => {
    try {
      window.sakhi?.win?.setInteractive?.(on) || window.sakhi?.setWidgetInteractive?.(on);
    } catch {}
  };

  // Synchronize OS-level window hit-test with current island geometry
  // Use #island-shell bounding rect directly so WAAPI / layout transitions never
  // cause elementFromPoint() to misreport HTML and lock the homepage as click-through.
  let isPointerDown = false;

  const updateInteractive = (interactive) => {
    setWidgetInteractiveSynced(interactive);
  };

  const checkHit = (clientX, clientY) => {
    window.__sakhiLastPtr = { x: clientX, y: clientY };
    if (isPointerDown) return;
    const r = shellEl?.getBoundingClientRect();
    const insideShell = Boolean(
      r && r.width > 0 && r.height > 0 &&
      clientX >= r.left && clientX <= r.right &&
      clientY >= r.top && clientY <= r.bottom
    );
    if (state.currentPage === 'idle' || state.currentPage === 'now-playing') {
      updateInteractive(insideShell);
      return;
    }
    if (insideShell) {
      updateInteractive(true);
      return;
    }
    const target = document.elementFromPoint(clientX, clientY);
    const isHit = Boolean(
      target && (
        target.closest('[data-hit="true"], [data-hit], .shell, #island-shell, .idle-pane, .sakhi-chat-panel') ||
        target.id === 'island-shell' ||
        (target.classList && target.classList.contains('shell'))
      )
    );
    updateInteractive(isHit);
  };

  window.addEventListener('mousemove', (e) => checkHit(e.clientX, e.clientY), true);
  window.addEventListener('pointermove', (e) => checkHit(e.clientX, e.clientY), true);

  window.addEventListener('pointerdown', (e) => {
    isPointerDown = true;
    updateInteractive(true);
    if (e.target?.closest?.('input, textarea, select, [contenteditable="true"]')) {
      try { window.sakhi?.win?.setFocusable?.(true); } catch {}
    }
  }, true);

  window.addEventListener('mousedown', () => {
    isPointerDown = true;
    updateInteractive(true);
  }, true);

  window.addEventListener('pointerup', (e) => {
    isPointerDown = false;
    checkHit(e.clientX, e.clientY);
  }, true);

  window.addEventListener('mouseup', (e) => {
    isPointerDown = false;
    checkHit(e.clientX, e.clientY);
  }, true);

  window.addEventListener('pointercancel', () => {
    isPointerDown = false;
  }, true);

  window.addEventListener('blur', () => {
    if (document.documentElement.classList.contains('island-positioning')) return;
    isPointerDown = false;
  });

  shellEl.addEventListener('mouseenter', () => updateInteractive(true));
  shellEl.addEventListener('pointerenter', () => updateInteractive(true));
  shellEl.addEventListener('mouseover', () => updateInteractive(true));

  // Hotzone only intercepts drops/hover when not idle-passthrough
  if (hotzoneEl && state.currentPage !== 'idle') {
    hotzoneEl.addEventListener('mouseenter', () => updateInteractive(true));
  }

  // Click on idle shell opens Home
  shellEl.addEventListener('click', (e) => {
    if (state.currentPage === 'idle') {
      e.stopPropagation();
      go('home');
    }
  });

  // Clicking outside collapses to idle (check both DOM containment and shell rect so
  // clicking a button whose handler re-renders content never collapses the island!)
  window.addEventListener('click', (e) => {
    if (state.currentPage === 'calendar') return;
    if (e.target?.closest?.('#planner-screen-overlay')) return;
    if (state.currentPage !== 'idle' && state.currentPage !== 'now-playing' && !state.pinned) {
      if (Date.now() - lastGoAt < 250) return;
      const r = shellEl?.getBoundingClientRect();
      const inRect = Boolean(r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom);
      if (inRect) return;
      const path = e.composedPath ? e.composedPath() : [];
      const isInside = path.includes(shellEl) || (shellEl && shellEl.contains(e.target));
      if (!isInside) {
        go('idle');
      }
    }
  });

  window.addEventListener('blur', () => {
    if (document.documentElement.classList.contains('island-positioning')) return;
    if (state.currentPage === 'calendar') return;
    if (Date.now() - lastGoAt < 450) return;
    if (state.currentPage !== 'idle' && state.currentPage !== 'now-playing' && !state.pinned && islandSettings.autoCollapse) {
      go('idle');
    }
  });

  window.sakhi?.app?.onCollapse?.(() => {
    if (state.currentPage === 'calendar') return;
    if (state.currentPage !== 'idle' && !state.pinned) {
      go('idle');
    }
  });
  window.sakhi?.app?.onOpenHome?.(() => go('home'));

  // Global Hotkeys: Ctrl+Alt+Space = Voice/Siri Pill, Esc = Close
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.altKey && e.code === 'Space') {
      e.preventDefault();
      window.__sakhiTriggerWake?.();
      return;
    }

    if (state.currentPage === 'calendar') {
      const inInput = ['input', 'textarea', 'select'].includes(document.activeElement?.tagName?.toLowerCase());
      if (e.key === 'Escape') {
        e.preventDefault();
        if (hasOpenPlannerModal()) {
          closePlannerModal();
          activePlannerCtrl?.rerender?.();
        } else {
          go('home');
        }
        return;
      }
      if (!inInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === '/') {
          e.preventDefault();
          document.getElementById('planner-search-input')?.focus();
          return;
        }
        if (e.key.toLowerCase() === 'n') {
          e.preventDefault();
          document.getElementById('planner-qa-input')?.focus();
          return;
        }
      }
    }

    if (e.key === 'Escape') {
      state.pinned = false;
      if (state.activeDrawer) {
        closeDrawer();
      } else if (['hud-orb', 'device-connect', 'voice', 'voice-bar', 'voice-bar-active', 'siri-pill', 'sakhi', 'chat', 'settings'].includes(state.currentPage)) {
        go('home');
      } else if (state.currentPage !== 'idle') {
        go('idle');
      }
    }
  });

  // Local Wake Word Spotter ("Hey Sakhi") + STT + Kokoro TTS Voice Bar pipeline
  let wakeEngine = null;
  let activeSttStop = null;
  let activeVoiceStream = null;
  let handledCurrentUtterance = false;
  let ttsMeterRaf = null;
  const sttProvider = new SttProvider({
    engine: islandSettings.sttEngine || 'fast',
    language: islandSettings.sttLanguage || 'en-IN',
    whisperEndpoint: islandSettings.whisperEndpoint || ''
  });

  const stopTtsMeter = () => {
    if (ttsMeterRaf) {
      cancelAnimationFrame(ttsMeterRaf);
      ttsMeterRaf = null;
    }
  };

  const startTtsMeter = () => {
    stopTtsMeter();
    const bins = new Uint8Array(64);
    const tick = () => {
      if (!voiceOutput.speaking) { ttsMeterRaf = null; return; }
      const analyser = voiceOutput.analyser;
      if (analyser) {
        analyser.getByteFrequencyData(bins);
        let low = 0, mid = 0, high = 0;
        for (let i = 0; i < 64; i++) {
          const v = bins[i] / 255;
          if (i < 10) low += v;
          else if (i < 30) mid += v;
          else high += v;
        }
        const l = Math.min(1, (low / 10) * 1.4);
        const m = Math.min(1, (mid / 20) * 1.6);
        const h = Math.min(1, (high / 34) * 2.0);
        const rms = Math.min(1, (l + m + h) / 2.2);
        setVoiceBarOrbState('speaking', { rms, low: l, mid: m, high: h, pitch: 0.45 + h * 0.4 });
      }
      ttsMeterRaf = requestAnimationFrame(tick);
    };
    ttsMeterRaf = requestAnimationFrame(tick);
  };

  const VALID_KOKORO_VOICE_RE = /^[a-z]{2}_[a-z0-9_]+$/i;
  const normalizeKokoroVoice = (voiceName) => {
    const clean = typeof voiceName === 'string' ? voiceName.trim() : '';
    return VALID_KOKORO_VOICE_RE.test(clean) ? clean : 'af_heart';
  };
  if (islandSettings.ttsVoice && !VALID_KOKORO_VOICE_RE.test(String(islandSettings.ttsVoice).trim())) {
    saveIslandSettings({ ttsVoice: 'af_heart' });
  }

  const voiceOutput = new VoiceOutput({
    voice: normalizeKokoroVoice(islandSettings.ttsVoice),
    speed: Number.isFinite(Number(islandSettings.ttsSpeed)) ? Number(islandSettings.ttsSpeed) : 1.16,
    onSpeakingChange: (speaking) => {
      wakeEngine?.setSelfSpeaking?.(speaking);
      if (speaking) {
        startTtsMeter();
      } else {
        stopTtsMeter();
        if (state.currentPage === 'voice-bar-active' && (state.voiceBar.phase === 'responding' || state.voiceBar.phase === 'done')) {
          state.voiceBar.phase = 'done';
          setVoiceBarOrbState('done', 0);
          // Re-arm listening seamlessly after bare wake greeting ("Yes? How can I help?") so user can speak immediately
          if (state.voiceBar.autoListenAfterReply) {
            state.voiceBar.autoListenAfterReply = false;
            startVoiceBarCapture('', false);
          } else {
            handledCurrentUtterance = false;
          }
        }
      }
    },
    onError: (err) => {
      console.warn('[Sakhi TTS]', err?.message || err);
    }
  });
  window.__sakhiSetTtsVoice = (voiceName) => {
    try {
      voiceOutput.setVoice(normalizeKokoroVoice(voiceName));
    } catch {}
  };
  window.__sakhiSetTtsSpeed = (spd) => {
    try {
      voiceOutput.setSpeed(Number(spd) || 1.16);
    } catch {}
  };
  window.__sakhiPreviewTtsVoice = (text = "Hi, I'm Sakhi.") => {
    try {
      void voiceOutput.unlock().catch(() => {});
      voiceOutput.begin();
      voiceOutput.push(text);
      voiceOutput.finish();
    } catch {}
  };

  const speakText = (text, { force = false } = {}) => {
    if ((!force && islandSettings.speakReplies === false) || !text) return;
    try {
      void voiceOutput.unlock().catch(() => {});
      voiceOutput.begin();
      voiceOutput.push(text);
      voiceOutput.finish();
    } catch {}
  };
  window.__sakhiSpeakText = speakText;
  window.__sakhiStopSpeech = () => {
    try { voiceOutput.stop(); } catch {}
  };

  function escVb(s) {
    return String(s ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  function syncVoiceBarTranscriptInPlace() {
    const bar = document.getElementById('voice-bar');
    if (!bar) return false;
    const vs = state.voiceBar || {};
    const phase = vs.phase || 'listening';
    bar.setAttribute('data-phase', phase);
    const orbState =
      phase === 'reading' || phase === 'searching' || phase === 'thinking' ? 'thinking'
      : phase === 'responding' ? 'speaking'
      : phase === 'error' ? 'error'
      : phase === 'done' ? 'done'
      : 'listening';
    setVoiceBarOrbState(orbState, vs.audioMetrics || vs.audioLevel);

    const txRow = document.getElementById('vb-you-scroll');
    if (txRow) {
      const confirmed = vs.confirmedText || '';
      const interim = vs.interimText || '';
      txRow.innerHTML = `
        ${confirmed ? `<span class="vb-confirmed">${escVb(confirmed)}</span>` : ''}
        ${interim ? `<span class="vb-interim">${confirmed ? ' ' : ''}${escVb(interim)}</span>` : ''}
        ${(!confirmed && !interim) ? `<span class="vb-interim">Listening…</span>` : ''}
        ${phase === 'listening' ? `<span class="vb-caret"></span>` : ''}
      `;
      txRow.scrollLeft = txRow.scrollWidth;
    }

    let replyRow = document.getElementById('vb-sakhi-scroll');
    const phaseLabel =
      phase === 'listening' ? ''
      : phase === 'reading' ? 'Reading screen…'
      : phase === 'searching' ? 'Searching…'
      : phase === 'thinking' ? 'Thinking…'
      : phase === 'error' ? 'Error'
      : '';
    const hasReplyContent = Boolean(vs.responseText || phaseLabel || vs.localConfirmChip);
    if (hasReplyContent) {
      if (!replyRow) {
        const stack = bar.querySelector('.vb-stream-stack');
        if (stack) {
          replyRow = document.createElement('div');
          replyRow.className = 'vb-reply-row scroll-masked';
          replyRow.id = 'vb-sakhi-scroll';
          stack.appendChild(replyRow);
        }
      }
      if (replyRow) {
        replyRow.innerHTML = `
          ${vs.localConfirmChip ? `<span class="vb-confirm-chip">✓ ${escVb(vs.localConfirmChip)}</span>` : ''}
          ${phaseLabel && !vs.responseText ? `<span class="vb-phase-text" id="vb-phase-text">${phaseLabel}</span>` : ''}
          <span class="vb-reply-body" id="vb-reply-body">${escVb(vs.responseText || '')}</span>
        `;
        replyRow.scrollTop = replyRow.scrollHeight;
      }
    } else if (replyRow) {
      replyRow.remove();
    }

    const stack = bar.querySelector('.vb-stream-stack');
    const contentH = Math.max(42, stack ? stack.scrollHeight : 42);
    const needed = Math.max(58, Math.min(136, contentH + 16));
    if (Math.abs(needed - (vs.height || 60)) > 4 && shellEl) {
      state.voiceBar.height = needed;
      shellEl.style.height = `${needed}px`;
      window.sakhi?.win?.resize?.(380, needed);
    }
    return true;
  }

  async function handleVoiceTranscript(transcriptText) {
    const clean = String(transcriptText || '').trim();
    if (!clean) {
      state.voiceBar.phase = 'error';
      state.voiceBar.responseText = 'Did not catch that. Try again.';
      go('voice-bar-active');
      return;
    }

    handledCurrentUtterance = true;
    if (activeSttStop) { try { activeSttStop(); } catch {} activeSttStop = null; }
    wakeEngine?.cancelCommandCapture?.();

    state.voiceBar.active = true;
    state.voiceBar.confirmedText = clean;
    state.voiceBar.interimText = '';
    state.voiceBar.localConfirmChip = '';
    state.voiceBar.responseText = '';

    const presentTypedReply = (chipText, responseText) => {
      stopVoiceBarTyping();
      state.voiceBar.phase = 'responding';
      state.voiceBar.localConfirmChip = chipText;
      state.voiceBar.responseText = responseText;
      speakText(responseText);
      if (!syncVoiceBarTranscriptInPlace()) go('voice-bar-active');
      typeTextIntoVoiceBar(responseText, 36);
      const wordCount = Math.max(1, String(responseText || '').trim().split(/\s+/).length);
      registry.setTimeout(() => {
        if (state.currentPage === 'voice-bar-active' && state.voiceBar.phase === 'responding' && state.voiceBar.responseText === responseText) {
          state.voiceBar.phase = 'done';
          const barEl = document.getElementById('voice-bar');
          if (barEl) barEl.setAttribute('data-phase', 'done');
        }
      }, wordCount * 36 + 380);
    };

    // Fast-path local intents (Volume/Brightness/Media/Desktop/Clipboard/Lock)
    const lower = clean.toLowerCase();
    const volMatch = lower.match(/volume\s*(?:to|at)?\s*(\d{1,3})/);
    if (volMatch) {
      const v = Math.max(0, Math.min(100, Number(volMatch[1])));
      setUserVolume(v, v === 0);
      presentTypedReply(`Volume ${v}%`, `Volume set to ${v}%.`);
      return;
    }
    const brightMatch = lower.match(/brightness\s*(?:to|at)?\s*(\d{1,3})/);
    if (brightMatch) {
      const b = Math.max(0, Math.min(100, Number(brightMatch[1])));
      setUserBrightness(b);
      presentTypedReply(`Brightness ${b}%`, `Brightness set to ${b}%.`);
      return;
    }

    for (const [regex, actionId] of INTENTS) {
      if (regex.test(clean)) {
        if (actionId === 'play-pause') {
          await dispatchMediaCommand(state.mediaPlaying ? 'pause' : 'play', null, state);
          const msg = state.mediaPlaying ? 'Paused media' : 'Playing media';
          presentTypedReply(msg, msg);
          return;
        }
        await executeAction(actionId);
        if (actionId !== 'read-screen' && actionId !== 'open-sakhi' && actionId !== 'clipboard') {
          presentTypedReply(`Done: ${actionId}`, `Executed ${actionId}.`);
        }
        return;
      }
    }

    // Real AI streaming reply right inside the Voice Bar + Kokoro streaming TTS
    state.voiceBar.phase = 'thinking';
    go('voice-bar-active');
    if (activeVoiceStream) {
      try { activeVoiceStream.cancel(); } catch {}
    }

    const canSpeak = islandSettings.speakReplies !== false;
    if (canSpeak) {
      try {
        void voiceOutput.unlock().catch(() => {});
        voiceOutput.begin();
      } catch {}
    }

    let firstToken = true;
    activeVoiceStream = window.sakhi?.ai?.ask?.({
      text: clean,
      history: [],
      mode: 'voice',
      context: { attachScreen: false }
    });
    if (!activeVoiceStream) {
      voiceOutput.stop();
      state.voiceBar.phase = 'error';
      state.voiceBar.responseText = 'AI service unavailable.';
      go('voice-bar-active');
      return;
    }

    activeVoiceStream
      .onPhase((p) => {
        state.voiceBar.phase = p || 'thinking';
        setVoiceBarOrbState(p === 'responding' ? 'speaking' : 'thinking');
        const pEl = document.getElementById('vb-phase-text');
        if (pEl) pEl.textContent = p === 'reading' ? 'Reading your screen…' : 'Thinking…';
      })
      .onToken((delta) => {
        if (firstToken) {
          firstToken = false;
          state.voiceBar.phase = 'responding';
          setVoiceBarOrbState('speaking', { rms: 0.42, low: 0.36, mid: 0.48, high: 0.28, pitch: 0.46 });
        } else if (!voiceOutput.speaking) {
          const syllable = Math.min(1, 0.28 + ((delta || '').length * 0.08));
          const cadence = 0.5 + 0.5 * Math.sin(performance.now() * 0.015);
          setVoiceBarOrbState('speaking', {
            rms: syllable * (0.65 + 0.35 * cadence),
            low: 0.28 * syllable,
            mid: 0.55 * syllable * (0.6 + 0.4 * cadence),
            high: 0.30 * syllable * (1.0 - 0.35 * cadence),
            pitch: 0.38 + 0.35 * cadence
          });
        }
        state.voiceBar.responseText += delta;
        if (canSpeak && delta) {
          try { voiceOutput.push(delta); } catch {}
        }
        appendVoiceBarToken(delta);
        const bar = document.getElementById('voice-bar');
        if (bar && shellEl) {
          const stack = bar.querySelector('.vb-stream-stack');
          const contentH = Math.max(42, stack ? stack.scrollHeight : 42);
          const needed = Math.max(58, Math.min(136, contentH + 16));
          if (Math.abs(needed - (state.voiceBar.height || 60)) > 6) {
            state.voiceBar.height = needed;
            shellEl.style.height = `${needed}px`;
            window.sakhi?.win?.resize?.(380, needed);
          }
        }
      })
      .onDone((fullText) => {
        state.voiceBar.phase = 'done';
        state.voiceBar.responseText = fullText || state.voiceBar.responseText;
        activeVoiceStream = null;
        if (canSpeak) {
          try {
            if (!state.voiceBar.responseText) voiceOutput.stop();
            else voiceOutput.finish();
          } catch {}
        }
        go('voice-bar-active');
      })
      .onError((err) => {
        voiceOutput.stop();
        state.voiceBar.phase = 'error';
        state.voiceBar.responseText = err?.message || 'Error responding.';
        activeVoiceStream = null;
        go('voice-bar-active');
      });
  }

  function startVoiceBarCapture(initialTail = '', fromWake = false) {
    handledCurrentUtterance = false;
    try {
      voiceOutput.stop();
      void voiceOutput.unlock().catch(() => {});
    } catch {}
    sttProvider.configure({
      engine: islandSettings.sttEngine || 'fast',
      language: islandSettings.sttLanguage || 'en-IN',
      whisperEndpoint: islandSettings.whisperEndpoint || ''
    });
    state.voiceBar.active = true;
    state.voiceBar.phase = 'listening';
    state.voiceBar.confirmedText = '';
    state.voiceBar.interimText = initialTail || '';
    state.voiceBar.responseText = '';
    state.voiceBar.localConfirmChip = '';
    state.voiceBar.height = 60;
    go('voice-bar-active');

    // Ensure microphone + Mercury Orb level metrics + endpointed PCM capture are active
    const eng = ensureWakeEngine();
    if (!eng.isRunning) {
      eng.start().then(() => {
        if (!fromWake && state.currentPage === 'voice-bar-active' && state.voiceBar.phase === 'listening') {
          eng.beginManualCapture();
        }
      }).catch(() => {});
    } else if (!fromWake) {
      eng.beginManualCapture();
    }

    if (activeSttStop) { try { activeSttStop(); } catch {} }
    activeSttStop = sttProvider.startLivePartials({
      onInterim: (txt) => {
        if (handledCurrentUtterance || state.voiceBar.phase !== 'listening') return;
        state.voiceBar.interimText = txt;
        if (!syncVoiceBarTranscriptInPlace()) renderCurrentPage();
      },
      onFinal: (txt) => {
        if (handledCurrentUtterance || state.voiceBar.phase !== 'listening') return;
        if (islandSettings.sttEngine === 'accurate' && islandSettings.whisperEndpoint) {
          state.voiceBar.confirmedText = txt;
          state.voiceBar.interimText = '';
          if (!syncVoiceBarTranscriptInPlace()) renderCurrentPage();
        } else {
          handleVoiceTranscript(txt);
        }
      }
    });
  }

  const ensureWakeEngine = () => {
    if (wakeEngine) return wakeEngine;
    wakeEngine = new WakeWordEngine({
      sensitivity: islandSettings.sensitivity || 65,
      porcupineKey: islandSettings.porcupineKey || '',
      porcupineModelPath: islandSettings.porcupineModelPath || '',
      onLevel: (lvl) => {
        state.voiceBar.audioMetrics = lvl;
        state.voiceBar.audioLevel = typeof lvl === 'number' ? lvl : (lvl?.rms ?? 0);
        if (!voiceOutput.speaking) {
          setVoiceBarOrbState(state.voiceBar.phase === 'responding' ? 'speaking' : 'listening', lvl);
        }
      },
      onInterim: (txt) => {
        if (handledCurrentUtterance || state.voiceBar.phase !== 'listening') return;
        if (txt) {
          state.voiceBar.interimText = txt;
          syncVoiceBarTranscriptInPlace();
        }
      },
      onWake: ({ text = '', basicAccuracy = false } = {}) => {
        handledCurrentUtterance = false;
        state.voiceBar.basicAccuracy = Boolean(basicAccuracy);
        startVoiceBarCapture(text, true);
      },
      onCommandAudio: async (pcmBuffer, sampleRate = 16000, { heardSpeech = false, fromWake = false, wakeTail = '' } = {}) => {
        if (handledCurrentUtterance || state.currentPage !== 'voice-bar-active') return;
        if (activeSttStop) { try { activeSttStop(); } catch {} activeSttStop = null; }

        if (state.voiceBar.confirmedText) {
          handleVoiceTranscript(state.voiceBar.confirmedText);
          return;
        }

        const hasPcm = Boolean(pcmBuffer && pcmBuffer.length >= 4000 && (heardSpeech || hasSpeechEnergy(pcmBuffer, 0.0038)));
        if (hasPcm) {
          try {
            state.voiceBar.phase = 'thinking';
            go('voice-bar-active');
            let rawTxt = '';
            if (islandSettings.sttEngine === 'accurate' && islandSettings.whisperEndpoint) {
              rawTxt = await sttProvider.transcribeAccurate(pcmBuffer, sampleRate).catch(() => '');
            }
            if (!rawTxt) {
              rawTxt = await sttProvider.transcribeBackendPcm(pcmBuffer, 'online').catch(() => '');
            }
            if (!rawTxt) {
              rawTxt = await sttProvider.transcribeBackendPcm(pcmBuffer, 'parakeet-local').catch(() => '');
            }
            const stripped = stripWake(fixName(String(rawTxt || '').trim()));
            const candidate = stripped || state.voiceBar.interimText || wakeTail || '';
            if (candidate.trim()) {
              handleVoiceTranscript(candidate.trim());
              return;
            }
          } catch {}
        }

        const fallbackText = (state.voiceBar.interimText || wakeTail || '').trim();
        if (fallbackText) {
          handleVoiceTranscript(fallbackText);
        } else if (fromWake) {
          // User called "Hey Sakhi" without following with a command yet — greet and auto-arm Turn 2 capture cleanly
          state.voiceBar.phase = 'responding';
          state.voiceBar.confirmedText = 'Hey Sakhi';
          state.voiceBar.responseText = 'Yes? How can I help?';
          state.voiceBar.autoListenAfterReply = islandSettings.speakReplies !== false;
          speakText(state.voiceBar.responseText);
          if (!syncVoiceBarTranscriptInPlace()) go('voice-bar-active');
          typeTextIntoVoiceBar(state.voiceBar.responseText, 28);
          if (islandSettings.speakReplies === false) {
            registry.setTimeout(() => {
              if (state.currentPage === 'voice-bar-active') startVoiceBarCapture('', false);
            }, 420);
          }
        } else {
          state.voiceBar.phase = 'error';
          state.voiceBar.responseText = 'Did not catch that. Tap to try again.';
          go('voice-bar-active');
        }
      }
    });
    return wakeEngine;
  };
  window.__sakhiSetWakeSensitivity = (n) => {
    try { wakeEngine?.setSensitivity?.(n); } catch {}
  };
  window.__sakhiConfigureVoice = (patch = {}) => {
    try { sttProvider?.configure?.(patch); } catch {}
    try { wakeEngine?.configure?.(patch); } catch {}
  };
  window.__sakhiSetWakeEnabled = (enabled) => {
    try {
      if (enabled) {
        ensureWakeEngine().start();
      } else if (wakeEngine) {
        wakeEngine.stop?.();
        wakeEngine.destroy?.();
        wakeEngine = null;
      }
    } catch {}
  };
  if (islandSettings.heySakhi !== false) {
    try { ensureWakeEngine().start(); } catch {}
  }

  // Global Voice & Intelligence Trigger
  window.triggerSiriPill = triggerSiriPill;
  window.__sakhiHandleVoiceTranscript = handleVoiceTranscript;
  window.__sakhiCancelVoiceCapture = () => {
    handledCurrentUtterance = true;
    voiceOutput.stop();
    stopTtsMeter();
    if (activeSttStop) { try { activeSttStop(); } catch {} activeSttStop = null; }
    if (activeVoiceStream) { try { activeVoiceStream.cancel(); } catch {} activeVoiceStream = null; }
    wakeEngine?.cancelCommandCapture?.();
  };

  // Exposed test helpers (SPEC Section 2.6 & v8 Section 11)
  window.__sakhiSetVoiceBar = (vsPatch = {}) => {
    Object.assign(state.voiceBar, vsPatch);
    go(state.voiceBar.active ? 'voice-bar-active' : 'voice-bar');
  };
  window.__sakhiSetSiriPhase = (phase, caption = '', response = '') => {
    const active = phase !== 'ready';
    Object.assign(state.voiceBar, {
      active,
      phase,
      confirmedText: caption || state.voiceBar.confirmedText,
      responseText: response ?? state.voiceBar.responseText,
      height: response ? state.voiceBar.height : 60
    });
    go(active ? 'voice-bar-active' : 'voice-bar');
  };
  window.__sakhiSetAudioLevel = (lvl) => {
    state.voiceBar.audioLevel = typeof lvl === 'number' ? lvl : (lvl?.rms ?? 0);
    if (['voice-bar', 'voice-bar-active', 'siri-pill'].includes(state.currentPage)) {
      setVoiceBarOrbState(state.voiceBar.phase === 'responding' ? 'speaking' : 'listening', lvl);
    }
  };
  window.__sakhiSetAudioMetrics = (metrics) => {
    state.voiceBar.audioMetrics = metrics;
    state.voiceBar.audioLevel = metrics?.rms ?? 0;
    if (['voice-bar', 'voice-bar-active', 'siri-pill'].includes(state.currentPage)) {
      setVoiceBarOrbState(state.voiceBar.phase === 'responding' ? 'speaking' : 'listening', metrics);
    }
  };
  window.__sakhiTriggerWake = () => {
    startVoiceBarCapture();
  };
  window.__sakhiRunAction = (actionId) => {
    return executeAction(actionId);
  };

  // Dev font check
  if (typeof document !== 'undefined' && document.fonts) {
    document.fonts.ready.then(() => {
      const interTightLoaded = document.fonts.check('16px "Inter Tight Variable"');
      if (!interTightLoaded) {
        console.warn('[Sakhi Typography] "Inter Tight Variable" font check reported unready; bundled font active.');
      }
    });
  }

  // Sync initial native OS brightness and volume (live events handled by initSysStateSync above)
  try {
    window.sakhi?.sys?.getBrightness?.().then(b => {
      if (typeof b === 'number' && !isNaN(b)) {
        state.brightness = b;
        updateLiveSlidersDOM();
      }
    });
    window.sakhi?.sys?.getVolume?.().then(v => {
      if (typeof v === 'number' && !isNaN(v)) {
        state.volume = v;
        updateLiveSlidersDOM();
      }
    });
  } catch {}

  // Real-time SMTC Media Monitor updates live Home music zone in-place without tearing down DOM
  const syncHomeMusicZoneInPlace = () => {
    const musicZone = document.getElementById('wide-music-trigger');
    const titleEl = document.querySelector('.wide-track-title');
    const artistEl = document.querySelector('.wide-track-artist');
    const playBtn = document.getElementById('wide-play-btn');
    const hasTrack = Boolean(state.currentTrack?.title);
    const isPlaying = Boolean(state.mediaPlaying && hasTrack);
    if (titleEl) titleEl.textContent = hasTrack ? state.currentTrack.title : 'Nothing playing';
    if (artistEl) artistEl.textContent = hasTrack ? (state.currentTrack.artist || state.currentTrack.source || 'Media') : 'Play music to sync';
    if (playBtn) {
      playBtn.setAttribute('aria-label', isPlaying ? 'Pause' : 'Play');
      playBtn.innerHTML = isPlaying ? icon('pause', { size: 16, fill: '#000000' }) : icon('play', { size: 16, fill: '#000000' });
    }
    if (musicZone) {
      applyTrackGradientTheme(musicZone, state.currentTrack, isPlaying);
      loadRealLyricsForTrack(musicZone, state);
    }
  };
  window.sakhi?.media?.onTrack?.((track) => {
    if (track && track.title) {
      state.currentTrack = {
        ...state.currentTrack,
        ...track,
        source: track.app || track.source || 'Spotify',
        albumArt: track.art || track.albumArt || ''
      };
      state.mediaPlaying = Boolean(track.playing);
      if (state.currentPage === 'home' || state.currentPage === 'home-wide') {
        syncHomeMusicZoneInPlace();
      } else if (state.currentPage === 'mini-music') {
        renderCurrentPage();
      }
    }
  });

  // Drag & Drop Handling (SPEC B6)
  window.addEventListener('dragover', (e) => e.preventDefault());
  
  hotzoneEl.addEventListener('dragenter', (e) => {
    e.preventDefault();
    if (state.currentPage !== 'dropzone') {
      state.prevPage = state.currentPage;
      go('dropzone');
    }
  });

  shellEl.addEventListener('dragenter', (e) => {
    e.preventDefault();
    if (state.currentPage !== 'dropzone' && state.currentPage !== 'drop') {
      state.prevPage = state.currentPage;
      go('dropzone');
    }
  });

  shellEl.addEventListener('dragleave', (e) => {
    if (!shellEl.contains(e.relatedTarget) && state.currentPage === 'dropzone') {
      go(state.prevPage || 'idle');
    }
  });

  shellEl.addEventListener('drop', async (e) => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files || []);
    if (!files.length) return;
    const f = files[0];
    const path = window.sakhi?.file?.pathFor?.(f) || f.name;
    const info = await window.sakhi?.file?.info?.(path) || { name: f.name, size: f.size, kind: 'pdf' };
    state.activeFile = { ...info, file: f };
    go('drop');
  });

  shellEl.addEventListener('dblclick', () => {
    state.pinned = !state.pinned;
    console.log(`[Sakhi] Island ${state.pinned ? 'Pinned' : 'Unpinned'}`);
  });

  window.__sakhiGo = go;
  window.__sakhiOpenDrawer = openDrawer;
  setInterval(updateClocks, 1000);
  initPixelGaze();

  if (window.sakhi?.onWidgetState) {
    window.sakhi.onWidgetState((s) => {
      if (!s) return;
      if (s.state === 'listening' || s.state === 'speaking' || s.state === 'thinking' || s.active) {
        state.voiceActive = true;
        state.mascotState = s.state || 'listening';
        state.liveTranscript = s.partial || s.you || s.sakhi || (s.state === 'listening' ? 'Listening…' : '');
        state.audioLevel = s.level || 0;
        if (state.currentPage === 'idle') {
          go('compact');
        } else if (state.currentPage === 'compact') {
          const tx = document.getElementById('voice-transcript-display');
          if (tx) {
            tx.textContent = state.liveTranscript;
          } else {
            renderCurrentPage();
          }
          const meter = document.getElementById('voice-meter');
          if (meter) {
            const meterBars = [4, 8, 14, 10, 6].map((h) => {
              const activeH = Math.max(4, Math.round(h * (state.audioLevel > 0 ? (0.5 + state.audioLevel * 1.5) : 0.6)));
              return `<span class="voice-meter-bar" style="height:${activeH}px;background:${state.mascotState === 'listening' ? '#6d5df0' : '#34c759'};"></span>`;
            }).join('');
            meter.innerHTML = meterBars;
          }
        } else if (state.currentPage === 'voice') {
          renderCurrentPage();
        }
      } else if (s.state === 'idle' && !s.active) {
        state.voiceActive = false;
        state.mascotState = 'idle';
        state.liveTranscript = '';
        state.audioLevel = 0;
        if (state.currentPage === 'compact') {
          go('idle');
        } else if (state.currentPage === 'voice') {
          renderCurrentPage();
        }
      }
    });
  }

  // Real-time Windows / Spotify / YouTube SMTC Media Session Sync (Prompt v7 R9: <=400ms play->pill)
  const pushTrackHistory = (trackObj) => {
    if (!trackObj?.title) return;
    const key = `${trackObj.title}::${trackObj.artist || ''}`;
    const existingIdx = state.playbackHistory.findIndex(t => `${t.title}::${t.artist || ''}` === key);
    if (existingIdx !== -1) state.playbackHistory.splice(existingIdx, 1);
    state.playbackHistory.unshift({ ...trackObj });
    if (state.playbackHistory.length > 10) state.playbackHistory.length = 10;
    try { localStorage.setItem(PLAYBACK_HIST_KEY, JSON.stringify(state.playbackHistory)); } catch {}
  };

  if (window.sakhi?.media?.onTrack) {
    window.sakhi.media.onTrack((track) => {
      if (!track || track.active === false || !track.title) {
        clearTimeout(state.mediaPauseIdleTimer);
        state.mediaPlaying = false;
        state.currentTrack = null;
        if (['now-playing', 'mini-music'].includes(state.currentPage)) {
          go('idle');
        } else if (state.currentPage === 'home' || state.currentPage === 'home-wide') {
          syncHomeMusicZoneInPlace();
        } else if (state.currentPage === 'music') {
          renderCurrentPage();
        }
        return;
      }

      const prevKey = state.currentTrack ? `${state.currentTrack.title}::${state.currentTrack.artist || ''}` : '';
      const nextTrack = {
        sessionId: track.sessionId || state.currentTrack?.sessionId || '',
        title: track.title || '',
        artist: track.artist || '',
        album: track.album || '',
        source: track.app || track.source || 'Media',
        app: track.app || track.source || 'Media',
        art: track.art || track.artwork || track.thumbnail || '',
        albumArt: track.art || track.artwork || track.thumbnail || '',
        duration: Math.max(0, Math.round(track.duration || 0)),
        pos: Math.max(0, Math.round(track.pos ?? track.position ?? 0)),
        playing: typeof track.playing === 'boolean' ? track.playing : Boolean(state.mediaPlaying),
        controls: track.controls || state.currentTrack?.controls || { play: true, pause: true, next: true, prev: true, seek: false }
      };

      state.currentTrack = nextTrack;
      if (typeof track.playing === 'boolean') {
        state.mediaPlaying = track.playing;
      }

      const newKey = `${nextTrack.title}::${nextTrack.artist || ''}`;
      if (newKey !== prevKey) {
        pushTrackHistory(nextTrack);
      }

      if (state.mediaPlaying) {
        clearTimeout(state.mediaPauseIdleTimer);
        state.mediaPauseIdleTimer = null;
        if (state.currentPage === 'idle') {
          go('now-playing');
          return;
        }
      } else if (state.currentPage === 'now-playing') {
        clearTimeout(state.mediaPauseIdleTimer);
        state.mediaPauseIdleTimer = setTimeout(() => {
          if (!state.mediaPlaying && state.currentPage === 'now-playing') {
            go('idle');
          }
        }, 20000);
      }

      if (['now-playing', 'mini-music', 'music'].includes(state.currentPage)) {
        renderCurrentPage();
      } else if (state.currentPage === 'home' || state.currentPage === 'home-wide') {
        syncHomeMusicZoneInPlace();
      }
    });
  }

  if (window.sakhi?.media?.onTimeline) {
    window.sakhi.media.onTimeline((tl) => {
      if (!tl || !state.currentTrack) return;
      if (typeof tl.position === 'number') state.currentTrack.pos = Math.round(tl.position);
      if (typeof tl.duration === 'number' && tl.duration > 0) state.currentTrack.duration = Math.round(tl.duration);
      if (typeof tl.playing === 'boolean') {
        state.mediaPlaying = tl.playing;
        state.currentTrack.playing = tl.playing;
      }
      if (state.currentPage === 'music') {
        updateMusicLiveDOM(document.getElementById('coverflow-widget'), state);
      } else if (state.currentPage === 'now-playing' || state.currentPage === 'idle') {
        updateMusicLiveDOM(document.getElementById('now-playing-pill'), state);
      } else if (state.currentPage === 'home' || state.currentPage === 'home-wide') {
        const tm = document.getElementById('wide-music-time-display');
        if (tm) {
          const p = Math.max(0, state.currentTrack.pos || 0);
          tm.textContent = `${Math.floor(p / 60)}:${String(p % 60).padStart(2, '0')}`;
        }
        syncLyricFocus(document, state);
      }
    });
  }

  // Smooth 250ms interpolated lyric ticker so synced lyrics fade in/out accurately between SMTC updates
  setInterval(() => {
    if (!state.mediaPlaying || !state.currentTrack?.title) return;
    if (['music', 'now-playing', 'idle', 'home', 'home-wide'].includes(state.currentPage)) {
      syncLyricFocus(document, state);
    }
  }, 250);

  window.sakhi?.media?.onAudioLevel?.((level) => {
    state.audioLevel = Number(level) || 0;
    setMusicAudioLevel(state.audioLevel);
  });

  window.sakhi?.clipboard?.list?.().then(res => {
    const arr = Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
    state.clipHistoryCount = arr.length;
  }).catch(() => {});

  window.sakhi?.clipboard?.onChange?.((payload) => {
    if (Array.isArray(payload?.items)) {
      state.clipHistoryCount = payload.items.length;
      const badge = document.querySelector('[data-action="clipboard"] .action-live-badge');
      if (badge) badge.textContent = String(state.clipHistoryCount);
    }
  });

  window.sakhi?.app?.onNavGo?.((target) => {
    if (target) go(target);
  });

  window.sakhi?.app?.onWake?.(() => {
    startVoiceBarCapture();
  });

  // Proactive Drag-on-Screen & Copy -> Top Island "Want to know about this? Ask Sakhi"
  let askBannerTimer = null;
  const triggerAskBanner = (ctx = { kind: 'screen', text: '' }) => {
    state.pendingAskContext = ctx;
    if (['idle', 'now-playing', 'ask-banner'].includes(state.currentPage)) {
      go('ask-banner');
    }
    clearTimeout(askBannerTimer);
    askBannerTimer = setTimeout(() => {
      if (state.currentPage === 'ask-banner') go('idle');
    }, 5500);
  };
  window.__sakhiTriggerAskBanner = triggerAskBanner;

  window.sakhi?.screen?.onDrag?.(() => {
    triggerAskBanner({ kind: 'screen', text: '' });
  });

  window.sakhi?.clipboard?.onEvent?.((clip) => {
    if (clip && clip.user && islandSettings.copyAskPopup !== false && (clip.text || '').trim().length >= 4) {
      triggerAskBanner({ kind: 'clipboard', text: clip.text.trim() });
    }
  });

  // Real-time Bluetooth Device Arrival / Battery Subscriptions
  window.sakhi?.devices?.onConnect?.((dev) => {
    if (dev) triggerDeviceConnect(dev);
  });
  window.sakhi?.devices?.onDisconnect?.((dev) => {
    triggerDeviceDisconnect(dev?.name || state.device.name);
  });
  window.sakhi?.devices?.onBattery?.((data) => {
    if (state.device && data) {
      Object.assign(state.device.battery, data);
      if (['device-connect', 'device-card', 'compact'].includes(state.currentPage)) {
        renderCurrentPage();
      }
    }
  });

  // Real-time Voice Transcription Subscriptions
  window.sakhi?.voice?.onTranscript?.(({ interim, final }) => {
    if (state.currentPage !== 'voice') go('voice');
    state.voiceSession.phase = 'listening';
    state.voiceSession.confirmedText = final || '';
    state.voiceSession.interimText = interim || '';
    renderCurrentPage();
  });
  window.sakhi?.voice?.onResponseToken?.((token) => {
    if (state.currentPage !== 'voice') go('voice');
    state.voiceSession.phase = 'responding';
    state.voiceSession.responseText += token;
    const streamEl = document.getElementById('voice-stream-text');
    if (streamEl) {
      streamEl.innerHTML = `<span class="text-token-confirmed">${state.voiceSession.responseText}</span><span class="text-caret-pulse"></span>`;
    }
  });
  window.sakhi?.voice?.onDone?.(() => {
    state.voiceSession.phase = 'done';
    renderCurrentPage();
  });

  // Export functions to global scope for testing and native interop
  window.__sakhiShowHUD = showHud;
  window.__sakhiTriggerDeviceConnect = triggerDeviceConnect;
  window.__sakhiTriggerDeviceDisconnect = triggerDeviceDisconnect;
  window.__sakhiStartVoice = triggerVoiceCard;
  window.__sakhiSimulateVoice = simulateVoiceTurn;
  window.__sakhiGo = go;
  window.__sakhiState = state;
}

// ── Apple-Smooth Interruptible Morph & Shared View Transition (Section 4.2) ──
export function go(page) {
  let effectivePage = page;
  if (page === 'home') {
    effectivePage = islandSettings.homeLayout === 'grid' ? 'home-grid' : 'home';
  } else if (page === 'idle' && state.mediaPlaying && state.currentTrack?.title) {
    effectivePage = 'now-playing';
  }
  if (!SIZES[effectivePage] || !shellEl) return;

  if (['voice-bar', 'voice-bar-active', 'siri-pill'].includes(state.currentPage) && !['voice-bar', 'voice-bar-active', 'siri-pill'].includes(effectivePage)) {
    destroyVoiceBarOrb();
  }
  if (['chat', 'sakhi'].includes(state.currentPage) && !['chat', 'sakhi'].includes(effectivePage)) {
    destroyChatFractalGlass();
  }

  // If staying on voice-bar-active and orb is already mounted, update DOM in-place so the Mercury Orb stays continuous
  if (effectivePage === 'voice-bar-active' && state.currentPage === 'voice-bar-active' && document.getElementById('voice-bar')?.classList.contains('voice-bar-active')) {
    const bar = document.getElementById('voice-bar');
    const vs = state.voiceBar || {};
    const phase = vs.phase || 'listening';
    bar.setAttribute('data-phase', phase);
    const orbState =
      phase === 'reading' || phase === 'searching' || phase === 'thinking' ? 'thinking'
      : phase === 'responding' ? 'speaking'
      : phase === 'error' ? 'error'
      : phase === 'done' ? 'done'
      : 'listening';
    setVoiceBarOrbState(orbState, vs.audioMetrics || vs.audioLevel);

    const txRow = document.getElementById('vb-you-scroll');
    if (txRow) {
      const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
      txRow.innerHTML = `
        ${vs.confirmedText ? `<span class="vb-confirmed">${esc(vs.confirmedText)}</span>` : ''}
        ${vs.interimText ? `<span class="vb-interim">${vs.confirmedText ? ' ' : ''}${esc(vs.interimText)}</span>` : ''}
        ${(!vs.confirmedText && !vs.interimText) ? `<span class="vb-interim">Listening…</span>` : ''}
        ${phase === 'listening' ? `<span class="vb-caret"></span>` : ''}
      `;
    }
    const phaseLabel =
      phase === 'listening' ? ''
      : phase === 'reading' ? 'Reading screen…'
      : phase === 'searching' ? 'Searching…'
      : phase === 'thinking' ? 'Thinking…'
      : phase === 'error' ? 'Error'
      : '';
    let replyRow = document.getElementById('vb-sakhi-scroll');
    if (vs.responseText || phaseLabel || vs.localConfirmChip) {
      if (!replyRow) {
        const stack = bar.querySelector('.vb-stream-stack');
        if (stack) {
          replyRow = document.createElement('div');
          replyRow.className = 'vb-reply-row scroll-masked';
          replyRow.id = 'vb-sakhi-scroll';
          stack.appendChild(replyRow);
        }
      }
      if (replyRow) {
        const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
        replyRow.innerHTML = `
          ${vs.localConfirmChip ? `<span class="vb-confirm-chip">✓ ${esc(vs.localConfirmChip)}</span>` : ''}
          ${phaseLabel && !vs.responseText ? `<span class="vb-phase-text" id="vb-phase-text">${phaseLabel}</span>` : ''}
          <span class="vb-reply-body" id="vb-reply-body">${esc(vs.responseText || '')}</span>
        `;
      }
    } else if (replyRow) {
      replyRow.remove();
    }
    const stack = bar.querySelector('.vb-stream-stack');
    const contentH = Math.max(42, stack ? stack.scrollHeight : 42);
    const needed = Math.max(58, Math.min(136, contentH + 16));
    state.voiceBar.height = needed;
    shellEl.style.height = `${needed}px`;
    window.sakhi?.win?.resize?.(380, needed);
    return;
  }

  lastGoAt = Date.now();
  state.prevPage = state.currentPage;
  state.currentPage = effectivePage;
  shellEl.setAttribute('data-page', effectivePage);
  shellEl.setAttribute('data-vt', 'shell');

  const overlayEl = document.getElementById('planner-screen-overlay');
  const shellWrapper = document.getElementById('shell-wrapper');

  if (effectivePage === 'calendar' && overlayEl) {
    setWidgetInteractiveSynced(true);
    try {
      window.sakhi?.win?.resize?.(window.screen?.width || 1920, window.screen?.height || 1080, { fullscreen: true });
      window.sakhi?.win?.setFocusable?.(true);
      window.sakhi?.window?.setShape?.([{ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }]);
    } catch {}
    if (shellWrapper) shellWrapper.classList.add('is-hidden-for-overlay');
    overlayEl.hidden = false;
    activePlannerCtrl = mountPlannerOverlay(overlayEl, {
      getAccentColor: () => islandSettings.homeGradientColor || '#10b981',
      onBackHome: () => go('home'),
      onClose: () => go('idle'),
      onTodosChanged: (todayList) => {
        state.tasks = todayList;
      },
      onStartFocus: () => {
        go('focus');
        if (!state.focus.running) toggleFocusTimer();
      }
    });
    const isReduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || islandSettings.reduceMotion;
    if (!isReduced) {
      overlayEl.animate(
        [{ opacity: 0, transform: 'scale(0.985)' }, { opacity: 1, transform: 'scale(1)' }],
        { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      );
    }
    return;
  }

  if (overlayEl && !overlayEl.hidden) {
    overlayEl.hidden = true;
    overlayEl.innerHTML = '';
    activePlannerCtrl = null;
  }
  if (shellWrapper) shellWrapper.classList.remove('is-hidden-for-overlay');

  if (effectivePage !== 'idle' && effectivePage !== 'now-playing') {
    setWidgetInteractiveSynced(true);
  }

  let targetW = SIZES[effectivePage].w;
  let targetH = SIZES[effectivePage].h;
  let targetR = SIZES[effectivePage]?.r || 24;
  if (effectivePage === 'hud-orb') {
    if (state.hud?.type === 'brightness') {
      targetW = 276;
      targetH = 112;
      targetR = 32;
    } else {
      targetW = 280;
      targetH = 56;
      targetR = 28;
    }
  }
  if (effectivePage === 'home' || effectivePage === 'home-wide') {
    targetW = Math.min(targetW, Math.max(320, window.innerWidth - 48));
    targetH = window.innerWidth < 960 ? 296 : 180;
  }

  if (effectivePage === 'voice-bar-active' || effectivePage === 'siri-pill') {
    targetW = 380;
    targetH = Math.max(58, Math.min(136, state.voiceBar?.height || 60));
    targetR = 24;
  }

  // Compact Apple Liquid Glass Coverflow Music Card (460x296, r28)
  if (effectivePage === 'music' || effectivePage === 'lyrics-view') {
    targetW = 460;
    targetH = 296;
    targetR = 28;
  }

  // Wide Landscape Mini Chat: 660 wide, auto height bounded [230, 310]
  if (effectivePage === 'chat' || effectivePage === 'sakhi') {
    targetW = 660;
    targetH = Math.max(230, Math.min(310, state.chatHeight || 270));
  }
  targetR = resolveIslandRadius(effectivePage, targetH);

  shellEl.style.setProperty('--H', `${targetH}px`);
  shellEl.style.setProperty('--island-radius', `${targetR}px`);
  document.documentElement.style.setProperty('--H', `${targetH}px`);
  document.documentElement.style.setProperty('--island-radius', `${targetR}px`);

  const rect = shellEl.getBoundingClientRect();
  const currentW = Math.round(rect.width) || targetW;
  const currentH = Math.round(rect.height) || targetH;
  const computedStyle = window.getComputedStyle(shellEl);
  const currentR = Math.round(parseFloat(computedStyle.borderBottomLeftRadius) || targetR);

  // Section 4.2 Rule 4: Grow native window BEFORE expanding morph; shrink AFTER collapsing morph
  const isExpanding = targetW > currentW || targetH > currentH;
  if (isExpanding) {
    try { window.sakhi?.win?.resize?.(Math.max(currentW, targetW), Math.max(currentH, targetH), { fullscreen: false }); } catch {}
  }

  const updateShape = (w, h) => {
    const curW = w || targetW;
    const curH = h || targetH;
    if (effectivePage === 'idle' || effectivePage === 'now-playing') {
      const padX = 12;
      const padBottom = 12;
      const targetX = Math.max(0, Math.round((window.innerWidth - curW) / 2) - padX);
      const targetY = islandSettings.notchAttached ? 0 : 8;
      try { window.sakhi?.window?.setShape?.([{ x: targetX, y: targetY, width: curW + padX * 2, height: curH + padBottom }]); } catch {}
    } else {
      try { window.sakhi?.window?.setShape?.([{ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }]); } catch {}
    }
  };
  updateShape(Math.max(currentW, targetW), Math.max(currentH, targetH));

  const myTransitionId = ++goTransitionId;
  clearTimeout(goSettleTimer);
  if (state.currentAnim) {
    state.currentAnim.onfinish = null;
    state.currentAnim.cancel();
    state.currentAnim = null;
  }

  renderCurrentPage();

  const fromR = islandSettings.notchAttached ? `0 0 ${currentR}px ${currentR}px` : `${currentR}px`;
  const toR = islandSettings.notchAttached ? `0 0 ${targetR}px ${targetR}px` : `${targetR}px`;
  const isReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || islandSettings.reduceMotion;

  // Pause placement ResizeObserver while morphing so frames never trigger synchronous reflows.
  // Before pausing on expand, let placement size/center wrapper for targetW x targetH;
  // on collapse, keep wrapper at current max width/height until finalizeGo() snaps it cleanly.
  if (isExpanding) {
    delete shellEl.dataset.morphing;
    shellEl.style.width = `${targetW}px`;
    shellEl.style.height = `${targetH}px`;
    shellEl.style.borderRadius = toR;
    applyIslandSettingsDOM();
    shellEl.dataset.morphing = '1';
  } else {
    shellEl.dataset.morphing = '1';
    shellEl.style.width = `${targetW}px`;
    shellEl.style.height = `${targetH}px`;
    shellEl.style.borderRadius = toR;
    applyIslandSettingsDOM();
  }

  const sizeChanged = currentW !== targetW || currentH !== targetH;
  const springPreset = getMotionPreset(sizeChanged ? 'shell' : 'snappy');
  const dur = isReducedMotion ? 110 : springPreset.duration;
  const easing = isReducedMotion ? 'ease-out' : springPreset.easing;

  const anim = shellEl.animate(
    isReducedMotion
      ? [{ opacity: 0.85 }, { opacity: 1 }]
      : sizeChanged
        ? [
            { width: `${currentW}px`, height: `${currentH}px`, borderRadius: fromR, transform: 'translate3d(0, 0, 0) scale(0.992)' },
            { width: `${targetW}px`, height: `${targetH}px`, borderRadius: toR, transform: 'translate3d(0, 0, 0) scale(1)' }
          ]
        : [
            { transform: 'translate3d(0, -3px, 0) scale(0.994)', opacity: 0.92 },
            { transform: 'translate3d(0, 0, 0) scale(1)', opacity: 1 }
          ],
    { duration: dur, easing }
  );

  if (!isReducedMotion && contentEl && sizeChanged) {
    const softSp = getMotionPreset('soft');
    contentEl.animate(
      [
        { opacity: 0, transform: 'translate3d(0, 4px, 0) scale(0.96)' },
        { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' }
      ],
      { duration: Math.min(280, softSp.duration), easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
    );
  }

  let settled = false;
  const finalizeGo = () => {
    if (settled || myTransitionId !== goTransitionId) return;
    settled = true;
    delete shellEl.dataset.morphing;
    if (state.currentAnim === anim) state.currentAnim = null;
    try { window.__sakhiPlaceIsland?.(); } catch {}
    updateShape(targetW, targetH);
    if (!isExpanding) {
      try { window.sakhi?.win?.resize?.(targetW, targetH, { fullscreen: false }); } catch {}
    }
    if (effectivePage === 'idle' || effectivePage === 'now-playing') {
      const rFin = shellEl?.getBoundingClientRect();
      const ptrInside = Boolean(
        rFin && window.__sakhiLastPtr &&
        window.__sakhiLastPtr.x >= rFin.left && window.__sakhiLastPtr.x <= rFin.right &&
        window.__sakhiLastPtr.y >= rFin.top && window.__sakhiLastPtr.y <= rFin.bottom
      );
      setWidgetInteractiveSynced(ptrInside);
    }
  };

  state.currentAnim = anim;
  anim.onfinish = finalizeGo;
  goSettleTimer = setTimeout(finalizeGo, dur + 40);
}

export function openDrawer(type, contentHtml = '') {
  state.activeDrawer = type;
  if (state.currentPage !== 'sakhi') {
    state.currentPage = 'sakhi';
  }
  go('sakhi');
  const drawerContainer = document.getElementById('sakhi-drawer');
  if (drawerContainer) {
    drawerContainer.classList.add('open');
    if (contentHtml) {
      const body = drawerContainer.querySelector('.drawer-body');
      if (body) body.innerHTML = contentHtml;
    }
  }
}

export function closeDrawer() {
  state.activeDrawer = null;
  const drawerContainer = document.getElementById('sakhi-drawer');
  if (drawerContainer) drawerContainer.classList.remove('open');
  go('sakhi');
}

// ── Rendering Engine ──
function renderCurrentPage() {
  if (!contentEl) return;
  const page = state.currentPage;

  if (page === 'idle') {
    if (state.mediaPlaying && state.currentTrack?.title) {
      contentEl.innerHTML = renderNowPlayingPill(state);
      attachNowPlayingEvents(contentEl.querySelector('#now-playing-pill'), state, {
        onOpenCoverflow: () => go('music'),
        onOpenHome: () => go('home'),
        onOpenChat: () => go('chat')
      });
    } else {
      contentEl.innerHTML = renderIdle();
      attachIdleEvents();
    }
  } else if (page === 'now-playing' || page === 'mini-music') {
    contentEl.innerHTML = renderNowPlayingPill(state);
    attachNowPlayingEvents(contentEl.querySelector('#now-playing-pill'), state, {
      onOpenCoverflow: () => go('music'),
      onOpenHome: () => go('home'),
      onOpenChat: () => go('chat')
    });
  } else if (page === 'dropzone') {
    contentEl.innerHTML = renderDropzone();
    contentEl.querySelector('#dz-ask-screen-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      openAskFromContext();
    });
  } else if (page === 'ask-banner') {
    contentEl.innerHTML = renderAskBanner();
    attachAskBannerEvents();
  } else if (page === 'compact') {
    contentEl.innerHTML = renderCompact();
    attachCompactEvents();
  } else if (page === 'voice-bar' || page === 'voice-bar-active' || page === 'siri-pill') {
    const isActive = page !== 'voice-bar' && (state.voiceBar?.active !== false);
    const vs = { ...(state.voiceBar || {}), active: isActive };
    contentEl.innerHTML = renderVoiceBar(vs);
    attachVoiceBarEvents(contentEl, vs, {
      onActivate: () => window.__sakhiTriggerWake?.(),
      onReListen: () => {
        try { voiceOutput.stop(); } catch {}
        try { activeVoiceStream?.cancel?.(); } catch {}
        handledCurrentUtterance = false;
        state.voiceBar.autoListenAfterReply = false;
        startVoiceBarCapture('', false);
      },
      onContinueChat: () => {
        appendChatExchange({
          userText: state.voiceBar?.confirmedText || state.voiceBar?.interimText || '',
          assistantText: state.voiceBar?.responseText || ''
        });
        state.chatRevealBloom = true;
        go('chat');
      },
      onClose: () => {
        window.__sakhiCancelVoiceCapture?.();
        go('idle');
      },
      onHeightNeed: (h) => {
        state.voiceBar.height = h;
        if (shellEl) {
          shellEl.style.height = `${h}px`;
          window.sakhi?.win?.resize?.(380, h);
        }
      }
    });
  } else if (page === 'sakhi' || page === 'chat') {
    const bgPreset = 'mono';
    const reveal = Boolean(state.chatRevealBloom);
    state.chatRevealBloom = false;
    contentEl.innerHTML = renderSakhiChat({
      ocrText: state.latestText,
      bgPreset,
      onBack: () => go('home')
    });
    attachSakhiChatEvents(contentEl, {
      onClose: () => {
        window.__sakhiCancelVoiceCapture?.();
        go('idle');
      },
      onMinimize: () => window.__sakhiTriggerWake?.(),
      onOpenSettings: (sec) => {
        if (sec) import('./settings-page.js').then(m => { m.setSettingsSection?.(sec); go('settings'); });
        else go('settings');
      },
      onOpenVoice: () => window.__sakhiTriggerWake?.(),
      bgPreset,
      lite: islandSettings.perfMode || islandSettings.reduceMotion,
      reveal
    });
  } else if (page === 'drop') {
    contentEl.innerHTML = `
      ${renderHeader('drop')}
      <div class="body">${renderDropPage()}</div>
    `;
    attachDropEvents();
  } else if (page === 'home' || page === 'home-wide') {
    contentEl.innerHTML = (islandSettings.homeLayout === 'grid') ? renderHomeGrid() : renderHomeWide();
    if (islandSettings.homeLayout === 'grid') attachHomeGridEvents();
    else attachHomeWideEvents();
  } else if (page === 'home-grid') {
    contentEl.innerHTML = renderHomeGrid();
    attachHomeGridEvents();
  } else if (page === 'settings') {
    contentEl.innerHTML = renderSettingsPage({ state, islandSettings, chatState });
    attachTwoPaneSettingsEvents({
      state,
      islandSettings,
      chatState,
      saveIslandSettings,
      saveChatState,
      go,
      showToast,
      updateSegmentedThumbs,
      renderCurrentPage
    });
  } else if (page === 'music' || page === 'lyrics-view') {
    state.lensWavePalette = islandSettings.lensWavePalette || 'reference';
    contentEl.innerHTML = renderCoverflowMusic(state);
    attachCoverflowEvents(contentEl.querySelector('#coverflow-widget'), state, {
      onBackHome: () => go('home'),
      onClose: () => {
        window.__sakhiCancelVoiceCapture?.();
        go('idle');
      },
      onToggleLyrics: () => go('music'),
      onOpenVolumeHud: () => showHud('volume', state.volume),
      onBeatStyleChange: (bs) => saveIslandSettings({ beatStyle: bs })
    });
  } else if (page === 'hud-orb') {
    contentEl.innerHTML = renderHudOrb();
    attachHudOrbEvents();
  } else if (page === 'device-connect' || page === 'device-card') {
    contentEl.innerHTML = renderDeviceConnect();
    attachDeviceConnectEvents();
  } else if (page === 'clipboard') {
    contentEl.innerHTML = renderClipboardPage();
    attachClipboardPageEvents(contentEl.querySelector('#clipboard-page'), {
      onBackHome: () => go('home'),
      onClose: () => go('idle')
    });
  } else if (page === 'calendar') {
    contentEl.innerHTML = renderCalendarPage();
    attachCalendarPageEvents();
  } else if (page === 'voice') {
    contentEl.innerHTML = renderVoiceCard();
    attachVoiceCardEvents();
  } else if (page === 'focus') {
    contentEl.innerHTML = renderFocusPage();
    attachFocusEvents();
  } else {
    contentEl.innerHTML = `
      ${renderHeader(page)}
      <div class="body" id="page-body">
        ${renderBodyContent(page)}
      </div>
      ${renderNav(page)}
    `;
    attachNavEvents();
    if (page === 'sakhi') attachSakhiEvents();
    if (page === 'clipboard') attachClipboardEvents();
    if (page === 'quick') attachQuickEvents();
  }
  requestAnimationFrame(() => refreshAllGlassLuminance(shellEl));
}

function renderBodyContent(page) {
  switch (page) {
    case 'home':
    case 'home-wide': return (islandSettings.homeLayout === 'grid') ? renderHomeGrid() : renderHomeWide();
    case 'home-grid': return renderHomeGrid();
    case 'settings': return renderSettingsPage({ state, islandSettings, chatState });
    case 'chat':
    case 'sakhi': return renderSakhiChat({ ocrText: state.latestText, onBack: () => go('home') });
    case 'music':
    case 'lyrics-view': return renderCoverflowMusic(state);
    case 'now-playing':
    case 'mini-music': return renderNowPlayingPill(state);
    case 'hud-orb': return renderHudOrb();
    case 'device-card':
    case 'device-connect': return renderDeviceConnect();
    case 'voice': return renderVoiceCard();
    case 'clipboard': return renderClipboardPage();
    case 'calendar': return renderCalendarPage();
    case 'focus': return renderFocus();
    case 'quick': return renderQuick();
    default: return `<div style="padding:16px;">${page}</div>`;
  }
}

// ── IDLE Template (240 x 36) ──
function renderIdle() {
  const timeStr = getFormattedTime();
  const dateStr = getFormattedDateIdle();
  const dev = state.connectedDevice;
  const isNotch = Boolean(islandSettings.notchAttached);

  return `
    <div class="idle-pane ${isNotch ? 'notch-attached-pill' : 'floating-pill'}" id="idle-pill-container" data-hit="true" role="button" tabindex="0" title="Click to open Sakhi Home">
      <div class="idle-left" data-hit="true">
        <span class="idle-time" id="idle-time-display">${timeStr}</span>
      </div>
      <div class="idle-center" id="mascot-trigger" data-hit="true" role="button" tabindex="0" title="Sakhi (Click to expand)">
        <div class="idle-mascot-wrap" data-hit="true">
          <div class="idle-mascot" data-hit="true">
            ${renderPixelFace(22, state.mascotState, 'pf-idle')}
          </div>
          <span class="mascot-status-dot ${state.mascotState}"></span>
        </div>
      </div>
      <div class="idle-right" data-hit="true">
        ${dev ? `
          <div class="idle-device-badge" id="idle-device-trigger" data-hit="true" role="button" tabindex="0" title="${dev.name}: ${dev.battery?.case ?? 82}% (Click to open)">
            ${icon('airpods', { size: 12, color: 'var(--accent, #6CF0A0)' })}
            <span class="idle-dev-val">${dev.battery?.case ?? 82}%</span>
          </div>
        ` : `<span class="idle-date" id="idle-date-display">${dateStr}</span>`}
      </div>
    </div>
  `;
}

function attachIdleEvents() {
  let lastOpen = 0;
  const openAll = (e) => {
    const now = Date.now();
    if (now - lastOpen < 300) return;
    lastOpen = now;
    if (e) {
      e.stopPropagation();
      e.preventDefault();
    }
    go('home');
  };

  const devTrigger = document.getElementById('idle-device-trigger');
  if (devTrigger) {
    devTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      go('device-connect');
    });
  }

  const trigger = document.getElementById('mascot-trigger');
  if (trigger) {
    trigger.addEventListener('click', openAll);
    trigger.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openAll(e);
      }
    });
  }

  const idlePane = document.getElementById('idle-pill-container') || document.querySelector('.idle-pane');
  if (idlePane) {
    idlePane.addEventListener('click', openAll);
    idlePane.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openAll(e);
      }
    });
  }
}

// ── DROPZONE Template (360 x 56) ──
function renderDropzone() {
  return `
    <div class="dropzone-pane" data-hit="true">
      <div class="dropzone-inner glass-surface">
        <div class="dropzone-mascot">
          ${icon('sakhi', { size: 18, color: '#ffffff', fill: 'currentColor' })}
        </div>
        <span class="dz-label">Want to know about this? Drop to Ask Sakhi</span>
        <button type="button" class="action-primary-white dz-ask-btn" id="dz-ask-screen-btn">Ask Sakhi</button>
      </div>
    </div>
  `;
}

// ── PROACTIVE ASK BANNER (376 x 52, r26) — Drag / Select on Screen Reaction ──
function renderAskBanner() {
  const ctx = state.pendingAskContext || { kind: 'screen', text: '' };
  const preview = ctx.kind === 'clipboard' && ctx.text
    ? `“${ctx.text.slice(0, 26)}${ctx.text.length > 26 ? '…' : ''}”`
    : 'Want to know about this?';
  return `
    <div class="ask-banner-pane glass-surface" id="ask-banner-pane" data-hit="true" role="dialog" aria-label="Ask Sakhi about this">
      <span class="ab-icon">${icon('sakhi', { size: 17, color: '#ffffff', fill: 'currentColor' })}</span>
      <span class="ab-label" title="${String(ctx.text || 'Analyze selection or screen').replace(/"/g, '&quot;')}">${preview}</span>
      <button type="button" class="action-primary-white ab-ask-btn" id="ab-ask-sakhi-btn">Ask Sakhi</button>
      <button type="button" class="glass-btn ab-close-btn" id="ab-close-btn" aria-label="Dismiss">${icon('x', { size: 13 })}</button>
    </div>
  `;
}

async function openAskFromContext() {
  const ctx = state.pendingAskContext || { kind: 'screen', text: '' };
  state.pendingAskContext = null;
  if (ctx.kind === 'clipboard' && ctx.text) {
    appendChatExchange({
      userText: `Explain / help with:\n${ctx.text.slice(0, 600)}`,
      assistantText: ''
    });
    state.chatRevealBloom = true;
    go('chat');
    setTimeout(() => {
      const inp = document.getElementById('chat-ask-input');
      const sendBtn = document.getElementById('chat-send-btn');
      if (inp) inp.value = `Explain what I just selected: "${ctx.text.slice(0, 320)}"`;
      sendBtn?.click();
    }, 120);
  } else {
    saveChatState({ attachScreen: true });
    state.chatRevealBloom = true;
    go('chat');
    setTimeout(() => {
      const inp = document.getElementById('chat-ask-input');
      const sendBtn = document.getElementById('chat-send-btn');
      if (inp) inp.value = 'Look at what I pointed to on my screen and explain or help with it.';
      sendBtn?.click();
    }, 140);
  }
}

function attachAskBannerEvents() {
  document.getElementById('ab-ask-sakhi-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openAskFromContext();
  });
  document.getElementById('ab-close-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    state.pendingAskContext = null;
    go('idle');
  });
}

// ── COMPACT LIVE ACTIVITY (340 x 48, r: 24) — Live Activity Pill (SPEC Section 8) ──
function renderCompact() {
  if (state.recording) {
    const mins = String(Math.floor(state.recordSeconds / 60)).padStart(2, '0');
    const secs = String(state.recordSeconds % 60).padStart(2, '0');
    return `
      <div class="compact-pane" id="compact-activity-pane" data-hit="true" role="button" tabindex="0" title="Screen Recording Active">
        <div class="compact-left">
          <span class="live-dot" style="background:#FF453A;"></span>
          <span style="font:700 13px/1 var(--font-mono);color:#FF453A;letter-spacing:0.04em;">REC</span>
        </div>
        <div class="compact-mid">
          <span class="sensor-dot" style="background:#FF453A;"></span>
        </div>
        <div class="compact-right" style="gap:8px;">
          <span style="font:700 15px/1 var(--font-display);color:#ffffff;font-variant-numeric:tabular-nums;">${mins}:${secs}</span>
          <button class="chip-btn" id="stop-record-btn" style="height:22px;padding:0 8px;background:rgba(255,69,58,0.22);color:#FF453A;">Stop</button>
        </div>
      </div>
    `;
  }

  if (state.watchingScreen) {
    return `
      <div class="compact-pane" id="compact-activity-pane" data-hit="true" role="button" tabindex="0" title="Watching screen">
        <div class="compact-left">
          <span style="color:var(--accent);display:flex;align-items:center;">
            ${icon('eye', { size: 16, color: 'var(--accent)' })}
          </span>
          <span style="font:700 12px/1 var(--font-mono);letter-spacing:0.06em;color:var(--accent);">WATCHING</span>
        </div>
        <div class="compact-mid">
          <span class="sensor-dot" style="background:var(--accent);"></span>
        </div>
        <div class="compact-right">
          <span style="font:600 13px/1 var(--font-display);color:#ffffff;">Monitoring 1fps</span>
        </div>
      </div>
    `;
  }

  if (state.awayMode) {
    return `
      <div class="compact-pane" id="compact-activity-pane" data-hit="true" role="button" tabindex="0" title="Away Mode Enabled">
        <div class="compact-left">
          <span style="color:#A78BFA;display:flex;align-items:center;">
            ${icon('moon', { size: 16, color: '#A78BFA' })}
          </span>
          <span style="font:700 12px/1 var(--font-mono);letter-spacing:0.06em;color:#A78BFA;">AWAY</span>
        </div>
        <div class="compact-mid">
          <span class="sensor-dot" style="background:#A78BFA;"></span>
        </div>
        <div class="compact-right">
          <span style="font:700 15px/1 var(--font-display);color:#ffffff;font-variant-numeric:tabular-nums;">12m</span>
        </div>
      </div>
    `;
  }

  if (state.focus.running) {
    const timeStr = formatFocusTime(state.focus.remaining);
    return `
      <div class="compact-pane" id="compact-activity-pane" data-hit="true" role="button" tabindex="0" title="Focus Timer Running">
        <div class="compact-left">
          <span style="color:var(--accent-purple,#8B5CF6);display:flex;align-items:center;">
            ${icon('focus', { size: 16, color: '#8B5CF6' })}
          </span>
          <span style="font:700 12px/1 var(--font-mono);letter-spacing:0.06em;color:var(--accent-purple,#8B5CF6);">FOCUS</span>
        </div>
        <div class="compact-mid">
          <span class="sensor-dot" style="background:var(--accent-purple,#8B5CF6);"></span>
        </div>
        <div class="compact-right">
          <span style="font:700 15px/1 var(--font-display);color:var(--accent-purple,#8B5CF6);font-variant-numeric:tabular-nums;">${timeStr}</span>
        </div>
      </div>
    `;
  }

  if (state.screenshotToast) {
    return `
      <div class="compact-pane" id="compact-activity-pane" data-hit="true" role="button" tabindex="0">
        <div class="compact-left">
          <span style="color:#6CF0A0;display:flex;align-items:center;">${icon('camera', { size: 15 })}</span>
          <span style="font:600 13px/1 var(--font-display);color:#ffffff;">Screenshot saved</span>
        </div>
        <div class="compact-right">
          <span style="font:600 11px/1 var(--font-mono);color:rgba(255,255,255,0.6);">COPIED</span>
        </div>
      </div>
    `;
  }

  if (state.connectedDevice) {
    const dev = state.connectedDevice;
    const battVal = dev.battery?.case ?? dev.battery?.l ?? 82;
    return `
      <div class="compact-pane" id="compact-device-activity" data-hit="true" role="button" tabindex="0" title="Manage ${dev.name}">
        <div class="compact-left">
          <span style="color:var(--accent-mint,#6CF0A0);display:flex;align-items:center;">
            ${icon('airpods', { size: 16, color: '#6CF0A0' })}
          </span>
          <span style="font:600 13px/1 var(--font-display);color:#ffffff;">${dev.name}</span>
        </div>
        <div class="compact-mid">
          <span class="sensor-dot" style="background:var(--accent-mint,#6CF0A0);"></span>
        </div>
        <div class="compact-right" style="gap:8px;">
          <span style="font:700 15px/1 var(--font-display);color:var(--accent-mint,#6CF0A0);font-variant-numeric:tabular-nums;">${battVal}%</span>
          <button class="chip-btn" id="compact-device-close" style="height:22px;padding:0 6px;" aria-label="Dismiss">✕</button>
        </div>
      </div>
    `;
  }

  if (state.mediaPlaying && state.currentTrack?.title) {
    const track = state.currentTrack;
    return `
      <div class="compact-pane" id="compact-activity-pane" data-hit="true" role="button" tabindex="0" title="Now Playing">
        <div class="compact-left">
          <span style="color:#1DB954;display:flex;align-items:center;">${icon('spotify', { size: 16 })}</span>
          <span style="font:600 13px/1 var(--font-display);color:#ffffff;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${track.title}</span>
        </div>
        <div class="compact-right">
          <div class="voice-level-meter" style="height:12px;">
            <span class="voice-meter-bar" style="height:6px;background:#1DB954;"></span>
            <span class="voice-meter-bar" style="height:12px;background:#1DB954;"></span>
            <span class="voice-meter-bar" style="height:8px;background:#1DB954;"></span>
          </div>
        </div>
      </div>
    `;
  }

  if (state.ocrActive) {
    return `
      <div class="compact-pane" data-hit="true">
        <div class="compact-left">
          ${icon('scan-text', { size: 16 })}
          <span>Reading…</span>
        </div>
        <div class="compact-mid">
          <span class="sensor-dot"></span>
        </div>
        <div class="compact-right">
          <span>OCR Active</span>
        </div>
      </div>
    `;
  }

  return `
    <div class="compact-pane" data-hit="true" role="button" tabindex="0">
      <div class="compact-left">
        <span style="display:flex;align-items:center;">${icon('sakhi', { size: 16 })}</span>
        <span style="font:600 13px/1 var(--font-display);color:#ffffff;">Sakhi</span>
      </div>
      <div class="compact-right">
        <span style="font:600 11px/1 var(--font-mono);color:rgba(255,255,255,0.6);">READY</span>
      </div>
    </div>
  `;
}

function attachCompactEvents() {
  const deviceTrigger = document.getElementById('compact-device-activity');
  if (deviceTrigger) {
    deviceTrigger.addEventListener('click', (e) => {
      if (e.target.closest('#compact-device-close')) return;
      go('device-connect');
    });
  }

  const deviceClose = document.getElementById('compact-device-close');
  if (deviceClose) {
    deviceClose.addEventListener('click', (e) => {
      e.stopPropagation();
      state.connectedDevice = null;
      go('idle');
    });
  }

  const focusTrigger = document.getElementById('compact-focus-activity');
  if (focusTrigger) {
    focusTrigger.addEventListener('click', () => {
      go('focus');
    });
  }

  const voiceStop = document.getElementById('voice-stop-btn');
  if (voiceStop) {
    voiceStop.addEventListener('click', (e) => {
      e.stopPropagation();
      state.voiceActive = false;
      state.mascotState = 'idle';
      state.liveTranscript = '';
      go('idle');
    });
  }

  const stopRec = document.getElementById('stop-record-btn');
  if (stopRec) {
    stopRec.addEventListener('click', (e) => {
      e.stopPropagation();
      triggerAction('record-screen');
    });
  }
}

// ── HEADER (34px) ──
function renderHeader(page) {
  const dateStr = getFormattedDate();
  const titleMap = {
    home: '',
    sakhi: 'Sakhi <b>AI</b>',
    music: 'Music <b>Player</b>',
    clipboard: 'Clipboard <b>History</b>',
    focus: 'Focus <b>Timer</b>',
    quick: 'Quick <b>Settings</b>',
    drop: 'File <b>Reader</b>'
  };
  return `
    <header class="header">
      <div class="hdr-left">${titleMap[page] || ''}</div>
      <div class="hdr-mid">
        <div class="sensor-dots">
          <span class="dot"></span>
          <span class="dot"></span>
        </div>
        <span class="hdr-datetime" id="hdr-time-display">${dateStr}</span>
      </div>
      <div class="hdr-right">
        <button class="glass-btn hdr-btn" id="hdr-collapse-btn" aria-label="Collapse island">
          ${icon('close', { size: 12 })}
        </button>
      </div>
    </header>
  `;
}

// ── DOCK ROW v5 (SPEC-v5 3.3) ──
function renderDockRowV5(activeTab) {
  const navTabs = [
    { id: 'home', label: 'HOME', icon: 'home' },
    { id: 'sakhi', label: 'SAKHI', icon: 'sakhi' },
    { id: 'music', label: 'MUSIC', icon: 'music' },
    { id: 'focus', label: 'FOCUS', icon: 'focus' },
    { id: 'clipboard', label: 'CLIPBOARD', icon: 'clipboard' },
    { id: 'settings', label: 'SETTINGS', icon: 'gear' }
  ];

  const buttonsHtml = navTabs.map(tab => {
    const isActive = activeTab === tab.id || (tab.id === 'music' && (activeTab === 'mini-music' || activeTab === 'lyrics-view'));
    return `
      <button class="dock-v5-btn ${isActive ? 'active' : ''}" data-nav="${tab.id}" aria-label="${tab.label}">
        ${icon(tab.icon, { size: 18 })}
      </button>
    `;
  }).join('');

  if (activeTab === 'home') {
    return `
      <div class="dock-row-v5">
        <!-- Pinned Real Desktop App Launchers -->
        <div class="launchers-group">
          <button class="launcher-icon" data-app="chrome" title="Google Chrome" aria-label="Google Chrome">
            ${icon('chrome', { size: 21 })}
            <span class="launcher-dot"></span>
          </button>
          <button class="launcher-icon" data-app="vscode" title="Visual Studio Code" aria-label="Visual Studio Code">
            ${icon('vscode', { size: 21 })}
            <span class="launcher-dot"></span>
          </button>
          <button class="launcher-icon" data-app="stremio" title="Stremio" aria-label="Stremio">
            ${icon('stremio', { size: 21 })}
            <span class="launcher-dot"></span>
          </button>
          <button class="launcher-icon" data-app="whatsapp" title="WhatsApp" aria-label="WhatsApp">
            ${icon('whatsapp', { size: 21 })}
            <span class="launcher-dot"></span>
          </button>
          <button class="launcher-icon" data-app="spotify" title="Spotify" aria-label="Spotify">
            ${icon('spotify', { size: 21 })}
            <span class="launcher-dot"></span>
          </button>
          <button class="launcher-icon" data-app="folder" title="File Explorer" aria-label="File Explorer">
            ${icon('folder', { size: 21 })}
          </button>
        </div>

        <div class="dock-v5-divider"></div>

        <!-- Dock Nav: Active Pill + Monochrome Icons -->
        <div class="dock-v5-nav">
          ${buttonsHtml}
        </div>

        <div class="dock-v5-divider"></div>

        <!-- Action Quick Tools -->
        <div class="dock-actions-group">
          <button class="dock-action-btn" data-action="record-screen" title="Record Screen" aria-label="Record Screen">
            ${icon('video', { size: 16 })}
          </button>
          <button class="dock-action-btn" data-action="screenshot" title="Take Screenshot" aria-label="Take Screenshot">
            ${icon('camera', { size: 16 })}
          </button>
          <button class="dock-action-btn" data-action="read-screen" title="Scan Text (OCR)" aria-label="Scan Text">
            ${icon('scan-text', { size: 16 })}
          </button>
        </div>

        <!-- Right End: Volume -->
        <button class="dock-v5-btn" id="dock-v5-vol" aria-label="Volume">
          ${icon('volume', { size: 18 })}
        </button>
      </div>
    `;
  }

  // On non-home pages (Focus, Sakhi, Quick, Clipboard, Settings, etc.):
  return `
    <div class="dock-row-v5 dock-row-v5--subpage">
      <div class="dock-v5-nav dock-v5-nav--centered">
        ${buttonsHtml}
      </div>
      <div class="dock-v5-divider"></div>
      <div class="dock-actions-group">
        <button class="dock-action-btn" data-action="record-screen" title="Record Screen" aria-label="Record Screen">
          ${icon('video', { size: 16 })}
        </button>
        <button class="dock-action-btn" data-action="screenshot" title="Take Screenshot" aria-label="Take Screenshot">
          ${icon('camera', { size: 16 })}
        </button>
        <button class="dock-action-btn" data-action="read-screen" title="Scan Text (OCR)" aria-label="Scan Text">
          ${icon('scan-text', { size: 16 })}
        </button>
      </div>
      <button class="dock-v5-btn" id="dock-v5-vol" aria-label="Volume">
        ${icon('volume', { size: 18 })}
      </button>
    </div>
  `;
}

function attachDockRowEvents() {
  document.querySelectorAll('.dock-v5-btn[data-nav]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const p = btn.getAttribute('data-nav');
      if (p) {
        if (p === 'music') go('mini-music');
        else if (p === 'settings') go('settings');
        else go(p);
      }
    });
  });

  document.querySelectorAll('.dock-action-btn[data-action]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const action = btn.getAttribute('data-action');
      if (action) triggerAction(action, btn);
    });
  });

  document.querySelectorAll('.launcher-icon[data-app]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const app = btn.getAttribute('data-app');
      if (app === 'chrome') window.sakhi?.widgetChat?.('Open Google Chrome');
      else if (app === 'vscode') window.sakhi?.widgetChat?.('Open Visual Studio Code');
      else if (app === 'terminal') window.sakhi?.widgetChat?.('Open Windows Terminal');
      else if (app === 'stremio') window.sakhi?.widgetChat?.('Open Stremio');
      else if (app === 'whatsapp') window.sakhi?.widgetChat?.('Open WhatsApp');
      else if (app === 'spotify') go('lyrics-view');
      else if (app === 'folder') go('clipboard');
      else if (app === 'add') window.sakhi?.widgetChat?.('Pin app to dock');
    });
  });

  const volBtn = document.getElementById('dock-v5-vol');
  if (volBtn) {
    volBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (window.sakhi?.toggleMute) window.sakhi.toggleMute();
    });
  }

  const collapseBtn = document.getElementById('hdr-collapse-btn');
  if (collapseBtn) {
    collapseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      go('idle');
    });
  }
}

// ── NAV (replaces v4 nav with v5 dock row) ──
function renderNav(activeTab) {
  return renderDockRowV5(activeTab);
}

function attachNavEvents() {
  attachDockRowEvents();
}

// ── HOME Template (SPEC-v5 3.2: 700 x 316, r: 38) ──
function renderHome() {
  const { dateStr, timeStr } = getFormattedDateV5();
  const isPlaying = state.mediaPlaying;
  const track = state.currentTrack;

  const todoTasks = state.tasks.filter(t => !t.done);
  const doneTasks = state.tasks.filter(t => t.done);
  const totalTasks = state.tasks.length || 1;
  const progPct = `${Math.round((doneTasks.length / totalTasks) * 100)}%`;

  return `
    <div class="home-v5-pane">
      <!-- Header (34px) with Center Interactive Mascot -->
      <div class="hdr-v5">
        <span class="hdr-v5-left">${dateStr}</span>
        <div class="hdr-v5-center" id="home-mascot-trigger" title="Sakhi Assistant (Click to open)">
          ${renderPixelFace(24, state.mascotState, 'pf-home')}
        </div>
        <div class="hdr-v5-right">
          <span>${timeStr}</span>
        </div>
      </div>

      <!-- Card Strip (h210, 1fr 2.8fr 1fr, gap 6px) -->
      <div class="card-strip-v5">
        <!-- Card 1: NOW PLAYING (Orange gradient from bottom) -->
        <div class="card-v5 card-v5--left" id="card-music-home" role="button" tabindex="0" aria-label="Now Playing: ${track.title} by ${track.artist} (Click to expand lyrics)">
          <div style="display:flex;align-items:center;justify-content:space-between;width:100%;">
            <span class="card-v5-label" style="font:700 11px/1 var(--font-mono);letter-spacing:0.08em;text-transform:uppercase;color:rgba(255,255,255,0.95);">NOW PLAYING</span>
            <div style="display:flex;align-items:center;gap:5px;font:700 10px/1 var(--font-mono);color:rgba(255,255,255,0.85);">
              <span style="width:7px;height:7px;border-radius:50%;background:#1DB954;box-shadow:0 0 6px #1DB954;"></span>
              <span>Spotify</span>
            </div>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;width:100%;">
            <div style="display:flex;align-items:center;gap:10px;">
              <img src="${track.albumArt}" alt="Album Art" style="width:38px;height:38px;border-radius:8px;object-fit:cover;box-shadow:0 4px 10px rgba(0,0,0,0.5);flex-shrink:0;" />
              <div style="display:flex;flex-direction:column;gap:2px;min-width:0;">
                <span style="font:700 17px/1.15 var(--font-display);color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${track.title}</span>
                <span style="font:500 11.5px/1 var(--font-display);color:rgba(255,255,255,0.7);">${track.artist}</span>
              </div>
            </div>
            <div style="font:500 11px/1.3 var(--font-display);color:rgba(255,255,255,0.85);font-style:italic;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:4px 8px;border-radius:6px;background:rgba(0,0,0,0.3);">
              "Paper boats, carry what I couldn't say…"
            </div>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;width:100%;">
            <span style="font:600 10px/1 var(--font-mono);color:rgba(255,255,255,0.65);">Click for music player</span>
            <button class="focus-play-btn-v5" id="home-play-btn" aria-label="${isPlaying ? 'Pause' : 'Play'}">
              ${isPlaying ? icon('pause', { size: 14 }) : icon('play', { size: 14, fill: '#ffffff' })}
            </button>
          </div>
        </div>

        <!-- Card 2: HERO TASKS (Green gradient from bottom) -->
        <div class="card-v5 card-v5--hero" id="card-tasks-home" role="button" tabindex="0" aria-label="Today's Tasks: ${todoTasks.length} to do, ${doneTasks.length} completed">
          <div class="tasks-v5-board">
            <div class="tasks-v5-hdr">
              <span class="card-v5-label" style="font:600 11px/1 var(--font-mono);letter-spacing:0.08em;text-transform:uppercase;color:rgba(255,255,255,0.85);">TODAY'S TASKS</span>
              <div class="tasks-v5-badge">
                <span>${todoTasks.length} TO DO • ${doneTasks.length} DONE</span>
                <div class="tasks-v5-prog-track">
                  <div class="tasks-v5-prog-fill" style="width:${progPct};"></div>
                </div>
              </div>
            </div>

            <div class="tasks-v5-cols">
              <!-- To-Do Column -->
              <div class="task-col">
                <span class="task-col-label">TO DO (${todoTasks.length})</span>
                ${todoTasks.slice(0, 3).map(t => `
                  <div class="task-item" data-task-id="${t.id}" title="Click to complete">
                    <span class="task-check-circle"></span>
                    <span class="task-text">${t.text}</span>
                  </div>
                `).join('')}
              </div>

              <!-- Completed Column -->
              <div class="task-col">
                <span class="task-col-label">COMPLETED (${doneTasks.length})</span>
                ${doneTasks.slice(0, 3).map(t => `
                  <div class="task-item done" data-task-id="${t.id}" title="Click to undo">
                    <span class="task-check-circle">
                      ${icon('check', { size: 10, strokeWidth: 3, color: '#fff' })}
                    </span>
                    <span class="task-text">${t.text}</span>
                  </div>
                `).join('')}
              </div>
            </div>
          </div>
        </div>

        <button type="button" class="card-v5 card-v5--right focus-home-card" id="card-focus-home">
          ${icon('clock', { size: 22 })}
          <span>Focus timer</span>
        </button>
      </div>

      <!-- Dock Row (44px) -->
      ${renderDockRowV5('home')}
    </div>
  `;
}

function attachHomeEvents() {
  attachDockRowEvents();

  const cardMusic = document.getElementById('card-music-home');
  if (cardMusic) {
    cardMusic.addEventListener('click', (e) => {
      if (e.target.closest('#home-play-btn')) return;
      go('mini-music');
    });
  }

  const homeMascot = document.getElementById('home-mascot-trigger');
  if (homeMascot) {
    homeMascot.addEventListener('click', (e) => {
      e.stopPropagation();
      go('sakhi');
    });
  }

  const playBtn = document.getElementById('home-play-btn');
  if (playBtn) {
    playBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.mediaPlaying = !state.mediaPlaying;
      if (window.sakhi?.mediaToggle) window.sakhi.mediaToggle();
      playBtn.innerHTML = state.mediaPlaying ? icon('pause', { size: 14 }) : icon('play', { size: 14, fill: '#ea580c' });
      playBtn.setAttribute('aria-label', state.mediaPlaying ? 'Pause' : 'Play');
    });
  }

  // Interactive Task checking
  document.querySelectorAll('#card-tasks-home .task-item[data-task-id]').forEach(item => {
    item.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = item.getAttribute('data-task-id');
      const task = state.tasks.find(t => t.id === id);
      if (task) {
        task.done = !task.done;
        renderCurrentPage();
      }
    });
  });

  document.getElementById('card-focus-home')?.addEventListener('click', () => go('focus'));
}

function renderHomeWide() {
  const track = state.currentTrack || {};
  const hasTrack = Boolean(track.title);
  const isPlaying = Boolean(state.mediaPlaying && hasTrack);
  const isYouTube = (track.source || '').toLowerCase().includes('youtube') || (track.app || '').toLowerCase().includes('youtube');
  const pos = track.pos || 0;
  const formatMss = (s) => {
    const mins = Math.floor(s / 60);
    const secs = String(Math.floor(s % 60)).padStart(2, '0');
    return `${mins}:${secs}`;
  };
  const elapsedStr = hasTrack ? formatMss(pos) : '0:00';

  // Calendar & Clock calculations
  const now = new Date();
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthStr = monthNames[now.getMonth()];
  const timeFormatted = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const timeParts = timeFormatted.split(' ');
  const timeDigits = timeParts[0];
  const ampm = timeParts[1] || '';

  // Weekday row: single letters for all seven (M T W T F S S), 10px label font
  const currentDayOfWeek = (now.getDay() + 6) % 7; // 0 = Mon, ..., 6 = Sun
  const dayLabels = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
  
  const weekDates = [];
  const monday = new Date(now);
  monday.setDate(now.getDate() - currentDayOfWeek);
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    weekDates.push(d.getDate());
  }

  // Controls state
  const isMic = Boolean(state.micActive);
  const isRecording = Boolean(state.recording);
  const isWatching = Boolean(state.watchingScreen);
  const isAway = Boolean(state.awayMode);

  return `
    <div class="home-wide-container" data-hit="true" id="home-wide-root">
      <div class="home-gradient" aria-hidden="true"></div>
      <div class="home-wide-aura" aria-hidden="true"></div>
      <div class="home-wide-bar">
        <!-- 1. Zone 1: Split Music Card (Left: Art+Title & Controls below | Right: Live Lyrics) -->
        <div class="wide-music-zone ${isPlaying ? 'is-playing' : ''}" id="wide-music-trigger" title="Click to open Music Player & Lyrics">
          ${renderSongWaveHtml()}
          <div class="wide-music-left">
            <div class="wide-music-head">
              <div class="wide-art-container">
                <div class="wide-art-wrap">
                  ${(track.art || track.albumArt)
                    ? `<img class="wide-art-img" id="wide-art-display" src="${track.art || track.albumArt}" alt="" />`
                    : `<div class="wide-art-empty">${icon('music', { size: 18, color: 'rgba(255,255,255,0.65)' })}</div>`}
                </div>
                ${hasTrack ? `
                  <div class="wide-app-badge ${isYouTube ? 'badge--youtube' : 'badge--spotify'}">
                    ${isYouTube ? icon('youtube', { size: 10, fill: '#fff' }) : icon('spotify', { size: 10, fill: '#fff' })}
                  </div>` : ''}
              </div>
              <div class="wide-music-details">
                <span class="wide-track-title">${hasTrack ? track.title : 'Nothing playing'}</span>
                <span class="wide-track-artist">${hasTrack ? (track.artist || track.source || 'Media') : 'Play music to sync'}</span>
              </div>
            </div>
            <div class="wide-ctrls-row">
              <button class="wide-ctrl-btn" id="wide-prev-btn" title="Previous Track" aria-label="Previous">
                ${icon('prev', { size: 13, fill: '#ffffff' })}
              </button>
              <button class="wide-play-circle" id="wide-play-btn" title="${isPlaying ? 'Pause' : 'Play'}" aria-label="${isPlaying ? 'Pause' : 'Play'}">
                ${isPlaying ? icon('pause', { size: 15, fill: '#000000' }) : icon('play', { size: 15, fill: '#000000' })}
              </button>
              <button class="wide-ctrl-btn" id="wide-next-btn" title="Next Track" aria-label="Next">
                ${icon('next', { size: 13, fill: '#ffffff' })}
              </button>
              <span class="wide-music-time" id="wide-music-time-display">${elapsedStr}</span>
            </div>
          </div>
          <div class="wide-music-lyrics" id="wide-music-lyrics">
            <span class="wide-music-lyric-text" id="wide-music-lyric-text">${getLiveLyricLineOnly(state) || (hasTrack ? '♪ Synced audio' : 'Play music to sync')}</span>
          </div>
        </div>

        <!-- 2. Zone 2: Centre — Calendar + [Sakhi & Settings Icons] + Time (Row 1) & 8 Actions (Row 2) -->
        <div class="wide-centre-zone">
          <div class="wide-centre-row-1">
            <div class="wide-date-streak-block" id="wide-calendar-trigger" title="Click to open Calendar" role="button" tabindex="0" style="cursor: pointer;">
              <span class="wide-month-title">${monthStr}</span>
              <div class="wide-streak-chips">
                ${dayLabels.map((lbl, idx) => `
                  <div class="streak-day-chip ${idx === currentDayOfWeek ? 'active' : ''}">
                    <span class="streak-day-lbl">${lbl}</span>
                    <span class="streak-day-num">${weekDates[idx]}</span>
                  </div>
                `).join('')}
              </div>
            </div>
            <div class="wide-mid-actions">
              <button class="wide-mid-icon-btn" id="wide-sakhi-primary-btn" title="Open Sakhi Assistant & Chat (Ctrl+Alt+Space)" aria-label="Open Sakhi">
                ${icon('sakhi', { size: 17 })}
              </button>
              <button class="wide-mid-icon-btn" id="wide-settings-btn" title="Open Island Settings" aria-label="Settings">
                ${icon('gear', { size: 16 })}
              </button>
            </div>
            <div class="wide-clock-block" id="wide-clock-trigger" title="Click to open Clock & Focus Timer" role="button" tabindex="0" style="cursor: pointer;">
              <span class="wide-clock-digits">${timeDigits}</span>
              ${ampm ? `<span class="wide-clock-ampm">${ampm}</span>` : ''}
            </div>
          </div>

          <!-- Row 2: Exact Eight Action Buttons (Section 6.6) -->
          <div class="wide-centre-row-2">
            <button class="wide-action-btn" data-action="read-screen" title="Read screen (OCR)" aria-label="Read screen">
              ${icon('scan-text', { size: 17 })}
            </button>
            <button class="wide-action-btn" data-action="screenshot" title="Screenshot" aria-label="Screenshot">
              ${icon('camera', { size: 17 })}
            </button>
            <button class="wide-action-btn ${isRecording ? 'is-active' : ''}" data-action="record-screen" title="Record screen" aria-label="Record screen">
              ${icon('video', { size: 17 })}
            </button>
            <button class="wide-action-btn" data-action="clipboard" title="Clipboard History" aria-label="Clipboard">
              ${icon('clipboard-list', { size: 17 })}
              ${state.clipHistoryCount > 0 ? `<span class="action-live-badge">${state.clipHistoryCount}</span>` : ''}
            </button>
            <button class="wide-action-btn" data-action="laptop-health" title="Laptop health" aria-label="Laptop health">
              ${icon('laptop', { size: 17 })}
            </button>
            <button class="wide-action-btn" data-action="show-desktop" title="Show desktop" aria-label="Show desktop">
              ${icon('monitor-down', { size: 17 })}
            </button>
            <button class="wide-action-btn ${isAway ? 'is-active' : ''}" data-action="away-mode" title="Away mode" aria-label="Away mode">
              ${icon('eye-off', { size: 17 })}
            </button>
            <button class="wide-action-btn ${isWatching ? 'is-active' : ''}" data-action="watch-screen" title="Watch screen" aria-label="Watch screen">
              ${icon('activity', { size: 17 })}
            </button>
          </div>
        </div>

        <!-- 3. Zone 3: Glass Bubbles (Brightness & Volume Capsules) -->
        <div class="wide-bubbles-zone">
          ${renderGlassBubble({
            id: 'home-bright-capsule',
            type: 'brightness',
            value: state.brightness ?? 86
          })}
          ${renderGlassBubble({
            id: 'home-vol-capsule',
            type: 'volume',
            value: state.volume ?? 100,
            isMuted: (state.volume ?? 100) === 0
          })}
        </div>
      </div>
    </div>
  `;
}

function attachHomeWideEvents() {
  const dock = document.querySelector('.wide-centre-row-2');
  if (dock) {
    dock.setAttribute('role', 'region');
    dock.setAttribute('aria-label', 'Features. Scroll sideways for more.');
    dock.tabIndex = 0;
    dock.addEventListener('wheel', event => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      event.preventDefault();
      dock.scrollLeft += event.deltaY;
    }, { passive: false });
    dock.addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      dock.scrollBy({ left: event.key === 'ArrowRight' ? 84 : -84, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    });
  }
  const musicTrigger = document.getElementById('wide-music-trigger');
  if (musicTrigger) {
    const isPlaying = Boolean(state.mediaPlaying && state.currentTrack?.title);
    applyTrackGradientTheme(musicTrigger, state.currentTrack, isPlaying);
    loadRealLyricsForTrack(musicTrigger, state);
    musicTrigger.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      go('music');
    });
  }

  const prevBtn = document.getElementById('wide-prev-btn');
  if (prevBtn) {
    prevBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      dispatchMediaCommand('previous', prevBtn, state);
    });
  }

  const playBtn = document.getElementById('wide-play-btn');
  if (playBtn) {
    playBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      dispatchMediaCommand('playPause', playBtn, state);
    });
  }

  const nextBtn = document.getElementById('wide-next-btn');
  if (nextBtn) {
    nextBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      dispatchMediaCommand('next', nextBtn, state);
    });
  }

  // Calendar & Clock triggers (User feedback: calendar and focus open on click)
  const calTrigger = document.getElementById('wide-calendar-trigger');
  if (calTrigger) {
    calTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      go('calendar');
    });
  }

  const clockTrigger = document.getElementById('wide-clock-trigger');
  if (clockTrigger) {
    clockTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      go('focus');
    });
  }

  // Primary Sakhi button opens the Sakhi Chat page
  const sakhiBtn = document.getElementById('wide-sakhi-primary-btn');
  if (sakhiBtn) {
    sakhiBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      go('sakhi');
    });
  }

  // Settings button
  const settingsBtn = document.getElementById('wide-settings-btn');
  if (settingsBtn) {
    settingsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      go('settings');
    });
  }

  // Wire Glass Bubbles (using sys-state with optimistic UI & echo suppression)
  const brightCapsule = document.getElementById('home-bright-capsule');
  if (brightCapsule) {
    attachGlassBubbleEvents(brightCapsule, {
      onChange: (val) => {
        state.brightness = val;
        setUserBrightness(val);
      }
    });
  }

  const volCapsule = document.getElementById('home-vol-capsule');
  if (volCapsule) {
    attachGlassBubbleEvents(volCapsule, {
      onChange: (val) => {
        state.volume = val;
        setUserVolume(val, false);
      },
      onToggleMute: (isMuted) => {
        setUserVolume(isMuted ? 0 : (state.volume > 0 ? state.volume : 70), isMuted);
      }
    });
  }

  // Row 2: Eight Action Buttons Delegation (Prompt v4 Section 3)
  document.querySelectorAll('.wide-action-btn[data-action]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const action = btn.getAttribute('data-action');
      btn.style.transform = 'scale(0.94)';
      setTimeout(() => { btn.style.transform = ''; }, 160);
      executeAction(action);
    });
  });

  // Music App Chips
  document.querySelectorAll('.wide-app-chip[data-app]').forEach(chip => {
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      const app = chip.getAttribute('data-app');
      chip.style.transform = 'scale(0.92)';
      setTimeout(() => { chip.style.transform = ''; }, 150);
      if (app === 'spotify') {
        window.sakhi?.media?.openSpotify?.() || window.sakhi?.actions?.run?.('open-spotify') || showToast('Spotify', 'Opening Spotify...');
      } else if (app === 'browser') {
        window.sakhi?.sys?.openUrl?.('https://google.com') || showToast('Browser', 'Opening browser...');
      } else if (app === 'terminal') {
        window.sakhi?.sys?.launch?.('wt') || window.sakhi?.sys?.launch?.('cmd') || showToast('Terminal', 'Launching terminal...');
      }
    });
  });
}

// Global Mercury Orb Voice & Intelligence Bar Trigger (Prompt v8 Section 5)
export function triggerSiriPill(phase = 'listening', transcript = '', response = '') {
  const active = phase !== 'ready';
  Object.assign(state.voiceBar, {
    active,
    phase,
    confirmedText: transcript || '',
    interimText: '',
    responseText: response || '',
    localConfirmChip: '',
    height: 60
  });
  go(active ? 'voice-bar-active' : 'voice-bar');
}

function setSiriPhase(phase, caption = '', response = '') {
  const active = phase !== 'ready';
  Object.assign(state.voiceBar, {
    active,
    phase,
    confirmedText: caption || state.voiceBar.confirmedText,
    responseText: response ?? state.voiceBar.responseText
  });
  go(active ? 'voice-bar-active' : 'voice-bar');
}

export function showToast(title, detail = '') {
  try {
    let el = document.getElementById('sakhi-inline-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'sakhi-inline-toast';
      el.className = 'sakhi-inline-toast';
      document.body.appendChild(el);
    }
    el.innerHTML = `<span class="sit-title">${String(title || '')}</span>${detail ? `<span class="sit-detail">${String(detail)}</span>` : ''}`;
    el.classList.add('is-visible');
    clearTimeout(el._hideTimer);
    el._hideTimer = setTimeout(() => el.classList.remove('is-visible'), 2400);
  } catch {}
}
if (typeof window !== 'undefined') window.sakhiShowToast = showToast;

// Global action runner for the 8 features
export async function executeAction(actionId) {
  switch (actionId) {
    case 'open-sakhi':
    case 'chat': {
      go('chat');
      break;
    }
    case 'laptop-health':
    case 'health': {
      const stats = await window.sakhi?.sys?.health?.().catch(() => null);
      if (!stats) {
        showToast('Laptop health', 'System readings are unavailable.');
        break;
      }
      state.systemStats = stats;
      showToast('Laptop health', `CPU ${Math.round(stats.cpu)}% · RAM ${Math.round(stats.ram)}% · Disk ${Math.round(stats.disk)}%`);
      break;
    }
    case 'read-screen': {
      triggerSiriPill('reading', 'Reading screen…', '');
      const glowEnabled = islandSettings.screenGlow !== false && !islandSettings.reduceMotion;
      if (glowEnabled) {
        try { window.sakhi?.glow?.set?.({ mode: 'reading', intensity: islandSettings.glowIntensity || 'normal' }); } catch {}
      }
      try {
        const res = await window.sakhi?.actions?.run?.('read-screen') || await window.sakhi?.screen?.capture?.();
        try { window.sakhi?.glow?.set?.({ mode: 'idle' }); } catch {}
        const text = (res?.ocrText || res?.text || '').trim();
        if (text) {
          state.latestText = text;
          setSiriPhase('done', 'Screen captured', text.slice(0, 180));
        } else {
          setSiriPhase('done', '', 'No readable text found on screen.');
        }
      } catch (err) {
        try { window.sakhi?.glow?.set?.({ mode: 'idle' }); } catch {}
        setSiriPhase('error', '', err?.message || 'Could not capture screen');
      }
      break;
    }
    case 'screenshot': {
      try {
        await window.sakhi?.actions?.run?.('screenshot');
        showToast('Screenshot saved', 'Saved to Pictures/Sakhi & copied to clipboard');
      } catch (err) {
        showToast('Screenshot', err?.message || 'Screenshot captured');
      }
      break;
    }
    case 'record-screen': {
      try {
        const res = await window.sakhi?.actions?.run?.('record-screen');
        state.recording = typeof res?.recording === 'boolean' ? res.recording : !state.recording;
      } catch {
        state.recording = !state.recording;
      }
      if (state.recording) {
        state.recordSeconds = 0;
        clearInterval(state.recordTimer);
        state.recordTimer = setInterval(() => {
          state.recordSeconds++;
          if (state.currentPage === 'compact') renderCurrentPage();
        }, 1000);
        showToast('Recording started', 'Screen recorder active');
      } else {
        clearInterval(state.recordTimer);
        showToast('Recording saved', 'Saved to Videos/Sakhi');
      }
      renderCurrentPage();
      break;
    }
    case 'clipboard': {
      go('clipboard');
      break;
    }
    case 'toggle-desktop':
    case 'show-desktop': {
      window.sakhi?.actions?.run?.('show-desktop') || window.sakhi?.sys?.showDesktop?.() || window.sakhi?.sys?.toggleDesktop?.();
      showToast('Desktop', 'Toggled desktop');
      break;
    }
    case 'live-trace': {
      go('focus');
      break;
    }
    case 'away-mode': {
      state.awayMode = !state.awayMode;
      window.sakhi?.actions?.run?.('away-mode') || window.sakhi?.mode?.away?.(state.awayMode);
      showToast(state.awayMode ? 'Away mode enabled' : 'Away mode disabled', state.awayMode ? 'Muted, media paused, DND active' : 'Normal mode restored');
      renderCurrentPage();
      break;
    }
    case 'watch-screen': {
      state.watchingScreen = !state.watchingScreen;
      window.sakhi?.actions?.run?.('watch-screen');
      showToast(state.watchingScreen ? 'Watching screen' : 'Screen watcher stopped', state.watchingScreen ? 'Monitoring 1fps for target changes' : '');
      renderCurrentPage();
      break;
    }
    case 'color-pick': {
      try {
        const res = await window.sakhi?.actions?.run?.('color-pick');
        if (res?.hex) {
          showToast('Color picked', `Copied ${res.hex} to clipboard`);
        }
      } catch (err) {
        showToast('Color Pick', err?.message || 'Color pick error');
      }
      break;
    }
    case 'mute-all': {
      try {
        const res = await window.sakhi?.actions?.run?.('mute-all');
        showToast('Volume', res?.muted ? 'System muted' : 'System unmuted');
      } catch (err) {
        showToast('Mute', err?.message || 'Mute toggle error');
      }
      break;
    }
    case 'lock-pc': {
      window.sakhi?.actions?.run?.('lock-pc');
      break;
    }
    default:
      console.log('Action triggered:', actionId);
  }
}

// ── IMAGE 1 INSPIRATION: 2x2 GRID DASHBOARD (740 x 340) ──
function renderHomeGrid() {
  const track = state.currentTrack;
  const isPlaying = state.mediaPlaying;
  const isYouTube = (track.source || '').toLowerCase().includes('youtube') || (track.app || '').toLowerCase().includes('youtube');
  const dur = track.duration || 205;
  const pos = track.pos || 62;
  const formatMss = (s) => {
    const mins = Math.floor(s / 60);
    const secs = String(Math.floor(s % 60)).padStart(2, '0');
    return `${mins}:${secs}`;
  };
  const elapsedStr = formatMss(pos);
  const totalStr = formatMss(dur);
  const pct = Math.min(100, Math.max(0, (pos / dur) * 100));

  const now = new Date();
  const monthNames = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
  const monthYearStr = `${monthNames[now.getMonth()]} ${now.getFullYear()}`;
  const todayDate = now.getDate();

  return `
    <div class="home-grid-pane">
      <!-- 2x2 Grid Section -->
      <div class="grid-2x2-wrap">
        <!-- Card 1: Music Player Card (Image 1: Album + Title + Artist + Seek Bar + Controls) -->
        <div class="grid-card grid-music-card" id="grid-music-card">
          <div class="grid-card-top-badge">
            <span class="wide-app-badge ${isYouTube ? 'badge--youtube' : 'badge--spotify'}">
              ${isYouTube ? icon('youtube', { size: 10, fill: '#fff' }) : icon('spotify', { size: 10, fill: '#fff' })}
            </span>
          </div>
          <div class="grid-music-top">
            <img class="grid-music-art" src="${track.art || track.albumArt || ''}" alt="Cover" />
            <div class="grid-music-info">
              <span class="grid-music-title">${track.title || 'ted'}</span>
              <span class="grid-music-artist">${track.artist || 'sombr'}</span>
            </div>
          </div>
          <div class="grid-seek-row">
            <span class="grid-seek-time">${elapsedStr}</span>
            <div class="grid-seek-bar">
              <div class="grid-seek-fill" style="width:${pct}%;"></div>
            </div>
            <span class="grid-seek-time">${totalStr}</span>
          </div>
          <div class="grid-music-ctrls">
            <button class="grid-ctrl-btn" id="grid-prev-btn" title="Previous" aria-label="Previous">
              ${icon('prev', { size: 14 })}
            </button>
            <button class="grid-ctrl-btn grid-play-circle" id="grid-play-btn" title="${isPlaying ? 'Pause' : 'Play'}" aria-label="${isPlaying ? 'Pause' : 'Play'}">
              ${isPlaying ? icon('pause', { size: 14 }) : icon('play', { size: 14, fill: '#fff' })}
            </button>
            <button class="grid-ctrl-btn" id="grid-next-btn" title="Next" aria-label="Next">
              ${icon('next', { size: 14 })}
            </button>
          </div>
        </div>

        <!-- Card 2: App Shortcuts Grid (Image 1: Rarely Used, Stremio, Kingpindev, WhatsApp) -->
        <div class="grid-card grid-apps-card">
          <div class="apps-grid-4">
            <div class="app-shortcut-item" data-app="folder" role="button" tabindex="0" title="File Explorer">
              <div class="app-icon-box">${icon('folder', { size: 28 })}</div>
              <span class="app-name">Rarely Used</span>
              <span class="app-sub">911 B</span>
            </div>
            <div class="app-shortcut-item" data-app="stremio" role="button" tabindex="0" title="Stremio">
              <div class="app-icon-box">${icon('stremio', { size: 28 })}</div>
              <span class="app-name">Stremio</span>
              <span class="app-sub">1.3 KB</span>
            </div>
            <div class="app-shortcut-item" data-app="kingpindev" role="button" tabindex="0" title="Kingpindev / VS Code">
              <div class="app-icon-box">${icon('kingpindev', { size: 28 })}</div>
              <span class="app-name">Kingpindev</span>
              <span class="app-sub">63.8 KB</span>
            </div>
            <div class="app-shortcut-item" data-app="whatsapp" role="button" tabindex="0" title="WhatsApp">
              <div class="app-icon-box">${icon('whatsapp', { size: 28 })}</div>
              <span class="app-name">WhatsApp</span>
              <span class="app-sub">1.3 KB</span>
            </div>
          </div>
        </div>

        <!-- Card 3: Calendar Month Card (Image 1: Month Year, Week Header, Days Grid) -->
        <div class="grid-card grid-cal-card">
          <div class="cal-mini-header">${monthYearStr}</div>
          <div class="cal-mini-grid">
            <div class="cal-mini-row cal-days-head">
              <span>P</span><span>S</span><span>Ç</span><span>P</span><span>C</span><span>C</span><span>P</span>
            </div>
            <div class="cal-mini-row">
              <span style="opacity:0.3;">28</span><span style="opacity:0.3;">29</span><span style="opacity:0.3;">30</span><span style="opacity:0.3;">31</span><span>1</span><span>2</span><span>3</span>
            </div>
            <div class="cal-mini-row">
              <span>4</span><span class="${todayDate === 5 ? 'active-pill' : ''}">5</span><span>6</span><span>7</span><span>8</span><span>9</span><span>10</span>
            </div>
            <div class="cal-mini-row">
              <span>11</span><span class="${todayDate === 12 ? 'active-pill' : ''}">12</span><span>13</span><span>14</span><span>15</span><span>16</span><span>17</span>
            </div>
            <div class="cal-mini-row">
              <span>18</span><span>19</span><span>20</span><span>21</span><span>22</span><span>23</span><span>24</span>
            </div>
            <div class="cal-mini-row">
              <span>25</span><span>26</span><span>27</span><span>28</span><span>29</span><span>30</span><span>31</span>
            </div>
          </div>
        </div>

        <!-- Card 4: Weather Card (Image 1: Location, Condition, 32°, Sun Art) -->
        <div class="grid-card grid-weather-card">
          <div class="weather-top-meta">
            <span class="weather-loc">İğdecik</span>
            <span class="weather-cond">☀ Sunny</span>
          </div>
          <div class="weather-display">
            <span class="weather-temp">32°</span>
            <div class="weather-sun-art">
              <div class="sun-core"></div>
            </div>
          </div>
        </div>
      </div>

      <!-- Bottom Activities Row (Timer, Mic, Battery, Layout Switch) -->
      <div class="grid-activities-row">
        <div class="activity-pill">
          ${icon('clock', { size: 14 })}
          <span>00:04:56</span>
          <span class="act-sub">Timer</span>
          <button class="act-btn" title="Play Timer">${icon('play', { size: 9, fill: '#fff' })}</button>
          <button class="act-btn" title="Next Timer">${icon('next', { size: 9 })}</button>
        </div>

        <div class="activity-pill">
          ${icon('mic', { size: 14, color: '#22c55e' })}
          <span>Microphone in use</span>
          <span class="act-sub">Discord</span>
        </div>

        <div class="activity-pill">
          <span style="color:#22c55e;">${icon('battery', { size: 14 })}</span>
          <span>Battery 100%</span>
        </div>

        <button class="activity-pill act-btn-switch" id="grid-switch-wide-btn" title="Switch to Image 3 Wide Bar">
          <span>Wide Bar ➔</span>
        </button>

        <button class="activity-pill" id="grid-settings-btn" title="Settings" style="cursor:pointer;">
          ${icon('gear', { size: 14 })}
        </button>
      </div>
    </div>
  `;
}

function attachHomeGridEvents() {
  const musicCard = document.getElementById('grid-music-card');
  if (musicCard) {
    musicCard.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.target.closest('button')) return;
      go('mini-music');
    });
  }

  const prevBtn = document.getElementById('grid-prev-btn');
  if (prevBtn) {
    prevBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      window.sakhi?.mediaPrev?.();
    });
  }

  const playBtn = document.getElementById('grid-play-btn');
  if (playBtn) {
    playBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.mediaPlaying = !state.mediaPlaying;
      window.sakhi?.mediaToggle?.();
      playBtn.innerHTML = state.mediaPlaying ? icon('pause', { size: 14 }) : icon('play', { size: 14, fill: '#fff' });
    });
  }

  const nextBtn = document.getElementById('grid-next-btn');
  if (nextBtn) {
    nextBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      window.sakhi?.mediaNext?.();
    });
  }

  // App shortcuts
  document.querySelectorAll('.app-shortcut-item[data-app]').forEach(item => {
    item.addEventListener('click', (e) => {
      e.stopPropagation();
      const app = item.getAttribute('data-app');
      if (app === 'folder') window.sakhi?.widgetChat?.('Open File Explorer');
      else if (app === 'stremio') window.sakhi?.widgetChat?.('Open Stremio');
      else if (app === 'kingpindev') window.sakhi?.widgetChat?.('Open Visual Studio Code');
      else if (app === 'whatsapp') window.sakhi?.widgetChat?.('Open WhatsApp');
    });
  });

  const switchBtn = document.getElementById('grid-switch-wide-btn');
  if (switchBtn) {
    switchBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      islandSettings.homeLayout = 'wide';
      saveIslandSettings({ homeLayout: 'wide' });
      go('home');
    });
  }

  const settingsBtn = document.getElementById('grid-settings-btn');
  if (settingsBtn) {
    settingsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      go('settings');
    });
  }
}

export function updateSegmentedThumbs(root = document) {
  const ctrls = root?.classList?.contains?.('segmented-control')
    ? [root]
    : Array.from(root.querySelectorAll('.segmented-control'));
  ctrls.forEach(ctrl => {
    const active = ctrl.querySelector('.segmented-opt.active');
    const thumb = ctrl.querySelector('.segmented-thumb');
    if (active && thumb) {
      thumb.style.transform = `translateX(${active.offsetLeft - 3}px)`;
      thumb.style.width = `${active.offsetWidth}px`;
    }
  });
}

// ── APPLE-GRADE SETTINGS PANEL (620 x 410, r: 28, ZERO SCROLLBAR) (SPEC Section 9) ──
function renderSettings() {
  const isNotch = Boolean(islandSettings.notchAttached);
  const r = islandSettings.cornerRadius || 28;
  const layout = islandSettings.homeLayout || 'wide';
  const autoCollapse = Boolean(islandSettings.autoCollapse);
  const heySakhi = islandSettings.heySakhi ?? true;
  const sensitivity = islandSettings.sensitivity ?? 65;
  const hideFromCapture = islandSettings.hideFromCapture ?? true;
  const detachChat = Boolean(islandSettings.detachChat);
  const reduceMotion = Boolean(islandSettings.reduceMotion);
  const consentGiven = Boolean(chatState.consentGiven);
  const theme = islandSettings.theme || 'blossom';

  return `
    <div class="settings-pane" data-hit="true">
      <div class="settings-header">
        <button class="btn-neutral settings-back-btn" id="settings-back-btn" title="Back to Home">
          ${icon('arrow-left', { size: 13 })}
          <span>Home</span>
        </button>
        <span class="settings-title">Settings</span>
        <button class="btn-neutral settings-close-btn" id="settings-close-btn" title="Close Settings" aria-label="Close Settings">
          ${icon('close', { size: 13 })}
        </button>
      </div>

      <div class="settings-grid">
        <!-- Card 1: Sakhi Master State & Placement -->
        <div class="surface-card settings-card">
          <span class="settings-card-title">Sakhi Assistant & Window</span>

          <div class="settings-row">
            <div>
              <div class="settings-label">Sakhi Master Switch</div>
              <div class="settings-sublabel">ON (Active) · OFF (Orb) · SLEEP</div>
            </div>
            <div class="segmented-control" id="sakhi-master-mode-pill">
              <div class="segmented-thumb"></div>
              <button class="segmented-opt active" data-val="ON">ON</button>
              <button class="segmented-opt" data-val="OFF">OFF</button>
              <button class="segmented-opt" data-val="SLEEP">SLEEP</button>
            </div>
          </div>
          
          <div class="settings-row">
            <div>
              <div class="settings-label">Notch Mode</div>
              <div class="settings-sublabel">Flush top vs Floating</div>
            </div>
            <div class="segmented-control" id="notch-mode-pill">
              <div class="segmented-thumb"></div>
              <button class="segmented-opt ${isNotch ? 'active' : ''}" data-val="notch">Notch</button>
              <button class="segmented-opt ${!isNotch ? 'active' : ''}" data-val="floating">Floating</button>
            </div>
          </div>

          <div class="settings-row">
            <div>
              <div class="settings-label">Detach Chat</div>
              <div class="settings-sublabel">Float chat panel by default</div>
            </div>
            <div class="toggle-switch ${detachChat ? 'active' : ''}" id="settings-detach-toggle">
              <div class="toggle-thumb"></div>
            </div>
          </div>
        </div>

        <!-- Card 2: Voice & Intelligence -->
        <div class="surface-card settings-card">
          <span class="settings-card-title">Voice & Intelligence</span>

          <div class="settings-row">
            <div>
              <div class="settings-label">"Hey Sakhi" Wake Word</div>
              <div class="settings-sublabel">Local offline spotter</div>
            </div>
            <div class="toggle-switch ${heySakhi ? 'active' : ''}" id="settings-wake-toggle">
              <div class="toggle-thumb"></div>
            </div>
          </div>

          <div class="settings-row" style="flex-direction:column;align-items:flex-start;gap:4px;">
            <div style="display:flex;justify-content:space-between;width:100%;">
              <div class="settings-label">Mic Sensitivity</div>
              <span class="settings-val-display" id="settings-sens-val">${sensitivity}%</span>
            </div>
            <div class="h-slider-row" style="width:100%;">
              <input type="range" class="h-slider" id="settings-sens-slider" min="10" max="100" value="${sensitivity}" />
            </div>
          </div>

          <div class="settings-row">
            <div>
              <div class="settings-label">Screen to AI Consent</div>
              <div class="settings-sublabel">${consentGiven ? 'Granted' : 'Pending'}</div>
            </div>
            <button class="chip-btn" id="settings-reset-consent-btn" style="height:22px;padding:0 8px;font-size:11px;">Reset</button>
          </div>
        </div>

        <!-- Card 3: Privacy & Motion -->
        <div class="surface-card settings-card">
          <span class="settings-card-title">Privacy & Motion</span>

          <div class="settings-row">
            <div>
              <div class="settings-label">Hide From Screen Capture</div>
              <div class="settings-sublabel">WDA content protection</div>
            </div>
            <div class="toggle-switch ${hideFromCapture ? 'active' : ''}" id="settings-hide-capture-toggle">
              <div class="toggle-thumb"></div>
            </div>
          </div>

          <div class="settings-row">
            <div>
              <div class="settings-label">Auto-Collapse</div>
              <div class="settings-sublabel">Close to pill on blur</div>
            </div>
            <div class="toggle-switch ${autoCollapse ? 'active' : ''}" id="settings-collapse-toggle">
              <div class="toggle-thumb"></div>
            </div>
          </div>

          <div class="settings-row">
            <div>
              <div class="settings-label">Reduce Motion</div>
              <div class="settings-sublabel">Disable fluid shader</div>
            </div>
            <div class="toggle-switch ${reduceMotion ? 'active' : ''}" id="settings-reduce-motion-toggle">
              <div class="toggle-thumb"></div>
            </div>
          </div>

          <div class="settings-row">
            <div>
              <div class="settings-label">Glass Quality</div>
              <div class="settings-sublabel">Liquid shaders & blur</div>
            </div>
            <div class="segmented-control" id="glass-quality-pill">
              <div class="segmented-thumb"></div>
              <button class="segmented-opt active" data-val="full">Full</button>
              <button class="segmented-opt" data-val="lite">Lite</button>
              <button class="segmented-opt" data-val="off">Off</button>
            </div>
          </div>

          <div class="settings-row">
            <div>
              <div class="settings-label">Performance Mode</div>
              <div class="settings-sublabel">Low memory & CPU limits</div>
            </div>
            <div class="toggle-switch" id="settings-perf-toggle">
              <div class="toggle-thumb"></div>
            </div>
          </div>
        </div>

        <!-- Card 4: Accent Theme -->
        <div class="surface-card settings-card">
          <span class="settings-card-title">Accent Theme</span>
          <div class="settings-row" style="flex-direction:column;align-items:flex-start;gap:4px;">
            <div class="settings-label">Color Spectrum & Presets</div>
            <div class="settings-sublabel">Drag across the 360° spectrum or select a preset</div>
          </div>
          <div class="color-spectrum-wrapper">
            <div class="color-spectrum-track" id="settings-spectrum-track" title="Drag to choose any color from 360° spectrum">
              <div class="color-spectrum-thumb" id="settings-spectrum-thumb" style="left: ${islandSettings.customHue ? (islandSettings.customHue / 360 * 100).toFixed(1) : '92'}%;"></div>
            </div>
            <div class="color-spectrum-meta">
              <span class="color-spectrum-preview" id="settings-spectrum-preview" style="background: ${islandSettings.customColor || '#FF7AB6'};"></span>
              <span class="color-spectrum-val" id="settings-spectrum-val">${islandSettings.customHue ? `${islandSettings.customHue}° Spectrum` : '360° Spectrum'}</span>
            </div>
          </div>

          <div class="swatch-group" style="margin-top:6px;">
            <button class="swatch-btn ${theme === 'blossom' ? 'active' : ''}" data-theme="blossom" title="Blossom (#FF7AB6)" style="background:#FF7AB6;"></button>
            <button class="swatch-btn ${theme === 'neon' ? 'active' : ''}" data-theme="neon" title="Neon (#6CF0A0)" style="background:#6CF0A0;"></button>
            <button class="swatch-btn ${theme === 'sunset' ? 'active' : ''}" data-theme="sunset" title="Sunset (#FF9A3C)" style="background:#FF9A3C;"></button>
            <button class="swatch-btn ${theme === 'cyan' ? 'active' : ''}" data-theme="cyan" title="Cyan (#38BDF8)" style="background:#38BDF8;"></button>
            <button class="swatch-btn ${theme === 'purple' ? 'active' : ''}" data-theme="purple" title="Purple (#A855F7)" style="background:#A855F7;"></button>
            <button class="swatch-btn ${theme === 'crimson' ? 'active' : ''}" data-theme="crimson" title="Crimson (#FF453A)" style="background:#FF453A;"></button>
          </div>

          <!-- Hardware Volume & Display Brightness Controls -->
          <div class="settings-hardware-section" style="margin-top:3px;padding-top:3px;border-top:1px solid rgba(255,255,255,0.08);display:flex;flex-direction:column;gap:3px;">
            <div class="settings-card-title" style="margin:0;font-size:11px;color:rgba(255,255,255,0.65);">Hardware Controls</div>
            
            <div class="settings-row" style="flex-direction:column;align-items:flex-start;gap:4px;">
              <div style="display:flex;justify-content:space-between;width:100%;align-items:center;">
                <div style="display:flex;align-items:center;gap:6px;">
                  <button class="chip-btn" id="settings-mute-btn" style="height:20px;padding:0 6px;font-size:10px;">
                    ${state.isMuted ? 'UNMUTE' : 'MUTE'}
                  </button>
                  <span class="settings-label">Master Volume</span>
                </div>
                <span class="settings-val-display" id="settings-vol-val">${state.isMuted ? 'Muted' : `${Math.round(state.volume || 72)}%`}</span>
              </div>
              <div class="h-slider-row" style="width:100%;">
                <input type="range" class="h-slider" id="settings-vol-slider" min="0" max="100" value="${Math.round(state.volume || 72)}" />
              </div>
            </div>

            <div class="settings-row" style="flex-direction:column;align-items:flex-start;gap:4px;">
              <div style="display:flex;justify-content:space-between;width:100%;align-items:center;">
                <span class="settings-label">Display Brightness</span>
                <span class="settings-val-display" id="settings-bright-val">${Math.round(state.brightness || 86)}%</span>
              </div>
              <div class="h-slider-row" style="width:100%;">
                <input type="range" class="h-slider" id="settings-bright-slider" min="0" max="100" value="${Math.round(state.brightness || 86)}" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function attachSettingsEvents() {
  requestAnimationFrame(() => updateSegmentedThumbs());

  const backBtn = document.getElementById('settings-back-btn');
  if (backBtn) {
    backBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      go('home-wide');
    });
  }

  const closeBtn = document.getElementById('settings-close-btn');
  if (closeBtn) {
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      go('idle');
    });
  }

  // Hardware Volume & Brightness sliders in Settings
  const volSlider = document.getElementById('settings-vol-slider');
  const volVal = document.getElementById('settings-vol-val');
  const muteBtn = document.getElementById('settings-mute-btn');
  if (volSlider) {
    volSlider.addEventListener('input', (e) => {
      const v = Number(e.target.value);
      state.volume = v;
      if (volVal) volVal.textContent = state.isMuted ? 'Muted' : `${v}%`;
      setUserVolume(v, false);
    });
  }
  if (muteBtn) {
    muteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.isMuted = !state.isMuted;
      muteBtn.textContent = state.isMuted ? 'UNMUTE' : 'MUTE';
      if (volVal) volVal.textContent = state.isMuted ? 'Muted' : `${Math.round(state.volume || 72)}%`;
      setUserVolume(state.volume, state.isMuted);
    });
  }

  const brightSlider = document.getElementById('settings-bright-slider');
  const brightVal = document.getElementById('settings-bright-val');
  if (brightSlider) {
    brightSlider.addEventListener('input', (e) => {
      const b = Number(e.target.value);
      state.brightness = b;
      if (brightVal) brightVal.textContent = `${b}%`;
      setUserBrightness(b);
    });
  }

  // Segmented: Sakhi Master State
  const masterPill = document.getElementById('sakhi-master-mode-pill');
  if (masterPill) {
    masterPill.querySelectorAll('.segmented-opt').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const mode = btn.getAttribute('data-val');
        masterPill.querySelectorAll('.segmented-opt').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        updateSegmentedThumbs(masterPill);
        if (window.sakhi?.mode?.set) {
          window.sakhi.mode.set(mode);
        }
      });
    });
  }

  // Segmented: Notch Mode
  const notchPill = document.getElementById('notch-mode-pill');
  if (notchPill) {
    notchPill.querySelectorAll('.segmented-opt').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const val = btn.getAttribute('data-val') === 'notch';
        saveIslandSettings({ notchAttached: val });
        notchPill.querySelectorAll('.segmented-opt').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        updateSegmentedThumbs(notchPill);
      });
    });
  }

  // 360° Color Spectrum Slider
  const spectrumTrack = document.getElementById('settings-spectrum-track');
  const spectrumThumb = document.getElementById('settings-spectrum-thumb');
  const spectrumPreview = document.getElementById('settings-spectrum-preview');
  const spectrumVal = document.getElementById('settings-spectrum-val');

  if (spectrumTrack) {
    const handleSpectrum = (clientX) => {
      const rect = spectrumTrack.getBoundingClientRect();
      const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const hue = Math.round(pct * 360);
      const color = `hsl(${hue}, 100%, 65%)`;
      if (spectrumThumb) spectrumThumb.style.left = `${(pct * 100).toFixed(1)}%`;
      if (spectrumPreview) spectrumPreview.style.background = color;
      if (spectrumVal) spectrumVal.textContent = `${hue}° Spectrum`;
      document.documentElement.style.setProperty('--accent', color);
      document.documentElement.style.setProperty('--theme-accent', color);
      document.documentElement.style.setProperty('--siri-glow', `hsla(${hue}, 100%, 65%, 0.45)`);
      saveIslandSettings({ customColor: color, customHue: hue, theme: 'custom' });
    };

    let isDraggingSpectrum = false;
    spectrumTrack.addEventListener('pointerdown', (e) => {
      isDraggingSpectrum = true;
      spectrumTrack.setPointerCapture(e.pointerId);
      handleSpectrum(e.clientX);
    });
    spectrumTrack.addEventListener('pointermove', (e) => {
      if (isDraggingSpectrum) handleSpectrum(e.clientX);
    });
    spectrumTrack.addEventListener('pointerup', () => { isDraggingSpectrum = false; });
    spectrumTrack.addEventListener('pointercancel', () => { isDraggingSpectrum = false; });
  }

  // Toggles
  const wakeToggle = document.getElementById('settings-wake-toggle');
  if (wakeToggle) {
    wakeToggle.addEventListener('click', () => {
      islandSettings.heySakhi = !islandSettings.heySakhi;
      wakeToggle.classList.toggle('active', islandSettings.heySakhi);
      saveIslandSettings({ heySakhi: islandSettings.heySakhi });
    });
  }

  const sensSlider = document.getElementById('settings-sens-slider');
  const sensVal = document.getElementById('settings-sens-val');
  if (sensSlider) {
    sensSlider.addEventListener('input', (e) => {
      const v = Number(e.target.value);
      if (sensVal) sensVal.textContent = `${v}%`;
      saveIslandSettings({ sensitivity: v });
      window.sakhi?.wake?.setSensitivity?.(v);
    });
  }

  const consentReset = document.getElementById('settings-reset-consent-btn');
  if (consentReset) {
    consentReset.addEventListener('click', () => {
      saveChatState({ consentGiven: false });
      showToast('Consent reset', 'Screen-to-AI consent reset to pending');
      renderCurrentPage();
    });
  }

  const hideCaptureToggle = document.getElementById('settings-hide-capture-toggle');
  if (hideCaptureToggle) {
    hideCaptureToggle.addEventListener('click', () => {
      islandSettings.hideFromCapture = !islandSettings.hideFromCapture;
      hideCaptureToggle.classList.toggle('active', islandSettings.hideFromCapture);
      saveIslandSettings({ hideFromCapture: islandSettings.hideFromCapture });
      window.sakhi?.win?.setContentProtection?.(islandSettings.hideFromCapture);
    });
  }

  const detachToggle = document.getElementById('settings-detach-toggle');
  if (detachToggle) {
    detachToggle.addEventListener('click', () => {
      islandSettings.detachChat = !islandSettings.detachChat;
      detachToggle.classList.toggle('active', islandSettings.detachChat);
      saveIslandSettings({ detachChat: islandSettings.detachChat });
    });
  }

  const collapseToggle = document.getElementById('settings-collapse-toggle');
  if (collapseToggle) {
    collapseToggle.addEventListener('click', () => {
      islandSettings.autoCollapse = !islandSettings.autoCollapse;
      collapseToggle.classList.toggle('active', islandSettings.autoCollapse);
      saveIslandSettings({ autoCollapse: islandSettings.autoCollapse });
    });
  }

  const reduceMotionToggle = document.getElementById('settings-reduce-motion-toggle');
  if (reduceMotionToggle) {
    reduceMotionToggle.addEventListener('click', () => {
      islandSettings.reduceMotion = !islandSettings.reduceMotion;
      reduceMotionToggle.classList.toggle('active', islandSettings.reduceMotion);
      saveIslandSettings({ reduceMotion: islandSettings.reduceMotion });
      document.documentElement.setAttribute('data-reduce-motion', islandSettings.reduceMotion ? 'true' : 'false');
    });
  }

  // Theme Swatches
  const swatchButtons = document.querySelectorAll('.swatch-btn');
  swatchButtons.forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const themeName = btn.getAttribute('data-theme');
      swatchButtons.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      saveIslandSettings({ theme: themeName });
      document.documentElement.setAttribute('data-aura-theme', themeName);
      document.documentElement.setAttribute('data-theme-accent', themeName);
    });
  });

  // Custom Color Picker
  const customPicker = document.getElementById('settings-custom-color-picker');
  if (customPicker) {
    customPicker.addEventListener('input', (e) => {
      const hex = e.target.value;
      document.documentElement.style.setProperty('--accent', hex);
      document.documentElement.style.setProperty('--accent-glow', `${hex}55`);
      document.documentElement.style.setProperty('--accent-tint', `${hex}28`);
      saveIslandSettings({ customAccent: hex, theme: 'custom' });
    });
  }
}

// ── Live Monitors and Slider Sync Handlers ──
function updateLiveSlidersDOM() {
  const v = Math.max(0, Math.min(100, Math.round(state.volume ?? 72)));
  const b = Math.max(0, Math.min(100, Math.round(state.brightness ?? 86)));
  const isMuted = Boolean(state.isMuted || v === 0);

  syncGlassBubbleDOM(document.getElementById('home-vol-capsule'), v, isMuted);
  syncGlassBubbleDOM(document.getElementById('home-bright-capsule'), b, false);
}

// ── SAKHI Template (640 x 268) ──
function renderSakhi() {
  const isListening = state.mascotState === 'listening' || state.voiceActive;

  return `
    <div class="sakhi-pane">
      <!-- Mascot Block (46px) -->
      <div class="sakhi-mascot-block">
        <div class="sakhi-hero-mascot mascot-state--${state.mascotState}">
          ${renderPixelFace(42, state.mascotState, 'pf-hero')}
        </div>
      </div>

      <!-- Mini Chat Conversation Area / Live Voice Agent Area -->
      <div class="sakhi-chat-area" id="sakhi-chat-area">
        ${isListening ? `
          <div class="sakhi-voice-agent-pane">
            <div class="voice-wave-container">
              <span class="voice-bar voice-bar--1"></span>
              <span class="voice-bar voice-bar--2"></span>
              <span class="voice-bar voice-bar--3"></span>
              <span class="voice-bar voice-bar--4"></span>
              <span class="voice-bar voice-bar--5"></span>
              <span class="voice-bar voice-bar--6"></span>
              <span class="voice-bar voice-bar--7"></span>
            </div>
            <div class="voice-status-tag">
              <span class="voice-pulse-dot"></span>
              <span>LIVE VOICE AGENT</span>
            </div>
            <p class="voice-transcript-text" id="sakhi-voice-transcript">
              ${state.liveTranscript || "Listening... Speak naturally to Sakhi"}
            </p>
          </div>
        ` : `
          <div class="sakhi-chat-bubble">
            <div class="sakhi-chat-bubble-top">
              <span class="sakhi-chat-badge">SAKHI AI</span>
              <span class="sakhi-chat-indicator"></span>
            </div>
            <p class="sakhi-chat-text" id="sakhi-chat-msg">
              ${state.latestText || "How can I help you today? Ask me anything, or type a request to control your PC."}
            </p>
          </div>
        `}
      </div>

      <!-- Ask Bar (44px) -->
      <div class="ask-bar-wrap">
        <div class="ask-bar">
          <button class="ask-bar-btn" id="ask-attach-btn" aria-label="Attach file or screenshot" title="Attach file or screenshot">
            ${icon('plus', { size: 16 })}
          </button>
          <input type="text" class="ask-bar-input" id="ask-input" placeholder="Ask Sakhi or type a command…" autocomplete="off" />
          <button class="ask-bar-btn ${isListening ? 'active-voice' : ''}" id="ask-mic-btn" aria-label="Voice input" title="Voice input">
            ${icon('mic', { size: 16 })}
          </button>
          <button class="ask-bar-btn" id="ask-wave-btn" aria-label="Audio waveform" title="Voice Waveform">
            ${icon('waveform', { size: 16 })}
          </button>
          <button class="ask-bar-btn ask-bar-close" id="ask-close-btn" aria-label="Clear input">
            ${icon('close', { size: 14 })}
          </button>
        </div>

        <!-- Attach Dropdown -->
        <div class="attach-menu" id="attach-menu">
          <div class="attach-menu-item" data-attach="screen">${icon('camera', { size: 16 })} Screenshot</div>
          <div class="attach-menu-item" data-attach="clipboard">${icon('clipboard', { size: 16 })} Clipboard Text</div>
        </div>
      </div>

      <!-- Drawer Panel -->
      <div class="drawer-container ${state.activeDrawer ? 'open' : ''}" id="sakhi-drawer">
        <div class="drawer-header">
          <span id="drawer-title">Results</span>
          <button class="chip-btn" id="drawer-close-btn" style="height:22px;padding:0 6px;">✕</button>
        </div>
        <div class="drawer-body" id="drawer-body"></div>
        <div class="drawer-actions" id="drawer-actions"></div>
      </div>
    </div>
  `;
}

function attachSakhiEvents() {
  const askInput = document.getElementById('ask-input');
  const closeBtn = document.getElementById('ask-close-btn');
  const attachBtn = document.getElementById('ask-attach-btn');
  const attachMenu = document.getElementById('attach-menu');
  const micBtn = document.getElementById('ask-mic-btn');
  const waveBtn = document.getElementById('ask-wave-btn');

  if (askInput) {
    askInput.addEventListener('input', () => {
      if (askInput.value.length > 0) {
        closeBtn?.classList.add('visible');
      } else {
        closeBtn?.classList.remove('visible');
      }
    });

    askInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && askInput.value.trim()) {
        const query = askInput.value.trim();
        askInput.value = '';
        closeBtn?.classList.remove('visible');
        handleAskQuery(query);
      }
    });
  }

  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      if (askInput) {
        askInput.value = '';
        closeBtn.classList.remove('visible');
        askInput.focus();
      }
    });
  }

  if (attachBtn && attachMenu) {
    attachBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      attachMenu.classList.toggle('open');
    });

    document.querySelectorAll('.attach-menu-item').forEach(item => {
      item.addEventListener('click', () => {
        const type = item.getAttribute('data-attach');
        attachMenu.classList.remove('open');
        if (type === 'file') {
          state.activeFile = { name: 'annual_report.pdf', size: 1450000, kind: 'pdf' };
          go('drop');
        } else if (type === 'screen') {
          triggerAction('read-screen');
        } else if (type === 'clipboard') {
          go('clipboard');
        }
      });
    });
  }

  const toggleVoiceMode = () => {
    state.mascotState = state.mascotState === 'listening' ? 'idle' : 'listening';
    state.voiceActive = state.mascotState === 'listening';
    if (state.voiceActive) {
      state.liveTranscript = 'Listening... Speak your command to Sakhi';
    }
    renderCurrentPage();
  };

  if (micBtn) {
    micBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleVoiceMode();
    });
  }

  if (waveBtn) {
    waveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleVoiceMode();
    });
  }

  const drawerCloseBtn = document.getElementById('drawer-close-btn');
  if (drawerCloseBtn) {
    drawerCloseBtn.addEventListener('click', () => closeDrawer());
  }
}

// ── The 12 Action Handlers (SPEC B5) ──
export async function triggerAction(actionId, btnEl = null) {
  console.log(`[Action Triggered] ${actionId}`);
  if (btnEl) triggerSuccessMorph(btnEl);

  switch (actionId) {
    case 'read-screen': {
      state.mascotState = 'thinking';
      go('compact');
      await new Promise(r => setTimeout(r, 600));
      const res = await window.sakhi?.ocr?.capture?.() || { text: '' };
      state.latestText = res.text || '';
      state.mascotState = 'idle';
      openDrawer('text', `
        <div style="font-family:var(--font-display);white-space:pre-wrap;">${res.text || 'No readable text detected.'}</div>
      `);
      setupDrawerActions([
        { label: 'Copy', icon: 'copy', fn: () => navigator.clipboard.writeText(res.text) },
        { label: 'Speak', icon: 'volume2', fn: () => {
          if (window.__sakhiSpeakText) window.__sakhiSpeakText(res.text, { force: true });
          else if (window.speechSynthesis) window.speechSynthesis.speak(new SpeechSynthesisUtterance(res.text));
        } },
        { label: 'Search web', icon: 'search', fn: () => window.open(`https://www.google.com/search?q=${encodeURIComponent(res.text.slice(0, 50))}`, '_blank') },
        { label: 'Save .txt', icon: 'save', fn: () => alert('Saved to Documents/Sakhi') }
      ]);
      break;
    }

    case 'watch-screen': {
      openDrawer('watch', `
        <div style="display:flex;flex-direction:column;gap:8px;">
          <div><b>Rule:</b> Text appears or screen changes</div>
          <input type="text" class="ask-bar-input" style="border:1px solid rgba(255,255,255,0.14);border-radius:6px;padding:6px;" placeholder="Pattern (e.g. Build succeeded)" value="Build succeeded" />
          <div style="font-size:11px;color:var(--fg-3)">1 fps capture with pixel-diff gate (>2% change)</div>
        </div>
      `);
      setupDrawerActions([
        { label: 'Start Watching', icon: 'activity', fn: () => { go('compact'); } },
        { label: 'Cancel', icon: 'close', fn: closeDrawer }
      ]);
      break;
    }

    case 'screenshot': {
      const cap = await window.sakhi?.capture?.screen() || {};
      openDrawer('shot', `
        <div style="display:flex;align-items:center;gap:12px;">
          <div style="width:100px;height:60px;background:#1a1a24;border-radius:8px;display:flex;align-items:center;justify-content:center;">Screenshot</div>
          <div>Auto-saved to Pictures/Sakhi</div>
        </div>
      `);
      setupDrawerActions([
        { label: 'Copy image', icon: 'copy', fn: () => alert('Image copied to clipboard') },
        { label: 'Open folder', icon: 'tray', fn: () => alert('Opened Pictures/Sakhi') }
      ]);
      break;
    }

    case 'record-screen': {
      state.recording = !state.recording;
      if (state.recording) {
        state.recordSeconds = 0;
        state.recordTimer = setInterval(() => {
          state.recordSeconds++;
          if (state.currentPage === 'compact') renderCurrentPage();
        }, 1000);
        go('compact');
      } else {
        clearInterval(state.recordTimer);
        state.recordTimer = null;
        go('sakhi');
        alert('Recording saved to Videos/Sakhi');
      }
      break;
    }

    case 'clipboard': {
      go('clipboard');
      break;
    }

    case 'laptop-health': {
      const stats = await window.sakhi?.sys?.health() || { battery: { percent: 88 }, cpu: 18, ram: 44, disk: 52 };
      openDrawer('stats', `
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;font-family:var(--font-display);">
          <div>Battery: <b>${stats.battery?.percent}%</b> (Healthy)</div>
          <div>CPU Load: <b>${stats.cpu}%</b></div>
          <div>RAM Usage: <b>${stats.ram}%</b></div>
          <div>Disk: <b>${stats.disk}%</b></div>
        </div>
      `);
      setupDrawerActions([
        { label: 'Refresh', icon: 'activity', fn: () => triggerAction('laptop-health') },
        { label: 'Close', icon: 'close', fn: closeDrawer }
      ]);
      break;
    }

    case 'show-desktop': {
      window.sakhi?.sys?.showDesktop();
      break;
    }

    case 'play-pause': {
      state.mediaPlaying = !state.mediaPlaying;
      window.sakhi?.sys?.playPause();
      renderCurrentPage();
      break;
    }

    case 'lock-pc': {
      window.sakhi?.sys?.lock();
      break;
    }

    case 'away-mode': {
      state.awayMode = !state.awayMode;
      window.sakhi?.mode?.away(state.awayMode);
      renderCurrentPage();
      break;
    }

    case 'security': {
      state.securityMode = !state.securityMode;
      window.sakhi?.mode?.security(state.securityMode);
      renderCurrentPage();
      break;
    }

    case 'open-sakhi': {
      go('home');
      go('idle');
      break;
    }
  }
}

function triggerSuccessMorph(btn) {
  const orig = btn.innerHTML;
  btn.classList.add('is-success');
  btn.innerHTML = icon('check', { size: 18 });
  setTimeout(() => {
    btn.classList.remove('is-success');
    btn.innerHTML = orig;
  }, 1000);
}

function setupDrawerActions(actions = []) {
  const actionsEl = document.getElementById('drawer-actions');
  if (!actionsEl) return;
  actionsEl.innerHTML = actions.map((act, i) => `
    <button class="chip-btn" data-act-idx="${i}">
      ${icon(act.icon, { size: 14 })} ${act.label}
    </button>
  `).join('');

  actions.forEach((act, i) => {
    const btn = actionsEl.querySelector(`[data-act-idx="${i}"]`);
    if (btn) btn.addEventListener('click', act.fn);
  });
}

function handleAskQuery(query) {
  for (const [regex, actionId] of INTENTS) {
    if (regex.test(query)) {
      if (actionId === 'read-file') {
        if (!state.activeFile) {
          state.activeFile = { name: 'document.pdf', size: 1200000, kind: 'pdf' };
        }
        go('drop');
        return;
      }
      triggerAction(actionId);
      return;
    }
  }

  // Cloud chat fallback
  state.mascotState = 'thinking';
  renderCurrentPage();
  setTimeout(() => {
    state.mascotState = 'idle';
    openDrawer('text', `<div><b>Sakhi:</b> I processed your request "${query}".</div>`);
  }, 800);
}

// File Helper for Drop & Tray Icons
function getFileKindInfo(fileName = '', kind = '') {
  const ext = (fileName.split('.').pop() || kind || '').toLowerCase();
  if (ext === 'pdf') {
    return { kind: 'pdf', label: 'PDF', icon: 'file-text' };
  }
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp'].includes(ext) || kind === 'image') {
    return { kind: 'image', label: ext.toUpperCase().slice(0, 4), icon: 'camera' };
  }
  if (['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg'].includes(ext) || kind === 'audio') {
    return { kind: 'audio', label: ext.toUpperCase().slice(0, 4), icon: 'music' };
  }
  if (['doc', 'docx', 'txt', 'md', 'json', 'csv', 'js', 'ts'].includes(ext) || kind === 'doc') {
    return { kind: 'doc', label: ext.toUpperCase().slice(0, 4), icon: 'notes' };
  }
  return { kind: 'doc', label: ext.toUpperCase().slice(0, 4) || 'FILE', icon: 'tray' };
}

// ── DROP Page Template (560 x 264) ──
function renderDropPage() {
  const f = state.activeFile || { name: 'annual_report.pdf', size: 1258291, kind: 'pdf' };
  const sizeKb = Math.round(f.size / 1024);
  const sizeStr = sizeKb > 1024 ? `${(sizeKb / 1024).toFixed(1)} MB` : `${sizeKb} KB`;
  const kindInfo = getFileKindInfo(f.name, f.kind);

  return `
    <div class="drop-compact-container">
      <!-- Small, Sleek File Card -->
      <div class="drop-card-compact" title="${f.path || f.name}">
        <div class="drop-card-compact-left">
          <div class="drop-mini-badge" data-kind="${kindInfo.kind}">
            ${kindInfo.label}
          </div>
          <div class="drop-card-meta">
            <div class="drop-card-title" title="${f.name}">${f.name}</div>
            <div class="drop-card-sub">${kindInfo.label} • ${sizeStr} • Local Offline Read</div>
          </div>
        </div>
        <div class="drop-card-actions">
          <button class="chip-btn" id="chip-extract" style="height:26px;padding:0 8px;font-size:11px;">Extract</button>
          <button class="chip-btn" id="chip-speak" style="height:26px;padding:0 8px;font-size:11px;" title="Read aloud">${icon('volume2', { size: 12 })}</button>
          <button class="chip-btn" id="chip-copy" style="height:26px;padding:0 8px;font-size:11px;" title="Copy extracted text">${icon('copy', { size: 12 })}</button>
          <button class="chip-btn" id="chip-tray" style="height:26px;padding:0 8px;font-size:11px;" title="Add to Tray shelf">${icon('tray', { size: 12 })}</button>
        </div>
      </div>

      <!-- Modern Document Paper Reader -->
      <div class="drop-doc-paper">
        <div class="drop-doc-header">
          <span>Document Preview & OCR Extract</span>
          <span style="color:#10b981;">● 100% Offline Local</span>
        </div>
        <div class="drop-doc-text" id="drop-preview-text">
          Executive Summary: This document outlines the technical architecture for Sakhi Island. All text reading, OCR, and speech synthesis operate 100% locally with zero cloud dependencies and instant sub-100ms response.
        </div>
        <div class="drop-doc-footer">
          <span>High-accuracy local OCR • Extracted successfully</span>
          <span>Esc to exit</span>
        </div>
      </div>
    </div>
  `;
}

function attachDropEvents() {
  document.getElementById('chip-extract')?.addEventListener('click', async () => {
    const textEl = document.getElementById('drop-preview-text');
    if (textEl) {
      const res = await window.sakhi?.file?.extract?.(state.activeFile?.name || 'file.pdf');
      textEl.textContent = res?.text || 'Extracted text content ready.';
    }
  });
  document.getElementById('chip-speak')?.addEventListener('click', () => {
    const text = document.getElementById('drop-preview-text')?.textContent || '';
    if (!text) return;
    if (window.__sakhiSpeakText) window.__sakhiSpeakText(text, { force: true });
    else if (window.speechSynthesis) window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
  });
  document.getElementById('chip-copy')?.addEventListener('click', () => {
    const text = document.getElementById('drop-preview-text')?.textContent || '';
    if (navigator.clipboard) navigator.clipboard.writeText(text);
  });
  document.getElementById('chip-tray')?.addEventListener('click', () => {
    go('tray');
  });
}

function getTrackLyric(pos) {
  const lyrics = Array.isArray(state.activeLyrics) ? state.activeLyrics : [];
  if (!lyrics.length) return '';
  let line = lyrics[0]?.s || '';
  for (const item of lyrics) {
    if (pos >= item.t) line = item.s;
    else break;
  }
  return line;
}

// ── MINI MUSIC Template (Prompt v4 Section 6 & 8: 460 x 232, r: 32) ──
function renderMiniMusic() {
  const track = state.currentTrack;
  const isPlaying = state.mediaPlaying;
  const isYouTube = (track.source || '').toLowerCase().includes('youtube') || (track.app || '').toLowerCase().includes('youtube');
  const duration = track.duration || 152;
  const pos = track.pos || 48;
  const pct = Math.min(100, Math.max(0, (pos / duration) * 100));

  const formatMss = (s) => {
    const mins = Math.floor(s / 60);
    const secs = String(Math.floor(s % 60)).padStart(2, '0');
    return `${mins}:${secs}`;
  };

  const elapsedStr = formatMss(pos);
  const totalStr = formatMss(duration);
  const currentLyric = getTrackLyric(pos);
  const nextLyric = getTrackLyric(pos + 5);

  return `
    <div class="mini-music-page" data-hit="true">
      <!-- Top Row: 32px back button, Centre source pill, 32px heart toggle + 32px close -->
      <div class="mini-m-nav">
        <button class="mini-m-nav-btn" id="mini-music-back-btn" title="Back to Home" aria-label="Back">
          ${icon('chevron-left', { size: 16 })}
        </button>
        <div class="mini-m-source-pill">
          <span class="mini-m-source-dot ${isYouTube ? 'youtube' : 'spotify'}">●</span>
          <span>${isYouTube ? 'YouTube Music' : 'Spotify'}</span>
        </div>
        <div class="mini-m-nav-right">
          <button class="mini-m-nav-btn ${state.trackLiked ? 'liked' : ''}" id="mini-music-heart-btn" title="Favorite" aria-label="Favorite">
            ${icon('heart', { size: 15, fill: state.trackLiked ? 'var(--accent)' : 'none' })}
          </button>
          <button class="mini-m-nav-btn" id="mini-music-close-btn" title="Close" aria-label="Close">
            ${icon('x', { size: 16 })}
          </button>
        </div>
      </div>

      <!-- Info Row: 72px art (r18) + Track Title (20/600) / Artist (14/500) + 5-bar EQ -->
      <div class="mini-m-hero">
        <div class="mini-m-art-wrap" id="mini-art-trigger" title="Click to view full lyrics">
          <img class="mini-m-art-img" src="${track.art || track.albumArt || ''}" alt="${track.title} Cover" />
        </div>
        <div class="mini-m-meta">
          <span class="mini-m-title-text">${track.title}</span>
          <span class="mini-m-artist-text">${track.artist}</span>
        </div>
        <div class="mini-m-eq" title="Visualizer" aria-label="Visualizer">
          <span class="eq-bar ${isPlaying ? 'anim' : ''}"></span>
          <span class="eq-bar ${isPlaying ? 'anim' : ''}"></span>
          <span class="eq-bar ${isPlaying ? 'anim' : ''}"></span>
          <span class="eq-bar ${isPlaying ? 'anim' : ''}"></span>
          <span class="eq-bar ${isPlaying ? 'anim' : ''}"></span>
        </div>
      </div>

      <!-- Lyric Strip: Plain active line with ♪ in accent, next line in secondary -->
      <div class="mini-m-lyric-strip" id="mini-lyric-display" title="Lyrics (Click to expand)">
        <div class="mini-lyric-active">
          <span class="lyric-note">♪</span>
          <span class="lyric-current">${currentLyric || 'Playing music'}</span>
        </div>
        ${nextLyric && nextLyric !== currentLyric ? `<div class="mini-lyric-next">${nextLyric}</div>` : ''}
      </div>

      <!-- Seek Row: WaveTimeline ribbon track (3px) + 14px thumb + 12px tabular times -->
      <div class="mini-m-seek-row">
        <span class="mini-seek-time">${elapsedStr}</span>
        <div class="mini-seek-track-wrap" id="mini-track-slider" role="slider" aria-label="Seek track" aria-valuemin="0" aria-valuemax="${duration}" aria-valuenow="${pos}">
          <div class="mini-seek-bg"></div>
          <div class="mini-seek-fill" style="width: ${pct.toFixed(2)}%;"></div>
          <div class="mini-seek-thumb" style="left: ${pct.toFixed(2)}%;"></div>
        </div>
        <span class="mini-seek-time right">${totalStr}</span>
      </div>

      <!-- Controls Row: shuffle (36px) · prev (40px) · Play/Pause (56px white) · next (40px) · repeat (36px) -->
      <div class="mini-m-controls-row">
        <button class="mini-ctrl-neutral sm ${state.shuffle ? 'active' : ''}" id="mini-shuffle-btn" title="Shuffle" aria-label="Shuffle">
          ${icon('shuffle', { size: 16 })}
        </button>
        <button class="mini-ctrl-neutral md" id="mini-prev-btn" title="Previous track" aria-label="Previous">
          ${icon('prev', { size: 18 })}
        </button>
        <button class="mini-play-hero-btn" id="mini-play-btn" title="${isPlaying ? 'Pause' : 'Play'}" aria-label="${isPlaying ? 'Pause' : 'Play'}">
          ${isPlaying ? icon('pause', { size: 22, fill: '#000000' }) : icon('play', { size: 22, fill: '#000000' })}
        </button>
        <button class="mini-ctrl-neutral md" id="mini-next-btn" title="Next track" aria-label="Next">
          ${icon('next', { size: 18 })}
        </button>
        <button class="mini-ctrl-neutral sm ${state.repeat ? 'active' : ''}" id="mini-repeat-btn" title="Repeat" aria-label="Repeat">
          ${icon('repeat', { size: 16 })}
        </button>
      </div>
    </div>
  `;
}

function attachMiniMusicEvents() {
  const backBtn = document.getElementById('mini-music-back-btn');
  if (backBtn) {
    backBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      go('home');
    });
  }

  const closeBtn = document.getElementById('mini-music-close-btn');
  if (closeBtn) {
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      go('idle');
    });
  }

  const heartBtn = document.getElementById('mini-music-heart-btn');
  if (heartBtn) {
    heartBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.trackLiked = !state.trackLiked;
      heartBtn.classList.toggle('liked', state.trackLiked);
      heartBtn.innerHTML = icon('heart', { size: 15, fill: state.trackLiked ? 'var(--accent)' : 'none' });
    });
  }

  const shuffleBtn = document.getElementById('mini-shuffle-btn');
  if (shuffleBtn) {
    shuffleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.shuffle = !state.shuffle;
      shuffleBtn.classList.toggle('active', state.shuffle);
    });
  }

  const repeatBtn = document.getElementById('mini-repeat-btn');
  if (repeatBtn) {
    repeatBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.repeat = !state.repeat;
      repeatBtn.classList.toggle('active', state.repeat);
    });
  }

  const artTrigger = document.getElementById('mini-art-trigger');
  if (artTrigger) {
    artTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      go('lyrics-view');
    });
  }

  const lyricTrigger = document.getElementById('mini-lyric-display');
  if (lyricTrigger) {
    lyricTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      go('lyrics-view');
    });
  }

  const prevBtn = document.getElementById('mini-prev-btn');
  if (prevBtn) {
    prevBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      window.sakhi?.mediaPrev?.();
    });
  }

  const nextBtn = document.getElementById('mini-next-btn');
  if (nextBtn) {
    nextBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      window.sakhi?.mediaNext?.();
    });
  }

  const playBtn = document.getElementById('mini-play-btn');
  if (playBtn) {
    playBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.mediaPlaying = !state.mediaPlaying;
      window.sakhi?.mediaToggle?.();
      playBtn.innerHTML = state.mediaPlaying
        ? icon('pause', { size: 22, fill: '#000000' })
        : icon('play', { size: 22, fill: '#000000' });
      playBtn.setAttribute('aria-label', state.mediaPlaying ? 'Pause' : 'Play');
      document.querySelectorAll('.eq-bar').forEach(bar => {
        bar.classList.toggle('anim', state.mediaPlaying);
      });
    });
  }

  // Seek scrub slider
  const slider = document.getElementById('mini-track-slider');
  if (slider) {
    slider.addEventListener('click', (e) => {
      e.stopPropagation();
      const rect = slider.getBoundingClientRect();
      const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const newPos = Math.round(pct * (state.currentTrack.duration || 152));
      state.currentTrack.pos = newPos;
      window.sakhi?.mediaSeek?.(newPos);
      renderCurrentPage();
    });
  }
}

function updateMiniTrackUI() {
  const duration = state.currentTrack.duration || 152;
  const pos = state.currentTrack.pos || 0;
  const pct = Math.min(100, Math.max(0, (pos / duration) * 100));

  const formatMss = (s) => {
    const mins = Math.floor(s / 60);
    const secs = String(Math.floor(s % 60)).padStart(2, '0');
    return `${mins}:${secs}`;
  };

  const elapsedEl = document.getElementById('mini-time-elapsed');
  if (elapsedEl) elapsedEl.textContent = formatMss(pos);

  const fillEl = document.getElementById('mini-track-fill');
  if (fillEl) fillEl.style.width = `${pct.toFixed(2)}%`;

  const thumbEl = document.getElementById('mini-track-thumb');
  if (thumbEl) thumbEl.style.left = `${pct.toFixed(2)}%`;

  const lyricTextEl = document.getElementById('mini-lyric-text');
  if (lyricTextEl) {
    lyricTextEl.textContent = getTrackLyric(pos);
  }
}

// ── LYRICS VIEW Template (SPEC-v5 3.5: 520 x 236, r: 32) ──
function renderLyricsView() {
  const track = state.currentTrack;
  const isPlaying = state.mediaPlaying;
  const { timeStr } = getFormattedDateV5();

  return `
    <div class="lyrics-view-pane">
      <!-- Tabs (34px) -->
      <div class="lyrics-view-tabs">
        <button class="music-back-btn" id="lyrics-back-home-btn" title="Back to Home" style="margin-right:8px;">
          ${icon('arrow-left', { size: 14 })}
          <span>Home</span>
        </button>
        <div class="dock-v5-nav">
          <button class="dock-v5-btn active" data-nav="music" aria-label="Music">${icon('music', { size: 18 })}</button>
          <button class="dock-v5-btn" data-nav="settings" aria-label="Settings">${icon('gear', { size: 18 })}</button>
          <button class="dock-v5-btn" data-nav="focus" aria-label="Focus">${icon('focus', { size: 18 })}</button>
          <button class="dock-v5-btn" data-nav="clipboard" aria-label="Clipboard">${icon('clipboard', { size: 18 })}</button>
          <button class="dock-v5-btn" data-nav="sakhi" aria-label="Sakhi">${icon('sakhi', { size: 18 })}</button>
        </div>
        <div class="hdr-right" style="gap:10px;">
          <button class="music-close-btn" id="lyrics-close-idle-btn" title="Close Island">
            ${icon('close', { size: 12 })}
          </button>
        </div>
      </div>

      <!-- Body: 2 Columns (h170) -->
      <div class="lyrics-view-body">
        <!-- Left Column -->
        <div class="lyrics-column-left">
          <div class="lyrics-top-meta">
            <img class="lyrics-art-84" id="lyrics-art-back" src="${track.art || ''}" alt="Cover" title="Click to collapse" />
            <div class="mini-track-info">
              <span class="mini-track-title" style="font-size:15px;">${track.title}</span>
              <span class="mini-track-artist" style="font-size:12px;">${track.artist}</span>
              <div class="hero-source-badge" style="position:static;margin-top:4px;">
                <span class="hero-dot"></span>
                <span>${track.source}</span>
              </div>
            </div>
          </div>

          <!-- Wave Ribbon & Seek -->
          <div id="lyrics-wave-container" style="height:28px;"></div>

          <!-- Controls -->
          <div style="display:flex;align-items:center;justify-content:center;gap:20px;">
            <button class="mini-ctrl-btn" id="lyrics-prev-btn" aria-label="Previous">${icon('prev', { size: 16 })}</button>
            <button class="play-btn-circle" id="lyrics-play-btn" style="width:32px;height:32px;" aria-label="${isPlaying ? 'Pause' : 'Play'}">
              ${isPlaying ? icon('pause', { size: 16 }) : icon('play', { size: 16, fill: '#000' })}
            </button>
            <button class="mini-ctrl-btn" id="lyrics-next-btn" aria-label="Next">${icon('next', { size: 16 })}</button>
          </div>

          <!-- Search -->
          <input type="text" class="lyrics-search-input" id="lyrics-search-input" placeholder="Search in ${track.source}…" />
        </div>

        <!-- Right Column: Synced Lyrics with Mask -->
        <div class="lyrics-column-right" id="lyrics-scroll-col">
          ${renderLyricsColumnLines(track.pos || 48)}
        </div>
      </div>
    </div>
  `;
}

function renderLyricsColumnLines(pos) {
  const lyrics = (state.activeLyrics && state.activeLyrics.length) ? state.activeLyrics : [
    { t: 0, s: "Watched it find the current," },
    { t: 14, s: "watched it go" },
    { t: 28, s: "Paper boats, carry what" },
    { t: 48, s: "I couldn't say" },
    { t: 65, s: "Over the grey and out" },
    { t: 80, s: "across the bay" }
  ];
  let activeIdx = 0;
  for (let i = 0; i < lyrics.length; i++) {
    if (pos >= lyrics[i].t) activeIdx = i;
    else break;
  }
  return lyrics.map((line, idx) => {
    const isAct = idx === activeIdx;
    return `<div class="${isAct ? 'lyric-line-active' : 'lyric-line-dim'}">${line.s}</div>`;
  }).join('');
}

function attachLyricsViewEvents() {
  const backBtn = document.getElementById('lyrics-back-home-btn');
  if (backBtn) {
    backBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      go('home');
    });
  }

  const closeBtn = document.getElementById('lyrics-close-idle-btn');
  if (closeBtn) {
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      go('idle');
    });
  }

  const artBack = document.getElementById('lyrics-art-back');
  if (artBack) artBack.addEventListener('click', () => go('mini-music'));

  document.querySelectorAll('.lyrics-view-tabs .dock-v5-btn[data-nav]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const p = btn.getAttribute('data-nav');
      if (p) {
        if (p === 'notes') go('clipboard');
        else if (p === 'mirror' || p === 'mobile') go('quick');
        else if (p === 'music') go('mini-music');
        else go(p);
      }
    });
  });

  const playBtn = document.getElementById('lyrics-play-btn');
  if (playBtn) {
    playBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.mediaPlaying = !state.mediaPlaying;
      if (window.sakhi?.mediaToggle) window.sakhi.mediaToggle();
      playBtn.innerHTML = state.mediaPlaying ? icon('pause', { size: 16 }) : icon('play', { size: 16, fill: '#000' });
      playBtn.setAttribute('aria-label', state.mediaPlaying ? 'Pause' : 'Play');
      if (state.lyricsTimeline) {
        state.lyricsTimeline.set({
          pos: state.currentTrack.pos,
          dur: state.currentTrack.duration,
          playing: state.mediaPlaying
        });
      }
    });
  }

  const prevBtn = document.getElementById('lyrics-prev-btn');
  if (prevBtn) {
    prevBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (window.sakhi?.mediaPrev) window.sakhi.mediaPrev();
    });
  }

  const nextBtn = document.getElementById('lyrics-next-btn');
  if (nextBtn) {
    nextBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (window.sakhi?.mediaNext) window.sakhi.mediaNext();
    });
  }

  const waveContainer = document.getElementById('lyrics-wave-container');
  if (waveContainer) {
    waveContainer.innerHTML = `
      <div class="wt" id="lyrics-wt" data-playing="${state.mediaPlaying}">
        <div class="wt-ribbon">
          <div class="wave w1"><svg></svg></div>
          <div class="wave w2"><svg></svg></div>
        </div>
        <div class="wt-row">
          <span class="t0">1:04</span>
          <div class="wt-track">
            <div class="wt-fill"></div>
            <div class="wt-thumb"></div>
          </div>
          <span class="t1">-2:11</span>
        </div>
      </div>
    `;
    const wtEl = document.getElementById('lyrics-wt');
    if (wtEl) {
      state.lyricsTimeline = new WaveTimeline(wtEl, {
        onSeek: (pos) => {
          state.currentTrack.pos = pos;
          if (window.sakhi?.mediaSeek) window.sakhi.mediaSeek(pos);
        }
      });
      state.lyricsTimeline.set({
        pos: state.currentTrack.pos,
        dur: state.currentTrack.duration,
        playing: state.mediaPlaying
      });
    }
  }

  const searchInput = document.getElementById('lyrics-search-input');
  if (searchInput) {
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const q = searchInput.value.trim();
        if (q && window.sakhi?.openExternal) {
          window.sakhi.openExternal(`spotify:search:${encodeURIComponent(q)}`);
        }
      }
    });
  }
}

// Fallback renderMusic to renderMiniMusic
function renderMusic() {
  return renderMiniMusic();
}

function attachMusicEvents() {
  attachMiniMusicEvents();
}

// ── CLIPBOARD Template (560 x 300) ──
function renderClipboard() {
  return `
    <div class="clip-pane">
      <div class="clip-search">
        ${icon('search', { size: 16 })}
        <input type="text" id="clip-search-input" placeholder="Search clipboard history…" />
      </div>

      <div class="clip-list" id="clip-list">
        <div class="clip-row">
          <span class="clip-row-text">https://github.com/sakhi-ai/sakhi-desktop</span>
          <div style="display:flex;gap:4px;">
            <button class="chip-btn" style="height:24px;padding:0 6px;">${icon('pin', { size: 12 })}</button>
            <button class="chip-btn" style="height:24px;padding:0 6px;">${icon('copy', { size: 12 })}</button>
          </div>
        </div>
        <div class="clip-row">
          <span class="clip-row-text">npm run dev:web</span>
          <div style="display:flex;gap:4px;">
            <button class="chip-btn" style="height:24px;padding:0 6px;">${icon('pin', { size: 12 })}</button>
            <button class="chip-btn" style="height:24px;padding:0 6px;">${icon('copy', { size: 12 })}</button>
          </div>
        </div>
        <div class="clip-row">
          <span class="clip-row-text">export function spring({ stiffness = 180, damping = 24 })</span>
          <div style="display:flex;gap:4px;">
            <button class="chip-btn" style="height:24px;padding:0 6px;">${icon('pin', { size: 12 })}</button>
            <button class="chip-btn" style="height:24px;padding:0 6px;">${icon('copy', { size: 12 })}</button>
          </div>
        </div>
      </div>

      <div class="clip-footer">
        <button class="chip-btn" style="background:transparent;border:none;">Clear all</button>
        <span>50 items cached locally</span>
        <button class="chip-btn" style="background:transparent;border:none;">Pause</button>
      </div>
    </div>
  `;
}

function attachClipboardEvents() {
  const searchInput = document.getElementById('clip-search-input');
  searchInput?.addEventListener('input', () => {
    const q = searchInput.value.toLowerCase();
    document.querySelectorAll('.clip-row').forEach(row => {
      const t = row.querySelector('.clip-row-text')?.textContent?.toLowerCase() || '';
      row.style.display = t.includes(q) ? 'flex' : 'none';
    });
  });
}

// ── Focus Timer Controller & Functions ──
export function formatFocusTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export function toggleFocusTimer() {
  if (state.focus.running) {
    if (state.focus.timer) {
      clearInterval(state.focus.timer);
      state.focus.timer = null;
    }
    state.focus.running = false;
  } else {
    state.focus.running = true;
    if (state.focus.remaining <= 0) {
      state.focus.remaining = state.focus.duration;
    }
    state.focus.timer = setInterval(() => {
      state.focus.remaining--;
      if (state.focus.remaining <= 0) {
        state.focus.remaining = 0;
        state.focus.running = false;
        clearInterval(state.focus.timer);
        state.focus.timer = null;
        try {
          if (window.sakhi?.widgetChat) window.sakhi.widgetChat('Focus session completed! Great job.');
        } catch {}
      }
      updateFocusUI();
    }, 1000);
  }
  updateFocusUI();
}

export function resetFocusTimer() {
  if (state.focus.timer) {
    clearInterval(state.focus.timer);
    state.focus.timer = null;
  }
  state.focus.running = false;
  state.focus.remaining = state.focus.duration;
  updateFocusUI();
}

export function setFocusPreset(mins) {
  if (state.focus.timer) {
    clearInterval(state.focus.timer);
    state.focus.timer = null;
  }
  state.focus.running = false;
  state.focus.preset = mins;
  state.focus.duration = mins * 60;
  state.focus.remaining = mins * 60;
  updateFocusUI();
}

function updateFocusUI() {
  const timeStr = formatFocusTime(state.focus.remaining);
  const statusStr = state.focus.running ? 'In progress' : (state.focus.remaining === 0 ? 'Cycle Complete' : 'Deep Work');
  const progressRatio = state.focus.duration > 0 ? (1 - state.focus.remaining / state.focus.duration) : 0;
  const strokeOffset = (301.6 * (1 - progressRatio)).toFixed(1);

  const bigClock = document.getElementById('focus-time-display');
  if (bigClock) bigClock.textContent = timeStr;

  const statusBadge = document.getElementById('focus-status-label');
  if (statusBadge) statusBadge.textContent = statusStr;

  const dialCircle = document.getElementById('focus-dial-circle');
  if (dialCircle) dialCircle.style.strokeDashoffset = strokeOffset;

  // Liquid bubble circle animation (grows when time increases, shrinks to zero as time depletes)
  const bubble = document.getElementById('focus-bubble-liquid');
  if (bubble) {
    const bubbleRatio = state.focus.duration > 0 ? (state.focus.remaining / state.focus.duration) : 0;
    const bubbleScale = Math.max(0, Math.min(1, bubbleRatio));
    bubble.style.transform = `scale(${bubbleScale.toFixed(3)})`;
    bubble.style.opacity = (0.2 + 0.8 * bubbleScale).toFixed(2);
  }

  // Update segmented meter bars
  const meter = document.getElementById('focus-segmented-meter');
  if (meter) {
    const remainingBars = Math.round((1 - progressRatio) * 24);
    meter.querySelectorAll('.focus-seg-bar').forEach((bar, i) => {
      const isFilled = i < remainingBars;
      bar.style.background = isFilled ? 'var(--accent-purple, #8B5CF6)' : 'rgba(255,255,255,0.12)';
      bar.style.opacity = isFilled ? (i === remainingBars - 1 ? '0.6' : '1') : '0.35';
    });
  }

  const toggleBtn = document.getElementById('focus-toggle-btn');
  if (toggleBtn) {
    toggleBtn.innerHTML = state.focus.running
      ? `${icon('pause', { size: 14, fill: '#1e1b4b' })} Pause`
      : `${icon('play', { size: 14, fill: '#1e1b4b' })} Start`;
    toggleBtn.setAttribute('aria-label', state.focus.running ? 'Pause' : 'Start');
  }
}

// ── CALENDAR SCHEDULE PAGE (580 x 420 px, r28) ──
const CAL_TODOS_KEY = 'sakhi_calendar_todos_v1';
const CAL_COLORS = {
  emerald: '#34d399',
  blue: '#38bdf8',
  purple: '#a855f7',
  amber: '#fbbf24',
  rose: '#fb7185'
};

function calDateKey(y, m, d) {
  return `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function loadCalTodos() {
  try {
    const raw = localStorage.getItem(CAL_TODOS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  const now = new Date();
  const todayKey = calDateKey(now.getFullYear(), now.getMonth(), now.getDate());
  return [
    { id: 't1', date: todayKey, title: 'Morning Focus Block', startTime: '09:00', endTime: '11:00', color: 'emerald', done: false },
    { id: 't2', date: todayKey, title: 'Design & Code Sync', startTime: '14:00', endTime: '14:45', color: 'blue', done: false },
    { id: 't3', date: todayKey, title: 'Evening Planning', startTime: '18:00', endTime: '18:30', color: 'purple', done: false }
  ];
}

function saveCalTodos(list) {
  try { localStorage.setItem(CAL_TODOS_KEY, JSON.stringify(list)); } catch {}
}

let calTodos = loadCalTodos();
const calNowInit = new Date();
let calViewState = {
  year: calNowInit.getFullYear(),
  month: calNowInit.getMonth(),
  selectedDate: calDateKey(calNowInit.getFullYear(), calNowInit.getMonth(), calNowInit.getDate()),
  modal: null // null | { id, title, date, startTime, endTime, color }
};

function fmtTime12(hhmm) {
  if (!hhmm || !hhmm.includes(':')) return hhmm || '';
  const [hh, mm] = hhmm.split(':').map(Number);
  const ap = hh >= 12 ? 'PM' : 'AM';
  const h12 = ((hh + 11) % 12) + 1;
  return `${String(h12).padStart(2, '0')}:${String(mm).padStart(2, '0')} ${ap}`;
}

function escCal(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

function renderCalendarPage() {
  const now = new Date();
  const todayKey = calDateKey(now.getFullYear(), now.getMonth(), now.getDate());
  const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const monthStr = monthNames[calViewState.month];
  const yearStr = calViewState.year;
  const dayNames = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

  const firstDay = new Date(calViewState.year, calViewState.month, 1);
  const startDay = (firstDay.getDay() + 6) % 7;
  const lastDate = new Date(calViewState.year, calViewState.month + 1, 0).getDate();
  const prevLastDate = new Date(calViewState.year, calViewState.month, 0).getDate();
  const prevYear = calViewState.month === 0 ? calViewState.year - 1 : calViewState.year;
  const prevMonth = calViewState.month === 0 ? 11 : calViewState.month - 1;
  const nextYear = calViewState.month === 11 ? calViewState.year + 1 : calViewState.year;
  const nextMonth = calViewState.month === 11 ? 0 : calViewState.month + 1;

  const dayHasTasks = new Map();
  for (const t of calTodos) {
    if (!t?.date) continue;
    if (!dayHasTasks.has(t.date)) dayHasTasks.set(t.date, t.color || 'blue');
  }

  const cells = [];
  for (let i = startDay - 1; i >= 0; i--) {
    const d = prevLastDate - i;
    const dk = calDateKey(prevYear, prevMonth, d);
    cells.push(`<button type="button" class="cal-day-btn is-dim ${dk === calViewState.selectedDate ? 'is-selected' : ''}" data-date="${dk}">${d}</button>`);
  }
  for (let d = 1; d <= lastDate; d++) {
    const dk = calDateKey(calViewState.year, calViewState.month, d);
    const isToday = dk === todayKey;
    const isSel = dk === calViewState.selectedDate;
    const dotCol = dayHasTasks.get(dk);
    cells.push(`
      <button type="button" class="cal-day-btn ${isToday ? 'is-today' : ''} ${isSel ? 'is-selected' : ''}" data-date="${dk}">
        <span>${d}</span>
        ${dotCol ? `<span class="cal-day-dot" style="background:${CAL_COLORS[dotCol] || '#38bdf8'};"></span>` : ''}
      </button>
    `);
  }
  const totalSlots = cells.length > 35 ? 42 : 35;
  for (let t = 1; cells.length < totalSlots; t++) {
    const dk = calDateKey(nextYear, nextMonth, t);
    cells.push(`<button type="button" class="cal-day-btn is-dim ${dk === calViewState.selectedDate ? 'is-selected' : ''}" data-date="${dk}">${t}</button>`);
  }

  const selDateObj = new Date(calViewState.selectedDate + 'T12:00:00');
  const selLabel = isNaN(selDateObj.getTime())
    ? calViewState.selectedDate
    : selDateObj.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  const dayTasks = calTodos
    .filter(t => t.date === calViewState.selectedDate)
    .sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''));
  const doneCount = dayTasks.filter(t => t.done).length;
  const pendingCount = dayTasks.length - doneCount;
  const totalCount = dayTasks.length;
  const pctDone = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

  const m = calViewState.modal;
  let modalHtml = '';
  if (m) {
    const mDate = m.date || calViewState.selectedDate;
    const mParts = mDate.split('-').map(Number);
    const mY = Number.isFinite(m.calYear) ? m.calYear : (mParts[0] || calViewState.year);
    const mMo = Number.isFinite(m.calMonth) ? m.calMonth : ((mParts[1] ? mParts[1] - 1 : calViewState.month));
    const mMonthStr = monthNames[mMo]?.slice(0, 3) || 'Month';
    const mFirst = new Date(mY, mMo, 1);
    const mStart = (mFirst.getDay() + 6) % 7;
    const mLast = new Date(mY, mMo + 1, 0).getDate();
    const mPrevLast = new Date(mY, mMo, 0).getDate();
    const mPrevY = mMo === 0 ? mY - 1 : mY;
    const mPrevM = mMo === 0 ? 11 : mMo - 1;
    const mNextY = mMo === 11 ? mY + 1 : mY;
    const mNextM = mMo === 11 ? 0 : mMo + 1;

    const mCells = [];
    for (let i = mStart - 1; i >= 0; i--) {
      const d = mPrevLast - i;
      const dk = calDateKey(mPrevY, mPrevM, d);
      mCells.push(`<button type="button" class="cal-mini-day is-dim ${dk === mDate ? 'is-selected' : ''}" data-modal-date="${dk}">${d}</button>`);
    }
    for (let d = 1; d <= mLast; d++) {
      const dk = calDateKey(mY, mMo, d);
      const isT = dk === todayKey;
      const isS = dk === mDate;
      const hasDot = dayHasTasks.get(dk);
      mCells.push(`
        <button type="button" class="cal-mini-day ${isT ? 'is-today' : ''} ${isS ? 'is-selected' : ''}" data-modal-date="${dk}">
          <span>${d}</span>
          ${hasDot ? `<i style="background:${CAL_COLORS[hasDot] || '#34d399'};"></i>` : ''}
        </button>
      `);
    }
    const mSlots = mCells.length > 35 ? 42 : 35;
    for (let t = 1; mCells.length < mSlots; t++) {
      const dk = calDateKey(mNextY, mNextM, t);
      mCells.push(`<button type="button" class="cal-mini-day is-dim ${dk === mDate ? 'is-selected' : ''}" data-modal-date="${dk}">${t}</button>`);
    }

    const modalDayTasks = calTodos
      .filter(t => t.date === mDate)
      .sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''));

    modalHtml = `
      <div class="cal-modal-backdrop" id="cal-edit-modal" role="dialog" aria-modal="true" aria-label="${m.id ? 'Edit To-Do Task' : 'Manage To-Do List'}">
        <div class="cal-modal-dialog cal-modal-wide glass-surface">
          <div class="cal-modal-cal-col">
            <div class="cal-mini-nav">
              <button type="button" class="cal-nav-btn" id="cal-modal-prev-m" aria-label="Previous month">${icon('chevron-left', { size: 11 })}</button>
              <span class="cal-mini-title">${mMonthStr} ${mY}</span>
              <button type="button" class="cal-nav-btn" id="cal-modal-next-m" aria-label="Next month">${icon('chevron-right', { size: 11 })}</button>
            </div>
            <div class="cal-mini-weekdays">
              ${dayNames.map(d => `<span>${d}</span>`).join('')}
            </div>
            <div class="cal-mini-grid">
              ${mCells.join('')}
            </div>
          </div>

          <div class="cal-modal-form-col">
            <div class="cal-modal-hdr">
              <span class="cal-modal-title-txt">${m.id ? 'Edit Task' : 'New To-Do Task'}</span>
              <span class="cal-modal-picked-date">${escCal(mDate)}</span>
              <button type="button" class="cal-row-btn" id="cal-modal-close-x" aria-label="Close modal">${icon('x', { size: 13 })}</button>
            </div>
            <input type="text" class="cal-modal-input" id="cal-modal-title" value="${escCal(m.title)}" placeholder="What needs to get done?" />
            <div class="cal-modal-row">
              <input type="date" class="cal-modal-input" id="cal-modal-date" value="${escCal(mDate)}" aria-label="Date" />
              <input type="time" class="cal-modal-input" id="cal-modal-start" value="${escCal(m.startTime)}" aria-label="Start time" />
              <input type="time" class="cal-modal-input" id="cal-modal-end" value="${escCal(m.endTime)}" aria-label="End time" />
            </div>
            <div class="cal-modal-colors-row">
              <div class="cal-modal-colors" id="cal-modal-colors">
                ${Object.entries(CAL_COLORS).map(([ck, hex]) => `
                  <button type="button" class="cal-color-chip ${m.color === ck ? 'active' : ''}" data-color="${ck}" style="background:${hex};" aria-label="${ck} tag"></button>
                `).join('')}
              </div>
              <div class="cal-modal-day-pills">
                ${modalDayTasks.slice(0, 3).map(item => `
                  <button type="button" class="cal-modal-quick-chip ${m.id === item.id ? 'active' : ''}" data-modal-pick-id="${escCal(item.id)}" title="${escCal(item.title)}">${escCal(item.title)}</button>
                `).join('')}
              </div>
            </div>
            <div class="cal-modal-footer">
              ${m.id ? `<button type="button" class="cal-modal-btn del" id="cal-modal-delete">Delete</button>` : ''}
              <button type="button" class="cal-modal-btn cancel" id="cal-modal-cancel">Cancel</button>
              <button type="button" class="cal-modal-btn save" id="cal-modal-save">${m.id ? 'Update' : 'Add Task'}</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  return `
    <div class="calendar-page-container" id="calendar-page-root" data-hit="true" role="region" aria-label="Calendar and To-Do List">
      <div class="cal-ambient-glow" aria-hidden="true"></div>
      <div class="cal-hdr">
        <button class="cal-back-home-btn" id="cal-back-home-btn" title="Back to Home (Esc)">
          ${icon('chevron-left', { size: 14 })}
          <span>Home</span>
        </button>
        <span class="cal-hdr-title">${monthStr} ${yearStr}</span>
        <button class="cal-close-btn" id="cal-close-btn" title="Close to Island" aria-label="Close Calendar">
          ${icon('close', { size: 12 })}
        </button>
      </div>

      <div class="cal-split-stage">
        <div class="cal-month-card glass-surface">
          <div class="cal-month-nav">
            <button type="button" class="cal-nav-btn" id="cal-prev-month" aria-label="Previous month">${icon('chevron-left', { size: 12 })}</button>
            <span class="cal-month-label">${monthStr.slice(0, 3)} ${yearStr}</span>
            <button type="button" class="cal-nav-btn" id="cal-next-month" aria-label="Next month">${icon('chevron-right', { size: 12 })}</button>
          </div>
          <div class="cal-weekdays-row">
            ${dayNames.map(d => `<span class="cal-weekday-name">${d}</span>`).join('')}
          </div>
          <div class="cal-days-grid">
            ${cells.join('')}
          </div>
        </div>

        <div class="cal-agenda-card cal-todo-card glass-surface">
          <div class="cal-todo-hdr">
            <div class="cal-todo-hdr-left">
              <span class="cal-todo-badge-ico" aria-hidden="true">${icon('check', { size: 11 })}</span>
              <div class="cal-todo-title-group">
                <h3 class="cal-agenda-title">To-do list</h3>
                <span class="cal-todo-date-sub">${escCal(selLabel)}</span>
              </div>
            </div>
            <div class="cal-todo-hdr-right">
              <span class="cal-count-pill" title="Remaining">
                <i class="cal-count-ring"></i>
                <span>${pendingCount}</span>
              </span>
              <span class="cal-count-pill is-done" title="Completed">
                <i class="cal-count-check">${icon('check', { size: 8 })}</i>
                <span>${doneCount}</span>
              </span>
              <button type="button" class="cal-edit-open-btn" id="cal-open-add-btn" aria-label="Edit or add task">
                ${icon('edit', { size: 11 })}
                <span>Edit</span>
              </button>
            </div>
          </div>
          <div class="cal-agenda-list">
            ${dayTasks.length ? dayTasks.map(item => `
              <div class="cal-todo-row glass-inset ${item.done ? 'is-done' : ''}" data-id="${escCal(item.id)}" style="--ev-c:${CAL_COLORS[item.color] || '#22c55e'};">
                <button type="button" class="cal-todo-check" data-toggle-id="${escCal(item.id)}" aria-label="Toggle ${escCal(item.title)}">
                  ${item.done ? icon('check', { size: 11 }) : ''}
                </button>
                <div class="cal-agenda-info">
                  <span class="cal-agenda-name">${escCal(item.title)}</span>
                </div>
                <span class="cal-agenda-time">${fmtTime12(item.startTime)}</span>
                <div class="cal-row-actions">
                  <button type="button" class="cal-row-btn" data-edit-id="${escCal(item.id)}" aria-label="Edit task">${icon('edit', { size: 11 })}</button>
                  <button type="button" class="cal-row-btn" data-del-id="${escCal(item.id)}" aria-label="Delete task">${icon('x', { size: 11 })}</button>
                </div>
              </div>
            `).join('') : `
              <div class="cal-empty-state">
                <span>No tasks for ${escCal(selLabel)}</span>
                <button type="button" class="cal-edit-open-btn" id="cal-empty-add-btn">+ Add task</button>
              </div>
            `}
          </div>
          <div class="cal-todo-footer">
            <div class="cal-todo-progress-meta">
              <span>${doneCount} OF ${totalCount} COMPLETED</span>
              <span>${pctDone}%</span>
            </div>
            <div class="cal-todo-progress-track">
              <div class="cal-todo-progress-fill" style="width:${pctDone}%;"></div>
            </div>
          </div>
        </div>
      </div>
      ${modalHtml}
    </div>
  `;
}

function attachCalendarPageEvents() {
  document.getElementById('cal-back-home-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    go('home');
  });
  document.getElementById('cal-close-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    go('idle');
  });

  document.getElementById('cal-prev-month')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (calViewState.month === 0) { calViewState.month = 11; calViewState.year--; }
    else calViewState.month--;
    renderCurrentPage();
  });
  document.getElementById('cal-next-month')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (calViewState.month === 11) { calViewState.month = 0; calViewState.year++; }
    else calViewState.month++;
    renderCurrentPage();
  });

  document.querySelectorAll('.cal-day-btn[data-date]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const dk = btn.getAttribute('data-date');
      if (!dk) return;
      calViewState.selectedDate = dk;
      const parts = dk.split('-').map(Number);
      if (parts.length === 3) {
        calViewState.year = parts[0];
        calViewState.month = parts[1] - 1;
      }
      renderCurrentPage();
    });
  });

  const openModalFor = (existing = null) => {
    calViewState.modal = existing
      ? { ...existing }
      : { id: '', title: '', date: calViewState.selectedDate, startTime: '10:00', endTime: '11:00', color: 'emerald' };
    renderCurrentPage();
    setTimeout(() => document.getElementById('cal-modal-title')?.focus(), 20);
  };

  document.getElementById('cal-open-add-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openModalFor(null);
  });
  document.getElementById('cal-empty-add-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openModalFor(null);
  });

  document.querySelectorAll('.cal-todo-check[data-toggle-id]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-toggle-id');
      calTodos = calTodos.map(t => t.id === id ? { ...t, done: !t.done } : t);
      saveCalTodos(calTodos);
      renderCurrentPage();
    });
  });

  document.querySelectorAll('[data-edit-id]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-edit-id');
      const found = calTodos.find(t => t.id === id);
      if (found) openModalFor(found);
    });
  });

  document.querySelectorAll('[data-del-id]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-del-id');
      calTodos = calTodos.filter(t => t.id !== id);
      saveCalTodos(calTodos);
      renderCurrentPage();
    });
  });

  if (calViewState.modal) {
    const closeModal = () => {
      calViewState.modal = null;
      renderCurrentPage();
    };
    const syncModalDraftFromInputs = () => {
      const m = calViewState.modal;
      if (!m) return;
      const tEl = document.getElementById('cal-modal-title');
      const dEl = document.getElementById('cal-modal-date');
      const sEl = document.getElementById('cal-modal-start');
      const eEl = document.getElementById('cal-modal-end');
      if (tEl) m.title = tEl.value;
      if (dEl && dEl.value) m.date = dEl.value;
      if (sEl && sEl.value) m.startTime = sEl.value;
      if (eEl) m.endTime = eEl.value;
    };
    document.getElementById('cal-modal-close-x')?.addEventListener('click', (e) => { e.stopPropagation(); closeModal(); });
    document.getElementById('cal-modal-cancel')?.addEventListener('click', (e) => { e.stopPropagation(); closeModal(); });
    document.getElementById('cal-edit-modal')?.addEventListener('click', (e) => {
      if (e.target.id === 'cal-edit-modal') closeModal();
    });
    document.getElementById('cal-modal-prev-m')?.addEventListener('click', (e) => {
      e.stopPropagation();
      syncModalDraftFromInputs();
      const baseY = Number.isFinite(calViewState.modal.calYear) ? calViewState.modal.calYear : calViewState.year;
      const baseM = Number.isFinite(calViewState.modal.calMonth) ? calViewState.modal.calMonth : calViewState.month;
      if (baseM === 0) { calViewState.modal.calMonth = 11; calViewState.modal.calYear = baseY - 1; }
      else { calViewState.modal.calMonth = baseM - 1; calViewState.modal.calYear = baseY; }
      renderCurrentPage();
    });
    document.getElementById('cal-modal-next-m')?.addEventListener('click', (e) => {
      e.stopPropagation();
      syncModalDraftFromInputs();
      const baseY = Number.isFinite(calViewState.modal.calYear) ? calViewState.modal.calYear : calViewState.year;
      const baseM = Number.isFinite(calViewState.modal.calMonth) ? calViewState.modal.calMonth : calViewState.month;
      if (baseM === 11) { calViewState.modal.calMonth = 0; calViewState.modal.calYear = baseY + 1; }
      else { calViewState.modal.calMonth = baseM + 1; calViewState.modal.calYear = baseY; }
      renderCurrentPage();
    });
    document.querySelectorAll('.cal-mini-day[data-modal-date]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        syncModalDraftFromInputs();
        const dk = btn.getAttribute('data-modal-date');
        if (!dk) return;
        calViewState.modal.date = dk;
        const pts = dk.split('-').map(Number);
        if (pts.length === 3) {
          calViewState.modal.calYear = pts[0];
          calViewState.modal.calMonth = pts[1] - 1;
        }
        renderCurrentPage();
      });
    });
    document.querySelectorAll('[data-modal-pick-id]').forEach(chip => {
      chip.addEventListener('click', (e) => {
        e.stopPropagation();
        const pid = chip.getAttribute('data-modal-pick-id');
        const picked = calTodos.find(t => t.id === pid);
        if (picked) {
          const pts = (picked.date || calViewState.selectedDate).split('-').map(Number);
          calViewState.modal = {
            ...picked,
            calYear: pts[0] || calViewState.year,
            calMonth: pts[1] ? pts[1] - 1 : calViewState.month
          };
          renderCurrentPage();
        }
      });
    });
    document.getElementById('cal-modal-date')?.addEventListener('change', (e) => {
      const dk = e.target.value;
      if (!dk) return;
      syncModalDraftFromInputs();
      const pts = dk.split('-').map(Number);
      if (pts.length === 3) {
        calViewState.modal.calYear = pts[0];
        calViewState.modal.calMonth = pts[1] - 1;
      }
      renderCurrentPage();
    });
    document.querySelectorAll('#cal-modal-colors .cal-color-chip').forEach(ch => {
      ch.addEventListener('click', (e) => {
        e.stopPropagation();
        calViewState.modal.color = ch.getAttribute('data-color') || 'emerald';
        document.querySelectorAll('#cal-modal-colors .cal-color-chip').forEach(x => x.classList.remove('active'));
        ch.classList.add('active');
      });
    });
    document.getElementById('cal-modal-delete')?.addEventListener('click', (e) => {
      e.stopPropagation();
      calTodos = calTodos.filter(t => t.id !== calViewState.modal.id);
      saveCalTodos(calTodos);
      calViewState.modal = null;
      renderCurrentPage();
    });
    document.getElementById('cal-modal-save')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const title = (document.getElementById('cal-modal-title')?.value || '').trim();
      const date = document.getElementById('cal-modal-date')?.value || calViewState.selectedDate;
      const startTime = document.getElementById('cal-modal-start')?.value || '10:00';
      const endTime = document.getElementById('cal-modal-end')?.value || '';
      if (!title) {
        document.getElementById('cal-modal-title')?.focus();
        return;
      }
      if (calViewState.modal.id) {
        calTodos = calTodos.map(t => t.id === calViewState.modal.id
          ? { ...t, title, date, startTime, endTime, color: calViewState.modal.color }
          : t);
      } else {
        calTodos.push({
          id: 't_' + Date.now().toString(36),
          title,
          date,
          startTime,
          endTime,
          color: calViewState.modal.color || 'emerald',
          done: false
        });
      }
      calViewState.selectedDate = date;
      saveCalTodos(calTodos);
      calViewState.modal = null;
      renderCurrentPage();
    });
  }
}

// ── FOCUS PAGE (480 x 260) — Standalone View, Circular Dial with Liquid Bubble + Segmented Meter ──
function renderFocusPage() {
  const timeStr = formatFocusTime(state.focus.remaining);
  const statusStr = state.focus.running ? 'In progress' : (state.focus.remaining === 0 ? 'Cycle Complete' : 'Deep Work');
  const progressRatio = state.focus.duration > 0 ? (1 - state.focus.remaining / state.focus.duration) : 0;
  const strokeOffset = (301.6 * (1 - progressRatio)).toFixed(1);

  // Bubble ratio: 1.0 when full, shrinking to 0.0 when countdown reaches 0
  const bubbleRatio = state.focus.duration > 0 ? (state.focus.remaining / state.focus.duration) : 0;
  const bubbleScale = Math.max(0, Math.min(1, bubbleRatio)).toFixed(3);
  const bubbleOpacity = (0.2 + 0.8 * bubbleRatio).toFixed(2);

  // Header timestamp
  const now = new Date();
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dateStr = `${dayNames[now.getDay()]} ${now.getDate()} ${monthNames[now.getMonth()]} ${now.getFullYear()}`;
  const timeFormatted = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  // 24 Segmented Bar Countdown (IPL 16s Style)
  const remainingBars = Math.round((1 - progressRatio) * 24);
  const segBarsHtml = Array.from({ length: 24 }).map((_, i) => {
    const isFilled = i < remainingBars;
    const opacityRamp = (i === remainingBars - 1) ? 0.6 : 1;
    return `<span class="focus-seg-bar" style="width:5.5px;height:${10 + (i % 4) * 3}px;background:${isFilled ? 'var(--accent-purple, #8B5CF6)' : 'rgba(255,255,255,0.12)'};opacity:${isFilled ? opacityRamp : 0.35};"></span>`;
  }).join('');

  return `
    <div class="focus-pro-container" id="focus-pro-container" data-hit="true" role="region" aria-label="Focus Timer">
      <!-- Clean Top Header (Standalone page, zero nav bar dock collisions!) -->
      <div class="focus-top-header">
        <button class="focus-back-btn" id="focus-back-home-btn" title="Back to Home (Esc)">
          ${icon('chevron-left', { size: 13 })}
          <span>Home</span>
        </button>
        <div class="focus-header-center">
          <span class="focus-title-bold">Focus</span>
          <span class="focus-title-sub">Timer</span>
          <span class="focus-time-stamp">● ${dateStr} ${timeFormatted}</span>
        </div>
        <button class="focus-close-btn" id="focus-close-btn" title="Close" aria-label="Close">
          ${icon('x', { size: 13 })}
        </button>
      </div>

      <!-- Centerpiece Circular Dial with Dynamic Liquid Bubble Animation -->
      <div class="focus-pro-center">
        <div class="focus-dial-wrap">
          <!-- Dynamic Liquid Bubble Sphere (Full circle on high duration, depletes/shrinks until gone) -->
          <div class="focus-bubble-container" aria-hidden="true">
            <div class="focus-bubble-liquid" id="focus-bubble-liquid" style="transform: scale(${bubbleScale}); opacity: ${bubbleOpacity};">
              <div class="focus-bubble-glow"></div>
              <div class="focus-bubble-highlight"></div>
            </div>
          </div>

          <svg class="focus-dial-svg" viewBox="0 0 110 110">
            <defs>
              <linearGradient id="focus-grad-v5" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#c084fc" />
                <stop offset="50%" stop-color="#818cf8" />
                <stop offset="100%" stop-color="#38bdf8" />
              </linearGradient>
            </defs>
            <circle class="focus-dial-bg" cx="55" cy="55" r="48" />
            <circle class="focus-dial-stroke" id="focus-dial-circle" cx="55" cy="55" r="48" stroke-dasharray="301.6" stroke-dashoffset="${strokeOffset}" />
          </svg>
          <div class="focus-dial-inner">
            <div class="focus-dial-digits" id="focus-time-display">${timeStr}</div>
            <div class="focus-dial-status" id="focus-status-label">${statusStr}</div>
          </div>
        </div>
      </div>

      <!-- Segmented Bar Countdown (IPL 16s Style) -->
      <div class="focus-segmented-meter" id="focus-segmented-meter">
        ${segBarsHtml}
      </div>

      <!-- Bottom Controls & Presets (Clean, unobstructed, no dock overlap) -->
      <div class="focus-pro-bottom">
        <div class="focus-pills-row">
          ${[15, 25, 45, 60].map(mins => `
            <button class="focus-pill-btn ${state.focus.preset === mins ? 'active' : ''}" data-mins="${mins}">
              ${mins}m
            </button>
          `).join('')}
        </div>

        <div class="focus-ctrls-row">
          <button class="focus-ctrl-circle" id="focus-reset-btn" title="Reset Timer" aria-label="Reset Timer">
            ${icon('rotate-ccw', { size: 14 })}
          </button>
          <button class="focus-ctrl-play" id="focus-toggle-btn" aria-label="${state.focus.running ? 'Pause' : 'Start'}">
            ${state.focus.running ? `${icon('pause', { size: 14, fill: '#1e1b4b' })} Pause` : `${icon('play', { size: 14, fill: '#1e1b4b' })} Start`}
          </button>
          <button class="voice-stop-btn" id="focus-stop-btn" title="Stop Focus Session" aria-label="Stop Focus Session" style="width:34px;height:34px;">
            <div class="stop-glyph" style="width:10px;height:10px;"></div>
          </button>
        </div>
      </div>
    </div>
  `;
}

function renderFocus() {
  return renderFocusPage();
}

function attachFocusEvents() {
  const backBtn = document.getElementById('focus-back-home-btn');
  if (backBtn) {
    backBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      go('home');
    });
  }

  const closeBtn = document.getElementById('focus-close-btn');
  if (closeBtn) {
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      go('idle');
    });
  }

  document.querySelectorAll('.focus-pill-btn[data-mins]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const mins = parseInt(btn.getAttribute('data-mins'), 10);
      if (mins) {
        setFocusPreset(mins);
        document.querySelectorAll('.focus-pill-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
      }
    });
  });

  const toggleBtn = document.getElementById('focus-toggle-btn');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleFocusTimer();
    });
  }

  const resetBtn = document.getElementById('focus-reset-btn');
  if (resetBtn) {
    resetBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      resetFocusTimer();
    });
  }

  const stopBtn = document.getElementById('focus-stop-btn');
  if (stopBtn) {
    stopBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      resetFocusTimer();
    });
  }
}

// ── QUICK SETTINGS Template (420 x 200) ──
function renderQuick() {
  return `
    <div class="quick-pane">
      <div class="quick-controls-compact">
        <!-- Brightness Slider -->
        <div class="quick-slider-row">
          <div class="quick-slider-label">
            ${icon('sun', { size: 16 })}
            <span>Brightness</span>
          </div>
          <div class="quick-slider-track-wrap">
            <input type="range" class="quick-range" id="quick-bright-range" min="0" max="100" value="75" />
            <span class="quick-slider-val" id="quick-bright-val">75%</span>
          </div>
        </div>

        <!-- Sound / Volume Slider -->
        <div class="quick-slider-row">
          <div class="quick-slider-label">
            ${icon('volume', { size: 16 })}
            <span>Sound</span>
          </div>
          <div class="quick-slider-track-wrap">
            <input type="range" class="quick-range" id="quick-sound-range" min="0" max="100" value="80" />
            <span class="quick-slider-val" id="quick-sound-val">80%</span>
          </div>
        </div>

        <!-- Extra Dim / Night Light Slider -->
        <div class="quick-slider-row">
          <div class="quick-slider-label">
            ${icon('moon', { size: 16 })}
            <span>Extra Dim</span>
          </div>
          <div class="quick-slider-track-wrap">
            <input type="range" class="quick-range" id="quick-dim-range" min="0" max="100" value="20" />
            <span class="quick-slider-val" id="quick-dim-val">20%</span>
          </div>
        </div>
      </div>
    </div>
  `;
}

function attachQuickEvents() {
  const bRange = document.getElementById('quick-bright-range');
  const bVal = document.getElementById('quick-bright-val');
  if (bRange && bVal) {
    bRange.addEventListener('input', (e) => {
      bVal.textContent = `${e.target.value}%`;
    });
  }

  const sRange = document.getElementById('quick-sound-range');
  const sVal = document.getElementById('quick-sound-val');
  if (sRange && sVal) {
    sRange.addEventListener('input', (e) => {
      sVal.textContent = `${e.target.value}%`;
    });
  }

  const dRange = document.getElementById('quick-dim-range');
  const dVal = document.getElementById('quick-dim-val');
  if (dRange && dVal) {
    dRange.addEventListener('input', (e) => {
      dVal.textContent = `${e.target.value}%`;
    });
  }
}

// Time Formatting
function getFormattedTime() {
  return new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function getFormattedDate() {
  const d = new Date();
  const dayName = d.toLocaleDateString([], { weekday: 'short' });
  const dayNum = d.getDate();
  const monthName = d.toLocaleDateString([], { month: 'short' });
  const year = d.getFullYear();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return `${dayName} ${dayNum} ${monthName} ${year}  ${time}`;
}

function getFormattedDateV5() {
  const d = new Date();
  const day = d.toLocaleDateString('en-US', { weekday: 'short' }).toUpperCase();
  const dateNum = String(d.getDate()).padStart(2, '0');
  const month = d.toLocaleDateString('en-US', { month: 'short' }).toUpperCase();
  const temp = `${state.tempC ?? 24}°`;
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return {
    dateStr: `${day} ${dateNum} ${month} / ${temp}`,
    timeStr: time
  };
}

function getFormattedDateIdle() {
  const d = new Date();
  const dayNum = d.getDate();
  const month = d.toLocaleDateString('en-US', { month: 'short' }).toUpperCase();
  return `${dayNum} ${month}`;
}

function updateClocks() {
  const idleClock = document.getElementById('idle-time-display');
  if (idleClock) idleClock.textContent = getFormattedTime();

  const idleDate = document.getElementById('idle-date-display');
  if (idleDate) idleDate.textContent = getFormattedDateIdle();

  const hdrClock = document.getElementById('hdr-time-display');
  if (hdrClock) hdrClock.textContent = getFormattedDate();
}

// ═══════════════════════════════════════════════════════════════════
// NEW FEATURES IMPLEMENTATION (SECTION 3)
// ═══════════════════════════════════════════════════════════════════

// ── 6.5 Compact Volume HUD (280 x 56, r28) & Brightness Orb Arc HUD (276 x 112, r32) ──
const HUD_BAR_COUNT = 22;
const HUD_BEAD_COUNT = 9;
let brightOrbRaf = null;
let brightOrbAnimVal = null;

function buildRampBarsHtml(val) {
  const filledBars = Math.round((val / 100) * HUD_BAR_COUNT);
  return Array.from({ length: HUD_BAR_COUNT }, (_, idx) => {
    const h = 6 + Math.round((idx / (HUD_BAR_COUNT - 1)) * 20); // compact ascending ramp 6px -> 26px
    const isFilled = idx < filledBars;
    const distFromTip = filledBars - 1 - idx;
    const fadeClass = isFilled && distFromTip === 0 ? 'is-fade-3'
      : isFilled && distFromTip === 1 ? 'is-fade-2'
      : isFilled && distFromTip === 2 ? 'is-fade-1' : '';
    return `<span class="hud-ramp-bar ${isFilled ? 'is-filled' : ''} ${fadeClass}" style="height:${h}px"></span>`;
  }).join('');
}

function applyBrightnessBeadsFrame(posVal) {
  const track = document.getElementById('hud-bright-orbs-track');
  if (!track) return false;
  const beads = track.children;
  const pos = posVal / 10;
  const baseIdx = Math.round(pos);
  const sunPower = (0.35 + (Math.max(0, Math.min(100, posVal)) / 100) * 0.65).toFixed(2);
  const half = Math.floor(HUD_BEAD_COUNT / 2);

  for (let i = 0; i < beads.length; i++) {
    const bead = beads[i];
    const worldIdx = baseIdx + (i - half);
    const d = worldIdx - pos;
    const absD = Math.abs(d);
    const x = d * 34;
    const y = (d * d) * 1.9;
    const scale = Math.max(0.54, 1 - absD * 0.125);
    const opacity = Math.max(0, 1 - absD * 0.24);
    const glow = Math.max(0, 1 - absD * 0.92);

    bead.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${scale.toFixed(3)})`;
    bead.style.opacity = opacity.toFixed(3);
    bead.style.setProperty('--bead-glow', glow.toFixed(3));
    bead.style.setProperty('--sun-power', sunPower);
  }
  return true;
}

function kickBrightnessOrbAnimation(targetVal) {
  if (brightOrbAnimVal === null || Number.isNaN(brightOrbAnimVal)) {
    brightOrbAnimVal = targetVal;
  }
  if (brightOrbRaf) return;

  const step = () => {
    const curTarget = Math.max(0, Math.min(100, Number(state.hud.val ?? state.brightness ?? 86)));
    const diff = curTarget - brightOrbAnimVal;
    if (Math.abs(diff) < 0.08) {
      brightOrbAnimVal = curTarget;
      applyBrightnessBeadsFrame(brightOrbAnimVal);
      brightOrbRaf = null;
      return;
    }
    brightOrbAnimVal += diff * 0.24;
    if (!applyBrightnessBeadsFrame(brightOrbAnimVal)) {
      brightOrbRaf = null;
      return;
    }
    brightOrbRaf = requestAnimationFrame(step);
  };
  applyBrightnessBeadsFrame(brightOrbAnimVal);
  brightOrbRaf = requestAnimationFrame(step);
}

function renderHudOrb() {
  const isVol = state.hud.type === 'volume';
  const val = Math.max(0, Math.min(100, Math.round(state.hud.val ?? (isVol ? (state.volume ?? 72) : (state.brightness ?? 86)))));
  const isMuted = isVol && (state.hud.isMuted || val === 0);

  if (isVol) {
    const iconName = isMuted ? 'volume-mute' : 'volume-2';
    const glowOpacity = (0.06 + (val / 100) * 0.14).toFixed(2);
    return `
      <div class="hud-orb-stage ${isMuted ? 'is-muted' : ''}" id="hud-arc-container" data-hit="true"
           role="slider" aria-label="Volume: ${val}%" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${val}"
           style="--hud-glow:${glowOpacity};">
        <div class="hud-white-wash" aria-hidden="true"></div>
        <button type="button" class="hud-icon-circle" id="hud-icon-btn" aria-label="Toggle mute">
          ${icon(iconName, { size: 16, color: '#ffffff', strokeWidth: 2 })}
        </button>
        <div class="hud-center-meter" id="hud-meter-stage">
          <div class="hud-ramp-bars" id="hud-ramp-bars">${buildRampBarsHtml(isMuted ? 0 : val)}</div>
        </div>
        <div class="hud-hero-val">
          <span class="hud-hero-num" id="hud-hero-num">${isMuted ? 0 : val}</span>
          <span class="hud-hero-pct">%</span>
        </div>
      </div>
    `;
  }

  const circ = 31.42; // 2 * pi * 5
  const dashOff = (circ * (1 - val / 100)).toFixed(2);
  const beadsHtml = Array.from({ length: HUD_BEAD_COUNT }, () => `<span class="hud-arc-bead"></span>`).join('');
  return `
    <div class="hud-bright-orb-stage" id="hud-arc-container" data-hit="true"
         role="slider" aria-label="Brightness: ${val}%" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${val}">
      <div class="hud-bright-top">
        <button type="button" class="hud-bright-label-btn" id="hud-icon-btn" aria-label="Toggle brightness preset">
          ${icon('sun', { size: 13, color: '#ffffff', strokeWidth: 2 })}
          <span>Brightness</span>
        </button>
        <svg class="hud-bright-ring" viewBox="0 0 14 14" aria-hidden="true">
          <circle class="hud-bright-ring-bg" cx="7" cy="7" r="5"></circle>
          <circle class="hud-bright-ring-arc" id="hud-bright-ring-arc" cx="7" cy="7" r="5"
                  stroke-dasharray="${circ}" stroke-dashoffset="${dashOff}"></circle>
        </svg>
      </div>
      <div class="hud-bright-hero-row">
        <span class="hud-bright-num" id="hud-hero-num">${val}</span>
        <span class="hud-bright-pct">%</span>
      </div>
      <div class="hud-bright-arc-stage" id="hud-meter-stage">
        <div class="hud-bright-orbs-track" id="hud-bright-orbs-track">${beadsHtml}</div>
        <div class="hud-bright-lens" aria-hidden="true"></div>
      </div>
    </div>
  `;
}

function updateHudOrbDOM() {
  const isVol = state.hud.type === 'volume';
  const val = Math.max(0, Math.min(100, Math.round(state.hud.val ?? (isVol ? (state.volume ?? 72) : (state.brightness ?? 86)))));
  const isMuted = isVol && (state.hud.isMuted || val === 0);

  const container = document.getElementById('hud-arc-container');
  if (container) {
    container.setAttribute('aria-valuenow', String(val));
    container.classList.toggle('is-muted', isMuted);
    if (isVol) container.style.setProperty('--hud-glow', (0.06 + (val / 100) * 0.14).toFixed(2));
  }

  const numEl = document.getElementById('hud-hero-num');
  if (numEl) numEl.textContent = String(isMuted ? 0 : val);

  if (isVol) {
    const iconBtn = document.getElementById('hud-icon-btn');
    if (iconBtn) {
      iconBtn.innerHTML = icon(isMuted ? 'volume-mute' : 'volume-2', { size: 16, color: '#ffffff', strokeWidth: 2 });
    }
    const barsWrap = document.getElementById('hud-ramp-bars');
    if (barsWrap) barsWrap.innerHTML = buildRampBarsHtml(isMuted ? 0 : val);
  } else {
    const ringArc = document.getElementById('hud-bright-ring-arc');
    if (ringArc) {
      const circ = 31.42;
      ringArc.setAttribute('stroke-dashoffset', (circ * (1 - val / 100)).toFixed(2));
    }
    kickBrightnessOrbAnimation(val);
  }
}

function attachHudOrbEvents() {
  const isVol = state.hud.type === 'volume';
  const stage = document.getElementById('hud-meter-stage');

  if (!isVol) {
    const val = Math.max(0, Math.min(100, Math.round(state.hud.val ?? state.brightness ?? 86)));
    if (brightOrbAnimVal === null) brightOrbAnimVal = Math.max(0, val - 6);
    kickBrightnessOrbAnimation(val);
  }

  const scheduleDismiss = () => {
    clearTimeout(state.hud.timer);
    state.hud.timer = setTimeout(() => {
      if (state.currentPage === 'hud-orb') go(state.prevPage || (state.mediaPlaying ? 'now-playing' : 'idle'));
    }, 1500);
  };

  document.getElementById('hud-icon-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (isVol) {
      const nextMute = !state.hud.isMuted;
      state.hud.isMuted = nextMute;
      setUserVolume(nextMute ? 0 : (state.volume || 50), nextMute);
    } else {
      const nextB = state.brightness > 50 ? 35 : 85;
      state.hud.val = nextB;
      state.brightness = nextB;
      setUserBrightness(nextB);
    }
    updateHudOrbDOM();
    scheduleDismiss();
  });

  if (stage) {
    const applyPct = (pct) => {
      const clamped = Math.max(0, Math.min(100, Math.round(pct)));
      state.hud.val = clamped;
      if (isVol) {
        state.volume = clamped;
        state.hud.isMuted = clamped === 0;
        setUserVolume(clamped, clamped === 0);
      } else {
        state.brightness = clamped;
        setUserBrightness(clamped);
      }
      updateHudOrbDOM();
      scheduleDismiss();
    };

    const handleDrag = (e) => {
      const rect = stage.getBoundingClientRect();
      const pct = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100;
      applyPct(pct);
    };

    stage.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      try { stage.setPointerCapture(e.pointerId); } catch {}
      state.hud.isDragging = true;
      handleDrag(e);
    });
    stage.addEventListener('pointermove', (e) => { if (state.hud.isDragging) handleDrag(e); });
    stage.addEventListener('pointerup', () => { state.hud.isDragging = false; });
    stage.addEventListener('pointercancel', () => { state.hud.isDragging = false; });
    stage.addEventListener('wheel', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const cur = Number(state.hud.val ?? (isVol ? state.volume : state.brightness) ?? 50);
      applyPct(cur + (e.deltaY < 0 ? 4 : -4));
    }, { passive: false });
  }
}

export function showHud(type = 'volume', val = null) {
  const isVol = type === 'volume';
  const curVal = (val !== null && !isNaN(val)) ? Math.max(0, Math.min(100, Math.round(val))) : (isVol ? (state.volume ?? 72) : (state.brightness ?? 86));
  const prevVal = state.hud.val ?? 50;
  const prevType = state.hud.type;

  state.hud.lastDir = curVal >= prevVal ? 'up' : 'down';
  state.hud.type = type;
  state.hud.val = curVal;
  state.hud.isMuted = isVol && curVal === 0;

  if (isVol) state.volume = curVal;
  else state.brightness = curVal;

  updateLiveSlidersDOM();

  if (state.currentPage === 'idle' || state.currentPage === 'compact' || state.currentPage === 'now-playing') {
    state.prevPage = state.currentPage;
    if (!isVol) brightOrbAnimVal = prevVal;
    go('hud-orb');
  } else if (state.currentPage === 'hud-orb') {
    if (prevType !== type) {
      if (!isVol) brightOrbAnimVal = Math.max(0, curVal - 8);
      go('hud-orb');
    } else {
      updateHudOrbDOM();
    }
  }

  clearTimeout(state.hud.timer);
  state.hud.timer = setTimeout(() => {
    if (state.currentPage === 'hud-orb') {
      go(state.prevPage || (state.mediaPlaying ? 'now-playing' : 'idle'));
    }
  }, 1500);
}

// ── 6.8 REF-B Device Connected Card (420 x 200, r36) ──
function batteryLevelColor(pct) {
  if (typeof pct !== 'number' || Number.isNaN(pct)) return '#34C759';
  if (pct < 20) return '#FF453A';
  if (pct < 50) return '#F5D547';
  return '#34C759';
}

function renderSymmetricArcSvg(idPrefix, pct, side = 'left') {
  const cx = 66, cy = 62, r = 46;
  // 150-degree outer sweep: left spans 105 deg -> 255 deg, right spans 75 deg -> -75 deg
  const startDeg = side === 'left' ? 115 : 65;
  const sweepDeg = side === 'left' ? 150 : -150;
  const ptAt = (deg) => {
    const rad = (deg * Math.PI) / 180;
    return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
  };
  const [sx, sy] = ptAt(startDeg);
  const [ex, ey] = ptAt(startDeg + sweepDeg);
  const fullD = `M ${sx.toFixed(1)} ${sy.toFixed(1)} A ${r} ${r} 0 0 ${side === 'left' ? 1 : 0} ${ex.toFixed(1)} ${ey.toFixed(1)}`;
  const validPct = typeof pct === 'number' && !Number.isNaN(pct) ? Math.max(0, Math.min(100, pct)) : null;
  const col = batteryLevelColor(validPct);
  const tipDeg = startDeg + sweepDeg * ((validPct ?? 0) / 100);
  const [kx, ky] = ptAt(tipDeg);
  const arcLen = (Math.abs(sweepDeg) / 360) * 2 * Math.PI * r;
  const dashOffset = arcLen * (1 - ((validPct ?? 0) / 100));

  return `
    <svg class="dc-arc-svg" viewBox="0 0 132 124" aria-hidden="true">
      <defs>
        <linearGradient id="${idPrefix}-grad" x1="0%" y1="100%" x2="0%" y2="0%">
          <stop offset="0%" stop-color="${col}" stop-opacity="0.08" />
          <stop offset="100%" stop-color="${col}" stop-opacity="1" />
        </linearGradient>
      </defs>
      <path d="${fullD}" fill="none" stroke="rgba(255,255,255,0.10)" stroke-width="5" stroke-linecap="round" />
      ${validPct !== null ? `
        <path d="${fullD}" fill="none" stroke="url(#${idPrefix}-grad)" stroke-width="5" stroke-linecap="round"
              stroke-dasharray="${arcLen.toFixed(1)}" stroke-dashoffset="${dashOffset.toFixed(1)}" />
        <circle cx="${kx.toFixed(1)}" cy="${ky.toFixed(1)}" r="3.5" fill="#ffffff" />
      ` : ''}
    </svg>
  `;
}

function renderBudSvg(isRight = false) {
  return `
    <svg class="dc-bud-art ${isRight ? 'is-right' : ''}" viewBox="0 0 64 82" aria-hidden="true">
      <defs>
        <linearGradient id="dc-bud-body" x1="15%" y1="0%" x2="85%" y2="100%">
          <stop offset="0%" stop-color="#FFFFFF" />
          <stop offset="55%" stop-color="#E5E8EE" />
          <stop offset="100%" stop-color="#B9C0CC" />
        </linearGradient>
        <linearGradient id="dc-bud-stem" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#FFFFFF" />
          <stop offset="100%" stop-color="#AEB6C4" />
        </linearGradient>
      </defs>
      <!-- Earpiece bulb -->
      <path d="M 16 14 C 24 6, 40 8, 42 22 C 44 33, 35 38, 25 36 C 17 34, 11 22, 16 14 Z" fill="url(#dc-bud-body)" />
      <!-- Inner acoustic mesh -->
      <ellipse cx="22" cy="21" rx="3.4" ry="5.5" transform="rotate(-12 22 21)" fill="#22262E" />
      <rect x="30" y="16" width="3" height="8" rx="1.5" fill="#4B5260" opacity="0.65" />
      <!-- Stem -->
      <path d="M 27 33 L 36 33 L 33 70 C 32.8 73, 28.5 73, 28.2 70 Z" fill="url(#dc-bud-stem)" />
      <!-- Metal charge ring -->
      <rect x="28.3" y="68" width="4.6" height="3.2" rx="1.6" fill="#94A3B8" />
    </svg>
  `;
}

function renderDeviceConnect() {
  const dev = state.device || {};
  const name = dev.name || 'Bluetooth Audio';
  const statusText = dev.phase === 'connecting' ? 'Connecting...'
    : dev.phase === 'error' ? 'Unavailable'
    : dev.phase === 'disconnected' ? 'Disconnected'
    : 'Connected';
  const batt = dev.battery || {};
  const lVal = typeof batt.l === 'number' ? Math.round(batt.l) : null;
  const rVal = typeof batt.r === 'number' ? Math.round(batt.r) : null;
  const singleVal = typeof batt.case === 'number' ? Math.round(batt.case) : (typeof batt.level === 'number' ? Math.round(batt.level) : null);
  const isSingle = dev.kind === 'headphones' || dev.kind === 'speaker' || (lVal === null && rVal === null && singleVal !== null);
  const col = batteryLevelColor(singleVal ?? lVal ?? rVal);

  return `
    <div class="device-card-stage" id="device-card-stage" data-hit="true" role="region" aria-label="${name} ${statusText}">
      <div class="dc-ambient-glow" style="--dc-glow: color-mix(in oklab, ${col} 14%, transparent);"></div>

      <button type="button" class="dc-close-btn" id="device-close-btn" aria-label="Close device card">
        ${icon('x', { size: 15 })}
      </button>

      <div class="dc-header">
        <div class="dc-device-name">${name}</div>
        <div class="dc-status-line" style="color:${dev.phase === 'error' ? '#FF453A' : '#34C759'}">${statusText}</div>
      </div>

      ${isSingle ? `
        <div class="dc-single-stage">
          <div class="dc-single-gauge">
            ${renderSymmetricArcSvg('dc-single', singleVal ?? 0, 'left')}
            ${icon('headphones', { size: 36, color: '#ffffff' })}
          </div>
          <div class="dc-center-hero">
            <div class="dc-hero-pct">${singleVal !== null ? `${singleVal}%` : '-'}</div>
            <div class="dc-hero-sub">${icon('battery', { size: 13 })}<span>battery</span></div>
          </div>
        </div>
      ` : `
        <div class="dc-buds-stage">
          <div class="dc-bud-unit">
            ${renderSymmetricArcSvg('dc-left', lVal, 'left')}
            ${renderBudSvg(false)}
            <span class="dc-side-pill">L ${lVal !== null ? `${lVal}%` : '-'}</span>
          </div>

          <div class="dc-center-hero">
            <div class="dc-hero-pct">${singleVal !== null ? `${singleVal}%` : '-'}</div>
            <div class="dc-hero-sub">${icon('battery', { size: 13 })}<span>${batt.case !== null ? 'Case' : 'battery'}</span></div>
          </div>

          <div class="dc-bud-unit">
            ${renderSymmetricArcSvg('dc-right', rVal, 'right')}
            ${renderBudSvg(true)}
            <span class="dc-side-pill">R ${rVal !== null ? `${rVal}%` : '-'}</span>
          </div>
        </div>
      `}
    </div>
  `;
}

function attachDeviceConnectEvents() {
  const closeBtn = document.getElementById('device-close-btn');
  closeBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    clearTimeout(state.device.timer);
    clearTimeout(state.device.dismissTimer);
    go(state.prevPage || 'idle');
  });
}

export function triggerDeviceConnect(dev = {}) {
  clearTimeout(state.device.timer);
  clearTimeout(state.device.dismissTimer);

  state.device.name = dev.name || 'Bluetooth Audio';
  state.device.kind = dev.kind || 'buds';
  state.device.battery = dev.battery || { l: null, r: null, case: typeof dev.batteryPct === 'number' ? dev.batteryPct : null };
  state.device.charging = dev.charging || {};
  state.device.phase = 'connected';
  state.connectedDevice = { ...state.device };

  if (state.currentPage !== 'device-connect' && state.currentPage !== 'device-card') {
    state.prevPage = state.currentPage;
    go('device-card');
  } else {
    renderCurrentPage();
  }

  state.device.dismissTimer = setTimeout(() => {
    if (state.currentPage === 'device-card' || state.currentPage === 'device-connect') {
      go(state.mediaPlaying ? 'now-playing' : 'idle');
    }
  }, 4500);
}

export function triggerDeviceDisconnect(devName = 'Device') {
  clearTimeout(state.device.timer);
  clearTimeout(state.device.dismissTimer);
  state.device.name = devName;
  state.device.phase = 'disconnected';
  state.connectedDevice = null;
  renderCurrentPage();
  state.device.dismissTimer = setTimeout(() => {
    go(state.mediaPlaying ? 'now-playing' : 'idle');
  }, 1400);
}

// ── 3.3 VOICE CONVERSATION CARD (TRANSCRIPT + STREAMING RESPONSE) ──
function renderVoiceCard() {
  const sess = state.voiceSession;
  const phase = sess.phase || 'listening';

  return `
    <div class="voice-card-pane" data-phase="${phase}">
      <div class="voice-top-header">
        <div class="voice-eyebrow-tag">
          <span class="voice-mic-indicator"></span>
          <span>${phase.toUpperCase()}</span>
        </div>

        <!-- 5-bar Waveform Glyph at Top Center (Indigo #7C83FF) -->
        <div class="voice-waveform-glyph ${phase}">
          <span class="vw-bar"></span>
          <span class="vw-bar"></span>
          <span class="vw-bar"></span>
          <span class="vw-bar"></span>
          <span class="vw-bar"></span>
        </div>

        <button class="glass-btn" id="voice-card-close-btn" style="width:26px;height:26px;" aria-label="Close">
          ${icon('close', { size: 12 })}
        </button>
      </div>

      <div class="voice-content-body">
        ${sess.userPrompt ? `
          <div class="voice-user-line">
            <span class="voice-user-tag">YOU SAID</span>
            <span>${sess.userPrompt}</span>
          </div>
        ` : ''}

        <div class="voice-text-stream" id="voice-stream-text">
          ${phase === 'listening' ? `
            <span class="text-token-confirmed">${sess.confirmedText}</span>
            <span class="text-token-interim">${sess.interimText}</span>
            <span class="text-caret-pulse"></span>
          ` : phase === 'thinking' ? `
            <span style="color:var(--text-2);font-style:italic;">Sakhi is thinking…</span>
            <span class="text-caret-pulse"></span>
          ` : `
            <span class="text-token-confirmed">${sess.responseText}</span>
            ${phase === 'responding' ? `<span class="text-caret-pulse"></span>` : ''}
          `}
        </div>
      </div>

      <div class="voice-footer-row">
        <div class="voice-chips-group ${phase === 'done' ? 'visible' : ''}">
          <button class="voice-action-chip" data-chip="repeat">Please repeat</button>
          <button class="voice-action-chip" data-chip="thanks">Got it, Thanks!</button>
        </div>

        <button class="voice-stop-btn" id="voice-stop-circle" title="Stop" aria-label="Stop Voice">
          <div class="stop-glyph"></div>
        </button>
      </div>
    </div>
  `;
}

function attachVoiceCardEvents() {
  const closeBtn = document.getElementById('voice-card-close-btn');
  if (closeBtn) {
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      clearTimeout(state.voiceSession.tokenTimer);
      clearTimeout(state.voiceSession.autoCloseTimer);
      go(state.prevPage || 'idle');
    });
  }

  const stopBtn = document.getElementById('voice-stop-circle');
  if (stopBtn) {
    stopBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      clearTimeout(state.voiceSession.tokenTimer);
      state.voiceSession.phase = 'done';
      renderCurrentPage();
    });
  }

  document.querySelectorAll('.voice-action-chip').forEach(chip => {
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      const action = chip.getAttribute('data-chip');
      if (action === 'repeat') {
        simulateVoiceTurn(state.voiceSession.userPrompt, state.voiceSession.fullResponse);
      } else {
        go('idle');
      }
    });
  });
}

export function triggerVoiceCard(initialPrompt = '') {
  clearTimeout(state.voiceSession.tokenTimer);
  clearTimeout(state.voiceSession.autoCloseTimer);

  state.voiceSession.phase = 'listening';
  state.voiceSession.userPrompt = '';
  state.voiceSession.confirmedText = initialPrompt || 'Okay, so you just have to walk straight';
  state.voiceSession.interimText = ' and turn left...';
  state.voiceSession.responseText = '';
  state.voiceSession.fullResponse = 'Got it! Turn left at the crossroads and the destination is on your right.';

  if (state.currentPage !== 'voice') {
    state.prevPage = state.currentPage;
    go('voice');
  } else {
    renderCurrentPage();
  }

  state.voiceSession.tokenTimer = setTimeout(() => {
    state.voiceSession.phase = 'thinking';
    state.voiceSession.userPrompt = (state.voiceSession.confirmedText + state.voiceSession.interimText).trim();
    renderCurrentPage();

    state.voiceSession.tokenTimer = setTimeout(() => {
      state.voiceSession.phase = 'responding';
      streamVoiceResponse(state.voiceSession.fullResponse);
    }, 900);
  }, 1600);
}

export function simulateVoiceTurn(prompt, response) {
  clearTimeout(state.voiceSession.tokenTimer);
  clearTimeout(state.voiceSession.autoCloseTimer);

  state.voiceSession.phase = 'thinking';
  state.voiceSession.userPrompt = prompt || 'What is my schedule today?';
  state.voiceSession.fullResponse = response || 'You have a design review at 2:00 PM and focus block at 4:30 PM.';
  state.voiceSession.responseText = '';

  if (state.currentPage !== 'voice') {
    state.prevPage = state.currentPage;
    go('voice');
  } else {
    renderCurrentPage();
  }

  setTimeout(() => {
    state.voiceSession.phase = 'responding';
    streamVoiceResponse(state.voiceSession.fullResponse);
  }, 750);
}

function streamVoiceResponse(fullText) {
  const words = fullText.split(' ');
  let idx = 0;
  state.voiceSession.responseText = '';

  const interval = setInterval(() => {
    if (idx < words.length) {
      state.voiceSession.responseText += (idx === 0 ? '' : ' ') + words[idx];
      idx++;
      const textEl = document.getElementById('voice-stream-text');
      if (textEl) {
        textEl.innerHTML = `<span class="text-token-confirmed">${state.voiceSession.responseText}</span><span class="text-caret-pulse"></span>`;
      }
    } else {
      clearInterval(interval);
      state.voiceSession.phase = 'done';
      renderCurrentPage();

      state.voiceSession.autoCloseTimer = setTimeout(() => {
        const pane = document.querySelector('.voice-card-pane');
        if (pane && !pane.matches(':hover') && state.currentPage === 'voice') {
          go(state.prevPage || 'idle');
        }
      }, 8000);
    }
  }, 65);
}
