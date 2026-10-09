import os from 'node:os';
import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { db } from '../db/client.js';
import { notes as notesStore } from '../workspace/store.js';
import { onSync } from '../sync/log.js';

/**
 * Sakhi's Brain: everything the assistant knows about the user's work, as one
 * linked graph — and, when a vault is chosen, as an Obsidian vault.
 *
 *   project ── chat        a conversation held inside a project, or naming it
 *   project ── task/event  workspace items filed under the project
 *   project ── note        notes filed under it, and [[wiki links]] anywhere
 *   project ── memory      what Sakhi remembered about it
 *
 * The vault is plain Markdown under `<vault>/Sakhi/`, so Obsidian's graph,
 * backlinks and search work on it natively. Notes are two-way: a note edited
 * (or created) in Obsidian's `Sakhi/Notes` folder comes back into the
 * workspace on the next sync. Everything else is written by Sakhi and
 * rewritten on each sync.
 */

export type BrainKind = 'note' | 'chat' | 'project' | 'task' | 'event' | 'memory' | 'day';
export type DomainCategory = 'tech' | 'study' | 'project' | 'research' | 'personal' | 'general';

export interface BrainNode {
  id: string;
  kind: BrainKind;
  title: string;
  snippet: string;
  updatedAt: string;
  projectId?: string | null;
  /** Its page in the vault, relative to <vault>/Sakhi. */
  rel?: string;
  domain?: DomainCategory;
  domainLabel?: string;
  topics?: string[];
}
export interface BrainLink { from: string; to: string; kind: 'in-project' | 'mentions' | 'wiki' | 'on-day' }
export interface BrainGraph { nodes: BrainNode[]; links: BrainLink[]; vault: VaultState }

/* ─── settings ──────────────────────────────────────────────────────── */

export interface VaultState { path: string | null; lastSync: string | null; error: string | null; files: number }
const state: VaultState = { path: null, lastSync: null, error: null, files: 0 };
const KEY = 'brain.vaultPath';

export async function loadVaultPath(): Promise<string | null> {
  if (state.path === null) {
    const saved = await db.getSetting(KEY);
    if (saved !== null && saved !== undefined) {
      state.path = saved.trim() ? saved.trim() : null;
    } else {
      const existing = obsidianVaults();
      if (existing.length > 0) {
        state.path = existing[0].path;
      } else {
        state.path = null;
      }
      if (state.path) {
        await db.setSetting(KEY, state.path);
      }
    }
  }
  return state.path;
}

export async function setVaultPath(p: string | null): Promise<void> {
  state.path = p;
  await db.setSetting(KEY, p ?? '');
}

/** Check whether Obsidian is installed or detected on this machine. */
export function isObsidianInstalled(): boolean {
  const file = process.platform === 'win32'
    ? path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'obsidian', 'obsidian.json')
    : process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support', 'obsidian', 'obsidian.json')
      : path.join(os.homedir(), '.config', 'obsidian', 'obsidian.json');
  if (existsSync(file)) return true;

  if (process.platform === 'win32') {
    const localExe = path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'Obsidian', 'Obsidian.exe');
    const progExe = path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Obsidian', 'Obsidian.exe');
    const progExeX86 = path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Obsidian', 'Obsidian.exe');
    if (existsSync(localExe) || existsSync(progExe) || existsSync(progExeX86)) return true;
  } else if (process.platform === 'darwin') {
    if (existsSync('/Applications/Obsidian.app') || existsSync(path.join(os.homedir(), 'Applications', 'Obsidian.app'))) return true;
  } else {
    if (existsSync('/usr/bin/obsidian') || existsSync('/usr/local/bin/obsidian') || existsSync(path.join(os.homedir(), '.local', 'bin', 'obsidian'))) return true;
  }
  return false;
}

/** Obsidian's own list of vaults (%APPDATA%/obsidian/obsidian.json). */
export function obsidianVaults(): { path: string; name: string; open: boolean }[] {
  const file = process.platform === 'win32'
    ? path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'obsidian', 'obsidian.json')
    : process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support', 'obsidian', 'obsidian.json')
      : path.join(os.homedir(), '.config', 'obsidian', 'obsidian.json');
  try {
    const j = JSON.parse(readFileSync(file, 'utf8')) as { vaults?: Record<string, { path: string; ts?: number; open?: boolean }> };
    return Object.values(j.vaults ?? {})
      .filter((v) => v.path && existsSync(v.path))
      .sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0))
      .map((v) => ({ path: v.path, name: path.basename(v.path), open: Boolean(v.open) }));
  } catch {
    return [];
  }
}

export function defaultNewVault(): string {
  return path.join(os.homedir(), 'Documents', 'Sakhi Brain');
}

/* ─── the graph ─────────────────────────────────────────────────────── */

const WIKI = /\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|[^\]\n]+)?\]\]/g;
const norm = (s: string) => s.trim().toLowerCase();

/**
 * Does this chat talk about the project? Its name as a whole word — and never
 * a project named after the assistant itself, which every "hey Sakhi" names.
 */
function mentions(text: string, projectName: string): boolean {
  const n = projectName.trim();
  if (n.length < 4 || /^(?:sakhi|saki|sakai)$/i.test(n)) return false;
  return new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\const norm = (s: string) => s.trim().toLowerCase();')}\\b`, 'i').test(text);
}
const clip = (s: string, n = 180) => s.replace(/\s+/g, ' ').trim().slice(0, n);

/* File names, shared by the graph and the vault writer so a node always
   opens the page that was written for it. */
const safeName = (s: string) => s.replace(/[<>:"/\\|?*\x00-\x1f#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) || 'Untitled';
const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function chatFileNames(chats: { id: string; title: string; createdAt: Date }[]): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  for (const c of chats) {
    let n = `${dayOf(c.createdAt)} ${safeName(c.title)}`;
    if (used.has(n.toLowerCase())) n = `${n} (${c.id.slice(0, 4)})`;
    used.add(n.toLowerCase());
    out.set(c.id, n);
  }
  return out;
}

const TECH_KEYWORDS = new RegExp(
  '\\b(code|coding|programming|developer|rust|python|javascript|typescript|c\\+\\+|golang|react|nextjs|vite|' +
  'node|express|api|backend|frontend|css|html|database|sqlite|sql|postgres|mongodb|prisma|redis|docker|' +
  'git|github|repo|terminal|linux|compiler|architecture|algorithm|debug|bug|error|refactor|framework|' +
  'server|client|websocket|sdk|npm|cargo|dev|software|web|fullstack|ai|llm|model|ollama|gemini|openai|anthropic)\\b',
  'i'
);

const STUDY_KEYWORDS = new RegExp(
  '\\b(study|studying|learn|learning|course|lecture|tutorial|book|paper|exam|syllabus|theory|concept|' +
  'notes|research|science|physics|math|mathematics|biology|chemistry|history|philosophy|literature|' +
  'summary|definition|memorize|guide|curriculum|academic|education|student|university|school)\\b',
  'i'
);

const RESEARCH_KEYWORDS = new RegExp(
  '\\b(research|investigate|analysis|dossier|sources|findings|evidence|comparison|benchmark|deep dive|literature|insights)\\b',
  'i'
);

const PROJECT_KEYWORDS = new RegExp(
  '\\b(project|milestone|deadline|deliverable|client|roadmap|sprint|tasks|deploy|launch|status)\\b',
  'i'
);

export function characterizeNode(title: string, text: string, kind: BrainKind): { domain: DomainCategory; domainLabel: string; topics: string[] } {
  const combined = `${title} ${text}`.toLowerCase();
  
  const topicSet = new Set<string>();
  for (const m of combined.matchAll(/#([a-z0-9_-]+)/g)) {
    topicSet.add(m[1].toLowerCase());
  }

  const commonTopics = [
    'rust', 'react', 'python', 'typescript', 'javascript', 'ai', 'llm', 'web', 'database', 'sqlite',
    'linux', 'git', 'algorithm', 'physics', 'math', 'research', 'history', 'docker', 'api', 'electron',
    'obsidian', 'css', 'design', 'architecture'
  ];
  for (const t of commonTopics) {
    if (new RegExp(`\\b${t}\\b`, 'i').test(combined)) {
      topicSet.add(t);
    }
  }

  let domain: DomainCategory = 'general';
  if (kind === 'project' || PROJECT_KEYWORDS.test(combined)) {
    domain = 'project';
  } else if (RESEARCH_KEYWORDS.test(combined)) {
    domain = 'research';
  } else if (TECH_KEYWORDS.test(combined)) {
    domain = 'tech';
  } else if (STUDY_KEYWORDS.test(combined)) {
    domain = 'study';
  } else if (kind === 'day') {
    domain = 'personal';
  }

  const labels: Record<DomainCategory, string> = {
    tech: 'Tech',
    study: 'Study',
    project: 'Project',
    research: 'Research',
    personal: 'Personal',
    general: 'General',
  };

  return {
    domain,
    domainLabel: labels[domain],
    topics: Array.from(topicSet).slice(0, 5),
  };
}

interface Gathered {
  projects: { id: string; name: string; description: string | null; instructions: string | null; updatedAt: Date }[];
  chats: { id: string; title: string; projectId: string | null; updatedAt: Date; createdAt: Date; messages: { role: string; content: string; createdAt: Date }[] }[];
  notes: { id: string; title: string; content: string; projectId: string | null; updatedAt: Date }[];
  tasks: { id: string; title: string; status: string; dueAt: Date | null; projectId: string | null; description: string | null; updatedAt: Date }[];
  events: { id: string; title: string; startsAt: Date; endsAt: Date | null; projectId: string | null; notes: string | null; updatedAt: Date }[];
  memories: { id: string; content: string; kind: string; projectId: string | null; createdAt: Date }[];
}

async function gather(): Promise<Gathered> {
  const r = db.raw as any;
  const [projects, convos, notes, tasks, events, memories] = await Promise.all([
    r.project.findMany({ where: { archivedAt: null }, orderBy: { updatedAt: 'desc' }, take: 200 }).catch(() => []),
    r.conversation.findMany({
      orderBy: { updatedAt: 'desc' }, take: 150,
      include: { messages: { orderBy: { createdAt: 'asc' }, take: 60, select: { role: true, content: true, createdAt: true } } },
    }).catch(() => []),
    r.note.findMany({ orderBy: { updatedAt: 'desc' }, take: 1000 }).catch(() => []),
    r.workspaceTask.findMany({ orderBy: { updatedAt: 'desc' }, take: 500 }).catch(() => []),
    r.calendarEvent.findMany({ orderBy: { startsAt: 'desc' }, take: 500 }).catch(() => []),
    r.memory.findMany({ orderBy: { createdAt: 'desc' }, take: 500 }).catch(() => []),
  ]);
  const chats = (convos as any[])
    .filter((c) => c.messages?.length)
    .map((c) => {
      const firstUser = c.messages.find((m: any) => m.role === 'user')?.content ?? '';
      return { id: c.id, title: (c.title || clip(firstUser, 60) || 'Chat').replace(/\s+/g, ' '), projectId: c.projectId, updatedAt: c.updatedAt, createdAt: c.createdAt, messages: c.messages };
    });
  return { projects, chats, notes, tasks, events, memories };
}

export async function brainGraph(): Promise<BrainGraph> {
  await loadVaultPath();
  const g = await gather();
  const chatName = chatFileNames(g.chats);
  const projFile = new Map(g.projects.map((p) => [p.id, `Projects/${safeName(p.name)}.md`]));
  const nodes: BrainNode[] = [];
  const links: BrainLink[] = [];
  const byTitle = new Map<string, string>();
  const add = (n: BrainNode) => { nodes.push(n); if (!byTitle.has(norm(n.title))) byTitle.set(norm(n.title), n.id); };
  const inProject = (from: string, projectId: string | null | undefined) => {
    if (projectId && g.projects.some((p) => p.id === projectId)) links.push({ from, to: `project:${projectId}`, kind: 'in-project' });
  };

  for (const p of g.projects) {
    const char = characterizeNode(p.name, p.description ?? p.instructions ?? '', 'project');
    add({
      id: `project:${p.id}`, kind: 'project', title: p.name,
      snippet: clip(p.description ?? p.instructions ?? ''), updatedAt: p.updatedAt.toISOString(),
      rel: projFile.get(p.id), domain: char.domain, domainLabel: char.domainLabel, topics: char.topics,
    });
  }

  for (const n of g.notes) {
    const char = characterizeNode(n.title, n.content, 'note');
    add({
      id: `note:${n.id}`, kind: 'note', title: n.title,
      snippet: clip(n.content), updatedAt: n.updatedAt.toISOString(), projectId: n.projectId,
      rel: `Notes/${safeName(n.title)}.md`, domain: char.domain, domainLabel: char.domainLabel, topics: char.topics,
    });
    inProject(`note:${n.id}`, n.projectId);
  }

  for (const c of g.chats) {
    const text = c.messages.map((m) => m.content).join(' ');
    const char = characterizeNode(c.title, text, 'chat');
    add({
      id: `chat:${c.id}`, kind: 'chat', title: c.title,
      snippet: clip(c.messages.find((m) => m.role === 'user')?.content ?? ''),
      updatedAt: c.updatedAt.toISOString(), projectId: c.projectId,
      rel: `Chats/${chatName.get(c.id)}.md`, domain: char.domain, domainLabel: char.domainLabel, topics: char.topics,
    });
    inProject(`chat:${c.id}`, c.projectId);
    /* A chat that names a project belongs to its story even when it was held
       in the main thread. */
    for (const p of g.projects) {
      if (p.id !== c.projectId && mentions(text, p.name)) links.push({ from: `chat:${c.id}`, to: `project:${p.id}`, kind: 'mentions' });
    }
  }

  for (const t of g.tasks) {
    const char = characterizeNode(t.title, t.description ?? '', 'task');
    add({
      id: `task:${t.id}`, kind: 'task', title: t.title,
      snippet: `${t.status === 'done' ? 'Done' : 'Open'}${t.dueAt ? ` · due ${t.dueAt.toLocaleString()}` : ''}`,
      updatedAt: t.updatedAt.toISOString(), projectId: t.projectId,
      rel: t.dueAt ? `Calendar/${dayOf(t.dueAt)}.md` : (t.projectId ? projFile.get(t.projectId) : undefined),
      domain: char.domain, domainLabel: char.domainLabel, topics: char.topics,
    });
    inProject(`task:${t.id}`, t.projectId);
  }

  for (const e of g.events) {
    const char = characterizeNode(e.title, e.notes ?? '', 'event');
    add({
      id: `event:${e.id}`, kind: 'event', title: e.title,
      snippet: e.startsAt.toLocaleString(), updatedAt: e.updatedAt.toISOString(), projectId: e.projectId,
      rel: `Calendar/${dayOf(e.startsAt)}.md`, domain: char.domain, domainLabel: char.domainLabel, topics: char.topics,
    });
    inProject(`event:${e.id}`, e.projectId);
  }

  for (const m of g.memories) {
    const char = characterizeNode(m.content, m.content, 'memory');
    add({
      id: `memory:${m.id}`, kind: 'memory', title: clip(m.content, 60),
      snippet: clip(m.content), updatedAt: m.createdAt.toISOString(), projectId: m.projectId,
      rel: 'Memory.md', domain: char.domain, domainLabel: char.domainLabel, topics: char.topics,
    });
    inProject(`memory:${m.id}`, m.projectId);
  }

  /* Daily hubs, like Obsidian's daily notes: what happened on a day hangs
     off that day, so the graph reads as a timeline as well as by project. */
  const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const dayIds = new Set<string>();
  const onDay = (from: string, d: Date | null | undefined) => {
    if (!d) return;
    const k = dayKey(d);
    if (!dayIds.has(k)) {
      dayIds.add(k);
      add({
        id: `day:${k}`, kind: 'day', title: k,
        snippet: d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
        updatedAt: d.toISOString(), rel: `Calendar/${k}.md`, domain: 'personal', domainLabel: 'Personal', topics: [],
      });
    }
    links.push({ from, to: `day:${k}`, kind: 'on-day' });
  };
  for (const c of g.chats) onDay(`chat:${c.id}`, c.createdAt);
  for (const t of g.tasks) onDay(`task:${t.id}`, t.dueAt);
  for (const e of g.events) onDay(`event:${e.id}`, e.startsAt);

  /* [[wiki links]] in notes resolve against every title in the brain. */
  for (const n of g.notes) {
    for (const m of n.content.matchAll(WIKI)) {
      const to = byTitle.get(norm(m[1]));
      if (to && to !== `note:${n.id}`) links.push({ from: `note:${n.id}`, to, kind: 'wiki' });
    }
  }
  return { nodes, links, vault: { ...state } };
}

/* ─── the vault ─────────────────────────────────────────────────────── */

const MARK = 'sakhi: generated';
const safe = (s: string) => s.replace(/[<>:"/\\|?*\x00-\x1f#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) || 'Untitled';
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const front = (fields: Record<string, string | null | undefined>) =>
  `---\n${MARK.replace(': ', ': ')}\n${Object.entries(fields).filter(([, v]) => v).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n')}\n---\n`;

interface SyncMemo { written: Record<string, number> } // file → mtime we left it at

function stripFront(s: string): string {
  return s.replace(/^---\n[\s\S]*?\n---\n?/, '');
}

/**
 * Writes the brain into `<vault>/Sakhi/` and pulls note edits back.
 * Returns how many files were written.
 */
export async function syncVault(vaultOverride?: string): Promise<VaultState> {
  const vault = vaultOverride ?? (await loadVaultPath());
  if (!vault) return { ...state };
  const root = path.join(vault, 'Sakhi');
  const memoFile = path.join(root, '.sakhi-sync.json');
  try {
    await mkdir(root, { recursive: true });
    const memo: SyncMemo = await readFile(memoFile, 'utf8').then((s) => JSON.parse(s)).catch(() => ({ written: {} }));

    /* 1. Notes edited or added in Obsidian come back first. */
    const notesDir = path.join(root, 'Notes');
    await mkdir(notesDir, { recursive: true });
    for (const f of await readdir(notesDir).catch(() => [] as string[])) {
      if (!f.endsWith('.md')) continue;
      const full = path.join(notesDir, f);
      const st = await stat(full).catch(() => null);
      if (!st) continue;
      const known = memo.written[full];
      if (known && Math.abs(st.mtimeMs - known) < 1500) continue; // untouched since we wrote it
      const text = await readFile(full, 'utf8');
      const id = text.match(/^id:\s*"([^"]+)"/m)?.[1];
      const body = stripFront(text).replace(/\n\n---\n\*Filed under[\s\S]*$/, '').trim();
      const title = path.basename(f, '.md');
      if (id) await notesStore.update(id, { title, content: body }).catch(() => {});
      else await notesStore.create({ title, content: body }).catch(() => {});
    }

    /* 2. Write everything out. */
    const g = await gather();
    const projName = new Map(g.projects.map((p) => [p.id, safe(p.name)]));
    const files = new Map<string, string>();
    const put = (rel: string, body: string) => files.set(path.join(root, rel), body);
    const projLink = (id: string | null) => (id && projName.has(id) ? `[[Projects/${projName.get(id)}|${projName.get(id)}]]` : '');

    /* Unique file names: three "Hey Sakhi" chats on one day are three files. */
    const chatName = chatFileNames(g.chats);
    for (const p of g.projects) {
      const name = projName.get(p.id)!;
      const chats = g.chats.filter((c) => c.projectId === p.id || mentions(c.messages.map((m) => m.content).join(' '), p.name));
      const tasks = g.tasks.filter((t) => t.projectId === p.id);
      const notes = g.notes.filter((n) => n.projectId === p.id);
      const mems = g.memories.filter((m) => m.projectId === p.id);
      put(`Projects/${name}.md`, front({ type: 'project', id: p.id }) +
        `# ${p.name}\n\n${p.description ?? ''}\n\n${p.instructions ? `## Instructions\n${p.instructions}\n\n` : ''}` +
        `## Tasks\n${tasks.map((t) => `- [${t.status === 'done' ? 'x' : ' '}] ${t.title}${t.dueAt ? ` 📅 ${day(t.dueAt)}` : ''}`).join('\n') || '_None yet._'}\n\n` +
        `## Chats\n${chats.map((c) => `- [[Chats/${chatName.get(c.id)}|${c.title}]]`).join('\n') || '_None yet._'}\n\n` +
        `## Notes\n${notes.map((n) => `- [[Notes/${safe(n.title)}|${n.title}]]`).join('\n') || '_None yet._'}\n\n` +
        `## What Sakhi remembers\n${mems.map((m) => `- ${m.content.replace(/\n/g, ' ')}`).join('\n') || '_Nothing yet._'}\n\n#project`);
    }
    for (const c of g.chats) {
      const transcript = c.messages.slice(-40).map((m) => `**${m.role === 'user' ? 'You' : m.role === 'assistant' ? 'Sakhi' : m.role}:** ${m.content.slice(0, 4000)}`).join('\n\n');
      put(`Chats/${chatName.get(c.id)}.md`, front({ type: 'chat', id: c.id, date: day(c.createdAt) }) +
        `# ${c.title}\n\nDay: [[Calendar/${day(c.createdAt)}|${day(c.createdAt)}]]${projLink(c.projectId) ? ` · Project: ${projLink(c.projectId)}` : ''}\n\n${transcript}\n\n#chat`);
    }
    for (const n of g.notes) {
      put(`Notes/${safe(n.title)}.md`, front({ type: 'note', id: n.id }) + `${n.content}${n.projectId && projName.has(n.projectId) ? `\n\n---\n*Filed under ${projLink(n.projectId)}*` : ''}`);
    }
    const days = new Map<string, string[]>();
    for (const t of g.tasks) if (t.dueAt) days.set(day(t.dueAt), [...(days.get(day(t.dueAt)) ?? []), `- [${t.status === 'done' ? 'x' : ' '}] ${t.dueAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} ${t.title} ${projLink(t.projectId)}`]);
    for (const e of g.events) days.set(day(e.startsAt), [...(days.get(day(e.startsAt)) ?? []), `- 🗓 ${e.startsAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} ${e.title} ${projLink(e.projectId)}`]);
    for (const c of g.chats) days.set(day(c.createdAt), [...(days.get(day(c.createdAt)) ?? []), `- 💬 [[Chats/${chatName.get(c.id)}|${c.title}]] ${projLink(c.projectId)}`]);
    for (const [d, lines] of days) put(`Calendar/${d}.md`, front({ type: 'day', date: d }) + `# ${d}\n\n${lines.sort().join('\n')}\n\n#calendar`);
    put('Memory.md', front({ type: 'memory' }) + `# What Sakhi remembers\n\n${g.memories.map((m) => `- (${m.kind}) ${m.content.replace(/\n/g, ' ')} ${projLink(m.projectId)}`).join('\n')}\n`);
    put('Sakhi.md', front({ type: 'home' }) +
      `# Sakhi Brain\n\nEverything you do in Sakhi, linked. Updated ${new Date().toLocaleString()}.\n\n` +
      `## Projects\n${g.projects.map((p) => `- [[Projects/${projName.get(p.id)}|${p.name}]]`).join('\n') || '_None yet._'}\n\n` +
      `## Recent chats\n${g.chats.slice(0, 25).map((c) => `- [[Chats/${chatName.get(c.id)}|${c.title}]]`).join('\n') || '_None yet._'}\n\n` +
      `## Notes\n${g.notes.slice(0, 50).map((n) => `- [[Notes/${safe(n.title)}|${n.title}]]`).join('\n') || '_None yet._'}\n\n[[Memory]]\n`);

    let written = 0;
    for (const [full, body] of files) {
      const old = await readFile(full, 'utf8').catch(() => null);
      if (old !== body) {
        await mkdir(path.dirname(full), { recursive: true });
        await writeFile(full, body, 'utf8');
        written++;
      }
      const st = await stat(full).catch(() => null);
      if (st) memo.written[full] = st.mtimeMs;
    }

    /* 3. Generated files whose source is gone (a deleted chat) go too. Only
       files carrying Sakhi's marker are ever removed. */
    for (const sub of ['Projects', 'Chats', 'Notes', 'Calendar']) {
      const dir = path.join(root, sub);
      for (const f of await readdir(dir).catch(() => [] as string[])) {
        const full = path.join(dir, f);
        if (!f.endsWith('.md') || files.has(full)) continue;
        const head = await readFile(full, 'utf8').then((s) => s.slice(0, 80)).catch(() => '');
        if (head.includes(MARK) && memo.written[full] !== undefined) { await unlink(full).catch(() => {}); delete memo.written[full]; }
      }
    }
    await writeFile(memoFile, JSON.stringify(memo), 'utf8');
    state.lastSync = new Date().toISOString();
    state.error = null;
    state.files = files.size;
    void written;
  } catch (e) {
    state.error = (e as Error).message;
  }
  return { ...state };
}

let timer: NodeJS.Timeout | null = null;
let debouncedSyncTimer: NodeJS.Timeout | null = null;

/** Trigger a debounced background vault sync (e.g. after a chat or note edit). */
export function triggerBrainSync(delay = 1200): void {
  if (debouncedSyncTimer) clearTimeout(debouncedSyncTimer);
  debouncedSyncTimer = setTimeout(() => {
    debouncedSyncTimer = null;
    void syncVault().catch(() => {});
  }, delay);
  debouncedSyncTimer.unref?.();
}

/** Keeps the vault current in the background (every 2 minutes) and on workspace updates. */
export function startBrainSync(): void {
  if (timer) return;
  timer = setInterval(() => { void syncVault(); }, 120_000);
  timer.unref?.();
  onSync(() => { triggerBrainSync(); });
  void syncVault();
}

/* ─── recall ─────────────────────────────────────────────────────────── */

let cache: { at: number; g: BrainGraph } | null = null;
const STOP = new Set('about after again also because been before being could does doing from have here into just like make more need only open over please sakhi should some than that their them then there these they this those very want what when where which while with would your'.split(' '));

/**
 * The few things in the Brain that bear on this message — notes, past chats,
 * projects, tasks — as short lines for the system prompt. This is what lets
 * Sakhi say "last week you asked about…" or pick up a project's notes without
 * being told. Keyword overlap on titles and snippets; cached for a minute.
 */
let rebuilding: Promise<void> | null = null;

export async function brainRecall(message: string, limit = 6): Promise<string[]> {
  const words = [...new Set((message.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []).filter((w) => !STOP.has(w)))];
  if (!words.length) return [];
  /* The graph is rebuilt behind the turn once it is a minute old; only the
     first recall waits for it. */
  if (!cache) cache = { at: Date.now(), g: await brainGraph() };
  else if (Date.now() - cache.at > 60_000 && !rebuilding) {
    rebuilding = brainGraph()
      .then((g) => { cache = { at: Date.now(), g }; })
      .catch(() => {})
      .finally(() => { rebuilding = null; });
  }
  const scored = cache.g.nodes
    .filter((n) => n.kind !== 'day')
    .map((n) => {
      const t = n.title.toLowerCase();
      const s = n.snippet.toLowerCase();
      let score = 0;
      for (const w of words) { if (t.includes(w)) score += 2; else if (s.includes(w)) score += 1; }
      return { n, score };
    })
    .filter((x) => x.score >= Math.min(3, words.length + 1))
    .sort((a, b) => b.score - a.score || b.n.updatedAt.localeCompare(a.n.updatedAt))
    .filter((x, i, all) => all.findIndex((y) => y.n.title.toLowerCase() === x.n.title.toLowerCase()) === i)
    .slice(0, limit);
  return scored.map(({ n }) => `- (${n.kind}, ${n.updatedAt.slice(0, 10)}) ${n.title}${n.snippet && n.snippet !== n.title ? `: ${n.snippet}` : ''}`);
}
