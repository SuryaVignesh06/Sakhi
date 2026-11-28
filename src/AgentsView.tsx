import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, MessageSquare, Pause, Pencil, Play, Plus, Trash2, Wrench, X } from 'lucide-react';
import { AgentOrb } from './components/ui/AgentOrb';
import { ROSTER, type RosterAgent } from './agentRoster';
import { PRESETS, colorOf, customAgentKey, pairFromHex, setAgentColor, useAgentColors, type OrbColors } from './agentColors';
import {
  createCustomAgent, deleteCustomAgent, listCustomAgents, updateCustomAgent, type CustomAgent,
} from './api';
import { SecurityMap, type MapAgent } from './security/SecurityMap';
import { SecurityCenter } from './security/SecurityCenter';
import { useTrust } from './security/trustApi';
import { AgentActivity } from './security/ScreenMonitor';
import './components/chat-extras/extras.css';
import './AgentsView.css';

/**
 * Your agents.
 *
 * The built-in agents are tiles named exactly as the chat names them when it
 * assigns one (both read agentRoster.ts). Clicking a tile opens a card beside
 * it with what the agent does, the tools it can use and things to try.
 *
 * Make your own by giving it a name and describing, in your own words, how it
 * should work. That description is its whole brief. It gets every tool
 * Sakhi has, it is chosen automatically when a request fits what you
 * described, and you can call it by name: "@Email Writer reply to Sam".
 *
 * Above them all sits Security: the agent every request passes before it
 * reaches any of these, drawn with a line to each one and a line from each
 * one on to the gateway that checks every tool call. Opening it is where the
 * PIN, Owner-only voice, Guest Voice Mode and the rules live.
 */

const EXAMPLES: { name: string; description: string }[] = [
  {
    name: 'Email Writer',
    description:
      'Writes emails for me. Keep them short and warm, never more than five sentences. ' +
      'Match the formality of whoever I am writing to, and always end with a clear next step.',
  },
  {
    name: 'Study Buddy',
    description:
      'Helps me study. Explain things simply first, then quiz me with three questions. ' +
      'If I get one wrong, explain why before moving on. Keep the tone encouraging.',
  },
  {
    name: 'Tidy Up',
    description:
      'Keeps my computer organised. When I ask, look through my Downloads and Desktop, ' +
      'tell me what is cluttering them, then organise them — never delete anything.',
  },
];

interface Draft { id?: string; name: string; description: string }

type Selected =
  | { kind: 'system'; agent: RosterAgent; rect: DOMRect }
  | { kind: 'custom'; agent: CustomAgent; rect: DOMRect };

const CARD_W = 380;

/**
 * Pick an agent's colour: ten presets and a free choice. The choice is used
 * everywhere the agent appears — its tile, this card, and the chip in the
 * chat that shows which agent is working.
 */
function ColorPicker({ value, onPick, onReset }: { value: OrbColors; onPick: (c: OrbColors) => void; onReset?: () => void }) {
  return (
    <div className="ag-colors" role="radiogroup" aria-label="Agent colour">
      {PRESETS.map((p) => {
        const on = p.colors[1].toLowerCase() === value[1].toLowerCase();
        return (
          <button
            key={p.name}
            type="button"
            role="radio"
            aria-checked={on}
            className={`ag-swatch ${on ? 'is-on' : ''}`}
            style={{ background: `linear-gradient(135deg, ${p.colors[0]}, ${p.colors[1]})` }}
            onClick={() => onPick(p.colors)}
            title={p.name}
            aria-label={p.name}
          />
        );
      })}
      <label className="ag-swatch ag-swatch--custom" title="Any colour">
        <input type="color" value={value[1]} onChange={(e) => onPick(pairFromHex(e.target.value))} aria-label="Choose any colour" />
      </label>
      {onReset && <button type="button" className="ag-color-reset" onClick={onReset}>Default</button>}
    </div>
  );
}

/**
 * The detail card, opened beside the tile that was clicked: to its right when
 * there is room, else to its left, else below — always inside the window.
 * Portalled so no scroll container can clip it.
 */
function AgentCard({
  sel, onClose, onTry, onEdit, onToggle, onRemove, overrides,
}: {
  sel: Selected;
  overrides: Record<string, OrbColors>;
  onClose: () => void;
  onTry: (name: string, prompt?: string) => void;
  onEdit: (a: CustomAgent) => void;
  onToggle: (a: CustomAgent) => void;
  onRemove: (a: CustomAgent) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = sel.rect;
    const h = el.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left: number;
    let top: number;
    if (r.right + 12 + CARD_W <= vw - 12) { left = r.right + 12; top = r.top; }
    else if (r.left - 12 - CARD_W >= 12) { left = r.left - 12 - CARD_W; top = r.top; }
    else { left = Math.min(Math.max(12, r.left), vw - CARD_W - 12); top = r.bottom + 10; }
    top = Math.min(Math.max(12, top), vh - h - 12);
    setPos({ left, top });
  }, [sel]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (ref.current?.contains(t) || t.closest?.('.ag-tile') || t.closest?.('.sec-node')) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  const system = sel.kind === 'system' ? sel.agent : null;
  const custom = sel.kind === 'custom' ? sel.agent : null;
  const title = system ? system.title : custom!.name;
  const colorKey = system ? system.name : customAgentKey(custom!.name);
  const colors = colorOf(colorKey, overrides, title);

  return createPortal(
    <div
      ref={ref}
      className="ag-pop sk-glass"
      role="dialog"
      aria-label={`${title} agent`}
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? 0, width: CARD_W, visibility: pos ? 'visible' : 'hidden' }}
    >
      <div className="ag-pop-head">
        <span className="ag-pop-orb" aria-hidden="true">
          <AgentOrb fill agentState="talking" colors={colors} />
        </span>
        <div className="ag-pop-titles">
          <h3>{title}</h3>
          <span>{system ? system.role : custom!.status === 'paused' ? 'Paused · your agent' : 'Your agent'}</span>
        </div>
        <button type="button" className="ag-pop-x" onClick={onClose} aria-label="Close"><X size={15} /></button>
      </div>

      <div className="ag-pop-label">What it does</div>
      <p className="ag-pop-desc">{system ? system.description : custom!.instructions}</p>

      {system && (
        <>
          <div className="ag-pop-label">Abilities</div>
          <div className="ag-pop-tags">
            {system.capabilities.map((c) => <span key={c} className="ag-pop-tag">{c}</span>)}
          </div>
          <div className="ag-pop-label"><Wrench size={11} /> Tools it can use</div>
          <div className="ag-pop-tags">
            {system.tools.map((t) => <code key={t} className="ag-pop-tool">{t}</code>)}
          </div>
          {system.examples.length > 0 && (
            <>
              <div className="ag-pop-label"><MessageSquare size={11} /> Try asking</div>
              <div className="ag-pop-examples">
                {system.examples.map((ex) => (
                  <button key={ex} type="button" onClick={() => { onTry(title, ex); onClose(); }}>{ex}</button>
                ))}
              </div>
            </>
          )}
        </>
      )}

      <div className="ag-pop-label">Colour</div>
      <ColorPicker
        value={colors}
        onPick={(c) => setAgentColor(colorKey, c)}
        onReset={overrides[colorKey] ? () => setAgentColor(colorKey, null) : undefined}
      />

      <div className="ag-pop-foot">
        {custom && (
          <>
            <button type="button" className="ag-icon" onClick={() => { onEdit(custom); onClose(); }} aria-label="Edit" title="Edit"><Pencil size={14} /></button>
            <button type="button" className="ag-icon" onClick={() => onToggle(custom)} aria-label={custom.status === 'active' ? 'Pause' : 'Resume'} title={custom.status === 'active' ? 'Pause' : 'Resume'}>
              {custom.status === 'active' ? <Pause size={14} /> : <Play size={14} />}
            </button>
            <button type="button" className="ag-icon ag-danger" onClick={() => { onRemove(custom); onClose(); }} aria-label="Delete" title="Delete"><Trash2 size={14} /></button>
          </>
        )}
        <button
          type="button"
          className="ag-primary ag-sm ag-pop-go"
          disabled={Boolean(custom && custom.status === 'paused')}
          onClick={() => { onTry(title); onClose(); }}
        >
          Chat with {title} <ArrowUpRight size={14} />
        </button>
      </div>
    </div>,
    document.body
  );
}

export default function AgentsView({ onTry, onOpenLogs }: { onTry: (name: string, prompt?: string) => void; onOpenLogs?: () => void }) {
  const { status: trust } = useTrust();
  const [securityOpen, setSecurityOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'all' | 'system' | 'custom'>('all');
  const [agents, setAgents] = useState<CustomAgent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState<Selected | null>(null);
  const overrides = useAgentColors();
  const [draftColor, setDraftColor] = useState<OrbColors | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const closeCard = useCallback(() => setSelected(null), []);

  const refresh = useCallback(async () => {
    try {
      const next = await listCustomAgents();
      /* Unchanged on most polls: keep the same array so nothing re-lays out. */
      setAgents((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  /* An agent made anywhere — this page, Settings, a phone, a chat — joins the
     Security map without a reload: re-read when one is saved through the app,
     when the window comes back, and every few seconds while it is shown. */
  useEffect(() => {
    const again = () => { if (!document.hidden) void refresh(); };
    const t = setInterval(again, 10_000);
    window.addEventListener('focus', again);
    window.addEventListener('sakhi:agents-changed', again);
    return () => { clearInterval(t); window.removeEventListener('focus', again); window.removeEventListener('sakhi:agents-changed', again); };
  }, [refresh]);
  useEffect(() => { if (draft) nameRef.current?.focus(); }, [draft?.id, Boolean(draft)]);

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      if (draft.id) await updateCustomAgent(draft.id, { name: draft.name, description: draft.description });
      else await createCustomAgent(draft.name, draft.description);
      if (draftColor) setAgentColor(customAgentKey(draft.name), draftColor);
      setDraftColor(null);
      setDraft(null);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (a: CustomAgent) => {
    try {
      await updateCustomAgent(a.id, { status: a.status === 'active' ? 'paused' : 'active' });
      await refresh();
    } catch (e) { setError((e as Error).message); }
  };

  const remove = async (a: CustomAgent) => {
    if (!window.confirm(`Delete "${a.name}"? This cannot be undone.`)) return;
    try {
      await deleteCustomAgent(a.id);
      await refresh();
    } catch (e) { setError((e as Error).message); }
  };

  const canSave = Boolean(draft && draft.name.trim().length >= 2 && draft.description.trim().length >= 10 && !saving);

  /* Every agent Security stands in front of: the built-in ones and yours. */
  const mapAgents: MapAgent[] = [
    ...ROSTER.map((sa) => ({
      key: `system:${sa.name}`, title: sa.title, colors: colorOf(sa.name, overrides),
      onPick: (rect: DOMRect) => setSelected((cur) => (cur?.kind === 'system' && cur.agent.name === sa.name ? null : { kind: 'system', agent: sa, rect })),
    })),
    ...agents.map((a) => ({
      key: `custom:${a.id}`, title: a.name, colors: colorOf(customAgentKey(a.name), overrides, a.name), paused: a.status === 'paused', custom: true,
      onPick: (rect: DOMRect) => setSelected((cur) => (cur?.kind === 'custom' && cur.agent.id === a.id ? null : { kind: 'custom', agent: a, rect })),
    })),
  ];
  const selectedKey = selected ? (selected.kind === 'system' ? `system:${selected.agent.name}` : `custom:${selected.agent.id}`) : null;

  const pick = (e: React.MouseEvent<HTMLButtonElement>, next: Selected | null) => {
    setSelected(next ? { ...next, rect: e.currentTarget.getBoundingClientRect() } as Selected : null);
  };

  return (
    <div className="ag-root" onScroll={closeCard}>
      <div className="ag-container">
        <header className="ag-head">
          <div className="ag-head-text">
            <h1 className="ag-title">Agents</h1>
            <p className="ag-sub">
              Sakhi picks the right agent for each request — the chat shows which one is working. Tap an agent to see
              what it does, or make your own and call it with <code>@Name</code>.
            </p>
          </div>
          {!draft && (
            <button type="button" className="ag-new" onClick={() => setDraft({ name: '', description: '' })}>
              <Plus size={16} strokeWidth={2.2} /> New agent
            </button>
          )}
        </header>

      {error && (
        <div className="ag-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss"><X size={14} /></button>
        </div>
      )}

      <div className="ag-section-head">
        <h2 className="ag-section-title">Security</h2>
        <span className="ag-section-badge">In front of every agent</span>
        <button type="button" className="ag-ghost ag-sm ag-sec-open" onClick={() => setSecurityOpen(true)}>Open Security</button>
      </div>
      <SecurityMap
        agents={mapAgents}
        trust={trust}
        selectedKey={selectedKey}
        onOpen={() => setSecurityOpen(true)}
        onOpenLogs={onOpenLogs}
      />

      <div className="ag-tabs-nav" role="tablist">
        <button type="button" className={`ag-tab-btn ${activeTab === 'all' ? 'is-active' : ''}`} onClick={() => setActiveTab('all')}>
          All ({ROSTER.length + agents.length})
        </button>
        <button type="button" className={`ag-tab-btn ${activeTab === 'system' ? 'is-active' : ''}`} onClick={() => setActiveTab('system')}>
          Built-in ({ROSTER.length})
        </button>
        <button type="button" className={`ag-tab-btn ${activeTab === 'custom' ? 'is-active' : ''}`} onClick={() => setActiveTab('custom')}>
          Yours ({agents.length})
        </button>
      </div>

      {draft && (
        <section className="ag-editor sk-glass" aria-label={draft.id ? 'Edit agent' : 'New agent'}>
          <div className="ag-editor-row">
            <span className="ag-editor-orb" aria-hidden="true">
              <AgentOrb fill agentState="thinking" colors={draftColor ?? colorOf(customAgentKey(draft.name || 'agent'), overrides, draft.name || 'agent')} />
            </span>
            <input
              ref={nameRef}
              className="ag-name-input"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              placeholder="Name it — e.g. Email Writer"
              maxLength={40}
              aria-label="Agent name"
            />
          </div>

          <label className="ag-label">Colour</label>
          <ColorPicker
            value={draftColor ?? colorOf(customAgentKey(draft.name || 'agent'), overrides, draft.name || 'agent')}
            onPick={setDraftColor}
          />

          <label className="ag-label" htmlFor="ag-desc">How should it work?</label>
          <textarea
            id="ag-desc"
            className="ag-desc"
            value={draft.description}
            onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            placeholder="Describe it the way you'd brief a person: what it's for, how it should behave, what it should always or never do, how its replies should sound."
            rows={6}
          />

          {!draft.id && !draft.description && (
            <div className="ag-examples">
              <span>Start from an example:</span>
              {EXAMPLES.map((ex) => (
                <button key={ex.name} type="button" onClick={() => setDraft({ ...draft, name: draft.name || ex.name, description: ex.description })}>
                  {ex.name}
                </button>
              ))}
            </div>
          )}

          <div className="ag-editor-foot">
            <button type="button" className="ag-ghost" onClick={() => setDraft(null)}>Cancel</button>
            <button type="button" className="ag-primary" disabled={!canSave} onClick={save}>
              {saving ? 'Saving…' : draft.id ? 'Save changes' : 'Create agent'}
            </button>
          </div>
        </section>
      )}

      {(activeTab === 'all' || activeTab === 'system') && (
        <div className="ag-section">
          <div className="ag-section-head">
            <h2 className="ag-section-title">Built-in agents</h2>
            <span className="ag-section-badge">Picked automatically</span>
          </div>
          <ul className="ag-tiles">
            {ROSTER.map((sa) => {
              const on = selected?.kind === 'system' && selected.agent.name === sa.name;
              return (
                <li key={sa.name}>
                  <button
                    type="button"
                    className={`ag-tile sk-glass ${on ? 'is-on' : ''}`}
                    aria-expanded={on}
                    onClick={(e) => pick(e, on ? null : { kind: 'system', agent: sa, rect: null as unknown as DOMRect })}
                  >
                    <span className="ag-tile-orb" aria-hidden="true">
                      <AgentOrb fill still={!on} agentState={on ? 'talking' : null} colors={colorOf(sa.name, overrides)} />
                    </span>
                    <span className="ag-tile-name">{sa.title}</span>
                    <span className="ag-tile-role">{sa.role}</span>
                    <span className="ag-tile-caps">
                      {sa.capabilities.slice(0, 3).map((c) => <i key={c}>{c}</i>)}
                    </span>
                    <span className="ag-tile-more">{on ? 'Showing what it does' : 'See what it does'} <ArrowUpRight size={12} /></span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {(activeTab === 'all' || activeTab === 'custom') && (
        <div className="ag-section" style={{ marginTop: activeTab === 'all' ? 36 : 0 }}>
          <div className="ag-section-head">
            <h2 className="ag-section-title">Your agents</h2>
            <span className="ag-section-badge">{agents.length} created</span>
          </div>

          {loading ? (
            <p className="ag-empty">Loading your agents…</p>
          ) : agents.length === 0 && !draft ? (
            <div className="ag-empty-card sk-glass">
              <p className="ag-empty-title">No custom agents yet</p>
              <p className="ag-empty">Make one for anything you do often — writing, studying, tidying files, research in a certain style.</p>
              <button type="button" className="ag-new" onClick={() => setDraft({ name: '', description: '' })}>
                <Plus size={16} strokeWidth={2.2} /> New agent
              </button>
            </div>
          ) : (
            <ul className="ag-tiles">
              {agents.map((a) => {
                const on = selected?.kind === 'custom' && selected.agent.id === a.id;
                return (
                  <li key={a.id}>
                    <button
                      type="button"
                      className={`ag-tile sk-glass ${on ? 'is-on' : ''} ${a.status === 'paused' ? 'is-paused' : ''}`}
                      aria-expanded={on}
                      onClick={(e) => pick(e, on ? null : { kind: 'custom', agent: a, rect: null as unknown as DOMRect })}
                    >
                      <span className="ag-tile-orb" aria-hidden="true">
                        <AgentOrb fill still={!on} agentState={on ? 'talking' : null} colors={colorOf(customAgentKey(a.name), overrides, a.name)} />
                      </span>
                      <span className="ag-tile-name">{a.name}</span>
                      <span className="ag-tile-role">{a.status === 'paused' ? 'Paused' : a.instructions}</span>
                      <span className="ag-tile-caps"><i>Your agent</i><i>Every tool</i></span>
                      <span className="ag-tile-more">{on ? 'Showing what it does' : 'See what it does'} <ArrowUpRight size={12} /></span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      <AgentActivity onOpenLogs={onOpenLogs} />
      {securityOpen && (
        <SecurityCenter
          onClose={() => setSecurityOpen(false)}
          onOpenLogs={onOpenLogs ? () => { setSecurityOpen(false); onOpenLogs(); } : undefined}
          initialTab={trust?.pending.length ? 'overview' : undefined}
        />
      )}

      {selected && (
        <AgentCard
          sel={selected}
          overrides={overrides}
          onClose={closeCard}
          onTry={onTry}
          onEdit={(a) => setDraft({ id: a.id, name: a.name, description: a.instructions })}
          onToggle={(a) => { void toggle(a); setSelected(null); }}
          onRemove={(a) => void remove(a)}
        />
      )}
      </div>
    </div>
  );
}

