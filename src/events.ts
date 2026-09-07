/**
 * Sakhi Backend Event Protocol v1 — client side.
 *
 * One stream, discriminated by `type`. Adding Vision, Coding, or Plugin events
 * later means adding a `type` value and a case in the reducer; the transport
 * and the components never change.
 *
 * The frontend NEVER invents state. Every field the UI renders is written by an
 * event. If the backend goes quiet, the UI goes quiet — it does not animate a
 * guess. That is enforced structurally: the reducer is the only writer, and it
 * only ever runs in response to a received event.
 */

/* ─── ENVELOPE ────────────────────────────────────────────────────── */

export interface Envelope<T extends string = string, P = unknown> {
  id: string;
  type: T;
  timestamp: number;
  payload: P;
  /**
   * Which conversation this event belongs to. Mirrors the server envelope.
   *
   * `'main'` (or absent) is the ordinary chat. A contextual "Ask Sakhi about
   * this selection" turn runs on `ctx:<threadId>`, and each consumer reduces
   * only its own channel — which is what keeps a contextual answer from
   * streaming into the middle of the main thread.
   */
  channel?: string;
}

/** The channel every ordinary turn runs on. */
export const MAIN_CHANNEL = 'main';

/** An event's channel, with the default applied. */
export const channelOf = (e: Envelope): string => e.channel ?? MAIN_CHANNEL;

export type PlannerStage =
  | 'Understanding Request' | 'Analyzing Context' | 'Planning' | 'Selecting Agent'
  | 'Selecting Model' | 'Preparing Tools' | 'Executing' | 'Generating Response' | 'Completed';

export type AgentName =
  | 'planner' | 'browser' | 'desktop' | 'coding' | 'memory'
  | 'vision' | 'research' | 'voice' | 'automation';

export type VoiceState =
  | 'idle' | 'wakeword' | 'recording' | 'transcribing' | 'thinking' | 'speaking' | 'error';

export type AppEvent =
  | Envelope<'conversation.started', { conversationId: string; provider: string; model: string }>
  | Envelope<'planner.stage', { stage: PlannerStage; description?: string }>
  | Envelope<'provider.selected', { provider: string; model: string }>
  | Envelope<'agent.selected', { agent: AgentName }>
  | Envelope<'tool.started', { tool: string; title?: string }>
  | Envelope<'tool.progress', { tool: string; progress: number; message?: string }>
  | Envelope<'tool.completed', {
      tool: string;
      duration: number;
      status?: string;
      /**
       * This tool put something on screen for the user to look at.
       *
       * The desktop app stands down when it sees this — opening a browser
       * behind a maximised window looks exactly like not opening it.
       */
      foreground?: boolean;
    }>
  | Envelope<'tool.failed', { tool: string; error: string }>
  | Envelope<'thinking.chunk', { text: string }>
  | Envelope<'response.chunk', { text: string }>
  | Envelope<'response.completed', { tokens?: number; duration?: number }>
  | Envelope<'memory.updated', { memoryId: string }>
  | Envelope<'voice.state', { state: VoiceState }>
  | Envelope<'notification', { level: 'info' | 'warn' | 'error' | 'success'; message: string }>
  /** `id` is what POST /api/chat/permission is answered with. */
  | Envelope<'permission.required', { id: string; permission: string; reason: string }>
  /** Emitted when anyone answers, so every client clears the same prompt. */
  | Envelope<'permission.resolved', { id: string; granted: boolean }>
  | Envelope<'task.started', { taskId: string; title: string }>
  | Envelope<'task.updated', { taskId: string; progress: number }>
  | Envelope<'task.completed', { taskId: string }>
  | Envelope<'task.failed', { taskId: string; error: string }>
  /**
   * Client-only. The backend never sends this: a notice list is UI state, and
   * dismissing one is a local act. It is an event rather than a setState so the
   * reducer stays the only writer of session state.
   */
  | Envelope<'notice.dismissed', { id: string }>
  | Envelope<'mode_determined', { mode: 'online' | 'offline'; reason?: string }>
  | Envelope<'discovery_start', { query: string }>
  | Envelope<'discovery_complete', { query: string; candidate_count?: number }>
  | Envelope<'frontier_select', { url: string; domain: string; reason: string; reasoning_provider: 'gemini' | 'openrouter'; source: 'candidate_pool' | 'discovered_link'; depth: number }>
  | Envelope<'source_fetch_start', { id: string; url: string; domain: string; favicon_url: string }>
  | Envelope<'source_fetch_complete', { id: string; url: string; domain: string; favicon_url: string; success: boolean }>
  | Envelope<'embedding_start', { chunk_count?: number }>
  | Envelope<'embedding_complete', { chunk_count?: number }>
  | Envelope<'rag_indexed', { chunk_count?: number }>
  | Envelope<'local_rag_retrieval', { chunk_count: number; sources: string[] }>
  | Envelope<'search_trace_complete', { total_sources: number; total_hops: number }>;

export type EventType = AppEvent['type'];

/* ─── SESSION STATE ───────────────────────────────────────────────── */

export interface ToolCall {
  tool: string;
  title?: string;
  status: 'running' | 'completed' | 'failed';
  progress?: number;
  message?: string;
  duration?: number;
  error?: string;
  startedAt: number;
  /** This tool raised a window the user wants to look at. */
  foreground?: boolean;
}

export interface TaskItem {
  taskId: string;
  title: string;
  progress: number;
  status: 'running' | 'completed' | 'failed';
  error?: string;
}

export interface StageEntry {
  stage: PlannerStage;
  description?: string;
  at: number;
}

export interface Notice {
  id: string;
  level: 'info' | 'warn' | 'error' | 'success';
  message: string;
}

export interface FetchedSource {
  id: string;
  url: string;
  domain: string;
  favicon_url: string;
  success?: boolean;
}

export interface CrawlState {
  mode: 'online' | 'offline' | null;
  phase: 'idle' | 'searching' | 'fetching' | 'complete';
  query: string;
  sources: FetchedSource[];
  totalSources: number;
  offlineSources: string[];
}

export interface PermissionAsk {
  id: string;
  permission: string;
  reason: string;
}

export interface SessionState {
  /** True between the first event of a turn and response.completed. */
  active: boolean;
  conversationId?: string;
  provider?: string;
  model?: string;
  agent?: AgentName;
  stages: StageEntry[];
  /** Keyed by tool name so progress updates land on the right card. */
  tools: Record<string, ToolCall>;
  toolOrder: string[];
  thinking: string;
  response: string;
  tokens?: number;
  duration?: number;
  voice: VoiceState;
  tasks: Record<string, TaskItem>;
  taskOrder: string[];
  notices: Notice[];
  permissions: PermissionAsk[];
  crawl: CrawlState;
}

export const emptySession = (): SessionState => ({
  active: false,
  stages: [],
  tools: {},
  toolOrder: [],
  thinking: '',
  response: '',
  voice: 'idle',
  tasks: {},
  taskOrder: [],
  notices: [],
  permissions: [],
  crawl: { mode: null, phase: 'idle', query: '', sources: [], totalSources: 0, offlineSources: [] },
});

/**
 * The single writer. Pure, so it is trivially testable and cannot smuggle in
 * timers or guesses — everything it produces is a function of a received event.
 */
export function reduce(s: SessionState, e: AppEvent): SessionState {
  switch (e.type) {
    case 'conversation.started':
      return {
        ...emptySession(),
        active: true,
        voice: s.voice,
        conversationId: e.payload.conversationId,
        provider: e.payload.provider,
        model: e.payload.model,
      };

    case 'planner.stage':
      return {
        ...s,
        active: e.payload.stage !== 'Completed' ? true : s.active,
        stages: [...s.stages, { stage: e.payload.stage, description: e.payload.description, at: e.timestamp }],
      };

    case 'provider.selected':
      return { ...s, provider: e.payload.provider, model: e.payload.model };

    case 'agent.selected':
      return { ...s, agent: e.payload.agent };

    case 'tool.started': {
      const { tool, title } = e.payload;
      return {
        ...s,
        active: true,
        tools: { ...s.tools, [tool]: { tool, title, status: 'running', startedAt: e.timestamp } },
        toolOrder: s.toolOrder.includes(tool) ? s.toolOrder : [...s.toolOrder, tool],
      };
    }

    case 'tool.progress': {
      const cur = s.tools[e.payload.tool];
      if (!cur) return s; // progress for a tool we never saw start — ignore
      return {
        ...s,
        tools: { ...s.tools, [cur.tool]: { ...cur, progress: e.payload.progress, message: e.payload.message } },
      };
    }

    case 'tool.completed': {
      const cur = s.tools[e.payload.tool];
      if (!cur) return s;
      return {
        ...s,
        tools: {
          ...s.tools,
          [cur.tool]: {
            ...cur,
            status: 'completed',
            progress: 100,
            duration: e.payload.duration,
            foreground: e.payload.foreground,
          },
        },
      };
    }

    case 'tool.failed': {
      const cur = s.tools[e.payload.tool];
      if (!cur) return s;
      return { ...s, tools: { ...s.tools, [cur.tool]: { ...cur, status: 'failed', error: e.payload.error } } };
    }

    case 'thinking.chunk':
      return { ...s, active: true, thinking: s.thinking + e.payload.text };

    case 'response.chunk':
      return { ...s, active: true, response: s.response + e.payload.text };

    case 'response.completed':
      return { ...s, active: false, tokens: e.payload.tokens, duration: e.payload.duration };

    case 'voice.state':
      return { ...s, voice: e.payload.state };

    case 'notification':
      return {
        ...s,
        notices: [...s.notices, { id: e.id, level: e.payload.level, message: e.payload.message }],
      };

    case 'permission.required':
      return {
        ...s,
        permissions: [
          ...s.permissions,
          {
            // The payload id is the one the backend is waiting on. The envelope
            // id identifies the event, not the pending decision.
            id: e.payload.id ?? e.id,
            permission: e.payload.permission,
            reason: e.payload.reason,
          },
        ],
      };

    case 'notice.dismissed':
      return { ...s, notices: s.notices.filter((n) => n.id !== e.payload.id) };

    case 'permission.resolved':
      return { ...s, permissions: s.permissions.filter((p) => p.id !== e.payload.id) };

    case 'task.started': {
      const { taskId, title } = e.payload;
      return {
        ...s,
        tasks: { ...s.tasks, [taskId]: { taskId, title, progress: 0, status: 'running' } },
        taskOrder: s.taskOrder.includes(taskId) ? s.taskOrder : [...s.taskOrder, taskId],
      };
    }

    case 'task.updated': {
      const cur = s.tasks[e.payload.taskId];
      if (!cur) return s;
      return { ...s, tasks: { ...s.tasks, [cur.taskId]: { ...cur, progress: e.payload.progress } } };
    }

    case 'task.completed': {
      const cur = s.tasks[e.payload.taskId];
      if (!cur) return s;
      return { ...s, tasks: { ...s.tasks, [cur.taskId]: { ...cur, status: 'completed', progress: 100 } } };
    }

    case 'task.failed': {
      const cur = s.tasks[e.payload.taskId];
      if (!cur) return s;
      return { ...s, tasks: { ...s.tasks, [cur.taskId]: { ...cur, status: 'failed', error: e.payload.error } } };
    }

    case 'memory.updated':
      return s; // no visual surface yet

    case 'mode_determined':
      return { ...s, crawl: { ...s.crawl, mode: e.payload.mode } };

    case 'discovery_start':
      return { ...s, crawl: { ...s.crawl, phase: 'searching', query: e.payload.query } };

    case 'frontier_select':
      if (e.payload.source === 'discovered_link') {
        return { ...s, crawl: { ...s.crawl, phase: 'fetching' } };
      }
      return s;

    case 'source_fetch_start':
      return {
        ...s,
        crawl: {
          ...s.crawl,
          phase: 'fetching',
          sources: [
            ...s.crawl.sources,
            { id: e.payload.id, url: e.payload.url, domain: e.payload.domain, favicon_url: e.payload.favicon_url }
          ]
        }
      };

    case 'source_fetch_complete':
      return {
        ...s,
        crawl: {
          ...s.crawl,
          sources: s.crawl.sources.map((src) =>
            src.id === e.payload.id ? { ...src, success: e.payload.success } : src
          )
        }
      };

    case 'local_rag_retrieval':
      return { ...s, crawl: { ...s.crawl, phase: 'complete', offlineSources: e.payload.sources, totalSources: e.payload.chunk_count } };

    case 'search_trace_complete':
      return { ...s, crawl: { ...s.crawl, phase: 'complete', totalSources: e.payload.total_sources } };

    default:
      // Unknown type: ignore rather than throw, so a newer backend can add
      // events without breaking an older frontend.
      return s;
  }
}

/* ─── TRANSPORT ───────────────────────────────────────────────────── */

export type ConnState = 'idle' | 'connecting' | 'open' | 'closed' | 'error';

export interface StreamOptions {
  /** WebSocket URL. Falls back to SSE when the socket cannot be opened. */
  wsUrl?: string;
  sseUrl?: string;
  onEvent: (e: AppEvent) => void;
  onState?: (s: ConnState) => void;
}

function parse(raw: string): AppEvent | null {
  try {
    const o = JSON.parse(raw);
    // Envelope shape is the contract; anything else is dropped rather than
    // half-rendered.
    if (!o || typeof o.type !== 'string' || typeof o.id !== 'string') return null;
    if (typeof o.timestamp !== 'number') o.timestamp = Date.now();
    if (o.payload === undefined) o.payload = {};
    return o as AppEvent;
  } catch {
    return null;
  }
}

/**
 * Subscribes to the backend stream. Returns a disposer.
 * Tries WebSocket first, then SSE. Never polls, never simulates.
 */
export function connect({ wsUrl, sseUrl, onEvent, onState }: StreamOptions): () => void {
  let ws: WebSocket | null = null;
  let es: EventSource | null = null;
  let disposed = false;

  /**
   * Chunk coalescing, per channel.
   *
   * Thirty milliseconds of tokens are merged into one event so React re-renders
   * at a readable rate rather than per token. The buffers are keyed by channel
   * because two turns can now stream at once — the main conversation and a
   * contextual panel — and a single shared buffer would splice one answer into
   * the middle of the other.
   */
  interface Buffers { response: string; thinking: string }
  const buffers = new Map<string, Buffers>();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  const set = (s: ConnState) => !disposed && onState?.(s);

  const bufferFor = (channel: string): Buffers => {
    let b = buffers.get(channel);
    if (!b) {
      b = { response: '', thinking: '' };
      buffers.set(channel, b);
    }
    return b;
  };

  const flush = () => {
    flushTimer = null;
    if (disposed) return;
    for (const [channel, b] of buffers) {
      if (b.thinking) {
        const text = b.thinking;
        b.thinking = '';
        onEvent({
          id: crypto.randomUUID(),
          type: 'thinking.chunk',
          timestamp: Date.now(),
          payload: { text },
          channel,
        });
      }
      if (b.response) {
        const text = b.response;
        b.response = '';
        onEvent({
          id: crypto.randomUUID(),
          type: 'response.chunk',
          timestamp: Date.now(),
          payload: { text },
          channel,
        });
      }
    }
  };

  const scheduleFlush = () => {
    if (!flushTimer) {
      flushTimer = setTimeout(flush, 30);
    }
  };

  const pending = () => {
    for (const b of buffers.values()) if (b.response || b.thinking) return true;
    return false;
  };

  const handleEvent = (e: AppEvent) => {
    if (disposed) return;
    const channel = channelOf(e);
    if (e.type === 'response.chunk') {
      bufferFor(channel).response += e.payload.text;
      scheduleFlush();
    } else if (e.type === 'thinking.chunk') {
      bufferFor(channel).thinking += e.payload.text;
      scheduleFlush();
    } else {
      /* Anything that is not a chunk is a boundary: flush first so the text
         that preceded it is delivered in order. */
      if (pending()) {
        if (flushTimer) clearTimeout(flushTimer);
        flush();
      }
      onEvent(e);
    }
  };

  const openSse = () => {
    if (disposed || !sseUrl) return set('closed');
    try {
      set('connecting');
      es = new EventSource(sseUrl);
      es.onopen = () => set('open');
      es.onmessage = (m) => {
        const e = parse(m.data);
        if (e) handleEvent(e);
      };
      es.onerror = () => set('error');
    } catch {
      set('error');
    }
  };

  if (wsUrl) {
    try {
      set('connecting');
      ws = new WebSocket(wsUrl);
      ws.onopen = () => set('open');
      ws.onmessage = (m) => {
        const e = parse(typeof m.data === 'string' ? m.data : '');
        if (e) handleEvent(e);
      };
      ws.onerror = () => { ws?.close(); };
      ws.onclose = () => {
        if (disposed) return;
        ws = null;
        if (sseUrl) openSse();
        else set('closed');
      };
    } catch {
      openSse();
    }
  } else {
    openSse();
  }

  return () => {
    disposed = true;
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    ws?.close();
    es?.close();
  };
}

/** Convenience for building events in tests and dev harnesses. */
export function makeEvent<T extends AppEvent['type']>(
  type: T,
  payload: Extract<AppEvent, { type: T }>['payload']
): AppEvent {
  return {
    id: crypto.randomUUID(),
    type,
    timestamp: Date.now(),
    payload,
  } as AppEvent;
}
