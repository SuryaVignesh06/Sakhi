import { useCallback, useEffect, useRef, useState } from 'react';
import { Lock, ShieldAlert, Send, Play, ArrowRight } from 'lucide-react';
import { apiUrl } from '../api';
import logoUrl from '../logo.png';
import './LockScreen.css';

/**
 * Sakhi's lock screen: one window per display, opened by the desktop shell
 * while the backend says Sakhi is locked (electron/main.cjs).
 *
 * The backend decides everything. This page sends the PIN to the backend,
 * which checks it against the protected hash, counts the attempt and alerts
 * the administrator on a wrong one; nothing here can unlock by itself. The
 * background is a screenshot taken a few pixels wide — unreadable by
 * construction — and blurred on top; without one the surface is solid.
 */

interface Guard {
  locked: boolean; pinConfigured: boolean; retryAfterMs: number;
  admin: { configured: boolean; lastResult: string | null; lastAttemptAt: number | null; allowTemporaryGrant: boolean };
  pausedMedia: { app: string }[];
}
type Mode = 'pin' | 'request' | 'requested' | 'unlocked';

async function call<T>(method: string, path: string, body?: unknown): Promise<{ ok: boolean; status: number; json: T & { error?: string; reason?: string; retryAfterMs?: number } }> {
  try {
    const r = await fetch(apiUrl(path), { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
    return { ok: r.ok, status: r.status, json: await r.json().catch(() => ({})) };
  } catch {
    return { ok: false, status: 0, json: {} as T & { error?: string } };
  }
}

export default function LockScreen() {
  const params = new URLSearchParams(window.location.search);
  const primary = params.has('primary');
  const api = (window as unknown as { sakhi?: { lockBackground?: () => Promise<string | null>; lockCheck?: () => Promise<void> } }).sakhi;
  const [bg, setBg] = useState<string | null>(null);
  const [guard, setGuard] = useState<Guard | null>(null);
  const [mode, setMode] = useState<Mode>('pin');
  const [busy, setBusy] = useState(false);
  /* Its own flag: a PIN check still running must not swallow an access request. */
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const [waitUntil, setWaitUntil] = useState(0);
  const [reason, setReason] = useState('');
  const [request, setRequest] = useState<{ id: string; status: string; sms: string; phones: number } | null>(null);
  const [, tick] = useState(0);
  const pin = useRef<HTMLInputElement>(null);
  const attemptAt = useRef(0);

  useEffect(() => { void api?.lockBackground?.().then((b) => setBg(b ?? null)).catch(() => setBg(null)); }, []);

  const refresh = useCallback(async () => {
    const r = await call<Guard>('GET', '/api/trust/guard');
    if (r.ok) setGuard(r.json);
  }, []);
  useEffect(() => { void refresh(); const t = setInterval(refresh, 2000); return () => clearInterval(t); }, [refresh]);
  useEffect(() => { if (waitUntil <= Date.now()) return; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [waitUntil]);
  useEffect(() => { if (primary && (mode === 'pin' || mode === 'requested')) setTimeout(() => pin.current?.focus(), 80); }, [primary, mode]);

  /* The administrator alert for the last wrong PIN, said only as it actually went. */
  const alertLine = (() => {
    const a = guard?.admin;
    if (!a || !attemptAt.current) return null;
    if (!a.configured) return 'Administrator alerts are not set up on this computer.';
    if (!a.lastAttemptAt || a.lastAttemptAt < attemptAt.current - 1000) return 'Alerting the administrator…';
    if (a.lastResult === 'accepted') return 'The administrator has been alerted.';
    if (a.lastResult === 'suppressed') return 'The administrator was alerted recently; this attempt is included in the next alert.';
    return 'The administrator alert could not be sent.';
  })();

  const unlockWith = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = pin.current?.value ?? '';
    if (pin.current) pin.current.value = '';
    if (!value || busy) return;
    setBusy(true); setNote(null);
    const v = await call<{ proof?: string }>('POST', '/api/trust/auth/verify', { pin: value, purpose: 'unlock' });
    if (!v.ok || !v.json.proof) {
      attemptAt.current = Date.now();
      if (v.status === 429) { setWaitUntil(Date.now() + (v.json.retryAfterMs ?? 30_000)); setNote({ tone: 'error', text: 'Too many attempts. Wait before trying again.' }); }
      else if (v.status === 0) setNote({ tone: 'error', text: 'Sakhi is not answering. The screen stays locked.' });
      else if (v.status === 503) setNote({ tone: 'error', text: 'Sakhi cannot verify the PIN right now. Use your recovery code in Settings, or ask the administrator.' });
      else setNote({ tone: 'error', text: 'That PIN is not correct.' });
      setBusy(false);
      void refresh();
      return;
    }
    const u = await call('POST', '/api/trust/unlock', { proof: v.json.proof });
    setBusy(false);
    if (!u.ok) { setNote({ tone: 'error', text: 'Sakhi could not be unlocked. Try again.' }); return; }
    const g = await call<Guard>('GET', '/api/trust/guard');
    if (g.ok && g.json.pausedMedia.length) { setGuard(g.json); setMode('unlocked'); return; }
    void api?.lockCheck?.();
  };

  const ask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending) return;
    setSending(true); setNote(null);
    const r = await call<{ id: string; status: string; notified: { sms: string; phones: number } }>('POST', '/api/trust/access-requests', { reason });
    setSending(false);
    if (!r.ok) { setNote({ tone: 'error', text: r.json.error ?? 'The request could not be recorded.' }); return; }
    setRequest({ id: r.json.id, status: r.json.status, sms: r.json.notified.sms, phones: r.json.notified.phones });
    setReason('');
    setMode('requested');
  };

  useEffect(() => {
    if (mode !== 'requested' || !request) return;
    const t = setInterval(async () => {
      const r = await call<{ status: string }>('GET', `/api/trust/access-requests/${request.id}`);
      if (r.ok && r.json.status !== request.status) setRequest({ ...request, status: r.json.status });
      /* Approved on the phone: the shell takes the lock screen down. */
      if (r.ok && r.json.status === 'approved') void api?.lockCheck?.();
    }, 2500);
    return () => clearInterval(t);
  }, [mode, request]);

  const finish = async (resume: boolean) => {
    if (resume) await call('POST', '/api/trust/media/resume');
    void api?.lockCheck?.();
  };

  const wait = Math.max(0, Math.ceil((waitUntil - Date.now()) / 1000));
  /* The PIN box. Also shown under a request that is waiting: asking the phone
     does not take away the PIN — someone who remembers it just types it. */
  const pinForm = (asked: boolean) => (
    <form className="lk-form" onSubmit={unlockWith}>
      <input ref={pin} className="lk-input lk-pin" type="password" inputMode="numeric" autoComplete="off" aria-label="PIN" placeholder={asked ? 'Remembered it? Enter PIN' : 'Enter PIN'}
        disabled={busy || wait > 0 || guard?.pinConfigured === false} maxLength={128} />
      <button type="submit" className="lk-btn is-primary lk-unlock" disabled={busy || wait > 0}>{busy ? 'Checking…' : wait > 0 ? `Try again in ${wait}s` : 'Unlock'}</button>
      {note ? <p className={`lk-note is-${note.tone}`} role="alert">{note.text}</p> : null}
      {alertLine ? <p className="lk-note is-info"><ShieldAlert size={13} /> {alertLine}</p> : null}
      {asked ? null : <button type="button" className="lk-link" onClick={() => { setMode('request'); setNote(null); }}>Don’t know the PIN? Request access</button>}
    </form>
  );
  const phoneLine = !request ? '' : request.phones
    ? `${request.phones === 1 ? 'Your paired phone has' : `${request.phones} paired phones have`} been asked${guard?.admin.allowTemporaryGrant ? ' — approve it there.' : ', but approving from a phone is switched off in Settings, so it can only be told.'}`
    : 'No phone is paired with this computer, so nobody was asked.';
  const smsLine = request ? (request.sms === 'accepted' ? 'The administrator was sent a text message.'
    : request.sms === 'unconfigured' ? 'Text alerts are not set up on this computer.' : 'The text message could not be sent.') : '';

  return (
    <div className="lk-root">
      {bg ? <img className="lk-bg" src={bg} alt="" aria-hidden="true" /> : null}
      <div className="lk-shade" aria-hidden="true" />
      <main className="lk-panel" aria-label="Sakhi is locked">
        <img className="lk-logo" src={logoUrl} alt="Sakhi" />
        <p className="lk-state"><Lock size={14} /> Locked</p>

        {!primary ? (
          <p className="lk-sub">Unlock on the main display.</p>
        ) : mode === 'unlocked' ? (
          <>
            <h1 className="lk-title">Welcome back</h1>
            <p className="lk-sub">{guard?.pausedMedia[0]?.app ?? 'Media'} was paused when Sakhi locked.</p>
            <div className="lk-actions">
              <button type="button" className="lk-btn" onClick={() => void finish(true)}><Play size={15} /> Resume playback</button>
              <button type="button" className="lk-btn is-primary" onClick={() => void finish(false)}>Continue <ArrowRight size={15} /></button>
            </div>
          </>
        ) : mode === 'request' ? (
          <form className="lk-form" onSubmit={ask}>
            <h1 className="lk-title">Ask for access</h1>
            {note ? <p className={`lk-note is-${note.tone}`} role="alert">{note.text}</p> : null}
            <p className="lk-sub">Your paired phone is asked. The computer stays locked until it answers, or the PIN is entered.</p>
            <textarea className="lk-input lk-reason" maxLength={200} rows={3} placeholder="Why do you need access?" value={reason} onChange={(e) => setReason(e.target.value)} />
            <div className="lk-actions">
              <button type="button" className="lk-btn" onClick={() => { setMode('pin'); setNote(null); }}>Back</button>
              <button type="submit" className="lk-btn is-primary" disabled={sending}><Send size={15} /> {sending ? 'Sending…' : 'Send request'}</button>
            </div>
          </form>
        ) : mode === 'requested' && request ? (
          <>
            <h1 className="lk-title">{request.status === 'approved' ? 'Access approved' : request.status === 'denied' ? 'Request denied' : request.status === 'expired' ? 'Request expired' : 'Request sent'}</h1>
            <p className="lk-sub">
              {request.status === 'pending' ? `${phoneLine}${request.sms === 'accepted' ? ` ${smsLine}` : ''}`
                : request.status === 'approved' ? 'Opening Sakhi…'
                : 'The computer stays locked.'}
            </p>
            {request.status !== 'approved' ? pinForm(true) : null}
            {request.status !== 'pending' && request.status !== 'approved' ? (
              <div className="lk-actions"><button type="button" className="lk-btn" onClick={() => { setMode('pin'); setRequest(null); setNote(null); }}>Back</button></div>
            ) : null}
          </>
        ) : (
          pinForm(false)
        )}
        <p className="lk-foot">This session stays protected until Sakhi’s PIN is entered or your paired phone approves access. Apps keep running underneath.</p>
      </main>
    </div>
  );
}
