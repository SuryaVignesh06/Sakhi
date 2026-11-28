import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Activity, ArrowUp, Camera, ChevronLeft, ClipboardList, Eye, EyeOff, Laptop, Lock, MonitorUp, Mic, PauseCircle,
  ScanText, Shield, ShieldOff, ExternalLink, Video, X, Plus, AudioWaveform,
} from 'lucide-react';
import { apiUrl } from '../api';
import { connect } from '../connect/api';
import './WidgetLauncher.css';

/**
 * What a single click on the island opens: ask Sakhi right there, one-tap
 * everyday Windows jobs, and the switches people reach for — away mode (the
 * eye), security, screen monitoring — without opening the app.
 *
 * Quick actions are said to Sakhi in words, exactly as if typed, so each one
 * goes through the same planner and gateway as anything else.
 */

export interface AwayInfo {
  away: {
    active: boolean; until: string | null; lid: boolean; approve: boolean;
    apps: { process: string; app: string }[]; answered: number; last: string | null;
  };
  pinConfigured: boolean;
  security: { idleLock: boolean; autopilot: boolean };
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(apiUrl(path), body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error((j as { error?: string }).error ?? `Request failed (${r.status})`) as Error & { code?: string };
    e.code = (j as { code?: string }).code;
    throw e;
  }
  return j as T;
}

/** A PIN turned into a one-use proof for changing protection settings. */
async function settingsProof(pin: string): Promise<string> {
  const r = await call<{ proof: string }>('/api/trust/auth/verify', { purpose: 'settings', pin });
  return r.proof;
}

/** Away mode and security state, kept fresh while the island is up. */
export function useAway(): { info: AwayInfo | null; refresh: () => void } {
  const [info, setInfo] = useState<AwayInfo | null>(null);
  const refresh = useCallback(() => { void call<AwayInfo>('/api/trust/away').then(setInfo).catch(() => {}); }, []);
  useEffect(() => {
    refresh();
    const t = window.setInterval(refresh, 15_000);
    return () => window.clearInterval(t);
  }, [refresh]);
  return { info, refresh };
}

export function timeLeft(until: string | null): string {
  if (!until) return 'until you stop it';
  const m = Math.max(0, Math.round((Date.parse(until) - Date.now()) / 60_000));
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min left` : `${m} min left`;
}

/**
 * The tiles run without any model: each is one built-in action, done
 * directly — the screenshot and the recording by the desktop shell itself,
 * the rest as Sakhi actions through the gateway, like a tap on the phone.
 * Only "Read screen" looks at the picture, with a model that can see.
 */
type Quick = { id: string; label: string; Icon: typeof Camera; run: () => Promise<string> };

async function runAction(action: string, params: Record<string, unknown> = {}): Promise<string> {
  let { action: a } = await connect.runAction(action, params, { confirmed: true });
  const until = Date.now() + 60_000;
  while (!['completed', 'failed', 'cancelled'].includes(a.state) && Date.now() < until) {
    if (a.state === 'waiting_for_permission') return 'Waiting for your OK — answer it on the island or in Sakhi.';
    if (a.state === 'waiting_for_input') return a.prompt?.question ?? 'Sakhi needs an answer — open Sakhi.';
    await new Promise((r) => setTimeout(r, 350));
    a = (await connect.action(a.id)).action;
  }
  if (a.state === 'failed') throw new Error(a.error ?? 'That did not work.');
  if (a.state === 'cancelled') return 'Cancelled.';
  const r = a.result ?? {};
  const data = (r as { data?: Record<string, unknown> }).data;
  if (action === 'clipboard.read') {
    const text = typeof data?.text === 'string' ? data.text : '';
    return text ? `On your clipboard: “${text.length > 400 ? `${text.slice(0, 400)}…` : text}”` : 'The clipboard is empty, or holds something that is not text.';
  }
  return String((r as { summary?: string }).summary ?? a.statusText ?? 'Done.');
}

function quickActions(api: any): Quick[] {
  return [
    { id: 'read', label: 'Read screen', Icon: ScanText, run: () => runAction('system.readScreen') },
    { id: 'shot', label: 'Screenshot', Icon: Camera, run: async () => {
      const r = await api?.screenshot?.();
      if (!r?.ok) throw new Error(r?.error ?? 'Screenshots need the Sakhi desktop app.');
      return 'Screenshot saved to Pictures › Screenshots and copied to the clipboard.';
    } },
    { id: 'record', label: 'Record screen', Icon: Video, run: async () => {
      const r = await api?.toggleRecording?.();
      if (!r?.ok) throw new Error(r?.error ?? 'Recording needs the Sakhi desktop app.');
      return r.recording ? 'Recording your screen. Tap again (or the red dot) to stop.' : 'Stopping — the video is being saved to Videos › Sakhi Recordings.';
    } },
    { id: 'clip', label: 'Clipboard', Icon: ClipboardList, run: () => runAction('clipboard.read') },
    { id: 'health', label: 'Laptop health', Icon: Laptop, run: () => runAction('system.info') },
    { id: 'desk', label: 'Show desktop', Icon: MonitorUp, run: () => runAction('input.shortcut', { keys: 'win+d' }) },
    { id: 'media', label: 'Play / pause', Icon: PauseCircle, run: () => runAction('media.session', { op: 'toggle' }) },
    { id: 'lock', label: 'Lock PC', Icon: Lock, run: () => runAction('power.lock') },
  ];
}

/** Whether the screen is being recorded, kept in step with the shell. */
export function useRecording(): { recording: boolean; startedAt: number | null } {
  const api = (window as any).sakhi;
  const [s, setS] = useState<{ recording: boolean; startedAt: number | null }>({ recording: false, startedAt: null });
  useEffect(() => {
    void api?.recordingState?.().then((x: typeof s) => x && setS(x)).catch(() => {});
    return api?.onRecordingState?.((x: typeof s) => setS({ recording: x.recording, startedAt: x.startedAt }));
  }, [api]);
  return s;
}

function PinRow({ why, onProof, onCancel }: { why: string; onProof: (proof: string) => Promise<void>; onCancel: () => void }) {
  const [pin, setPin] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!pin) return;
    setBusy(true); setErr('');
    try { await onProof(await settingsProof(pin)); }
    catch (x) { setErr((x as Error).message); setPin(''); }
    setBusy(false);
  };
  return (
    <form className="wl-pin" onSubmit={submit}>
      <p className="wl-pin-why">{why}</p>
      <div className="wl-pin-row">
        <input ref={ref} type="password" inputMode="text" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value)}
          placeholder="Your Sakhi PIN" aria-label="Your Sakhi PIN" className="wl-pin-input" />
        <button type="button" className="wl-btn" onClick={onCancel}>Cancel</button>
        <button type="submit" className="wl-btn is-primary" disabled={!pin || busy}>{busy ? 'Checking…' : 'Confirm'}</button>
      </div>
      {err ? <p className="wl-error" role="alert">{err}</p> : null}
    </form>
  );
}

/* ─── The click menu ─────────────────────────────────────────────────── */

export function LauncherMenu({ onAsk, onVoice, onAway, onOpenApp, info, refresh, monitor }: {
  onAsk: (text: string) => void;
  onVoice: () => void;
  onAway: () => void;
  onOpenApp: () => void;
  info: AwayInfo | null;
  refresh: () => void;
  monitor: { on: boolean; busy: boolean; toggle: () => void };
}) {
  const api = (window as any).sakhi;
  const quick = quickActions(api);
  const rec = useRecording();
  const [result, setResult] = useState<{ label: string; text: string; busy: boolean; error?: boolean } | null>(null);
  const tap = async (q: Quick) => {
    setResult({ label: q.label, text: 'Working…', busy: true });
    try { setResult({ label: q.label, text: await q.run(), busy: false }); }
    catch (e) { setResult({ label: q.label, text: (e as Error).message, busy: false, error: true }); }
  };
  const [draft, setDraft] = useState('');
  const [askPin, setAskPin] = useState(false);
  const [err, setErr] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { window.setTimeout(() => input.current?.focus(), 60); }, []);

  const secureOn = info?.security.idleLock ?? true;
  const setSecurity = async (on: boolean, proof?: string) => {
    setErr('');
    try {
      await call('/api/trust/protection', { patch: { idle: { enabled: on } }, ...(proof ? { proof } : {}) });
      setAskPin(false);
      refresh();
    } catch (e) {
      if ((e as { code?: string }).code === 'OWNER_AUTH_REQUIRED') setAskPin(true);
      else setErr((e as Error).message);
    }
  };

  const send = (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    onAsk(text);
  };

  return (
    <div className="wl">
      <div className="di-ask-wrapper">
        <form className="di-ask di-ask-liquid-pill wl-ask" onSubmit={send}>
          <button type="button" className="di-pill-btn di-pill-plus" onClick={() => void api?.toggleApp?.()} aria-label="Add or open app" title="Open Sakhi">
            <Plus size={16} strokeWidth={2.4} />
          </button>
          <input ref={input} className="di-input" value={draft} onChange={(e) => setDraft(e.target.value)}
            placeholder="Ask AI or tell it what to do…" aria-label="Ask AI" />
          <button type="button" className="di-pill-btn di-pill-mic" onClick={onVoice} aria-label="Talk instead" title="Talk instead">
            <Mic size={17} strokeWidth={2} />
          </button>
          <button type="button" className="di-pill-btn di-pill-wave" onClick={onVoice} aria-label="Voice wave" title="Audio waveform">
            <AudioWaveform size={17} strokeWidth={2} />
          </button>
          {draft.trim() && (
            <button type="submit" className="di-send" aria-label="Send">
              <ArrowUp size={15} strokeWidth={2.4} />
            </button>
          )}
        </form>
        <button type="button" className="di-pill-close-circle" onClick={() => onAsk('')} aria-label="Close" title="Close">
          <X size={15} strokeWidth={2.2} />
        </button>
      </div>

      <div className="wl-grid" role="list" aria-label="Quick actions">
        {quick.map((q) => {
          const live = q.id === 'record' && rec.recording;
          return (
            <button key={q.id} type="button" role="listitem" className={`wl-tile ${live ? 'is-recording' : ''}`}
              disabled={result?.busy} onClick={() => void tap(q)}>
              {live ? <span className="wl-rec-dot" aria-hidden="true" /> : <q.Icon size={17} strokeWidth={1.7} />}
              <span>{live ? 'Stop recording' : q.label}</span>
            </button>
          );
        })}
      </div>
      {result ? (
        <div className={`wl-result ${result.error ? 'is-error' : ''}`} role="status">
          <span className="wl-result-label">{result.label}</span>
          <p className={result.busy ? 'is-busy' : ''}>{result.text}</p>
          {!result.busy ? <button type="button" className="wl-result-x" onClick={() => setResult(null)} aria-label="Dismiss"><X size={13} /></button> : null}
        </div>
      ) : null}

      {askPin ? (
        <PinRow why="Turning security off lets Sakhi keep working while you're away, without locking. Enter your PIN."
          onProof={(proof) => setSecurity(false, proof)} onCancel={() => setAskPin(false)} />
      ) : (
        <div className="wl-switches">
          <button type="button" className={`wl-switch ${info?.away.active ? 'is-on' : ''}`} onClick={onAway}
            title="Keep the laptop working while you're away">
            {info?.away.active ? <Eye size={15} /> : <EyeOff size={15} />}
            <span>{info?.away.active ? `Away · ${timeLeft(info.away.until).replace(' left', '')}` : 'Away mode'}</span>
          </button>
          <button type="button" className={`wl-switch ${secureOn ? 'is-on' : 'is-warn'}`} onClick={() => void setSecurity(!secureOn)}
            title={secureOn ? 'Security is on: Sakhi locks itself when you step away' : 'Security is off: Sakhi stays unlocked when you step away'}>
            {secureOn ? <Shield size={15} /> : <ShieldOff size={15} />}<span>{secureOn ? 'Security on' : 'Security off'}</span>
          </button>
          <button type="button" className={`wl-switch ${monitor.on ? 'is-on' : ''}`} disabled={monitor.busy} onClick={monitor.toggle}
            title="Watch the app in front and answer its routine prompts (when allowed)">
            <Activity size={15} /><span>{monitor.on ? 'Watching the screen' : 'Watch the screen'}</span>
          </button>
          <button type="button" className="wl-switch" onClick={onOpenApp} title="Open the Sakhi app">
            <ExternalLink size={15} /><span>Open Sakhi</span>
          </button>
        </div>
      )}
      {err ? <p className="wl-error" role="alert">{err}</p> : null}
    </div>
  );
}

/* ─── The eye: away mode ─────────────────────────────────────────────── */

const DURATIONS: { label: string; minutes: number | null }[] = [
  { label: '30 min', minutes: 30 }, { label: '1 hour', minutes: 60 }, { label: '2 hours', minutes: 120 },
  { label: '4 hours', minutes: 240 }, { label: 'Until I stop', minutes: null },
];

interface RunningApp { process: string; app: string; title: string; pid: number; path: string | null; icon?: string | null }

export function AwayPanel({ info, refresh, onBack }: { info: AwayInfo | null; refresh: () => void; onBack: () => void }) {
  const api = (window as any).sakhi;
  const [apps, setApps] = useState<RunningApp[] | null>(null);
  const [minutes, setMinutes] = useState<number | null>(120);
  const [lid, setLid] = useState(true);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [askPin, setAskPin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const away = info?.away;

  useEffect(() => {
    if (away?.active) return;
    let alive = true;
    void call<{ apps: RunningApp[] }>('/api/trust/away/apps').then(async ({ apps: list }) => {
      if (!alive) return;
      setApps(list);
      const withIcons = await Promise.all(list.map(async (a) => ({ ...a, icon: a.path && api?.appIcon ? await api.appIcon(a.path).catch(() => null) : null })));
      if (alive) setApps(withIcons);
    }).catch(() => { if (alive) setApps([]); });
    return () => { alive = false; };
  }, [away?.active, api]);

  const start = async (proof?: string) => {
    setBusy(true); setErr('');
    const chosen = (apps ?? []).filter((a) => picked.has(a.process)).map((a) => ({ process: a.process, app: a.app }));
    try {
      await call('/api/trust/away/start', { minutes, lid, approve: chosen.length > 0, apps: chosen, ...(proof ? { proof } : {}) });
      setAskPin(false);
      refresh();
    } catch (e) {
      if ((e as { code?: string }).code === 'OWNER_AUTH_REQUIRED') setAskPin(true);
      else setErr((e as Error).message);
    }
    setBusy(false);
  };
  const stop = async () => {
    setBusy(true);
    try { await call('/api/trust/away/stop', {}); refresh(); } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  };

  return (
    <div className="wl wl-away">
      <header className="wl-head">
        <button type="button" className="wl-back" onClick={onBack} aria-label="Back"><ChevronLeft size={16} /></button>
        <span>Keep the laptop working while you're away</span>
        {away?.active ? <span className="wl-live">On · {timeLeft(away.until)}</span> : null}
      </header>

      {away?.active ? (
        <div className="wl-active">
          <p className="wl-line">
            Your laptop stays awake{away.lid ? ', even with the lid closed' : ''}.
            {away.approve ? ` Sakhi answers routine prompts in ${away.apps.map((a) => a.app).join(', ')}; anything risky waits for you and goes to your phone.` : ''}
          </p>
          <p className="wl-sub">{away.answered} prompt{away.answered === 1 ? '' : 's'} answered{away.last ? ` · ${away.last}` : ''}</p>
          <button type="button" className="wl-btn is-primary wl-wide" disabled={busy} onClick={() => void stop()}>Stop away mode</button>
        </div>
      ) : askPin ? (
        <PinRow why="Letting Sakhi answer prompts while you're away changes your security settings. Enter your PIN — everything is put back when away mode ends."
          onProof={(proof) => start(proof)} onCancel={() => setAskPin(false)} />
      ) : (
        <>
          <div className="wl-chips" role="radiogroup" aria-label="How long">
            {DURATIONS.map((d) => (
              <button key={d.label} type="button" role="radio" aria-checked={minutes === d.minutes}
                className={`wl-chip ${minutes === d.minutes ? 'is-on' : ''}`} onClick={() => setMinutes(d.minutes)}>{d.label}</button>
            ))}
          </div>
          <label className="wl-toggle">
            <input type="checkbox" checked={lid} onChange={(e) => setLid(e.target.checked)} />
            <span>Keep running when I close the lid</span>
          </label>
          <p className="wl-label">Keep these going — Sakhi answers their routine “Run / Allow” prompts:</p>
          <ul className="wl-apps">
            {apps === null ? <li className="wl-sub">Looking at what's open…</li>
              : apps.length === 0 ? <li className="wl-sub">No app windows are open.</li>
              : apps.map((a) => (
                <li key={a.process}>
                  <label className={`wl-app ${picked.has(a.process) ? 'is-on' : ''}`} title={a.title}>
                    <input type="checkbox" checked={picked.has(a.process)} onChange={(e) => setPicked((cur) => {
                      const next = new Set(cur);
                      if (e.target.checked) next.add(a.process); else next.delete(a.process);
                      return next;
                    })} />
                    {a.icon ? <img src={a.icon} alt="" className="wl-app-icon" /> : <span className="wl-app-icon is-blank">{a.app.slice(0, 1)}</span>}
                    <span className="wl-app-name">{a.app}</span>
                    <span className="wl-app-title">{a.title}</span>
                  </label>
                </li>
              ))}
          </ul>
          <button type="button" className="wl-btn is-primary wl-wide" disabled={busy} onClick={() => void start()}>
            {busy ? 'Starting…' : `Start${minutes ? ` for ${DURATIONS.find((d) => d.minutes === minutes)?.label}` : ''}`}
          </button>
        </>
      )}
      {err ? <p className="wl-error" role="alert">{err}</p> : null}
    </div>
  );
}
