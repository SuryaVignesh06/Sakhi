import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Mic, Send, Plus, Check, Circle, Monitor, Smartphone,
  FolderOpen, StickyNote, CalendarDays, ArrowLeft, X, ShieldAlert, HardDrive, MonitorPlay, Bell,
  ScreenShare,
} from 'lucide-react';
import { connect, clearToken, storedIdentity, storedToken, type Note, type Project, type Task } from '../connect/api';
import { useWorkspace, isPaired } from '../connect/useWorkspace';
import { useCommand } from './useCommand';
import { useMobileVoice, voiceUnavailableReason } from './useMobileVoice';
import ExecutionCard from './ExecutionCard';
import DeviceCard from './DeviceCard';
import PairScreen from './PairScreen';
import FilesTab from './FilesTab';
import WindowsCard from './WindowsCard';
import { SecurityCard } from './SecurityCard';
import AccessRequestCard from './AccessRequestCard';
import { ApprovalNotice, SakhiLockNotice, type WaitingApproval } from './LaptopNotices';
import { armNotifications, clearNotification, postNotification, takePairLink } from './nativeSession';
import { readPairingLink } from './QrScan';
import { findDesktop, originsFor, rememberOrigins } from '../connect/rediscover';
import { isPackaged, storedPin } from '../connect/host';
import { installSecureFetch } from '../connect/secure/channel';

/* Before anything is fetched: in the installed app every request to the
   paired computer goes through the encrypted channel, and a plain-HTTP
   request to any other machine on the network is refused outright.
   main.tsx has already done this by the time the app loads; it is repeated
   here so the phone client is safe however it comes to be mounted. */
if (isPackaged()) installSecureFetch(storedPin, storedToken);
import { PinHost } from '../security/PinPrompt';
import ScreenTab from './ScreenTab';
import MobileIsland from './MobileIsland';
import { allowPhoneFiles, answerFilesRequest } from './phoneFiles';
import MobileCalendar from './MobileCalendar';
import { ActivityCard, LaptopGlance } from './ActivityCard';
import { usePhoneMirror } from './usePhoneMirror';
import logoUrl from '../logo.png';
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

type Tab = 'home' | 'screen' | 'calendar' | 'tasks' | 'projects' | 'notes' | 'files' | 'devices' | 'laptop';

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
  const [islandActivity, setIslandActivity] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('home');
  const [ringBanner, setRingBanner] = useState<string | null>(null);
  const [alertBanner, setAlertBanner] = useState<string | null>(null);
  const [securityAlert, setSecurityAlert] = useState<{ title: string; message: string; at: string; asking?: boolean } | null>(null);
  const [approval, setApproval] = useState<WaitingApproval | null>(null);
  /* True while the phone is searching the network for a laptop that stopped answering. */
  const [looking, setLooking] = useState(false);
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
    connect.me().then((r) => {
      /* Every address the laptop has right now is one it may be found at later. */
      const here = storedPin()?.origin;
      rememberOrigins([...(here ? [here] : []), ...originsFor(r.addresses)]);
    }).catch((e: { status?: number }) => {
      if (e?.status === 401) { clearToken(); setPaired(false); }
    });
    /* Asked once the phone is paired: Android's permission to notify, and a
       link that stays up while the app is in the background, so a question
       waiting on the laptop reaches the notification shade. */
    void armNotifications(true);
  }, [paired]);

  /* The laptop stopped answering: look for it. It has usually moved — another
     wifi, this phone's hotspot, a new address from the same router — and is
     found by the key pinned at pairing (connect/rediscover.ts), so nothing
     has to be scanned again. Found somewhere new, the app reloads onto it. */
  useEffect(() => {
    if (!paired || !isPackaged() || ws.connection === 'online') { setLooking(false); return; }
    let stopped = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      if (stopped) return;
      if (document.visibilityState === 'visible') {
        setLooking(true);
        const before = storedPin()?.origin;
        const found = await findDesktop({ scan: true }).catch(() => null);
        if (stopped) return;
        setLooking(false);
        if (found && found !== before) { window.location.reload(); return; }
        if (found) void ws.refresh();
      }
      timer = setTimeout(() => void look(), attempt++ < 3 ? 4000 : 20_000);
    };
    timer = setTimeout(() => void look(), 2500);
    return () => { stopped = true; clearTimeout(timer); setLooking(false); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paired, ws.connection]);

  /* The laptop's QR, scanned by a phone that is already paired with it: no
     second pairing — the code just says where the laptop is now. A code from
     a different computer is not followed; this phone is paired with one. */
  useEffect(() => {
    if (!paired || !isPackaged()) return;
    let alive = true;
    const take = async () => {
      const text = await takePairLink();
      const link = text ? readPairingLink(text) : null;
      const pin = storedPin();
      if (!alive || !link || !pin) return;
      if (link.key !== pin.key) {
        setAlertBanner('That code is from a different computer. To pair with it, disconnect this phone first (Laptop → Disconnect).');
        setTimeout(() => setAlertBanner(null), 9000);
        return;
      }
      rememberOrigins(link.origins);
      const found = await findDesktop({ scan: false }).catch(() => null);
      if (alive && found && found !== pin.origin) window.location.reload();
    };
    void take();
    const again = () => { void take(); };
    window.addEventListener('sakhiPairLink', again);
    return () => { alive = false; window.removeEventListener('sakhiPairLink', again); };
  }, [paired]);

  /* The laptop browsing this phone's files: answered here, with the phone's
     own consent asked once. See phoneFiles.ts. */
  const [filesAsk, setFilesAsk] = useState(false);

  // Listen to remote control commands
  useEffect(() => {
    const onControl = (ev: Event) => {
      const custom = ev as CustomEvent;
      const data = custom.detail;
      if (!data) return;
      if (data.deviceId && myIdentity?.id && data.deviceId !== myIdentity.id) return;
      /* With the app in the background the banner is not seen; the phone's own notification is. */
      const away = (id: string, title: string, text: string) => { if (document.visibilityState !== 'visible') void postNotification({ id, title, text, urgent: true }); };

      if (data.command === 'files.request') {
        void answerFilesRequest(data.payload, () => setFilesAsk(true));
      } else if (data.command === 'alert' && data.payload?.kind === 'approval') {
        const p = data.payload;
        const next: WaitingApproval = {
          id: String(p.id), title: String(p.title || 'Sakhi is waiting for your approval'),
          message: String(p.message || 'Something on your laptop is waiting for a yes or a no.'),
          canApprove: p.canApprove === true, actionId: typeof p.actionId === 'string' ? p.actionId : undefined,
        };
        setApproval(next);
        try { navigator.vibrate?.([200, 100, 200]); } catch { /* no vibration here */ }
        away(`approval:${next.id}`, next.title, next.message);
      } else if (data.command === 'alert' && data.payload?.kind === 'approval-resolved') {
        const id = String(data.payload.id);
        setApproval((a) => (a?.id === id ? null : a));
        void clearNotification(`approval:${id}`);
      } else if (data.command === 'ring') {
        playRingAudio();
        setRingBanner(data.payload?.message || 'Laptop is ringing this device');
        away('ring', 'Your laptop is ringing this phone', String(data.payload?.message || 'Open Sakhi to stop it.'));
      } else if (data.command === 'alert' && data.payload?.kind === 'access-request') {
        /* The card that answers it is on every tab (AccessRequestCard); this only makes it appear now. */
        window.dispatchEvent(new Event('sakhi:access-request'));
        try { navigator.vibrate?.([240, 120, 240]); } catch { /* no vibration here */ }
        away(`access:${String(data.payload.requestId ?? '')}`, String(data.payload.title || 'Your laptop is asking to be unlocked'), String(data.payload.message || 'Open Sakhi to answer.'));
      } else if (data.command === 'alert' && data.payload?.kind === 'wrong-pin') {
        /* Not a passing notice: it stays until it is read, and the phone buzzes. */
        const asking = data.payload.kind === 'access-request';
        setSecurityAlert({
          title: String(data.payload.title || (asking ? 'Someone is asking for access to your laptop' : 'Wrong Sakhi PIN on your laptop')),
          message: String(data.payload.message || (asking ? 'Approve or deny it under Security.' : 'Someone entered a wrong PIN on your laptop.')),
          at: typeof data.payload.at === 'string' ? data.payload.at : new Date().toISOString(),
          asking,
        });
        try { navigator.vibrate?.([240, 120, 240]); } catch { /* no vibration here */ }
        away('wrong-pin', String(data.payload.title || 'Wrong Sakhi PIN on your laptop'), String(data.payload.message || 'Someone entered a wrong PIN on your laptop.'));
      } else if (data.command === 'alert') {
        setAlertBanner(data.payload?.message || 'Notification from laptop');
        setTimeout(() => setAlertBanner(null), 6000);
        away('alert', 'Sakhi', String(data.payload?.message || 'Notification from your laptop'));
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
        <MobileIsland ws={ws} paired={false} notice={null} dismissNotice={() => {}} activity={null} />
        <PairScreen onPaired={() => { setPaired(true); setTab('home'); }} />
      </div>
    );
  }

  return (
    <div className="mb-root">
      <MobileIsland ws={ws} paired notice={ringBanner || alertBanner || securityAlert?.title || null} dismissNotice={() => { setRingBanner(null); setAlertBanner(null); }} activity={islandActivity} />
      <div className="mb-notices">
        {securityAlert ? (
          <div className="mb-security-alert" role="alert">
            <span className="mb-security-alert-icon" aria-hidden="true">!</span>
            <div>
              <b>{securityAlert.title}</b>
              <p>{securityAlert.message}</p>
              <small>{new Date(securityAlert.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · {securityAlert.asking ? 'The laptop stays locked until you answer under Security.' : 'If this was not you, lock Sakhi from Security.'}</small>
            </div>
            <button type="button" onClick={() => setSecurityAlert(null)} aria-label="Dismiss security alert">Got it</button>
          </div>
        ) : null}
        <AccessRequestCard />
        {approval
          ? <ApprovalNotice approval={approval} onDone={() => { void clearNotification(`approval:${approval.id}`); setApproval(null); }} />
          : <SakhiLockNotice enabled={ws.connection === 'online'} />}
      </div>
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

      {filesAsk ? (
        <div className="mobile-ring-banner" role="alert">
          <div className="mobile-ring-left">
            <HardDrive size={20} />
            <span>{ws.desktop?.name ?? 'Your laptop'} wants to browse this phone's files.</span>
          </div>
          <button type="button" className="mobile-ring-dismiss" onClick={() => { allowPhoneFiles(); setFilesAsk(false); }}>Allow</button>
          <button type="button" className="mobile-ring-dismiss" onClick={() => setFilesAsk(false)}>Not now</button>
        </div>
      ) : null}

      {/* The PIN is typed into Sakhi's own dialog and sent only to be checked. */}
      <PinHost />

      <main className="mb-main">
        {tab === 'home' ? <Home ws={ws} go={setTab} onActivity={setIslandActivity} looking={looking} />
          : tab === 'screen' ? <ScreenTab desktopName={ws.desktop?.name ?? 'Your computer'} />
          : tab === 'calendar' ? <MobileCalendar ws={ws} />
          : tab === 'tasks' ? <TaskList ws={ws} />
          : tab === 'projects' ? <ProjectList ws={ws} />
          : tab === 'notes' ? <NoteList ws={ws} />
          : tab === 'files' ? <FilesTab desktopName={ws.desktop?.name ?? 'your computer'} />
          : tab === 'laptop' ? <LaptopTab ws={ws} go={setTab} onUnpair={() => { clearToken(); setPaired(false); }} />
          : <DevicePanel onUnpair={() => { clearToken(); setPaired(false); }} />}
      </main>

      <nav className="mb-tabs" aria-label="Sections">
        {([
          ['home', 'Sakhi', Mic],
          ['screen', 'Screen', MonitorPlay],
          ['files', 'Files', HardDrive],
          ['calendar', 'Calendar', CalendarDays],
          ['laptop', 'Laptop', Monitor],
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

function Home({ ws, go, onActivity, looking }: { ws: Ws; go: (tab: Tab) => void; onActivity: (text: string | null) => void; looking: boolean }) {
  const conversationId = useRef<string | undefined>(undefined);
  const { turns, busy, send, answerPermission } = useCommand(conversationId);
  const [draft, setDraft] = useState('');
  const scroller = useRef<HTMLDivElement>(null);

  const submit = useCallback(async (text: string) => {
    const message = text.trim();
    if (!message) return;
    setDraft('');
    await send(message);
  }, [send]);

  const voice = useMobileVoice(useCallback((text: string) => { void submit(text); }, [submit]));
  useEffect(() => {
    const latest = turns[turns.length - 1];
    const running = latest?.steps?.find(step => step.status === 'running');
    onActivity(voice.state === 'listening' ? 'Listening' : voice.state === 'thinking' ? 'Transcribing audio' : busy ? running?.text || latest?.stage || 'Working on your request' : null);
  }, [busy, voice.state, turns, onActivity]);
  useEffect(() => () => onActivity(null), [onActivity]);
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
        <span className="mb-brand"><span className="mb-brand-logo" aria-hidden="true"><i style={{ maskImage: `url(${logoUrl})`, WebkitMaskImage: `url(${logoUrl})` }} /></span><span className="mb-wordmark">SAKHI</span></span>
        <span className={`mb-conn mb-conn--${ws.connection}`}>
          <span className="mb-conn-dot" aria-hidden="true" />
          {ws.connection === 'online' ? (ws.desktop?.online ? 'Desktop connected' : 'Desktop offline')
            : looking ? 'Looking for your laptop' : ws.connection === 'connecting' ? 'Connecting' : 'Offline'}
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

            {/* Is the laptop okay, and is Sakhi busy on it — at a glance. */}
            <LaptopGlance online={ws.connection === 'online' && !!ws.desktop?.online}
              busy={ws.liveActions[0]?.title ?? null} onOpen={() => go('laptop')} />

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

            {/* What is playing on the laptop, with its controls — only when
                something is. */}


            {/* Today, only when there is something due. The laptop itself,
                its windows and power live in the Laptop tab. */}
            {/* What Sakhi has been doing on the laptop, in plain words. */}
            <ActivityCard online={ws.connection === 'online'} />

            {overdue.length + due.length ? (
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
              </div>
            ) : null}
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
                {t.permission && <div className="mb-notice"><span>{t.permission.reason}</span><button onClick={() => void answerPermission(t.id, t.permission!, true)}>Allow</button><button onClick={() => void answerPermission(t.id, t.permission!, false)}>Deny</button></div>}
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
  { label: "What's on my screen?", text: "What's on my screen?" },
  { label: 'Continue the video', text: 'Continue the video' },
  { label: 'Pause', text: 'Pause' },
  { label: 'Show desktop', text: 'Press the shortcut win+d' },
  { label: 'Switch window', text: 'Press the shortcut alt+tab' },
  { label: 'Screenshot', text: 'Take a screenshot' },
]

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

/* ─── LAPTOP ──────────────────────────────────────────────────────── */

/**
 * Everything about the computer in one place: is it on, lock / sleep /
 * restart, what is open (with a close on each), and the paired devices.
 * It used to sit under the microphone and push the conversation off screen.
 */
function LaptopTab({ ws, go, onUnpair }: { ws: Ws; go: (tab: Tab) => void; onUnpair: () => void }) {
  return (
    <div className="mb-page mb-laptop">
      <Header title={ws.desktop?.name ?? 'Laptop'} />
      <DeviceCard desktopId={ws.desktop?.id ?? 'host'} desktopName={ws.desktop?.name ?? 'Your computer'} onMirror={() => go('screen')} />
      {ws.desktop?.online ? <WindowsCard /> : null}
      {/* Sakhi's trust state, guest mode, rules and tasks — for a phone the
          desktop has allowed to manage security. */}
      {ws.desktop?.online ? <SecurityCard /> : null}
      <ActivityCard online={ws.connection === 'online'} full />
      <DevicePanel onUnpair={onUnpair} embedded />
    </div>
  );
}

/* ─── DEVICES ─────────────────────────────────────────────────────── */

function DevicePanel({ onUnpair, embedded = false }: { onUnpair: () => void; embedded?: boolean }) {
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
    <div className={embedded ? 'mb-devices-embed' : 'mb-page'}>
      {embedded ? <h2 className="mb-block-title">Paired devices</h2> : <Header title="Devices" />}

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
