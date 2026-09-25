import { useCallback, useRef, useState } from 'react';
import { connect, apiBase, storedToken, type CommandResult } from '../connect/api';

/**
 * Saying something to Sakhi, from the phone.
 *
 * Two paths, and the split is the whole point:
 *
 *   An instruction — "create a project", "open Chrome" — runs through the
 *   command endpoint. It is planned, validated and executed deterministically,
 *   and it answers in one round trip.
 *
 *   A conversation — "what do you think of this", "explain X" — is handed to
 *   the existing chat pipeline, which already knows how to reason, use tools
 *   and stream. The phone is not given a second, lesser assistant.
 *
 * The server decides which it was; this hook just follows.
 */

/**
 * One thing the desktop did, as it did it.
 *
 * These are the same tool calls the desktop's own timeline shows — "Opening a
 * page", "Searching the web" — not a mobile-only approximation. The work runs
 * on the desktop either way; this is the phone watching it happen.
 */
export interface Step {
  /** The tool name, so progress and completion land on the right line. */
  id: string;
  text: string;
  status: 'running' | 'done' | 'failed';
}

export interface Turn {
  id: string;
  role: 'user' | 'sakhi';
  text: string;
  /** Actions this turn kicked off, so the transcript can show their cards. */
  actionIds?: string[];
  /** What the desktop is doing for this turn, in order. */
  steps?: Step[];
  /** The planner's current phase, shown while there are no tool steps yet. */
  stage?: string;
  /** Still streaming. */
  pending?: boolean;
  /** A question that needs an answer before anything more happens. */
  question?: boolean;
}

export function useCommand(conversationIdRef: { current: string | undefined }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const streamRef = useRef<EventSource | null>(null);

  const push = useCallback((turn: Turn) => {
    setTurns((t) => [...t, turn]);
    return turn.id;
  }, []);

  const patch = useCallback((id: string, next: Partial<Turn>) => {
    setTurns((t) => t.map((x) => (x.id === id ? { ...x, ...next } : x)));
  }, []);

  /**
   * Streams a conversational reply off the main event channel.
   *
   * `replay=0` because this client keeps its own transcript — without it a
   * reconnect replays the previous turn into the middle of the conversation.
   */
  const streamChat = useCallback(async (message: string, replyId: string) => {
    const base = apiBase();

    await new Promise<void>((resolve) => {
      const source = new EventSource(`${base}/api/events?replay=0`);
      streamRef.current = source;

      let text = '';
      let settled = false;
      /* Steps are kept here rather than read back out of React state: several
         events can arrive between renders, and each must build on the last. */
      let steps: Step[] = [];

      const pushSteps = () => patch(replyId, { steps: [...steps] });
      const upsert = (id: string, next: Partial<Step> & { text?: string }) => {
        const i = steps.findIndex((s) => s.id === id);
        if (i === -1) steps.push({ id, text: next.text ?? id, status: next.status ?? 'running' });
        else steps[i] = { ...steps[i], ...next };
        pushSteps();
      };

      const finish = () => {
        if (settled) return;
        settled = true;
        source.close();
        streamRef.current = null;
        /* Anything still "running" when the turn ends did finish — the stream
           closing is the proof. Leaving spinners on a finished turn is the
           thing that makes a UI look stuck. */
        steps = steps.map((s) => (s.status === 'running' ? { ...s, status: 'done' } : s));
        patch(replyId, {
          pending: false,
          text: text || (steps.length ? 'Done.' : 'I could not answer that one.'),
          steps: [...steps],
          stage: undefined,
        });
        resolve();
      };

      source.onmessage = (ev) => {
        try {
          const e = JSON.parse(ev.data) as { type: string; payload: Record<string, unknown> };
          const p = e.payload ?? {};
          switch (e.type) {
            case 'response.chunk':
              if (typeof p.text === 'string') { text += p.text; patch(replyId, { text }); }
              break;
            /* The desktop's own progress, mirrored. These are the events the
               desktop timeline already renders; the phone simply stopped
               listening to them, which is why a task that was plainly running
               looked like nothing was happening. */
            case 'planner.stage':
              patch(replyId, { stage: String(p.description || p.stage || '') });
              break;
            case 'tool.started':
              upsert(String(p.tool), { text: String(p.title || p.tool), status: 'running' });
              break;
            case 'tool.progress':
              if (p.message) upsert(String(p.tool), { text: String(p.message), status: 'running' });
              break;
            case 'tool.completed':
              upsert(String(p.tool), { status: 'done' });
              break;
            case 'tool.failed':
              upsert(String(p.tool), { status: 'failed', text: String(p.error || p.tool) });
              break;
            case 'response.completed':
              finish();
              break;
            case 'notification':
              if (p.level === 'error') { text = text || String(p.message ?? ''); finish(); }
              break;
          }
        } catch { /* skip a malformed frame */ }
      };

      source.onerror = () => finish();

      /* Only now is the message sent: opening the stream first is what
         guarantees the first token is not missed. */
      void fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(storedToken() ? { Authorization: `Bearer ${storedToken()}` } : {}),
        },
        body: JSON.stringify({ message, conversationId: conversationIdRef.current }),
      }).catch(() => finish());

      /* A cap, so a backend that dies mid-turn does not leave the phone
         spinning forever. */
      setTimeout(finish, 120_000);
    });
  }, [patch, conversationIdRef]);

  const send = useCallback(async (message: string): Promise<CommandResult | null> => {
    const text = message.trim();
    if (!text || busy) return null;

    setBusy(true);
    push({ id: `u-${Date.now()}`, role: 'user', text });
    const replyId = `s-${Date.now()}`;
    push({ id: replyId, role: 'sakhi', text: '', pending: true });

    try {
      const result = await connect.command({
        message: text,
        conversationId: conversationIdRef.current,
      });

      /* Hand it to the desktop assistant when the command path either said so,
         or ran and did nothing. The second case matters: a plan the quick
         planner could not turn into real work used to come back as a cheerful
         "Done." with nothing done anywhere. The desktop's own agent has the
         full tool set — the same one it uses when you type into it directly —
         so anything the phone cannot resolve goes there rather than dead-ending
         on a lesser assistant. A question is not a dead end; it is waiting. */
      const didNothing = result.outcomes.length === 0 && !result.changed && !result.question;
      if (result.conversational || didNothing) {
        await streamChat(text, replyId);
        return result;
      }

      patch(replyId, {
        text: result.reply || 'Done.',
        pending: false,
        question: Boolean(result.question),
        actionIds: result.outcomes.map((o) => o.action?.id).filter((x): x is string => Boolean(x)),
      });
      return result;
    } catch (e) {
      patch(replyId, { text: (e as Error).message, pending: false });
      return null;
    } finally {
      setBusy(false);
    }
  }, [busy, push, patch, streamChat, conversationIdRef]);

  const reset = useCallback(() => {
    streamRef.current?.close();
    streamRef.current = null;
    setTurns([]);
    setBusy(false);
  }, []);

  return { turns, busy, send, reset };
}
