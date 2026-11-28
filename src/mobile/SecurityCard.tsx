import { useCallback, useEffect, useState } from 'react';
import { DoorOpen, Lock, ShieldCheck, Unlock, Users } from 'lucide-react';
import { connect, ApiError } from '../connect/api';
import { askPin } from '../security/PinPrompt';
import { STATE_COPY, type Rule, type TrustStatus } from '../security/trustApi';
import './security-mobile.css';

/**
 * Security, on the owner's phone.
 *
 * The same state the desktop shows, and the controls that make sense from
 * across the room: lock Sakhi, end a guest session, see what ran while you
 * were away, decide on a rule or a waiting action.
 *
 * Nothing here is a switch that turns a check off. Taking access away — lock,
 * end, suspend, revoke, cancel, decline — is one tap. Anything that gives
 * access asks for the PIN, typed here and checked on the desktop; this phone
 * never learns whether it was "nearly right", and never keeps it.
 *
 * Shown only when the desktop has switched "Security controls" on for this
 * phone. Being able to mirror the screen or browse files does not include it.
 */

const verify = (pin: string, purpose: string) => connect.security.verify(pin, purpose);
const pin = (purpose: string, title: string, detail: string, quote?: string, confirmLabel?: string) =>
  askPin({ purpose, title, detail, quote, confirmLabel, verify });

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const mins = (until: number) => `${Math.max(1, Math.round((until - Date.now()) / 60_000))} min`;

const JOB: Record<string, string> = { scheduled: 'Waiting', running: 'Running', done: 'Done', failed: 'Did not finish', needs_you: 'Needs you', missed: 'Missed', cancelled: 'Cancelled' };

export function SecurityCard() {
  const [status, setStatus] = useState<(TrustStatus & { approvals?: any[] }) | null>(null);
  const [rules, setRules] = useState<Rule[]>([]);
  const [jobs, setJobs] = useState<any[]>([]);
  const [events, setEvents] = useState<any[]>([]);
  const [access, setAccess] = useState<{ id: string; reason: string; createdAt: number; expiresAt: number; status: string; grantUntil?: number }[]>([]);
  const [denied, setDenied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<'rules' | 'tasks' | 'activity' | null>(null);
  const [guestMinutes, setGuestMinutes] = useState(30);
  const [guestSearch, setGuestSearch] = useState(false);

  const load = useCallback(async () => {
    try {
      const s = await connect.security.status();
      setStatus(s); setDenied(null);
      const [r, a, e, x] = await Promise.all([
        connect.security.rules(), connect.security.autonomy(), connect.security.events(),
        connect.security.accessRequests().catch(() => ({ requests: [] })),
      ]);
      setRules(r.rules); setJobs(a.jobs); setEvents(e.events); setAccess(x.requests);
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) setDenied(e.message);
      else setError((e as Error).message);
    }
  }, []);

  useEffect(() => { void load(); const t = setInterval(() => void load(), 8000); return () => clearInterval(t); }, [load]);

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await work(); } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); void load(); }
  };

  if (denied) {
    return (
      <section className="mbs">
        <h2 className="mb-block-title">Security</h2>
        <p className="mbs-note">Security controls are off for this phone. Turn on “Security controls” for it under Devices on the desktop — once a PIN is set, that takes the PIN.</p>
      </section>
    );
  }
  if (!status) return null;

  const copy = STATE_COPY[status.state];
  const waitingRules = rules.filter((r) => r.pendingVersion !== null && r.state !== 'REVOKED' && r.state !== 'REJECTED');
  const approvals = status.approvals ?? [];
  const needsYou = jobs.filter((j) => j.status === 'needs_you');

  return (
    <section className="mbs" aria-label="Security">
      <h2 className="mb-block-title">Security</h2>

      <div className={`mbs-card ${status.locked || status.pending.length ? 'is-attention' : ''}`}>
        <div className="mbs-head">
          <span className="mbs-badge"><ShieldCheck size={17} /></span>
          <div className="mbs-head-text"><b>{copy.label}</b><span>{copy.line}</span></div>
        </div>
        <div className="mbs-actions">
          {status.protection && !status.locked && <button type="button" className="mbs-btn" disabled={busy} onClick={() => act(() => connect.security.lock())}><Lock size={14} /> Lock Sakhi</button>}
          {status.locked && (
            <button type="button" className="mbs-btn is-primary" disabled={busy} onClick={() => act(async () => {
              const proof = await pin('unlock', 'Unlock Sakhi', 'Sakhi will take requests again.', undefined, 'Unlock');
              if (proof) await connect.security.unlock(proof);
            })}><Unlock size={14} /> Unlock</button>
          )}
          {status.guest && <button type="button" className="mbs-btn is-danger" disabled={busy} onClick={() => act(() => connect.security.endGuest())}>End guest session ({mins(status.guest.expiresAt)} left)</button>}
        </div>
        {!status.protection && <p className="mbs-note">No PIN is set on the desktop yet. Set one there (Settings → Privacy &amp; Security) to lock Sakhi or use Guest Voice Mode.</p>}
      </div>

      {/* Someone at the locked computer, asking. Deny is one tap; approving
          takes the PIN for exactly this request, and only opens Sakhi if the
          owner allowed temporary access in Settings. */}
      {access.filter((r) => r.status === 'pending').map((r) => (
        <div className="mbs-card is-attention" key={r.id}>
          <div className="mbs-head">
            <span className="mbs-badge"><DoorOpen size={17} /></span>
            <div className="mbs-head-text"><b>Asking to be let in</b><span>At the locked computer · {when(new Date(r.createdAt).toISOString())} · expires in {mins(r.expiresAt)}</span></div>
          </div>
          <p className="mbs-quote">“{r.reason || 'No reason given'}”</p>
          <div className="mbs-actions">
            <button type="button" className="mbs-btn is-primary" disabled={busy} onClick={() => act(async () => {
              const proof = await pin(`access:${r.id}`, 'Let them in', 'Sakhi opens on the computer for a limited time, then locks again by itself.', r.reason || undefined, 'Approve');
              if (proof) await connect.security.answerAccess(r.id, true, proof);
            })}><Unlock size={14} /> Approve with PIN</button>
            <button type="button" className="mbs-btn" disabled={busy} onClick={() => act(() => connect.security.answerAccess(r.id, false))}>Deny</button>
          </div>
        </div>
      ))}
      {access.filter((r) => r.status === 'approved' && r.grantUntil && r.grantUntil > Date.now()).slice(0, 1).map((r) => (
        <div className="mbs-card" key={r.id}>
          <b className="mbs-title">Temporary access is open</b>
          <p className="mbs-note">Sakhi locks again in {mins(r.grantUntil!)}. Lock it now to end it early.</p>
        </div>
      ))}

      {status.pending.map((p) => (
        <div className="mbs-card is-attention" key={p.id}>
          <b className="mbs-title">Waiting at the computer</b>
          <p className="mbs-quote">“{p.preview}”</p>
          <p className="mbs-note">{p.message} Nothing has run.</p>
          <div className="mbs-actions">
            <button type="button" className="mbs-btn is-primary" disabled={busy} onClick={() => act(async () => {
              const proof = await pin(`pending:${p.id}`, 'Verify it’s you', 'Enter your PIN to run this request on the computer.', p.preview, 'Verify and run');
              if (proof) await connect.security.resumePending(p.id, proof);
            })}>Verify and run</button>
            <button type="button" className="mbs-btn" disabled={busy} onClick={() => act(() => connect.security.cancelPending(p.id))}>Dismiss</button>
          </div>
        </div>
      ))}

      {approvals.map((a) => (
        <div className="mbs-card is-attention" key={a.id}>
          <b className="mbs-title">Asking to go ahead</b>
          <p className="mbs-quote">{a.reason}</p>
          <p className="mbs-note">{a.tool} · {a.risk} risk{a.ownerAuth ? ' · asked by a guest or by voice' : ''}</p>
          <div className="mbs-actions">
            <button type="button" className="mbs-btn is-primary" disabled={busy} onClick={() => act(async () => {
              const proof = await pin(`approval:${a.id}`, 'Approve as the owner', 'This approves this one action, once.', a.reason, 'Approve');
              if (proof) await connect.security.answerApproval(a.id, true, proof);
            })}>Approve with PIN</button>
            <button type="button" className="mbs-btn" disabled={busy} onClick={() => act(() => connect.security.answerApproval(a.id, false))}>Deny</button>
          </div>
        </div>
      ))}

      {status.protection && status.ownerOnlyVoice && !status.guest && !status.locked && (
        <div className="mbs-card">
          <div className="mbs-head">
            <span className="mbs-badge is-plain"><Users size={17} /></span>
            <div className="mbs-head-text"><b>Guest Voice Mode</b><span>Let someone else talk to Sakhi for a while. They cannot reach your files, memory or settings.</span></div>
          </div>
          <div className="mbs-actions">
            <select className="mbs-field" value={guestMinutes} onChange={(e) => setGuestMinutes(Number(e.target.value))} aria-label="For how long">
              {[15, 30, 60, 120].map((m) => <option key={m} value={m}>{m < 60 ? `${m} min` : `${m / 60} h`}</option>)}
            </select>
            <button type="button" className={`mbs-btn ${guestSearch ? 'is-on' : ''}`} aria-pressed={guestSearch} onClick={() => setGuestSearch(!guestSearch)}>
              {guestSearch ? 'Talk + web search' : 'Talk only'}
            </button>
            <button type="button" className="mbs-btn is-primary" disabled={busy} onClick={() => act(async () => {
              const proof = await pin('guest.start', 'Start Guest Voice Mode', `For ${guestMinutes} minutes a voice that is not yours may talk to Sakhi${guestSearch ? ' and search the web' : ''} — nothing else.`, undefined, 'Start');
              if (proof) await connect.security.startGuest(proof, guestMinutes, { tools: guestSearch ? ['research'] : [] });
            })}><Lock size={14} /> Start with PIN</button>
          </div>
          <p className="mbs-note">Wider scopes — folders, apps — are set at the computer.</p>
        </div>
      )}

      {error && <p className="mbs-error" role="alert">{error}</p>}

      <div className="mbs-tabs" role="tablist">
        {([['rules', `Rules${waitingRules.length ? ` · ${waitingRules.length} waiting` : ''}`], ['tasks', `Tasks${needsYou.length ? ` · ${needsYou.length} need you` : ''}`], ['activity', 'Activity']] as const).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={open === id} className={`mbs-tab ${open === id ? 'is-on' : ''}`} onClick={() => setOpen(open === id ? null : id)}>{label}</button>
        ))}
      </div>

      {open === 'rules' && (
        <ul className="mbs-list">
          {rules.length === 0 && <li className="mbs-empty">No rules yet.</li>}
          {rules.map((r) => {
            const v = r.versions.find((x) => x.version === (r.pendingVersion ?? r.approvedVersion)) ?? r.versions[r.versions.length - 1];
            const waiting = r.pendingVersion !== null && r.state !== 'REVOKED' && r.state !== 'REJECTED';
            return (
              <li key={r.id}>
                <b>{v.spec.name}</b>
                <span className="mbs-meta">{r.state.replace('_', ' ').toLowerCase()}{waiting && r.approvedVersion !== null ? ` · version ${r.pendingVersion} waiting` : ''} · {v.spec.kind === 'preference' ? 'preference, no access' : v.spec.trigger.type === 'schedule' ? `daily at ${v.spec.trigger.time}` : 'run by hand'}</span>
                <span className="mbs-meta">{v.spec.objective}</span>
                {v.spec.kind === 'workflow' && <span className="mbs-meta">May use: {v.spec.operations.join(', ') || '—'}{v.spec.paths.length ? ` · ${v.spec.paths.length} folder${v.spec.paths.length > 1 ? 's' : ''}` : ''}{v.spec.hosts === '*' ? ' · any site' : ''}</span>}
                {waiting && v.expands.length > 0 && <span className="mbs-meta is-strong">Wider than approved: {v.expands.join('; ')}</span>}
                <div className="mbs-actions">
                  {waiting && (
                    <>
                      <button type="button" className="mbs-btn is-primary" disabled={busy} onClick={() => act(async () => {
                        const proof = await pin(`rule:${r.id}:approve:${r.pendingVersion}`, 'Approve this rule', 'Sakhi may do exactly this, within its limits. Every action is still checked.', v.spec.name, 'Approve');
                        if (proof) await connect.security.approveRule(r.id, r.pendingVersion!, proof);
                      })}>Approve with PIN</button>
                      <button type="button" className="mbs-btn" disabled={busy} onClick={() => act(() => connect.security.rejectRule(r.id))}>Reject</button>
                    </>
                  )}
                  {r.state === 'ACTIVE' && <button type="button" className="mbs-btn" disabled={busy} onClick={() => act(() => connect.security.suspendRule(r.id))}>Suspend</button>}
                  {(r.state === 'SUSPENDED' || r.state === 'FAILED') && (
                    <button type="button" className="mbs-btn" disabled={busy} onClick={() => act(async () => {
                      const proof = await pin(`rule:${r.id}:resume:0`, 'Resume this rule', 'It will run again within its approved limits.', v.spec.name, 'Resume');
                      if (proof) await connect.security.resumeRule(r.id, proof);
                    })}>Resume</button>
                  )}
                  {['ACTIVE', 'SUSPENDED', 'FAILED', 'EXPIRED'].includes(r.state) && <button type="button" className="mbs-btn is-danger" disabled={busy} onClick={() => act(() => connect.security.revokeRule(r.id))}>Revoke</button>}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {open === 'tasks' && (
        <ul className="mbs-list">
          {jobs.length === 0 && <li className="mbs-empty">Nothing is scheduled.</li>}
          {jobs.slice(0, 20).map((j) => (
            <li key={j.id}>
              <b>{j.title}</b>
              <span className="mbs-meta">{JOB[j.status] ?? j.status} · {j.status === 'scheduled' ? `next ${when(j.runAt)}` : when(j.finishedAt ?? j.runAt)}{j.ruleName ? ` · rule “${j.ruleName}”` : ''}</span>
              {j.result && <span className="mbs-meta">{j.result}</span>}
              {j.status === 'needs_you' && <span className="mbs-meta is-strong">Stopped and waiting. Run it at the computer with you there, or cancel it — it will not run by itself.</span>}
              {(j.status === 'scheduled' || j.status === 'needs_you') && (
                <div className="mbs-actions"><button type="button" className="mbs-btn" disabled={busy} onClick={() => act(() => connect.security.cancelJob(j.id))}>Cancel</button></div>
              )}
            </li>
          ))}
        </ul>
      )}

      {open === 'activity' && (
        <ul className="mbs-list">
          {events.length === 0 && <li className="mbs-empty">Nothing notable yet.</li>}
          {events.map((e, i) => (
            <li key={i}>
              <b className={e.decision === 'DENY' ? 'is-refused' : ''}>{e.decision === 'DENY' ? 'Refused' : e.decision === 'REQUIRE_APPROVAL' ? 'Waiting' : 'Allowed'} · {e.tool}.{e.operation}</b>
              <span className="mbs-meta">{e.message}</span>
              <span className="mbs-meta">{when(e.at)} · {e.who}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
