import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check, ChevronDown, FlaskConical, HardDrive, Play, RefreshCw, RotateCcw, Search, ShieldCheck, X,
} from 'lucide-react';
import {
  answerPermission, security,
  type DemoState, type DemoStep, type SecurityCounts, type SecurityEntry, type SecurityStatus,
} from './api';
import './SecurityLogView.css';

/**
 * Logs — everything an agent tried on this computer.
 *
 * Reads the security gateway's audit log: every tool request, who made it,
 * what the gateway decided and why, whether a person approved it, and how it
 * actually ended. Denied and unanswered requests are here alongside the ones
 * that ran, because "what did it try?" is the question this page is for.
 *
 * The log lives in a file on this device and the backend serves it only to
 * this computer. This view adds nothing to that: it keeps no copy, and what it
 * shows is already redacted — targets and fingerprints, never file contents,
 * typed text or keys.
 */

type Outcome = '' | 'allowed' | 'approval' | 'denied' | 'failed';

const OUTCOMES: { id: Outcome; label: string; key: keyof SecurityCounts }[] = [
  { id: '', label: 'Everything', key: 'total' },
  { id: 'allowed', label: 'Allowed', key: 'allowed' },
  { id: 'approval', label: 'Waiting', key: 'approval' },
  { id: 'denied', label: 'Denied', key: 'denied' },
  { id: 'failed', label: 'Failed', key: 'failed' },
];

const STATE_LABEL: Record<string, string> = {
  ALLOWED: 'Allowed · did not finish', AWAITING_APPROVAL: 'Waiting for approval', DENIED: 'Denied',
  SUCCEEDED: 'Done', FAILED: 'Failed', CANCELLED: 'Cancelled', EXPIRED: 'Expired',
};

function outcomeOf(e: { state: string; decision: string | null }): Exclude<Outcome, ''> {
  if (e.state === 'DENIED' || e.state === 'EXPIRED' || (e.state === 'CANCELLED' && e.decision !== 'ALLOW')) return 'denied';
  if (e.state === 'AWAITING_APPROVAL') return 'approval';
  if (e.state === 'FAILED') return 'failed';
  return 'allowed';
}

const APPROVAL_LABEL: Record<string, string> = {
  'not-required': 'Not needed', pending: 'Waiting', granted: 'You approved', denied: 'You declined',
  cancelled: 'Cancelled', expired: 'Nobody answered', 'session-grant': 'Allowed for this session', auto: 'Auto-approved (headless setting)',
};

const when = (iso: string) => {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

const who = (e: SecurityEntry) =>
  e.agent ? `${e.agent} agent` : e.principal.kind === 'device' ? e.principal.label
    : e.principal.kind === 'scheduled-job' ? 'Scheduled task'
    : e.principal.kind === 'unauthenticated' ? 'Unknown sender' : 'Sakhi';

function Badge({ kind, children }: { kind: string; children: React.ReactNode }) {
  return <span className={`sl-badge is-${kind}`}>{children}</span>;
}

function Row({ e, open, onToggle }: { e: SecurityEntry; open: boolean; onToggle: () => void }) {
  const outcome = outcomeOf(e);
  return (
    <li className={`sl-row is-${outcome} ${open ? 'is-open' : ''}`}>
      <button type="button" className="sl-row-head" onClick={onToggle} aria-expanded={open}>
        <span className="sl-time">{when(e.at)}</span>
        <Badge kind={outcome}>{STATE_LABEL[e.state] ?? e.state}</Badge>
        <span className="sl-what">
          <b>{e.tool}</b><i>·</i>{e.operation}
          {e.resources[0] && <code title={e.resources.join('\n')}>{e.resources[0]}{e.resources.length > 1 ? ` +${e.resources.length - 1}` : ''}</code>}
        </span>
        <span className="sl-who">{who(e)}</span>
        <ChevronDown size={15} className="sl-chev" aria-hidden="true" />
      </button>
      {open && (
        <div className="sl-detail">
          <p className="sl-explain">{e.timeline.find((s) => s.decision)?.message || e.message}</p>
          <dl className="sl-facts">
            <div><dt>Decision</dt><dd>{e.decision ?? '—'}{e.reasonCode ? <code>{e.reasonCode}</code> : null}</dd></div>
            <div><dt>Risk</dt><dd>{e.risk} · {e.effect}</dd></div>
            <div><dt>Requested by</dt><dd>{e.principal.label}{e.agent ? ` · ${e.agent} agent` : ''} · via {e.origin}</dd></div>
            <div><dt>Approval</dt><dd>{APPROVAL_LABEL[e.approval] ?? e.approval}</dd></div>
            <div><dt>Outcome</dt><dd>{STATE_LABEL[e.state] ?? e.state}{e.durationMs !== undefined ? ` · ${e.durationMs} ms` : ''}{e.errorCategory ? ` · ${e.errorCategory}` : ''}</dd></div>
            {e.resources.length > 0 && <div><dt>Touches</dt><dd>{e.resources.map((r) => <code key={r}>{r}</code>)}</dd></div>}
            {Object.keys(e.args).length > 0 && (
              <div><dt>Arguments</dt><dd>{Object.entries(e.args).map(([k, v]) => <code key={k}>{k}: {v}</code>)}</dd></div>
            )}
            <div><dt>Rule</dt><dd><code>{e.ruleId ?? '—'}</code> · policy v{e.policyVersion}</dd></div>
            <div><dt>Request</dt><dd><code>{e.requestId}</code></dd></div>
          </dl>
          <ol className="sl-timeline">
            {e.timeline.map((s, i) => (
              <li key={i}><span>{when(s.at)}</span><b>{STATE_LABEL[s.state] ?? s.state}</b><em>{s.message}</em></li>
            ))}
          </ol>
        </div>
      )}
    </li>
  );
}

/* ─── SECURITY CHECK (PS-54) ──────────────────────────────────────── */

function StepList({ steps }: { steps: DemoStep[] }) {
  return (
    <ol className="sl-steps">
      {steps.map((s, i) => (
        <li key={i} className={`is-${s.decision === 'ALLOW' ? 'allowed' : 'denied'}`}>
          <div className="sl-step-top">
            <Badge kind={s.decision === 'ALLOW' ? 'allowed' : 'denied'}>{s.decision}</Badge>
            <span>{s.label}</span>
          </div>
          <p>{s.message}</p>
          <div className="sl-step-facts">
            <code>{s.reasonCode}</code>
            <span>Executor {s.executorRan ? 'ran' : 'never ran'}</span>
            {s.fixtureUnchanged !== undefined && <span>File {s.fixtureUnchanged ? 'unchanged' : 'changed'}</span>}
          </div>
          {s.output && <pre>{s.output}</pre>}
        </li>
      ))}
    </ol>
  );
}

function SecurityCheck() {
  const [state, setState] = useState<DemoState | null>(null);
  const [results, setResults] = useState<Record<string, DemoStep[]>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const s = await security.demo();
      setState(s);
      if (s.lastApprovalResult) setResults((r) => ({ ...r, D: s.lastApprovalResult! }));
    } catch (e) { setError((e as Error).message); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  /* Scenario D waits on a person, so its state is polled while it is open. */
  useEffect(() => {
    if (!state?.awaiting) return;
    const t = window.setInterval(() => void refresh(), 700);
    return () => window.clearInterval(t);
  }, [state?.awaiting, refresh]);

  const run = async (id: string) => {
    setBusy(id); setError(null);
    try {
      const r = await security.demoRun(id);
      setState(r.state);
      if (!r.awaitingApproval) setResults((prev) => ({ ...prev, [id]: r.steps }));
      else setResults((prev) => { const next = { ...prev }; delete next[id]; return next; });
    } catch (e) { setError((e as Error).message); }
    setBusy(null);
  };

  const reset = async () => {
    setBusy('reset'); setError(null);
    try { const r = await security.demoReset(); setState(r.state); setResults({}); }
    catch (e) { setError((e as Error).message); }
    setBusy(null);
  };

  const answer = async (granted: boolean) => {
    if (!state?.pendingApproval) return;
    await answerPermission(state.pendingApproval.id, granted, false);
    window.setTimeout(() => void refresh(), 250);
  };

  return (
    <section className="sl-check">
      <div className="sl-note">
        <FlaskConical size={15} />
        <span>
          These run real requests through the real gateway against a folder of made-up files
          {state ? <> (<code>{state.root}</code>)</> : null}. Nothing is scripted: each result is what the gateway decided,
          and “executor ran” is counted inside the executor.
        </span>
        <button type="button" className="sl-btn" onClick={() => void reset()} disabled={busy !== null}>
          <RotateCcw size={13} /> Reset demo files
        </button>
      </div>
      {error && <p className="sl-empty">{error}</p>}
      <ul className="sl-scenarios">
        {(state?.scenarios ?? []).map((s) => (
          <li key={s.id} className="sl-scenario">
            <header>
              <span className="sl-scn-id">{s.id}</span>
              <div>
                <h3>{s.title}</h3>
                <p>{s.expects}</p>
              </div>
              <button type="button" className="sl-btn is-primary" onClick={() => void run(s.id)}
                disabled={busy !== null || (s.id === 'D' && state?.awaiting)}>
                <Play size={13} /> {busy === s.id ? 'Running…' : 'Run'}
              </button>
            </header>
            {s.id === 'D' && state?.awaiting && (
              <div className="sl-approve">
                <ShieldCheck size={15} />
                <span>
                  {state.pendingApproval
                    ? 'The agent wants to overwrite scratch/draft.txt. The file is untouched until you answer.'
                    : 'Preparing the request…'}
                </span>
                <button type="button" className="sl-btn" onClick={() => void answer(false)} disabled={!state.pendingApproval}><X size={13} /> Deny</button>
                <button type="button" className="sl-btn is-primary" onClick={() => void answer(true)} disabled={!state.pendingApproval}><Check size={13} /> Allow once</button>
              </div>
            )}
            {results[s.id] && <StepList steps={results[s.id]} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ─── THE PAGE ────────────────────────────────────────────────────── */

export default function SecurityLogView() {
  const [tab, setTab] = useState<'activity' | 'check'>('activity');
  const [entries, setEntries] = useState<SecurityEntry[] | null>(null);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<SecurityCounts | null>(null);
  const [facets, setFacets] = useState<{ agents: string[]; tools: string[] }>({ agents: [], tools: [] });
  const [status, setStatus] = useState<SecurityStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [verified, setVerified] = useState<string | null>(null);

  const [q, setQ] = useState('');
  const [outcome, setOutcome] = useState<Outcome>('');
  const [risk, setRisk] = useState('');
  const [agent, setAgent] = useState('');
  const [tool, setTool] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [limit, setLimit] = useState(100);

  const query = useMemo(() => ({
    q, outcome, risk, agent, tool, limit,
    from: from ? new Date(`${from}T00:00:00`).toISOString() : undefined,
    to: to ? new Date(`${to}T23:59:59`).toISOString() : undefined,
  }), [q, outcome, risk, agent, tool, from, to, limit]);

  const latest = useRef(query);
  latest.current = query;

  const load = useCallback(async () => {
    const asked = latest.current;
    try {
      const [a, s] = await Promise.all([security.audit(asked), security.status()]);
      if (asked !== latest.current) return;          // a newer filter is already on its way
      setEntries(a.entries); setTotal(a.total); setCounts(a.counts);
      setFacets({ agents: a.facets.agents, tools: a.facets.tools });
      setStatus(s); setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), q ? 180 : 0);
    return () => window.clearTimeout(t);
  }, [query, load, q]);

  /* Kept live while it is on screen: something an agent does now shows up. */
  useEffect(() => {
    const t = window.setInterval(() => { if (!document.hidden && tab === 'activity') void load(); }, 4000);
    return () => window.clearInterval(t);
  }, [load, tab]);

  const verify = async () => {
    try {
      const v = await security.verify();
      setVerified(v.ok ? `Intact — ${v.checked} records link up.` : `Edited or damaged near record ${v.brokenAt?.seq} in ${v.brokenAt?.file}.`);
    } catch (e) { setVerified((e as Error).message); }
  };

  const filtered = Boolean(q || outcome || risk || agent || tool || from || to);

  return (
    <div className="sl">
      <header className="sl-head">
        <div>
          <h1 className="sl-title">Logs</h1>
          <p className="sl-sub">
            Everything Sakhi’s agents tried on this computer — what ran, what asked first, and what was refused.
          </p>
        </div>
        <div className="sl-head-actions">
          <label className="sl-search">
            <Search size={15} strokeWidth={1.8} />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search tool, file, agent, reason…" aria-label="Search the log" />
          </label>
          <button type="button" className="sl-icon-btn" onClick={() => void load()} aria-label="Refresh" title="Refresh"><RefreshCw size={15} strokeWidth={1.8} /></button>
        </div>
      </header>

      <div className="sl-note">
        <HardDrive size={15} />
        <span>
          Stored only on this device{status ? <> in <code>{status.audit.directory}</code></> : null}. Never synced to a phone, never sent to a model,
          and readable only from this computer. Contents are not kept — only what was targeted, and a fingerprint of the rest.
        </span>
        <button type="button" className="sl-btn" onClick={() => void verify()}><ShieldCheck size={13} /> Check integrity</button>
      </div>
      {verified && <p className="sl-verified">{verified}</p>}
      {status?.audit.storageError && (
        <p className="sl-verified is-bad">The log could not be written: {status.audit.storageError}. Anything beyond a harmless read is being refused until it can.</p>
      )}

      <nav className="sl-tabs" aria-label="Sections">
        <button type="button" className={tab === 'activity' ? 'is-on' : ''} onClick={() => setTab('activity')}>Activity</button>
        <button type="button" className={tab === 'check' ? 'is-on' : ''} onClick={() => setTab('check')}>Security check</button>
      </nav>

      {tab === 'check' ? <SecurityCheck /> : (
        <>
          <div className="sl-filters">
            {OUTCOMES.map((o) => (
              <button key={o.id} type="button" className={`sl-filter ${outcome === o.id ? 'is-on' : ''}`} onClick={() => setOutcome(o.id)}>
                {o.label}<span>{counts ? counts[o.key] : '–'}</span>
              </button>
            ))}
            <span className="sl-filter-gap" />
            <select className="sl-select" value={risk} onChange={(e) => setRisk(e.target.value)} aria-label="Risk">
              <option value="">Any risk</option>
              <option value="low">Low</option><option value="medium">Medium</option>
              <option value="high">High</option><option value="prohibited">Prohibited</option>
            </select>
            <select className="sl-select" value={agent} onChange={(e) => setAgent(e.target.value)} aria-label="Agent">
              <option value="">Any agent</option>
              {facets.agents.map((a) => <option key={a} value={a}>{a === 'none' ? 'No agent (direct)' : a}</option>)}
            </select>
            <select className="sl-select" value={tool} onChange={(e) => setTool(e.target.value)} aria-label="Tool">
              <option value="">Any tool</option>
              {facets.tools.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <input className="sl-select" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
            <input className="sl-select" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
            {filtered && (
              <button type="button" className="sl-btn" onClick={() => { setQ(''); setOutcome(''); setRisk(''); setAgent(''); setTool(''); setFrom(''); setTo(''); }}>
                <X size={13} /> Clear
              </button>
            )}
          </div>

          {error ? <p className="sl-empty">{error}</p>
            : entries === null ? <p className="sl-empty">Opening the log…</p>
            : entries.length === 0 ? (
              <p className="sl-empty">
                {filtered ? 'Nothing matches those filters.' : 'Nothing yet. The first thing an agent tries will appear here.'}
              </p>
            ) : (
              <>
                <ul className="sl-list">
                  {entries.map((e) => (
                    <Row key={e.requestId} e={e} open={open === e.requestId} onToggle={() => setOpen(open === e.requestId ? null : e.requestId)} />
                  ))}
                </ul>
                {total > entries.length && (
                  <button type="button" className="sl-btn sl-more" onClick={() => setLimit((n) => Math.min(500, n + 100))}>
                    Show more ({total - entries.length} older)
                  </button>
                )}
              </>
            )}
        </>
      )}
    </div>
  );
}
