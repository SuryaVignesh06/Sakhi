import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft, BookOpen, Brain, Clock, FileText, FolderGit2, GraduationCap, MessageSquarePlus, Pin, PinOff,
  Plus, Search, Send, Sparkles, Star, Trash2, X,
} from 'lucide-react';
import {
  addKnowledge, createProject, deleteKnowledge, deleteProject, deleteProjectMemory, fetchKnowledge,
  fetchProjectMemories, fetchProjects, updateProject,
  type KnowledgeDoc, type Project, type ProjectMemory,
} from './api';
import CreateProjectModal, { type ProjectDraft } from './CreateProjectModal';
import './ProjectsView.css';

/**
 * Projects — workspaces, each with its own memory.
 *
 * This replaces the standalone Chat page. Chat already lives on the home
 * screen, so a second identical thread was two doors into one room; what was
 * actually missing was somewhere to keep separate pieces of work apart.
 *
 * The memory scoping is the substance, not the folder metaphor: a preference
 * Sakhi learns while working on one project is recalled only while that
 * project is open, so advice for a Rust service does not bleed into a
 * cooking-notes workspace. Global memories still apply everywhere.
 *
 * The page is also where you *start* work, not only where you file it. A
 * project card opens a composer that sends its question into that project's
 * thread — with the standing prompts you reach for every day one click away,
 * so the daily "where was I, what's next, what do I tell the team" round trip
 * does not have to be retyped each morning.
 */

/* ─── Standing prompts ──────────────────────────────────────────────────
   The questions a working day is actually made of. Grouped, because the
   answer to "what do I want from this project right now" is usually one of
   four things: orient, plan, check, or communicate. `{{name}}` is filled in
   with the project so the model is never guessing which work is meant. */
const PROMPT_PACKS: { group: string; prompts: { label: string; text: string }[] }[] = [
  {
    group: 'Orient',
    prompts: [
      {
        label: 'Catch me up',
        text: 'Catch me up on {{name}}. What is the current state, what changed most recently, and what were we in the middle of?',
      },
      {
        label: "What's next",
        text: "Given everything you know about {{name}}, what is the single next thing I should do? Give me one answer, not a list, and say why it is that one.",
      },
      {
        label: 'Explain to a newcomer',
        text: 'Explain {{name}} to someone joining today: what it is, why it exists, how it is put together, and the two things they will get wrong first.',
      },
    ],
  },
  {
    group: 'Plan',
    prompts: [
      {
        label: 'Plan my day',
        text: 'Break the current goal of {{name}} into 3–5 concrete tasks I can actually finish today, ordered so each unblocks the next. Estimate each in minutes.',
      },
      {
        label: 'Break this down',
        text: 'I want to do the following in {{name}}:\n\n\nBreak it into steps, flag anything that needs a decision from me before I start, and ask me about anything ambiguous first.',
      },
      {
        label: 'Weigh the options',
        text: 'I have to make a decision on {{name}}:\n\n\nLay out the realistic options with their trade-offs, then give me your recommendation and what would change your mind.',
      },
    ],
  },
  {
    group: 'Check',
    prompts: [
      {
        label: 'Unblock me',
        text: "I am stuck on {{name}}:\n\n\nAsk me clarifying questions before answering — do not guess at what I have already tried.",
      },
      {
        label: 'Review the work',
        text: 'Review the latest work on {{name}} for real problems — correctness first, then things that will bite later. Order by severity and skip anything cosmetic.',
      },
      {
        label: "What's at risk",
        text: 'What is most likely to go wrong on {{name}} in the next two weeks, and what should I do about each one now while it is still cheap?',
      },
    ],
  },
  {
    group: 'Communicate',
    prompts: [
      {
        label: 'Standup update',
        text: 'Write my standup update for {{name}} — done, doing, blocked. Three short bullets, plain language, no filler.',
      },
      {
        label: 'Status email',
        text: 'Draft a short status email about {{name}} for someone who has not been following it. Lead with where it stands, then what is next, then anything I need from them.',
      },
      {
        label: 'Summarise the decisions',
        text: 'List the decisions made on {{name}} so far, each with the reason behind it, so I can paste it into the project notes.',
      },
    ],
  },
];

/* ─── Per-project scratch state ─────────────────────────────────────────
   Pinned prompts and recent asks live in local storage rather than the
   database: they are a convenience belonging to this machine, and shipping
   them to the backend would mean a migration for something that is really
   just a shortcut bar. */

const PIN_KEY = 'sakhi.projects.pinned.v1';
const RECENT_KEY = 'sakhi.projects.recent.v1';
const FAV_KEY = 'sakhi.projects.favourites.v1';

type ByProject = Record<string, string[]>;

function readList(key: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function writeList(key: string, list: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    /* private mode — favourites just do not persist */
  }
}

/**
 * "3 days ago" rather than an ISO string.
 *
 * A workspace list is read to answer "which of these was I last in", and a
 * timestamp you have to subtract in your head does not answer it.
 */
function relativeTime(iso?: string): string {
  if (!iso) return 'never opened';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return 'never opened';

  const mins = Math.round((Date.now() - then) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;

  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;

  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.round(days / 7)}w ago`;
  return `${Math.round(days / 30)}mo ago`;
}

/** Up to two letters, so a card is recognisable before you read its name. */
function monogram(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

function readBag(key: string): ByProject {
  try {
    return JSON.parse(localStorage.getItem(key) || '{}') as ByProject;
  } catch {
    return {};
  }
}

function writeBag(key: string, bag: ByProject) {
  try {
    localStorage.setItem(key, JSON.stringify(bag));
  } catch {
    /* private mode — shortcuts just do not persist */
  }
}

/** The project name substituted in, so a prompt never says "{{name}}". */
const fill = (text: string, project: Project) => text.replace(/\{\{name\}\}/g, project.name);

/** What Sakhi is asked when you want it to learn the project. */
const LEARN_PROMPT =
  'Get to know this project so you can help me properly. Interview me: ask ONE question at a time — ' +
  'the goal, who it is for, where it stands, the tools or stack, constraints and deadlines — with a few likely ' +
  'answers to pick from. Remember each answer in this project\'s memory, skip anything you already know, ' +
  'and stop when you have a clear picture.';

/**
 * An open project: its own conversation, beside what Sakhi knows about it.
 *
 * The chat here is the project's thread and nothing else — the main chat
 * never sees it, and it never sees the main chat. The panel on the right is
 * the project's memory (what Sakhi has learned, which you can prune), its
 * brief, and the standing prompts.
 */
function ProjectWorkspace({
  project, chat, onBack, onAsk, onEditBrief,
}: {
  project: Project;
  chat: ReactNode;
  onBack: () => void;
  onAsk?: (p: Project, prompt: string) => void;
  onEditBrief: (p: Project) => void;
}) {
  const [tab, setTab] = useState<'memory' | 'brief' | 'prompts'>('memory');
  const [memories, setMemories] = useState<ProjectMemory[]>([]);

  /* Refreshed while open: the chat beside it is where memories are made, so
     a question answered there shows up here within a few seconds. */
  useEffect(() => {
    let alive = true;
    const load = () => void fetchProjectMemories(project.id).then((m) => { if (alive) setMemories(m); });
    load();
    const t = setInterval(load, 5000);
    return () => { alive = false; clearInterval(t); };
  }, [project.id]);

  const forget = async (m: ProjectMemory) => {
    setMemories((list) => list.filter((x) => x.id !== m.id));
    await deleteProjectMemory(project.id, m.id);
  };

  const learning = memories.length < 8;

  return (
    <div className="pw-root">
      <header className="pw-head">
        <button type="button" className="pw-back" onClick={onBack} aria-label="All projects" title="All projects">
          <ArrowLeft size={17} />
        </button>
        <span className="pv-monogram pw-mono" aria-hidden="true">{monogram(project.name)}</span>
        <div className="pw-titles">
          <h2>{project.name}</h2>
          <span>{project.description || 'Its own chat and its own memory — nothing here leaks into the main chat.'}</span>
        </div>
        {onAsk && (
          <button type="button" className="pw-learn" onClick={() => onAsk(project, LEARN_PROMPT)} title="Sakhi asks you questions about the project and remembers the answers">
            <GraduationCap size={15} /> {learning ? 'Help Sakhi learn this project' : 'Tell Sakhi more'}
          </button>
        )}
      </header>

      <div className="pw-body">
        <section className="pw-chat">{chat}</section>

        <aside className="pw-side">
          <nav className="pw-tabs" role="tablist">
            <button role="tab" aria-selected={tab === 'memory'} className={tab === 'memory' ? 'is-on' : ''} onClick={() => setTab('memory')}>
              <Brain size={13} /> Memory <b>{memories.length}</b>
            </button>
            <button role="tab" aria-selected={tab === 'brief'} className={tab === 'brief' ? 'is-on' : ''} onClick={() => setTab('brief')}>
              <BookOpen size={13} /> Brief
            </button>
            <button role="tab" aria-selected={tab === 'prompts'} className={tab === 'prompts' ? 'is-on' : ''} onClick={() => setTab('prompts')}>
              <Sparkles size={13} /> Prompts
            </button>
          </nav>

          <div className="pw-panel">
            {tab === 'memory' && (
              <>
                {learning && (
                  <div className="pw-learn-card">
                    <strong>Sakhi is still learning this project</strong>
                    <span>It will ask you questions as you work here and remember the answers — only for this project.</span>
                  </div>
                )}
                {memories.length === 0 ? (
                  <p className="pw-empty">Nothing remembered yet. Answer a few questions, or tell Sakhi about the project in the chat.</p>
                ) : (
                  <ul className="pw-mems">
                    {memories.map((m) => (
                      <li key={m.id}>
                        <span className={`pv-kind pv-kind--${m.kind}`}>{m.kind}</span>
                        <span className="pw-mem-text">{m.content}</span>
                        <button type="button" onClick={() => void forget(m)} aria-label="Forget this" title="Forget this"><X size={12} /></button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}

            {tab === 'brief' && (
              <>
                <p className="pw-label">Instructions</p>
                <p className="pw-brief">{project.instructions?.trim() || 'No standing instructions yet.'}</p>
                {project.rootPath && (<><p className="pw-label">Folder</p><p className="pw-brief pw-path">{project.rootPath}</p></>)}
                <button type="button" className="pw-btn" onClick={() => onEditBrief(project)}>
                  <FileText size={13} /> Edit brief & knowledge
                </button>
              </>
            )}

            {tab === 'prompts' && onAsk && (
              <div className="pw-prompts">
                {PROMPT_PACKS.map((g) => (
                  <div key={g.group}>
                    <p className="pw-label">{g.group}</p>
                    {g.prompts.map((pr) => (
                      <button key={pr.label} type="button" className="pw-prompt" onClick={() => onAsk(project, fill(pr.text, project))}>
                        <strong>{pr.label}</strong>
                        <span>{fill(pr.text, project).split('\n')[0]}</span>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

export default function ProjectsView({
  activeId, onOpen, onAsk, openProject, chat,
}: {
  activeId?: string;
  /** The project whose workspace is open, if any. */
  openProject?: Project | null;
  /** That project's chat, supplied by the app so it shares the chat machinery. */
  chat?: ReactNode;
  /** Opening a project switches the chat into its context. */
  onOpen: (p: Project | null) => void;
  /**
   * Asking sends a first message into that project's thread. Optional so the
   * page still renders in a host that has no chat to send to — the composer
   * hides itself rather than offering a button that goes nowhere.
   */
  onAsk?: (p: Project, prompt: string) => void;
}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  /* The brief is collected in a modal now, so the page holds one flag rather
     than seven half-filled strings that survived every navigation away. */
  const [creating, setCreating] = useState(false);

  /** Filter and ordering across the grid — a list of workspaces is only
      useful while you can still find the one you want in it. */
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<'recent' | 'name' | 'memory'>('recent');
  const filterRef = useRef<HTMLInputElement>(null);

  /* Favourites are a local convenience like the pinned prompts, so they live
     beside them rather than costing a schema migration. */
  const [favourites, setFavourites] = useState<string[]>(() => readList(FAV_KEY));

  const toggleFavourite = (id: string) => {
    setFavourites((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [id, ...prev];
      writeList(FAV_KEY, next);
      return next;
    });
  };

  /** Which project's memory is expanded, and what it holds. */
  const [peek, setPeek] = useState<string | null>(null);
  const [memories, setMemories] = useState<ProjectMemory[]>([]);

  /* The project whose brief is open. Instructions and knowledge are the two
     things that make a project more than a memory scope — the same shape as
     Claude Projects, where both apply to every conversation inside it. */
  const [briefFor, setBriefFor] = useState<Project | null>(null);
  const [instructions, setInstructions] = useState('');
  const [docs, setDocs] = useState<KnowledgeDoc[]>([]);
  const [docTitle, setDocTitle] = useState('');
  const [docBody, setDocBody] = useState('');
  const [saved, setSaved] = useState(false);

  /* ── The ask composer ─────────────────────────────────────────────── */
  const [askFor, setAskFor] = useState<Project | null>(null);
  const [draft, setDraft] = useState('');
  const [pack, setPack] = useState(PROMPT_PACKS[0].group);
  const [pinned, setPinned] = useState<ByProject>(() => readBag(PIN_KEY));
  const [recent, setRecent] = useState<ByProject>(() => readBag(RECENT_KEY));
  const draftRef = useRef<HTMLTextAreaElement>(null);

  const openAsk = (p: Project) => {
    setAskFor(p);
    setDraft('');
    setPack(PROMPT_PACKS[0].group);
    // The point of the panel is to type in it.
    setTimeout(() => draftRef.current?.focus(), 30);
  };

  const send = (p: Project, text: string) => {
    const body = text.trim();
    if (!body || !onAsk) return;

    /* Kept newest-first and capped: this is a shortcut bar, and a shortcut
       bar you have to scroll is not one. Re-asking the same thing moves it
       to the top rather than adding a duplicate. */
    const next = { ...recent, [p.id]: [body, ...(recent[p.id] ?? []).filter((r) => r !== body)].slice(0, 6) };
    setRecent(next);
    writeBag(RECENT_KEY, next);

    setAskFor(null);
    setDraft('');
    onAsk(p, body);
  };

  const togglePin = (projectId: string, text: string) => {
    const list = pinned[projectId] ?? [];
    const next = {
      ...pinned,
      [projectId]: list.includes(text) ? list.filter((t) => t !== text) : [text, ...list].slice(0, 8),
    };
    setPinned(next);
    writeBag(PIN_KEY, next);
  };

  const openBrief = async (p: Project) => {
    setBriefFor(p);
    setInstructions(p.instructions ?? '');
    setDocs(await fetchKnowledge(p.id));
    setDocTitle(''); setDocBody(''); setSaved(false);
  };

  const saveInstructions = async () => {
    if (!briefFor) return;
    await updateProject(briefFor.id, { instructions });
    setSaved(true);
    // The tick is an acknowledgement, not a state — it should fade.
    setTimeout(() => setSaved(false), 1800);
    await load();
  };

  const addDoc = async () => {
    if (!briefFor || !docBody.trim()) return;
    const made = await addKnowledge(briefFor.id, docTitle.trim() || 'Untitled', docBody);
    if (made) { setDocs((d) => [made, ...d]); setDocTitle(''); setDocBody(''); }
  };

  const load = async () => {
    setLoading(true);
    setProjects(await fetchProjects());
    setLoading(false);
  };

  useEffect(() => { void load(); }, []);

  useEffect(() => {
    if (!peek) return setMemories([]);
    void fetchProjectMemories(peek).then(setMemories);
  }, [peek]);

  /* Escape backs out of whichever layer is on top. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (askFor) setAskFor(null);
        else if (briefFor) setBriefFor(null);
        return;
      }

      /* Shortcuts only while nothing is open and nothing is being typed into,
         so "/" in the ask composer stays a slash. */
      if (askFor || briefFor || creating) return;
      const el = e.target as HTMLElement | null;
      if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
      if (el?.isContentEditable || e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === '/') {
        e.preventDefault();
        filterRef.current?.focus();
      } else if (e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setCreating(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [askFor, briefFor, creating]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const list = q
      ? projects.filter((p) =>
          [p.name, p.description, p.rootPath, p.instructions]
            .some((f) => (f ?? '').toLowerCase().includes(q)))
      : projects.slice();

    return list.sort((a, b) => {
      /* A favourite outranks every ordering: the point of starring a project
         is that you stop having to look for it. */
      const fa = favourites.includes(a.id) ? 0 : 1;
      const fb = favourites.includes(b.id) ? 0 : 1;
      if (fa !== fb) return fa - fb;

      if (sort === 'name') return a.name.localeCompare(b.name);
      if (sort === 'memory') return b.memoryCount - a.memoryCount;
      return (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');
    });
  }, [projects, filter, sort, favourites]);

  /** Headline numbers for the strip under the title. */
  const stats = useMemo(() => ({
    total: projects.length,
    memories: projects.reduce((n, p) => n + (p.memoryCount || 0), 0),
    briefed: projects.filter((p) => (p.instructions ?? '').trim().length > 0).length,
    starred: projects.filter((p) => favourites.includes(p.id)).length,
  }), [projects, favourites]);

  /**
   * Turn a brief into a project.
   *
   * Three writes, in order, because the API has no single call for it: the
   * project itself, then the standing instructions, then one knowledge doc
   * per file. The instructions carry the chosen specialists — there is no
   * agents column in the schema, and the instructions are what actually
   * reaches every turn inside the project, which is where the roster needs
   * to be read.
   */
  const submit = async (draft: ProjectDraft) => {
    const made = await createProject({
      name: draft.name,
      description: draft.description || undefined,
      rootPath: draft.rootPath || undefined,
    });
    if (!made) return;

    const parts: string[] = [];
    if (draft.description) parts.push(`**What this project is:**\n${draft.description}`);
    if (draft.agents.length) {
      parts.push(
        `**Specialists on this project:** ${draft.agents.join(', ')}.\n` +
        'Route work here to them first, and answer in their register.',
      );
    }
    if (draft.files.length) {
      parts.push(
        `**Project knowledge:** ${draft.files.map((f) => f.name).join(', ')} — ` +
        'attached below as reference. Treat it as known here, and say so when you rely on it.',
      );
    }

    const instructions = parts.join('\n\n');
    if (instructions) {
      await updateProject(made.id, { instructions });
      made.instructions = instructions;
    }

    for (const f of draft.files) {
      await addKnowledge(
        made.id,
        f.name,
        f.truncated ? `${f.content}\n\n[trimmed — the original file was longer]` : f.content,
      );
    }

    setCreating(false);
    await load();
    onOpen(made);
  };

  const remove = async (p: Project) => {
    /* Deleting takes its memories with it — say so, because that is the part
       the user cannot get back. */
    const ok = window.confirm(
      `Delete "${p.name}"?\n\nIts ${p.memoryCount} remembered ${
        p.memoryCount === 1 ? 'item' : 'items'
      } will be deleted too. This cannot be undone.`
    );
    if (!ok) return;
    await deleteProject(p.id);
    if (activeId === p.id) onOpen(null);
    await load();
  };

  const renderBrief = () => briefFor && (
    <div className="pv-modal" onClick={() => setBriefFor(null)}>
      <div className="pv-sheet" onClick={(e) => e.stopPropagation()}>
        <header className="pv-sheet-head">
          <FolderGit2 size={17} />
          <div>
            <strong>{briefFor.name}</strong>
            <span>Project brief</span>
          </div>
          <button onClick={() => setBriefFor(null)} aria-label="Close"><X size={17} /></button>
        </header>

        <section className="pv-sect">
          <h4><Sparkles size={13} /> Custom instructions</h4>
          <p className="pv-hint">
            Applied to every conversation in this project — tone, conventions,
            what to assume, what to avoid.
          </p>
          <textarea
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder="e.g. This is a TypeScript codebase. Prefer small pure functions and never add a dependency without saying why."
          />
          <button className="pv-save" onClick={saveInstructions}>
            {saved ? 'Saved' : 'Save instructions'}
          </button>
        </section>

        <section className="pv-sect">
          <h4><FileText size={13} /> Project knowledge</h4>
          <p className="pv-hint">
            Reference material Sakhi treats as known here. Keep it short —
            it is sent with every turn; put anything long on disk instead.
          </p>

          <ul className="pv-docs">
            {docs.length === 0 && <li className="pv-none">Nothing added yet.</li>}
            {docs.map((d) => (
              <li key={d.id}>
                <span className="pv-doctitle">{d.title}</span>
                <span className="pv-docsize">{d.content.length} chars</span>
                <button
                  onClick={async () => {
                    await deleteKnowledge(briefFor.id, d.id);
                    setDocs((x) => x.filter((y) => y.id !== d.id));
                  }}
                  aria-label={`Remove ${d.title}`}
                >
                  <Trash2 size={12} />
                </button>
              </li>
            ))}
          </ul>

          <input
            className="pv-doctitleinput"
            value={docTitle}
            onChange={(e) => setDocTitle(e.target.value)}
            placeholder="Title, e.g. API conventions"
          />
          <textarea
            value={docBody}
            onChange={(e) => setDocBody(e.target.value)}
            placeholder="Paste the reference material…"
          />
          <button className="pv-save" onClick={addDoc} disabled={!docBody.trim()}>
            Add to knowledge
          </button>
        </section>
      </div>
    </div>
  );

  if (openProject && chat) {
    return (
      <>
        <ProjectWorkspace
          project={projects.find((p) => p.id === openProject.id) ?? openProject}
          chat={chat}
          onBack={() => onOpen(null)}
          onAsk={onAsk}
          onEditBrief={(p) => void openBrief(p)}
        />
        {briefFor && renderBrief()}
      </>
    );
  }

  return (
    <div className="pv-root">
      <header className="pv-head">
        <div>
          <h2>Projects</h2>
          <p>Each project keeps its own memory. Sakhi recalls what it learned here only while you are here.</p>
        </div>
        {/* The N badge is gone from the face of the button. The shortcut still
            works — it moved into the tooltip, where it is available to anyone
            who wants it without sitting on the primary action all day. */}
        <button
          className="pv-new"
          onClick={() => setCreating(true)}
          title="New project (N)"
        >
          <Plus size={16} strokeWidth={2} />
          New project
        </button>
      </header>

      {/* What the page is holding, before you read a single card. */}
      {!loading && projects.length > 0 && (
        <div className="pv-stats">
          <div className="pv-stat">
            <span className="pv-stat-num">{stats.total}</span>
            <span className="pv-stat-label">
              <FolderGit2 size={12} /> {stats.total === 1 ? 'Project' : 'Projects'}
            </span>
          </div>
          <div className="pv-stat">
            <span className="pv-stat-num">{stats.memories}</span>
            <span className="pv-stat-label"><Brain size={12} /> Remembered</span>
          </div>
          <div className="pv-stat">
            <span className="pv-stat-num">{stats.briefed}</span>
            <span className="pv-stat-label"><BookOpen size={12} /> Briefed</span>
          </div>
          <div className="pv-stat">
            <span className="pv-stat-num">{stats.starred}</span>
            <span className="pv-stat-label"><Star size={12} /> Starred</span>
          </div>
        </div>
      )}

      {/* Search and ordering. Hidden below three projects, where a filter bar
          costs more attention than it saves. */}
      {projects.length > 2 && (
        <div className="pv-toolbar">
          <div className="pv-search">
            <Search size={14} />
            <input
              ref={filterRef}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter projects…   /"
              aria-label="Filter projects"
            />
            {filter && <button onClick={() => setFilter('')} aria-label="Clear filter"><X size={12} /></button>}
          </div>
          <div className="pv-sort" role="tablist" aria-label="Sort projects">
            {([
              ['recent', 'Recent'],
              ['name', 'Name'],
              ['memory', 'Most learned'],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                role="tab"
                aria-selected={sort === id}
                className={sort === id ? 'is-on' : ''}
                onClick={() => setSort(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {creating && (
        <CreateProjectModal onClose={() => setCreating(false)} onCreate={submit} />
      )}

      {loading && <p className="pv-empty">Loading…</p>}

      {!loading && projects.length === 0 && (
        <p className="pv-empty">
          No projects yet. Create one to give a piece of work its own memory.
        </p>
      )}

      {!loading && projects.length > 0 && shown.length === 0 && (
        <p className="pv-empty">Nothing matches “{filter}”.</p>
      )}

      <div className="pv-grid">
        {shown.map((p) => {
          const pins = pinned[p.id] ?? [];
          const recents = recent[p.id] ?? [];
          const starred = favourites.includes(p.id);
          const briefed = (p.instructions ?? '').trim().length > 0;
          return (
            <div
              key={p.id}
              className={`pv-card ${
                activeId === p.id ? 'is-active' : ''
              } ${starred ? 'is-starred' : ''}`}
            >
              {/* Starring sits outside the open-project button so it does not
                  navigate away from the page you are organising. */}
              <button
                className={`pv-star ${starred ? 'is-on' : ''}`}
                onClick={() => toggleFavourite(p.id)}
                aria-pressed={starred}
                title={starred ? 'Remove from the top of the list' : 'Keep at the top of the list'}
              >
                <Star size={14} fill={starred ? 'currentColor' : 'none'} />
              </button>

              <button className="pv-card-main" onClick={() => onOpen(p)}>
                <span className="pv-card-head">
                  <span className="pv-monogram" aria-hidden="true">{monogram(p.name)}</span>
                  <span className="pv-card-titles">
                    <span className="pv-card-title">
                      {p.name}
                      {activeId === p.id && <span className="pv-badge">Active</span>}
                    </span>
                    {/* The two facts a workspace list is read for: when you
                        were last in it, and how much it knows. */}
                    <span className="pv-card-meta">
                      <span><Clock size={11} /> {relativeTime(p.updatedAt)}</span>
                      <span><Brain size={11} /> {p.memoryCount}</span>
                      {briefed && <span><BookOpen size={11} /> Briefed</span>}
                    </span>
                  </span>
                </span>
                {p.description && <span className="pv-card-desc">{p.description}</span>}
                {p.rootPath && <span className="pv-card-path">{p.rootPath}</span>}
              </button>

              {/* The shortcuts you built yourself, on the card rather than a
                  layer down — a pinned prompt you have to open a panel to
                  reach is not a shortcut. */}
              {onAsk && (pins.length > 0 || recents.length > 0) && (
                <div className="pv-quickrow">
                  {pins.slice(0, 3).map((t) => (
                    /* Shown filled in rather than as the raw template — a chip
                       reading "Standup update for {{name}}" looks like a bug. */
                    <button key={t} className="pv-quick is-pin" onClick={() => send(p, fill(t, p))} title={fill(t, p)}>
                      <Pin size={11} /> {fill(t, p).split('\n')[0].slice(0, 34)}
                    </button>
                  ))}
                  {recents.slice(0, pins.length ? 1 : 2).map((t) => (
                    <button key={t} className="pv-quick" onClick={() => send(p, t)} title={t}>
                      <Clock size={11} /> {t.split('\n')[0].slice(0, 34)}
                    </button>
                  ))}
                </div>
              )}

              <div className="pv-card-foot">
                {onAsk && (
                  <button className="pv-ask" onClick={() => openAsk(p)} title="Ask inside this project">
                    <MessageSquarePlus size={13} />
                    Ask
                  </button>
                )}
                <button
                  className="pv-mem"
                  onClick={() => setPeek(peek === p.id ? null : p.id)}
                  title={`What Sakhi remembers here — ${p.memoryCount} ${
                    p.memoryCount === 1 ? 'item' : 'items'
                  }`}
                >
                  {/* The count alone. Spelling out "remembered" pushed the
                      fourth action onto a second row at the narrowest column
                      the grid allows. */}
                  <Brain size={13} />
                  {p.memoryCount}
                </button>
                <button className="pv-mem" onClick={() => void openBrief(p)} title="Instructions and knowledge">
                  <BookOpen size={13} />
                  Brief
                </button>
                <button className="pv-del" onClick={() => remove(p)} title="Delete project">
                  <Trash2 size={13} />
                </button>
              </div>

              {peek === p.id && (
                <ul className="pv-memories">
                  {memories.length === 0 && <li className="pv-mem-empty">Nothing learned here yet.</li>}
                  {memories.map((m) => (
                    <li key={m.id}>
                      <span className={`pv-kind pv-kind--${m.kind}`}>{m.kind}</span>
                      {m.content}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>

      {/* ── Ask ───────────────────────────────────────────────────────
          A composer that opens a thread inside the project, with the standing
          questions of a working day one click from the cursor. Everything
          sent from here carries the project's brief, knowledge and memory,
          because it is filed against the project. */}
      {askFor && onAsk && (
        <div className="pv-modal" onClick={() => setAskFor(null)}>
          <div className="pv-sheet pv-sheet--ask" onClick={(e) => e.stopPropagation()}>
            <header className="pv-sheet-head">
              <MessageSquarePlus size={17} />
              <div>
                <strong>Ask in {askFor.name}</strong>
                <span>Starts a new thread — the project's brief, knowledge and memory apply</span>
              </div>
              <button onClick={() => setAskFor(null)} aria-label="Close"><X size={17} /></button>
            </header>

            <div className="pv-ask-body">
              <textarea
                ref={draftRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  // Enter sends; Shift+Enter is how you write a second line.
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    send(askFor, draft);
                  }
                }}
                placeholder={`What do you need from ${askFor.name}? Enter sends, Shift+Enter for a new line.`}
              />

              <div className="pv-ask-actions">
                <button
                  className="pv-pinbtn"
                  onClick={() => togglePin(askFor.id, draft.trim())}
                  disabled={!draft.trim()}
                  title="Keep this on the card as a one-click shortcut"
                >
                  {(pinned[askFor.id] ?? []).includes(draft.trim())
                    ? <><PinOff size={13} /> Unpin</>
                    : <><Pin size={13} /> Pin this</>}
                </button>
                <button className="pv-send" onClick={() => send(askFor, draft)} disabled={!draft.trim()}>
                  <Send size={14} /> Ask
                </button>
              </div>

              {/* ── Standing prompts ─────────────────────────────── */}
              <section className="pv-sect pv-packs">
                <h4><Sparkles size={13} /> Standing prompts</h4>
                <div className="pv-packtabs">
                  {PROMPT_PACKS.map((g) => (
                    <button
                      key={g.group}
                      className={pack === g.group ? 'is-on' : ''}
                      onClick={() => setPack(g.group)}
                    >
                      {g.group}
                    </button>
                  ))}
                </div>
                <ul className="pv-prompts">
                  {PROMPT_PACKS.find((g) => g.group === pack)!.prompts.map((pr) => {
                    const text = fill(pr.text, askFor);
                    const isPinned = (pinned[askFor.id] ?? []).includes(pr.text);
                    return (
                      <li key={pr.label}>
                        {/* Loads the composer rather than firing immediately:
                            half of these want a line of context added before
                            they are worth asking. */}
                        <button className="pv-prompt" onClick={() => { setDraft(text); draftRef.current?.focus(); }}>
                          <strong>{pr.label}</strong>
                          <span>{pr.text.replace(/\{\{name\}\}/g, askFor.name).split('\n')[0]}</span>
                        </button>
                        <button
                          className={`pv-prompt-pin ${isPinned ? 'is-on' : ''}`}
                          onClick={() => togglePin(askFor.id, pr.text)}
                          aria-label={isPinned ? `Unpin ${pr.label}` : `Pin ${pr.label}`}
                          title={isPinned ? 'Unpin from the card' : 'Pin to the card'}
                        >
                          {isPinned ? <PinOff size={13} /> : <Pin size={13} />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>

              {(recent[askFor.id] ?? []).length > 0 && (
                <section className="pv-sect">
                  <h4><Clock size={13} /> Asked recently</h4>
                  <ul className="pv-recents">
                    {(recent[askFor.id] ?? []).map((r) => (
                      <li key={r}>
                        <button onClick={() => { setDraft(r); draftRef.current?.focus(); }} title={r}>
                          {r.split('\n')[0]}
                        </button>
                      </li>
                    ))}
                  </ul>
                  <button
                    className="pv-clearrecent"
                    onClick={() => {
                      const next = { ...recent, [askFor.id]: [] };
                      setRecent(next);
                      writeBag(RECENT_KEY, next);
                    }}
                  >
                    Clear history
                  </button>
                </section>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Project brief ─────────────────────────────────────────────
          Instructions and knowledge both ride in the system prompt for every
          turn inside this project, so this panel is the project's standing
          context rather than a settings screen. */}
      {briefFor && renderBrief()}
    </div>
  );
}
