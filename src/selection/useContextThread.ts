import { useCallback, useEffect, useRef, useState } from 'react';
import {
  askAboutSelection, fetchContextThread, fetchContextThreads,
  type ContextThread,
} from '../api';
import { useAssistantStream } from '../useAssistantStream';
import { LIVE_EVENTS_URL } from '../api';

/**
 * One contextual conversation about one selected passage.
 *
 * Each turn streams over its own private channel through the same socket and
 * the same reducer the main chat uses — so tool cards, permission prompts,
 * stages and streaming markdown all behave identically, with no second
 * renderer and no second transport.
 *
 * The channel is named HERE and handed to the backend, rather than being
 * learned from the response. Waiting for the response meant the turn had
 * already started and its opening events had already been broadcast, so the
 * panel joined late and missed the reset — leaving the previous answer sitting
 * in `response` for the next one to append itself to.
 */

export interface ContextTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
}

export interface SelectionContext {
  text: string;
  messageId: string;
  sourceMessage: string;
}

export function useContextThread(args: {
  conversationId: string;
  projectId?: string | null;
  model?: string;
  provider?: string;
}) {
  const { conversationId, projectId, model, provider } = args;

  const [threadId, setThreadId] = useState<string | null>(null);
  const [selection, setSelection] = useState<SelectionContext | null>(null);
  const [turns, setTurns] = useState<ContextTurn[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  /* Inert until a turn starts: nothing is ever emitted on this name. Each
     question then re-targets the subscription to its own channel. */
  const { session, push, setChannel } = useAssistantStream({
    sseUrl: LIVE_EVENTS_URL,
    channel: 'ctx:idle',
  });

  /**
   * Commits the streamed answer once the turn ends.
   *
   * Driven by the active→inactive transition rather than by the text, because
   * a turn that produces NO text has to be caught too — otherwise a model that
   * returns nothing leaves the panel showing a question and a spinner forever.
   * That is the one thing §25 rules out.
   */
  const wasActive = useRef(false);

  /* Bumped every time the panel is opened, so a slow thread lookup for a
     previous passage cannot land on the current one. */
  const openEpoch = useRef(0);

  useEffect(() => {
    if (session.active) {
      wasActive.current = true;
      return;
    }
    if (!wasActive.current) return;
    wasActive.current = false;

    const text = session.response.trim();
    if (text) {
      setTurns((prev) => [...prev, { id: `ctx-a-${Date.now()}`, role: 'assistant', content: text }]);
    } else {
      setError('Something went wrong. Try again.');
    }
    setSending(false);
  }, [session.active, session.response]);

  /**
   * Opens the panel for a passage — resuming the earlier discussion if there
   * was one.
   *
   * This is what §19's "close the panel and reopen the contextual discussion"
   * looks like without inventing a thread-history menu nobody asked for:
   * select the same sentence again and your questions are still there. The
   * lookup is scoped by project, so a passage discussed inside one project
   * never surfaces its thread in another.
   */
  const open = useCallback(
    (next: SelectionContext) => {
      setSelection(next);
      setThreadId(null);
      setTurns([]);
      setError(null);
      setSending(false);
      wasActive.current = false;

      /* The lookup is async, and by the time it lands the user may have closed
         the panel or opened it on a different passage. The epoch says whether
         the answer is still about the passage on screen; without it a slow
         response could drop an old discussion into a new selection. */
      openEpoch.current += 1;
      const epoch = openEpoch.current;

      void (async () => {
        const existing = (await fetchContextThreads(conversationId, projectId)).find(
          (t) => t.sourceMessageId === next.messageId && t.selectedText === next.text
        );
        if (!existing || openEpoch.current !== epoch) return;

        /* The user may have started asking while this was in flight. Adopting
           the stored history then would delete the question they just typed —
           which is exactly what happened: type, send, and the turn vanished a
           beat later as the lookup landed on top of it.

           So the history is only adopted into a thread that is still empty,
           and the id only onto a thread that has not already been assigned
           one by `ask`. */
        setTurns((cur) =>
          cur.length === 0
            ? existing.messages.map((m) => ({ id: m.id, role: m.role, content: m.content }))
            : cur
        );
        setThreadId((cur) => cur ?? existing.id);
      })();
    },
    [conversationId, projectId]
  );

  const close = useCallback(() => {
    openEpoch.current += 1;
    setSelection(null);
    setThreadId(null);
    setTurns([]);
    setError(null);
    setSending(false);
  }, []);

  /** Reopens a stored thread, with its history. */
  const reopen = useCallback(
    async (id: string) => {
      const t = await fetchContextThread(id, projectId);
      if (!t) {
        setError('That discussion is no longer available here.');
        return false;
      }
      setSelection({
        text: t.selectedText,
        messageId: t.sourceMessageId,
        sourceMessage: t.sourceMessage,
      });
      setThreadId(t.id);
      setTurns(t.messages.map((m) => ({ id: m.id, role: m.role, content: m.content })));
      setError(null);
      wasActive.current = false;
      return true;
    },
    [projectId]
  );

  const ask = useCallback(
    async (question: string) => {
      const q = question.trim();
      if (!q || !selection || sending) return;

      /* Subscribe BEFORE asking. The channel is named here and handed to the
         backend, so there is no window in which the turn has started and the
         panel is still listening somewhere else. */
      const turnId = crypto.randomUUID();
      setChannel(`ctx:${turnId}`);

      /* Reset the session locally rather than waiting for the backend's
         `conversation.started`, which is emitted before the HTTP response and
         would be missed — leaving the previous answer in `response` for this
         one to append to. */
      push({
        id: crypto.randomUUID(),
        type: 'conversation.started',
        timestamp: Date.now(),
        payload: { conversationId: turnId, provider: provider ?? 'auto', model: model ?? 'auto' },
        channel: `ctx:${turnId}`,
      });
      wasActive.current = true;

      setError(null);
      setSending(true);
      setTurns((prev) => [...prev, { id: `ctx-u-${Date.now()}`, role: 'user', content: q }]);

      const res = await askAboutSelection({
        question: q,
        conversationId,
        projectId,
        model,
        provider,
        turnId,
        ...(threadId
          ? { threadId }
          : {
              selectedText: selection.text,
              sourceMessage: selection.sourceMessage,
              sourceMessageId: selection.messageId,
            }),
      });

      if (!res.ok) {
        /* The question stays in the list. Losing what was asked because the
           backend was unreachable is the one thing spec §25 rules out. */
        wasActive.current = false;
        setError('Something went wrong. Try again.');
        setSending(false);
        return;
      }
      if (!threadId) setThreadId(res.threadId);
    },
    [selection, sending, threadId, conversationId, projectId, model, provider, push, setChannel]
  );

  /** Existing discussions about this conversation, for reopening. */
  const listThreads = useCallback(
    (): Promise<ContextThread[]> => fetchContextThreads(conversationId, projectId),
    [conversationId, projectId]
  );

  return {
    /** Null when the panel is closed. */
    selection,
    threadId,
    turns,
    error,
    sending,
    /** Live stream state for the in-flight answer — stages, tools, permissions. */
    session,
    open,
    close,
    reopen,
    ask,
    listThreads,
    setError,
  };
}
