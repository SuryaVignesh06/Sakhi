import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Mic, Send, Plus, Check, Circle, Monitor, Smartphone,
  FolderOpen, StickyNote, CalendarDays, ArrowLeft, X, ShieldAlert, HardDrive, MonitorPlay, Bell,
  ScreenShare,
} from 'lucide-react';
import { connect, clearToken, storedIdentity, type Note, type Project, type Task } from '../connect/api';
import { useWorkspace, isPaired } from '../connect/useWorkspace';
import { useCommand } from './useCommand';
import { useMobileVoice, voiceUnavailableReason } from './useMobileVoice';
import ExecutionCard from './ExecutionCard';
import DeviceCard from './DeviceCard';
import PairScreen from './PairScreen';
import FilesTab from './FilesTab';
import WindowsCard from './WindowsCard';
import ScreenTab from './ScreenTab';
import MediaBar from './MediaBar';
import AppLockOverlay from './AppLockOverlay';
import { usePhoneMirror } from './usePhoneMirror';
import './mobile.css';
import SpringCheck from '../components/reactbits/SpringCheck';

/**
 * Sakhi on a phone.
 *
 * Not a reproduction of the desktop dashboard. The phone is where you say
 * something and it happens: one large interaction area, the few things worth
 * seeing at a glance under it, and everything else one tap away. The desktop
 * remains the place you sit down and work.
 */

type Tab = 'home' | 'screen' | 'tasks' | 'projects' | 'notes' | 'files' | 'devices';

function playRingAudio() {
  try {
    const AudioContextClass = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return;
    const ctx = new AudioContextClass();
    const notes = [523.25, 659.25, 783.99, 1046.50, 783.99, 1046.50];
    const now = ctx.currentTime;
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.18);
      gain.gain.setValueAtTime(0.25, now + idx * 0.18);
      gain.gain.exponentialRampToValueAtTime(0.001, now + (idx + 1) * 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.18);
      osc.stop(now + (idx + 1) * 0.18);
    });
  } catch {}

  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try { navigator.vibrate([300, 150, 300, 150, 500]); } catch {}
  }
}

export function MobileApp() {
  const [paired, setPaired] = useState(isPaired);
  const [tab, setTab] = useState<Tab>('home');
  const [isLocked, setIsLocked] = useState(false);
  const [ringBanner, setRingBanner] = useState<string | null>(null);
  const [alertBanner, setAlertBanner] = useState<string | null>(null);
  const myIdentity = useMemo(() => storedIdentity(), []);

  /**
   * Mirroring this phone for the laptop.
   *
   * Armed whenever the phone is paired, but idle until the laptop asks and
   * the person here answers the platform's own prompt. It cannot be turned on
   * from the desktop, which is the point — see usePhoneMirror.
   */
  const mirror = usePhoneMirror(paired);

  /* A revoked device must find out. Every workspace call would fail with 401
     and the UI would look merely broken; this turns that into the truth. */
  const ws = useWorkspace({ enabled: paired });
  useEffect(() => {
    if (!paired) return;
    connect.me().catch((e: { status?: number }) => {
      if (e?.status === 401) { clearToken(); setPaired(false); }
    });
  }, [paired]);

  // Check lock status on load
  useEffect(() => {
    if (!paired || !myIdentity?.id) return;
    connect.getDeviceLockStatus(myIdentity.id)
      .then((res) => {
        if (res.locked) setIsLocked(true);
      })
      .catch(() => {});
  }, [paired, myIdentity?.id]);

  // Listen to remote control commands
  useEffect(() => {
    const onControl = (ev: Event) => {
      const custom = ev as CustomEvent;
      const data = custom.detail;
      if (!data) return;
      if (data.deviceId && myIdentity?.id && data.deviceId !== myIdentity.id) return;

      if (data.command === 'lock') {
        setIsLocked(true);
      } else if (data.command === 'unlock') {
        setIsLocked(false);
      } else if (data.command === 'ring') {
        playRingAudio();
        setRingBanner(data.payload?.message || 'Laptop is ringing this device');
      } else if (data.command === 'alert') {
        setAlertBanner(data.payload?.message || 'Notification from laptop');
        setTimeout(() => setAlertBanner(null), 6000);
      } else if (data.command === 'clipboard' && data.payload?.text) {
        try { navigator.clipboard.writeText(String(data.payload.text)); } catch {}
      }
    };

    window.addEventListener('sakhi:device.control', onControl);
    return () => window.removeEventListener('sakhi:device.control', onControl);
  }, [myIdentity?.id]);

  if (!paired) {
    return (
      <div className="mb-root">
        <PairScreen onPaired={() => { setPaired(true); setTab('home'); }} />
      </div>
    );
  }

  return (
    <div className="mb-root">
      {ringBanner && (
        <div className="mobile-ring-banner" role="alert">
          <div className="mobile-ring-left">
            <Bell size={20} />
            <span>{ringBanner}</span>
          </div>
          <button type="button" className="mobile-ring-dismiss" onClick={() => setRingBanner(null)}>
            Dismiss
          </button>
        </div>
      )}
      {alertBanner && (
        <div className="mobile-ring-banner" style={{ background: '#1e293b', border: '1px solid rgba(56, 189, 248, 0.3)' }} role="alert">
          <div className="mobile-ring-left">
            <ShieldAlert size={20} color="#38bdf8" />
            <span>{alertBanner}</span>
          </div>
          <button type="button" className="mobile-ring-dismiss" onClick={() => setAlertBanner(null)}>
            OK
          </button>
        </div>
      )}

      {/* Never silent. A phone that is being watched says so on its own
          screen, for as long as it is — and the stop is on the phone,
          because the person holding it is the one who consented. */}
      {mirror.streaming && (
        <div className="mobile-mirror-banner" role="status">
          <span className="mobile-mirror-dot" aria-hidden="true" />
          <ScreenShare size={16} />
          <span className="mobile-mirror-text">
            {mirror.mode === 'display'
              ? 'Your screen is being shared with your laptop.'
              : 'The Sakhi app is being mirrored to your laptop.'}
          </span>
        </div>
      )}

      {isLocked && myIdentity?.id && (
        <AppLockOverlay
          deviceId={myIdentity.id}
          desktopName={ws.desktop?.name ?? 'Laptop'}
          onUnlocked={() => setIsLocked(false)}
        />
      )}

      <main className="mb-main">
        {tab === 'home' ? <Home ws={ws} go={setTab} />
          : tab === 'screen' ? <ScreenTab desktopName={ws.desktop?.name ?? 'Your computer'} />
          : tab === 'tasks' ? <TaskList ws={ws} />
          : tab === 'projects' ? <ProjectList ws={ws} />
          : tab === 'notes' ? <NoteList ws={ws} />
          : tab === 'files' ? <FilesTab desktopName={ws.desktop?.name ?? 'your computer'} />
          : <DevicePanel onUnpair={() => { clearToken(); setPaired(false); }} />}
      </main>

      <nav className="mb-tabs" aria-label="Sections">
        {([
          ['home', 'Sakhi', Mic],
          ['screen', 'Screen', MonitorPlay],
          ['tasks', 'Tasks', Check],
          ['notes', 'Notes', StickyNote],
          ['files', 'Files', HardDrive],
          ['devices', 'Devices', Smartphone],
        ] as [Tab, string, typeof Mic][]).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            className={`mb-tab ${tab === id ? 'is-active' : ''}`}
            onClick={() => setTab(id)}
            aria-current={tab === id ? 'page' : undefined}
          >
            <Icon size={19} strokeWidth={1.5} />
            <span>{label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}

/* ─── HOME ────────────────────────────────────────────────────────── */

type Ws = ReturnType<typeof useWorkspace>;

function Home({ ws, go }: { ws: Ws; go: (tab: Tab) => void }) {
  const conversationId = useRef<string | undefined>(undefined);
  const { turns, busy, send } = useCommand(conversationId);
  const [draft, setDraft] = useState('');
  const scroller = useRef<HTMLDivElement>(null);

  const submit = useCallback(async (text: string) => {
    const message = text.trim();
    if (!message) return;
    setDraft('');
    await send(message);
  }, [send]);

  const voice = useMobileVoice(useCallback((text: string) => { void submit(text); }, [submit]));
  const [voiceNote, setVoiceNote] = useState(false);

  /* Follow the conversation — but only once there is one. Running this on the
     empty home screen scrolled past the microphone orb on every load, so the
     app opened on the bottom of the device card instead of on "What should I
     do?". */
  useEffect(() => {
    if (!turns.length) return;
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' });
  }, [turns]);

  const { due, overdue } = useMemo(() => splitToday(ws.tasks), [ws.tasks]);
  const started = turns.length > 0;

  return (
    <div className="mb-home">
      <header className="mb-top">
        <span className="mb-wordmark">SAKHI</span>
        <span className={`mb-conn mb-conn--${ws.connection}`}>
          <span className="mb-conn-dot" aria-hidden="true" />
          {ws.connection === 'online' ? (ws.desktop?.online ? 'Desktop connected' : 'Desktop offline')
            : ws.connection === 'connecting' ? 'Connecting' : 'Offline'}
        </span>
      </header>

      <div className="mb-scroll" ref={scroller}>
        {!started ? (
          <>
            <div className={`mb-hero mb-hero--${voice.state}`}>
              <p className="mb-hero-hello">{greeting()}</p>
              <button
                type="button"
                className={`mb-orb mb-orb--${voice.state}`}
                onClick={() => {
                  if (!voice.available) { setVoiceNote(true); return; }
                  voice.state === 'listening' ? void voice.stop() : void voice.start();
                }}
                aria-label={voice.state === 'listening' ? 'Stop listening' : 'Talk to Sakhi'}
              >
                <span className="mb-orb-core" aria-hidden="true" />
                {voice.state === 'listening' ? (
                  <span className="mb-orb-wave" aria-hidden="true"><i /><i /><i /><i /><i /></span>
                ) : (
                  <Mic size={26} strokeWidth={1.5} />
                )}
              </button>
              <p className="mb-hero-line">
                {voice.state === 'listening' ? 'Listening…'
                  : voice.state === 'thinking' ? 'One moment…'
                  : 'What should I do?'}
              </p>
              <p className="mb-hero-hint">
                {voice.state === 'listening' ? 'Tap the circle when you are done' : 'Tap to talk, or type below'}
              </p>
            </div>

            {/* The one-tap commands sit right under the voice button: they are
                the same thing — something to tell Sakhi — in chip form. */}
            <QuickCommands onPick={(text) => void submit(text)} busy={busy} />

            {voice.error ? (
              <div className="mb-notice">
                <ShieldAlert size={14} strokeWidth={1.5} />
                <span>{voice.error}</span>
                <button type="button" onClick={voice.dismissError} aria-label="Dismiss"><X size={13} /></button>
              </div>
            ) : voiceNote && !voice.available ? (
              <div className="mb-notice">
                <ShieldAlert size={14} strokeWidth={1.5} />
                <span>{voiceUnavailableReason()}</span>
                <button type="button" onClick={() => setVoiceNote(false)} aria-label="Dismiss"><X size={13} /></button>
              </div>
            ) : null}

            {ws.liveActions.length ? (
              <section className="mb-block">
                {ws.liveActions.map((a) => <ExecutionCard key={a.id} action={a} />)}
              </section>
            ) : null}

            {/* The computer itself, above the workspace glances: on a phone,
                "is my laptop alright and can I put it to sleep" is the thing
                you opened the app for far more often than a task list. */}
            <MediaBar />

            <DeviceCard desktopId={ws.desktop?.id ?? 'host'} desktopName={ws.desktop?.name ?? 'Your computer'} onMirror={() => go('screen')} />

            {/* What's open on the laptop, with a close on each — the same place
                you check "is it on" is where you tidy it up. */}
            {ws.desktop?.online ? <WindowsCard /> : null}

            {/* One tap for the things people say to Sakhi most. Each chip is a
                sentence handed to the same planner the microphone feeds, so
                a chip and a spoken command are one code path with two
                buttons — and "what else can it do?" has the answer right
                here: anything you would have typed. */}
            <div className="mb-glances">
            <Glance
              label={overdue.length ? `Today · ${overdue.length} overdue` : 'Today'}
              empty="Nothing due today."
              items={[...overdue, ...due].slice(0, 4).map((t) => ({
                id: t.id,
                text: t.title,
                meta: t.dueAt ? shortTime(t.dueAt) : undefined,
                onTap: () => connect.updateTask(t.id, { status: 'done' }).catch(() => {}),
              }))}
            />

            <Glance
              label="Projects"
              empty="No projects yet."
              items={ws.projects.slice(0, 4).map((p) => ({ id: p.id, text: p.name, onTap: () => go('projects') }))}
            />

            <Glance
              label="Recent notes"
              empty="No notes yet."
              items={ws.notes.slice(0, 3).map((n) => ({ id: n.id, text: n.title, meta: shortDate(n.updatedAt) }))}
            />
            </div>
          </>
        ) : (
          <div className="mb-thread">
            {turns.map((t) => (
              <div key={t.id} className={`mb-turn mb-turn--${t.role}`}>
                {/* The desktop's progress, step by step. Shown above the reply
                    because it happens before it: "Opening a page", "Searching
                    the web" — the same tool calls the desktop timeline shows,
                    while the work runs in the background over there. */}
                {t.steps?.length ? (
                  <ul className="mb-flow">
                    {t.steps.map((s) => (
                      <li key={s.id} className={`mb-flow-step is-${s.status}`}>
                        <span className="mb-flow-dot" aria-hidden="true" />
                        <span className="mb-flow-text">{s.text}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}

                {/* Before any tool runs there is still something honest to say:
                    which phase the planner is in. Dropped the moment a real
                    step exists, so it never competes with actual progress. */}
                {t.pending && !t.steps?.length && t.stage ? (
                  <p className="mb-flow-stage">{t.stage}</p>
                ) : null}

                {t.pending && !t.text ? <span className="mb-typing" aria-label="Thinking"><i /><i /><i /></span> : t.text}
                {t.actionIds?.length
                  ? ws.actions
                      .filter((a) => t.actionIds!.includes(a.id))
                      .map((a) => <ExecutionCard key={a.id} action={a} />)
                  : null}
              </div>
            ))}
          </div>
        )}
      </div>

      <form
        className="mb-composer"
        onSubmit={(e) => { e.preventDefault(); void submit(draft); }}
      >
        {/* On the empty home screen the big circle is the microphone; a
            second one here was the same button twice. */}
        {started ? <button
          type="button"
          className={`mb-mic ${voice.state === 'listening' ? 'is-live' : ''}`}
          onClick={() => {
            if (!voice.available) { setVoiceNote(true); return; }
            voice.state === 'listening' ? void voice.stop() : void voice.start();
          }}
          aria-label={voice.state === 'listening' ? 'Stop listening' : 'Speak'}
        >
          <Mic size={18} strokeWidth={1.5} />
        </button> : null}

        <input
          className="mb-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Tell Sakhi what to do"
          enterKeyHint="send"
          autoComplete="off"
        />

        <button type="submit" className="mb-send" disabled={!draft.trim() || busy} aria-label="Send">
          <Send size={17} strokeWidth={1.5} />
        </button>
      </form>

    </div>
  );
}

const QUICK_COMMANDS: { label: string; text: string }[] = [
  { label: 'Open Chrome', text: 'Open Chrome' },
  { label: 'Open Explorer', text: 'Open File Explorer' },
  { label: 'Open VS Code', text: 'Open Visual Studio Code' },
  { label: 'Open Notepad', text: 'Open Notepad' },
  { label: 'Close window', text: 'Press the shortcut alt+f4' },
  { label: 'Screenshot', text: 'Take a screenshot' },
  { label: "What's on screen?", text: "Read what's on my screen and tell me" },
  { label: 'Copy', text: 'Press the shortcut ctrl+c' },
  { label: 'Paste', text: 'Press the shortcut ctrl+v' },
  { label: 'Undo', text: 'Press the shortcut ctrl+z' },
  { label: 'Show desktop', text: 'Press the shortcut win+d' },
  { label: 'Switch window', text: 'Press the shortcut alt+tab' },
];

function QuickCommands({ onPick, busy }: { onPick: (text: string) => void; busy: boolean }) {
  return (
    <section className="mb-block mb-quick" aria-label="Quick commands">
      <div className="mb-chips" role="list">
        {QUICK_COMMANDS.map((c) => (
          <button
            key={c.label}
            type="button"
            role="listitem"
            className="mb-chip"
            disabled={busy}
            onClick={() => onPick(c.text)}
          >
            {c.label}
          </button>
        ))}
      </div>
    </section>
  );
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

function Glance({
  label, items, empty,
}: {
  label: string;
  empty: string;
  items: { id: string; text: string; meta?: string; onTap?: () => void }[];
}) {
  return (
    <section className="mb-block">
      <h2 className="mb-block-title">{label}</h2>
      {items.length ? (
        <ul className="mb-rows">
          {items.map((i) => (
            <li key={i.id}>
              <button type="button" className="mb-row" onClick={i.onTap} disabled={!i.onTap}>
                <span className="mb-row-text">{i.text}</span>
                {i.meta ? <span className="mb-row-meta">{i.meta}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-empty">{empty}</p>
      )}
    </section>
  );
}

/* ─── TASKS ───────────────────────────────────────────────────────── */

function TaskList({ ws }: { ws: Ws }) {
  const [showDone, setShowDone] = useState(false);
  const [draft, setDraft] = useState('');

  const open = ws.tasks.filter((t) => t.status === 'open');
  const done = ws.tasks.filter((t) => t.status === 'done');
  const shown = showDone ? done : open;

  const add = async () => {
    const title = draft.trim();
    if (!title) return;
    setDraft('');
    await connect.createTask({ title }).catch(() => {});
  };

  return (
    <div className="mb-page">
      <Header title="Tasks" />

      <div className="mb-seg">
        <button type="button" className={!showDone ? 'is-on' : ''} onClick={() => setShowDone(false)}>
          Open · {open.length}
        </button>
        <button type="button" className={showDone ? 'is-on' : ''} onClick={() => setShowDone(true)}>
          Done · {done.length}
        </button>
      </div>

      <form className="mb-quickadd" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <Plus size={16} strokeWidth={1.5} />
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Add a task" enterKeyHint="done" />
      </form>

      <ul className="mb-list">
        {shown.map((t) => (
          <li key={t.id}>
            <div className="mb-list-body">
              <SpringCheck
                className="mb-spring"
                label={t.title}
                checked={t.status === 'done'}
                onChange={(v) => connect.updateTask(t.id, { status: v ? 'done' : 'open' }).catch(() => {})}
                color="var(--text-1, #fff)"
                fillColor="var(--text-1, #fff)"
                checkColor="var(--bg-base, #000)"
                boxSize={22}
                boxRadius={11}
                fontSize={15}
                strike="left"
              />
              <span className="mb-list-meta">
                {projectName(ws.projects, t.projectId)}
                {t.dueAt ? ` · ${shortDate(t.dueAt)}` : ''}
                {t.priority === 'high' ? ' · high' : ''}
              </span>
            </div>
          </li>
        ))}
        {!shown.length ? <li className="mb-empty">{showDone ? 'Nothing completed yet.' : 'Nothing open.'}</li> : null}
      </ul>
    </div>
  );
}

/* ─── PROJECTS ────────────────────────────────────────────────────── */

function ProjectList({ ws }: { ws: Ws }) {
  const [open, setOpen] = useState<Project | null>(null);

  if (open) {
    const tasks = ws.tasks.filter((t) => t.projectId === open.id);
    const notes = ws.notes.filter((n) => n.projectId === open.id);
    return (
      <div className="mb-page">
        <Header title={open.name} onBack={() => setOpen(null)} />
        {open.description ? <p className="mb-prose">{open.description}</p> : null}

        <h2 className="mb-block-title">Tasks · {tasks.length}</h2>
        <ul className="mb-list">
          {tasks.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                className="mb-check"
                onClick={() => connect.updateTask(t.id, { status: t.status === 'done' ? 'open' : 'done' }).catch(() => {})}
                aria-label="Toggle"
              >
                {t.status === 'done' ? <Check size={14} strokeWidth={2} /> : <Circle size={14} strokeWidth={1.5} />}
              </button>
              <div className="mb-list-body">
                <span className={t.status === 'done' ? 'mb-strike' : ''}>{t.title}</span>
              </div>
            </li>
          ))}
          {!tasks.length ? <li className="mb-empty">No tasks.</li> : null}
        </ul>

        <h2 className="mb-block-title">Notes · {notes.length}</h2>
        <ul className="mb-list">
          {notes.map((n) => (
            <li key={n.id}>
              <div className="mb-list-body">
                <span>{n.title}</span>
                <span className="mb-list-meta">{n.content.slice(0, 90)}</span>
              </div>
            </li>
          ))}
          {!notes.length ? <li className="mb-empty">No notes.</li> : null}
        </ul>
      </div>
    );
  }

  return (
    <div className="mb-page">
      <Header title="Projects" />
      <ul className="mb-list">
        {ws.projects.map((p) => {
          const tasks = ws.tasks.filter((t) => t.projectId === p.id && t.status === 'open').length;
          const notes = ws.notes.filter((n) => n.projectId === p.id).length;
          return (
            <li key={p.id}>
              <button type="button" className="mb-list-open" onClick={() => setOpen(p)}>
                <div className="mb-list-body">
                  <span>{p.name}</span>
                  <span className="mb-list-meta">{tasks} open · {notes} notes</span>
                </div>
              </button>
            </li>
          );
        })}
        {!ws.projects.length ? <li className="mb-empty">No projects yet. Say “create a project called…”.</li> : null}
      </ul>
    </div>
  );
}

/* ─── NOTES ───────────────────────────────────────────────────────── */

function NoteList({ ws }: { ws: Ws }) {
  const [draft, setDraft] = useState('');
  const [reading, setReading] = useState<Note | null>(null);

  if (reading) {
    return (
      <div className="mb-page">
        <Header title={reading.title} onBack={() => setReading(null)} />
        <p className="mb-prose mb-prose--body">{reading.content}</p>
      </div>
    );
  }

  return (
    <div className="mb-page">
      <Header title="Notes" />
      <form
        className="mb-quickadd"
        onSubmit={(e) => {
          e.preventDefault();
          const content = draft.trim();
          if (!content) return;
          setDraft('');
          void connect.createNote({ content }).catch(() => {});
        }}
      >
        <Plus size={16} strokeWidth={1.5} />
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Capture a note" enterKeyHint="done" />
      </form>

      <ul className="mb-list">
        {ws.notes.map((n) => (
          <li key={n.id}>
            <button type="button" className="mb-list-open" onClick={() => setReading(n)}>
              <div className="mb-list-body">
                <span>{n.title}</span>
                <span className="mb-list-meta">
                  {projectName(ws.projects, n.projectId)} · {shortDate(n.updatedAt)}
                </span>
              </div>
            </button>
          </li>
        ))}
        {!ws.notes.length ? <li className="mb-empty">Nothing saved yet.</li> : null}
      </ul>
    </div>
  );
}

/* ─── DEVICES ─────────────────────────────────────────────────────── */

function DevicePanel({ onUnpair }: { onUnpair: () => void }) {
  const [devices, setDevices] = useState<{ id: string; name: string; kind: string; online: boolean; isSelf: boolean; permissions: Record<string, boolean> }[]>([]);
  const me = storedIdentity();

  useEffect(() => {
    const load = () => connect.devices().then((d) => setDevices(d.devices)).catch(() => {});
    void load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, []);

  const self = devices.find((d) => d.isSelf);

  return (
    <div className="mb-page">
      <Header title="Devices" />

      <ul className="mb-list">
        {devices.map((d) => (
          <li key={d.id}>
            <span className="mb-dev-icon">
              {d.kind === 'desktop' ? <Monitor size={17} strokeWidth={1.5} /> : <Smartphone size={17} strokeWidth={1.5} />}
            </span>
            <div className="mb-list-body">
              <span>{d.name}{d.isSelf ? ' · this phone' : ''}</span>
              <span className="mb-list-meta">{d.online ? 'Active now' : 'Offline'}</span>
            </div>
            <span className={`mb-pip ${d.online ? 'is-on' : ''}`} aria-hidden="true" />
          </li>
        ))}
      </ul>

      {self ? (
        <>
          <h2 className="mb-block-title">What this phone may do</h2>
          <ul className="mb-list mb-list--plain">
            {Object.entries(self.permissions).map(([scope, on]) => (
              <li key={scope}>
                <div className="mb-list-body"><span>{label(scope)}</span></div>
                <span className={`mb-badge ${on ? 'is-on' : ''}`}>{on ? 'On' : 'Off'}</span>
              </li>
            ))}
          </ul>
          <p className="mb-fine">
            These are changed on the desktop, in Devices. A phone that could widen its own
            permissions would make them decorative.
          </p>
        </>
      ) : null}

      <button type="button" className="mb-danger" onClick={onUnpair}>
        Disconnect {me?.name ?? 'this device'}
      </button>
    </div>
  );
}

/* ─── SHARED ──────────────────────────────────────────────────────── */

function Header({ title, onBack }: { title: string; onBack?: () => void }) {
  return (
    <header className="mb-page-head">
      {onBack ? (
        <button type="button" className="mb-back" onClick={onBack} aria-label="Back">
          <ArrowLeft size={18} strokeWidth={1.5} />
        </button>
      ) : null}
      <h1>{title}</h1>
    </header>
  );
}

function splitToday(tasks: Task[]) {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const end = new Date(); end.setHours(23, 59, 59, 999);
  const open = tasks.filter((t) => t.status === 'open' && t.dueAt);
  return {
    due: open.filter((t) => { const d = new Date(t.dueAt!); return d >= start && d <= end; }),
    overdue: open.filter((t) => new Date(t.dueAt!) < start),
  };
}

function projectName(projects: Project[], id: string | null): string {
  if (!id) return 'Unfiled';
  return projects.find((p) => p.id === id)?.name ?? 'Unfiled';
}

function shortTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return shortTime(iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function label(scope: string): string {
  const map: Record<string, string> = {
    browser: 'Browser control', keyboard: 'Keyboard control', mouse: 'Mouse control',
    screen: 'Screen reading', screenshot: 'Screenshots', apps: 'Application launching',
    files: 'File access', clipboard: 'Clipboard access',
    system: 'System information', power: 'Power control',
  };
  return map[scope] ?? scope;
}

export default MobileApp;
