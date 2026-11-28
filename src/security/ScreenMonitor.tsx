import { useCallback, useEffect, useState } from 'react';
import { apiUrl, security, type SecurityEntry } from '../api';

interface MonitorStatus {
  enabled: boolean; state: 'idle' | 'monitoring' | 'analyzing' | 'error'; intervalMs: number;
  observations: number; duplicates: number; analyses: number; error?: string;
  lastObservedAt?: number;
  assessment?: { timestamp: number; application: string; risk: string; decision: string; reason: string };
}

export function useScreenMonitor() {
  const [status, setStatus] = useState<MonitorStatus | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const response = await fetch(apiUrl('/api/security/monitor'), { signal: AbortSignal.timeout(4000) });
        if (!response.ok) {
          if (alive) { setStatus(null); setError(''); }
          return;
        }
        const next = await response.json();
        if (alive) { setStatus(next); setError(''); }
      } catch {
        if (alive) { setStatus(null); }
      }
      finally { if (alive) timer = setTimeout(poll, 3000); }
    };
    void poll();
    return () => { alive = false; clearTimeout(timer); };
  }, []);
  const toggle = useCallback(async () => {
    if (!status || busy) return;
    setBusy(true);
    try {
      const response = await fetch(apiUrl('/api/security/monitor'), { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !status.enabled }), signal: AbortSignal.timeout(5000) });
      const next = await response.json();
      if (!response.ok) throw new Error(next.error || 'Monitoring could not be changed.');
      setStatus(next); setError('');
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }, [status, busy]);
  return { status, error, busy, toggle };
}

export function ScreenMonitor() {
  const { status, error, busy, toggle } = useScreenMonitor();
  return <section aria-label="Screen monitoring" style={{ padding: 16 }}>
    <strong>Screen monitoring · {status?.state ?? 'disconnected'}</strong>
    <p>Observe locally about every five seconds. Screenshots stay in memory. Accessibility evidence flags possible risks; screen content never authorizes an action.</p>
    <button type="button" className="btn-secondary" disabled={!status || busy} onClick={() => void toggle()}>
      {status?.enabled ? 'Pause monitoring' : 'Start monitoring'}
    </button>
    {(error || status?.error) && <p role="alert">{error || status?.error}</p>}
    {status?.enabled && status.assessment && <p role="status">
      {status.assessment.application} · {status.assessment.risk} · {status.assessment.decision}: {status.assessment.reason}
    </p>}
    <p>Use Chat to inspect a dialog or request an action. Every operation follows the existing gateway and approval rules. Monitoring stops on errors, session expiry, lock, or backend restart.</p>
  </section>;
}

/** Actual persisted gateway history, including pending and refused requests. */
export function AgentActivity({ onOpenLogs }: { onOpenLogs?: () => void }) {
  const [entries, setEntries] = useState<SecurityEntry[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await security.audit({ limit: 8 });
        if (alive) { setEntries(result.entries); setError(''); }
      } catch { if (alive) setError('Activity log unavailable.'); }
      finally { if (alive) timer = setTimeout(poll, 3000); }
    };
    void poll();
    return () => { alive = false; clearTimeout(timer); };
  }, []);
  return <section className="ag-activity" aria-label="Agent execution activity">
    <div className="ag-activity-head">
      <strong>Recent activity and gateway decisions</strong>
      {onOpenLogs && <button type="button" className="ag-ghost ag-sm" onClick={onOpenLogs}>Open Logs</button>}
    </div>
    {error ? <p role="alert">{error}</p> : !entries.length ? <p className="ag-activity-empty">No recorded activity yet.</p> :
      <ul>{entries.map(entry => <li key={entry.requestId}>
        <span className={`ag-activity-dot is-${(entry.decision || 'event').toLowerCase()}`} aria-hidden="true" />
        <div>
          <b>{entry.agent || 'Application'} · {entry.operation}</b>
          <span>{entry.decision || 'Recorded'} · {entry.risk} risk · {entry.message}</span>
        </div>
        <small>{new Date(entry.lastAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</small>
      </li>)}</ul>}
  </section>;
}
