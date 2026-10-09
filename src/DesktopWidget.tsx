import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { ArrowUp, X, Sun, Cloud, CloudRain, Snowflake, Music, Play, Pause, SkipBack, SkipForward, Upload, FileText } from 'lucide-react';
import { MediaArt, MediaBeat, WidgetMediaPanel, useWidgetMedia } from './components/WidgetMedia';
import { WidgetWeather, useWidgetWeather, WeatherGlyph } from './components/WidgetWeather';
import { connect, openDeviceStream, type CalEvent } from './connect/api';
import { Smartphone, Check } from 'lucide-react';
import logoUrl from './logo.png';
import type { ClarifyChoice } from './events';
import type { SpokenCaption } from './voice/output';
import { ChoiceTiles, showsFaces } from './components/chat-extras/ChoiceTiles';
import VoiceOrb from './components/VoiceOrb';
import { outlineColors, useSettings } from './settingsStore';
import './components/VoiceAgentOverlay.css';
import './DesktopWidget.css';
import type { Attachment } from './PlusMenu';
import { apiUrl } from './api';

/**
 * Sakhi on the desktop — a rounded island floating over every app.
 *
 * It can be dragged anywhere. Where it is dropped decides its shape and which
 * way it opens: at the top or bottom it is a wide pill whose cards open wide,
 * downward on the top half of the screen and upward on the bottom half;
 * docked against the left or right edge it stands upright, and its cards open
 * tall, beside it (the main process works this out and re-anchors the window
 * — see `widget:dragEnd`).
 *
 *   resting      voice · the Sakhi logo · type
 *   listening    level bars · what you are saying · logo (hover: pause = "I'm done")
 *   working      logo · "Opening Spotify…" in shimmering text
 *   speaking     orb moving with her voice · the sentence she is saying · stop
 *   asking       the question, and its options side by side — tap one or say "the first one"
 *   chat         the card opens with a text box
 *
 * The moving outline is the chat box's blue · white · pink sweep, masked to
 * the island's own outline. The main window owns the conversation and pushes
 * everything shown here; the window is click-through except over the island.
 */

export type WidgetCallState =
  | 'idle' | 'listening' | 'processing' | 'thinking' | 'planning'
  | 'executing' | 'waiting_permission' | 'speaking' | 'interrupted' | 'error';

export interface WidgetState {
  wakeError?: string | null;
  wakeListening?: boolean;
  /** voice: the call is listening. text: the user is typing into the island. */
  mode: 'voice' | 'text';
  state: WidgetCallState;
  /** Loudness, 0..1: the microphone while listening, her voice while speaking. */
  level: number;
  /** What is being said right now, re-transcribed as it grows. */
  partial: string;
  /** The last thing the user finished saying (or typed). */
  you: string;
  /** Sakhi's reply, as it streams. */
  sakhi: string;
  /** The reply's sentences with when each is heard. */
  say?: SpokenCaption[];
  /** The specialist working on it, when one is. */
  agent?: string;
  isDark: boolean;
  /** A voice call or a chat is open (otherwise the island rests). */
  active?: boolean;
  /** What Sakhi is doing, in a few words ("Opening Spotify"). */
  doing?: string;
  /**
   * Said instead of that when trust is what matters: "Verify it's you",
   * "Locked", "Not run — needs you". A few words, never anything secret.
   */
  trust?: string;
  /** A question back, with its options. */
  ask?: { question: string; choices: ClarifyChoice[]; upload?: { label: string; accept?: string }; fields?: string[]; setup?: { kind: 'browser-helper'; goal: string } } | null;
}

type Side = { h: 'left' | 'center' | 'right'; v: 'top' | 'bottom' };

const EMPTY: WidgetState = {
  mode: 'voice', state: 'idle', level: 0, partial: '', you: '', sakhi: '', say: [], isDark: true, active: false,
};

/** Said while working, when the step itself has no words of its own. */
const WORKING: Partial<Record<WidgetCallState, string>> = {
  processing: 'Got it',
  thinking: 'Thinking',
  planning: 'Thinking',
  executing: 'Doing it',
  waiting_permission: 'Waiting for your OK',
};

type Phase = 'rest' | 'listen' | 'work' | 'speak' | 'ask' | 'note' | 'chat';

/* ─── glyphs ─── */
const MicGlyph = () => (
  <svg className="di-glyph" viewBox="0 0 24 24" aria-hidden="true">
    <rect x="8.4" y="2.6" width="7.2" height="12.2" rx="3.6" fill="currentColor" />
    <path d="M5.4 11.4a6.6 6.6 0 0 0 13.2 0" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    <path d="M12 18.1v3" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
  </svg>
);
/* Type: a small keyboard — "write to Sakhi", unmistakable next to the mic. */
const TypeGlyph = () => (
  <svg className="di-glyph" viewBox="0 0 24 24" aria-hidden="true">
    <rect x="2.6" y="5.6" width="18.8" height="12.8" rx="3.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
    <g fill="currentColor">
      <rect x="5.6" y="8.6" width="2.2" height="2.2" rx="0.6" />
      <rect x="9.1" y="8.6" width="2.2" height="2.2" rx="0.6" />
      <rect x="12.6" y="8.6" width="2.2" height="2.2" rx="0.6" />
      <rect x="16.1" y="8.6" width="2.2" height="2.2" rx="0.6" />
      <rect x="7.4" y="13.2" width="9.2" height="2.1" rx="1" />
    </g>
  </svg>
);
const PauseGlyph = () => (
  <svg className="di-glyph di-pause-icon" viewBox="0 0 24 24" aria-hidden="true">
    <rect x="6.5" y="5" width="3.8" height="14" rx="1.9" fill="currentColor" />
    <rect x="13.7" y="5" width="3.8" height="14" rx="1.9" fill="currentColor" />
  </svg>
);

/** Five bars that follow the voice; a gentle idle sway when it is quiet. */
const LevelBars = ({ level }: { level: number }) => {
  const k = [0.5, 0.82, 1, 0.78, 0.55];
  const quiet = level < 0.04;
  return (
    <span className={`di-level ${quiet ? 'is-quiet' : ''}`} aria-hidden="true">
      {k.map((f, i) => <i key={i} style={quiet ? undefined : { height: `${4 + Math.round(level * f * 14)}px` }} />)}
    </span>
  );
};

/** The Sakhi flower, in white. */
const Logo = ({ className = '' }: { className?: string }) => (
  <span className={`di-logo ${className}`} style={{ WebkitMaskImage: `url(${logoUrl})`, maskImage: `url(${logoUrl})` }} aria-hidden="true" />
);

/** Her orb while she speaks: soft colours drifting in a sphere that swells
 *  with her voice. */
const Orb = ({ level = 0, size = 22 }: { level?: number; size?: number }) => (
  <span className="di-orb" style={{ '--lv': level.toFixed(2), width: size, height: size } as CSSProperties} aria-hidden="true">
    <i /><i /><i />
  </span>
);

/** Words that shimmer while Sakhi works — "Opening Spotify…". */
const Shimmer = ({ text }: { text: string }) => (
  <span className="di-shimmer-wrap">
    <span className="di-shimmer">{text}</span>
    <span className="di-dots" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span>
  </span>
);

function CalendarWidget({ date }: { date: Date }) {
  const monthName = date.toLocaleString('default', { month: 'long' });
  const dayName = date.toLocaleString('default', { weekday: 'long' });
  const [events, setEvents] = useState<CalEvent[] | null>(null);
  const dateKey = date.toDateString();
  useEffect(() => {
    let alive = true;
    const start = new Date(date); start.setHours(0, 0, 0, 0);
    const end = new Date(start); end.setDate(end.getDate() + 1);
    void connect.events(start.toISOString(), end.toISOString()).then(result => { if (alive) setEvents(result.events); }).catch(() => { if (alive) setEvents(null); });
    return () => { alive = false; };
  }, [dateKey]);
  const dayNum = date.getDate();
  const year = date.getFullYear();
  const month = date.getMonth();
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const days = [];
  for (let i = 0; i < firstDay; i++) days.push('');
  for (let i = 1; i <= daysInMonth; i++) days.push(i);

  return (
    <div className="di-calendar-widget">
       <div className="di-cal-left">
          <div className="di-cal-dayname">
            <span className="di-cal-dayname-red">{dayName}</span>

          </div>
          <div className="di-cal-daynum">{dayNum}</div>
          <p className="di-cal-events">{events === null ? 'Calendar events unavailable' : events.length ? events.slice(0, 2).map(event => event.title).join(' · ') : 'No events today'}</p>
       </div>
       <div className="di-cal-right">
          <div className="di-cal-month">{monthName.toUpperCase()}</div>
          <div className="di-cal-grid">
             {['S','M','T','W','T','F','S'].map((d, i) => <span key={`h-${i}`} className="di-cal-header">{d}</span>)}
             {days.map((d, i) => (
               <span key={i} className={`di-cal-day ${d === dayNum ? 'is-today' : ''}`}>{d}</span>
             ))}
          </div>
       </div>
    </div>
  );
}

function TimeWidget({ date }: { date: Date }) {
  const seconds = date.getSeconds(), minutes = date.getMinutes() + seconds / 60, hours = date.getHours() % 12 + minutes / 60;
  return <div className="di-clock-panel">
    <div className="di-clock-dial"><div className="di-clock-face" aria-label={date.toLocaleTimeString()} role="img">
      {Array.from({ length: 12 }, (_, i) => <i className="di-clock-tick" key={i} style={{ transform: `rotate(${i * 30}deg)` }} />)}
      {[12, 3, 6, 9].map(n => <span key={n} className={`di-clock-number n-${n}`}>{n}</span>)}
      <i className="di-clock-hand hour" style={{ transform: `rotate(${hours * 30}deg)` }} />
      <i className="di-clock-hand minute" style={{ transform: `rotate(${minutes * 6}deg)` }} />
      <i className="di-clock-hand second" style={{ transform: `rotate(${date.getTime() / 1000 * 6}deg)` }} />
      <i className="di-clock-pin" />
    </div></div>
    <div className="di-clock-info"><span className="di-panel-eyebrow">Local time</span><span className="di-time-large">{date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span><span className="di-panel-status">{date.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })}</span></div>
  </div>;
}

/** The end of a long sentence, from a word boundary: what fits is the newest part. */
function tail(text: string, n = 96): string {
  const t = text.trim();
  if (t.length <= n) return t;
  const cut = t.slice(-n);
  const sp = cut.indexOf(' ');
  return `…${sp > 0 ? cut.slice(sp + 1) : cut}`;
}

/** The sentence being heard at `now`. */
function sayingAt(say: SpokenCaption[], now: number): string {
  let cur = '';
  for (const c of say) {
    if (now >= c.at) cur = c.text;
    else break;
  }
  return cur;
}

/* ─── the silhouette ───
   A true pill — ends fully round — whenever it is a bar or a capsule; an
   opened card keeps a 24 px corner. The outline is drawn just inside it. */
export default function DesktopWidget() {
  const [phoneName, setPhoneName] = useState<string | null>(null);
  const [connectionFlash, setConnectionFlash] = useState(false);
  useEffect(() => {
    let alive = true;
    let current: string | null = null;
    let timer: ReturnType<typeof setTimeout>;
    const presence = (devices: { name: string; kind: string; online: boolean }[]) => {
      if (!alive) return;
      const phone = devices.find(d => (d.kind === 'mobile' || d.kind === 'tablet') && d.online);
      const name = phone?.name ?? null;
      setPhoneName(name);
      if (name && name !== current) {
        setConnectionFlash(true);
        clearTimeout(timer);
        timer = setTimeout(() => setConnectionFlash(false), 6000);
      }
      current = name;
    };
    void connect.devices().then(result => presence(result.devices)).catch(() => {});
    const close = openDeviceStream({ onEvent: e => {
      if (e.type === 'presence') presence(e.devices);
    }, onError: () => { current = null; setPhoneName(null); setConnectionFlash(false); } });
    return () => { alive = false; clearTimeout(timer); close(); };
  }, []);
  const [s, setS] = useState<WidgetState>(EMPTY);
  /* How the island looks is the user's: outline colours, what sits in its
     middle, how much it bounces (Settings → Appearance → Island). */
  const [prefs] = useSettings();
  const ring = outlineColors(prefs.islandOutline ?? 'aurora', prefs.islandOutlineColors);
  const centerText = (prefs.islandText ?? 'Sakhi').trim();
  const centerMode = prefs.islandCenter ?? 'logoText';
  const [side, setSide] = useState<Side>({ h: 'center', v: 'top' });
  const [draft, setDraft] = useState('');
  /* Shown at once on a click; the main window confirms a moment later. */
  const [mode, setMode] = useState<'voice' | 'text'>('voice');
  const api = (window as any).sakhi;
  const inputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<Attachment[]>([]);
  const [fileError, setFileError] = useState('');
  const wantFocus = useRef(false);

  // Dynamic Island states
  const [hoveredWidget, setHoveredWidget] = useState<'none' | 'weather' | 'calendar' | 'music' | 'time'>('none');
  const media = useWidgetMedia();
  const weather = useWidgetWeather();
  const isMusicPlaying = media.active && media.status === 'Playing';
  const [showWeather, setShowWeather] = useState(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>();
  const closeTimer = useRef<ReturnType<typeof setTimeout>>();
  const lastPanel = useRef<'weather' | 'calendar' | 'music' | 'time'>('time');
  const cancelHover = () => { clearTimeout(hoverTimer.current); clearTimeout(closeTimer.current); };
  const reveal = (panel: typeof lastPanel.current, immediate = false) => {
    cancelHover();
    const show = () => { lastPanel.current = panel; setHoveredWidget(current => immediate && current === panel ? 'none' : panel); };
    if (immediate) show(); else hoverTimer.current = setTimeout(show, 110);
  };
  const conceal = () => { cancelHover(); closeTimer.current = setTimeout(() => setHoveredWidget('none'), 260); };
  useEffect(() => () => { clearTimeout(hoverTimer.current); clearTimeout(closeTimer.current); }, []);
  useEffect(() => {
    if (s.active || (!isMusicPlaying && hoveredWidget === 'music') || (isMusicPlaying && hoveredWidget !== 'none' && hoveredWidget !== 'music')) {
      cancelHover(); setHoveredWidget('none');
    }
  }, [s.active, media.active, isMusicPlaying, hoveredWidget]);
  useEffect(() => {
    if (s.active || isMusicPlaying || hoveredWidget !== 'none') return;
    const timer = setInterval(() => setShowWeather(value => !value), 3000);
    return () => clearInterval(timer);
  }, [s.active, isMusicPlaying, hoveredWidget]);
  const [now, setNow] = useState(new Date());

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!api?.onWidgetState) return;
    return api.onWidgetState((next: Partial<WidgetState>) => setS((cur) => ({ ...cur, ...next })));
  }, [api]);
  useEffect(() => {
    if (!api?.onWidgetSide) return;
    return api.onWidgetSide((next: Side) => { if (next?.h && next?.v) setSide(next); });
  }, [api]);
  useEffect(() => { setMode(s.mode); }, [s.mode]);
  useEffect(() => {
    if (mode === 'text' && wantFocus.current) {
      wantFocus.current = false;
      inputRef.current?.focus();
    }
  }, [mode, s.active]);

  /* The island's own size, followed frame by frame as it springs open, so the
     drawn shape always matches it. */
  const islandRef = useRef<HTMLDivElement>(null);
  /* Click-through everywhere except over the island. */
  const interactive = (on: boolean) => api?.setWidgetInteractive?.(on);

  /* ── dragging ──
     From anywhere on the island but a text box. A press that moves more
     than a few pixels is a drag, and the click it would have been is
     swallowed; on release the main process decides the side. */
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const swallowClick = useRef(false);
  const [dragging, setDragging] = useState(false);
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('input, textarea, button:not(.di-app-toggle)')) return;
    drag.current = { x: e.screenX, y: e.screenY, moved: false };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || !(e.buttons & 1)) return;
    const dx = e.screenX - d.x, dy = e.screenY - d.y;
    if (!d.moved) {
      if (Math.hypot(dx, dy) < 5) return;
      d.moved = true;
      setDragging(true);
      try { islandRef.current?.setPointerCapture(e.pointerId); } catch { /* fine without */ }
    }
    api?.dragWidget?.(dx, dy);
    d.x = e.screenX; d.y = e.screenY;
  };
  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d?.moved) return;
    setDragging(false);
    swallowClick.current = true;
    window.setTimeout(() => { swallowClick.current = false; }, 0);
    const r = islandRef.current?.getBoundingClientRect();
    if (r) api?.dragWidgetEnd?.({ x: r.left, y: r.top, width: r.width, height: r.height });
  };

  const chat = mode === 'text' && (Boolean(s.active) || wantFocus.current);
  const live = chat ? '' : s.partial.trim();
  const said = live || s.you.trim();
  const reply = s.sakhi.trim();
  const listening = Boolean(s.active) && (s.state === 'listening' || s.state === 'interrupted');
  const working = s.trust || s.doing || WORKING[s.state];
  const asking = Boolean(s.active && s.ask?.question);
  const [browserReady, setBrowserReady] = useState(false);
  useEffect(() => {
    if (!s.ask?.setup) { setBrowserReady(false); return; }
    let alive = true;
    const check = () => fetch(apiUrl('/api/browser-bridge')).then(r => r.json()).then(data => {
      if (alive) setBrowserReady(Boolean(data.connected && data.browsers?.some((b: { tab?: { url?: string } }) => /^https?:/i.test(b.tab?.url || ''))));
    }).catch(() => { if (alive) setBrowserReady(false); });
    void check();
    const timer = setInterval(check, 1500);
    return () => { alive = false; clearInterval(timer); };
  }, [s.ask?.setup]);
  const speaking = Boolean(s.active) && s.state === 'speaking';

  /* While she speaks: the sentence being heard, whole, in the middle. */
  const [sentence, setSentence] = useState('');
  useEffect(() => {
    if (!speaking) { setSentence(''); return; }
    const tick = () => setSentence(sayingAt(s.say ?? [], Date.now()));
    tick();
    const t = window.setInterval(tick, 120);
    return () => window.clearInterval(t);
  }, [speaking, s.say]);

  /* A reply that arrives with no voice at all — speech failed or is off —
     is shown for as long as it takes to read, once the turn is plainly over. */
  const voiced = Boolean(s.say?.length);
  const quietReply = !chat && Boolean(s.active) && Boolean(reply) && !voiced && !speaking && !WORKING[s.state];
  const [quietShown, setQuietShown] = useState(false);
  useEffect(() => {
    setQuietShown(false);
    if (!quietReply) return;
    const show = window.setTimeout(() => setQuietShown(true), 1200);
    const hide = window.setTimeout(() => setQuietShown(false), 1200 + Math.max(4000, (reply.length / 15) * 1000 + 1500));
    return () => { window.clearTimeout(show); window.clearTimeout(hide); };
  }, [quietReply, reply]);

  /* One phase at a time. A question stays open while it is answered out
     loud, so the faces are still there to count while "the third one" is
     said; an answer is shown in the pill itself. */
  const phase: Phase = asking ? 'ask' : chat ? 'chat'
    : !s.active ? 'rest'
    : asking ? 'ask'
    : live ? 'listen'
    : speaking || quietShown ? 'speak'
    : s.state === 'error' ? 'note'
    : WORKING[s.state] ? 'work'
    : 'listen';
  const isIdleExpanded = hoveredWidget !== 'none' && phase === 'rest';
  const open = phase === 'chat' || phase === 'ask' || isIdleExpanded;
  const glow = phase === 'listen' || phase === 'work' || phase === 'speak' || phase === 'ask'
    || (phase === 'chat' && Boolean(WORKING[s.state]));
  const spoken = speaking ? sentence : quietShown ? tail(reply, 140) : '';

  /* Asking about profiles: as wide as a row of up to eight faces needs. */
  const askWidth = phase === 'ask' && s.ask && showsFaces(s.ask.choices) && side.h === 'center'
    ? Math.max(400, 48 + Math.min(8, s.ask.choices.length) * 68)
    : undefined;

  const listenNow = () => { setMode('voice'); api?.widgetVoice?.(); };
  const finish = () => api?.widgetFinish?.();              // "I'm done talking"
  const stop = () => {
    wantFocus.current = false;
    setMode('voice');
    setS({ ...EMPTY, mode: 'voice' });
    api?.widgetStop?.();
  };                   // "stop talking"
  const close = () => { wantFocus.current = false; setS({ ...EMPTY, mode: 'voice' }); api?.dismissWidget?.(); setMode('voice'); };
  const toChat = () => {
    if (chat) { close(); return; }
    wantFocus.current = true;
    setMode('text');
    api?.widgetTyping?.();
  };
  const answer = (label: string) => api?.widgetChat?.(label);
  const send = (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim() || (files.length ? 'Here are the requested files and data for the form.' : '');
    if (!text) return;
    api?.widgetChat?.(text, files.map(({ id, name, path, text, size }) => ({ id, name, path, text, size })));
    setDraft('');
    setFiles([]);
  };
  const takeFiles = async (list: FileList | null) => {
    if (!list?.length) return;
    setFileError('');
    const picked: Attachment[] = [];
    for (const file of [...list].slice(0, 8)) {
      if (file.size > 8 * 1024 * 1024) { setFileError('Choose files smaller than 8 MB.'); continue; }
      const path = api?.pathForFile?.(file) || undefined;
      const text = /\.(?:txt|md|csv|tsv|json|ya?ml|xml|html?|log)$/i.test(file.name)
        ? (await file.text()).slice(0, 20000) : undefined;
      if (!path && text === undefined) { setFileError('The file path is unavailable. Please choose it again or type the details.'); continue; }
      picked.push({ id: crypto.randomUUID(), kind: 'file', name: file.name, path, text, size: file.size });
    }
    setFiles(current => [...current, ...picked].slice(0, 8));
    if (fileRef.current) fileRef.current.value = '';
  };

  /* Newest words in view. */
  const feedRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight;
  }, [s.partial, s.you, s.sakhi]);

  const level = s.level ?? 0;
  /* Docked against a side: upright, and its cards open tall beside it. */
  const vertical = side.h !== 'center';
  // Playback replaces the whole idle row with the source logo and waves.
  const restWidth = phase === 'rest' && !vertical ? (isMusicPlaying && !connectionFlash ? 128 : 292) : undefined;
  const expandedWidth = hoveredWidget === 'calendar' ? 440 : hoveredWidget === 'music' ? 460 : hoveredWidget === 'time' ? 288 : 360;
  const targetWidth = isIdleExpanded ? expandedWidth : askWidth ? askWidth : restWidth;

  const islandStyle = { '--lv': glow ? level.toFixed(2) : '0', ...(targetWidth ? { width: targetWidth } : null) } as CSSProperties;

  const timeStr = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const dateStr = now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  const tempStr = weather.data ? `${Math.round(weather.data.current.temperature_2m)}°` : '—°';
  const panel = hoveredWidget === 'none' ? lastPanel.current : hoveredWidget;

  return (
    <div
      className={`di-root side-${side.v} side-${side.h} ${vertical ? 'is-vertical' : ''} bounce-${prefs.islandBounce ?? 1} ${ring ? '' : 'no-outline'}`}
      style={ring ? ({ '--o1': ring[0], '--o2': ring[1], '--o3': ring[2] } as CSSProperties) : undefined}
    >
      <div
        ref={islandRef}
        title={!s.active ? s.wakeError ?? (s.wakeListening ? 'Listening for Hey Saki' : undefined) : undefined}
        className={`di-island is-${phase} ${open ? 'is-open' : ''} ${isIdleExpanded ? 'is-idle-expanded' : ''} ${isIdleExpanded && hoveredWidget === 'music' ? 'is-media-expanded' : ''} ${isIdleExpanded && hoveredWidget === 'time' ? 'is-clock-expanded' : ''} ${glow ? 'has-glow' : ''} ${dragging ? 'is-dragging' : ''}`}
        style={islandStyle}
        onMouseEnter={() => { clearTimeout(closeTimer.current); interactive(true); }}
        onMouseLeave={() => { if (!drag.current && !islandRef.current?.contains(document.activeElement)) { interactive(false); conceal(); } }}
        onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node) && !e.currentTarget.matches(':hover')) { interactive(false); conceal(); } }}
        onKeyDown={(e) => { if (e.key === 'Escape') { cancelHover(); setHoveredWidget('none'); (document.activeElement as HTMLElement)?.blur(); } }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onClickCapture={(e) => { if (swallowClick.current) { e.stopPropagation(); e.preventDefault(); } }}
      >
        <span className="di-sweep" aria-hidden="true" />

        <div className="di-bar" key={`${phase}-${vertical ? 'v' : 'h'}`}>
          {phase === 'rest' ? (
            <div className={`di-idle-compact ${isMusicPlaying && !connectionFlash ? 'is-media-only' : ''}`}>
              {connectionFlash && phoneName ? (
                <span className="di-phone-connected" role="status"><Smartphone size={18} /><span>{phoneName} connected</span><Check size={16} /></span>
              ) : isMusicPlaying ? (
                <><button className="di-hover-target di-media-side" onMouseEnter={() => reveal('music')} onClick={() => reveal('music', true)} aria-label="Show now playing" aria-expanded={hoveredWidget === 'music'}><MediaArt media={media} /></button><button className="di-idle-gap di-app-toggle" onClick={() => void api?.toggleApp?.()} aria-label="Open or minimize Sakhi" /><button className="di-hover-target di-media-side" onMouseEnter={() => reveal('music')} onClick={() => reveal('music', true)} aria-label="Show playback controls" aria-expanded={hoveredWidget === 'music'}><MediaBeat playing={media.status === 'Playing'} /></button></>
              ) : (
                <>
                  <button className={`di-hover-target ${hoveredWidget === 'time' ? 'is-selected' : ''}`} onMouseEnter={() => reveal('time')} onClick={() => reveal('time', true)} aria-label="Show clock" aria-expanded={hoveredWidget === 'time'}><span className="di-time-white">{timeStr}</span></button>
                  <button className="di-idle-gap di-app-toggle" onClick={() => void api?.toggleApp?.()} aria-label={phoneName ? `${phoneName} connected. Open or minimize Sakhi` : 'Open or minimize Sakhi'}>{phoneName && <Smartphone className="di-phone-indicator" size={15} />}</button>
                  <button className="di-hover-target di-rotating-target" onMouseEnter={() => reveal(showWeather ? 'weather' : 'calendar')} onClick={() => reveal(showWeather ? 'weather' : 'calendar', true)} aria-label={showWeather ? 'Show weather' : 'Show calendar'} aria-expanded={hoveredWidget === (showWeather ? 'weather' : 'calendar')}>
                    <span className="di-rotating-content" key={showWeather ? 'weather' : 'date'}>{showWeather ? <><WeatherGlyph code={weather.data?.current.weather_code} /><span>{tempStr}</span></> : <span className="di-date-pill">{dateStr}</span>}</span>
                  </button>
                </>
              )}
            </div>
          ) : phase === 'listen' ? (
            <>
              <button type="button" className="di-btn di-hear" onClick={finish} title="Done — send it" aria-label="Done talking">
                <LevelBars level={level} />
              </button>
              <span className={`di-words ${live ? 'is-live' : ''}`}>{live ? tail(live, vertical ? 150 : 62) : 'Listening…'}</span>
              {/* The orb sits where chat was; hovering it offers pause = "I'm done". */}
              <button type="button" className="di-btn di-pause" onClick={finish} title="Done — send it" aria-label="Pause — send what I said">
                <span className="di-pause-orb"><Logo className="di-logo--live" /></span>
                <PauseGlyph />
              </button>
            </>
          ) : phase === 'speak' ? (
            <>
              {/* Sakhi's own orb — the one from her voice screen — moving with her voice. */}
              <span className="di-slot di-voice-orb"><VoiceOrb level={speaking ? level : 0.25} isDark compact /></span>
              <span className="di-words is-live" aria-live="polite">{spoken || '…'}</span>
              <button
                type="button"
                className="di-btn di-stop"
                onClick={speaking ? stop : close}
                title={speaking ? 'Stop talking' : 'Close'}
                aria-label={speaking ? 'Stop talking' : 'Close'}
              >
                <span className="di-stop-ring" aria-hidden="true" />
                <span className="di-stop-square" aria-hidden="true" />
              </button>
            </>
          ) : phase === 'work' ? (
            <>
              <span className="di-slot"><Logo className="di-logo--busy" /></span>
              <span className="di-working"><Shimmer text={working ?? 'Thinking'} /></span>
              <button type="button" className="di-btn di-stop" onClick={stop} title="Stop" aria-label="Stop">
                <span className="di-stop-square" aria-hidden="true" />
              </button>
            </>
          ) : phase === 'note' ? (
            <>
              <span className="di-slot"><Logo /></span>
              <span className="di-words">Something went wrong — try again</span>
              <button type="button" className="di-btn di-close" onClick={close} aria-label="Close"><X size={14} strokeWidth={2.2} /></button>
            </>
          ) : phase === 'ask' ? (
            <>
              <span className="di-slot">{listening ? <LevelBars level={level} /> : <Logo />}</span>
              <span className="di-title">{s.ask?.setup ? 'Connect browser' : s.ask?.choices.length ? 'Choose one' : 'Your details'}</span>
              <button type="button" className="di-btn di-close" onClick={close} aria-label="Close"><X size={14} strokeWidth={2.2} /></button>
            </>
          ) : (
            <>
              <button type="button" className="di-btn" onClick={listenNow} title="Talk instead" aria-label="Talk to Sakhi"><MicGlyph /></button>
              <span className="di-title"><Logo /><span>Chat</span></span>
              <button type="button" className="di-btn di-close" onClick={close} aria-label="Close chat"><X size={14} strokeWidth={2.2} /></button>
            </>
          )}
        </div>

        <div className="di-body" aria-hidden={!open}>
          <div className="di-body-in">
          {phase === 'rest' ? (
             <div className="di-expanded-container" key={panel}>
                {panel === 'calendar' && <CalendarWidget date={now} />}
                {panel === 'weather' && <WidgetWeather weather={weather} />}
                {panel === 'music' && <WidgetMediaPanel media={media} onClose={() => setHoveredWidget('none')} />}
                {panel === 'time' && <TimeWidget date={now} />}
             </div>
          ) : phase === 'ask' && s.ask ? (
            <div className="di-ask-q">
              <p className="di-question">{s.ask.question}</p>
              {!!s.ask.choices.length && <ChoiceTiles choices={s.ask.choices} onChoose={answer} compact />}
              {!!s.ask.fields?.length && <p className="di-missing-fields">Needed: {s.ask.fields.join(', ')}</p>}
              {s.ask.setup ? <div className="di-browser-setup">
                <button type="button" className="di-upload" onClick={() => { void api?.openBrowserHelperSetup?.().then((result: { ok?: boolean; error?: string }) => { if (result?.error) setFileError(result.error); }).catch(() => setFileError('Could not open browser setup. Open your browser extensions page and load extensions/sakhi-youtube.')); }}>Open browser setup</button>
                <button type="button" className="di-upload" disabled={!browserReady} onClick={() => api?.widgetChat?.(s.ask?.setup?.goal)}>Retry form</button>
                <p className="di-ask-hint">{browserReady ? 'Helper connected. Select your form tab, then retry.' : 'Waiting for the helper in your browser profile.'}</p>
              </div> : live ? <p className="di-ask-hint is-live">“{live}”</p> : <p className="di-ask-hint">{s.ask.choices.length ? 'Choose an option or type your answer below.' : 'Upload a file or type the missing details below.'}</p>}
              {s.ask.setup && fileError && <p className="di-file-error" role="alert">{fileError}</p>}
            </div>
          ) : chat ? (
            <div ref={feedRef} className="di-feed" aria-live="polite">
              {said ? <p className="di-you">{said}</p> : <p className="di-hint">Type a message — Sakhi answers right here.</p>}
              {reply ? <p className="di-sakhi">{reply}</p> : null}
              {s.ask && s.ask.choices ? (
                <div style={{ marginTop: '12px', paddingBottom: '4px' }}>
                  <ChoiceTiles choices={s.ask.choices} onChoose={answer} compact />
                </div>
              ) : null}
              {working && !reply && s.state !== 'idle' ? <p className="di-feed-working"><Shimmer text={working} /></p> : null}
            </div>
          ) : null}

          {(chat || asking) && !s.ask?.setup && <>
            <input ref={fileRef} type="file" hidden multiple accept={s.ask?.upload?.accept || '.pdf,.docx,.txt,.csv,.tsv,.json,.md,.yaml,.yml'}
              aria-label="Choose files for Sakhi" onChange={e => { void takeFiles(e.target.files); }} />
            <div className="di-files">
              {files.map(file => <span className="di-file" key={file.id}><FileText size={12} /><span>{file.name}</span>
                <button type="button" onClick={() => setFiles(current => current.filter(f => f.id !== file.id))} aria-label={`Remove ${file.name}`}><X size={12} /></button></span>)}
            </div>
            {fileError && <p className="di-file-error" role="alert">{fileError}</p>}
            <form className="di-ask" onSubmit={send}>
              <button type="button" className="di-upload" onClick={() => fileRef.current?.click()} aria-label={s.ask?.upload?.label || 'Upload file'} title={s.ask?.upload?.label || 'Upload file'}>
                <Upload size={15} /><span>{s.ask?.upload?.label || 'Upload'}</span>
              </button>
              <input
                ref={inputRef}
                className="di-input"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={asking ? 'Enter the missing details…' : 'Message Sakhi…'}
                aria-label="Message Sakhi"
              />
              <button type="submit" className="di-send" disabled={!draft.trim() && !files.length} aria-label="Send">
                <ArrowUp size={15} strokeWidth={2.4} />
              </button>
            </form>
          </>}
          </div>
        </div>
      </div>
    </div>
  );
}
