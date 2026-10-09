import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  connect, openDeviceStream, storedToken,
  type CalEvent, type Device, type DeviceEvent, type Note,
  type Project, type RemoteAction, type SyncRecord, type Task,
} from './api';

/**
 * The shared workspace, live.
 *
 * Both clients mount this and neither has a sync button. The shape of it:
 *
 *   1. Read a snapshot once, and remember the sequence number it came with.
 *   2. Hold a stream open. Each change arrives as one record and is applied
 *      to local state — no refetch, because the record carries the entity.
 *   3. On reconnect, ask for everything after the last sequence number seen.
 *
 * Step 3 is the one that matters. A phone that was in a pocket, a laptop that
 * was asleep, a wifi drop mid-sentence — all the same case, and all handled by
 * one range request rather than by re-downloading the workspace.
 */

export type Connection = 'connecting' | 'online' | 'offline';

export interface WorkspaceState {
  projects: Project[];
  tasks: Task[];
  notes: Note[];
  events: CalEvent[];
  actions: RemoteAction[];
  devices: { id: string; name: string; kind: string; online: boolean }[];
  connection: Connection;
  /** True once the first snapshot has landed. */
  ready: boolean;
  error: string | null;
  /** How far behind the client is — 0 means current. */
  seq: number;
}

export interface WorkspaceApi extends WorkspaceState {
  refresh: () => Promise<void>;
  /** The desktop device, if there is one and it is reachable. */
  desktop: { id: string; name: string; online: boolean } | null;
  /** The actions that are still running or waiting. */
  liveActions: RemoteAction[];
  /** Applies an entity a caller just wrote, so the UI does not wait a round trip. */
  apply: (record: Pick<SyncRecord, 'entityType' | 'entityId' | 'operation' | 'payload'>) => void;
}

const EMPTY: WorkspaceState = {
  projects: [], tasks: [], notes: [], events: [], actions: [], devices: [],
  connection: 'connecting', ready: false, error: null, seq: 0,
};

/** Replaces or inserts by id, newest-first for the lists that show that way. */
function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i < 0) return [item, ...list];
  const next = list.slice();
  next[i] = item;
  return next;
}

function drop<T extends { id: string }>(list: T[], id: string): T[] {
  return list.filter((x) => x.id !== id);
}

export function useWorkspace(options: { enabled?: boolean } = {}): WorkspaceApi {
  const enabled = options.enabled !== false;
  const [state, setState] = useState<WorkspaceState>(EMPTY);

  /* The cursor lives in a ref as well as in state: the stream handler needs to
     read the current value without being re-created on every event, which
     would tear down and rebuild the EventSource several times a second. */
  const seqRef = useRef(0);
  const mounted = useRef(true);

  const applyRecord = useCallback((record: Pick<SyncRecord, 'entityType' | 'entityId' | 'operation' | 'payload'>) => {
    setState((s) => {
      const { entityType, entityId, operation, payload } = record;
      if (operation === 'deleted') {
        switch (entityType) {
          case 'project': return { ...s, projects: drop(s.projects, entityId) };
          case 'task': return { ...s, tasks: drop(s.tasks, entityId) };
          case 'note': return { ...s, notes: drop(s.notes, entityId) };
          case 'calendar': return { ...s, events: drop(s.events, entityId) };
          default: return s;
        }
      }
      if (!payload || typeof payload !== 'object') return s;
      switch (entityType) {
        case 'project': return { ...s, projects: upsert(s.projects, payload as Project) };
        case 'task': return { ...s, tasks: upsert(s.tasks, payload as Task) };
        case 'note': return { ...s, notes: upsert(s.notes, payload as Note) };
        case 'calendar': return { ...s, events: upsert(s.events, payload as CalEvent) };
        /* 'action' is deliberately absent. Actions arrive on their own bus
           event and are read back from /actions; they are not workspace
           entities and are never replayed from the sync log. */
        default: return s;
      }
    });
  }, []);

  /** Full read. Used on mount, and when the log has moved past what we hold. */
  const refresh = useCallback(async () => {
    try {
      const [snap, actionList, deviceList] = await Promise.all([
        connect.snapshot(),
        connect.actions(30).catch(() => ({ actions: [] as RemoteAction[], pending: 0 })),
        connect.devices().catch(() => ({ devices: [] as Device[], scopes: [] })),
      ]);
      if (!mounted.current) return;
      /* Every list defaults to empty: the whole desktop shell reads this now,
         and an older or half-started backend must not take it down. */
      seqRef.current = Number(snap?.seq) || 0;
      setState((s) => ({
        ...s,
        projects: snap?.projects ?? [],
        tasks: snap?.tasks ?? [],
        notes: snap?.notes ?? [],
        events: snap?.events ?? [],
        actions: actionList?.actions ?? [],
        devices: (deviceList?.devices ?? []).map((d) => ({ id: d.id, name: d.name, kind: d.kind, online: d.online })),
        ready: true,
        error: null,
        seq: snap.seq,
      }));
    } catch (e) {
      if (!mounted.current) return;
      setState((s) => ({ ...s, error: (e as Error).message, ready: true, connection: 'offline' }));
    }
  }, []);

  /** Incremental catch-up after a reconnect. */
  const catchUp = useCallback(async () => {
    try {
      const res = await connect.sync(seqRef.current);
      const records = res?.records ?? [];
      const head = Number(res?.head) || 0;
      if (!mounted.current) return;
      for (const r of records) applyRecord(r);
      /* A gap means the log has been pruned past our cursor. Falling back to a
         full read is correct and rare; pretending we are current would leave
         the device quietly stale forever. */
      if (records.length === 0 && head > seqRef.current) {
        await refresh();
        return;
      }
      seqRef.current = Math.max(seqRef.current, head);
      setState((s) => ({ ...s, seq: seqRef.current, connection: 'online', error: null }));
    } catch {
      /* The stream will retry; nothing to surface here. */
    }
  }, [applyRecord, refresh]);

  useEffect(() => {
    mounted.current = true;
    if (!enabled) return;

    void refresh();

    const close = openDeviceStream({
      onOpen: () => {
        setState((s) => ({ ...s, connection: 'online' }));
        /* Every open, not just reopens. The first one is harmless — the
           snapshot has just set the cursor, so it asks for nothing. */
        void catchUp();
      },
      onError: () => setState((s) => ({ ...s, connection: 'offline' })),
      onEvent: (e: DeviceEvent) => {
        if (e.type === 'sync') {
          applyRecord(e.record);
          seqRef.current = Math.max(seqRef.current, e.record.seq);
          setState((s) => ({ ...s, seq: seqRef.current }));
        } else if (e.type === 'action') {
          setState((s) => ({ ...s, actions: upsert(s.actions, e.action) }));
        } else if (e.type === 'presence') {
          setState((s) => ({ ...s, devices: e.devices }));
        } else if (e.type === 'device.control') {
          window.dispatchEvent(new CustomEvent('sakhi:device.control', { detail: e }));
        } else if (e.type === 'hello') {
          setState((s) => ({ ...s, connection: 'online' }));
        }
      },
    });

    /* A phone that comes back to the foreground has usually missed something.
       Catching up on visibility is cheaper and far faster than waiting for the
       stream's own reconnect timer to notice. */
    const onVisible = () => { if (document.visibilityState === 'visible') void catchUp(); };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      mounted.current = false;
      document.removeEventListener('visibilitychange', onVisible);
      close();
    };
  }, [enabled, refresh, catchUp, applyRecord]);

  const desktop = useMemo(() => {
    const d = state.devices.find((x) => x.kind === 'desktop');
    return d ? { id: d.id, name: d.name, online: d.online } : null;
  }, [state.devices]);

  const liveActions = useMemo(
    () => state.actions.filter((a) =>
      ['queued', 'planning', 'waiting_for_permission', 'waiting_for_input', 'executing'].includes(a.state)
    ),
    [state.actions]
  );

  return { ...state, refresh, desktop, liveActions, apply: applyRecord };
}

/** Whether this client has ever paired. The mobile app uses it to route. */
export function isPaired(): boolean {
  return Boolean(storedToken());
}
