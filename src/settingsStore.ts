import { useCallback, useEffect, useState } from 'react';

/**
 * Application settings, in one place, persisted, and actually applied.
 *
 * Every panel in Settings used to hold its own `useState`. Nothing read those
 * states and nothing wrote them anywhere, so the entire screen was a
 * demonstration: you set a font size, closed the modal, and the value went
 * with it. Worse, several of them looked like they had taken effect because
 * the control kept its position until unmount.
 *
 * So: one typed record, one localStorage key, one subscriber list, and a
 * single `apply()` that puts the visual settings onto the document element
 * where the stylesheet can key off them. A control bound to this store either
 * changes something or is marked as not wired — there is no third state.
 */

export interface AppSettings {
  /* General */
  assistantName: string;
  wakeWord: string;
  language: string;
  launchStartup: boolean;
  minimizeTray: boolean;
  autoUpdate: boolean;
  workspace: string;
  floatingVoiceAssistant?: boolean;
  defaultWindowSize?: string;
  responseStyle?: string;

  /* AI models */
  provider: string;
  defaultModel: string;
  temperature: number;
  maxTokens: number;
  streamResponses: boolean;
  sendOnEnter: boolean;

  /* Voice */
  sttEngine: string;
  ttsEngine: string;
  voicePerson: string;
  micDevice: string;
  speakerDevice: string;
  sensitivity: number;
  voiceSpeed: number;

  /* Appearance */
  accentColor: string;
  fontSize: 'Small' | 'Medium' | 'Large';
  animations: boolean;
  compactMode: boolean;

  /* Privacy */
  offlineMode: boolean;
  storeLocally: boolean;
  anonymousAnalytics: boolean;
  encryptedDb: boolean;
  permissionMode: string;

  /* Memory */
  rememberConversations: boolean;
  rememberPreferences: boolean;
  projectMemory: boolean;

  /* The island and the outlines */
  /** A preset name from OUTLINE_PRESETS, 'custom', or 'none'. */
  islandOutline: string;
  /** The three colours of a custom island outline. */
  islandOutlineColors: string[];
  /** What sits in the middle of the resting island. */
  islandCenter: 'logo' | 'text' | 'logoText' | 'image' | 'imageText';
  /** The text shown there, when there is text. */
  islandText: string;
  /** A picture for the middle, as a small data URL. */
  islandImage: string;
  /** How much the island bounces: 0 calm … 2 lively. */
  islandBounce: number;
  /** The app's own outlines — the chat box and the focus rings. */
  appOutline: string;
  appOutlineColors: string[];

  /* Developer */
  debugLogs: boolean;
  showAgentStatus: boolean;
  showLangGraph: boolean;
  showExecutionTimeline: boolean;
  showLiveCaptions: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  assistantName: 'Sakhi',
  wakeWord: 'Sakhi',
  language: 'English (US)',
  launchStartup: true,
  minimizeTray: true,
  autoUpdate: true,
  workspace: '',
  floatingVoiceAssistant: false,
  defaultWindowSize: 'Large (1200 × 800)',
  responseStyle: 'Balanced',

  provider: 'Ollama',
  defaultModel: 'Gemini 2.5 Pro',
  temperature: 0.7,
  maxTokens: 4096,
  streamResponses: true,
  sendOnEnter: true,

  sttEngine: 'NVIDIA Parakeet (Local)',
  ttsEngine: 'Kokoro 82M (Offline Local)',
  voicePerson: 'Female Calm (Kokoro Default)',
  micDevice: 'default',
  speakerDevice: 'default',
  sensitivity: 70,
  voiceSpeed: 1.0,

  accentColor: 'Default',
  fontSize: 'Medium',
  animations: true,
  compactMode: false,

  offlineMode: true,
  storeLocally: true,
  anonymousAnalytics: false,
  encryptedDb: true,
  permissionMode: 'Always Ask',

  rememberConversations: true,
  rememberPreferences: true,
  projectMemory: true,

  islandOutline: 'aurora',
  islandOutlineColors: ['#f9a8d4', '#ffffff', '#7dd3fc'],
  islandCenter: 'logoText',
  islandText: 'Sakhi',
  islandImage: '',
  islandBounce: 1,
  appOutline: 'aurora',
  appOutlineColors: ['#f9a8d4', '#ffffff', '#7dd3fc'],

  debugLogs: true,
  showAgentStatus: true,
  showLangGraph: false,
  showExecutionTimeline: true,
  showLiveCaptions: true,
};

const STORE_KEY = 'sakhi.settings.v1';

/** Outline colours to pick from — three stops each, swept round the edge. */
export const OUTLINE_PRESETS: Record<string, { label: string; colors: [string, string, string] }> = {
  aurora: { label: 'Aurora', colors: ['#f9a8d4', '#ffffff', '#7dd3fc'] },
  ocean: { label: 'Ocean', colors: ['#22d3ee', '#3b82f6', '#a5f3fc'] },
  sunset: { label: 'Sunset', colors: ['#fb923c', '#f472b6', '#fde68a'] },
  violet: { label: 'Violet', colors: ['#a78bfa', '#f0abfc', '#818cf8'] },
  mint: { label: 'Mint', colors: ['#34d399', '#a7f3d0', '#22d3ee'] },
  ember: { label: 'Ember', colors: ['#ef4444', '#f97316', '#facc15'] },
  mono: { label: 'Silver', colors: ['#ffffff', '#9ca3af', '#e5e7eb'] },
};

/** The three colours an outline setting stands for, or null for none. */
export function outlineColors(preset: string, custom: string[] = []): [string, string, string] | null {
  if (preset === 'none') return null;
  if (preset === 'custom') {
    const c = [custom[0] ?? '#f9a8d4', custom[1] ?? '#ffffff', custom[2] ?? '#7dd3fc'];
    return [c[0], c[1], c[2]];
  }
  return (OUTLINE_PRESETS[preset] ?? OUTLINE_PRESETS.aurora).colors;
}

/**
 * Accent names to the hue the stylesheet paints.
 *
 * "Default" is deliberately absent: it is the app's own accent, so choosing
 * it removes the override rather than writing a colour, and the shipped lime
 * keeps coming from the stylesheet — including its light-theme variant.
 */
export const ACCENT_COLORS: Record<string, string> = {
  Blue: '#60a5fa', Violet: '#a78bfa', Pink: '#f472b6', Mint: '#34d399',
  Amber: '#fbbf24', Orange: '#fb923c', Silver: '#d1d5db',
};

const FONT_SCALE: Record<AppSettings['fontSize'], string> = {
  Small: '0.92',
  Medium: '1',
  Large: '1.09',
};

function read(): AppSettings {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return { ...DEFAULT_SETTINGS, ...parsed };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

let current: AppSettings = read();
const listeners = new Set<(s: AppSettings) => void>();

/**
 * Puts the visual settings where CSS can see them.
 *
 * Font size and compact mode are scales, so they go on as custom properties;
 * animations is a switch the stylesheet reads as an attribute so it can also
 * shut off keyframes, which no variable can do.
 */
/** `#rrggbb` to its three channels. */
function channels(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

const toHex = (rgb: number[]) =>
  `#${rgb.map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('')}`;

/** The same hue, moved toward black — used for the hover and pressed states. */
export function darken(hex: string, amount = 0.16): string {
  return toHex(channels(hex).map((c) => c * (1 - amount)));
}

/** The same hue, moved toward white — the hot end of an accent gradient. */
export function lighten(hex: string, amount = 0.24): string {
  return toHex(channels(hex).map((c) => c + (255 - c) * amount));
}

/** Two colours blended, `t` of the way from the first to the second. */
export function mix(from: string, to: string, t: number): string {
  const a = channels(from);
  const b = channels(to);
  return toHex(a.map((c, i) => c + (b[i] - c) * t));
}

/** `#rrggbb` as the `r, g, b` triplet an rgba() needs. */
export const rgbOf = (hex: string): string => channels(hex).join(', ');

/** WCAG relative luminance, which is what contrast is actually measured on. */
function luminance(hex: string): number {
  const [r, g, b] = channels(hex)
    .map((c) => c / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Near-black or near-white, whichever can actually be read on this fill.
 *
 * A fixed ink was fine while the accent was one shipped lime. Once it can be
 * any of nine colours it cannot be: dark ink is right on amber and lime, and
 * unreadable on blue or purple. Picked by contrast ratio rather than by a
 * brightness guess, so the borderline hues land on the side that measures
 * better instead of the side that looks close.
 */
export function readableInk(hex: string): string {
  const l = luminance(hex);
  const onDark = (l + 0.05) / 0.05;
  const onLight = 1.05 / (l + 0.05);
  return onDark >= onLight ? '#1A0D04' : '#FFF7F0';
}

/**
 * The accent actually in force — the user's pick, or null while they are on
 * the app's own. Read by the backdrop so the shard stream follows the same
 * choice as the buttons instead of keeping a second, unrelated colour.
 */
export function activeAccent(): string | null {
  return ACCENT_COLORS[current.accentColor] ?? null;
}

/**
 * Every token derived from the accent, rewritten together.
 *
 * The stylesheet keeps the tints as literal `rgba(198, 242, 78, …)` values
 * rather than deriving them, so setting `--accent` alone would repaint the
 * buttons and leave every focus ring, glow and hover tint the old lime. All
 * six move as one, or the app ends up two colours.
 */
const ACCENT_TOKENS = [
  '--accent', '--accent-soft', '--accent-hot', '--accent-tint-08', '--accent-tint-16',
  '--accent-tint-40', '--accent-glow', '--accent-user', '--text-on-accent',
  '--shine-lit', '--shine-lit-far', '--grad-action', '--grad-user-bubble',
];

/**
 * Everything derived from the accent, written as a set.
 *
 * The stylesheet keeps the tints, the border shine and the action gradient as
 * literal `rgba(198, 242, 78, …)` values rather than deriving them, so setting
 * `--accent` alone repainted the buttons and left every focus ring, glow,
 * lit edge and send button the old colour. Changing the accent has to move
 * all of it or the app ends up wearing two colours at once.
 */
export function paintAccent(root: HTMLElement, hex?: string | null) {
  ACCENT_TOKENS.forEach((t) => root.style.removeProperty(t));
  if (!hex || !/^#[\da-f]{6}$/i.test(hex)) return;
  const rgb = rgbOf(hex), hot = lighten(hex);
  const tokens: Record<string, string> = { '--accent': hex, '--accent-soft': darken(hex), '--accent-hot': hot,
    '--accent-user': hex, '--text-on-accent': readableInk(hex), '--accent-glow': `rgba(${rgb}, .3)`,
    '--shine-lit': hex, '--shine-lit-far': hot, '--grad-action': `linear-gradient(135deg, ${hex}, ${hot})`,
    '--grad-user-bubble': `linear-gradient(135deg, ${darken(hex)}, ${hex})` };
  for (const n of ['08', '16', '40']) tokens[`--accent-tint-${n}`] = `rgba(${rgb}, 0.${n})`;
  Object.entries(tokens).forEach(([key, value]) => root.style.setProperty(key, value));
}

/** One palette for the user's feedback animations, including separate windows. */
export function feedbackColors(s: AppSettings, surface: 'island' | 'screen' = 'island'): [string, string, string] {
  const accent = ACCENT_COLORS[s.accentColor];
  if (accent) return [accent, lighten(accent), accent];
  const app = surface === 'screen' && s.appOutline !== 'aurora';
  const colors = outlineColors(app ? s.appOutline : s.islandOutline, app ? s.appOutlineColors : s.islandOutlineColors);
  return (colors || OUTLINE_PRESETS.mono.colors).map(c => /^#[\da-f]{6}$/i.test(c) ? c : '#ffffff') as [string, string, string];
}

export function applySettings(s: AppSettings = current) {
  const root = document.documentElement;
  root.style.setProperty('--font-scale', FONT_SCALE[s.fontSize] ?? '1');
  root.style.setProperty('--density', s.compactMode ? '0.78' : '1');
  paintAccent(root, ACCENT_COLORS[s.accentColor]);
  root.style.setProperty('--waveform-color', feedbackColors(s, 'screen')[0]);
  /* The app's outlines: the chat box's sweep and the focus rings read these. */
  const app = outlineColors(s.appOutline ?? 'aurora', s.appOutlineColors);
  /* The default leaves the stylesheet's own accents in place (they have a
     light-theme variant); any other choice paints over them. */
  if (app && (s.appOutline ?? 'aurora') === 'aurora') {
    ['--outline-1', '--outline-2', '--outline-3', '--wg-accent', '--wg-accent-2'].forEach((t) => root.style.removeProperty(t));
    root.dataset.outline = 'on';
  } else if (app) {
    root.style.setProperty('--outline-1', app[0]);
    root.style.setProperty('--outline-2', app[1]);
    root.style.setProperty('--outline-3', app[2]);
    root.style.setProperty('--wg-accent', app[2]);
    root.style.setProperty('--wg-accent-2', app[0]);
    root.dataset.outline = 'on';
  } else {
    ['--outline-1', '--outline-2', '--outline-3', '--wg-accent', '--wg-accent-2'].forEach((t) => root.style.removeProperty(t));
    root.dataset.outline = 'off';
  }
  root.dataset.animations = s.animations ? 'on' : 'off';
  root.dataset.density = s.compactMode ? 'compact' : 'comfortable';
}

export function getSettings(): AppSettings {
  return current;
}

/** Writes a patch, persists it, applies it, and tells every subscriber. */
export function updateSettings(patch: Partial<AppSettings>) {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(current));
  } catch {
    /* private mode — the change still holds for this session */
  }
  applySettings(current);
  listeners.forEach((l) => l(current));
}

/** Back to factory defaults, including on disk. */
export function resetSettings() {
  current = { ...DEFAULT_SETTINGS };
  try {
    localStorage.removeItem(STORE_KEY);
  } catch {}
  applySettings(current);
  listeners.forEach((l) => l(current));
}

/** True when anything differs from the shipped defaults. */
export function isCustomized(): boolean {
  return (Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[]).some(
    (k) => current[k] !== DEFAULT_SETTINGS[k],
  );
}

/** Everything the app stores about you, as a single JSON blob. */
export function exportSettings(): string {
  return JSON.stringify(
    { app: 'Sakhi OS', version: 1, exportedAt: new Date().toISOString(), settings: current },
    null,
    2,
  );
}

/** Reads back an export. Unknown keys are dropped rather than trusted. */
export function importSettings(json: string): boolean {
  try {
    const parsed = JSON.parse(json);
    const incoming = (parsed.settings ?? parsed) as Partial<AppSettings>;
    const clean: Partial<AppSettings> = {};
    for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[]) {
      if (k in incoming && typeof incoming[k] === typeof DEFAULT_SETTINGS[k]) {
        (clean as Record<string, unknown>)[k] = incoming[k];
      }
    }
    updateSettings(clean);
    return true;
  } catch {
    return false;
  }
}

/**
 * Told whenever anything in the store changes.
 *
 * The backdrop needs this: its colours now follow the accent, and it is not a
 * React consumer of the settings hook, so without a subscription the shard
 * stream kept the previous hue until the next reload.
 */
/* Another window (the island) changed a setting: take it up here too. */
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== STORE_KEY) return;
    try {
      current = { ...DEFAULT_SETTINGS, ...(e.newValue ? JSON.parse(e.newValue) : {}) };
    } catch { return; }
    applySettings(current);
    listeners.forEach((l) => l(current));
  });
}

export function subscribeSettings(fn: () => void): () => void {
  const wrapped = () => fn();
  listeners.add(wrapped);
  return () => {
    listeners.delete(wrapped);
  };
}

/** The store as a hook — value plus a setter that takes a patch. */
export function useSettings(): [AppSettings, (patch: Partial<AppSettings>) => void] {
  const [state, setState] = useState<AppSettings>(current);
  useEffect(() => {
    listeners.add(setState);
    // A write between first render and subscribing would otherwise be missed.
    setState(current);
    return () => {
      listeners.delete(setState);
    };
  }, []);
  const set = useCallback((patch: Partial<AppSettings>) => updateSettings(patch), []);
  return [state, set];
}

/** The app's outline colours from settings, live — null when outlines are off. */
export function useOutline(): [string, string, string] | null {
  const [s] = useSettings();
  return outlineColors(s.appOutline ?? 'aurora', s.appOutlineColors);
}
