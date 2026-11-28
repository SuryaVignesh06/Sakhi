/**
 * Backend Event Protocol v1 — server side.
 *
 * This mirrors src/events.ts in the frontend exactly. It is duplicated rather
 * than imported because the two are separate TypeScript projects with separate
 * builds; the duplication is the seam, and it is deliberate. If you change a
 * payload here, change it there in the same commit.
 */

export interface Envelope<T extends string = string, P = unknown> {
  id: string;
  type: T;
  timestamp: number;
  payload: P;
  /**
   * Which conversation this event belongs to.
   *
   * One socket, several independent turns. The main thread is `'main'`; a
   * contextual "Ask Sakhi about this selection" turn is `ctx:<threadId>`.
   * Consumers reduce only their own channel, which is what stops a contextual
   * answer from streaming into the middle of the main conversation.
   *
   * Absent means `'main'` — every existing emitter keeps working untouched.
   */
  channel?: string;
}

/** The channel every ordinary turn runs on. */
export const MAIN_CHANNEL = 'main';

export type PlannerStage =
  | 'Understanding Request' | 'Analyzing Context' | 'Planning' | 'Selecting Agent'
  | 'Selecting Model' | 'Preparing Tools' | 'Executing' | 'Generating Response' | 'Completed'
  | 'Planning research' | 'Searching' | 'Reading sources' | 'Cross-checking' | 'Writing report';

export type AgentName =
  | 'planner' | 'browser' | 'desktop' | 'coding' | 'memory'
  | 'vision' | 'research' | 'voice' | 'automation';

export type VoiceState =
  | 'idle' | 'wakeword' | 'recording' | 'transcribing' | 'thinking' | 'speaking' | 'error';

type ComputerEvents = { [K in import('../computerUse/protocol.js').ComputerEventType]: Envelope<K, import('../computerUse/protocol.js').ComputerEvent> }[import('../computerUse/protocol.js').ComputerEventType];
export type AppEvent = ComputerEvents
  | Envelope<'conversation.started', { conversationId: string; provider: string; model: string }>
  | Envelope<'planner.stage', { stage: PlannerStage; description?: string }>
  | Envelope<'provider.selected', { provider: string; model: string }>
  /** Sakhi chose a better model for this turn than the one picked (providers/autoRoute.ts). */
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
   * `id` is the correlation key POST /api/chat/permission answers with.
   *
   * Everything after `reason` is what the card shows so the answer is an
   * informed one: who asked, the real operation, what it touches, and why it
   * is asking. All of it is written by the gateway from the request it is
   * holding — never by the model — and all of it is redacted.
   */
  | Envelope<'permission.required', {
      id: string; permission: string; reason: string;
      requestId?: string; agent?: string; tool?: string; operation?: string;
      effect?: string; risk?: string; resources?: string[]; args?: Record<string, string>;
      why?: string; expiresAt?: number; rememberable?: boolean;
      /** Only the verified owner may approve this one: the card asks for the PIN. */
      ownerAuth?: boolean;
    }>
  | Envelope<'permission.resolved', { id: string; granted: boolean; status?: string }>
  /**
   * Who Sakhi currently takes the person at the computer to be: unprotected,
   * locked, an owner session, a guest session, or checking each voice. The
   * whole public trust status, re-sent whenever any of it changes. It never
   * carries a PIN, a proof or anything about a voice.
   */
  | Envelope<'trust.changed', Record<string, unknown>>
  /**
   * A request was held back until the owner verifies. Nothing has been routed
   * to an agent; `pendingId` is what the PIN prompt releases.
   */
  | Envelope<'trust.auth_required', {
      pendingId: string; reason: string; message: string; expiresAt: number; via: 'keyboard' | 'voice';
    }>
  /**
   * The gateway's verdict on one tool request, and each state it moves
   * through afterwards. Backend-authored: this is the record of what was
   * decided and what actually happened, independent of the model's reply.
   */
  | Envelope<'security.decision', {
      requestId: string; tool: string; operation: string;
      decision: 'ALLOW' | 'REQUIRE_APPROVAL' | 'DENY';
      reasonCode: string; message: string; risk: string;
      state: 'ALLOWED' | 'AWAITING_APPROVAL' | 'DENIED' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'EXPIRED' | 'REQUESTED' | 'VALIDATING' | 'EXECUTING';
      agent: string | null;
    }>
  /**
   * The turn ends on a question the user has to answer — "which Chrome
   * profile?". The answer comes back as the next ordinary message; `choices`
   * are offered as one-tap replies whose label IS that message.
   */
  | Envelope<'clarify.required', {
      setup?: { kind: 'browser-helper'; goal: string };
      upload?: { label: string; accept?: string };
      fields?: string[];
      question: string;
      choices: { id: string; label: string; detail?: string; badge?: string; kind?: 'profile' | 'folder' | 'option' }[];
      /** Longer form for text-to-speech, e.g. with the options read out. */
      spoken?: string;
    }>
  | Envelope<'task.started', { taskId: string; title: string }>
  | Envelope<'task.updated', { taskId: string; progress: number }>
  | Envelope<'task.completed', { taskId: string }>
  | Envelope<'task.failed', { taskId: string; error: string }>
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
  /** The finished research package (research/engine.ts), for the dossier panel. */
  | Envelope<'research.package', Record<string, unknown>>
  /** The final answer replaces what streamed (the research answer layer fixed it). */
  | Envelope<'response.replace', { text: string }>
  /** A file or image a tool made (tools/create.ts). */
  | Envelope<'artifact.created', {
      kind: 'image' | 'file'; name: string; url: string; path: string; mime: string;
      size: number; format: string; prompt?: string; provider?: string; rel?: string;
    }>;

export type EventType = AppEvent['type'];
export type PayloadOf<T extends EventType> = Extract<AppEvent, { type: T }>['payload'];

/** Builds a well-formed envelope. The only supported way to create an event. */
export function makeEvent<T extends EventType>(
  type: T,
  payload: PayloadOf<T>,
  channel: string = MAIN_CHANNEL
): AppEvent {
  return {
    id: crypto.randomUUID(),
    type,
    timestamp: Date.now(),
    payload,
    channel,
  } as AppEvent;
}
