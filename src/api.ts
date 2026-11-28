import type { ModelInfo, ProviderId } from './modelStore';
import { storedHost } from './connect/host';

/**
 * The one place the frontend talks to the backend.
 *
 * Everything the assistant does — reasoning, tool execution, provider calls —
 * happens on the other side of this file. The frontend posts a message and then
 * only listens; the answer arrives over the event stream, never as an HTTP
 * response body. That is what keeps the UI incapable of inventing progress.
 */

/**
 * Where the backend is.
 *
 * Resolved rather than fixed, because this bundle is served to two different
 * machines. On the desktop the page and the API share a host. On a phone the
 * page is served from the desktop's LAN address, and `localhost` there means
 * the phone itself — which is why this reads the host the page was loaded
 * from before falling back.
 */
function resolveApiBase(): string {
  const configured = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '');
  if (configured) return configured;

  /* The packaged mobile app serves its own pages, so the origin names the
     phone rather than the desktop. It stores the address it paired with; see
     connect/host.ts for why this branch cannot affect the desktop or the web
     phone client. */
  const paired = storedHost();
  if (paired) return paired;

  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    if (host && host !== 'localhost' && host !== '127.0.0.1') return `http://${host}:3007`;
  }
  return 'http://localhost:3007';
}

/** Vite exposes only VITE_-prefixed vars; the fallback keeps dev zero-config. */
export const API_BASE = resolveApiBase();

export const EVENTS_URL =
  (import.meta.env.VITE_SSE_URL as string | undefined) ?? `${API_BASE}/api/events`;

/**
 * `replay=0`: this client keeps its own transcript, so replaying the previous
 * turn on a fresh load would show an answer to a question the user cannot see.
 */
export const LIVE_EVENTS_URL = `${EVENTS_URL}${EVENTS_URL.includes('?') ? '&' : '?'}replay=0`;

/* The picker and the backend name providers differently; neither should have to
   know about the other, so the translation lives here. */
const PROVIDER_MAP: Record<ProviderId, string> = {
  gemini: 'gemini',
  claude: 'anthropic',
  openai: 'openai',
  openrouter: 'openrouter',
  local: 'ollama',
};

/** The backend id for a picked model, or undefined to let the backend decide. */
export function backendProvider(m: ModelInfo | null): string | undefined {
  if (!m) return undefined;
  // "Local" covers two runtimes; the fetcher records which one in `description`.
  if (m.provider === 'local') return /LM Studio/i.test(m.description ?? '') ? 'lmstudio' : 'ollama';
  return PROVIDER_MAP[m.provider];
}

export interface SendResult {
  ok: boolean;
  requestId?: string;
  error?: string;
  /**
   * The request was not started: Sakhi needs the owner to verify first. It is
   * being held on the backend under `pendingId`; nothing has run.
   */
  authRequired?: { pendingId: string; reason: string; message: string; expiresAt: number };
}

export async function sendChat(body: {
  attachments?: { id: string; name: string; path?: string; text?: string; size?: number }[];
  message: string;
  conversationId?: string;
  provider?: string;
  model?: string;
  /** Scopes memory recall and storage to one project. */
  projectId?: string;
  /** The composer's Deep research switch. */
  deepResearch?: boolean;
  /** The composer's image switch: this message is a picture to make. */
  imageMode?: 'auto' | 'draw' | 'pixel';
  /** How the words arrived. Spoken requests are checked against the owner when Owner-only voice is on. */
  via?: 'keyboard' | 'voice';
  /** Spoken requests: the id the speech route returned for this utterance. */
  utteranceId?: string;
}): Promise<SendResult> {
  try {
    const r = await fetch(`${API_BASE}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: j.error ?? `Backend returned ${r.status}.` };
    if (j.authRequired) {
      return { ok: true, authRequired: { pendingId: j.pendingId, reason: j.reason, message: j.message, expiresAt: j.expiresAt } };
    }
    return { ok: true, requestId: j.requestId };
  } catch (e) {
    return {
      ok: false,
      error:
        `Cannot reach the Sakhi backend at ${API_BASE}. ` +
        `Start it with "npm run dev" in the server folder. (${(e as Error).message})`,
    };
  }
}

/** A backend-relative path ("/api/artifacts/…") as a URL the page can load. */
export function apiUrl(p: string): string {
  return /^https?:|^data:|^blob:/i.test(p) ? p : `${API_BASE}${p.startsWith('/') ? '' : '/'}${p}`;
}

/** Opens a generated file in its default app, or shows it in the file manager. */
export async function openArtifact(rel: string, reveal = false): Promise<void> {
  await fetch(`${API_BASE}/api/artifacts/open`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rel, reveal }),
  }).catch(() => {});
}

export async function cancelChat(requestId?: string): Promise<void> {
  await fetch(`${API_BASE}/api/chat/cancel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId }),
  }).catch(() => {});
}

/**
 * Answers a permission prompt. The loop is genuinely blocked until this lands.
 *
 * `how` says how the answer arrived. A spoken "yes" is only taken when the
 * backend itself can tie that voice to the owner; a card marked owner-only
 * needs a `proof` from the PIN prompt. When the backend will not take the
 * answer the card stays up, and `needsOwner` says why.
 */
export async function answerPermission(
  id: string, granted: boolean, remember = false,
  how: { via?: 'click' | 'voice'; utteranceId?: string; said?: string; proof?: string } = {}
): Promise<{ ok: boolean; needsOwner?: boolean; error?: string }> {
  try {
    const r = await fetch(`${API_BASE}/api/chat/permission`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, granted, remember, ...how }),
    });
    if (r.ok) return { ok: true };
    const j = await r.json().catch(() => ({}));
    return { ok: false, needsOwner: j.needsOwner === true, error: j.error };
  } catch {
    return { ok: false };
  }
}

export interface ToolStatus {
  name: string;
  title: string;
  description: string;
  requiresPermission: boolean;
  implemented: boolean;
  source: { kind: 'builtin' } | { kind: 'connection'; connectionId: string };
}

export interface AgentInfo {
  name: string;
  title: string;
  purpose: string;
  tools: string[];
  usesConnectedApps: boolean;
}

/** The real specialists the Supervisor routes to. */
export async function fetchAgents(): Promise<AgentInfo[]> {
  try {
    const r = await fetch(`${API_BASE}/api/agents`, { signal: AbortSignal.timeout(4000) });
    return r.ok ? (await r.json()).agents ?? [] : [];
  } catch {
    return [];
  }
}

export async function fetchTools(): Promise<ToolStatus[]> {
  try {
    const r = await fetch(`${API_BASE}/api/tools`);
    if (!r.ok) return [];
    return (await r.json()).tools ?? [];
  } catch {
    return [];
  }
}

/**
 * Ask the backend to load a local model into memory now.
 *
 * Called when a local model is selected, so the weights are read off disk
 * while the user is still typing instead of after they hit send. Silent on
 * failure — a warm-up that did not happen costs time, not correctness.
 */
export async function preloadModel(provider: string, model: string): Promise<void> {
  try {
    await fetch(`${API_BASE}/api/providers/${provider}/preload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(4000),
    });
  } catch {
    /* Backend down or provider unknown — the turn will just load on demand. */
  }
}

export interface SystemInfo {
  cpu: number;
  mem: number;
  memUsedGb: number;
  memTotalGb: number;
  gpu: string | null;
  cores: number;
  cpuModel: string;
  platform: string;
  uptimeSec: number;
}

/** Real CPU/RAM from the backend. Null when it cannot be reached. */
export async function fetchSystem(): Promise<SystemInfo | null> {
  try {
    const r = await fetch(`${API_BASE}/api/system`, { signal: AbortSignal.timeout(2500) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

export async function fetchHealth(): Promise<{ ok: boolean; database?: { ok: boolean } } | null> {
  try {
    const r = await fetch(`${API_BASE}/api/health`, { signal: AbortSignal.timeout(2500) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

/* ─── OPEN WINDOWS (Remote page) ──────────────────────────────────── */
export interface DesktopWindow { pid: number; process: string; app: string; title: string; }

export async function fetchWindows(): Promise<DesktopWindow[]> {
  try {
    const r = await fetch(`${API_BASE}/api/windows`, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return [];
    return (await r.json()).windows ?? [];
  } catch {
    return [];
  }
}

export async function closeDesktopWindow(pid: number): Promise<void> {
  await fetch(`${API_BASE}/api/windows/close`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pid }),
  });
}

export async function closeDesktopApp(application: string): Promise<void> {
  await fetch(`${API_BASE}/api/windows/close-app`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ application }),
  });
}

/* ─── APP CONNECTIONS ─────────────────────────────────────────────────
   Connect an app and Sakhi asks it what it can do. Nothing about any
   specific app is written into this frontend — the action list on a card is
   whatever that app reported about itself. */

export interface DiscoveredTool {
  name: string;
  qualifiedName: string;
  description: string;
  readOnly: boolean;
  destructive: boolean;
}

export interface Connection {
  id: string;
  label: string;
  transport: 'stdio' | 'http';
  enabled: boolean;
  state: 'disconnected' | 'connecting' | 'connected' | 'error';
  serverName?: string;
  serverVersion?: string;
  tools: DiscoveredTool[];
  resourceCount: number;
  promptCount: number;
  error?: string;
  connectedAt?: number;
  catalogId?: string;
  credentials: { name: string; configured: boolean; masked: string | null }[];
}

export interface CatalogEntry {
  id: string;
  label: string;
  blurb: string;
  category: string;
  secrets?: { name: string; label: string; help?: string }[];
  inputs?: { name: string; label: string; placeholder?: string; help?: string }[];
  setupNote?: string;
}

/**
 * `reachable` is carried separately from the two lists because "you have no
 * apps" and "I cannot see your apps" look identical otherwise — an empty
 * panel — and only one of them is the user's problem to fix.
 */
export async function fetchConnections(): Promise<{
  connections: Connection[];
  catalog: CatalogEntry[];
  reachable: boolean;
}> {
  try {
    const r = await fetch(`${API_BASE}/api/connections`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return { connections: [], catalog: [], reachable: false };
    return { ...(await r.json()), reachable: true };
  } catch {
    return { connections: [], catalog: [], reachable: false };
  }
}

/** Shared shape: every mutation returns the updated card or an error to show. */
type ConnResult = { ok: true; connection?: Connection } | { ok: false; error: string };

async function connMutate(path: string, init?: RequestInit): Promise<ConnResult> {
  try {
    const r = await fetch(`${API_BASE}/api/connections${path}`, init);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: j.error ?? `Backend returned ${r.status}.` };
    return { ok: true, connection: j.connection };
  } catch (e) {
    return { ok: false, error: `Cannot reach the backend. (${(e as Error).message})` };
  }
}

export function connectFromCatalog(
  catalogId: string,
  body: { inputs?: Record<string, string>; secrets?: Record<string, string> }
): Promise<ConnResult> {
  return connMutate(`/catalog/${catalogId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function addCustomConnection(body: {
  id: string; label: string; transport: 'stdio' | 'http';
  command?: string; args?: string[]; url?: string;
  authSecret?: string; secrets?: Record<string, string>; env?: Record<string, string>;
}): Promise<ConnResult> {
  return connMutate('', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export const connectApp = (id: string) => connMutate(`/${id}/connect`, { method: 'POST' });
export const disconnectApp = (id: string) => connMutate(`/${id}/disconnect`, { method: 'POST' });
export const refreshApp = (id: string) => connMutate(`/${id}/refresh`, { method: 'POST' });
export const removeApp = (id: string) => connMutate(`/${id}`, { method: 'DELETE' });

/* ─── PROJECTS ────────────────────────────────────────────────────────
   A project is a workspace with its own memory. Chat happens inside one,
   so what Sakhi learns while working on it stays scoped to it. */

export interface Project {
  id: string;
  name: string;
  description?: string | null;
  rootPath?: string | null;
  /** Standing brief prepended to the prompt while this project is active. */
  instructions?: string | null;
  memoryCount: number;
  updatedAt: string;
}

export interface ProjectMemory {
  id: string;
  content: string;
  kind: string;
  createdAt: string;
}

export async function fetchProjects(): Promise<Project[]> {
  try {
    const r = await fetch(`${API_BASE}/api/projects`, { signal: AbortSignal.timeout(4000) });
    return r.ok ? (await r.json()).projects ?? [] : [];
  } catch {
    return [];
  }
}

export async function createProject(body: {
  name: string; description?: string; rootPath?: string;
}): Promise<Project | null> {
  try {
    const r = await fetch(`${API_BASE}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return r.ok ? (await r.json()).project : null;
  } catch {
    return null;
  }
}

export async function deleteProject(id: string): Promise<boolean> {
  try {
    const r = await fetch(`${API_BASE}/api/projects/${id}`, { method: 'DELETE' });
    return r.ok;
  } catch {
    return false;
  }
}

export async function fetchProjectMemories(id: string): Promise<ProjectMemory[]> {
  try {
    const r = await fetch(`${API_BASE}/api/projects/${id}/memories`, {
      signal: AbortSignal.timeout(4000),
    });
    return r.ok ? (await r.json()).memories ?? [] : [];
  } catch {
    return [];
  }
}

/* ─── PROJECT INSTRUCTIONS + KNOWLEDGE ────────────────────────────────
   The Claude Projects idea: a project carries a standing brief and reference
   material that apply to every conversation inside it. */

export interface KnowledgeDoc {
  id: string;
  title: string;
  content: string;
  createdAt: string;
}

export async function updateProject(
  id: string,
  patch: { name?: string; description?: string; rootPath?: string; instructions?: string }
): Promise<boolean> {
  try {
    const r = await fetch(`${API_BASE}/api/projects/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    return r.ok;
  } catch {
    return false;
  }
}

export async function fetchKnowledge(id: string): Promise<KnowledgeDoc[]> {
  try {
    const r = await fetch(`${API_BASE}/api/projects/${id}/knowledge`, {
      signal: AbortSignal.timeout(4000),
    });
    return r.ok ? (await r.json()).knowledge ?? [] : [];
  } catch {
    return [];
  }
}

export async function addKnowledge(
  id: string, title: string, content: string
): Promise<KnowledgeDoc | null> {
  try {
    const r = await fetch(`${API_BASE}/api/projects/${id}/knowledge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, content }),
    });
    return r.ok ? (await r.json()).document : null;
  } catch {
    return null;
  }
}

export async function deleteKnowledge(id: string, docId: string): Promise<boolean> {
  try {
    const r = await fetch(`${API_BASE}/api/projects/${id}/knowledge/${docId}`, { method: 'DELETE' });
    return r.ok;
  } catch {
    return false;
  }
}

/* ─── CONTEXTUAL THREADS ──────────────────────────────────────────────
   "Ask Sakhi about this selection." Every call carries the active project id,
   because the server scopes threads by it — a thread started inside a project
   is invisible without that project active, and vice versa. Passing it is not
   optional politeness; omitting it silently addresses the global workspace. */

export interface ContextMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  provider?: string | null;
  model?: string | null;
  createdAt: string;
}

export interface ContextThread {
  id: string;
  conversationId: string;
  projectId: string | null;
  sourceMessageId: string;
  selectedText: string;
  sourceMessage: string;
  messages: ContextMessage[];
  createdAt: string;
  updatedAt: string;
}

/** '' and undefined both mean the global workspace, and must not differ. */
const scopeQuery = (projectId?: string | null) =>
  projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';

export async function askAboutSelection(body: {
  question: string;
  conversationId: string;
  /** Omit to continue an existing thread; required to start one. */
  selectedText?: string;
  sourceMessage?: string;
  sourceMessageId?: string;
  threadId?: string;
  projectId?: string | null;
  provider?: string;
  model?: string;
  /** Names the event channel for this turn, so the caller can subscribe first. */
  turnId?: string;
}): Promise<{ ok: true; threadId: string; channel: string } | { ok: false; error: string }> {
  try {
    const r = await fetch(`${API_BASE}/api/context/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: j.error ?? `Backend returned ${r.status}.` };
    return { ok: true, threadId: j.threadId, channel: j.channel };
  } catch (e) {
    return {
      ok: false,
      error: `Cannot reach the Sakhi backend. (${(e as Error).message})`,
    };
  }
}

export async function fetchContextThreads(
  conversationId: string,
  projectId?: string | null
): Promise<ContextThread[]> {
  try {
    const q = new URLSearchParams({ conversationId });
    if (projectId) q.set('projectId', projectId);
    const r = await fetch(`${API_BASE}/api/context/threads?${q}`);
    if (!r.ok) return [];
    return (await r.json()).threads ?? [];
  } catch {
    return [];
  }
}

export async function fetchContextThread(
  id: string,
  projectId?: string | null
): Promise<ContextThread | null> {
  try {
    const r = await fetch(`${API_BASE}/api/context/threads/${id}${scopeQuery(projectId)}`);
    if (!r.ok) return null;
    return (await r.json()).thread ?? null;
  } catch {
    return null;
  }
}

export async function deleteContextThread(
  id: string,
  projectId?: string | null
): Promise<boolean> {
  try {
    const r = await fetch(`${API_BASE}/api/context/threads/${id}${scopeQuery(projectId)}`, {
      method: 'DELETE',
    });
    return r.ok;
  } catch {
    return false;
  }
}

/* ─── BOOK CATALOGUE SEARCH ───────────────────────────────────────────
   The "what else is out there" half of the Books page. The user's own library
   is local; this searches the live web catalogue. */

export interface BookResult {
  id: string;
  title: string;
  authors: string[];
  intro: string;
  url: string | null;
  buyUrl: string | null;
  /** Already formatted for display, or null when no price is published. */
  price: string | null;
  thumbnail: string | null;
  publisher: string | null;
  publishedYear: string | null;
  pageCount: number | null;
  categories: string[];
  rating: number | null;
}

export interface BookSearchOutcome {
  ok: boolean;
  books: BookResult[];
  error?: string;
  offline?: boolean;
}

export async function searchBookCatalogue(
  query: string,
  limit = 12
): Promise<BookSearchOutcome> {
  try {
    const r = await fetch(`${API_BASE}/api/books/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, limit }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      return { ok: false, books: [], error: j.error ?? `Backend returned ${r.status}.` };
    }
    return j as BookSearchOutcome;
  } catch (e) {
    return {
      ok: false,
      books: [],
      error: `Cannot reach the Sakhi backend. (${(e as Error).message})`,
    };
  }
}

/* ─── DASHBOARD ANALYTICS ────────────────────────────────────────────
   Real aggregates over Project and Task. Every field the schema cannot
   answer arrives as null, so the dashboard empty-states it rather than
   rendering a zero that reads as a measurement. */

export interface ProjectAnalytics {
  projects: {
    total: number;
    active: number;
    archived: number;
    /** Null when there is no prior window to compare against. */
    delta: number | null;
    /** Always null: Project carries no status field. See docs/notes/FINDINGS.md OBS-1. */
    pending: null;
  };
  tasks: {
    total: number;
    completed: number;
    running: number;
    pending: number;
    failed: number;
    completionRate: number | null;
  };
  activity: { date: string; created: number; completed: number }[];
  peak: { date: string; total: number } | null;
  upcoming: { id: string; title: string; dueAt: string; status: string }[];
  recentProjects: { id: string; name: string; updatedAt: string }[];
}

/**
 * Null means "could not be measured", and the caller must render an empty
 * state rather than substituting zeroes. A failed fetch is not an empty
 * dashboard, it is an unknown one.
 */
export async function fetchProjectAnalytics(days = 7): Promise<ProjectAnalytics | null> {
  try {
    const r = await fetch(`${API_BASE}/api/analytics/projects?days=${days}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) return null;
    return (await r.json()) as ProjectAnalytics;
  } catch {
    return null;
  }
}

export interface SystemTelemetry {
  cpu: number;
  cpuSpeedGhz: number;
  mem: number;
  memUsedGb: number;
  memTotalGb: number;
  memFreeGb: number;
  swapUsedGb: number;
  processes: number;
  temperature: number;
  gpu: {
    usage: number;
    vramUsedGb: number;
    vramTotalGb: number;
    fanSpeed: string;
    temperature: number;
  } | null;
  cores: number;
  cpuModel: string;
  platform: string;
  uptimeSec: number;
}

export async function fetchSystemTelemetry(): Promise<SystemTelemetry | null> {
  try {
    const r = await fetch(`${API_BASE}/api/system`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!r.ok) return null;
    return (await r.json()) as SystemTelemetry;
  } catch {
    return null;
  }
}


/* ─── VIDEOS BESIDE AN ANSWER ─────────────────────────────────────────
   The rail next to the chat thread. The backend decides whether a question is
   one a video answers at all, so the client asks about every message and
   renders whatever comes back — there is no second copy of that judgement
   here to drift out of step with the first. */

export interface VideoHit {
  id: string;
  title: string;
  url: string;
  thumbnail: string;
  channel: string;
  duration?: string;
  views?: string;
  published?: string;
  live: boolean;
}

export interface VideoSuggestion {
  suggestable: boolean;
  query: string;
  reason: string;
  videos: VideoHit[];
}

const NO_VIDEOS: VideoSuggestion = {
  suggestable: false,
  query: '',
  reason: 'unreachable',
  videos: [],
};

/**
 * Videos worth watching alongside the answer to `message`.
 *
 * `prior` is the earlier user turns, oldest first. The backend uses them only
 * when `message` cannot stand on its own — "i want them in order" is clear to
 * anyone who read the line before it and meaningless to a search engine, and
 * searched literally it returned cartoons for a question about Marvel films.
 *
 * Never throws and never rejects: an empty suggestion is a perfectly good
 * answer, and the rail is an extra beside the real reply. Takes an optional
 * signal so a fast follow-up can abandon the previous lookup.
 */
export async function fetchVideoSuggestions(
  message: string,
  signal?: AbortSignal,
  limit = 2,
  prior: string[] = [],
): Promise<VideoSuggestion> {
  if (!message.trim()) return NO_VIDEOS;
  try {
    const qs = new URLSearchParams({ q: message, limit: String(limit) });
    /* Repeated rather than joined: a message may contain any separator we
       could have picked. */
    for (const m of prior) qs.append('ctx', m);

    const r = await fetch(`${API_BASE}/api/videos/suggest?${qs}`, {
      /* The backend may ask a model first (up to 8s) before searching. */
      signal: signal ?? AbortSignal.timeout(16000),
    });
    if (!r.ok) return NO_VIDEOS;
    return (await r.json()) as VideoSuggestion;
  } catch {
    return NO_VIDEOS;
  }
}

/* ─── THE SHELF ───────────────────────────────────────────────────────
   The user's own library, as the backend stores it.

   These went through a hardcoded `http://localhost:3007` inside BooksView
   until now, which worked on the desktop and nowhere else — on a paired
   phone "localhost" is the phone. They resolve against API_BASE like every
   other call in this file, so the page works wherever it is opened from. */

export interface ShelfBook {
  id: string;
  title: string;
  author: string;
  category: string;
  progress: number;
  rating: number;
  coverColor: string;
  summary: string;
  pages: number;
}

export async function fetchShelf(): Promise<ShelfBook[] | null> {
  try {
    const r = await fetch(`${API_BASE}/api/books`, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return null;
    const body = (await r.json()) as { books?: ShelfBook[] };
    return body.books ?? [];
  } catch {
    /* null, not []: "the backend did not answer" and "the shelf is empty"
       are different facts, and the page renders them differently. */
    return null;
  }
}

export async function createShelfBook(
  book: Partial<ShelfBook> & { title: string },
): Promise<ShelfBook | null> {
  try {
    const r = await fetch(`${API_BASE}/api/books`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(book),
    });
    if (!r.ok) return null;
    return ((await r.json()) as { book: ShelfBook }).book;
  } catch {
    return null;
  }
}

/** Partial by design: the progress slider sends one field, not the whole row. */
export async function updateShelfBook(
  id: string,
  patch: Partial<Omit<ShelfBook, 'id'>>,
): Promise<ShelfBook | null> {
  try {
    const r = await fetch(`${API_BASE}/api/books/${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!r.ok) return null;
    return ((await r.json()) as { book: ShelfBook }).book;
  } catch {
    return null;
  }
}

export async function deleteShelfBook(id: string): Promise<boolean> {
  try {
    const r = await fetch(`${API_BASE}/api/books/${encodeURIComponent(id)}`, { method: 'DELETE' });
    return r.ok;
  } catch {
    return false;
  }
}

export async function semanticBookSearch(query: string): Promise<ShelfBook[] | null> {
  try {
    const r = await fetch(`${API_BASE}/api/books/semantic_search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) return null;
    return ((await r.json()) as { books?: ShelfBook[] }).books ?? [];
  } catch {
    return null;
  }
}

/**
 * A cover for a book that arrived without one.
 *
 * Every book added from the form used to get the same slate gradient, so a
 * shelf of five new books was five identical rectangles and the covers — the
 * one thing that makes a shelf scannable — carried no information at all.
 *
 * The hue comes from the title, so it is stable: the same book is the same
 * colour on every device and after every reload, with no colour stored.
 */
export function coverFor(title: string): string {
  let hash = 0;
  for (let i = 0; i < title.length; i++) {
    hash = (hash * 31 + title.charCodeAt(i)) >>> 0;
  }
  const hue = hash % 360;
  /* Two stops around one hue, dark enough that white type sits on them at
     full contrast whichever hue comes out. */
  return `linear-gradient(135deg, hsl(${hue} 52% 22%) 0%, hsl(${(hue + 36) % 360} 58% 44%) 100%)`;
}

/* ─── DISCOVER ────────────────────────────────────────────────────────
   Repositories, documentation and the open web, behind one call. The kind is
   a parameter because the Search page is one query with a row of buttons over
   it: switching kind must not mean retyping. */

export type SearchKind = 'repos' | 'docs' | 'web' | 'books' | 'library';

export interface Finding {
  id: string;
  title: string;
  url: string;
  summary: string;
  source: string;
  stars?: number;
  forks?: number;
  language?: string;
  updatedAt?: string;
  topics?: string[];
}

export interface SearchOutcome {
  ok: boolean;
  kind: SearchKind;
  query: string;
  results: Finding[];
  error?: string;
}

/**
 * Never rejects. A rate-limited GitHub and an unreachable backend are both
 * states the page renders beside the search box, so they come back as
 * `ok: false` with a sentence rather than as a thrown error.
 */
export async function discoverSearch(
  kind: Exclude<SearchKind, 'books' | 'library'>,
  query: string,
  signal?: AbortSignal,
  limit = 14,
): Promise<SearchOutcome> {
  const empty = (error: string): SearchOutcome => ({ ok: false, kind, query, results: [], error });
  if (!query.trim()) return empty('Type something to search for.');

  try {
    const qs = new URLSearchParams({ q: query, kind, limit: String(limit) });
    const r = await fetch(`${API_BASE}/api/search?${qs}`, {
      signal: signal ?? AbortSignal.timeout(20000),
    });
    if (!r.ok) return empty(`The search failed (${r.status}).`);
    return (await r.json()) as SearchOutcome;
  } catch (e) {
    if ((e as Error).name === 'AbortError') return empty('Cancelled.');
    return empty(`Cannot reach the Sakhi backend at ${API_BASE}.`);
  }
}

/* ─── YOUR AGENTS ─────────────────────────────────────────────────────── */

export interface CustomAgent {
  id: string;
  name: string;
  /** One line the planner routes by — the first sentence of the description. */
  purpose: string;
  /** How the user described the agent should work. This is its brief. */
  instructions: string;
  status: 'active' | 'paused';
  /** The agent's routing id, e.g. "custom-email-writer". */
  handle: string;
  createdAt: string;
}

async function agentCall<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${API_BASE}/api/agents/custom${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `The server answered ${r.status}.`);
  return j as T;
}

export const listCustomAgents = () =>
  agentCall<{ agents: CustomAgent[] }>('').then((j) => j.agents ?? []);
/** Said after any change to the roster, so the Agents page and its Security map redraw at once. */
const agentsChanged = <T,>(v: T): T => { window.dispatchEvent(new Event('sakhi:agents-changed')); return v; };
export const createCustomAgent = (name: string, description: string) =>
  agentCall<{ agent: CustomAgent }>('', { method: 'POST', body: JSON.stringify({ name, description }) }).then((j) => agentsChanged(j.agent));
export const updateCustomAgent = (id: string, patch: { name?: string; description?: string; status?: 'active' | 'paused' }) =>
  agentCall<{ agent: CustomAgent }>(`/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }).then((j) => agentsChanged(j.agent));
export const deleteCustomAgent = (id: string) =>
  agentCall<{ success: boolean }>(`/${encodeURIComponent(id)}`, { method: 'DELETE' }).then(agentsChanged);

/** A project's own thread: its latest conversation and messages, from the local database. */
export async function fetchProjectConversation(
  projectId: string
): Promise<{ conversationId: string | null; messages: { id: string; role: string; content: string; createdAt: string; model?: string | null }[] }> {
  try {
    const r = await fetch(`${API_BASE}/api/projects/${projectId}/conversation`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return { conversationId: null, messages: [] };
    return await r.json();
  } catch {
    return { conversationId: null, messages: [] };
  }
}

/** Forget one thing a project remembered. */
export async function deleteProjectMemory(projectId: string, memoryId: string): Promise<boolean> {
  try {
    const r = await fetch(`${API_BASE}/api/projects/${projectId}/memories/${memoryId}`, { method: 'DELETE' });
    return r.ok;
  } catch {
    return false;
  }
}

/* ─── SECURE GATEWAY ──────────────────────────────────────────────────
   The security log, the policy and the PS-54 demonstration. The backend
   answers these only to this computer; nothing here leaves it. */

export interface SecurityEntry {
  requestId: string;
  at: string;
  lastAt: string;
  principal: { kind: string; id: string; label: string };
  agent: string | null;
  origin: string;
  surface: string;
  tool: string;
  operation: string;
  resources: string[];
  args: Record<string, string>;
  risk: string;
  effect: string;
  decision: string | null;
  reasonCode: string | null;
  message: string;
  ruleId: string | null;
  policyVersion: number;
  approval: string;
  state: string;
  durationMs?: number;
  errorCategory?: string;
  /** 0–100 and its band (LOW < 30 ≤ MEDIUM < 60 ≤ HIGH < 90 ≤ CRITICAL). */
  riskScore?: number;
  riskLevel?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  /** Where data would go: none, local, or external: host — with secret/personal marks. */
  exposure?: string;
  app?: string;
  decidedBy?: 'AUTO_APPROVED' | 'USER_APPROVED' | 'ALLOWED_BY_RULE' | 'POLICY_DENIED' | 'USER_DENIED' | 'EXPIRED' | 'AWAITING_USER' | 'CANCELLED';
  result?: 'EXECUTED' | 'VERIFIED' | 'EXECUTION_FAILED' | 'CANCELLED';
  approvedBy?: string;
  timeline: { at: string; state: string; message: string; approval: string; decision: string | null; reasonCode: string | null }[];
}

export interface SecurityCounts { total: number; allowed: number; denied: number; approval: number; failed: number }

export interface SecurityStatus {
  enforcing: boolean;
  policyVersion: number;
  policyUpdatedAt: string;
  autonomy: string;
  autoApproveMediumRisk: boolean;
  counts: SecurityCounts;
  pendingApprovals: number;
  sessionGrants: { key: string; label: string; since: number }[];
  audit: { directory: string; storageError: string | null; localOnly: boolean };
}

export interface SecurityPolicy {
  version: number;
  updatedAt: string;
  outsideScope: 'ask' | 'deny';
  approvedRoots: string[];
  restrictedPaths: string[];
  overrides: Record<string, 'ask' | 'deny' | 'allow'>;
  agents: Record<string, { denyTools: string[] }>;
  connectors: Record<string, { mode: 'ask' | 'trust-reads' | 'blocked' }>;
  scheduled: { allowControl: boolean; allowWrites: boolean; allowCommit: boolean };
  approvalTtlSeconds: number;
}

export interface SecurityPolicyView {
  policy: SecurityPolicy;
  operations: { key: string; tool: string; operation: string; effect: string; risk: string; does: string; loosenable: boolean }[];
  agents: { id: string; title: string; tools: string[] | '*'; connectionTools: boolean }[];
  connectedTools: { name: string; title: string; connectionId: string }[];
}

export interface DemoStep {
  label: string; tool: string; operation: string; target: string;
  decision: string; reasonCode: string; message: string; risk: string; requestId: string;
  executorRan: boolean; output?: string; fixtureUnchanged?: boolean;
}

export interface DemoState {
  root: string;
  scenarios: { id: string; title: string; expects: string }[];
  fixtures: { path: string; present: boolean }[];
  pendingApproval: { id: string; startedAt: number } | null;
  awaiting: boolean;
  lastApprovalResult: DemoStep[] | null;
}

async function sec<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${API_BASE}/api/security${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((body as { error?: string }).error ?? `Request failed (${r.status})`);
  return body as T;
}

export type PlainLogTone = 'done' | 'blocked' | 'waiting' | 'failed' | 'info';
export interface PlainLogItem {
  id: string; at: string; tone: PlainLogTone;
  icon: 'app' | 'screen' | 'file' | 'web' | 'lock' | 'phone' | 'shield' | 'music' | 'keyboard' | 'gear' | 'chat' | 'alert';
  title: string; detail?: string; who: string; count: number; requestId: string;
}
export interface PlainLogSummary { done: number; blocked: number; waiting: number; failed: number; since: string }

export const security = {
  status: () => sec<SecurityStatus>('/status'),
  audit: (query: Record<string, string | number | undefined> = {}) => {
    const qs = Object.entries(query).filter(([, v]) => v !== undefined && v !== '')
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&');
    return sec<{ entries: SecurityEntry[]; total: number; facets: { agents: string[]; tools: string[]; apps?: string[]; total: number }; counts: SecurityCounts }>(
      `/audit${qs ? `?${qs}` : ''}`);
  },
  verify: () => sec<{ ok: boolean; checked: number; brokenAt?: { file: string; seq: number } }>('/audit/verify'),
  /** The log in plain words (server gateway/plainLog.ts). */
  activity: (since?: string) => sec<{ items: PlainLogItem[]; summary: PlainLogSummary }>(`/activity${since ? `?since=${encodeURIComponent(since)}` : ''}`),
  policy: () => sec<SecurityPolicyView>('/policy'),
  updatePolicy: (patch: Record<string, unknown>) =>
    sec<{ policy: SecurityPolicy; changes: string[] }>('/policy', { method: 'POST', body: JSON.stringify(patch) }),
  revokeGrant: (key: string) =>
    sec<{ ok: boolean; grants: SecurityStatus['sessionGrants'] }>('/grants/revoke', { method: 'POST', body: JSON.stringify({ key }) }),
  demo: () => sec<DemoState>('/demo'),
  demoRun: (scenario: string) =>
    sec<{ id: string; steps: DemoStep[]; awaitingApproval?: boolean; state: DemoState }>('/demo/run', { method: 'POST', body: JSON.stringify({ scenario }) }),
  demoReset: () => sec<{ root: string; files: string[]; state: DemoState }>('/demo/reset', { method: 'POST' }),
};

/**
 * On-Device Local Screen OCR (0 AI Models Required).
 * Reads full text off the screen instantly using Windows on-device OCR.
 */
export async function readScreenOcrText(): Promise<{ ok: boolean; text: string; error?: string }> {
  try {
    if (typeof window !== 'undefined' && (window as any).sakhi?.readScreenOcr) {
      const res = await (window as any).sakhi.readScreenOcr();
      if (res?.ok) return res;
    }
    const res = await fetch(`${API_BASE}/api/screen/ocr-text`);
    const data = await res.json();
    return { ok: Boolean(data.ok), text: data.text || '', error: data.error };
  } catch (err: any) {
    return { ok: false, text: '', error: err?.message || String(err) };
  }
}

