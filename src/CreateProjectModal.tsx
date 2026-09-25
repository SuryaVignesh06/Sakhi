import { useEffect, useMemo, useRef, useState, type ElementType } from 'react';
import {
  Boxes, Check, Cpu, FileText, Folder, Layers, LineChart, PenLine, Search,
  Server, ShieldCheck, Sparkles, Upload, X,
} from 'lucide-react';
import { fetchAgents, type AgentInfo } from './api';
import './CreateProjectModal.css';

/**
 * Create a project — the whole brief in one sheet.
 *
 * The form this replaces was seven bare inputs stacked in the page with
 * placeholder-only labels, and it asked for prose ("Tech Stack", "Key Goals",
 * "Constraints") that it then glued into one instructions blob. It collected
 * writing, not decisions.
 *
 * This asks for the two things a person can actually answer up front — what
 * it is and what they want — and then for the two that make a project more
 * than a folder: which specialists should be on it, and what it should
 * already know. Both of those are the point of a project. The agent roster
 * and the knowledge are what the chat inside it gets that a plain thread
 * does not.
 */

/* ─── The bench ─────────────────────────────────────────────────────────
   The specialists offered when the backend is unreachable, which is most of
   the time while the app is starting. The live roster replaces this the
   moment it answers, matched by name, so a real agent's own purpose text
   wins over the description written here. */
const DEFAULT_BENCH: {
  id: string;
  title: string;
  purpose: string;
  icon: ElementType;
}[] = [
  { id: 'planning', title: 'Planning', purpose: 'Breaks the goal into ordered, finishable steps and keeps the plan current.', icon: Layers },
  { id: 'architecture', title: 'Architecture', purpose: 'Decides structure and boundaries, and says what each trade-off costs.', icon: Boxes },
  { id: 'backend', title: 'Backend', purpose: 'Services, data models, APIs and the jobs that run behind them.', icon: Server },
  { id: 'frontend', title: 'Frontend', purpose: 'Interfaces, state, and how the thing behaves under a real cursor.', icon: PenLine },
  { id: 'research', title: 'Research', purpose: 'Reads around the problem and comes back with sources, not vibes.', icon: Search },
  { id: 'data', title: 'Data', purpose: 'Queries, pipelines, analysis, and what the numbers actually support.', icon: LineChart },
  { id: 'review', title: 'Review & QA', purpose: 'Hunts correctness bugs first, then the things that bite later.', icon: ShieldCheck },
  { id: 'devops', title: 'DevOps', purpose: 'Builds, environments, deploys and the machine it all runs on.', icon: Cpu },
  { id: 'writing', title: 'Writing', purpose: 'Docs, updates and anything another person has to read.', icon: FileText },
];

/** Text a knowledge doc can carry before it starts costing every turn. */
const MAX_DOC_CHARS = 24_000;

/** Extensions we can read as text. Anything else is a binary we would mangle. */
const TEXT_LIKE = /\.(txt|md|markdown|json|ya?ml|toml|ini|env|csv|tsv|log|html?|css|scss|jsx?|tsx?|py|rb|go|rs|java|kt|c|h|cpp|hpp|cs|php|sh|sql|graphql|vue|svelte|xml)$/i;

export interface DraftFile {
  name: string;
  content: string;
  /** Set when the file was longer than a project brief should carry. */
  truncated: boolean;
}

export interface ProjectDraft {
  name: string;
  description: string;
  rootPath: string;
  agents: string[];
  files: DraftFile[];
}

export default function CreateProjectModal({
  onClose, onCreate,
}: {
  onClose: () => void;
  onCreate: (draft: ProjectDraft) => Promise<void> | void;
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [rootPath, setRootPath] = useState('');
  const [agents, setAgents] = useState<string[]>(['planning', 'architecture']);
  const [files, setFiles] = useState<DraftFile[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);

  const nameRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    nameRef.current?.focus();
  }, []);

  /* Escape closes — but not mid-create, where it would leave a project made
     and its knowledge half-attached. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, busy]);

  /* The real roster, folded in over the defaults. An agent the backend knows
     about keeps its own purpose line; one it does not is still offered,
     because the choice is recorded in the brief either way. */
  const [roster, setRoster] = useState<AgentInfo[]>([]);
  useEffect(() => {
    void fetchAgents().then(setRoster);
  }, []);

  const bench = useMemo(() => {
    const byName = new Map(roster.map((a) => [a.name.toLowerCase(), a]));
    const merged = DEFAULT_BENCH.map((b) => {
      const live = byName.get(b.id) ?? byName.get(b.title.toLowerCase());
      byName.delete(b.id);
      byName.delete(b.title.toLowerCase());
      return live ? { ...b, title: live.title || b.title, purpose: live.purpose || b.purpose, live: true } : { ...b, live: false };
    });
    // Anything the backend has that this list does not — offered, not hidden.
    const extra = [...byName.values()].map((a) => ({
      id: a.name,
      title: a.title || a.name,
      purpose: a.purpose || 'A specialist this workspace can route to.',
      icon: Sparkles as ElementType,
      live: true,
    }));
    return [...merged, ...extra];
  }, [roster]);

  const toggleAgent = (id: string) =>
    setAgents((a) => (a.includes(id) ? a.filter((x) => x !== id) : [...a, id]));

  const takeFiles = async (list: FileList | null) => {
    if (!list?.length) return;
    const added: DraftFile[] = [];
    const skipped: string[] = [];

    for (const f of Array.from(list)) {
      if (!TEXT_LIKE.test(f.name)) {
        skipped.push(f.name);
        continue;
      }
      const raw = await f.text();
      added.push({
        name: f.name,
        content: raw.slice(0, MAX_DOC_CHARS),
        truncated: raw.length > MAX_DOC_CHARS,
      });
    }

    setFiles((prev) => {
      const names = new Set(prev.map((p) => p.name));
      return [...prev, ...added.filter((a) => !names.has(a.name))];
    });

    setNote(
      skipped.length
        ? `${skipped.length} file${skipped.length === 1 ? '' : 's'} skipped — only text files can be read into a brief.`
        : null,
    );
  };

  const submit = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await onCreate({
        name: name.trim(),
        description: description.trim(),
        rootPath: rootPath.trim(),
        agents,
        files,
      });
    } finally {
      setBusy(false);
    }
  };

  const totalChars = files.reduce((n, f) => n + f.content.length, 0);

  return (
    <div className="cp-overlay" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="cp-card" role="dialog" aria-modal="true" aria-label="Create a project">
        <header className="cp-head">
          <h2>Create a project</h2>
          <button className="cp-x" onClick={onClose} disabled={busy} aria-label="Close">
            <X size={18} />
          </button>
        </header>

        <div className="cp-body">
          <label className="cp-field">
            <span className="cp-label">What are you working on?</span>
            <input
              ref={nameRef}
              className="cp-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                // Enter commits from the name field; the textarea below needs
                // its own newlines, so it does not get the same shortcut.
                if (e.key === 'Enter') { e.preventDefault(); void submit(); }
              }}
              placeholder="Name your project"
            />
          </label>

          <label className="cp-field">
            <span className="cp-label">What are you trying to achieve?</span>
            <textarea
              className="cp-textarea"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe your project, goals, subject, etc…"
              rows={3}
            />
          </label>

          {/* ── The bench ─────────────────────────────────────────── */}
          <div className="cp-field">
            <span className="cp-label">Who should work on it?</span>
            <p className="cp-hint">
              The specialists Sakhi puts on this project. Every conversation
              here is routed to them first, and their brief is this project's
              brief — so a planning question lands on planning without you
              having to say so.
            </p>

            <div className="cp-bench">
              {bench.map((a) => {
                const Icon = a.icon;
                const on = agents.includes(a.id);
                return (
                  <button
                    key={a.id}
                    type="button"
                    className={`cp-agent ${on ? 'is-on' : ''}`}
                    onClick={() => toggleAgent(a.id)}
                    aria-pressed={on}
                  >
                    <span className="cp-agent-icon"><Icon size={15} /></span>
                    <span className="cp-agent-text">
                      <strong>{a.title}</strong>
                      <span>{a.purpose}</span>
                    </span>
                    <span className="cp-agent-tick">{on && <Check size={13} />}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* ── Knowledge ─────────────────────────────────────────── */}
          <div className="cp-field">
            <span className="cp-label">What should it already know?</span>
            <p className="cp-hint">
              Files added here become this project's knowledge. Only
              conversations inside this project can read them — they are not
              shared with the rest of the app, and they travel with every turn,
              so keep them to what is genuinely reference material.
            </p>

            <div
              className={`cp-drop ${dragging ? 'is-over' : ''}`}
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                void takeFiles(e.dataTransfer.files);
              }}
              onClick={() => fileRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => e.key === 'Enter' && fileRef.current?.click()}
            >
              <Upload size={17} />
              <span><strong>Drop files here</strong> or click to browse</span>
              <span className="cp-drop-sub">Text, Markdown, JSON, CSV and source files</span>
              <input
                ref={fileRef}
                type="file"
                multiple
                hidden
                onChange={(e) => { void takeFiles(e.target.files); e.target.value = ''; }}
              />
            </div>

            {files.length > 0 && (
              <ul className="cp-files">
                {files.map((f) => (
                  <li key={f.name}>
                    <FileText size={13} />
                    <span className="cp-file-name">{f.name}</span>
                    <span className="cp-file-size">
                      {(f.content.length / 1000).toFixed(1)}k
                      {f.truncated && ' · trimmed'}
                    </span>
                    <button
                      onClick={() => setFiles((x) => x.filter((y) => y.name !== f.name))}
                      aria-label={`Remove ${f.name}`}
                    >
                      <X size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {/* Said out loud, because it is the cost of the feature: this text
                is re-sent on every turn inside the project. */}
            {totalChars > 40_000 && (
              <p className="cp-warn">
                That is {(totalChars / 1000).toFixed(0)}k of context on every turn.
                Consider pointing the project at a folder instead.
              </p>
            )}
            {note && <p className="cp-warn">{note}</p>}
          </div>

          <label className="cp-field">
            <span className="cp-label">Where does it live? <em>Optional</em></span>
            <div className="cp-path">
              <Folder size={15} />
              <input
                className="cp-input"
                value={rootPath}
                onChange={(e) => setRootPath(e.target.value)}
                placeholder="Documents/thesis"
              />
            </div>
          </label>
        </div>

        <footer className="cp-foot">
          <button className="cp-cancel" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="cp-create" onClick={submit} disabled={!name.trim() || busy}>
            {busy ? 'Creating…' : 'Create project'}
          </button>
        </footer>
      </div>
    </div>
  );
}
