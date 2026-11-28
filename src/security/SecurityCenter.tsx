import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock, FileClock, History, Lock, Mic, Play, Plus, RefreshCw, ScrollText, ShieldCheck, Sparkles, Unlock, UserRound, Users, X,
} from 'lucide-react';
import { answerPermission } from '../api';
import { PcmRecorder } from '../speech';
import { askPin } from './PinPrompt';
import {
  STATE_COPY, trustApi, TrustError, useTrust,
  type AutonomyView, type GuestScope, type Rule, type RuleSpec, type TrustStatus,
} from './trustApi';
import '../components/chat-extras/extras.css';
import './security.css';

/**
 * The Security panel: everything the owner controls about who Sakhi listens
 * to and what it may do alone.
 *
 * Opened from the Security agent on the Agents page, and shown in place in
 * Settings → Privacy & Security. Every control asks the backend to change
 * something and then shows what the backend says is now true — a switch here
 * is never the enforcement, and a control that widens what Sakhi may do asks
 * for the PIN (in Sakhi's own dialog) before it is sent.
 */

type Tab = 'overview' | 'voice' | 'guest' | 'rules' | 'away';

const when = (iso?: string | number | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};
const left = (until: number) => {
  const s = Math.max(0, Math.round((until - Date.now()) / 1000));
  return s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : s >= 90 ? `${Math.round(s / 60)} min` : `${s}s`;
};
const lines = (s: string) => s.split(/[\n;]+/).map((x) => x.trim()).filter(Boolean);

function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className="sec-switch" onClick={() => onChange(!on)} />;
}

/** Runs something, shows what went wrong in words, and refreshes. */
function useAct(refresh: () => Promise<void> | void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = useCallback(async (work: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await work(); }
    catch (e) { setError(e instanceof TrustError || e instanceof Error ? e.message : 'That did not work.'); }
    finally { setBusy(false); await refresh(); }
  }, [refresh]);
  return { busy, error, act, setError };
}

/* ─── OVERVIEW ──────────────────────────────────────────────────────── */

function Overview({ status, refresh, go, onOpenLogs, hidePin }: { status: TrustStatus; refresh: () => Promise<void>; go: (t: Tab) => void; onOpenLogs?: () => void; hidePin?: boolean }) {
  const { busy, error, act } = useAct(refresh);
  const copy = STATE_COPY[status.state];
  const ownerCards = (status.approvals ?? []).filter((a) => a.ownerAuth);

  return (
    <>
      <div className={`sec-card ${status.state === 'LOCKED' || status.state === 'AUTHENTICATION_REQUIRED' ? 'is-attention' : ''}`}>
        <h3><span className={`sec-chip is-${copy.tone}`}><i />{copy.label}</span></h3>
        <p>{copy.line}</p>
        {status.storage === 'unavailable' && <p className="sec-error">Sakhi cannot read its protected PIN storage. Nothing can be verified until it is restored.</p>}
        <div className="sec-actions">
          {!status.protection && !hidePin && <button type="button" className="sec-btn sec-btn--primary sec-btn--sm" onClick={() => go('voice')}><Lock size={13} /> Set up a PIN</button>}
          {status.protection && !status.locked && (
            <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" disabled={busy} onClick={() => act(() => trustApi.lock())}><Lock size={13} /> Lock Sakhi now</button>
          )}
          {status.locked && (
            <button type="button" className="sec-btn sec-btn--primary sec-btn--sm" disabled={busy} onClick={() => act(async () => {
              const proof = await askPin({ purpose: 'unlock', title: 'Unlock Sakhi', detail: 'Sakhi will take requests again.', confirmLabel: 'Unlock' });
              if (proof) await trustApi.unlock(proof);
            })}><Unlock size={13} /> Unlock</button>
          )}
          {status.ownerSession && (
            <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" disabled={busy} onClick={() => act(() => trustApi.endSession())}>
              End owner session ({left(status.ownerSession.expiresAt)} left)
            </button>
          )}
          {status.guest && <button type="button" className="sec-btn sec-btn--danger sec-btn--sm" disabled={busy} onClick={() => act(() => trustApi.endGuest())}>End guest session</button>}
          {onOpenLogs && <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" onClick={onOpenLogs}><ScrollText size={13} /> Security log</button>}
        </div>
        {error && <div className="sec-error" role="alert">{error}</div>}
      </div>

      {status.pending.length > 0 && (
        <div className="sec-card is-attention">
          <h3>Waiting for you</h3>
          <p>These were held before reaching any agent. Verifying runs exactly the one you choose; nothing else is approved by it.</p>
          <ul className="sec-list">
            {status.pending.map((p) => (
              <li key={p.id}>
                <span className="sec-row-title">“{p.preview}”</span>
                <span className="sec-row-sub">{p.via === 'voice' ? 'Spoken' : 'Typed'} · {p.message} · expires in {left(p.expiresAt)}</span>
                <div className="sec-actions">
                  <button type="button" className="sec-btn sec-btn--primary sec-btn--sm" disabled={busy} onClick={() => act(async () => {
                    const proof = await askPin({ purpose: `pending:${p.id}`, title: 'Verify it’s you', detail: 'Enter your PIN to run this request.', quote: p.preview, confirmLabel: 'Verify and run' });
                    if (proof) await trustApi.resumePending(p.id, proof);
                  })}><ShieldCheck size={13} /> Verify and run</button>
                  <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" disabled={busy} onClick={() => act(() => trustApi.cancelPending(p.id))}>Dismiss</button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {ownerCards.length > 0 && (
        <div className="sec-card is-attention">
          <h3>Needs your PIN</h3>
          <p>Asked for by a guest or by voice. Only you can approve these.</p>
          <ul className="sec-list">
            {ownerCards.map((a) => (
              <li key={a.id}>
                <span className="sec-row-title">{a.reason}</span>
                <span className="sec-row-sub">{a.tool} · {a.risk} risk · expires in {left(a.expiresAt)}</span>
                <div className="sec-actions">
                  <button type="button" className="sec-btn sec-btn--primary sec-btn--sm" disabled={busy} onClick={() => act(async () => {
                    const proof = await askPin({ purpose: `approval:${a.id}`, title: 'Approve as the owner', detail: 'This approves this one action, once.', quote: a.reason, confirmLabel: 'Approve' });
                    if (proof) { const r = await answerPermission(a.id, true, false, { via: 'click', proof }); if (!r.ok) throw new Error(r.error ?? 'It could not be approved.'); }
                  })}>Approve with PIN</button>
                  <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" disabled={busy} onClick={() => act(() => answerPermission(a.id, false))}>Deny</button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="sec-card">
        <h3>How a request is checked</h3>
        <dl className="sec-facts">
          <dt>1 · Who is asking</dt><dd>Typed here, spoken, from a paired phone, or a scheduled task — settled by Security before any agent starts.</dd>
          <dt>2 · Which agent</dt><dd>The request is handed to one agent, carrying who it is for. An agent cannot change that.</dd>
          <dt>3 · Every action</dt><dd>Each tool call is put to the Secure Tool Gateway: allowed, asks you first, or refused. A PIN, a matched voice or an approved rule never skips this.</dd>
          <dt>4 · On the record</dt><dd>Every decision is written to the security log on this computer.</dd>
        </dl>
      </div>
    </>
  );
}

/* ─── VOICE & PIN ───────────────────────────────────────────────────── */

function PinCard({ status, refresh }: { status: TrustStatus; refresh: () => Promise<void> }) {
  const { busy, error, act, setError } = useAct(refresh);
  const [mode, setMode] = useState<null | 'set' | 'change' | 'reset' | 'remove'>(null);
  const [recovery, setRecovery] = useState<string | null>(null);
  /* Uncontrolled on purpose: what is typed lives in the fields until it is
     sent, and is wiped from them as it is — never in component state. */
  const next = useRef<HTMLInputElement>(null);
  const again = useRef<HTMLInputElement>(null);
  const current = useRef<HTMLInputElement>(null);
  const take = (r: React.RefObject<HTMLInputElement>) => { const v = r.current?.value ?? ''; if (r.current) r.current.value = ''; return v; };

  const submit = () => act(async () => {
    const cur = take(current), a = take(next), b = take(again);
    if (mode === 'remove') { await trustApi.removePin(cur); setMode(null); return; }
    if (a !== b) throw new Error('Those two do not match.');
    const out = await trustApi.setPin(a, mode === 'change' ? { currentPin: cur } : mode === 'reset' ? { recoveryCode: cur } : {});
    setMode(null);
    if (out.recoveryCode) setRecovery(out.recoveryCode);
  });

  return (
    <div className="sec-card">
      <h3><Lock size={15} /> Your PIN {status.pin.configured && <span className="sec-state is-active">Set</span>}</h3>
      <p>
        Six or more digits, or a passcode of eight or more characters. Sakhi keeps a salted hash of it, sealed by Windows for your
        account — never the PIN itself — and never sends it to an AI model. It unlocks Sakhi, starts Guest Voice Mode, approves rules,
        and is what Sakhi asks for when a voice does not match.
      </p>

      {recovery && (
        <>
          <div className="sec-label">Recovery code — shown once</div>
          <div className="sec-recovery">{recovery}</div>
          <p>Write this down somewhere that is not this computer. It is the only way to reset a forgotten PIN, and it will not be shown again.</p>
          <div className="sec-actions"><button type="button" className="sec-btn sec-btn--primary sec-btn--sm" onClick={() => setRecovery(null)}>I’ve saved it</button></div>
        </>
      )}

      {!mode && !recovery && (
        <div className="sec-actions">
          {!status.pin.configured && status.storage !== 'unavailable' && <button type="button" className="sec-btn sec-btn--primary sec-btn--sm" onClick={() => setMode('set')}>Set a PIN</button>}
          {status.pin.configured && <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" onClick={() => setMode('change')}>Change</button>}
          {status.protection && status.pin.hasRecovery && <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" onClick={() => setMode('reset')}>Forgot it — use recovery code</button>}
          {status.pin.configured && <button type="button" className="sec-btn sec-btn--danger sec-btn--sm" onClick={() => setMode('remove')}>Remove</button>}
        </div>
      )}

      {mode && (
        <form className="sec-form" onSubmit={(e) => { e.preventDefault(); void submit(); }} autoComplete="off">
          {mode !== 'set' && (
            <label className={mode === 'remove' ? 'is-wide' : ''}>
              <span className="sec-label">{mode === 'reset' ? 'Recovery code' : 'Current PIN'}</span>
              <input ref={current} className="sec-field" type={mode === 'reset' ? 'text' : 'password'} autoComplete="off" spellCheck={false} data-1p-ignore />
            </label>
          )}
          {mode !== 'remove' && (
            <>
              <label><span className="sec-label">New PIN</span><input ref={next} className="sec-field" type="password" autoComplete="new-password" data-1p-ignore /></label>
              <label><span className="sec-label">Again</span><input ref={again} className="sec-field" type="password" autoComplete="new-password" data-1p-ignore /></label>
            </>
          )}
          <div className="sec-actions is-wide" style={{ gridColumn: '1 / -1' }}>
            <button type="submit" className={`sec-btn sec-btn--sm ${mode === 'remove' ? 'sec-btn--danger' : 'sec-btn--primary'}`} disabled={busy}>
              {mode === 'remove' ? 'Remove PIN' : 'Save'}
            </button>
            <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" onClick={() => { take(current); take(next); take(again); setMode(null); setError(null); }}>Cancel</button>
            {mode === 'remove' && <span className="sec-note">This also switches Owner-only voice off and deletes the voice profile.</span>}
          </div>
        </form>
      )}
      {error && <div className="sec-error" role="alert">{error}</div>}
    </div>
  );
}

function VoiceCard({ status, refresh }: { status: TrustStatus; refresh: () => Promise<void> }) {
  const { busy, error, act, setError } = useAct(refresh);
  const [enroll, setEnroll] = useState<null | { id: string; sentences: string[]; done: number; needed: number }>(null);
  const [recording, setRecording] = useState(false);
  const rec = useRef<PcmRecorder | null>(null);
  const v = status.voice;

  useEffect(() => () => { rec.current?.stop(); rec.current = null; }, []);

  const proofIfNeeded = async (purpose: string, title: string, detail: string) =>
    status.protection ? askPin({ purpose, title, detail }) : Promise.resolve('');

  const toggle = (enabled: boolean) => act(async () => {
    let proof: string | undefined;
    if (!enabled) {
      proof = (await askPin({ purpose: 'settings', title: 'Turn off Owner-only voice', detail: 'Sakhi will stop checking who is speaking.', confirmLabel: 'Turn off' })) ?? undefined;
      if (!proof) return;
    }
    await trustApi.setVoiceOnly(enabled, proof);
  });

  const begin = () => act(async () => {
    const proof = await proofIfNeeded('voice.enroll', 'Enroll your voice', 'Only you can enroll the owner voice.');
    if (proof === null) return;
    const out = await trustApi.beginEnroll(proof || undefined);
    setEnroll({ id: out.enrollmentId, sentences: out.sentences, done: 0, needed: out.needed });
  });

  const record = async () => {
    setError(null);
    try { const r = new PcmRecorder(); await r.start(); rec.current = r; setRecording(true); }
    catch { setError('The microphone could not be opened.'); }
  };

  const stop = () => act(async () => {
    const pcm = rec.current?.stop();
    rec.current = null;
    setRecording(false);
    if (!enroll || !pcm) return;
    const out = await trustApi.addSample(enroll.id, pcm);      // sent, turned into a vector, and dropped — never stored
    if (out.accepted >= out.needed) { await trustApi.finishEnroll(enroll.id); setEnroll(null); }
    else setEnroll({ ...enroll, done: out.accepted });
  });

  return (
    <>
      <div className="sec-card">
        <div className="sec-row">
          <div className="sec-grow">
            <h3><UserRound size={15} /> Owner-only voice {status.ownerOnlyVoice && <span className="sec-state is-active">On</span>}</h3>
            <p>
              Off by default. When you turn it on, a spoken request has to match your enrolled voice or fall inside a PIN session — otherwise
              Sakhi asks for your PIN before doing anything. Typing is not affected.
            </p>
          </div>
          <Switch label="Owner-only voice" on={status.ownerOnlyVoice} disabled={busy || (!status.protection && !status.ownerOnlyVoice)} onChange={toggle} />
        </div>
        {!status.protection && <p className="sec-note">Set a PIN first — it is what Sakhi falls back to when a voice does not match.</p>}
        {status.ownerOnlyVoice && !v.enrolled && <p className="sec-note">No voice is enrolled yet, so every spoken request will ask for your PIN (once per {status.ownerSessionMinutes}-minute session). Enroll below to skip that.</p>}
        <p className="sec-note">
          A voice match is a convenience, not proof: a good recording or a cloned voice can fool it. So a matched voice never approves a
          high-risk action, never changes a security setting, and sending something out still stops for a confirmation.
        </p>
      </div>

      <div className="sec-card">
        <h3><Mic size={15} /> Your voice profile {v.enrolled && <span className="sec-state is-active">Enrolled</span>}</h3>
        <p>
          You read three sentences; a model on this computer turns them into one voice profile. Only that profile is kept, sealed by
          Windows — the recordings are dropped, nothing is sent to any service, and nobody else’s voice is ever identified or stored.
        </p>
        {v.storage === 'unavailable' && <p className="sec-error">The stored profile cannot be read. Delete it and enroll again.</p>}

        {!v.available ? (
          <>
            <p className="sec-note">{v.unavailableReason ?? 'Voice matching is not available.'} It is a 28 MB download from the sherpa-onnx project and runs offline afterwards.</p>
            <div className="sec-actions">
              <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" disabled={busy} onClick={() => act(() => trustApi.installVoiceModel())}>
                {busy ? 'Downloading…' : 'Download the voice-matching model'}
              </button>
            </div>
          </>
        ) : enroll ? (
          <>
            <div className="sec-meter" aria-label={`${enroll.done} of ${enroll.needed} recorded`}>
              {Array.from({ length: enroll.needed }, (_, i) => <i key={i} className={i < enroll.done ? 'is-on' : ''} />)}
            </div>
            <div className="sec-label">Read this aloud ({enroll.done + 1} of {enroll.needed})</div>
            <div className="sec-recovery" style={{ fontFamily: 'inherit', letterSpacing: 0, fontSize: 15, userSelect: 'none' }}>{enroll.sentences[enroll.done % enroll.sentences.length]}</div>
            <div className="sec-actions">
              {!recording
                ? <button type="button" className="sec-btn sec-btn--primary sec-btn--sm" disabled={busy} onClick={() => void record()}><Mic size={13} /> Start recording</button>
                : <button type="button" className="sec-btn sec-btn--primary sec-btn--sm" disabled={busy} onClick={stop}>Done reading</button>}
              <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" onClick={() => { rec.current?.stop(); rec.current = null; setRecording(false); setEnroll(null); void trustApi.cancelEnroll().catch(() => {}); }}>Cancel</button>
              {recording && <span className="sec-ok">Listening…</span>}
            </div>
          </>
        ) : (
          <div className="sec-actions">
            <button type="button" className="sec-btn sec-btn--primary sec-btn--sm" disabled={busy || !status.protection} onClick={begin}>{v.enrolled ? 'Enroll again' : 'Enroll my voice'}</button>
            {v.enrolled && (
              <button type="button" className="sec-btn sec-btn--danger sec-btn--sm" disabled={busy} onClick={() => act(async () => {
                const proof = await proofIfNeeded('voice.delete', 'Delete your voice profile', 'Sakhi will no longer recognise your voice.');
                if (proof !== null) await trustApi.deleteVoice(proof || undefined);
              })}>Delete profile</button>
            )}
            {v.enrolled && <span className="sec-note">Enrolled {when(v.enrolledAt)} · model {v.model}</span>}
          </div>
        )}
        {error && <div className="sec-error" role="alert">{error}</div>}
      </div>
    </>
  );
}

/* ─── GUEST VOICE MODE ──────────────────────────────────────────────── */

const TOOL_LABEL: Record<string, string> = {
  research: 'Web search', browser: 'Browser', media: 'Music & volume', files: 'Find files', filesystem: 'Read files',
  create_file: 'Make documents', image: 'Make images', desktop: 'Open apps', clipboard: 'Clipboard',
};

function Guest({ status, refresh }: { status: TrustStatus; refresh: () => Promise<void> }) {
  const { busy, error, act } = useAct(refresh);
  const [minutes, setMinutes] = useState(30);
  const [tools, setTools] = useState<string[]>([]);
  const [roots, setRoots] = useState('');
  const [apps, setApps] = useState('');
  const [scope, setScope] = useState({ allowWrites: false, autoLowRisk: true, memory: false, schedule: false, external: 'deny' as GuestScope['external'] });
  const g = status.guest;
  const ready = status.protection && status.ownerOnlyVoice;
  const needsFolders = tools.includes('files') || tools.includes('filesystem');

  const start = () => act(async () => {
    const proof = await askPin({
      purpose: 'guest.start', title: 'Start Guest Voice Mode', confirmLabel: 'Start',
      detail: `For ${minutes} minutes, a voice that is not yours may ask Sakhi for what you chose here — and nothing else.`,
    });
    if (!proof) return;
    await trustApi.startGuest(proof, minutes, { ...scope, tools, roots: needsFolders ? lines(roots) : [], apps: tools.includes('desktop') ? lines(apps) : [] });
  });

  if (g) {
    return (
      <div className="sec-card is-attention">
        <h3><Users size={15} /> Guest Voice Mode is on <span className="sec-state is-active">{left(g.expiresAt)} left</span></h3>
        <p>Started by {g.startedBy} at {when(g.startedAt)}. A voice that is not yours is answered as a guest, inside this scope. It ends by itself, when you lock Sakhi, and when Sakhi restarts.</p>
        <dl className="sec-facts">
          <dt>May use</dt><dd><div className="sec-tags">{g.scope.tools.length ? g.scope.tools.map((t) => <span key={t} className="sec-tag">{TOOL_LABEL[t] ?? t}</span>) : <span className="sec-tag">Conversation only</span>}</div></dd>
          {g.scope.roots.length > 0 && <><dt>Folders</dt><dd><div className="sec-tags">{g.scope.roots.map((r) => <span key={r} className="sec-tag sec-tag--code">{r}</span>)}</div></dd></>}
          <dt>Changing files</dt><dd>{g.scope.allowWrites ? 'Allowed, and each change needs your PIN' : 'No — read-only'}</dd>
          <dt>Sending things out</dt><dd>{g.scope.external === 'confirm' ? 'Only with your PIN' : 'No'}</dd>
          <dt>Your memory</dt><dd>{g.scope.memory ? 'Visible' : 'Hidden'}</dd>
          <dt>Never</dt><dd>Terminal, connected apps, security settings, your past chats, deleting or overwriting anything.</dd>
        </dl>
        <div className="sec-actions">
          <button type="button" className="sec-btn sec-btn--danger sec-btn--sm" disabled={busy} onClick={() => act(() => trustApi.endGuest())}>End guest session now</button>
        </div>
        {error && <div className="sec-error" role="alert">{error}</div>}
      </div>
    );
  }

  return (
    <div className="sec-card">
      <h3><Users size={15} /> Guest Voice Mode</h3>
      <p>
        Let someone else talk to Sakhi for a while without their voice having to match yours. They get only what you tick here; every
        action is still checked, and anything that changes or sends something waits for your PIN. Starting it takes your PIN — it cannot be
        switched on by asking Sakhi.
      </p>
      {!ready && <p className="sec-note">Needs a PIN and Owner-only voice (the Voice &amp; PIN tab). Until Sakhi is checking voices, there is nobody for a guest to be different from.</p>}

      <div className="sec-label">A guest may use</div>
      <div className="sec-tags">
        {(status.guestOffer ?? Object.keys(TOOL_LABEL)).map((t) => (
          <button key={t} type="button" className="sec-tag sec-pick" aria-pressed={tools.includes(t)} onClick={() => setTools((cur) => cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t])}>
            {TOOL_LABEL[t] ?? t}
          </button>
        ))}
      </div>
      <span className="sec-note">{tools.length ? 'Nothing outside these.' : 'Nothing ticked: Sakhi can talk with them and that is all — the narrowest setting.'}</span>

      <div className="sec-form">
        <label>
          <span className="sec-label">For how long</span>
          <select className="sec-field" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
            {[15, 30, 60, 120, 240].map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? 's' : ''}`}</option>)}
          </select>
        </label>
        <label>
          <span className="sec-label">Sending things out</span>
          <select className="sec-field" value={scope.external} onChange={(e) => setScope({ ...scope, external: e.target.value as GuestScope['external'] })}>
            <option value="deny">Never</option>
            <option value="confirm">Only with my PIN, each time</option>
          </select>
        </label>
        {needsFolders && (
          <label className="is-wide">
            <span className="sec-label">Folders a guest may see (one per line)</span>
            <textarea className="sec-field" rows={2} value={roots} onChange={(e) => setRoots(e.target.value)} placeholder="C:\Users\you\Documents\Shared" spellCheck={false} />
          </label>
        )}
        {tools.includes('desktop') && (
          <label className="is-wide">
            <span className="sec-label">Apps a guest may open (one per line)</span>
            <textarea className="sec-field" rows={2} value={apps} onChange={(e) => setApps(e.target.value)} placeholder="Spotify" spellCheck={false} />
          </label>
        )}
      </div>

      {([
        ['autoLowRisk', 'Run reading and opening without asking me', 'Off: even a web search waits for your PIN.'],
        ['allowWrites', 'May change files in the shared folders', 'Each change still needs your PIN.'],
        ['memory', 'May see what Sakhi remembers about me', 'Off: your memory and past chats stay hidden.'],
        ['schedule', 'May schedule things for later', 'Off: “do this tomorrow” is refused.'],
      ] as const).map(([key, title, sub]) => (
        <div className="sec-row" key={key}>
          <div className="sec-grow"><div className="sec-row-title">{title}</div><div className="sec-row-sub">{sub}</div></div>
          <Switch label={title} on={scope[key]} onChange={(v) => setScope({ ...scope, [key]: v })} />
        </div>
      ))}

      <div className="sec-actions">
        <button type="button" className="sec-btn sec-btn--primary" disabled={busy || !ready} onClick={start}><Lock size={14} /> Start with PIN</button>
      </div>
      {error && <div className="sec-error" role="alert">{error}</div>}
    </div>
  );
}

/* ─── RULES ─────────────────────────────────────────────────────────── */

const STATE_CLASS: Record<string, string> = { ACTIVE: 'is-active', SUGGESTED: 'is-wait', PENDING_APPROVAL: 'is-wait', FAILED: 'is-stop', REVOKED: 'is-stop', REJECTED: 'is-stop' };
const stateName = (s: string) => s.replace('_', ' ').toLowerCase();
const triggerText = (t: RuleSpec['trigger']) => (t.type === 'schedule' ? `${t.repeat === 'weekly' ? 'Every week' : 'Every day'} at ${t.time}` : 'When you run it');

function RuleEditor({ initial, onSave, onCancel, busy }: { initial?: RuleSpec; onSave: (s: Partial<RuleSpec>) => void; onCancel: () => void; busy: boolean }) {
  const [name, setName] = useState(initial?.name ?? '');
  const [objective, setObjective] = useState(initial?.objective ?? '');
  const [kind, setKind] = useState<RuleSpec['kind']>(initial?.kind ?? 'workflow');
  const [operations, setOperations] = useState((initial?.operations ?? []).join(', '));
  const [paths, setPaths] = useState((initial?.paths ?? []).join('\n'));
  const [hosts, setHosts] = useState(initial?.hosts === '*' ? '*' : (initial?.hosts ?? []).join(', '));
  const [time, setTime] = useState(initial?.trigger.type === 'schedule' ? initial.trigger.time : '');
  const [confirm, setConfirm] = useState<RuleSpec['confirm']>(initial?.confirm ?? 'writes');
  const [risk, setRisk] = useState<RuleSpec['maxRisk']>(initial?.maxRisk ?? 'low');
  const [maxActions, setMaxActions] = useState(initial?.limits.maxActions ?? 20);

  const save = () => onSave(kind === 'preference' ? { name, objective, kind } : {
    name, objective, kind,
    operations: operations.split(/[,\n]+/).map((x) => x.trim()).filter(Boolean),
    paths: lines(paths),
    hosts: hosts.trim() === '*' ? '*' : hosts.split(/[,\n\s]+/).map((x) => x.trim()).filter(Boolean),
    trigger: time ? { type: 'schedule', time, repeat: initial?.trigger.type === 'schedule' ? initial.trigger.repeat : 'daily' } : { type: 'manual' },
    confirm, maxRisk: risk,
    limits: { maxActions, maxMinutes: initial?.limits.maxMinutes ?? 10, maxRetries: initial?.limits.maxRetries ?? 0 },
  });

  return (
    <form className="sec-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <label><span className="sec-label">Name</span><input className="sec-field" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></label>
      <label>
        <span className="sec-label">Kind</span>
        <select className="sec-field" value={kind} onChange={(e) => setKind(e.target.value as RuleSpec['kind'])} disabled={Boolean(initial)}>
          <option value="workflow">Task Sakhi can do alone</option>
          <option value="preference">Preference (words only, no access)</option>
        </select>
      </label>
      <label className="is-wide">
        <span className="sec-label">{kind === 'preference' ? 'The preference' : 'What it should do'}</span>
        <textarea className="sec-field" rows={2} value={objective} onChange={(e) => setObjective(e.target.value)} maxLength={600} />
      </label>
      {kind === 'workflow' && (
        <>
          <label className="is-wide">
            <span className="sec-label">Operations it may use (tool.operation, comma separated)</span>
            <input className="sec-field" value={operations} onChange={(e) => setOperations(e.target.value)} placeholder="research.search, create_file.create" spellCheck={false} />
          </label>
          <label className="is-wide">
            <span className="sec-label">Folders it may touch (one per line)</span>
            <textarea className="sec-field" rows={2} value={paths} onChange={(e) => setPaths(e.target.value)} spellCheck={false} />
          </label>
          <label><span className="sec-label">Sites (comma separated, or * for any)</span><input className="sec-field" value={hosts} onChange={(e) => setHosts(e.target.value)} spellCheck={false} /></label>
          <label><span className="sec-label">Runs daily at (blank = only when I run it)</span><input className="sec-field" type="time" value={time} onChange={(e) => setTime(e.target.value)} /></label>
          <label>
            <span className="sec-label">Before changing or sending</span>
            <select className="sec-field" value={confirm} onChange={(e) => setConfirm(e.target.value as RuleSpec['confirm'])}>
              <option value="always">Always wait for me</option>
              <option value="writes">Wait for me (reading runs)</option>
              <option value="never">Run without me</option>
            </select>
          </label>
          <label>
            <span className="sec-label">Risk limit</span>
            <select className="sec-field" value={risk} onChange={(e) => setRisk(e.target.value as RuleSpec['maxRisk'])}>
              <option value="low">Low only</option>
              <option value="medium">Up to medium</option>
            </select>
          </label>
          <label><span className="sec-label">Most actions per run</span><input className="sec-field" type="number" min={1} max={60} value={maxActions} onChange={(e) => setMaxActions(Number(e.target.value) || 1)} /></label>
        </>
      )}
      <div className="sec-actions" style={{ gridColumn: '1 / -1' }}>
        <button type="submit" className="sec-btn sec-btn--primary sec-btn--sm" disabled={busy || name.trim().length < 3 || objective.trim().length < 5}>{initial ? 'Save as a new version' : 'Create (waits for approval)'}</button>
        <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" onClick={onCancel}>Cancel</button>
        <span className="sec-note">Deleting, overwriting and system changes can never be part of a rule.</span>
      </div>
    </form>
  );
}

function RuleCard({ rule, protectedByPin, act, busy }: { rule: Rule; protectedByPin: boolean; act: (w: () => Promise<unknown>) => Promise<void>; busy: boolean }) {
  const [open, setOpen] = useState<null | 'edit' | 'history'>(null);
  const approved = rule.versions.find((v) => v.version === rule.approvedVersion);
  const pending = rule.versions.find((v) => v.version === rule.pendingVersion);
  const shown = pending ?? approved ?? rule.versions[rule.versions.length - 1];
  const spec = shown.spec;
  const live = rule.state === 'ACTIVE' || rule.state === 'SUSPENDED' || rule.state === 'FAILED' || rule.state === 'EXPIRED';

  const proof = async (verb: string, version: number, title: string, detail: string) =>
    protectedByPin ? askPin({ purpose: `rule:${rule.id}:${verb}:${version}`, title, detail, quote: spec.name, confirmLabel: title.split(' ')[0] }) : Promise.resolve('');

  return (
    <li>
      <div className="sec-row">
        <div className="sec-grow">
          <div className="sec-row-title">{spec.name}</div>
          <div className="sec-row-sub">{spec.kind === 'preference' ? 'Preference — changes how answers are written; grants no access' : triggerText(spec.trigger)}</div>
        </div>
        <span className={`sec-state ${STATE_CLASS[rule.state] ?? ''}`}>{stateName(rule.state)}</span>
      </div>

      {rule.reason && <p className="sec-row-sub"><Sparkles size={11} style={{ verticalAlign: -1 }} /> {rule.reason}</p>}

      {pending && approved && (
        <div className="sec-card is-attention" style={{ padding: 12 }}>
          <div className="sec-row-title">Version {pending.version} is waiting — version {approved.version} stays in force until you decide</div>
          <div className="sec-tags">{pending.expands.map((e) => <span key={e} className="sec-tag sec-tag--new">{e}</span>)}</div>
        </div>
      )}

      <dl className="sec-facts">
        <dt>Does</dt><dd>{spec.objective}</dd>
        {spec.kind === 'workflow' && (
          <>
            <dt>May use</dt><dd><div className="sec-tags">{spec.operations.length ? spec.operations.map((o) => <span key={o} className="sec-tag sec-tag--code">{o}</span>) : '—'}</div></dd>
            <dt>Folders</dt><dd>{spec.paths.length ? <div className="sec-tags">{spec.paths.map((p) => <span key={p} className="sec-tag sec-tag--code">{p}</span>)}</div> : 'None'}</dd>
            <dt>Sites</dt><dd>{spec.hosts === '*' ? 'Any public site' : spec.hosts.length ? spec.hosts.join(', ') : 'None'}</dd>
            <dt>Limits</dt><dd>{spec.limits.maxActions} actions · {spec.limits.maxMinutes} min · {spec.maxRisk} risk · {spec.limits.maxRetries ? `${spec.limits.maxRetries} retry` : 'no retries'}</dd>
            <dt>Asks you</dt><dd>{spec.confirm === 'never' ? 'No — runs within the limits above' : spec.confirm === 'always' ? 'Before every action' : 'Before changing or sending anything'}</dd>
            <dt>Touches</dt><dd>{rule.data}</dd>
            <dt>Never</dt><dd><div className="sec-tags">{rule.prohibited.map((p) => <span key={p} className="sec-tag sec-tag--no">{p}</span>)}</div></dd>
            {spec.expiresAt && <><dt>Review by</dt><dd>{new Date(spec.expiresAt).toLocaleDateString()}</dd></>}
            {rule.stats.runs > 0 && <><dt>Runs</dt><dd>{rule.stats.succeeded} of {rule.stats.runs} finished{rule.stats.lastResult ? ` · last: ${rule.stats.lastResult}` : ''}</dd></>}
          </>
        )}
        <dt>Version</dt><dd>{shown.version} · by {shown.author.label}{shown.approval ? ` · approved by ${shown.approval.by} (${shown.approval.method}) ${when(shown.approval.at)}` : ' · not approved'}</dd>
      </dl>

      <div className="sec-actions">
        {pending && (
          <>
            <button type="button" className="sec-btn sec-btn--primary sec-btn--sm" disabled={busy} onClick={() => act(async () => {
              const p = await proof('approve', pending.version, 'Approve this rule', 'Sakhi may do exactly this, within these limits. Every action is still checked.');
              if (p !== null) await trustApi.approveRule(rule.id, pending.version, p || undefined);
            })}><ShieldCheck size={13} /> Approve{protectedByPin ? ' with PIN' : ''}</button>
            <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" disabled={busy} onClick={() => act(() => trustApi.rejectRule(rule.id))}>Reject</button>
          </>
        )}
        {rule.state === 'ACTIVE' && spec.kind === 'workflow' && !pending && (
          <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" disabled={busy} onClick={() => act(() => trustApi.runRule(rule.id))}><Play size={13} /> Run now</button>
        )}
        {rule.state === 'ACTIVE' && <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" disabled={busy} onClick={() => act(() => trustApi.suspendRule(rule.id))}>Suspend</button>}
        {(rule.state === 'SUSPENDED' || rule.state === 'FAILED') && (
          <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" disabled={busy} onClick={() => act(async () => {
            const p = await proof('resume', 0, 'Resume this rule', 'It will run again within its approved limits.');
            if (p !== null) await trustApi.resumeRule(rule.id, p || undefined);
          })}>Resume</button>
        )}
        {rule.state !== 'REVOKED' && rule.state !== 'REJECTED' && (
          <>
            <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" onClick={() => setOpen(open === 'edit' ? null : 'edit')}>Edit</button>
            <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" onClick={() => setOpen(open === 'history' ? null : 'history')}><History size={13} /> Versions</button>
            {live && <button type="button" className="sec-btn sec-btn--danger sec-btn--sm" disabled={busy} onClick={() => { if (window.confirm(`Revoke "${spec.name}"? It cannot run again.`)) void act(() => trustApi.revokeRule(rule.id)); }}>Revoke</button>}
          </>
        )}
      </div>

      {open === 'edit' && (
        <RuleEditor initial={spec} busy={busy} onCancel={() => setOpen(null)} onSave={(s) => act(async () => { await trustApi.editRule(rule.id, s); setOpen(null); })} />
      )}

      {open === 'history' && (
        <ul className="sec-list">
          {[...rule.versions].reverse().map((v) => (
            <li key={v.version}>
              <div className="sec-row">
                <div className="sec-grow">
                  <div className="sec-row-title">Version {v.version}{v.version === rule.approvedVersion ? ' · in force' : v.version === rule.pendingVersion ? ' · waiting' : ''}</div>
                  <div className="sec-row-sub">{v.change} · {v.author.label} · {when(v.createdAt)}{v.approval ? ` · approved by ${v.approval.by}` : ''}</div>
                </div>
                {v.approval && v.version !== rule.approvedVersion && (
                  <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" disabled={busy} onClick={() => act(async () => {
                    const p = await proof('rollback', v.version, 'Restore this version', `Version ${v.version} goes back in force.`);
                    if (p !== null) await trustApi.rollbackRule(rule.id, v.version, p || undefined);
                  })}>Restore</button>
                )}
              </div>
            </li>
          ))}
          {rule.history.slice(-6).reverse().map((h, i) => <li key={`h${i}`}><span className="sec-row-sub">{when(h.at)} · {h.event} · {h.by}{h.detail ? ` · ${h.detail}` : ''}</span></li>)}
        </ul>
      )}
    </li>
  );
}

function Rules({ status }: { status: TrustStatus }) {
  const [data, setData] = useState<{ available: boolean; rules: Rule[]; observations: number } | null>(null);
  const [creating, setCreating] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const load = useCallback(async () => { try { setData(await trustApi.rules()); } catch { /* shown by act */ } }, []);
  const { busy, error, act } = useAct(load);
  useEffect(() => { void load(); }, [load]);

  const rules = data?.rules ?? [];
  const waiting = rules.filter((r) => r.pendingVersion !== null && r.state !== 'REVOKED' && r.state !== 'REJECTED');
  const rest = rules.filter((r) => !waiting.includes(r));

  return (
    <>
      <div className="sec-card">
        <h3><Sparkles size={15} /> Learning Agent</h3>
        <p>
          Notices when you keep asking for the same thing and suggests a rule for it. It only sees your own requests and which actions were
          allowed and completed — never page text, file contents or passwords — and a suggestion does nothing until you approve it here.
          Learning can save you repeating yourself; it can never give Sakhi a permission.
        </p>
        <div className="sec-actions">
          <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" disabled={busy} onClick={() => act(async () => {
            const out = await trustApi.scanRules();
            setNote(out.suggested.length ? `${out.suggested.length} new suggestion${out.suggested.length > 1 ? 's' : ''}.` : out.skipped.length ? `Nothing to suggest. ${out.skipped[0].why}` : 'No repeated patterns yet.');
          })}><RefreshCw size={13} /> Look for patterns</button>
          <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" onClick={() => setCreating(!creating)}><Plus size={13} /> Write a rule</button>
          <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" disabled={busy || !data?.observations} onClick={() => act(() => trustApi.clearLearning())}>Forget what it observed ({data?.observations ?? 0})</button>
          {note && <span className="sec-ok">{note}</span>}
        </div>
        {data && !data.available && <p className="sec-error">The rules file cannot be read. No rule is in force until it is restored.</p>}
        {creating && <RuleEditor busy={busy} onCancel={() => setCreating(false)} onSave={(s) => act(async () => { await trustApi.createRule(s); setCreating(false); })} />}
        {error && <div className="sec-error" role="alert">{error}</div>}
      </div>

      {waiting.length > 0 && (
        <div className="sec-card is-attention">
          <h3>Waiting for your decision</h3>
          <ul className="sec-list">{waiting.map((r) => <RuleCard key={r.id} rule={r} protectedByPin={status.protection} act={act} busy={busy} />)}</ul>
        </div>
      )}

      <div className="sec-card">
        <h3>Your rules</h3>
        {rest.length ? <ul className="sec-list">{rest.map((r) => <RuleCard key={r.id} rule={r} protectedByPin={status.protection} act={act} busy={busy} />)}</ul>
          : <div className="sec-empty">No rules yet. When Sakhi notices a habit it will suggest one, or you can write your own.</div>}
      </div>
    </>
  );
}

/* ─── WHILE YOU'RE AWAY ─────────────────────────────────────────────── */

const JOB_CLASS: Record<string, string> = { done: 'is-active', needs_you: 'is-wait', failed: 'is-stop', missed: 'is-stop' };
const JOB_NAME: Record<string, string> = { scheduled: 'waiting', running: 'running', done: 'done', failed: 'did not finish', needs_you: 'needs you', missed: 'missed', cancelled: 'cancelled' };

function Away() {
  const [view, setView] = useState<AutonomyView | null>(null);
  const load = useCallback(async () => { try { setView(await trustApi.autonomy()); } catch { /* shown by act */ } }, []);
  const { busy, error, act } = useAct(load);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 10_000); return () => clearInterval(t); }, [load]);

  if (!view) return <div className="sec-empty">Loading…</div>;
  const needs = view.jobs.filter((j) => j.status === 'needs_you');
  /* Requiring rules narrows; not requiring them widens, and takes the PIN when one is set. */
  const choose = (requireRule: boolean) => act(async () => {
    let proof: string | undefined;
    if (!requireRule) {
      const protectedByPin = await trustApi.status().then((s) => s.protection).catch(() => false);
      if (protectedByPin) {
        proof = (await askPin({ purpose: 'settings', title: 'Run tasks without an approved rule', confirmLabel: 'Allow',
          detail: 'Tasks you scheduled yourself will run with nobody there, under the scheduled-task switches. High-risk actions are still refused.' })) ?? undefined;
        if (!proof) return;
      }
    }
    await trustApi.setRuleChoice(requireRule, proof);
  });

  return (
    <>
      <div className="sec-card">
        <h3><Clock size={15} /> Working while you’re away</h3>
        <p>
          A scheduled task runs with nobody to ask. So it may only do what was agreed beforehand, each action is checked as it happens,
          anything high-risk is refused, and anything that needs you stops and waits — it is never run later because time passed.
        </p>
        <div className="sec-row">
          <div className="sec-grow">
            <div className="sec-row-title">Only run tasks that have an approved rule</div>
            <div className="sec-row-sub">Off: tasks you scheduled yourself still run under the scheduled-task switches. On: a task with no approved rule behind it does not start.</div>
          </div>
          <Switch label="Only run tasks that have an approved rule" on={view.scheduled.requireRule} disabled={busy} onChange={choose} />
        </div>
        {view.scheduled.ruleChoice === 'unset' && (
          <div className="sec-card is-attention" style={{ padding: 12 }}>
            <div className="sec-row-title">Choose how your existing scheduled tasks should run</div>
            <p>
              You scheduled tasks before approved rules existed. Until you choose, a task with no rule behind it can read and open
              things but cannot click, type, change files or send anything — nothing has been deleted or cancelled.
            </p>
            <div className="sec-actions">
              <button type="button" className="sec-btn sec-btn--primary sec-btn--sm" disabled={busy} onClick={() => choose(true)}>Require an approved rule (recommended)</button>
              <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" disabled={busy} onClick={() => choose(false)}>Keep running my own tasks without one</button>
            </div>
          </div>
        )}
        {error && <div className="sec-error" role="alert">{error}</div>}
      </div>

      {needs.length > 0 && (
        <div className="sec-card is-attention">
          <h3>Stopped and waiting for you</h3>
          <ul className="sec-list">
            {needs.map((j) => (
              <li key={j.id}>
                <span className="sec-row-title">{j.title}</span>
                <span className="sec-row-sub">{j.waiting?.reason ?? j.result}</span>
                <div className="sec-actions">
                  <button type="button" className="sec-btn sec-btn--primary sec-btn--sm" disabled={busy} onClick={() => act(async () => { window.dispatchEvent(new Event('sakhi:turn-starting')); try { await trustApi.rerunJob(j.id); } catch (e) { window.dispatchEvent(new Event('sakhi:turn-aborted')); throw e; } })}>
                    <Play size={13} /> Run it now, with me here
                  </button>
                  <button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" disabled={busy} onClick={() => act(() => trustApi.cancelJob(j.id))}>Dismiss</button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="sec-card">
        <h3><FileClock size={15} /> Tasks</h3>
        {view.jobs.length ? (
          <ul className="sec-list">
            {view.jobs.map((j) => (
              <li key={j.id}>
                <div className="sec-row">
                  <div className="sec-grow">
                    <div className="sec-row-title">{j.title}</div>
                    <div className="sec-row-sub">
                      {j.status === 'scheduled' ? `Next run ${when(j.runAt)}` : `Ran ${when(j.finishedAt ?? j.startedAt ?? j.runAt)}`}
                      {j.repeat ? ` · ${j.repeat}` : ''}{j.ruleName ? ` · rule “${j.ruleName}” v${j.ruleVersion}` : j.ruleId ? '' : ' · scheduled by you, no rule'}
                    </div>
                  </div>
                  <span className={`sec-state ${JOB_CLASS[j.status] ?? ''}`}>{JOB_NAME[j.status] ?? j.status}</span>
                </div>
                {j.result && <span className="sec-row-sub">{j.result}</span>}
                {j.evidence && (
                  <div className="sec-tags">
                    <span className="sec-tag">{j.evidence.succeeded} of {j.evidence.allowed} actions completed</span>
                    {j.evidence.denied > 0 && <span className="sec-tag">{j.evidence.denied} refused</span>}
                    {j.evidence.effects > 0 && <span className="sec-tag">{j.evidence.effects} changed or sent something</span>}
                  </div>
                )}
                {j.status === 'scheduled' && <div className="sec-actions"><button type="button" className="sec-btn sec-btn--ghost sec-btn--sm" disabled={busy} onClick={() => act(() => trustApi.cancelJob(j.id))}>Cancel</button></div>}
              </li>
            ))}
          </ul>
        ) : <div className="sec-empty">Nothing is scheduled.</div>}
      </div>

      {view.decisions.length > 0 && (
        <div className="sec-card">
          <h3>What unattended runs were allowed and refused</h3>
          <ul className="sec-list">
            {view.decisions.slice(0, 12).map((d, i) => (
              <li key={i}>
                <div className="sec-row">
                  <span className="sec-grow sec-row-sub">{when(d.at)} · {d.tool}.{d.operation} — {d.message}</span>
                  <span className={`sec-state ${d.decision === 'ALLOW' ? 'is-active' : d.decision === 'DENY' ? 'is-stop' : 'is-wait'}`}>{d.decision === 'ALLOW' ? 'allowed' : d.decision === 'DENY' ? 'refused' : 'waiting'}</span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/* ─── THE PANEL ─────────────────────────────────────────────────────── */

/** `hidePin`: the PIN is managed by the panel above this one (Settings → Privacy & Security). */
export function SecurityPanel({ inline, onClose, onOpenLogs, initialTab = 'overview', hidePin }: { inline?: boolean; onClose?: () => void; onOpenLogs?: () => void; initialTab?: Tab; hidePin?: boolean }) {
  const { status, refresh, error } = useTrust();
  const [tab, setTab] = useState<Tab>(initialTab);
  const copy = STATE_COPY[status?.state ?? 'UNPROTECTED'];
  const attention = (status?.pending.length ?? 0) + (status?.approvals ?? []).filter((a) => a.ownerAuth).length;

  const tabs = useMemo(() => ([
    ['overview', 'Overview', ShieldCheck], ['voice', hidePin ? 'Voice' : 'Voice & PIN', Mic], ['guest', 'Guest', Users], ['rules', 'Rules', Sparkles], ['away', 'While you’re away', Clock],
  ] as const), [hidePin]);

  return (
    <div className={`sec-center sk-glass ${inline ? 'is-inline' : ''}`} role={inline ? undefined : 'dialog'} aria-modal={inline ? undefined : true} aria-label="Security">
      <header className="sec-head">
        <span className="sec-head-orb" aria-hidden="true"><ShieldCheck size={22} /></span>
        <div className="sec-head-text">
          <h2>Security</h2>
          <p>{status ? copy.line : error ?? 'Loading…'}</p>
        </div>
        {status && <span className={`sec-chip is-${copy.tone}`}><i />{copy.label}</span>}
        {onClose && <button type="button" className="sec-x" onClick={onClose} aria-label="Close"><X size={16} /></button>}
      </header>

      <nav className="sec-tabs" role="tablist" aria-label="Security sections">
        {tabs.map(([id, label, Icon]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={`sec-tab ${tab === id ? 'is-on' : ''}`} onClick={() => setTab(id)}>
            <Icon size={13} /> {label}{id === 'overview' && attention > 0 ? <em>{attention}</em> : null}
          </button>
        ))}
      </nav>

      <div className="sec-body">
        {!status ? <div className="sec-empty">{error ?? 'Loading…'}</div>
          : tab === 'overview' ? <Overview status={status} refresh={refresh} go={setTab} onOpenLogs={onOpenLogs} hidePin={hidePin} />
          : tab === 'voice' ? <>{!hidePin && <PinCard status={status} refresh={refresh} />}<VoiceCard status={status} refresh={refresh} /></>
          : tab === 'guest' ? <Guest status={status} refresh={refresh} />
          : tab === 'rules' ? <Rules status={status} />
          : <Away />}
      </div>
    </div>
  );
}

/** The panel as a dialog over the app. */
export function SecurityCenter({ onClose, onOpenLogs, initialTab }: { onClose: () => void; onOpenLogs?: () => void; initialTab?: Tab }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.sec-pin')) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="sec-scrim" style={{ zIndex: 300 }} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <SecurityPanel onClose={onClose} onOpenLogs={onOpenLogs} initialTab={initialTab} />
    </div>
  );
}
