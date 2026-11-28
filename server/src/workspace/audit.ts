import { db } from '../db/client.js';
import { WORKSPACE_ID } from './identity.js';

/**
 * The action history.
 *
 * Sakhi can open applications, type, click and read the screen. A capability
 * like that without a record of its use is not something a person can
 * supervise, so every remote action, pairing and permission change lands here.
 *
 * Writes never throw. An audit entry that fails must not take down the action
 * it was describing — a missing line is a smaller problem than a crash, and
 * the failure is logged to the console either way.
 */

export interface AuditInput {
  deviceId?: string | null;
  deviceName?: string | null;
  kind?: 'action' | 'pairing' | 'permission' | 'sync' | 'device';
  summary: string;
  detail?: string;
}

export async function audit(input: AuditInput): Promise<void> {
  try {
    await db.raw.auditLog.create({
      data: {
        workspaceId: WORKSPACE_ID,
        deviceId: input.deviceId ?? null,
        deviceName: input.deviceName ?? null,
        kind: input.kind ?? 'action',
        summary: input.summary,
        detail: input.detail ?? null,
      },
    });
  } catch (e) {
    console.warn('[audit] could not write entry:', (e as Error).message);
  }
}

export async function readAudit(limit = 100, onlyDeviceId?: string) {
  try {
    const rows = await db.raw.auditLog.findMany({
      where: { workspaceId: WORKSPACE_ID, ...(onlyDeviceId ? { deviceId: onlyDeviceId } : {}) },
      orderBy: { createdAt: 'desc' },
      take: Math.min(limit, 500),
    });
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      summary: r.summary,
      detail: r.detail,
      deviceName: r.deviceName,
      at: r.createdAt.toISOString(),
    }));
  } catch {
    return [];
  }
}
