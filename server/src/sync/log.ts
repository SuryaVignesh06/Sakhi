import crypto from 'node:crypto';
import { db } from '../db/client.js';
import { WORKSPACE_ID } from '../workspace/identity.js';

/**
 * The sync engine.
 *
 * Devices do not exchange databases. Every change appends one row here, and a
 * device catches up by asking for everything after the sequence number it last
 * saw. That is the whole protocol, and it is why a phone that has been in a
 * pocket for a day reconnects in one small request instead of re-downloading
 * the workspace.
 *
 * Two properties this file is responsible for:
 *
 *   Ordering — `seq` is a database autoincrement, so it is assigned by the one
 *   writer and is total. A client that has applied up to N has, by definition,
 *   missed nothing below N.
 *
 *   Idempotence — `eventId` is unique. A delivery retried after a dropped
 *   socket inserts nothing the second time, so a flaky network cannot
 *   duplicate a task.
 */

/**
 * What the log carries.
 *
 * Workspace entities only — things that must converge on every device and
 * survive a restart. Remote actions are deliberately NOT here: they are
 * short-lived exchanges between two devices with their own channel, and
 * logging them made a reconnecting phone replay a finished action as a running
 * one. See remote/queue.ts.
 */
export type EntityType = 'project' | 'task' | 'note' | 'calendar' | 'device';
export type Operation = 'created' | 'updated' | 'deleted';

export interface SyncRecord {
  seq: number;
  eventId: string;
  entityType: EntityType;
  entityId: string;
  operation: Operation;
  deviceId: string | null;
  payload: unknown;
  at: string;
}

type Listener = (r: SyncRecord) => void;
const listeners = new Set<Listener>();

/** Subscribes to every committed change. Returns an unsubscribe. */
export function onSync(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Records a change and fans it out.
 *
 * Callers pass the entity they just wrote; the payload is the entity itself,
 * so a receiving device can apply the change without a follow-up fetch. That
 * costs a little space in the log and saves a round trip per event on a phone
 * that may be on mobile data.
 */
export async function record(input: {
  entityType: EntityType;
  entityId: string;
  operation: Operation;
  deviceId?: string | null;
  payload: unknown;
  /** Supply to make a retried write idempotent across process restarts. */
  eventId?: string;
}): Promise<SyncRecord | null> {
  const eventId = input.eventId ?? crypto.randomUUID();
  try {
    const row = await db.raw.syncEvent.create({
      data: {
        eventId,
        workspaceId: WORKSPACE_ID,
        deviceId: input.deviceId ?? null,
        entityType: input.entityType,
        entityId: input.entityId,
        operation: input.operation,
        payload: JSON.stringify(input.payload ?? null),
      },
    });

    const rec: SyncRecord = {
      seq: row.seq,
      eventId: row.eventId,
      entityType: input.entityType,
      entityId: input.entityId,
      operation: input.operation,
      deviceId: row.deviceId,
      payload: input.payload,
      at: row.createdAt.toISOString(),
    };

    for (const l of listeners) {
      try { l(rec); } catch { /* one bad listener must not stop the rest */ }
    }
    return rec;
  } catch (e) {
    /* A duplicate eventId is the idempotency check doing its job, not a
       failure — the change is already in the log. */
    if (String((e as Error).message).includes('Unique constraint')) return null;
    console.warn('[sync] could not record change:', (e as Error).message);
    return null;
  }
}

/** Everything after `since`, oldest first. */
export async function since(seq: number, limit = 500): Promise<SyncRecord[]> {
  const rows = await db.raw.syncEvent.findMany({
    where: { workspaceId: WORKSPACE_ID, seq: { gt: seq } },
    orderBy: { seq: 'asc' },
    take: limit,
  });
  return rows.map((r) => ({
    seq: r.seq,
    eventId: r.eventId,
    entityType: r.entityType as EntityType,
    entityId: r.entityId,
    operation: r.operation as Operation,
    deviceId: r.deviceId,
    payload: safeParse(r.payload),
    at: r.createdAt.toISOString(),
  }));
}

/** The newest sequence number, i.e. where a fresh client should start from. */
export async function head(): Promise<number> {
  const row = await db.raw.syncEvent.findFirst({
    where: { workspaceId: WORKSPACE_ID },
    orderBy: { seq: 'desc' },
    select: { seq: true },
  });
  return row?.seq ?? 0;
}

/**
 * Trims the log.
 *
 * The log is a catch-up buffer, not an archive — the entities themselves are
 * the durable record. A device that has been away longer than the retention
 * window does a full read instead, which is correct and rare.
 */
/**
 * Drops action rows written by an earlier build.
 *
 * They are not entities and replaying them resurrects finished work as live
 * cards. One cheap delete on boot, rather than defensive filtering on every
 * client forever.
 */
export async function dropLegacyActionRecords(): Promise<number> {
  try {
    const { count } = await db.raw.syncEvent.deleteMany({
      where: { workspaceId: WORKSPACE_ID, entityType: 'action' },
    });
    return count;
  } catch {
    return 0;
  }
}

export async function prune(keep = 5000): Promise<number> {
  const top = await head();
  if (top <= keep) return 0;
  const { count } = await db.raw.syncEvent.deleteMany({
    where: { workspaceId: WORKSPACE_ID, seq: { lte: top - keep } },
  });
  return count;
}

function safeParse(s: string): unknown {
  try { return JSON.parse(s); } catch { return null; }
}
