import { hub } from '../events/emitter.js';
import { MAIN_CHANNEL, type EventType, type PayloadOf } from '../events/protocol.js';

/**
 * Owns the lifecycle of a single user request.
 *
 * The Planner reasons; the Orchestrator runs. Keeping them apart means adding
 * browser automation or a coding agent later does not touch cancellation,
 * timing, or event ordering — those live here, once.
 *
 * Responsibilities:
 *   - assign a request id
 *   - track state (running | completed | failed | cancelled)
 *   - expose an AbortSignal so a Stop press really aborts the upstream fetch
 *   - serialise event emission so ordering is guaranteed
 *   - measure latency
 *   - clean up, exactly once, on every exit path
 */

export type RequestState = 'running' | 'completed' | 'failed' | 'cancelled';

export interface RequestHandle {
  /**
   * Who this request is for, as the Security Supervisor established it. Set
   * once, before any work starts, and handed to the gateway with every tool
   * call the request makes. Absent only for callers that predate it, which
   * the gateway then judges by channel.
   */
  security?: import('../trust/context.js').RequestContext;
  conversationId?: string;
  /** Selected model for structured control tasks, including text-only models. */
  reasoner?: { provider: import('../providers/types.js').Provider; model: string; history?: import('../providers/types.js').ChatMessage[];
    attachments?: import('../tools/formInputs.js').FormAttachment[]; knownData?: string };
  id: string;
  state: RequestState;
  startedAt: number;
  /**
   * The stream this request's events belong to.
   *
   * Stamped onto every emit, so nothing downstream has to remember to pass it.
   * A contextual turn sets `ctx:<threadId>` and its stages, tool cards and
   * response chunks reach only the panel that asked for them.
   */
  channel: string;
  /** Milliseconds, set on completion. */
  durationMs?: number;
  signal: AbortSignal;
  emit<T extends EventType>(type: T, payload: PayloadOf<T>): void;
  cancel(): void;
}

class Orchestrator {
  private active = new Map<string, { handle: RequestHandle; abort: AbortController }>();

  /**
   * Runs `work` under a fresh request. Returns when the work settles.
   * `finish` is invoked exactly once regardless of how the request ends.
   */
  async run<T>(
    work: (h: RequestHandle) => Promise<T>,
    opts?: {
      onFinish?: (h: RequestHandle) => void | Promise<void>;
      /** Defaults to the main conversation. */
      channel?: string;
      /**
       * Hard ceiling. Past it the request is cancelled and `onTimeout` runs
       * first, so the caller can say why instead of reporting a plain cancel.
       */
      maxMs?: number;
      onTimeout?: (h: RequestHandle) => void;
    }
  ): Promise<{ handle: RequestHandle; result?: T; error?: Error }> {
    const abort = new AbortController();
    const id = crypto.randomUUID();
    const startedAt = Date.now();
    const channel = opts?.channel ?? MAIN_CHANNEL;

    const handle: RequestHandle = {
      id,
      state: 'running',
      startedAt,
      channel,
      signal: abort.signal,
      // Routed through the hub so ordering is single-writer, and so a late
      // emit from a cancelled request is dropped rather than confusing the UI.
      emit: (type, payload) => {
        if (handle.state !== 'running') return;
        hub.emit(type, payload, channel);
      },
      cancel: () => {
        if (handle.state !== 'running') return;
        handle.state = 'cancelled';
        abort.abort();
      },
    };

    this.active.set(id, { handle, abort });

    let result: T | undefined;
    let error: Error | undefined;

    const ceiling = opts?.maxMs
      ? setTimeout(() => {
          if (handle.state !== 'running') return;
          try { opts.onTimeout?.(handle); } catch { /* the cancel below matters more */ }
          handle.cancel();
        }, opts.maxMs)
      : undefined;

    try {
      result = await work(handle);
      if (handle.state === 'running') handle.state = 'completed';
    } catch (e) {
      const err = e as Error;
      // An abort is a cancellation, not a failure — do not surface it as one.
      if (abort.signal.aborted || err?.name === 'AbortError') {
        handle.state = 'cancelled';
      } else {
        handle.state = 'failed';
        error = err;
      }
    } finally {
      clearTimeout(ceiling);
      handle.durationMs = Date.now() - startedAt;
      this.active.delete(id);
      try {
        await opts?.onFinish?.(handle);
      } catch (e) {
        console.error('[orchestrator] onFinish threw:', (e as Error).message);
      }
    }

    return { handle, result, error };
  }

  cancel(id: string): boolean {
    const entry = this.active.get(id);
    if (!entry) return false;
    entry.handle.cancel();
    return true;
  }

  /** Used by a global Stop control. */
  cancelAll(): number {
    const n = this.active.size;
    for (const { handle } of this.active.values()) handle.cancel();
    return n;
  }

  list(): { id: string; state: RequestState; startedAt: number }[] {
    return [...this.active.values()].map(({ handle }) => ({
      id: handle.id,
      state: handle.state,
      startedAt: handle.startedAt,
    }));
  }
}

export const orchestrator = new Orchestrator();
