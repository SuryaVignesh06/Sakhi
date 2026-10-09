import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  channelOf, connect, emptySession, MAIN_CHANNEL, reduce,
  type AppEvent, type ConnState, type SessionState,
} from './events';

/**
 * Subscribes to the backend event stream and exposes the derived session.
 *
 * There is deliberately no fallback that fabricates progress: if no backend is
 * reachable, `conn` reports it and the session simply stays empty. The UI then
 * shows nothing rather than a fake timeline.
 *
 * One socket, several sessions. Each consumer names the channel it cares about
 * and sees nothing else — the main conversation reduces `'main'`, a contextual
 * panel reduces `ctx:<threadId>`. Without the filter a contextual answer would
 * stream into the middle of the main thread, because the reducer has no way to
 * tell whose `response.chunk` it just received.
 */
export function useAssistantStream(opts?: {
  wsUrl?: string;
  sseUrl?: string;
  enabled?: boolean;
  /** Defaults to the main conversation. */
  channel?: string;
}) {
  const enabled = opts?.enabled ?? true;
  const channel = opts?.channel ?? MAIN_CHANNEL;
  const [session, dispatch] = useReducer(reduce, undefined, emptySession);
  const [conn, setConn] = useState<ConnState>('idle');

  /**
   * The channel the socket callback reads, kept in a ref so re-targeting does
   * not tear the connection down.
   *
   * Synced from the prop only when the PROP changes. Assigning it on every
   * render — the obvious way to write this — silently undid every imperative
   * `setChannel`: the caller re-targeted, React re-rendered, and the ref went
   * straight back to the prop's value before a single event arrived.
   */
  const channelRef = useRef(channel);
  const lastProp = useRef(channel);
  if (lastProp.current !== channel) {
    lastProp.current = channel;
    channelRef.current = channel;
  }

  /**
   * Re-targets the subscription NOW, without waiting for a render.
   *
   * A caller that is about to start a turn on a new channel has to be
   * listening before the request goes out. Going through props means the ref
   * updates on the next render, and the backend can emit its first events in
   * the gap — which is how the opening `conversation.started` was being missed,
   * leaving the previous turn's text in `response` for the next one to append
   * to.
   */
  const setChannel = useCallback((next: string) => {
    channelRef.current = next;
  }, []);

  /* Keep the disposer so a hot-reload or option change tears the old socket
     down before opening a new one. */
  const stop = useRef<null | (() => void)>(null);

  useEffect(() => {
    if (!enabled) return;
    stop.current?.();
    stop.current = connect({
      wsUrl: opts?.wsUrl,
      sseUrl: opts?.sseUrl,
      onEvent: (e) => {
        /* Trust changes are not part of any one conversation. They are handed
           to whoever is listening (security/trustApi.ts) from the socket the
           app already has, so nothing else needs a connection of its own. */
        if (e.type === 'trust.changed' || e.type === 'trust.auth_required') {
          window.dispatchEvent(new CustomEvent('sakhi:trust', { detail: { type: e.type, payload: e.payload } }));
          return;
        }
        if (channelOf(e) === channelRef.current) dispatch(e);
      },
      onState: setConn,
    });
    return () => {
      stop.current?.();
      stop.current = null;
    };
  }, [enabled, opts?.wsUrl, opts?.sseUrl]);

  /** Injects an event as though it arrived from the backend. */
  const push = useCallback((e: AppEvent) => dispatch(e), []);

  return { session, conn, push, setChannel };
}

/** Convenience selectors so components do not recompute these per render. */
export function useSessionFlags(s: SessionState) {
  return useMemo(
    () => ({
      busy: s.active,
      recording: s.voice === 'recording' || s.voice === 'wakeword',
      speaking: s.voice === 'speaking',
      hasOutput: Boolean(s.response || s.stages.length || s.toolOrder.length),
    }),
    [s.active, s.voice, s.response, s.stages.length, s.toolOrder.length]
  );
}
