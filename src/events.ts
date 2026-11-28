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
  | 'Selecting Model' | 'Preparing Tools' | 'Executing' | 'Generating Response' | 'Completed'
  | 'Planning research' | 'Searching' | 'Reading sources' | 'Cross-checking' | 'Writing report';

export type AgentName =
  | 'planner' | 'browser' | 'desktop' | 'coding' | 'memory'
  | 'vision' | 'research' | 'voice' | 'automation';

export type VoiceState =
  | 'idle' | 'wakeword' | 'recording' | 'transcribing' | 'thinking' | 'speaking' | 'error';

export type ComputerUseEventType = `computer_use.${'started' | 'observing' | 'thinking' | 'action_proposed' | 'action_started' | 'action_completed' | 'verification_started' | 'verification_completed' | 'recovery_started' | 'user_required' | 'completed' | 'failed'}`;
export interface ComputerUseEvent {
  taskId: string; state: string; message: string; provider?: string; model?: string;
  observationId?: string; actionId?: string; actionType?: string; grounding?: string;
  confidence?: number; verified?: boolean; retryCount: number;
}
type ComputerUseEvents = { [K in ComputerUseEventType]: Envelope<K, ComputerUseEvent> }[ComputerUseEventType];
export type AppEvent = ComputerUseEvents
  | Envelope<'conversation.started', { conversationId: string; provider: string; model: string }>
  | Envelope<'planner.stage', { stage: PlannerStage; description?: string }>
  | Envelope<'provider.selected', { provider: string; model: string }>
  /** Sakhi picked a better model for this turn than the one chosen (server providers/autoRoute.ts). */
  | Envelope<'model.switched', { from: { provider: string; model: string }; to: { provider: string; model: string }; need: 'vision' | 'tools' | 'reasoning'; reason: string }>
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
  /**
   * `id` is what POST /api/chat/permission is answered with.
   *
   * The rest is what the card shows so the answer is an informed one. It is
   * written by the security gateway from the request it is holding, never by
   * the model, and it is redacted: targets, not contents.
   */
  | Envelope<'permission.required', {
      id: string; permission: string; reason: string;
      requestId?: string; agent?: string; tool?: string; operation?: string;
      effect?: string; risk?: string; resources?: string[]; args?: Record<string, string>;
      why?: string; expiresAt?: number; rememberable?: boolean;
      /** Only the verified owner may approve this one: the card asks for the PIN. */
      ownerAuth?: boolean;
    }>
  /** Emitted when anyone answers — or the card expires — so every client clears the same prompt. */
  | Envelope<'permission.resolved', { id: string; granted: boolean; status?: string }>
  /** Who Sakhi takes the person at the computer to be. The public trust status; never a secret. */
  | Envelope<'trust.changed', Record<string, unknown>>
  /** A request is being held until the owner verifies. Nothing has been routed. */
  | Envelope<'trust.auth_required', {
      pendingId: string; reason: string; message: string; expiresAt: number; via: 'keyboard' | 'voice';
    }>
  /** The gateway's verdict on one tool request, and each state it moves through. */
  | Envelope<'security.decision', {
      requestId: string; tool: string; operation: string;
      decision: 'ALLOW' | 'REQUIRE_APPROVAL' | 'DENY';
      reasonCode: string; message: string; risk: string; state: string; agent: string | null;
    }>
  /**
   * The turn ends on a question the user has to answer — "which Chrome
   * profile?". The answer comes back as the next ordinary message; `choices`
   * are offered as one-tap replies whose label IS that message.
   */
  | Envelope<'clarify.required', { question: string; choices: ClarifyChoice[]; spoken?: string;
      upload?: { label: string; accept?: string }; fields?: string[]; setup?: { kind: 'browser-helper'; goal: string } }>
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
  | Envelope<'search_trace_complete', { total_sources: number; total_hops: number }>
  /** The finished research package, for the dossier panel. */
  | Envelope<'research.package', ResearchPackage>
  /** The final answer replaces what streamed (the research answer layer fixed it). */
  | Envelope<'response.replace', { text: string }>
  /** A file or image a tool made. */
  | Envelope<'artifact.created', ArtifactInfo>;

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
  /** Who asked: the agent running when the request was made. */
  agent?: string;
  tool?: string;
  operation?: string;
  /** What will happen, in plain words. */
  effect?: string;
  risk?: string;
  /** Files, sites or apps it touches. */
  resources?: string[];
  /** Why it is asking rather than running. */
  why?: string;
  /** When the card stops being answerable. Unanswered is a no. */
  expiresAt?: number;
  /** Whether "don't ask again this session" applies. Never for high risk. */
  rememberable?: boolean;
  /** Only the verified owner may approve: allowing it asks for the PIN. */
  ownerAuth?: boolean;
}

export interface SessionState {
  securityDecision?: Extract<AppEvent, { type: 'security.decision' }>['payload'];
  computerUse?: ComputerUseEvent;
  computerUseTrace?: { type: ComputerUseEventType; timestamp: number; payload: ComputerUseEvent }[];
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
  /** The turn ended on a question back ("which Chrome profile?"). */
  clarify?: { question: string; choices: ClarifyChoice[]; spoken?: string;
    upload?: { label: string; accept?: string }; fields?: string[]; setup?: { kind: 'browser-helper'; goal: string } };
  /** The research package this turn was answered from, if any. */
  research?: ResearchPackage;
  /** Files and images made during this turn. */
  artifacts: ArtifactInfo[];
  /** When the first word of the answer arrived, for the step timer. */
  respondedAt?: number;
  /** When the turn began (conversation.started), for "Worked for 12 s". */
  startedAt?: number;
  /** Sakhi chose a better model than the one picked, and why. */
  modelSwitch?: { from: { provider: string; model: string }; to: { provider: string; model: string }; need: string; reason: string; at: number };
  /** Every agent the turn was handed to, in order. */
  agentTrail: { agent: AgentName; at: number }[];
}

export interface ClarifyChoice {
  id: string;
  label: string;
  detail?: string;
  /** Small tag shown on the option, e.g. "Chrome" or "Last used". */
  badge?: string;
  kind?: 'profile' | 'folder' | 'option';
  /** A picture for the option — a browser profile's own account photo — as an /api path. */
  image?: string;
}

/** A file or image a tool made (server/src/tools/create.ts). */
export interface ArtifactInfo {
  kind: 'image' | 'file';
  name: string;
  url: string;
  path: string;
  rel?: string;
  mime: string;
  size: number;
  format: string;
  prompt?: string;
  provider?: string;
}

/** The research engine's package (server/src/research/engine.ts). */
export interface ResearchSourceInfo {
  id: string;
  url: string;
  title: string;
  domain: string;
  favicon: string;
  type: string;
  typeLabel: string;
  authority: number;
  primary: boolean;
  jurisdiction?: string;
  pageType: string;
  published?: string;
  retrieval: 'direct' | 'reader' | 'snippet' | 'headline' | 'failed';
  error?: string;
  derivedFrom?: string;
  independence: 'independent' | 'derived' | 'unknown';
  score: number;
  priority: 'P0' | 'P1' | 'P2' | 'P3';
  foundBy: string[];
}

export interface ResearchPackage {
  id: string;
  mode: 'quick' | 'deep';
  question: string;
  plan: {
    core: string;
    intent: string;
    sectors: string[];
    jurisdiction: string | null;
    timeRange: { recent: boolean; year: number | null; label: string };
    version: string | null;
    entities: string[];
    siteTargets: string[];
    queries: { q: string; purpose: string; hits: number }[];
  };
  sources: ResearchSourceInfo[];
  evidence: { id: string; sourceId: string; text: string; score: number; supports: string[] }[];
  coverage: { id: string; question: string; evidence: string; status: 'SUPPORTED' | 'PARTIALLY_SUPPORTED' | 'INSUFFICIENT_EVIDENCE' | 'CONFLICTED'; sources: string[] }[];
  conflicts: { id: string; topic: string; values: { sourceId: string; value: string }[]; possibleReasons: string[] }[];
  gaps: string[];
  manifest: {
    startedAt: string; completedAt: string; elapsedMs: number; candidates: number; selected: number;
    retrieved: number; failed: number; readerFallbacks: number; skipped: Record<string, number>;
    budgetMs: number; stoppedEarly: boolean;
  };
  dir?: string;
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
  artifacts: [],
  agentTrail: [],
});

/**
 * The single writer. Pure, so it is trivially testable and cannot smuggle in
 * timers or guesses — everything it produces is a function of a received event.
 */
export function reduce(s: SessionState, e: AppEvent): SessionState {
  switch (e.type) {
    case 'computer_use.started':
    case 'computer_use.observing':
    case 'computer_use.thinking':
    case 'computer_use.action_proposed':
    case 'computer_use.action_started':
    case 'computer_use.action_completed':
    case 'computer_use.verification_started':
    case 'computer_use.verification_completed':
    case 'computer_use.recovery_started':
    case 'computer_use.user_required':
    case 'computer_use.completed':
    case 'computer_use.failed':
      return { ...s, computerUse: e.payload, computerUseTrace: [...(e.type === 'computer_use.started' ? [] : s.computerUseTrace || []),
        { type: e.type, timestamp: e.timestamp, payload: e.payload }].slice(-60) };
    case 'conversation.started':
      return {
        ...emptySession(),
        active: true,
        voice: s.voice,
        conversationId: e.payload.conversationId,
        provider: e.payload.provider,
        model: e.payload.model,
        startedAt: e.timestamp,
      };

    case 'planner.stage':
      return {
        ...s,
        active: e.payload.stage !== 'Completed' ? true : s.active,
        stages: [...s.stages, { stage: e.payload.stage, description: e.payload.description, at: e.timestamp }],
      };

    case 'security.decision':
      return { ...s, securityDecision: e.payload };

    case 'provider.selected':
      return { ...s, provider: e.payload.provider, model: e.payload.model };

    case 'agent.selected': {
      const trail = s.agentTrail ?? [];
      const same = trail[trail.length - 1]?.agent === e.payload.agent;
      return { ...s, agent: e.payload.agent, agentTrail: same ? trail : [...trail, { agent: e.payload.agent, at: e.timestamp }] };
    }

    case 'model.switched':
      return { ...s, provider: e.payload.to.provider, model: e.payload.to.model,
        modelSwitch: { ...e.payload, at: e.timestamp } };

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
      return { ...s, active: true, response: s.response + e.payload.text, respondedAt: s.respondedAt ?? Date.now() };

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
            agent: e.payload.agent,
            tool: e.payload.tool,
            operation: e.payload.operation,
            effect: e.payload.effect,
            risk: e.payload.risk,
            resources: e.payload.resources,
            why: e.payload.why,
            expiresAt: e.payload.expiresAt,
            rememberable: e.payload.rememberable,
            ownerAuth: e.payload.ownerAuth,
          },
        ],
      };

    case 'notice.dismissed':
      return { ...s, notices: s.notices.filter((n) => n.id !== e.payload.id) };

    case 'clarify.required':
      return { ...s, clarify: { question: e.payload.question, choices: e.payload.choices, spoken: e.payload.spoken,
        upload: e.payload.upload, fields: e.payload.fields, setup: e.payload.setup } };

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

    case 'source_fetch_complete': {
      const exists = s.crawl.sources.some(
        (src) => src.id === e.payload.id || (src.url && src.url === e.payload.url)
      );
      const sources = exists
        ? s.crawl.sources.map((src) =>
            src.id === e.payload.id || (src.url && src.url === e.payload.url)
              ? { ...src, ...e.payload, success: e.payload.success }
              : src
          )
        : [
            ...s.crawl.sources,
            {
              id: e.payload.id,
              url: e.payload.url,
              domain: e.payload.domain,
              favicon_url: e.payload.favicon_url,
              success: e.payload.success,
            },
          ];
      return {
        ...s,
        crawl: {
          ...s.crawl,
          sources,
          totalSources: sources.length,
        },
      };
    }

    case 'local_rag_retrieval':
      return { ...s, crawl: { ...s.crawl, phase: 'complete', offlineSources: e.payload.sources, totalSources: e.payload.chunk_count } };

    case 'search_trace_complete':
      return { ...s, crawl: { ...s.crawl, phase: 'complete', totalSources: e.payload.total_sources } };

    case 'research.package':
      return { ...s, research: e.payload };

    case 'response.replace':
      return { ...s, response: e.payload.text, respondedAt: s.respondedAt ?? Date.now() };

    case 'artifact.created':
      return s.artifacts.some((a) => a.url === e.payload.url) ? s : { ...s, artifacts: [...s.artifacts, e.payload] };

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

  /* The socket is retried with backoff rather than abandoned. The backend
     restarts under `tsx watch` on every save and may simply not be up yet when
     the page loads — both look like a refused socket, and both fix themselves
     within seconds. SSE is the fallback only once the socket has failed several
     times in a row, which is the shape of "this network will not carry a
     WebSocket at all" rather than "the server is not there yet". */
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let failures = 0;
  const MAX_WS_FAILURES = 6;

  const openWs = () => {
    if (disposed || !wsUrl) return openSse();
    try {
      set('connecting');
      let opened = false;
      ws = new WebSocket(wsUrl);
      ws.onopen = () => { opened = true; failures = 0; set('open'); };
      ws.onmessage = (m) => {
        const e = parse(typeof m.data === 'string' ? m.data : '');
        if (e) handleEvent(e);
      };
      ws.onerror = () => { ws?.close(); };
      ws.onclose = () => {
        if (disposed) return;
        ws = null;
        if (!opened) failures += 1;
        if (failures >= MAX_WS_FAILURES && sseUrl) return openSse();
        set(opened ? 'closed' : 'error');
        const delay = Math.min(8000, 500 * 2 ** Math.min(failures, 4));
        retryTimer = setTimeout(openWs, delay);
      };
    } catch {
      openSse();
    }
  };

  openWs();

  return () => {
    disposed = true;
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (retryTimer) clearTimeout(retryTimer);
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

/* ─── STEP TIMINGS ────────────────────────────────────────────────── */

/** Stages that are bookkeeping, not work the user is waiting on. */
const QUIET_STAGES = new Set<PlannerStage>(['Understanding Request', 'Analyzing Context', 'Selecting Model', 'Preparing Tools', 'Completed']);

const STAGE_SHORT: Partial<Record<PlannerStage, string>> = {
  'Planning research': 'Planning',
  'Searching': 'Searching',
  'Reading sources': 'Reading',
  'Cross-checking': 'Checking',
  'Writing report': 'Writing',
  'Executing': 'Working',
  'Planning': 'Planning',
  'Selecting Agent': 'Routing',
  'Generating Response': 'Writing',
};

export interface StepTiming { label: string; ms: number; running?: boolean }

/**
 * How long each visible step took, from the times the stage events arrived.
 * The last step runs until `end` (now, while live; completion, after).
 * Time before the first real step is folded into "Starting", and time after
 * the last stage while the answer streams is "Answering".
 */
export function stepTimings(stages: StageEntry[], startedAt: number, end: number, respondedAt?: number): StepTiming[] {
  const real = stages.filter((s) => !QUIET_STAGES.has(s.stage) && (!respondedAt || s.at <= respondedAt));
  const out: StepTiming[] = [];
  const workEnd = respondedAt ?? end;
  const first = real[0]?.at ?? workEnd;
  if (first - startedAt > 300) out.push({ label: 'Starting', ms: first - startedAt, running: !real.length && !respondedAt });
  real.forEach((s, i) => {
    const next = real[i + 1]?.at ?? workEnd;
    out.push({ label: STAGE_SHORT[s.stage] ?? s.stage, ms: Math.max(0, next - s.at), running: i === real.length - 1 && !respondedAt });
  });
  if (respondedAt) out.push({ label: 'Answering', ms: Math.max(0, end - respondedAt), running: true });
  /* Merge consecutive steps with the same label ("Working" twice). */
  const merged: StepTiming[] = [];
  for (const t of out) {
    const last = merged[merged.length - 1];
    if (last && last.label === t.label) { last.ms += t.ms; last.running = t.running; }
    else merged.push({ ...t });
  }
  return merged;
}

export const fmtSecs = (ms: number) => (ms < 10_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 1000)}s`);
