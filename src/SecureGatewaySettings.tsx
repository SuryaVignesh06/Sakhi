import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronRight, Plus, ShieldCheck, X } from 'lucide-react';
import { API_BASE, security, type SecurityPolicyView, type SecurityStatus } from './api';

/**
 * Settings → Privacy & Security → Secure Gateway.
 *
 * Every control here asks the backend to change the security policy; none of
 * them is the policy. The gateway validates each change, refuses the ones
 * that would stop being a restriction (approving a whole drive, letting a
 * delete run unasked), writes the change to the security log, and only then
 * does this panel show the new state.
 *
 * There is deliberately no switch for the gateway itself. Checks run on every
 * tool call whatever is set here; these controls move the line between
 * "runs", "asks first" and "never", inside the limits the gateway allows.
 *
 * The building blocks are handed in rather than imported, so this file does
 * not import the Settings page that imports it.
 */

interface Ui {
  Card: React.FC<{ title?: string; note?: string; children: React.ReactNode }>;
  Row: React.FC<{ label: string; desc?: string; side?: boolean; children?: React.ReactNode }>;
  Switch: React.FC<{ on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }>;
}

const AUTONOMY: { id: string; label: string }[] = [
  { id: 'manual', label: 'Manual — ask before anything that acts' },
  { id: 'assisted', label: 'Assisted — open and click freely, ask before writing or sending' },
  { id: 'autonomous', label: 'Autonomous — write and send too' },
];

const RULE_LABEL: Record<string, string> = { default: 'Default', ask: 'Always ask', deny: 'Block', allow: 'Run without asking' };

const chip: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 6, padding: '3px 10px', borderRadius: 999,
  border: '1px solid var(--line-2, #2e2e2e)', fontSize: 12, lineHeight: '18px', background: 'transparent', color: 'var(--text-2)',
};
const chipOff: React.CSSProperties = { ...chip, textDecoration: 'line-through', opacity: 0.55, borderStyle: 'dashed' };
const listBox: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6, width: '100%' };
const pathRow: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 8, padding: '6px 6px 6px 14px', borderRadius: 999,
  border: '1px solid var(--line, #1f1f1f)', fontSize: 12.5, color: 'var(--text-2)',
};

function PathList({
  items, placeholder, onChange, addLabel,
}: { items: string[]; placeholder: string; addLabel: string; onChange: (next: string[]) => void }) {
  const [draft, setDraft] = useState('');
  const add = () => { const v = draft.trim(); if (v) { onChange([...items, v]); setDraft(''); } };
  return (
    <div style={listBox}>
      {items.map((p) => (
        <div key={p} style={pathRow}>
          <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 }}>{p}</span>
          <button type="button" className="btn-secondary" style={{ borderRadius: 999 }} onClick={() => onChange(items.filter((x) => x !== p))} aria-label={`Remove ${p}`}>
            <X size={13} />
          </button>
        </div>
      ))}
      <div style={{ display: 'flex', gap: 8 }}>
        <input
          type="text" className="setting-input-text retro-input" style={{ flex: 1 }} value={draft} placeholder={placeholder}
          onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add(); }} aria-label={addLabel}
        />
        <button type="button" className="btn-secondary" onClick={add} disabled={!draft.trim()}><Plus size={13} /> {addLabel}</button>
      </div>
    </div>
  );
}

export const SecureGatewaySettings: React.FC<{ ui: Ui; onOpenLogs: () => void }> = ({ ui, onOpenLogs }) => {
  const { Card, Row, Switch } = ui;
  const [status, setStatus] = useState<SecurityStatus | null>(null);
  const [view, setView] = useState<SecurityPolicyView | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, p] = await Promise.all([security.status(), security.policy()]);
      setStatus(s); setView(p);
    } catch (e) {
      setNotice({ ok: false, text: `The gateway could not be reached: ${(e as Error).message}` });
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  /* Every change is a request. What comes back — accepted, with what was
     changed, or refused, with why — is what gets shown. */
  const change = async (patch: Record<string, unknown>) => {
    try {
      const r = await security.updatePolicy(patch);
      setView((v) => (v ? { ...v, policy: r.policy } : v));
      setNotice({ ok: true, text: r.changes.length ? `Saved: ${r.changes.join('; ')}.` : 'No change.' });
      void security.status().then(setStatus).catch(() => {});
    } catch (e) {
      setNotice({ ok: false, text: (e as Error).message });
      void load();
    }
  };

  const setAutonomy = async (level: string) => {
    try {
      const r = await fetch(`${API_BASE}/api/autonomy`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ level }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? 'Could not change that.');
      setStatus((s) => (s ? { ...s, autonomy: level } : s));
    } catch (e) { setNotice({ ok: false, text: (e as Error).message }); }
  };

  const byTool = useMemo(() => {
    const groups = new Map<string, SecurityPolicyView['operations']>();
    for (const op of view?.operations ?? []) groups.set(op.tool, [...(groups.get(op.tool) ?? []), op]);
    return [...groups.entries()];
  }, [view]);

  const connectors = useMemo(
    () => [...new Set((view?.connectedTools ?? []).map((t) => t.connectionId).filter(Boolean))],
    [view],
  );

  const policy = view?.policy;

  return (
    <>
      <Card
        title="Secure Gateway"
        note="Every tool call — from any agent, a scheduled task or a paired phone — is checked here before it runs. The check itself cannot be switched off; these settings move the line between what runs, what asks first and what never runs."
      >
        <Row
          label="Status"
          desc={status
            ? `Enforcing · policy v${status.policyVersion} · ${status.counts.total} requests logged, ${status.counts.denied} refused${status.pendingApprovals ? ` · ${status.pendingApprovals} waiting for you` : ''}`
            : 'Checking…'}
          side
        >
          <button className="btn-secondary" onClick={onOpenLogs}><ShieldCheck size={13} /> Open logs <ChevronRight size={13} /></button>
        </Row>

        <Row label="How much runs without asking" desc="Deleting, overwriting and system changes ask at every level. Protected locations are refused at every level.">
          <select className="setting-select" value={status?.autonomy ?? 'assisted'} onChange={(e) => void setAutonomy(e.target.value)} disabled={!status}>
            {AUTONOMY.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
          </select>
        </Row>

        <Row label="Files outside approved folders" desc="What happens when an agent reaches for a file that is in none of the folders below.">
          <select className="setting-select" value={policy?.outsideScope ?? 'ask'} disabled={!policy}
            onChange={(e) => void change({ outsideScope: e.target.value })}>
            <option value="ask">Stop and ask me</option>
            <option value="deny">Always refuse</option>
          </select>
        </Row>

        <Row label="Approval cards expire after" desc="An unanswered card is a no. Nothing is ever approved by waiting.">
          <select className="setting-select" value={String(policy?.approvalTtlSeconds ?? 300)} disabled={!policy}
            onChange={(e) => void change({ approvalTtlSeconds: Number(e.target.value) })}>
            <option value="60">1 minute</option><option value="120">2 minutes</option><option value="300">5 minutes</option>
            <option value="600">10 minutes</option><option value="1800">30 minutes</option>
          </select>
        </Row>

        {notice && (
          <p className="setting-desc" role="status" style={{ margin: '4px 0 0', color: notice.ok ? 'var(--text-2)' : 'var(--text-1)', fontWeight: notice.ok ? 400 : 600 }}>
            {notice.text}
          </p>
        )}
      </Card>

      <Card
        title="Approved folders"
        note="Agents work freely inside these. Your Sakhi workspace, Desktop, Documents, Downloads, Pictures, Music and Videos are approved to begin with; add others here. A whole drive or your entire home folder cannot be approved."
      >
        <Row label="Folders you added" side={false}>
          <PathList items={policy?.approvedRoots ?? []} placeholder="D:\\Projects\\my-app" addLabel="Approve folder"
            onChange={(next) => void change({ approvedRoots: next })} />
        </Row>
      </Card>

      <Card
        title="Restricted locations"
        note="Never read or changed by an agent or a paired phone, whatever else is approved or allowed. Always restricted: password and key stores, browser profiles, Windows' own secret stores, system folders, and Sakhi's own keys, policy and logs."
      >
        <Row label="Locations you fenced off" side={false}>
          <PathList items={policy?.restrictedPaths ?? []} placeholder="C:\\Users\\you\\Documents\\Private" addLabel="Restrict"
            onChange={(next) => void change({ restrictedPaths: next })} />
        </Row>
      </Card>

      <Card
        title="Scheduled tasks"
        note="A task that runs while you are away has nobody to ask, so anything high-risk is refused and reported as “needs you”. These decide the rest, and are read when the task runs — not when it was scheduled."
      >
        <Row label="Click, type and navigate" side>
          <Switch label="Scheduled tasks may click and type" on={policy?.scheduled.allowControl ?? true} disabled={!policy}
            onChange={(v) => void change({ scheduled: { allowControl: v } })} />
        </Row>
        <Row label="Create and change files" desc="Inside approved folders only." side>
          <Switch label="Scheduled tasks may change files" on={policy?.scheduled.allowWrites ?? true} disabled={!policy}
            onChange={(v) => void change({ scheduled: { allowWrites: v } })} />
        </Row>
        <Row label="Send and submit" desc="Forms, messages and anything else that leaves this computer." side>
          <Switch label="Scheduled tasks may send and submit" on={policy?.scheduled.allowCommit ?? true} disabled={!policy}
            onChange={(v) => void change({ scheduled: { allowCommit: v } })} />
        </Row>
      </Card>

      <Card
        title="What each agent may use"
        note="An agent can only call the tools listed for it — a request for anything else is refused by the gateway, not merely left out of its instructions. Click a tool to take it away from that agent; click again to give it back."
      >
        {(view?.agents ?? []).map((a) => {
          const denied = policy?.agents[a.id]?.denyTools ?? [];
          const toolsOf = a.tools === '*' ? [...new Set((view?.operations ?? []).map((o) => o.tool))] : a.tools;
          return (
            <Row key={a.id} label={a.title} desc={a.tools === '*' ? 'General-purpose: every tool, including connected apps.' : a.connectionTools ? 'Also receives connected-app tools.' : undefined} side={false}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {toolsOf.map((t) => {
                  const off = denied.includes(t);
                  return (
                    <button key={t} type="button" style={{ ...(off ? chipOff : chip), cursor: 'pointer' }} aria-pressed={!off}
                      title={off ? `Give ${t} back to ${a.title}` : `Take ${t} away from ${a.title}`}
                      onClick={() => void change({ agents: { [a.id]: { denyTools: off ? denied.filter((x) => x !== t) : [...denied, t] } } })}>
                      {t}
                    </button>
                  );
                })}
              </div>
            </Row>
          );
        })}
      </Card>

      <Card
        title="Rules for individual actions"
        note="Make any action stricter. Only low- and medium-risk actions can be set to run without asking; high-risk ones cannot be loosened here."
      >
        {byTool.map(([tool, ops]) => (
          <details key={tool} style={{ borderTop: '1px solid var(--line, #1f1f1f)', padding: '8px 0' }}>
            <summary style={{ cursor: 'pointer', fontSize: 13.5, fontWeight: 600, color: 'var(--text-1)' }}>
              {tool} <span style={{ fontWeight: 400, color: 'var(--text-3)' }}>· {ops.length} actions
                {ops.some((o) => policy?.overrides[o.key]) ? ` · ${ops.filter((o) => policy?.overrides[o.key]).length} customised` : ''}</span>
            </summary>
            {ops.map((o) => (
              <Row key={o.key} label={o.operation} desc={`${o.does} · ${o.risk} risk`} side>
                <select className="setting-select" value={policy?.overrides[o.key] ?? 'default'}
                  onChange={(e) => void change({ overrides: { [o.key]: e.target.value } })}>
                  {(['default', 'ask', 'deny', ...(o.loosenable ? ['allow'] : [])] as string[]).map((r) => (
                    <option key={r} value={r}>{RULE_LABEL[r]}</option>
                  ))}
                </select>
              </Row>
            ))}
          </details>
        ))}
      </Card>

      {connectors.length > 0 && (
        <Card
          title="Connected apps"
          note="A connected app describes its own actions, and that description is not taken on trust: an action only runs unasked when it says it is read-only and its name is a plain read as well. Anything that names a delete always asks."
        >
          {connectors.map((id) => (
            <Row key={id} label={id} side>
              <select className="setting-select" value={policy?.connectors[id]?.mode ?? 'trust-reads'}
                onChange={(e) => void change({ connectors: { [id]: { mode: e.target.value } } })}>
                <option value="trust-reads">Reads run, changes ask</option>
                <option value="ask">Ask for everything</option>
                <option value="blocked">Blocked</option>
              </select>
            </Row>
          ))}
        </Card>
      )}

      <Card
        title="Allowed for this session"
        note="Actions you ticked “don't ask again” for. They last until Sakhi restarts, cover that one action only, and are never offered for anything high-risk."
      >
        {(status?.sessionGrants ?? []).length === 0 ? (
          <Row label="Nothing is pre-approved" desc="Every action that needs approval will ask." side />
        ) : (
          <>
            {status!.sessionGrants.map((g) => (
              <Row key={g.key} label={g.label} desc={`Since ${new Date(g.since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`} side>
                <button className="btn-secondary" onClick={() => void security.revokeGrant(g.key).then((r) => setStatus((s) => (s ? { ...s, sessionGrants: r.grants } : s)))}>
                  Revoke
                </button>
              </Row>
            ))}
            <Row label="Revoke all" side>
              <button className="btn-danger" onClick={() => void security.revokeGrant('*').then((r) => setStatus((s) => (s ? { ...s, sessionGrants: r.grants } : s)))}>
                Revoke all
              </button>
            </Row>
          </>
        )}
      </Card>
    </>
  );
};

export default SecureGatewaySettings;
