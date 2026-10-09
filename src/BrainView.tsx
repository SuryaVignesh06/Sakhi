import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus, Search, Network, FileText, Link2, Hash, Trash2, CalendarDays, Eye, Pencil, ArrowUpRight, X,
  RefreshCw, ExternalLink, FolderPlus, MessagesSquare, FolderGit2, ListChecks, Brain as BrainIcon, CalendarClock,
  ZoomIn, ZoomOut, RotateCcw, Pause, Play, Sparkles, Filter,
} from 'lucide-react';
import { apiUrl } from './api';
import { connect, type Note } from './connect/api';
import { useSharedWorkspace } from './connect/WorkspaceContext';
import { Markdown } from './AssistantStream';
import './BrainView.css';

/**
 * Brain — an interconnected second brain in the spirit of Obsidian.
 *
 * All chats, projects, tasks, events, and notes are unified into a live knowledge
 * graph, and synced bidirectionally with an Obsidian vault.
 */

const WIKI = /\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|([^\]\n]+))?\]\]/g;
const TAG = /(^|\s)#([\p{L}\d][\p{L}\d_\-/]*)/gu;

const norm = (s: string) => s.trim().toLowerCase();

function linksOf(content: string): string[] {
  const out = new Set<string>();
  for (const m of content.matchAll(WIKI)) out.add(m[1].trim());
  return [...out];
}

function tagsOf(content: string): string[] {
  const out = new Set<string>();
  for (const m of content.matchAll(TAG)) out.add(m[2].toLowerCase());
  return [...out];
}

/** [[Target|Alias]] → a link the preview can intercept. */
function withNoteLinks(content: string): string {
  return content.replace(WIKI, (_m, target: string, alias?: string) =>
    `[${(alias ?? target).trim()}](sakhi-note:${encodeURIComponent(target.trim())})`);
}

type Mode = 'graph' | 'edit' | 'read';

type Kind = 'note' | 'chat' | 'project' | 'task' | 'event' | 'memory' | 'day';
export type DomainCategory = 'tech' | 'study' | 'project' | 'research' | 'personal' | 'general';
interface ServerNode {
  id: string;
  kind: Kind;
  title: string;
  snippet: string;
  updatedAt: string;
  rel?: string;
  domain?: DomainCategory;
  domainLabel?: string;
  topics?: string[];
}
interface ServerGraph {
  nodes: ServerNode[];
  links: { from: string; to: string; kind: string }[];
  vault: { path: string | null; lastSync: string | null; error: string | null; files: number };
}
interface Vaults { vaults: { path: string; name: string; open: boolean }[]; current: string | null; suggested: string }

const DOMAINS: { id: DomainCategory; label: string; icon: string }[] = [
  { id: 'tech', label: 'Tech & Code', icon: '💻' },
  { id: 'study', label: 'Study & Learning', icon: '📚' },
  { id: 'project', label: 'Projects & Build', icon: '🚀' },
  { id: 'research', label: 'Research & Science', icon: '🔬' },
  { id: 'personal', label: 'Personal & Life', icon: '👤' },
];

const KINDS: { kind: Kind; label: string; color: string; Icon: typeof FileText }[] = [
  { kind: 'note', label: 'Notes', color: '#b8a8ff', Icon: FileText },
  { kind: 'chat', label: 'Chats', color: '#38bdf8', Icon: MessagesSquare },
  { kind: 'project', label: 'Projects', color: '#f472b6', Icon: FolderGit2 },
  { kind: 'task', label: 'Tasks', color: '#4ade80', Icon: ListChecks },
  { kind: 'event', label: 'Events', color: '#fbbf24', Icon: CalendarClock },
  { kind: 'memory', label: 'Memory', color: '#fb7185', Icon: BrainIcon },
  { kind: 'day', label: 'Timeline', color: '#94a3b8', Icon: CalendarDays },
];
const KIND_COLOR = Object.fromEntries(KINDS.map((k) => [k.kind, k.color])) as Record<string, string>;

async function brainApi<T>(p: string, body?: unknown): Promise<T> {
  const r = await fetch(apiUrl(`/api/brain/${p}`), body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `Brain request failed (${r.status})`);
  return j as T;
}

const ago = (iso: string | null) => {
  if (!iso) return 'not yet';
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

export default function BrainView() {
  const ws = useSharedWorkspace();
  const notes = ws?.notes ?? [];
  const [activeId, setActiveId] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('graph');
  const [query, setQuery] = useState('');
  const [graphSearch, setGraphSearch] = useState('');
  const [isPaused, setIsPaused] = useState(false);
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ id: string; title: string; content: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saveTimer = useRef<number | null>(null);
  const controlsRef = useRef<{ zoomIn: () => void; zoomOut: () => void; resetView: () => void } | null>(null);

  /* Everything Sakhi knows — chats, projects, tasks, memories — comes
     from the server's brain, which also mirrors it into Obsidian. */
  const [brain, setBrain] = useState<ServerGraph | null>(null);
  const [kinds, setKinds] = useState<Set<Kind>>(() => new Set(KINDS.map((k) => k.kind)));
  const [domainFilter, setDomainFilter] = useState<DomainCategory | null>(null);
  const [picked, setPicked] = useState<ServerNode | null>(null);
  const [vaults, setVaults] = useState<Vaults | null>(null);
  const [syncing, setSyncing] = useState(false);
  const loadBrain = useCallback(() => brainApi<ServerGraph>('graph').then(setBrain).catch(() => {}), []);
  useEffect(() => { void loadBrain(); const t = window.setInterval(loadBrain, 30_000); return () => window.clearInterval(t); }, [loadBrain]);
  useEffect(() => { const t = window.setTimeout(loadBrain, 1200); return () => window.clearTimeout(t); }, [notes.length, loadBrain]);

  const chooseVault = async (path: string | null) => {
    setSyncing(true);
    try { await brainApi('vault', { path }); setVaults(null); await loadBrain(); }
    catch (e) { setError((e as Error).message); }
    finally { setSyncing(false); }
  };
  const syncNow = async () => {
    setSyncing(true);
    try { await brainApi('sync', {}); await loadBrain(); } catch (e) { setError((e as Error).message); } finally { setSyncing(false); }
  };
  const openInObsidian = (rel?: string) => brainApi('open', { rel }).catch((e) => setError((e as Error).message));
  const vault = brain?.vault;

  const byTitle = useMemo(() => {
    const m = new Map<string, Note>();
    for (const n of notes) m.set(norm(n.title), n);
    return m;
  }, [notes]);

  const active = notes.find((n) => n.id === activeId) ?? null;

  /* Open the most recent note on first load. */
  useEffect(() => {
    if (!activeId && notes.length) setActiveId([...notes].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0].id);
  }, [notes, activeId]);

  /* The editor holds its own copy; a sync from another device only replaces
     it when this note is not being typed into. */
  useEffect(() => {
    if (!active) { setDraft(null); return; }
    setDraft((d) => (d && d.id === active.id && saveTimer.current ? d : { id: active.id, title: active.title, content: active.content }));
  }, [active?.id, active?.updatedAt]);

  const apply = (note: Note, op: 'created' | 'updated') =>
    ws?.apply({ entityType: 'note', entityId: note.id, operation: op, payload: note });

  const persist = useCallback((d: { id: string; title: string; content: string }) => {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(async () => {
      saveTimer.current = null;
      try {
        const { note } = await connect.updateNote(d.id, { title: d.title.trim() || 'Untitled', content: d.content });
        apply(note, 'updated');
      } catch (e) { setError((e as Error).message); }
    }, 600);
  }, [ws]);

  const edit = (patch: Partial<{ title: string; content: string }>) => {
    if (!draft) return;
    const next = { ...draft, ...patch };
    setDraft(next);
    persist(next);
  };

  const create = async (title: string, content?: string) => {
    try {
      const { note } = await connect.createNote({ title, content: content ?? `# ${title}\n\n` });
      apply(note, 'created');
      setActiveId(note.id);
      setMode('edit');
      return note;
    } catch (e) { setError((e as Error).message); return null; }
  };

  const openTitle = async (title: string) => {
    const hit = byTitle.get(norm(title));
    if (hit) { setActiveId(hit.id); setMode('edit'); return; }
    await create(title.trim());
  };

  const remove = async (n: Note) => {
    if (!window.confirm(`Delete “${n.title}”? Links to it will point to an empty note.`)) return;
    try {
      await connect.deleteNote(n.id);
      ws?.apply({ entityType: 'note', entityId: n.id, operation: 'deleted', payload: { id: n.id } });
      setActiveId(null);
    } catch (e) { setError((e as Error).message); }
  };

  const today = async () => {
    const t = new Date();
    const title = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
    const hit = byTitle.get(norm(title));
    if (hit) { setActiveId(hit.id); setMode('edit'); return; }
    await create(title, `# ${t.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}\n\n## Tasks\n- \n\n## Notes\n\n#daily`);
  };

  /* ── the vault's structure ── */
  const graph = useMemo(() => {
    const links = new Map<string, string[]>(); // note id → target titles
    const back = new Map<string, Note[]>();    // normalised title → notes linking to it
    const tags = new Map<string, number>();
    for (const n of notes) {
      const out = linksOf(n.content);
      links.set(n.id, out);
      for (const t of out) {
        const k = norm(t);
        back.set(k, [...(back.get(k) ?? []), n]);
      }
      for (const t of tagsOf(n.content)) tags.set(t, (tags.get(t) ?? 0) + 1);
    }
    return { links, back, tags };
  }, [notes]);

  const shown = useMemo(() => {
    const q = norm(query);
    return [...notes]
      .filter((n) => !tagFilter || tagsOf(n.content).includes(tagFilter))
      .filter((n) => !q || n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [notes, query, tagFilter]);

  const backlinks = active ? (graph.back.get(norm(active.title)) ?? []).filter((n) => n.id !== active.id) : [];
  const outgoing = active ? graph.links.get(active.id) ?? [] : [];
  const activeTags = active ? tagsOf(draft?.content ?? active.content) : [];

  /* Unlinked mentions: notes that name this one in plain text without a link. */
  const mentions = useMemo(() => {
    if (!active || active.title.length < 3) return [];
    const t = norm(active.title);
    return notes.filter((n) => n.id !== active.id && n.content.toLowerCase().includes(t)
      && !linksOf(n.content).some((l) => norm(l) === t)).slice(0, 8);
  }, [notes, active]);

  const graphItems = useMemo(() => {
    const items: { id: string; title: string; kind: string; ghost?: boolean }[] = (brain?.nodes ?? [])
      .filter((n) => kinds.has(n.kind))
      .filter((n) => !domainFilter || n.domain === domainFilter)
      .map((n) => ({ id: n.id, title: n.title, kind: n.kind }));
    /* Notes typed since the last server read, and [[links]] to notes not
       written yet (faded), come from the live workspace. */
    const have = new Set(items.map((i) => i.id));
    if (kinds.has('note') && !domainFilter) {
      for (const n of notes) if (!have.has(`note:${n.id}`)) items.push({ id: `note:${n.id}`, title: n.title, kind: 'note' });
      for (const n of notes) for (const t of graph.links.get(n.id) ?? []) {
        if (!byTitle.has(norm(t)) && !items.some((i) => i.id === `ghost:${t}`)) items.push({ id: `ghost:${t}`, title: t, kind: 'note', ghost: true });
      }
    }
    return items;
  }, [brain, kinds, domainFilter, notes, graph.links, byTitle]);

  const graphEdges = useMemo(() => {
    const ids = new Set(graphItems.map((i) => i.id));
    const edges: [string, string][] = (brain?.links ?? []).filter((l) => ids.has(l.from) && ids.has(l.to)).map((l) => [l.from, l.to]);
    for (const n of notes) for (const t of graph.links.get(n.id) ?? []) {
      const target = byTitle.get(norm(t));
      const to = target ? `note:${target.id}` : `ghost:${t}`;
      if (ids.has(`note:${n.id}`) && ids.has(to)) edges.push([`note:${n.id}`, to]);
    }
    return edges;
  }, [brain, graphItems, notes, graph.links, byTitle]);

  const matchCount = useMemo(() => {
    if (!graphSearch.trim()) return 0;
    const q = graphSearch.trim().toLowerCase();
    return graphItems.filter((i) => i.title.toLowerCase().includes(q)).length;
  }, [graphItems, graphSearch]);

  /* ── [[ autocomplete ── */
  const taRef = useRef<HTMLTextAreaElement>(null);
  const [suggest, setSuggest] = useState<{ q: string; at: number } | null>(null);
  const onType = (value: string) => {
    edit({ content: value });
    const caret = taRef.current?.selectionStart ?? value.length;
    const m = value.slice(0, caret).match(/\[\[([^\]\n]*)$/);
    setSuggest(m ? { q: m[1], at: caret - m[1].length } : null);
  };
  const suggestions = suggest
    ? notes.filter((n) => n.id !== active?.id && n.title.toLowerCase().includes(norm(suggest.q))).slice(0, 6)
    : [];
  const pick = (title: string) => {
    if (!draft || !suggest) return;
    const c = draft.content;
    const caret = taRef.current?.selectionStart ?? c.length;
    const after = c.slice(caret).startsWith(']]') ? c.slice(caret + 2) : c.slice(caret);
    const next = `${c.slice(0, suggest.at)}${title}]]${after}`;
    edit({ content: next });
    setSuggest(null);
    requestAnimationFrame(() => {
      const pos = suggest.at + title.length + 2;
      taRef.current?.focus();
      taRef.current?.setSelectionRange(pos, pos);
    });
  };

  const onPreviewClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a');
    const href = a?.getAttribute('href') ?? '';
    if (href.startsWith('sakhi-note:')) {
      e.preventDefault();
      void openTitle(decodeURIComponent(href.slice('sakhi-note:'.length)));
    }
  };

  return (
    <div className={`br-root ${mode === 'graph' ? 'br-root--graph' : 'br-root--notes'}`}>
      {/* ── vault sidebar ── */}
      <aside className="br-vault">
        <div className="br-vault-head">
          <div className="br-brand">
            <Network size={20} className="br-brand-icon" />
            <h1>Sakhi Brain</h1>
            {vault?.path && (
              <span
                className="br-sync-indicator"
                title={`Connected to Obsidian (${vault.path.split(/[\\/]/).pop()})`}
                aria-label={`Connected to Obsidian (${vault.path.split(/[\\/]/).pop()})`}
              >
                <span className="br-sync-dot is-live" />
              </span>
            )}
          </div>
          <div className="br-vault-actions">
            <button
              type="button"
              className="br-icon"
              onClick={() => void syncNow()}
              title={vault?.path ? `Sync Obsidian vault now (${vault.path.split(/[\\/]/).pop()})` : 'Sync now'}
              aria-label="Sync Obsidian vault"
              disabled={syncing}
            >
              <RefreshCw size={14} className={syncing ? 'animate-spin' : ''} />
            </button>
            <button type="button" className="br-icon" onClick={() => void today()} title="Today's note" aria-label="Today's note"><CalendarDays size={16} /></button>
            <button type="button" className="br-icon br-icon--primary" onClick={() => void create(`Untitled ${notes.length + 1}`)} title="New note" aria-label="New note"><Plus size={16} /></button>
          </div>
        </div>

        {/* Segmented Controller: Knowledge Graph vs Notes & Docs */}
        <div className="br-view-switcher" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'graph'}
            className={`br-switcher-btn ${mode === 'graph' ? 'is-active' : ''}`}
            onClick={() => setMode('graph')}
          >
            <Network size={14} />
            <span>Knowledge Graph</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode !== 'graph'}
            className={`br-switcher-btn ${mode !== 'graph' ? 'is-active' : ''}`}
            onClick={() => setMode(activeId ? 'edit' : 'read')}
          >
            <FileText size={14} />
            <span>Notes & Docs</span>
          </button>
        </div>

        {vaults ? (
          <div className="br-vault-pick" role="dialog" aria-label="Choose an Obsidian vault">
            <p>Sakhi writes your chats, projects, tasks, notes and memories into a <b>Sakhi</b> folder inside your vault, and keeps it in sync. Notes you edit in Obsidian come back here.</p>
            {vaults.vaults.map((v) => (
              <button key={v.path} type="button" className="br-link" onClick={() => void chooseVault(v.path)} disabled={syncing}>
                <span>{v.name}</span><small>{v.path}</small>
              </button>
            ))}
            <button type="button" className="br-link" onClick={() => void chooseVault(vaults.suggested)} disabled={syncing}>
              <span>+ New vault “Sakhi Brain”</span><small>{vaults.suggested} — open it in Obsidian with “Open folder as vault”</small>
            </button>
            <button type="button" className="br-muted-btn" onClick={() => setVaults(null)}>Cancel</button>
          </div>
        ) : null}

        {mode === 'graph' ? (
          /* Graph Mode Sidebar Widgets */
          <div className="br-graph-sidebar-section">
            <div className="br-side-block">
              <h3><Sparkles size={13} /> Graph Metrics</h3>
              <div className="br-metrics-grid">
                <div className="br-metric-tile">
                  <span className="br-metric-val">{brain?.nodes.length ?? graphItems.length}</span>
                  <span className="br-metric-lbl">Total Nodes</span>
                </div>
                <div className="br-metric-tile">
                  <span className="br-metric-val">{brain?.links.length ?? graphEdges.length}</span>
                  <span className="br-metric-lbl">Connections</span>
                </div>
              </div>
            </div>

            <div className="br-side-block">
              <h3><FileText size={13} /> Recent Notes</h3>
              <ul className="br-quick-notes">
                {notes.slice(0, 5).map((n) => (
                  <li key={n.id}>
                    <button
                      type="button"
                      className="br-quick-note-btn"
                      onClick={() => { setActiveId(n.id); setMode('edit'); }}
                    >
                      <span className="br-quick-note-title">{n.title || 'Untitled'}</span>
                      <small className="br-quick-note-ago">{ago(n.updatedAt)}</small>
                    </button>
                  </li>
                ))}
                {!notes.length && <li className="br-empty-hint">No notes created yet.</li>}
              </ul>
            </div>
          </div>
        ) : (
          /* Notes Mode Sidebar Widgets */
          <>
            <label className="br-search">
              <Search size={14} />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search notes..." />
              {query ? <button type="button" onClick={() => setQuery('')} aria-label="Clear"><X size={13} /></button> : null}
            </label>
            {graph.tags.size ? (
              <div className="br-tags">
                {[...graph.tags.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([t, n]) => (
                  <button key={t} type="button" className={`br-tag ${tagFilter === t ? 'is-on' : ''}`} onClick={() => setTagFilter(tagFilter === t ? null : t)}>
                    #{t}<small>{n}</small>
                  </button>
                ))}
              </div>
            ) : null}
            <ul className="br-list">
              {shown.map((n) => (
                <li key={n.id}>
                  <button type="button" className={`br-note ${n.id === activeId ? 'is-active' : ''}`} onClick={() => { setActiveId(n.id); setMode('edit'); }}>
                    <FileText size={14} />
                    <span className="br-note-title">{n.title || 'Untitled'}</span>
                    {(graph.back.get(norm(n.title))?.length ?? 0) > 0 ? <small className="br-note-links">{graph.back.get(norm(n.title))!.length}</small> : null}
                  </button>
                </li>
              ))}
              {!shown.length ? <li className="br-empty">{notes.length ? 'Nothing matches.' : 'No notes yet — start one and link ideas with [[double brackets]]. Your chats, projects and tasks are already in the graph.'}</li> : null}
            </ul>
          </>
        )}
      </aside>

      {/* ── main content area ── */}
      <main className="br-main">
        {error ? <div className="br-error" role="alert">{error}<button type="button" onClick={() => setError(null)} aria-label="Dismiss"><X size={13} /></button></div> : null}
        {mode === 'graph' ? (
          <div className="br-graph-container">
            {/* Floating Topbar over Canvas */}
            <div className="br-graph-overlay">
              <div className="br-graph-topbar">
                <div className="br-graph-search-wrap">
                  <Search size={14} className="br-graph-search-icon" />
                  <input
                    type="text"
                    className="br-graph-search-input"
                    value={graphSearch}
                    onChange={(e) => setGraphSearch(e.target.value)}
                    placeholder="Search graph nodes..."
                  />
                  {graphSearch ? (
                    <button type="button" className="br-graph-search-clear" onClick={() => setGraphSearch('')} aria-label="Clear graph search">
                      <X size={13} />
                    </button>
                  ) : null}
                  {graphSearch && matchCount > 0 ? (
                    <span className="br-graph-match-pill">{matchCount} match{matchCount === 1 ? '' : 'es'}</span>
                  ) : null}
                </div>

                <div className="br-graph-camera-controls">
                  <button
                    type="button"
                    className="br-graph-ctrl-btn"
                    onClick={() => controlsRef.current?.zoomIn()}
                    title="Zoom In"
                    aria-label="Zoom In"
                  >
                    <ZoomIn size={15} />
                  </button>
                  <button
                    type="button"
                    className="br-graph-ctrl-btn"
                    onClick={() => controlsRef.current?.zoomOut()}
                    title="Zoom Out"
                    aria-label="Zoom Out"
                  >
                    <ZoomOut size={15} />
                  </button>
                  <button
                    type="button"
                    className="br-graph-ctrl-btn"
                    onClick={() => controlsRef.current?.resetView()}
                    title="Fit & Reset Camera"
                    aria-label="Fit & Reset Camera"
                  >
                    <RotateCcw size={15} />
                  </button>
                  <button
                    type="button"
                    className={`br-graph-ctrl-btn ${isPaused ? 'is-active' : ''}`}
                    onClick={() => setIsPaused((p) => !p)}
                    title={isPaused ? 'Resume Physics' : 'Pause Physics'}
                    aria-label={isPaused ? 'Resume Physics' : 'Pause Physics'}
                  >
                    {isPaused ? <Play size={15} /> : <Pause size={15} />}
                  </button>
                </div>
              </div>

              {/* Category Filter Chips Bar */}
              <div className="br-kinds-bar">
                <button
                  type="button"
                  className={`br-kind-chip br-kind-chip--all ${kinds.size === KINDS.length ? 'is-on' : ''}`}
                  onClick={() => {
                    if (kinds.size === KINDS.length) setKinds(new Set(['note', 'chat', 'project']));
                    else setKinds(new Set(KINDS.map((k) => k.kind)));
                  }}
                >
                  <Filter size={11} />
                  <span>All</span>
                  <small>{brain?.nodes.length ?? graphItems.length}</small>
                </button>
                {KINDS.map(({ kind, label, color }) => {
                  const n = brain?.nodes.filter((x) => x.kind === kind).length ?? 0;
                  const on = kinds.has(kind);
                  return (
                    <button
                      key={kind}
                      type="button"
                      className={`br-kind-chip ${on ? 'is-on' : ''}`}
                      onClick={() => setKinds((s) => {
                        const next = new Set(s);
                        if (on) next.delete(kind);
                        else next.add(kind);
                        return next;
                      })}
                    >
                      <i style={{ background: color }} />
                      <span>{label}</span>
                      <small>{n}</small>
                    </button>
                  );
                })}
              </div>

              {/* Domain Characterization Filter Bar */}
              <div className="br-domain-chips">
                <button
                  type="button"
                  className={`br-domain-chip ${!domainFilter ? 'is-on' : ''}`}
                  onClick={() => setDomainFilter(null)}
                >
                  <span>🌐</span> All Domains
                </button>
                {DOMAINS.map((d) => {
                  const count = brain?.nodes.filter((x) => x.domain === d.id).length ?? 0;
                  return (
                    <button
                      key={d.id}
                      type="button"
                      className={`br-domain-chip ${domainFilter === d.id ? 'is-on' : ''}`}
                      onClick={() => setDomainFilter((curr) => curr === d.id ? null : d.id)}
                    >
                      <span>{d.icon}</span>
                      <span>{d.label}</span>
                      {count > 0 && <small style={{ opacity: 0.7, marginLeft: '3px' }}>({count})</small>}
                    </button>
                  );
                })}
              </div>
            </div>

            <BrainGraph
              items={graphItems}
              edges={graphEdges}
              activeId={picked?.id ?? (activeId ? `note:${activeId}` : null)}
              searchQuery={graphSearch}
              isPaused={isPaused}
              controlsRef={controlsRef}
              onPick={(id) => {
                if (id.startsWith('ghost:')) { void openTitle(id.slice(6)); return; }
                const found = brain?.nodes.find((n) => n.id === id);
                if (found) {
                  setPicked(found);
                  if (found.kind === 'note') setActiveId(found.id.slice(5));
                } else if (id.startsWith('note:')) {
                  const noteId = id.slice(5);
                  const n = notes.find((x) => x.id === noteId);
                  if (n) {
                    setPicked({
                      id,
                      kind: 'note',
                      title: n.title,
                      snippet: n.content.slice(0, 180),
                      updatedAt: n.updatedAt,
                      rel: `Notes/${n.title}.md`,
                    });
                    setActiveId(n.id);
                  }
                }
              }}
            />
          </div>
        ) : draft && active ? (
          <>
            <div className="br-page-head">
              <input
                className="br-title"
                value={draft.title}
                onChange={(e) => edit({ title: e.target.value })}
                placeholder="Untitled"
                aria-label="Note title"
              />
              <div className="br-seg" role="tablist">
                <button type="button" role="tab" aria-selected={mode === 'edit'} className={mode === 'edit' ? 'is-on' : ''} onClick={() => setMode('edit')}><Pencil size={13} /> Edit</button>
                <button type="button" role="tab" aria-selected={mode === 'read'} className={mode === 'read' ? 'is-on' : ''} onClick={() => setMode('read')}><Eye size={13} /> Read</button>
              </div>
              <button type="button" className="br-icon" onClick={() => void remove(active)} title="Delete note" aria-label="Delete note"><Trash2 size={15} /></button>
            </div>
            {mode === 'edit' ? (
              <div className="br-editor-wrap">
                <textarea
                  ref={taRef}
                  className="br-editor"
                  value={draft.content}
                  onChange={(e) => onType(e.target.value)}
                  onKeyDown={(e) => {
                    if (suggest && suggestions.length && (e.key === 'Enter' || e.key === 'Tab')) { e.preventDefault(); pick(suggestions[0].title); }
                    if (e.key === 'Escape') setSuggest(null);
                  }}
                  placeholder={'Write in Markdown. Link notes with [[Note name]], tag with #idea.'}
                  spellCheck
                />
                {suggest ? (
                  <div className="br-suggest" role="listbox">
                    {suggestions.map((n) => (
                      <button key={n.id} type="button" role="option" onMouseDown={(e) => { e.preventDefault(); pick(n.title); }}>
                        <FileText size={13} /> {n.title}
                      </button>
                    ))}
                    {suggest.q.trim() && !byTitle.has(norm(suggest.q)) ? (
                      <button type="button" role="option" onMouseDown={(e) => { e.preventDefault(); pick(suggest.q.trim()); }}>
                        <Plus size={13} /> Link new note “{suggest.q.trim()}”
                      </button>
                    ) : null}
                    {!suggestions.length && !suggest.q.trim() ? <span className="br-suggest-hint">Type a note name…</span> : null}
                  </div>
                ) : null}
              </div>
            ) : (
              <article className="br-read markdown" onClickCapture={onPreviewClick}>
                <Markdown text={withNoteLinks(draft.content) || '*Empty note.*'} />
              </article>
            )}
          </>
        ) : (
          <div className="br-blank">
            <Network size={32} strokeWidth={1.4} />
            <p>Pick a note, or open the <b>Obsidian Graph</b> above to visualize all connected memories, tasks, and chats.</p>
            <div className="br-blank-actions">
              <button type="button" className="br-cta" onClick={() => setMode('graph')}>
                <Network size={15} /> View Knowledge Graph
              </button>
              <button type="button" className="br-cta br-cta--secondary" onClick={() => void create('Welcome', '# Welcome to your Brain\n\nLink ideas with [[double brackets]] — try [[Ideas]] or [[Reading list]].\nTag anything with #tags.\n')}>
                <Plus size={15} /> New Note
              </button>
            </div>
          </div>
        )}
      </main>

      {/* ── connections & inspector ── */}
      <aside className="br-side">
        {mode !== 'graph' && active ? (
          <>
            <section>
              <h3><Link2 size={13} /> Backlinks <small>{backlinks.length}</small></h3>
              {backlinks.length ? backlinks.map((n) => (
                <button key={n.id} type="button" className="br-link" onClick={() => setActiveId(n.id)}>
                  <span>{n.title}</span>
                  <small>{snippet(n.content, active.title)}</small>
                </button>
              )) : <p className="br-muted">No notes link here yet.</p>}
            </section>
            <section>
              <h3><ArrowUpRight size={13} /> Links out <small>{outgoing.length}</small></h3>
              {outgoing.length ? outgoing.map((t) => (
                <button key={t} type="button" className={`br-link ${byTitle.has(norm(t)) ? '' : 'is-ghost'}`} onClick={() => void openTitle(t)}>
                  <span>{t}</span>
                  {!byTitle.has(norm(t)) ? <small>Not created yet — click to create</small> : null}
                </button>
              )) : <p className="br-muted">Write [[Note name]] to link.</p>}
            </section>
            {mentions.length ? (
              <section>
                <h3>Unlinked mentions <small>{mentions.length}</small></h3>
                {mentions.map((n) => (
                  <button key={n.id} type="button" className="br-link" onClick={() => setActiveId(n.id)}>
                    <span>{n.title}</span>
                    <small>{snippet(n.content, active.title)}</small>
                  </button>
                ))}
              </section>
            ) : null}
            <section>
              <h3><Hash size={13} /> Tags</h3>
              {activeTags.length ? (
                <div className="br-tags">{activeTags.map((t) => <button key={t} type="button" className="br-tag" onClick={() => setTagFilter(t)}>#{t}</button>)}</div>
              ) : <p className="br-muted">Add #tags anywhere in the note.</p>}
            </section>
            <p className="br-foot">{wordCount(draft?.content ?? '')} words · edited {new Date(active.updatedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</p>
          </>
        ) : picked ? (
          <section className="br-picked">
            <div className="br-picked-header">
              <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                <span className="br-kind-badge" style={{ backgroundColor: `${KIND_COLOR[picked.kind]}20`, color: KIND_COLOR[picked.kind], borderColor: `${KIND_COLOR[picked.kind]}40` }}>
                  <i className="br-kind-dot" style={{ background: KIND_COLOR[picked.kind] }} />
                  {KINDS.find((k) => k.kind === picked.kind)?.label.replace(/s$/, '')}
                </span>
                {picked.domain && (
                  <span className={`br-domain-badge br-domain-badge--${picked.domain}`}>
                    {picked.domain === 'tech' ? '💻' : picked.domain === 'study' ? '📚' : picked.domain === 'research' ? '🔬' : picked.domain === 'project' ? '🚀' : picked.domain === 'personal' ? '👤' : '💡'} {picked.domainLabel || picked.domain.toUpperCase()}
                  </span>
                )}
              </div>
              <button type="button" className="br-icon" onClick={() => setPicked(null)} aria-label="Close inspector">
                <X size={14} />
              </button>
            </div>

            <h2 className="br-picked-title">{picked.title}</h2>
            {picked.snippet && picked.snippet !== picked.title ? <p className="br-picked-snippet">{picked.snippet}</p> : null}

            {picked.topics && picked.topics.length > 0 && (
              <div className="br-picked-topics">
                <span className="br-topics-label">Characterized Topics</span>
                <div className="br-topics-wrap">
                  {picked.topics.map((t) => (
                    <span key={t} className="br-topic-chip">#{t}</span>
                  ))}
                </div>
              </div>
            )}
            <p className="br-foot">Updated {new Date(picked.updatedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}</p>

            <div className="br-inspect-actions">
              {picked.kind === 'note' && (
                <>
                  <button
                    type="button"
                    className="br-cta br-cta--sm"
                    onClick={() => {
                      const id = picked.id.startsWith('note:') ? picked.id.slice(5) : picked.id;
                      setActiveId(id);
                      setMode('edit');
                    }}
                  >
                    <Pencil size={13} /> Edit Note
                  </button>
                  <button
                    type="button"
                    className="br-cta br-cta--sm br-cta--secondary"
                    onClick={() => {
                      const id = picked.id.startsWith('note:') ? picked.id.slice(5) : picked.id;
                      setActiveId(id);
                      setMode('read');
                    }}
                  >
                    <Eye size={13} /> Read Note
                  </button>
                </>
              )}
              {vault?.path && picked.rel && (
                <button
                  type="button"
                  className="br-cta br-cta--sm br-cta--secondary"
                  onClick={() => void openInObsidian(picked.rel)}
                  title="Open file in Obsidian desktop"
                >
                  <ExternalLink size={13} /> Open in Obsidian
                </button>
              )}
            </div>

            <h3>Connected Nodes</h3>
            <div className="br-connected-list">
              {(brain?.links ?? []).filter((l) => l.from === picked.id || l.to === picked.id).slice(0, 16).map((l) => {
                const otherId = l.from === picked.id ? l.to : l.from;
                const other = brain?.nodes.find((n) => n.id === otherId);
                return other ? (
                  <button
                    key={`${l.from}-${l.to}`}
                    type="button"
                    className="br-link"
                    onClick={() => {
                      setPicked(other);
                      if (other.kind === 'note') setActiveId(other.id.slice(5));
                    }}
                  >
                    <span><i className="br-kind-dot" style={{ background: KIND_COLOR[other.kind] }} /> {other.title}</span>
                    <small>{other.snippet ? snippet(other.snippet, '') : other.kind}</small>
                  </button>
                ) : null;
              })}
              {!(brain?.links ?? []).some((l) => l.from === picked.id || l.to === picked.id) && (
                <p className="br-muted">No direct connections recorded yet.</p>
              )}
            </div>
          </section>
        ) : (
          <section className="br-overview-side">
            <div className="br-overview-head">
              <Network size={20} className="br-brand-icon" />
              <h3>Knowledge Graph</h3>
            </div>
            <p className="br-muted">Your chats, projects, tasks, calendar events, notes and what Sakhi remembers are unified here into a living knowledge graph.</p>

            <div className="br-guide-card">
              <h4>Graph Interaction</h4>
              <ul>
                <li><b>Pan:</b> Click and drag the canvas background</li>
                <li><b>Zoom:</b> Scroll wheel or use the top-right camera controls</li>
                <li><b>Arrange:</b> Drag any node to reposition in the force field</li>
                <li><b>Inspect:</b> Click any node to view linked context & details</li>
                <li><b>Filter:</b> Click category pills above to focus on specific ideas</li>
              </ul>
            </div>
          </section>
        )}
      </aside>
    </div>
  );
}

function snippet(content: string, title: string): string {
  const i = title ? content.toLowerCase().indexOf(title.toLowerCase()) : 0;
  const from = Math.max(0, i - 40);
  return (i < 0 ? content.slice(0, 90) : `${from ? '…' : ''}${content.slice(from, i + title.length + 50)}…`).replace(/\s+/g, ' ');
}

const wordCount = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);

/* ─── GRAPH ───────────────────────────────────────────────────────────
   Force layout with glowing constellation physics on HTML5 Canvas. */

interface GNode { id: string; title: string; kind: string; ghost: boolean; x: number; y: number; vx: number; vy: number; deg: number }

function BrainGraph({
  items, edges, activeId, searchQuery, isPaused, controlsRef, onPick,
}: {
  items: { id: string; title: string; kind: string; ghost?: boolean }[];
  edges: [string, string][];
  activeId: string | null;
  searchQuery: string;
  isPaused: boolean;
  controlsRef?: React.MutableRefObject<{ zoomIn: () => void; zoomOut: () => void; resetView: () => void } | null>;
  onPick: (id: string) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pickRef = useRef(onPick);
  pickRef.current = onPick;
  const state = useRef<{
    nodes: GNode[]; edges: [number, number][]; zoom: number; px: number; py: number;
    hover: number; drag: number; panning: boolean; lx: number; ly: number; moved: number; manual: boolean;
  }>({
    nodes: [], edges: [], zoom: 1, px: 0, py: 0, hover: -1, drag: -1, panning: false, lx: 0, ly: 0, moved: 0, manual: false,
  });

  /* Expose camera controls to parent toolbar */
  useEffect(() => {
    if (controlsRef) {
      controlsRef.current = {
        zoomIn: () => {
          state.current.manual = true;
          state.current.zoom = Math.min(3.2, state.current.zoom * 1.25);
        },
        zoomOut: () => {
          state.current.manual = true;
          state.current.zoom = Math.max(0.25, state.current.zoom * 0.8);
        },
        resetView: () => {
          state.current.manual = false;
          state.current.zoom = 1;
          state.current.px = 0;
          state.current.py = 0;
        },
      };
    }
  }, [controlsRef]);

  /* Rebuild the node set when the vault changes, keeping positions. */
  useEffect(() => {
    const s = state.current;
    const old = new Map(s.nodes.map((n) => [n.id, n]));
    const nodes: GNode[] = [];
    const index = new Map<string, number>();
    for (const it of items) {
      if (index.has(it.id)) continue;
      const o = old.get(it.id);
      const a = Math.random() * Math.PI * 2;
      const r = 90 + Math.random() * 240;
      nodes.push({ id: it.id, title: it.title, kind: it.kind, ghost: Boolean(it.ghost), x: o?.x ?? Math.cos(a) * r, y: o?.y ?? Math.sin(a) * r, vx: 0, vy: 0, deg: 0 });
      index.set(it.id, nodes.length - 1);
    }
    const out: [number, number][] = [];
    for (const [f, t] of edges) {
      const i = index.get(f); const j = index.get(t);
      if (i === undefined || j === undefined || i === j) continue;
      out.push([i, j]); nodes[i].deg++; nodes[j].deg++;
    }
    s.nodes = nodes;
    s.edges = out;
  }, [items, edges]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d')!;
    const s = state.current;
    let raf = 0;
    let alpha = 1;

    const css = getComputedStyle(document.documentElement);
    const light = document.documentElement.dataset.theme === 'light';
    const col = {
      node: light ? '#52525b' : '#a1a1aa',
      ghost: light ? 'rgba(0,0,0,0.22)' : 'rgba(255,255,255,0.22)',
      edge: light ? 'rgba(0,0,0,0.13)' : 'rgba(255,255,255,0.13)',
      hot: '#8ab4ff',
      active: '#f43f5e',
      text: css.getPropertyValue('--pl-text-2').trim() || (light ? '#52525b' : '#cbd5e1'),
    };

    const toWorld = (cx: number, cy: number) => {
      const r = canvas.getBoundingClientRect();
      return { x: (cx - r.left - r.width / 2 - s.px) / s.zoom, y: (cy - r.top - r.height / 2 - s.py) / s.zoom };
    };
    const hit = (cx: number, cy: number) => {
      const p = toWorld(cx, cy);
      let best = -1; let bd = Infinity;
      s.nodes.forEach((n, i) => {
        const d = Math.hypot(n.x - p.x, n.y - p.y);
        const r = 6 + Math.sqrt(n.deg) * 2.4 + 7 / s.zoom;
        if (d < r && d < bd) { bd = d; best = i; }
      });
      return best;
    };

    const tick = () => {
      const { nodes, edges } = s;

      if (!isPaused && alpha > 0.02) {
        for (let i = 0; i < nodes.length; i++) {
          for (let j = i + 1; j < nodes.length; j++) {
            const a = nodes[i]; const b = nodes[j];
            let dx = a.x - b.x; let dy = a.y - b.y;
            let d2 = dx * dx + dy * dy;
            if (d2 < 0.01) { dx = Math.random(); dy = Math.random(); d2 = 1; }
            const f = (Math.min(650 / d2, 1.6)) * alpha;
            a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
          }
        }
        for (const [i, j] of edges) {
          const a = nodes[i]; const b = nodes[j];
          const dx = b.x - a.x; const dy = b.y - a.y;
          const d = Math.max(1, Math.hypot(dx, dy));
          const f = ((d - 85) / d) * 0.065 * alpha;
          a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
        }
        nodes.forEach((n, i) => {
          if (i === s.drag) { n.vx = 0; n.vy = 0; return; }
          n.vx += -n.x * 0.012 * alpha; n.vy += -n.y * 0.012 * alpha;
          n.vx *= 0.83; n.vy *= 0.83;
          n.x += Math.max(-32, Math.min(32, n.vx)); n.y += Math.max(-32, Math.min(32, n.vy));
        });
        alpha *= 0.993;
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth; const h = canvas.clientHeight;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // Starfield / constellation dot grid background
      const gridSize = 44 * s.zoom;
      if (gridSize > 10) {
        const offX = ((w / 2 + s.px) % gridSize + gridSize) % gridSize;
        const offY = ((h / 2 + s.py) % gridSize + gridSize) % gridSize;
        ctx.fillStyle = light ? 'rgba(0,0,0,0.035)' : 'rgba(255,255,255,0.035)';
        for (let x = offX; x < w; x += gridSize) {
          for (let y = offY; y < h; y += gridSize) {
            ctx.fillRect(x - 1, y - 1, 2, 2);
          }
        }
      }

      /* Auto-fit vault into view unless user panned/zoomed manually */
      if (!s.manual && nodes.length) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const n of nodes) { x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x); y1 = Math.max(y1, n.y); }
        const fit = Math.min(1.6, 0.78 * Math.min(w / Math.max(1, x1 - x0 + 90), h / Math.max(1, y1 - y0 + 90)));
        s.zoom += (fit - s.zoom) * 0.08;
        s.px += (-((x0 + x1) / 2) * s.zoom - s.px) * 0.08;
        s.py += (-((y0 + y1) / 2) * s.zoom - s.py) * 0.08;
      }

      ctx.translate(w / 2 + s.px, h / 2 + s.py);
      ctx.scale(s.zoom, s.zoom);

      const q = searchQuery.trim().toLowerCase();
      const focus = s.hover >= 0 ? s.hover : nodes.findIndex((n) => n.id === activeId);
      const near = new Set<number>();
      if (focus >= 0) for (const [i, j] of edges) { if (i === focus) near.add(j); if (j === focus) near.add(i); }

      // Draw edges
      for (const [i, j] of edges) {
        const a = nodes[i];
        const b = nodes[j];
        const hot = focus >= 0 && (i === focus || j === focus);
        const matchEdge = q.length > 0 && (a.title.toLowerCase().includes(q) || b.title.toLowerCase().includes(q));

        ctx.strokeStyle = hot ? col.hot : matchEdge ? 'rgba(250, 204, 21, 0.65)' : col.edge;
        ctx.lineWidth = (hot || matchEdge ? 1.8 : 1.1) / s.zoom;
        ctx.globalAlpha = focus >= 0 && !hot ? 0.16 : (q.length > 0 && !matchEdge ? 0.12 : 0.85);

        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }

      // Draw nodes
      nodes.forEach((n, i) => {
        const r = (3.8 + Math.sqrt(n.deg) * 1.7) / Math.min(1, s.zoom);
        const isActive = n.id === activeId;
        const isHovered = i === s.hover;
        const isMatch = q.length > 0 && n.title.toLowerCase().includes(q);
        const lit = i === focus || near.has(i) || isMatch;

        ctx.globalAlpha = focus >= 0 && !lit ? 0.22 : (q.length > 0 && !isMatch ? 0.22 : 1);

        // Radiant halo for matched, active, or hovered nodes
        if (isMatch || isActive || isHovered) {
          ctx.save();
          ctx.shadowColor = isMatch ? '#facc15' : isActive ? col.active : col.hot;
          ctx.shadowBlur = isMatch ? 18 : 14;
          ctx.fillStyle = isMatch ? '#fef08a' : (isActive ? col.active : col.hot);
          ctx.beginPath();
          ctx.arc(n.x, n.y, r + 2.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }

        ctx.fillStyle = isActive ? col.active : isHovered ? col.hot : (n.ghost ? col.ghost : (KIND_COLOR[n.kind] ?? col.node));
        ctx.beginPath();
        ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
        ctx.fill();

        if (isActive || lit || isMatch || (s.zoom > 0.82 && n.kind !== 'day') || n.deg > 2 || n.kind === 'project') {
          const label = n.title.length > 30 ? `${n.title.slice(0, 29)}…` : n.title;
          ctx.font = `${11.5 / Math.max(0.65, Math.min(1.4, s.zoom))}px ui-rounded, "SF Pro Rounded", Inter, system-ui, sans-serif`;
          ctx.textAlign = 'center';

          // Text backing pill for contrast
          const textW = ctx.measureText(label).width;
          const pad = 3 / s.zoom;
          ctx.fillStyle = light ? 'rgba(255,255,255,0.85)' : 'rgba(8,8,12,0.85)';
          ctx.fillRect(n.x - textW / 2 - pad, n.y + r + 4 / s.zoom, textW + pad * 2, 14 / s.zoom);

          ctx.fillStyle = isMatch ? (light ? '#854d0e' : '#fef08a') : (isActive ? '#fff' : col.text);
          ctx.fillText(label, n.x, n.y + r + 15 / s.zoom);
        }
      });

      ctx.globalAlpha = 1;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    const down = (e: PointerEvent) => {
      canvas.setPointerCapture(e.pointerId);
      s.drag = hit(e.clientX, e.clientY);
      s.panning = s.drag < 0;
      s.lx = e.clientX; s.ly = e.clientY; s.moved = 0;
    };
    const move = (e: PointerEvent) => {
      const dx = e.clientX - s.lx; const dy = e.clientY - s.ly;
      s.lx = e.clientX; s.ly = e.clientY;
      if (s.drag >= 0) {
        const n = s.nodes[s.drag]; n.x += dx / s.zoom; n.y += dy / s.zoom; s.moved += Math.abs(dx) + Math.abs(dy);
        alpha = Math.max(alpha, 0.35);
      } else if (s.panning) {
        s.px += dx; s.py += dy; s.moved += Math.abs(dx) + Math.abs(dy); s.manual = true;
      } else {
        s.hover = hit(e.clientX, e.clientY);
        canvas.style.cursor = s.hover >= 0 ? 'pointer' : 'grab';
      }
    };
    const up = () => {
      if (s.drag >= 0 && s.moved < 5) {
        const n = s.nodes[s.drag];
        pickRef.current(n.id);
      }
      s.drag = -1; s.panning = false;
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      s.manual = true;
      s.zoom = Math.max(0.25, Math.min(3.2, s.zoom * (e.deltaY < 0 ? 1.12 : 0.88)));
    };

    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointerleave', () => { s.hover = -1; });
    canvas.addEventListener('wheel', wheel, { passive: false });
    return () => {
      cancelAnimationFrame(raf);
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('wheel', wheel);
    };
  }, [activeId, searchQuery, isPaused]);

  return (
    <div className="br-graph">
      <canvas ref={canvasRef} className="br-graph-canvas" />
      {!items.length ? (
        <p className="br-graph-empty">No nodes in this view — select categories above or start typing notes and chats.</p>
      ) : null}
    </div>
  );
}
