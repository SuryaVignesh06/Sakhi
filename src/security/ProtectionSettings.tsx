import React, { useCallback, useEffect, useRef, useState } from 'react';
import { KeyRound, Lock, ShieldCheck, Bot, BellRing, Plus, X, Check, Copy } from 'lucide-react';
import { apiUrl } from '../api';
import { askPin } from './PinPrompt';
import { trustApi, useTrust } from './trustApi';
import './ProtectionSettings.css';

/**
 * The top of Privacy & Security: the four things most people set once.
 *
 *   Owner PIN         set it, change it, lock now, recover with the code
 *   When I'm away     idle protection: timeout, Screen Guard or Windows lock, media
 *   Autonomy          answering other apps' approval dialogs, standing approvals
 *   Alerts            the administrator's number, SMS provider, test, access grants
 *
 * Every change that widens what can happen asks for the PIN (the backend
 * enforces it; this page only asks when told to). Voice, guest mode, rules
 * and the gateway's own controls are under "Advanced security".
 */

type UI = {
  Card: React.FC<{ title?: string; note?: string; children: React.ReactNode }>;
  Row: React.FC<{ label: string; desc?: string; side?: boolean; children?: React.ReactNode }>;
  Switch: React.FC<{ on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }>;
};
interface Standing { id: string; name: string; operation: string; apps: string[]; command?: string; expiresAt: string; active: boolean; revokedAt?: string | null }
interface View {
  protection: {
    idle: { enabled: boolean; minutes: number; mode: 'guard' | 'strict' };
    media: { pauseOnLock: boolean };
    autopilot: { enabled: boolean };
    admin: { verified: boolean; provider: 'none' | 'twilio' | 'webhook'; alerts: boolean; allowTemporaryGrant: boolean; grantMinutes: number };
  };
  admin: { provider: string; credentials: boolean; phone: string | null; verified: boolean; configured: boolean; lastResult: string | null; lastError: string | null; lastSuccessAt: number | null };
  standing: Standing[];
  idleOptions: number[];
}

async function call<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<{ ok: boolean; status: number; json: T & { error?: string; code?: string } }> {
  try {
    const r = await fetch(apiUrl(path), { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    return { ok: r.ok, status: r.status, json: await r.json().catch(() => ({})) };
  } catch {
    return { ok: false, status: 0, json: { error: 'Sakhi is not answering.' } as T & { error?: string } };
  }
}

/** Sends; if the backend says this needs the owner, asks for the PIN once and sends again with the proof. */
async function withOwner<T>(method: string, path: string, body: Record<string, unknown>, why: string) {
  let r = await call<T>(method, path, body);
  if (r.status === 401 && r.json.code === 'OWNER_AUTH_REQUIRED') {
    const proof = await askPin({ purpose: 'settings', title: 'Confirm with your PIN', detail: why, confirmLabel: 'Confirm' });
    if (!proof) return { ...r, cancelled: true };
    r = await call<T>(method, path, { ...body, proof });
  }
  return { ...r, cancelled: false };
}

const OPS: [string, string][] = [
  ['desktop.screen.approve.command', 'Run a command'], ['desktop.screen.approve.install', 'Install something'],
  ['desktop.screen.approve.trust', 'Trust a file or folder'], ['desktop.screen.approve.access', 'Grant access'],
  ['desktop.screen.approve.destroy', 'Delete or overwrite'], ['desktop.screen.approve.send', 'Send or publish'],
];
const minutesLabel = (m: number) => (m === 0 ? 'Never' : m === 60 ? '1 hour' : `${m} min`);

export default function ProtectionSettings({ ui }: { ui: UI }) {
  const { Card, Row, Switch } = ui;
  const { status: trust, refresh: refreshTrust } = useTrust();
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pinForm, setPinForm] = useState<null | 'set' | 'change' | 'recover' | 'remove'>(null);
  /* Uncontrolled, like the PIN card it replaces here: what is typed stays in
     the field until it is sent and is wiped as it is — never in React state. */
  const curRef = useRef<HTMLInputElement>(null);
  const nextRef = useRef<HTMLInputElement>(null);
  const againRef = useRef<HTMLInputElement>(null);
  const take = (r: React.RefObject<HTMLInputElement>) => { const v = r.current?.value ?? ''; if (r.current) r.current.value = ''; return v; };
  const [recovery, setRecovery] = useState<string | null>(null);
  const [adminOpen, setAdminOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ operation: OPS[0][0], app: 'Antigravity', command: 'npm install', days: 30 });
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [creds, setCreds] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const r = await call<View>('GET', '/api/trust/protection');
    if (r.ok) { setView(r.json); setError(null); } else setError(r.json.error ?? 'Protection settings are unavailable.');
  }, []);
  useEffect(() => { void load(); }, [load]);

  const pinSet = Boolean(trust?.pin?.configured);
  const locked = Boolean(trust?.locked);
  const p = view?.protection;

  const patch = async (change: Record<string, unknown>, why = 'This change widens what can happen.') => {
    setNote(null);
    const r = await withOwner('POST', '/api/trust/protection', { patch: change }, why);
    if (r.cancelled) return;
    if (!r.ok) setError(r.json.error ?? 'That could not be saved.'); else setError(null);
    await load();
  };

  const closePin = () => { take(curRef); take(nextRef); take(againRef); setPinForm(null); };
  const submitPin = async (e: React.FormEvent) => {
    e.preventDefault();
    const current = take(curRef), next = take(nextRef), again = take(againRef);
    setError(null); setNote(null);
    try {
      if (pinForm === 'remove') {
        await trustApi.removePin(current);
        setPinForm(null);
        setNote('PIN removed. Idle protection and alerts are off until a new one is set.');
      } else {
        if (next !== again) throw new Error('The two PINs do not match.');
        const out = await trustApi.setPin(next, pinForm === 'change' ? { currentPin: current } : pinForm === 'recover' ? { recoveryCode: current } : {});
        setPinForm(null);
        if (out.recoveryCode) setRecovery(out.recoveryCode);
        else setNote('PIN saved.');
      }
    } catch (err) { setError(err instanceof Error ? err.message : 'That did not work.'); }
    await refreshTrust();
    await load();
  };

  const lockNow = async () => { try { await trustApi.lock(); } catch (err) { setError((err as Error).message); } await refreshTrust(); };

  const addStanding = async () => {
    const spec = { operation: draft.operation, apps: [draft.app], command: draft.operation.endsWith('.command') ? draft.command : undefined, days: draft.days };
    const r = await withOwner('POST', '/api/trust/standing', { spec }, 'A standing approval lets Sakhi answer this kind of high-risk request by itself.');
    if (r.cancelled) return;
    if (!r.ok) { setError(r.json.error ?? 'That approval could not be saved.'); return; }
    setAdding(false); setError(null); await load();
  };
  const revoke = async (id: string) => { await call('POST', `/api/trust/standing/${id}/revoke`, {}); await load(); };

  const savePhone = async () => { await patch({ admin: { phone: phone.trim() } }, 'Changing who is alerted needs the PIN.'); setPhone(''); setCodeSent(false); };
  const sendCode = async () => {
    const r = await call('POST', '/api/trust/admin/verify/start', {});
    setCodeSent(r.ok);
    setNote(r.ok ? 'A code was sent to the number.' : null);
    if (!r.ok) setError(r.json.error ?? 'The code could not be sent.');
  };
  const confirmCode = async () => {
    const r = await call('POST', '/api/trust/admin/verify/confirm', { code });
    setCode('');
    if (!r.ok) { setError(r.json.error ?? 'That code is not right.'); return; }
    setCodeSent(false); setNote('Number confirmed.'); await load();
  };
  const saveCreds = async () => {
    const provider = p?.admin.provider;
    if (provider !== 'twilio' && provider !== 'webhook') return;
    const r = await withOwner('POST', '/api/trust/admin/credentials', { provider, values: creds }, 'Provider credentials are stored encrypted on this computer.');
    if (r.cancelled) return;
    setCreds({});
    if (!r.ok) setError(r.json.error ?? 'They could not be saved.'); else setNote('Credentials saved, encrypted.');
    await load();
  };
  const test = async () => {
    const r = await call<{ status?: string }>('POST', '/api/trust/admin/test', {});
    setNote(r.ok ? 'Test alert accepted by the provider. Check the phone.' : null);
    if (!r.ok) setError(r.json.error ?? 'The test alert was not sent.');
    await load();
  };

  return (
    <div className="ps">
      {(error || note) && <p className={`ps-banner ${error ? 'is-error' : ''}`} role={error ? 'alert' : 'status'}>{error ?? note}<button type="button" onClick={() => { setError(null); setNote(null); }} aria-label="Dismiss"><X size={13} /></button></p>}

      <Card title="Owner PIN" note="Unlocks Sakhi, approves risky actions and guards these settings. Sakhi keeps only a sealed hash of it, never the PIN.">
        <div className="ps-status">
          <span className={`ps-dot ${trust?.storage === 'unavailable' ? 'is-bad' : pinSet ? (locked ? 'is-warn' : 'is-on') : ''}`} />
          <div>
            <b>{trust?.storage === 'unavailable' ? 'PIN storage unreadable' : !pinSet ? 'No PIN yet' : locked ? 'Locked' : 'Protected'}</b>
            <span>{trust?.storage === 'unavailable' ? 'Sakhi stays locked until it is restored or reset with the recovery code.'
              : !pinSet ? 'Set one to lock Sakhi when you step away.'
              : trust?.pin?.hasRecovery ? `${trust.pin.kind === 'passcode' ? 'Passcode' : 'PIN'} set · recovery code on record` : `${trust?.pin?.kind === 'passcode' ? 'Passcode' : 'PIN'} set`}</span>
          </div>
          {!pinForm && !recovery && (
            <div className="ps-actions">
              {!pinSet && trust?.storage !== 'unavailable' && <button type="button" className="ps-btn is-primary" onClick={() => setPinForm('set')}><KeyRound size={14} /> Set PIN</button>}
              {trust?.storage === 'unavailable' && <button type="button" className="ps-btn is-primary" onClick={() => setPinForm('recover')}><KeyRound size={14} /> Use recovery code</button>}
              {pinSet && <button type="button" className="ps-btn is-primary" onClick={() => void lockNow()} disabled={locked}><Lock size={14} /> Lock now</button>}
              {pinSet && <button type="button" className="ps-btn" onClick={() => setPinForm('change')}>Change</button>}
            </div>
          )}
        </div>
        {pinForm && (
          <form className="ps-form" onSubmit={submitPin} autoComplete="off">
            {pinForm !== 'set' && <input ref={curRef} className="ps-input" type={pinForm === 'recover' ? 'text' : 'password'} autoComplete="off" spellCheck={false} data-1p-ignore
              placeholder={pinForm === 'recover' ? 'Recovery code' : 'Current PIN'} aria-label={pinForm === 'recover' ? 'Recovery code' : 'Current PIN'} autoFocus />}
            {pinForm !== 'remove' && <>
              <input ref={nextRef} className="ps-input" type="password" autoComplete="new-password" data-1p-ignore placeholder="New PIN · 6+ digits or an 8+ character passcode" aria-label="New PIN" autoFocus={pinForm === 'set'} />
              <input ref={againRef} className="ps-input" type="password" autoComplete="new-password" data-1p-ignore placeholder="Repeat it" aria-label="Repeat the new PIN" />
            </>}
            {pinForm === 'remove' && <p className="ps-hint">Removing the PIN turns off idle protection, Owner-only voice and the voice profile.</p>}
            <div className="ps-actions is-start">
              <button type="submit" className={`ps-btn ${pinForm === 'remove' ? 'is-danger' : 'is-primary'}`}>{pinForm === 'remove' ? 'Remove PIN' : <><Check size={14} /> Save</>}</button>
              <button type="button" className="ps-btn" onClick={closePin}>Cancel</button>
              {pinForm === 'change' && <button type="button" className="ps-link" onClick={() => setPinForm('recover')}>Forgot it?</button>}
              {pinForm === 'change' && <button type="button" className="ps-link is-danger" onClick={() => setPinForm('remove')}>Remove PIN</button>}
            </div>
          </form>
        )}
        {recovery && (
          <div className="ps-recovery" role="status">
            <b>Your recovery code</b>
            <code>{recovery}</code>
            <span>Write it down somewhere that is not this computer. It is shown once, and it is the only way back if you forget the PIN.</span>
            <div className="ps-actions is-start">
              <button type="button" className="ps-btn is-primary" onClick={() => setRecovery(null)}>I’ve saved it</button>
              <button type="button" className="ps-btn" onClick={() => void navigator.clipboard?.writeText(recovery).catch(() => {})}><Copy size={14} /> Copy</button>
            </div>
          </div>
        )}
      </Card>

      {p && (
        <Card title="When I’m away" note={pinSet ? undefined : 'Needs a PIN: a lock nobody can open is not protection.'}>
          <Row label="Lock after inactivity" desc="Counted from your last key press or mouse move. Sakhi’s own clicks do not count." side>
            <Switch label="Lock after inactivity" on={p.idle.enabled} disabled={!pinSet} onChange={(v) => void patch({ idle: { enabled: v } }, 'Turning idle protection off needs the PIN.')} />
          </Row>
          {p.idle.enabled && (
            <>
              <Row label="After" side>
                <select className="ps-select" value={p.idle.minutes} onChange={(e) => void patch({ idle: { minutes: Number(e.target.value) } }, 'A longer timeout needs the PIN.')}>
                  {(view?.idleOptions ?? [1, 2, 5, 10, 15, 30, 60, 0]).map((m) => <option key={m} value={m}>{minutesLabel(m)}</option>)}
                </select>
              </Row>
              <Row label="Protection" desc={p.idle.mode === 'strict'
                ? 'Windows locks itself. After you sign back in to Windows, Sakhi’s screen stays until its PIN is entered.'
                : 'Sakhi covers every screen with its own lock. Apps keep running. It is an app window, not the Windows secure lock.'} side>
                <div className="ps-seg" role="radiogroup" aria-label="Protection mode">
                  <button type="button" role="radio" aria-checked={p.idle.mode === 'guard'} className={p.idle.mode === 'guard' ? 'is-on' : ''} onClick={() => void patch({ idle: { mode: 'guard' } }, 'Leaving the Windows lock needs the PIN.')}>Screen Guard</button>
                  <button type="button" role="radio" aria-checked={p.idle.mode === 'strict'} className={p.idle.mode === 'strict' ? 'is-on' : ''} onClick={() => void patch({ idle: { mode: 'strict' } })}>Windows lock</button>
                </div>
              </Row>
              <Row label="Pause media when locking" desc="YouTube, Spotify and other players. Never resumed without you." side>
                <Switch label="Pause media when locking" on={p.media.pauseOnLock} onChange={(v) => void patch({ media: { pauseOnLock: v } })} />
              </Row>
            </>
          )}
        </Card>
      )}

      {p && (
        <Card title="Autonomy" note="Low risk goes ahead. Medium risk goes ahead in Autonomous mode. High risk waits for you, unless a standing approval below covers it exactly. Anything that would send credentials is refused.">
          <Row label="Answer approval requests in other apps" desc="When screen monitoring is on, Sakhi reads dialogs like “Run this command?” in your IDE and answers them by what the command does, not by the button’s name." side>
            <Switch label="Answer approval requests" on={p.autopilot.enabled} onChange={(v) => void patch({ autopilot: { enabled: v } }, 'Letting Sakhi act on dialogs by itself needs the PIN.')} />
          </Row>
          <div className="ps-list">
            <div className="ps-list-head"><b><ShieldCheck size={14} /> Standing approvals</b>{!adding && <button type="button" className="ps-btn" onClick={() => setAdding(true)}><Plus size={14} /> Add</button>}</div>
            {(view?.standing ?? []).filter((s) => s.active).length === 0 && !adding && <p className="ps-empty">None. High-risk requests always wait for you.</p>}
            {(view?.standing ?? []).filter((s) => s.active).map((s) => (
              <div className="ps-item" key={s.id}>
                <div><b>{OPS.find(([k]) => k === s.operation)?.[1] ?? s.operation}{s.command ? `: ${s.command}` : ''}</b><span>in {s.apps.join(', ')} · until {new Date(s.expiresAt).toLocaleDateString()}</span></div>
                <button type="button" className="ps-btn" onClick={() => void revoke(s.id)}>Revoke</button>
              </div>
            ))}
            {adding && (
              <div className="ps-form">
                <select className="ps-select" value={draft.operation} onChange={(e) => setDraft({ ...draft, operation: e.target.value })}>{OPS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                <input className="ps-input" placeholder="App, as Windows names it (e.g. Antigravity, Code)" value={draft.app} onChange={(e) => setDraft({ ...draft, app: e.target.value })} />
                {draft.operation.endsWith('.command') && <input className="ps-input" placeholder="The single command it covers, e.g. npm install" value={draft.command} onChange={(e) => setDraft({ ...draft, command: e.target.value })} />}
                <select className="ps-select" value={draft.days} onChange={(e) => setDraft({ ...draft, days: Number(e.target.value) })}>{[7, 30, 90].map((d) => <option key={d} value={d}>For {d} days</option>)}</select>
                <div className="ps-actions">
                  <button type="button" className="ps-btn" onClick={() => setAdding(false)}>Cancel</button>
                  <button type="button" className="ps-btn is-primary" onClick={() => void addStanding()}><Bot size={14} /> Approve with PIN</button>
                </div>
              </div>
            )}
          </div>
        </Card>
      )}

      {p && view && (
        <Card title="Administrator alerts" note="A text message on a wrong PIN, and when someone at the locked computer asks for access. A message is a notice, never a way in.">
          <div className="ps-status">
            <span className={`ps-dot ${view.admin.configured ? 'is-on' : ''}`} />
            <div>
              <b>{view.admin.configured ? `On · ${view.admin.phone}` : 'Not set up'}</b>
              <span>{view.admin.configured
                ? (view.admin.lastResult ? `Last alert ${view.admin.lastResult === 'accepted' ? 'accepted by the provider' : view.admin.lastResult === 'suppressed' ? 'folded into the next one' : 'not sent'}.` : 'No alert sent yet.')
                : !view.admin.phone ? 'Add the number that should be told.' : p.admin.provider === 'none' || !view.admin.credentials ? 'Choose how texts are sent.' : !view.admin.verified ? 'Confirm the number with the code it receives.' : 'Alerts are switched off.'}</span>
            </div>
            <div className="ps-actions">
              {view.admin.configured && <button type="button" className="ps-btn" onClick={() => void test()}><BellRing size={14} /> Test</button>}
              <button type="button" className={`ps-btn ${view.admin.configured ? '' : 'is-primary'}`} onClick={() => setAdminOpen((o) => !o)}>{adminOpen ? 'Done' : view.admin.configured ? 'Edit' : 'Set up'}</button>
            </div>
          </div>
          {adminOpen && (
            <div className="ps-setup">
              <label className="ps-field"><span>Administrator number{view.admin.phone ? ` · now ${view.admin.phone}${view.admin.verified ? ', confirmed' : ', not confirmed'}` : ''}</span>
                <div className="ps-inline">
                  <input className="ps-input" inputMode="tel" placeholder="+919876543210" value={phone} onChange={(e) => setPhone(e.target.value)} />
                  <button type="button" className="ps-btn" disabled={!phone.trim()} onClick={() => void savePhone()}>Save</button>
                </div>
              </label>
              <label className="ps-field"><span>Sent with</span>
                <div className="ps-inline">
                  <select className="ps-select" value={p.admin.provider} onChange={(e) => void patch({ admin: { provider: e.target.value } }, 'Changing how alerts are sent needs the PIN.')}>
                    <option value="none">Nothing yet</option><option value="twilio">Twilio</option><option value="webhook">My own webhook</option>
                  </select>
                  {view.admin.credentials && <span className="ps-hint">Credentials saved, encrypted</span>}
                </div>
              </label>
              {p.admin.provider !== 'none' && (
                <div className="ps-inline">
                  {p.admin.provider === 'twilio' ? <>
                    <input className="ps-input" autoComplete="off" placeholder="Account SID" value={creds.sid ?? ''} onChange={(e) => setCreds({ ...creds, sid: e.target.value })} />
                    <input className="ps-input" type="password" autoComplete="off" placeholder="Auth token" value={creds.token ?? ''} onChange={(e) => setCreds({ ...creds, token: e.target.value })} />
                    <input className="ps-input" autoComplete="off" placeholder="Sender number" value={creds.from ?? ''} onChange={(e) => setCreds({ ...creds, from: e.target.value })} />
                  </> : <>
                    <input className="ps-input" autoComplete="off" placeholder="https://… webhook address" value={creds.url ?? ''} onChange={(e) => setCreds({ ...creds, url: e.target.value })} />
                    <input className="ps-input" type="password" autoComplete="off" placeholder="Bearer token (optional)" value={creds.token ?? ''} onChange={(e) => setCreds({ ...creds, token: e.target.value })} />
                  </>}
                  <button type="button" className="ps-btn" disabled={!Object.values(creds).some(Boolean)} onClick={() => void saveCreds()}>{view.admin.credentials ? 'Replace' : 'Save'}</button>
                </div>
              )}
              {view.admin.phone && !view.admin.verified && view.admin.credentials && (
                <div className="ps-inline">
                  {codeSent ? <>
                    <input className="ps-input ps-code" inputMode="numeric" autoComplete="one-time-code" placeholder="Code" value={code} onChange={(e) => setCode(e.target.value)} />
                    <button type="button" className="ps-btn is-primary" disabled={!code.trim()} onClick={() => void confirmCode()}>Confirm number</button>
                  </> : <button type="button" className="ps-btn is-primary" onClick={() => void sendCode()}>Text a confirmation code</button>}
                </div>
              )}
              <Row label="Alert on a wrong PIN" side>
                <Switch label="Alert on a wrong PIN" on={p.admin.alerts} onChange={(v) => void patch({ admin: { alerts: v } }, 'Turning alerts off needs the PIN.')} />
              </Row>
              <Row label="Let a paired phone open Sakhi" desc={`For when you forget the PIN: ask from the lock screen, approve on your phone, and Sakhi opens for ${p.admin.grantMinutes} minutes, then locks again. No PIN is asked on the phone. Off: your phone is only told.`} side>
                <Switch label="Let a paired phone open Sakhi" on={p.admin.allowTemporaryGrant} onChange={(v) => void patch({ admin: { allowTemporaryGrant: v } }, 'Letting a phone open Sakhi without the PIN needs the PIN.')} />
              </Row>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
