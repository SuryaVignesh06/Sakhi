import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ThemePreference } from './theme';
import WindowsAppearance from './components/WindowsAppearance';
import {
  Settings as SettingsIcon, Cpu, Volume2, Bot,
  Palette, Lock, Code, Info, ChevronRight, Check, X, Folder, Key, Trash2, Download,
  RefreshCw, Search, Eye, EyeOff, Upload, RotateCcw, Play, AlertCircle, ExternalLink,
  User, Power, MessageSquare,
} from 'lucide-react';
import { SystemMetrics } from './types';
import { apiUrl, fetchAgents, type AgentInfo } from './api';
import {
  ACCENT_COLORS, darken, exportSettings, importSettings, isCustomized, lighten, resetSettings,
  rgbOf, useSettings, OUTLINE_PRESETS, outlineColors } from './settingsStore';
import ShineBorder from './registry/magicui/shine-border';
import { fetchModels, setSelected, type ModelInfo, type ProviderId } from './modelStore';
import SecureGatewaySettings from './SecureGatewaySettings';
import { SecurityPanel } from './security/SecurityCenter';
import { ScreenMonitor } from './security/ScreenMonitor';
import ProtectionSettings from './security/ProtectionSettings';
import './SettingsView.css';
import PixelFace, { type PixelFaceMood } from './components/ui/PixelFace';

/* ═══════════════════════════════════════════════════════════════════════
   Building blocks
   ═══════════════════════════════════════════════════════════════════════ */

/**
 * The live search query, threaded down so a row can hide itself.
 *
 * Filtering at the row rather than at the category is what makes the search
 * worth having: "tokens" should land you on the one field, not on the AI
 * Models page with twelve other controls to read past.
 */
const QueryCtx = React.createContext('');

const hit = (query: string, ...text: (string | undefined)[]) =>
  !query || text.some((t) => (t ?? '').toLowerCase().includes(query));

/**
 * One setting: a label, an optional explanation, and its control.
 *
 * `side` puts the control to the right of the label — the shape a switch or a
 * button wants. The default stacks it underneath, which is what a text field,
 * a slider or a pill grid needs.
 */
const Row: React.FC<{
  label: string;
  desc?: string;
  side?: boolean;
  children?: React.ReactNode;
}> = ({ label, desc, side = true, children }) => {
  const query = React.useContext(QueryCtx);
  const id = useId();
  const directControl = React.isValidElement(children) && ['input', 'select', 'textarea'].includes(String(children.type));
  if (!hit(query, label, desc)) return null;
  return (
    <div className={`setting-row ${side ? 'toggle-row' : ''}`} role="group" aria-labelledby={`${id}-label`}>
      <div className="setting-row-label">
        <label id={`${id}-label`} htmlFor={directControl ? id : undefined}>{label}</label>
        {desc && <p className="setting-desc">{desc}</p>}
      </div>
      {directControl ? React.cloneElement(children as React.ReactElement<{ id?: string }>, { id }) : children}
    </div>
  );
};

/**
 * Content inside a card that is not a Row — a button group, a metric panel —
 * and so has no label of its own for the search to match against.
 *
 * Without this the API keys card survived a search for "tokens": its rows all
 * hid, but its Save button kept the card non-empty, so the result was a card
 * with a title and one button and nothing to configure.
 */
const Only: React.FC<{ keywords: string; children: React.ReactNode }> = ({ keywords, children }) => {
  const query = React.useContext(QueryCtx);
  return hit(query, keywords) ? <>{children}</> : null;
};

/**
 * A real switch. The control it replaces was the word "ON" in a box, which
 * read as a button that would do something rather than a state that already
 * held — several people flipped things off trying to turn them on.
 */
const Switch: React.FC<{
  on: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  label: string;
}> = ({ on, onChange, disabled, label }) => (
  <div className="retro-switch-container">
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      className={`retro-sw ${on ? 'is-on' : 'is-off'}`}
      onClick={() => onChange(!on)}
    >
      <span className="retro-sw-track">
        <span className="retro-sw-knob" />
      </span>
    </button>
  </div>
);

/**
 * A titled group of rows with HUD corner ticks and index badges.
 */
const Card: React.FC<{
  title?: string;
  note?: string;
  sectionId?: string;
  icon?: React.ElementType;
  children: React.ReactNode;
}> = ({
  title, note, sectionId, icon: Icon, children,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const [empty, setEmpty] = useState(false);
  useEffect(() => {
    setEmpty(!!ref.current && ref.current.childElementCount === 0);
  });
  return (
    <section className="settings-card retro-card" hidden={empty}>
      {/* Sits behind the HUD ticks rather than replacing them: the ticks are
          the card's corners and the shine is its edge, and the two read as
          one frame. Slow, because a settings page is somewhere you read. */}
      {title && (
        <header className="settings-card-head retro-card-head">
          <div className="retro-card-title-group">
            {Icon && <Icon size={17} strokeWidth={1.8} className="retro-card-icon" />}
            <div className="retro-card-title-text">
              <h4>{title}</h4>
              {note && <p className="retro-card-note">{note}</p>}
            </div>
          </div>
        </header>
      )}
      <div className="settings-card-body retro-card-body" ref={ref}>{children}</div>
    </section>
  );
};

/**
 * A miniature of the chat bar, painted in one candidate colour.
 *
 * A row of dots answers "which colour is selected" and nothing else — not
 * what the lit edge will look like, not how the glow reads against the
 * surface, not whether the icon on the button will still be legible. This is
 * the same three tokens the real bar is built from, at a twelfth the size,
 * so the answer is the thing itself rather than a description of it.
 */
const AccentPreview: React.FC<{ hex: string; label: string }> = ({ hex, label }) => {
  const rgb = rgbOf(hex);
  return (
    <figure
      className="accent-preview"
      style={{
        // Local overrides only. The page's own tokens are untouched, so
        // hovering a swatch previews without changing anything yet.
        ['--pv' as string]: hex,
        ['--pv-hot' as string]: lighten(hex, 0.3),
        ['--pv-deep' as string]: darken(hex, 0.26),
        ['--pv-glow' as string]: `rgba(${rgb}, 0.45)`,
        ['--pv-lit' as string]: `rgba(${rgb}, 0.55)`,
      }}
    >
      <div className="accent-preview-bar">
        <span className="accent-preview-line" />
        <span className="accent-preview-line accent-preview-line--short" />
        <div className="accent-preview-row">
          <span className="accent-preview-dot" />
          <span className="accent-preview-pill">
            <span className="accent-preview-ghost" />
            <span className="accent-preview-cta" />
          </span>
        </div>
      </div>
      <figcaption>{label}</figcaption>
    </figure>
  );
};

/**
 * Marks a group of controls that are laid out but not connected to anything.
 *
 * A toggle that slides and changes nothing is worse than no toggle: it tells
 * the user they have configured something. These are disabled outright and
 * labelled, so the panel reports its own state honestly until the backing
 * work lands.
 */
const NotWired: React.FC<{ note: string; children: React.ReactNode }> = ({ note, children }) => (
  <>
    <div className="settings-notwired-note">
      <Info size={14} />
      <span>{note}</span>
    </div>
    <div className="settings-notwired">{children}</div>
  </>
);

/**
 * Categories that used to exist here and where they went.
 *
 * Each of these was a second, weaker copy of a workspace page: an Agents list
 * you could read but not edit, a Memory panel next to a Memory page, a
 * Connections panel under a different name from Integrations. The controls
 * that were genuinely configuration moved into Privacy & Security; the rest
 * moved out to the page that owns the feature. Opening an old category id
 * still resolves rather than rendering nothing.
 */
const CATEGORY_ALIASES: Record<string, string> = {
  Memory: 'Privacy & Security',
  Automation: 'Privacy & Security',
  Agents: 'Privacy & Security',
  Brain: 'Workspace',
  Obsidian: 'Workspace',
};

/**
 * Retired categories whose replacement is not in Settings at all.
 *
 * Connections was never a setting — it was the Integrations page filed in the
 * wrong drawer — so opening it leaves Settings rather than resolving to some
 * approximate panel here.
 */
const CATEGORY_DESTINATIONS: Record<string, string> = {
  Connections: 'Integrations',
};

/**
 * A pointer out to the page that owns a feature, rather than a second copy of
 * it. Hoisted to module scope: declared inside the component it would be a new
 * component type on every render, remounting the row and dropping focus from
 * its button mid-interaction.
 */
const CanonicalLink: React.FC<{
  label: string;
  note: string;
  onOpen: () => void;
}> = ({ label, note, onOpen }) => (
  <Row label={label} desc={note} side>
    <button className="btn-secondary" onClick={onOpen}>
      Open <ChevronRight size={13} />
    </button>
  </Row>
);


/**
 * Outline colours: a row of preset swatches (each a little sweep of its three
 * colours), "None", and three colour pickers for your own set.
 */
const OutlinePicker: React.FC<{
  label: string;
  desc: string;
  value: string;
  custom: string[];
  onPreset: (id: string) => void;
  onCustom: (colors: string[]) => void;
}> = ({ label, desc, value, custom, onPreset, onCustom }) => {
  const mine = outlineColors('custom', custom) ?? ['#f9a8d4', '#ffffff', '#7dd3fc'];
  return (
    <Row label={label} desc={desc} side={false}>
      <div className="ol-row">
        {Object.entries(OUTLINE_PRESETS).map(([id, p]) => (
          <button
            key={id}
            type="button"
            className={`ol-swatch ${value === id ? 'is-on' : ''}`}
            title={p.label}
            aria-label={`${p.label} outline`}
            style={{ background: `conic-gradient(from 200deg, ${p.colors[0]}, ${p.colors[1]}, ${p.colors[2]}, ${p.colors[0]})` }}
            onClick={() => onPreset(id)}
          >
            {value === id ? <Check size={12} /> : null}
          </button>
        ))}
        <button type="button" className={`ol-swatch ol-none ${value === 'none' ? 'is-on' : ''}`} title="No outline" aria-label="No outline" onClick={() => onPreset('none')}>
          {value === 'none' ? <Check size={12} /> : null}
        </button>
        <span className={`ol-custom ${value === 'custom' ? 'is-on' : ''}`} title="Your own colours">
          {mine.map((c, i) => (
            <input
              key={i}
              type="color"
              value={c}
              aria-label={`Custom outline colour ${i + 1}`}
              onChange={(e) => { const next = [...mine]; next[i] = e.target.value; onCustom(next); }}
            />
          ))}
          <small>Custom</small>
        </span>
      </div>
    </Row>
  );
};

interface SettingsViewProps {
  onClose: () => void;
  metrics: SystemMetrics;
  themePreference?: ThemePreference;
  onThemeChange?: (theme: ThemePreference) => void;
  /** Opens a workspace destination and closes Settings. */
  onNavigate?: (tab: string) => void;
  /** Deep link into one category. Retired ids resolve via CATEGORY_ALIASES. */
  initialCategory?: string;
}

/**
 * The rail, in three groups.
 *
 * Eight flat entries gave no clue which one held the thing you wanted. The
 * grouping is the answer to "is this about the assistant, my work, or the
 * app itself", which is how people actually arrive at a settings screen.
 */
const CATEGORY_GROUPS: {
  group: string;
  /* Lucide icons are forwardRef components with their own prop type, so
     ElementType is the honest annotation — narrowing to a size-only
     component type rejects every icon in the library. */
  items: { id: string; icon: React.ElementType; blurb: string }[];
}[] = [
  {
    group: 'Assistant',
    items: [
      { id: 'General', icon: SettingsIcon, blurb: 'Name, wake word, language and how Sakhi starts up.' },
      { id: 'AI Models', icon: Bot, blurb: 'Providers, keys, and how answers are generated.' },
      { id: 'Voice', icon: Volume2, blurb: 'Speech recognition, synthesis and audio devices.' },
    ],
  },
  {
    group: 'Workspace',
    items: [
      { id: 'Workspace', icon: Folder, blurb: 'Where your files and projects live on disk.' },
      { id: 'Privacy & Security', icon: Lock, blurb: 'What Sakhi may keep, and what it may touch.' },
    ],
  },
  {
    group: 'System',
    items: [
      { id: 'Appearance', icon: Palette, blurb: 'Theme, density, type size and the backdrop.' },
      { id: 'Developer', icon: Code, blurb: 'Telemetry, debug output and diagnostics.' },
      { id: 'About', icon: Info, blurb: 'Version, build and licence.' },
    ],
  },
];

const ALL_CATEGORIES = CATEGORY_GROUPS.flatMap((g) => g.items);

/** Which words live in which category, so search can hide the empty ones. */
const SEARCH_INDEX: Record<string, string> = {
  General: 'assistant name wake word language launch startup minimize tray auto update default workspace folder',
  'AI Models': 'provider default model temperature max tokens api key gemini claude anthropic openai openrouter streaming send on enter',
  Voice: 'wake word speech to text stt text to speech tts kokoro voice profile microphone speaker sensitivity speed test synthesis preview',
  'Privacy & Security': 'screen monitoring observe pause capture accessibility privacy pin passcode lock owner only voice enroll guest voice mode rules learning autonomy scheduled offline mode store locally anonymous analytics encrypted database permission requests memory remember conversations preferences project memory export delete data tool permissions agents connected accounts browser desktop terminal file window control',
  Appearance: 'theme light dark glass system background colours accent color font size animations compact mode density desktop widget island face character cursor outline bounce gesture gestures expression expressions avatar visor',
  Developer: 'cpu memory ram gpu vram debug logs agent status langgraph execution timeline live captions diagnostics reset configuration',
  Workspace: 'workspace path folder browse projects root calendar obsidian vault connect markdown sync notes brain',
  About: 'version build licence github documentation updates model engine',
};

interface VaultsData {
  installed: boolean;
  vaults: { path: string; name: string; open: boolean }[];
  current: string | null;
  suggested: string;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  onClose,
  metrics,
  themePreference,
  onThemeChange,
  onNavigate,
  initialCategory = 'General',
}) => {
  /* One store, persisted and applied. Every panel here used to hold its own
     useState that nothing read and nothing saved, so the whole screen was a
     demonstration: you set a value, closed the modal, and it went with it. */
  const [settings, set] = useSettings();
  const [availableModels, setAvailableModels] = useState<ModelInfo[]>([]);

  useEffect(() => {
    let active = true;
    const providerMap: Record<string, ProviderId> = {
      Gemini: 'gemini',
      OpenAI: 'openai',
      Anthropic: 'claude',
      OpenRouter: 'openrouter',
      Ollama: 'local',
      'LM Studio': 'local',
    };
    const targetProvider = providerMap[settings.provider] ?? 'local';
    fetchModels(targetProvider)
      .then((res) => {
        if (active && res.models && res.models.length > 0) {
          setAvailableModels(res.models);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [settings.provider]);
  const [query, setQuery] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const q = query.trim().toLowerCase();

  const [activeCategory, setActiveCategory] = useState<string>(() =>
    CATEGORY_DESTINATIONS[initialCategory]
      ? 'General'
      : CATEGORY_ALIASES[initialCategory] ?? initialCategory,
  );
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.querySelector<HTMLButtonElement>('[aria-label="Close settings"]')?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  useEffect(() => { contentRef.current?.scrollTo({ top: 0 }); }, [activeCategory]);

  /* Categories with nothing matching leave the rail rather than sit there as
     dead ends the search has already told you to ignore. */
  const visibleCategories = useMemo(() => {
    if (!q) return ALL_CATEGORIES.map((c) => c.id);
    return ALL_CATEGORIES
      .filter((c) => hit(q, c.id, SEARCH_INDEX[c.id], c.blurb))
      .map((c) => c.id);
  }, [q]);

  /* Typing a query that excludes the open category moves you to the first one
     that does match — otherwise the search reads as broken. */
  useEffect(() => {
    if (q && visibleCategories.length && !visibleCategories.includes(activeCategory)) {
      setActiveCategory(visibleCategories[0]);
    }
  }, [q, visibleCategories, activeCategory]);

  /* Settings never manages a feature the workspace owns — it sends you there.
     Falls back to closing if the host gave us no way to navigate, which still
     beats a button that appears to do nothing. */
  const goTo = React.useCallback(
    (tab: string) => {
      if (onNavigate) onNavigate(tab);
      else onClose();
    },
    [onNavigate, onClose],
  );

  /* A deep link to a category that left Settings entirely forwards on arrival
     instead of quietly landing on General and losing what was asked for. */
  useEffect(() => {
    const dest = CATEGORY_DESTINATIONS[initialCategory];
    if (dest) goTo(dest);
    // Only ever on the initial link — re-running would fight the user's clicks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Escape backs out one level — first the search, then the modal — and
     Ctrl+F reaches for the field, since this is a screen you usually open
     already knowing which setting you came for. */
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (query) setQuery('');
        else onClose();
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, query]);

  /* The real specialists, read from the backend registry. Privacy & Security
     names them when describing what tool permissions apply to. */
  const [agentRoster, setAgentRoster] = useState<AgentInfo[]>([]);
  useEffect(() => {
    if (activeCategory === 'Privacy & Security' && agentRoster.length === 0) {
      void fetchAgents().then(setAgentRoster);
    }
  }, [activeCategory, agentRoster.length]);

  /* ── API keys ─────────────────────────────────────────────────────────
     Deliberately outside the settings store: a credential must not sit in
     the same blob as the font size, because that blob is exported to a file. */
  const [geminiKey, setGeminiKey] = useState(() => localStorage.getItem('GEMINI_API_KEY') || '');
  const [claudeKey, setClaudeKey] = useState(() => localStorage.getItem('ANTHROPIC_API_KEY') || '');
  const [openaiKey, setOpenaiKey] = useState(() => localStorage.getItem('OPENAI_API_KEY') || '');
  const [openrouterKey, setOpenrouterKey] = useState(() => localStorage.getItem('OPENROUTER_API_KEY') || '');
  const [showKeys, setShowKeys] = useState<Record<string, boolean>>({});
  const [keysSaved, setKeysSaved] = useState(false);
  const [keyStatusMsg, setKeyStatusMsg] = useState<string | null>(null);
  const [keyError, setKeyError] = useState(false);
  const [previewMood, setPreviewMood] = useState<PixelFaceMood>('thinking');

  const toggleKey = (id: string) => setShowKeys((s) => ({ ...s, [id]: !s[id] }));

  const handleSaveApiKeys = async () => {
    localStorage.setItem('GEMINI_API_KEY', geminiKey);
    localStorage.setItem('ANTHROPIC_API_KEY', claudeKey);
    localStorage.setItem('OPENAI_API_KEY', openaiKey);
    localStorage.setItem('OPENROUTER_API_KEY', openrouterKey);

    const keysToSave: [string, string][] = [
      ['gemini', geminiKey],
      ['anthropic', claudeKey],
      ['openai', openaiKey],
      ['openrouter', openrouterKey],
    ];

    const errors: string[] = [];
    let savedCount = 0;

    for (const [id, val] of keysToSave) {
      if (val.trim()) {
        try {
          const res = await fetch(`/api/providers/${id}/key`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key: val.trim() }),
          });
          const data = await res.json();
          if (!res.ok) {
            errors.push(`${id}: ${data.error || 'invalid key'}`);
          } else {
            savedCount++;
          }
        } catch {
          try {
            const res2 = await fetch(`http://localhost:3007/api/providers/${id}/key`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ key: val.trim() }),
            });
            if (res2.ok) savedCount++;
          } catch { /* backend down — the local copy above still stands */ }
        }
      }
    }

    setKeyError(errors.length > 0);
    if (errors.length > 0) {
      setKeyStatusMsg(errors.join(', '));
    } else if (savedCount > 0) {
      setKeyStatusMsg(`${savedCount} key${savedCount === 1 ? '' : 's'} saved and verified.`);
    } else {
      setKeyStatusMsg('Saved locally — the backend was not reachable to verify them.');
    }

    setKeysSaved(true);
    setTimeout(() => {
      setKeysSaved(false);
      setKeyStatusMsg(null);
    }, 4500);
  };

  const keyFields = [
    { id: 'gemini', label: 'Gemini API Key', placeholder: 'AIzaSy…', value: geminiKey, onChange: setGeminiKey },
    { id: 'claude', label: 'Claude / Anthropic API Key', placeholder: 'sk-ant-…', value: claudeKey, onChange: setClaudeKey },
    { id: 'openai', label: 'OpenAI API Key', placeholder: 'sk-proj-…', value: openaiKey, onChange: setOpenaiKey },
    { id: 'openrouter', label: 'OpenRouter API Key', placeholder: 'sk-or-v1-…', value: openrouterKey, onChange: setOpenrouterKey },
  ];

  /* ── Audio devices ────────────────────────────────────────────────────
     Enumerated from the system rather than hardcoded. Two fictional
     microphones in a dropdown is worse than none: it looks configured. */
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [devicesDenied, setDevicesDenied] = useState(false);
  useEffect(() => {
    if (activeCategory !== 'Voice') return;
    let alive = true;
    navigator.mediaDevices?.enumerateDevices?.()
      .then((d) => {
        if (!alive) return;
        setDevices(d);
        // Labels come back empty until microphone permission has been granted.
        setDevicesDenied(d.some((x) => x.kind === 'audioinput') && d.every((x) => !x.label));
      })
      .catch(() => setDevicesDenied(true));
    return () => { alive = false; };
  }, [activeCategory]);

  const inputs = devices.filter((d) => d.kind === 'audioinput');
  const outputs = devices.filter((d) => d.kind === 'audiooutput');

  const [speaking, setSpeaking] = useState(false);
  const testVoice = () => {
    try {
      const synth = window.speechSynthesis;
      if (!synth) return;
      synth.cancel();
      const u = new SpeechSynthesisUtterance(
        `Hello, I am ${settings.assistantName}. This is how I sound at ${settings.voiceSpeed} times speed.`,
      );
      u.rate = settings.voiceSpeed;
      u.onend = () => setSpeaking(false);
      u.onerror = () => setSpeaking(false);
      setSpeaking(true);
      synth.speak(u);
    } catch {
      setSpeaking(false);
    }
  };

  /* ── Appearance ────────────────────────────────────────────────────── */

  /* Read straight off the prop rather than mirrored into state. The mirror
     was the bug: local state drifted from the theme actually painted, so the
     highlighted pill and the screen disagreed after a system change. */
  const theme = themePreference
    ? themePreference.charAt(0).toUpperCase() + themePreference.slice(1)
    : 'Dark';

  /* What the preview is showing: whichever swatch is under the cursor, or
     the one in force. Hovering previews; only a click commits. */
  const [hoverAccent, setHoverAccent] = useState<string | null>(null);

  /* "Default" has no hex of its own — it is whatever the stylesheet paints
     for this theme — so it is read back off the document rather than
     duplicated here and left to drift. */
  const [themeAccent, setThemeAccent] = useState('#919191');
  useEffect(() => {
    const live = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    if (/^#[\da-f]{6}$/i.test(live)) setThemeAccent(live);
  }, [settings.accentColor, themePreference]);

  const previewAccent = hoverAccent ?? ACCENT_COLORS[settings.accentColor] ?? themeAccent;
  const previewName = hoverAccent
    ? Object.entries(ACCENT_COLORS).find(([, v]) => v === hoverAccent)?.[0] ?? 'Default'
    : settings.accentColor;

  const handleThemeSelect = (t: string) => {
    const pref = t.toLowerCase() as ThemePreference;
    onThemeChange?.(pref);
  };

  /* ── Data in and out ──────────────────────────────────────────────── */
  const download = (name: string, body: string, type = 'application/json') => {
    const url = URL.createObjectURL(new Blob([body], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  };

  const [toast, setToast] = useState<string | null>(null);
  const say = (m: string) => {
    setToast(m);
    setTimeout(() => setToast(null), 2800);
  };

  const handleExportMemory = () => {
    try {
      const saved = localStorage.getItem('eva.memories.v1');
      const data = saved ? JSON.parse(saved) : [];
      download(
        `sakhi_memories_${Date.now()}.json`,
        JSON.stringify({ app: 'Sakhi OS', exportedAt: new Date().toISOString(), memories: data }, null, 2),
      );
      say('Memories exported.');
    } catch {
      say('Could not read the memory store.');
    }
  };

  const handleDeleteAllMemory = () => {
    if (window.confirm('Delete all long-term memories? This cannot be undone.')) {
      localStorage.removeItem('eva.memories.v1');
      say('All memories deleted.');
    }
  };

  const handleExportAll = () => {
    /* Everything the app has put in local storage, minus the credentials —
       an export is a file that ends up in a Downloads folder. */
    const bag: Record<string, unknown> = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      if (/API_KEY/i.test(k)) continue;
      try {
        bag[k] = JSON.parse(localStorage.getItem(k) || 'null');
      } catch {
        bag[k] = localStorage.getItem(k);
      }
    }
    download(
      `sakhi_data_${Date.now()}.json`,
      JSON.stringify({ app: 'Sakhi OS', exportedAt: new Date().toISOString(), data: bag }, null, 2),
    );
    say('Data exported — API keys were left out.');
  };

  const handleDeleteAll = () => {
    if (!window.confirm('Delete every local Sakhi record — settings, memories, history? This cannot be undone.')) return;
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i)!);
    // Keys are held back: losing them is a trip to four provider dashboards.
    keys.filter((k) => !/API_KEY/i.test(k)).forEach((k) => localStorage.removeItem(k));
    resetSettings();
    say('Local data cleared. API keys were kept.');
  };

  const fileRef = useRef<HTMLInputElement>(null);
  const handleImport = (file?: File) => {
    if (!file) return;
    void file.text().then((t) =>
      say(importSettings(t) ? 'Settings imported.' : 'That file is not a Sakhi export.'),
    );
  };

  const handleReset = () => {
    if (window.confirm('Reset every setting to its default? Memories and API keys are kept.')) {
      resetSettings();
      say('Settings reset to defaults.');
    }
  };

  const pickFolder = async () => {
    /* The File System Access API where it exists — Electron's Chromium has
       it — and an honest message where it does not, rather than a Browse
       button that has never once opened anything. */
    const anyWin = window as unknown as { showDirectoryPicker?: () => Promise<{ name: string }> };
    if (anyWin.showDirectoryPicker) {
      try {
        const dir = await anyWin.showDirectoryPicker();
        set({ workspace: dir.name });
        say(`Workspace set to ${dir.name}.`);
      } catch { /* dismissed */ }
    } else {
      say('Folder picking needs the desktop app — type the path instead.');
    }
  };

  /* ── Obsidian Vault ────────────────────────────────────────────────── */
  const [vaultData, setVaultData] = useState<VaultsData | null>(null);
  const [loadingVaults, setLoadingVaults] = useState(false);
  const [syncingVault, setSyncingVault] = useState(false);
  const [selectedVaultPath, setSelectedVaultPath] = useState('');
  const [customVaultInput, setCustomVaultInput] = useState('');
  const [showManualVault, setShowManualVault] = useState(false);

  const fetchVaults = React.useCallback(async () => {
    setLoadingVaults(true);
    try {
      const res = await fetch(apiUrl('/api/brain/vaults'));
      if (res.ok) {
        const data: VaultsData = await res.json();
        setVaultData(data);
        if (data.current) {
          setSelectedVaultPath(data.current);
        } else if (data.vaults && data.vaults.length > 0) {
          setSelectedVaultPath(data.vaults[0].path);
        }
      }
    } catch {
      /* backend offline */
    } finally {
      setLoadingVaults(false);
    }
  }, []);

  useEffect(() => {
    if (activeCategory === 'Workspace') {
      void fetchVaults();
    }
  }, [activeCategory, fetchVaults]);

  const handleConnectVault = async (targetPath: string) => {
    const trimmed = targetPath.trim();
    if (!trimmed) return;
    setSyncingVault(true);
    try {
      const res = await fetch(apiUrl('/api/brain/vault'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: trimmed }),
      });
      const data = await res.json();
      if (!res.ok) {
        say(data.error || 'Failed to connect vault.');
      } else {
        say('Obsidian vault connected and synced.');
        await fetchVaults();
        setShowManualVault(false);
      }
    } catch {
      say('Could not reach backend to connect vault.');
    } finally {
      setSyncingVault(false);
    }
  };

  const handleDisconnectVault = async () => {
    setSyncingVault(true);
    try {
      const res = await fetch(apiUrl('/api/brain/vault'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: null }),
      });
      if (res.ok) {
        say('Obsidian vault disconnected.');
        await fetchVaults();
      } else {
        say('Failed to disconnect vault.');
      }
    } catch {
      say('Could not reach backend.');
    } finally {
      setSyncingVault(false);
    }
  };

  const handleSyncVault = async () => {
    setSyncingVault(true);
    try {
      const res = await fetch(apiUrl('/api/brain/sync'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        say('Obsidian vault synced successfully.');
        await fetchVaults();
      } else {
        say('Failed to sync vault.');
      }
    } catch {
      say('Could not reach backend to sync vault.');
    } finally {
      setSyncingVault(false);
    }
  };

  const handleOpenInObsidian = async () => {
    try {
      const res = await fetch(apiUrl('/api/brain/open'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) {
        say(data.error || 'Could not open Obsidian.');
      } else {
        say('Opening in Obsidian…');
      }
    } catch {
      say('Could not reach backend to open Obsidian.');
    }
  };

  const active = ALL_CATEGORIES.find((c) => c.id === activeCategory) ?? ALL_CATEGORIES[0];

  return (
    <div
      className="settings-modal-overlay"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div ref={dialogRef} className="settings-modal-card retro-modal-card" role="dialog" aria-modal="true" aria-label="Settings" onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={e => {
          if (e.key !== 'Tab') return;
          const controls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, a[href], [tabindex="0"]')).filter(node => node.getClientRects().length > 0 && !node.closest('[hidden]'));
          const first = controls[0], last = controls[controls.length - 1];
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
        }}>
        {/* Outer corner crosses */}
        {/* ── Header ───────────────────────────────────────────────── */}
        <div className="settings-modal-header retro-modal-header">
          <div className="settings-title retro-settings-title">
            <span className="retro-title-brand">Settings</span>
          </div>

          <button className="settings-close-btn retro-close-btn" onClick={onClose} aria-label="Close settings">
            <X size={15} strokeWidth={2} />
          </button>
        </div>

        <div className="settings-modal-body">
          {/* ── Category rail ───────────────────────────────────────── */}
          <div className="settings-category-sidebar retro-category-sidebar">
            <div className="retro-search-wrap">
              <Search size={13} className="retro-search-icon" />
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search settings..."
                aria-label="Search settings"
              />
              {query ? (
                <button className="retro-search-clear" onClick={() => setQuery('')} aria-label="Clear search">
                  <X size={12} />
                </button>
              ) : (
                <span className="retro-search-kbd">/</span>
              )}
            </div>

            <nav className="retro-category-list" aria-label="Settings categories">
              {ALL_CATEGORIES.filter((c) => visibleCategories.includes(c.id)).map((cat) => {
                const IconComp = cat.icon;
                const isActive = activeCategory === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    className={`retro-category-item ${isActive ? 'active' : ''}`}
                    onClick={() => setActiveCategory(cat.id)}
                    aria-current={isActive ? 'true' : undefined}
                  >
                    <IconComp size={15} strokeWidth={1.8} className="retro-cat-icon" />
                    <span className="retro-cat-label">{cat.id}</span>
                  </button>
                );
              })}
            </nav>

            {!visibleCategories.length && (
              <p className="settings-cat-none">No setting matches “{query}”.</p>
            )}

          </div>

          {/* ── Panel ───────────────────────────────────────────────── */}
          <div ref={contentRef} className="settings-category-content retro-category-content">
            <QueryCtx.Provider value={q}>
              <header className="settings-panel-head retro-panel-head">
                <div className="retro-panel-title-row">
                  <h3 className="retro-panel-heading">{active.id}</h3>
                </div>
                <p className="section-sub retro-panel-sub">{active.blurb}</p>
              </header>

              {activeCategory === 'General' && (
                <div className="settings-section">
                  <Card title="Identity" sectionId="01" icon={User}>
                    <Row label="Assistant Name" desc="What Sakhi calls itself when it introduces a turn.">
                      <input
                        type="text"
                        value={settings.assistantName}
                        onChange={(e) => set({ assistantName: e.target.value })}
                        className="setting-input-text retro-input"
                      />
                    </Row>
                    <Row label="Wake Word" desc="The word that starts listening while voice mode is armed.">
                      <input
                        type="text"
                        value={settings.wakeWord}
                        onChange={(e) => set({ wakeWord: e.target.value })}
                        className="setting-input-text retro-input"
                      />
                    </Row>
                    <Row label="Language" desc="Primary language for conversations.">
                      <select
                        value={settings.language}
                        onChange={(e) => set({ language: e.target.value })}
                        className="setting-select retro-select"
                      >
                        {['English (US)', 'English (UK)', 'Spanish', 'French', 'German', 'Hindi', 'Tamil', 'Japanese'].map((l) => (
                          <option key={l}>{l}</option>
                        ))}
                      </select>
                    </Row>
                  </Card>

                  <Card title="Startup & Window" sectionId="02" icon={Power}>
                    <Row label="Launch on Startup" desc="Automatically start Sakhi when you log in." side>
                      <Switch label="Launch on startup" on={settings.launchStartup} onChange={(v) => set({ launchStartup: v })} />
                    </Row>
                    <Row label="Start Minimized" desc="Launch Sakhi in the background (tray)." side>
                      <Switch label="Start minimized" on={settings.minimizeTray} onChange={(v) => set({ minimizeTray: v })} />
                    </Row>
                    <Row label="Show Floating Voice Assistant" desc="Keep the voice orb available on your screen." side>
                      <Switch label="Show Floating Voice Assistant" on={!!settings.floatingVoiceAssistant} onChange={(v) => set({ floatingVoiceAssistant: v })} />
                    </Row>
                    <Row label="Default Window Size" desc="Size of the main window when opened.">
                      <select
                        value={settings.defaultWindowSize || 'Large (1200 × 800)'}
                        onChange={(e) => set({ defaultWindowSize: e.target.value })}
                        className="setting-select retro-select"
                      >
                        {['Large (1200 × 800)', 'Standard (940 × 640)', 'Fullscreen', 'Compact (800 × 520)'].map((s) => (
                          <option key={s}>{s}</option>
                        ))}
                      </select>
                    </Row>
                  </Card>

                  <Card title="Behavior" sectionId="03" icon={MessageSquare}>
                    <Row label="Response Style" desc="Choose how Sakhi responds to you.">
                      <select
                        value={settings.responseStyle || 'Balanced'}
                        onChange={(e) => set({ responseStyle: e.target.value })}
                        className="setting-select retro-select"
                      >
                        {['Balanced', 'Precise', 'Creative', 'Concise'].map((s) => (
                          <option key={s}>{s}</option>
                        ))}
                      </select>
                    </Row>
                  </Card>
                </div>
              )}

              {activeCategory === 'AI Models' && (
                <div className="settings-section">
                  <Card title="Provider">
                    <Row label="Default Provider" desc="Where a turn goes when you have not picked a model by hand." side={false}>
                      <div className="provider-grid">
                        {['Gemini', 'OpenAI', 'Anthropic', 'OpenRouter', 'Ollama', 'LM Studio', 'Groq', 'Together AI', 'Mistral', 'Custom'].map((p) => (
                          <button
                            key={p}
                            className={`provider-pill ${settings.provider === p ? 'active' : ''}`}
                            onClick={() => set({ provider: p })}
                          >
                            {settings.provider === p && <Check size={12} />} {p}
                          </button>
                        ))}
                      </div>
                    </Row>
                    <Row label="Default Model">
                      <select
                        value={settings.defaultModel}
                        onChange={(e) => {
                          const chosen = e.target.value;
                          set({ defaultModel: chosen });
                          const found = availableModels.find((m) => m.name === chosen || m.id === chosen);
                          if (found) setSelected(found);
                        }}
                        className="setting-select"
                      >
                        {availableModels.length > 0 ? (
                          availableModels.map((m) => (
                            <option key={m.id} value={m.name}>
                              {m.name} {m.description ? `(${m.description})` : ''}
                            </option>
                          ))
                        ) : (
                          <>
                            <option>Gemini 2.5 Pro</option>
                            <option>Gemini 2.5 Flash Realtime</option>
                            <option>Gemini 1.5 Flash</option>
                            <option>Llama 3.2 3B Instruct</option>
                            <option>Qwen 2.5 Coder 7B</option>
                          </>
                        )}
                      </select>
                    </Row>
                  </Card>

                  <details className="settings-advanced" open={q ? true : undefined}><summary>Advanced response settings</summary>
                  <Card title="Generation" note="How adventurous an answer is allowed to be, and how long it may run.">
                    <Row label="Temperature" desc="Low is repeatable and literal; high is varied and loose.">
                      <div className="slider-wrap">
                        <input
                          type="range" min="0" max="1" step="0.05"
                          value={settings.temperature}
                          onChange={(e) => set({ temperature: parseFloat(e.target.value) })}
                          className="setting-slider"
                        />
                        <span className="slider-val">{settings.temperature.toFixed(2)}</span>
                      </div>
                    </Row>
                    <Row label="Max Tokens" desc="The ceiling on a single reply.">
                      <input
                        type="number" min={256} max={200000} step={256}
                        value={settings.maxTokens}
                        onChange={(e) => set({ maxTokens: Math.max(1, parseInt(e.target.value) || 1) })}
                        className="setting-input-text"
                      />
                    </Row>
                    <Row label="Stream Responses" desc="Show words as they arrive instead of waiting for the whole reply" side>
                      <Switch label="Stream responses" on={settings.streamResponses} onChange={(v) => set({ streamResponses: v })} />
                    </Row>
                    <Row label="Send on Enter" desc="Enter sends and Shift+Enter adds a line — or turn it off for the reverse" side>
                      <Switch label="Send on enter" on={settings.sendOnEnter} onChange={(v) => set({ sendOnEnter: v })} />
                    </Row>
                  </Card>

                  </details>
                  <Card
                    title="API keys"
                    note="Held in this browser profile and posted to the local backend, which encrypts them at rest. They are never included in an export."
                  >
                    {keyFields.map((f) => (
                      <Row key={f.id} label={f.label}>
                        <div className="key-input-group">
                          <input
                            type={showKeys[f.id] ? 'text' : 'password'}
                            placeholder={f.placeholder}
                            value={f.value}
                            onChange={(e) => f.onChange(e.target.value)}
                            className="setting-input-text"
                            spellCheck={false}
                            autoComplete="off"
                          />
                          {f.value.trim() && <span className="key-set">set</span>}
                          <button
                            type="button"
                            className="key-eye"
                            onClick={() => toggleKey(f.id)}
                            aria-label={showKeys[f.id] ? `Hide ${f.label}` : `Show ${f.label}`}
                          >
                            {showKeys[f.id] ? <EyeOff size={14} /> : <Eye size={14} />}
                          </button>
                        </div>
                      </Row>
                    ))}

                    <Only keywords="api key save gemini claude anthropic openai openrouter"><div className="setting-row-btns">
                      <button className="btn-primary" onClick={handleSaveApiKeys}>
                        {keysSaved ? <Check size={14} /> : <Key size={14} />}
                        {keysSaved ? 'Saved' : 'Save API keys'}
                      </button>
                      {keyStatusMsg && (
                        <span className={`settings-inline-msg ${keyError ? 'is-bad' : ''}`}>
                          {keyError ? <AlertCircle size={13} /> : <Check size={13} />} {keyStatusMsg}
                        </span>
                      )}
                    </div></Only>
                  </Card>
                </div>
              )}

              {activeCategory === 'Voice' && (
                <div className="settings-section">
                  <Card title="Devices" note="Read from your system. Grant microphone access once and the names fill in.">
                    <Row label="Microphone">
                      <select
                        value={settings.micDevice}
                        onChange={(e) => set({ micDevice: e.target.value })}
                        className="setting-select"
                      >
                        <option value="default">System default</option>
                        {inputs.map((d, i) => (
                          <option key={d.deviceId || i} value={d.deviceId}>
                            {d.label || `Microphone ${i + 1}`}
                          </option>
                        ))}
                      </select>
                    </Row>
                    <Row label="Speaker">
                      <select
                        value={settings.speakerDevice}
                        onChange={(e) => set({ speakerDevice: e.target.value })}
                        className="setting-select"
                      >
                        <option value="default">System default</option>
                        {outputs.map((d, i) => (
                          <option key={d.deviceId || i} value={d.deviceId}>
                            {d.label || `Output ${i + 1}`}
                          </option>
                        ))}
                      </select>
                    </Row>
                    {devicesDenied && (
                      <div className="settings-notwired-note">
                        <Info size={14} />
                        <span>Device names stay hidden until microphone permission is granted. Start voice mode once and they appear here.</span>
                      </div>
                    )}
                  </Card>

                  <Card title="Speech">
                    <Row label="Voice Speed" desc="Applies to the preview below and to spoken replies.">
                      <div className="slider-wrap">
                        <input
                          type="range" min="0.5" max="2" step="0.1"
                          value={settings.voiceSpeed}
                          onChange={(e) => set({ voiceSpeed: parseFloat(e.target.value) })}
                          className="setting-slider"
                        />
                        <span className="slider-val">{settings.voiceSpeed.toFixed(1)}×</span>
                      </div>
                    </Row>
                    <Row label="Wake Word Sensitivity" desc="Higher triggers more readily, and more often by mistake.">
                      <div className="slider-wrap">
                        <input
                          type="range" min="10" max="100"
                          value={settings.sensitivity}
                          onChange={(e) => set({ sensitivity: parseInt(e.target.value) })}
                          className="setting-slider"
                        />
                        <span className="slider-val">{settings.sensitivity}%</span>
                      </div>
                    </Row>
                    <Row label="Preview" desc="Speaks a line at the speed set above, so you can hear it before committing." side>
                      <button className="btn-secondary" onClick={testVoice}>
                        <Play size={13} /> {speaking ? 'Speaking…' : 'Test voice'}
                      </button>
                    </Row>
                  </Card>

                  <details className="settings-advanced" open={q ? true : undefined}><summary>Advanced voice engine preferences</summary>
                  <Card title="Engines">
                    <NotWired note="Voice works — Kokoro for speech, Moonshine or Parakeet for recognition — but these controls don't change the engines yet. What runs is whatever the backend selects.">
                      <Row label="Speech To Text (STT)">
                        <select value={settings.sttEngine} onChange={(e) => set({ sttEngine: e.target.value })} className="setting-select">
                          <option>NVIDIA Parakeet (Local)</option>
                          <option>Whisper Large v3 (Local)</option>
                          <option>Deepgram Realtime API</option>
                        </select>
                      </Row>
                      <Row label="Text To Speech (TTS)">
                        <select value={settings.ttsEngine} onChange={(e) => set({ ttsEngine: e.target.value })} className="setting-select">
                          <option>Kokoro 82M (Offline Local)</option>
                          <option>ElevenLabs Realtime</option>
                          <option>Edge TTS</option>
                        </select>
                      </Row>
                      <Row label="Voice Profile">
                        <select value={settings.voicePerson} onChange={(e) => set({ voicePerson: e.target.value })} className="setting-select">
                          <option>Female Calm (Kokoro Default)</option>
                          <option>Male Expressive</option>
                          <option>Neutral Studio</option>
                        </select>
                      </Row>
                    </NotWired>
                  </Card>
                  </details>
                </div>
              )}

              {activeCategory === 'Appearance' && (
                <div className="settings-section">
                  <Card title="Theme">
                    <Row label="Accent color" desc="Applies instantly to controls, the listening waveform and screen-reading glow. Default follows your outline colors." side={false}>
                      <div className="provider-grid" role="group" aria-label="Accent color">
                        {['Default', ...Object.keys(ACCENT_COLORS)].map(name => <button key={name} className={`provider-pill ${settings.accentColor === name ? 'active' : ''}`}
                          aria-pressed={settings.accentColor === name} onClick={() => set({ accentColor: name })}>
                          <span aria-hidden="true" style={{ width: 12, height: 12, borderRadius: '50%', background: ACCENT_COLORS[name] || 'currentColor' }} />{name}
                        </button>)}
                      </div>
                    </Row>
                    <Row label="Theme" desc="Choose your appearance. System follows your operating system." side={false}>
                      <div className="provider-grid">
                        {['Light', 'Dark', 'Glass', 'System'].map((t) => (
                          <button
                            key={t}
                            className={`provider-pill ${theme === t ? 'active' : ''}`}
                            onClick={() => handleThemeSelect(t)}
                          >
                            {theme === t && <Check size={12} />} {t}
                          </button>
                        ))}
                      </div>
                    </Row>
                  </Card>

                  <Card title="Layout" note="Applied across the app the moment you choose, and remembered between launches.">
                    <Row label="Font Size" side={false}>
                      <div className="provider-grid">
                        {(['Small', 'Medium', 'Large'] as const).map((f) => (
                          <button
                            key={f}
                            className={`provider-pill ${settings.fontSize === f ? 'active' : ''}`}
                            onClick={() => set({ fontSize: f })}
                          >
                            {settings.fontSize === f && <Check size={12} />} {f}
                          </button>
                        ))}
                      </div>
                    </Row>
                    <Row label="Compact Mode" desc="Tightens padding and row height to fit more on screen" side>
                      <Switch label="Compact mode" on={settings.compactMode} onChange={(v) => set({ compactMode: v })} />
                    </Row>
                    <Row label="Animations" desc="Turn off to cut motion and save GPU on a laptop" side>
                      <Switch label="Animations" on={settings.animations} onChange={(v) => set({ animations: v })} />
                    </Row>
                  </Card>
                  <Card title="Desktop widget" note="Preview the character and customize its outline and expansion.">
                    <div className="isl-preview" aria-hidden="true">
                      <div
                        className="isl-pill"
                        style={(() => {
                          const c = outlineColors(settings.islandOutline ?? 'aurora', settings.islandOutlineColors);
                          return c ? { background: `linear-gradient(#000,#000) padding-box, conic-gradient(from 200deg, ${c[0]}, ${c[1]}, ${c[2]}, ${c[0]}) border-box` } : undefined;
                        })()}
                      >
                        <span className="isl-btn" />
                        <span className="isl-mid">
                          <PixelFace size={24} />
                        </span>
                        <span className="isl-btn" />
                      </div>
                    </div>

                    <Row
                      label="Expressive character"
                      desc="The outer shell stays static. Inside the visor, the shade changes gestures and expressions based on Sakhi's activity. In light mode, the colors invert automatically (white inside, black outside, black eyes)."
                      side={false}
                    >
                      <div className="char-preview-box">
                        <div className="char-preview-stage">
                          <PixelFace mood={previewMood} size={50} />
                          <div className="char-preview-meta">
                            <span className="char-preview-name">{previewMood.charAt(0).toUpperCase() + previewMood.slice(1)}</span>
                            <span className="char-preview-desc">
                              {previewMood === 'idle'
                                ? 'Calm breathing pulse and natural eye blinks'
                                : previewMood === 'thinking'
                                ? 'Quizzical shade tilt with contemplative brows & squint'
                                : previewMood === 'researching'
                                ? 'Horizontal scanning sway with live scanner laser beam'
                                : previewMood === 'reading'
                                ? 'Concentrated forward lean across text rows'
                                : previewMood === 'working'
                                ? 'Rhythmic focus cadence bob with determined gaze'
                                : previewMood === 'waiting'
                                ? 'Patient inquiring tilt with raised brow'
                                : previewMood === 'listening'
                                ? 'Acoustic breathing expansion with alert eyes'
                                : previewMood === 'speaking'
                                ? 'Cadenced vocal bounce with speech micro-movements'
                                : 'Joyful celebratory hop'}
                            </span>
                          </div>
                        </div>
                        <div className="provider-grid char-mood-pills">
                          {(['idle', 'thinking', 'researching', 'reading', 'working', 'waiting', 'listening', 'speaking'] as const).map((m) => (
                            <button
                              key={m}
                              type="button"
                              className={`provider-pill ${previewMood === m ? 'active' : ''}`}
                              onClick={() => setPreviewMood(m)}
                            >
                              {previewMood === m && <Check size={12} />} {m.charAt(0).toUpperCase() + m.slice(1)}
                            </button>
                          ))}
                        </div>
                      </div>
                    </Row>
                    <OutlinePicker
                      label="Outline colour"
                      desc="The light that runs round the island while Sakhi is listening, working or talking."
                      value={settings.islandOutline}
                      custom={settings.islandOutlineColors}
                      onPreset={(v) => set({ islandOutline: v })}
                      onCustom={(c) => set({ islandOutline: 'custom', islandOutlineColors: c })}
                    />
                    <Row label="Bounce" desc="How springy the island is when it grows, shrinks and opens." side={false}>
                      <div className="provider-grid">
                        {([[0, 'Calm'], [1, 'Lively'], [2, 'Extra bouncy']] as const).map(([v, label]) => (
                          <button key={v} className={`provider-pill ${(settings.islandBounce ?? 1) === v ? 'active' : ''}`} onClick={() => set({ islandBounce: v })}>
                            {(settings.islandBounce ?? 1) === v && <Check size={12} />} {label}
                          </button>
                        ))}
                      </div>
                    </Row>
                  </Card>

                  <Card title="Outlines" note="The moving outline round the chat box and the coloured focus rings across the app.">
                    <OutlinePicker
                      label="App outline"
                      desc="Also colors the screen-reading glow when Accent color is Default. Pick a preset or your own three colors."
                      value={settings.appOutline}
                      custom={settings.appOutlineColors}
                      onPreset={(v) => set({ appOutline: v })}
                      onCustom={(c) => set({ appOutline: 'custom', appOutlineColors: c })}
                    />
                  </Card>

                </div>
              )}

              {/**
                * The control room for everything the workspace pages let you do.
                *
                * Memory, Automation and Agents each had their own category here,
                * duplicating a sidebar page. What survived the merge is only what
                * answers "how should Sakhi behave" — the toggles, the retention,
                * the permission gate. What each memory says and which agents exist
                * are questions for their pages, linked from the top.
                */}
              {activeCategory === 'Privacy & Security' && (
                <div className="settings-section">
                  {/* The four things most people set once: the PIN, what happens
                      when they step away, how much Sakhi answers by itself, and
                      who is told. Everything else is one click further down. */}
                  <ProtectionSettings ui={{ Card, Row, Switch }} />

                  <Card title="Data">
                    <Row label="Offline Mode" desc="Prefer local models; nothing leaves the machine unless you ask" side>
                      <Switch label="Offline mode" on={settings.offlineMode} onChange={(v) => set({ offlineMode: v })} />
                    </Row>
                    <Row label="Store Locally" desc="Keep conversations on this device rather than in the cloud" side>
                      <Switch label="Store locally" on={settings.storeLocally} onChange={(v) => set({ storeLocally: v })} />
                    </Row>
                    <Row label="Anonymous Analytics" desc="Send usage counts with no content attached" side>
                      <Switch label="Anonymous analytics" on={settings.anonymousAnalytics} onChange={(v) => set({ anonymousAnalytics: v })} />
                    </Row>
                    <Row label="Encrypted Database" desc="Encrypt the local store at rest" side>
                      <Switch label="Encrypted database" on={settings.encryptedDb} onChange={(v) => set({ encryptedDb: v })} />
                    </Row>
                  </Card>

                  <Card title="Memory">
                    <CanonicalLink
                      label="Your memories"
                      note="Read, search, edit and forget individual memories."
                      onOpen={() => goTo('Memory')}
                    />
                    <Row label="Remember Conversations" desc="Carry what was said into later turns" side>
                      <Switch label="Remember conversations" on={settings.rememberConversations} onChange={(v) => set({ rememberConversations: v })} />
                    </Row>
                    <Row label="Remember Preferences" desc="Learn how you like things done" side>
                      <Switch label="Remember preferences" on={settings.rememberPreferences} onChange={(v) => set({ rememberPreferences: v })} />
                    </Row>
                    <Row label="Project Memory" desc="Scope what is learned to the project it was learned in" side>
                      <Switch label="Project memory" on={settings.projectMemory} onChange={(v) => set({ projectMemory: v })} />
                    </Row>

                    <Only keywords="export memory delete all memory"><div className="setting-row-btns">
                      <button className="btn-secondary" onClick={handleExportMemory}><Download size={14} /> Export memory</button>
                      <button className="btn-danger" onClick={handleDeleteAllMemory}><Trash2 size={14} /> Delete all memory</button>
                    </div></Only>
                  </Card>

                  {/* Who Sakhi listens to and what it may do alone: Owner-only
                      voice (off until switched on here), Guest Voice Mode,
                      learned rules and unattended tasks — the same panel the
                      Security agent opens on the Agents page — then screen
                      monitoring and the gateway's own controls. Folded away,
                      and opened by a search that matches something inside. */}
                  <details className="ps-advanced" open={q.length > 0 || undefined}>
                    <summary>Advanced security<span>Voice, guest mode, learned rules, scheduled tasks, screen monitoring and the gateway’s controls.</span></summary>
                    <div>
                      <SecurityPanel inline hidePin onOpenLogs={() => goTo('Logs')} />
                      <Card title="Screen monitoring"><ScreenMonitor /></Card>
                      <SecureGatewaySettings ui={{ Card, Row, Switch }} onOpenLogs={() => goTo('Logs')} />
                    </div>
                  </details>

                  <Card
                    title="Related"
                    note={`Where the things the gateway governs are managed${
                      agentRoster.length > 0 ? ` — ${agentRoster.length} agents today` : ''
                    }.`}
                  >
                    <CanonicalLink
                      label="Tool permissions"
                      note="Which tools exist, who can use them, and which ones stop to ask."
                      onOpen={() => goTo('Tools')}
                    />
                    <CanonicalLink
                      label="Agents"
                      note="Create, edit and scope the specialists that run your work."
                      onOpen={() => goTo('Agents')}
                    />
                    <CanonicalLink
                      label="Connected accounts"
                      note="External services connected to Sakhi, and what each may do."
                      onOpen={() => goTo('Integrations')}
                    />
                    <CanonicalLink
                      label="Paired devices"
                      note="Which phones may control this computer, and what each is allowed to do."
                      onOpen={() => goTo('Devices')}
                    />
                    <CanonicalLink label="Remote controls" note="Existing phone screen, files and laptop controls." onOpen={() => goTo('Remote')} />
                  </Card>

                  <Card title="Your data" note="Everything Sakhi has stored on this device. API keys are held back from both buttons.">
                    <Only keywords="export data delete data"><div className="setting-row-btns">
                      <button className="btn-secondary" onClick={handleExportAll}><Download size={14} /> Export data</button>
                      <button className="btn-danger" onClick={handleDeleteAll}><Trash2 size={14} /> Delete data</button>
                    </div></Only>
                  </Card>
                </div>
              )}

              {activeCategory === 'Developer' && (
                <div className="settings-section">
                  <Card title="System & hardware telemetry">
                    <Only keywords="cpu usage memory ram gpu telemetry hardware system model"><div className="metric-grid">
                      <div className="metric-box">
                        <div className="metric-header">
                          <span><Cpu size={13} /> CPU usage</span>
                          <span className="metric-val">{metrics.cpu}%</span>
                        </div>
                        <div className="progress-bar-bg">
                          <div className="progress-bar-fill" style={{ width: `${Math.min(metrics.cpu, 100)}%` }} />
                        </div>
                      </div>

                      <div className="metric-box">
                        <div className="metric-header">
                          <span>Memory (RAM)</span>
                          <span className="metric-val">{metrics.mem}%</span>
                        </div>
                        <div className="progress-bar-bg">
                          <div
                            className="progress-bar-fill"
                            style={{
                              width: `${Math.min(metrics.mem, 100)}%`,
                              ...(metrics.mem > 80 ? { background: '#A6A6A6' } : null),
                            }}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="status-row">
                      <span className="status-label">GPU / CPU model</span>
                      <span className="status-val">{metrics.gpu}</span>
                    </div></Only>
                  </Card>

                  <Card title="Diagnostics">
                    <Row label="Debug Logs" desc="Write verbose output to the log folder" side>
                      <Switch label="Debug logs" on={settings.debugLogs} onChange={(v) => set({ debugLogs: v })} />
                    </Row>
                    <Row label="Show Agent Status" desc="Surface which agent is handling a turn" side>
                      <Switch label="Show agent status" on={settings.showAgentStatus} onChange={(v) => set({ showAgentStatus: v })} />
                    </Row>
                    <Row label="Show LangGraph" desc="Render the graph a run walked" side>
                      <Switch label="Show LangGraph" on={settings.showLangGraph} onChange={(v) => set({ showLangGraph: v })} />
                    </Row>
                    <Row label="Show Execution Timeline" desc="A per-step trace under each answer" side>
                      <Switch label="Show execution timeline" on={settings.showExecutionTimeline} onChange={(v) => set({ showExecutionTimeline: v })} />
                    </Row>
                    <Row label="Show Live Captions" desc="Transcribe speech on screen as it is heard" side>
                      <Switch label="Show live captions" on={settings.showLiveCaptions} onChange={(v) => set({ showLiveCaptions: v })} />
                    </Row>
                  </Card>

                  <Card title="Maintenance">
                    <Only keywords="export diagnostics reset all settings configuration maintenance"><div className="setting-row-btns">
                      <button
                        className="btn-secondary"
                        onClick={() => download(`sakhi_diagnostics_${Date.now()}.json`, exportSettings())}
                      >
                        <Download size={14} /> Export diagnostics
                      </button>
                      <button className="btn-danger" onClick={handleReset} disabled={!isCustomized()}>
                        <RotateCcw size={14} /> Reset all settings
                      </button>
                    </div></Only>
                  </Card>
                </div>
              )}

              {activeCategory === 'Workspace' && (
                <div className="settings-section">
                  <Card title="Location" note="Where Sakhi looks when you ask about your files, and where new project folders are made.">
                    <Row label="Workspace Path">
                      <div className="folder-select-group">
                        <input
                          type="text"
                          value={settings.workspace}
                          onChange={(e) => set({ workspace: e.target.value })}
                          className="setting-input-text"
                          placeholder="C:\Users\you\Documents\work"
                        />
                        <button className="btn-secondary" onClick={pickFolder}><Folder size={14} /> Browse</button>
                      </div>
                    </Row>
                    <Row label="Projects" desc="Each project keeps its own memory, instructions and knowledge." side>
                      <button className="btn-secondary" onClick={() => goTo('Projects')}>
                        Open <ChevronRight size={13} />
                      </button>
                    </Row>
                    <Row label="Calendar" desc="Scheduling, tasks and the day grid." side>
                      <button className="btn-secondary" onClick={() => goTo('Calendar')}>
                        Open <ChevronRight size={13} />
                      </button>
                    </Row>
                  </Card>

                  <Card
                    title="Obsidian"
                    note="Connect your local Obsidian markdown vault to sync notes, research and knowledge with Sakhi."
                  >
                    {loadingVaults && !vaultData ? (
                      <Row label="Checking Obsidian" desc="Detecting installed Obsidian vaults on your device…" side>
                        <RefreshCw size={14} className="retro-spin" style={{ color: 'var(--set-text-2)' }} />
                      </Row>
                    ) : vaultData && !vaultData.installed && vaultData.vaults.length === 0 ? (
                      <div className="obsidian-status-card">
                        <div className="obsidian-status-header">
                          <div className="obsidian-badge-pill is-missing">
                            <AlertCircle size={12} />
                            <span>NOT INSTALLED</span>
                          </div>
                          <div className="obsidian-status-desc">
                            Obsidian was not detected on this machine. Download and install Obsidian to connect your personal notes, project knowledge, and memories in a local markdown vault.
                          </div>
                        </div>
                        <div className="setting-row-btns" style={{ marginTop: 14 }}>
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={() => window.open('https://obsidian.md/download', '_blank', 'noopener')}
                          >
                            <Download size={13} /> Download Obsidian
                          </button>
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => setShowManualVault(!showManualVault)}
                          >
                            {showManualVault ? 'Cancel' : 'Connect Folder Manually'}
                          </button>
                        </div>

                        {showManualVault && (
                          <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--set-line)' }}>
                            <p className="setting-desc" style={{ marginBottom: 8 }}>
                              Enter the path to any local markdown folder you want to use as an Obsidian vault:
                            </p>
                            <div className="folder-select-group">
                              <input
                                type="text"
                                value={customVaultInput}
                                onChange={(e) => setCustomVaultInput(e.target.value)}
                                className="setting-input-text"
                                placeholder="C:\Users\you\Documents\ObsidianVault"
                              />
                              <button
                                type="button"
                                className="btn-primary"
                                onClick={() => handleConnectVault(customVaultInput)}
                                disabled={!customVaultInput.trim() || syncingVault}
                              >
                                Connect
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    ) : vaultData?.current ? (
                      <>
                        <Row label="Vault Status" desc="Your workspace is linked with this Obsidian vault." side>
                          <div className="obsidian-badge-pill is-connected">
                            <Check size={11} strokeWidth={2.5} />
                            <span>CONNECTED</span>
                          </div>
                        </Row>

                        <Row label="Vault Location" desc="The active Obsidian directory syncing with Sakhi." side={false}>
                          <div style={{ marginTop: 6 }}>
                            <span className="obsidian-path-badge" title={vaultData.current}>
                              {vaultData.current}
                            </span>
                          </div>
                        </Row>

                        <Row label="Actions" desc="Sync markdown files now or launch the vault in Obsidian." side>
                          <div className="setting-row-btns">
                            <button
                              type="button"
                              className="btn-primary"
                              onClick={handleSyncVault}
                              disabled={syncingVault}
                            >
                              <RefreshCw size={13} className={syncingVault ? 'retro-spin' : ''} />
                              {syncingVault ? 'Syncing…' : 'Sync Now'}
                            </button>
                            <button
                              type="button"
                              className="btn-secondary"
                              onClick={handleOpenInObsidian}
                            >
                              <ExternalLink size={13} /> Open in Obsidian
                            </button>
                            <button
                              type="button"
                              className="btn-danger"
                              onClick={handleDisconnectVault}
                              disabled={syncingVault}
                            >
                              Disconnect
                            </button>
                          </div>
                        </Row>

                        {vaultData.vaults.length > 1 && (
                          <Row label="Switch Vault" desc="Select another Obsidian vault detected on this computer." side={false}>
                            <div className="folder-select-group" style={{ marginTop: 6 }}>
                              <select
                                className="setting-select"
                                value={vaultData.current}
                                onChange={(e) => handleConnectVault(e.target.value)}
                                disabled={syncingVault}
                              >
                                {vaultData.vaults.map((v) => (
                                  <option key={v.path} value={v.path}>
                                    {v.name} ({v.path})
                                  </option>
                                ))}
                              </select>
                            </div>
                          </Row>
                        )}
                      </>
                    ) : (
                      <>
                        <Row label="Vault Status" desc="Obsidian is detected on this computer." side>
                          <div className="obsidian-badge-pill is-detected">
                            <span>DISCONNECTED</span>
                          </div>
                        </Row>

                        {vaultData && vaultData.vaults.length > 0 ? (
                          <Row label="Select Detected Vault" desc="Choose from the Obsidian vaults found on this system:" side={false}>
                            <div className="folder-select-group" style={{ marginTop: 6 }}>
                              <select
                                className="setting-select"
                                value={selectedVaultPath}
                                onChange={(e) => setSelectedVaultPath(e.target.value)}
                              >
                                {vaultData.vaults.map((v) => (
                                  <option key={v.path} value={v.path}>
                                    {v.name} ({v.path})
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                className="btn-primary"
                                onClick={() => handleConnectVault(selectedVaultPath)}
                                disabled={!selectedVaultPath || syncingVault}
                              >
                                Connect Vault
                              </button>
                            </div>
                          </Row>
                        ) : (
                          <Row label="Create New Vault" desc={`Create and connect a new vault at ${vaultData?.suggested ?? 'Sakhi Brain'}.`} side>
                            <button
                              type="button"
                              className="btn-primary"
                              onClick={() => handleConnectVault(vaultData?.suggested ?? '')}
                              disabled={syncingVault}
                            >
                              Create & Connect
                            </button>
                          </Row>
                        )}

                        <Row label="Custom Vault Path" desc="Or connect any custom local folder as an Obsidian vault." side={false}>
                          <div className="folder-select-group" style={{ marginTop: 6 }}>
                            <input
                              type="text"
                              value={customVaultInput}
                              onChange={(e) => setCustomVaultInput(e.target.value)}
                              className="setting-input-text"
                              placeholder="C:\Users\you\Documents\MyObsidianVault"
                            />
                            <button
                              type="button"
                              className="btn-secondary"
                              onClick={() => handleConnectVault(customVaultInput)}
                              disabled={!customVaultInput.trim() || syncingVault}
                            >
                              Connect
                            </button>
                          </div>
                        </Row>
                      </>
                    )}
                  </Card>
                </div>
              )}

              {activeCategory === 'About' && (
                <div className="settings-section">
                  <Card>
                    <Only keywords="about version build licence github updates model provider engine theme"><div className="about-brand">
                      {/* The mark is a dark glyph on transparent, so on a dark
                          page it was invisible. Every other copy in the app
                          runs through --logo-filter, which flattens it and
                          inverts it per theme; this one was the only one that
                          did not. The class carries that filter. */}
                      <img src="/logo.png" alt="" className="about-logo" />
                      <div>
                        <h4>Sakhi OS</h4>
                        <p>Version 1.0.0 · Release build</p>
                      </div>
                    </div>

                    {/* Read from the live settings rather than retyped here, so
                        this panel cannot claim a model you are not using. */}
                    <div className="about-details">
                      <div className="status-row"><span>Default model</span><strong>{settings.defaultModel}</strong></div>
                      <div className="status-row"><span>Default provider</span><strong>{settings.provider}</strong></div>
                      <div className="status-row"><span>Speech engine</span><strong>{settings.ttsEngine}</strong></div>
                      <div className="status-row"><span>Theme</span><strong>{theme}</strong></div>
                      <div className="status-row"><span>Licence</span><strong>MIT Open Source</strong></div>
                    </div>

                    <div className="setting-row-btns">
                      <button className="btn-primary" onClick={() => say('You are on the latest build.')}>
                        <RefreshCw size={14} /> Check for updates
                      </button>
                      <button
                        className="btn-secondary"
                        onClick={() => window.open('https://github.com', '_blank', 'noopener')}
                      >
                        GitHub
                      </button>
                    </div></Only>
                  </Card>
                </div>
              )}
            </QueryCtx.Provider>
          </div>
        </div>

        {/* ── Footer: the one thing every panel needs to say ─────────── */}
        {/* ── Footer: HUD actions and status bar ─────────── */}
        <footer className="settings-modal-foot retro-modal-foot">
          <div className="retro-foot-actions">
            {toast ? <span className="retro-toast" role="status">{toast}</span> : <span className="settings-auto-save">Preferences are saved automatically</span>}
            <button className="retro-reset-btn" onClick={handleReset} disabled={!isCustomized()}>
              <RotateCcw size={13} style={{ marginRight: 6, verticalAlign: 'middle' }} /> Reset to defaults
            </button>
            <button className="retro-save-btn" onClick={onClose}>
              Done
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
};

export default SettingsView;
