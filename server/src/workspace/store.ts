import { db } from '../db/client.js';
import { WORKSPACE_ID } from './identity.js';
import { record } from '../sync/log.js';

/**
 * The workspace: projects, tasks, notes and calendar events.
 *
 * This is the only module that writes those four entities. That is the point —
 * every write here appends a sync event, so "the phone did not see it" is not
 * a failure mode that can be introduced by adding a route. A caller that
 * reaches past this into Prisma silently breaks cross-device sync, and there
 * is no reason to.
 *
 * Conflicts: every entity carries a `version`. An update may pass the version
 * it read; if the row has moved on, the write is refused and the caller gets
 * both sides back to resolve rather than a silent overwrite. Callers that pass
 * no version — voice commands, where there is nothing to conflict with — write
 * unconditionally.
 */

export class Conflict extends Error {
  constructor(readonly current: unknown, readonly attempted: unknown) {
    super('This item was changed on another device.');
    this.name = 'Conflict';
  }
}

export interface Actor {
  deviceId?: string | null;
  deviceName?: string | null;
}

/* ─── SHAPES ──────────────────────────────────────────────────────── */

export interface ProjectDTO {
  id: string; name: string; description: string | null;
  instructions: string | null; rootPath: string | null;
  archived: boolean; version: number;
  createdAt: string; updatedAt: string;
}

export interface TaskDTO {
  id: string; title: string; description: string | null;
  projectId: string | null; projectName?: string | null;
  status: 'open' | 'done'; priority: 'low' | 'normal' | 'high';
  dueAt: string | null; subtasks: { id: string; title: string; done: boolean }[];
  version: number; createdAt: string; updatedAt: string;
}

export interface NoteDTO {
  id: string; title: string; content: string;
  projectId: string | null; projectName?: string | null;
  version: number; createdAt: string; updatedAt: string;
}

export interface EventDTO {
  id: string; title: string; notes: string | null;
  projectId: string | null;
  startsAt: string; endsAt: string | null; allDay: boolean;
  version: number; createdAt: string; updatedAt: string;
}

/* ─── MAPPERS ─────────────────────────────────────────────────────── */

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

function toProject(r: any): ProjectDTO {
  return {
    id: r.id, name: r.name, description: r.description ?? null,
    instructions: r.instructions ?? null, rootPath: r.rootPath ?? null,
    archived: Boolean(r.archivedAt), version: r.version ?? 1,
    createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
  };
}

function toTask(r: any): TaskDTO {
  let subtasks: TaskDTO['subtasks'] = [];
  if (r.subtasks) {
    try {
      const parsed = JSON.parse(r.subtasks);
      if (Array.isArray(parsed)) subtasks = parsed;
    } catch { /* a corrupt blob yields no subtasks, never a broken list */ }
  }
  return {
    id: r.id, title: r.title, description: r.description ?? null,
    projectId: r.projectId ?? null,
    status: r.status === 'done' ? 'done' : 'open',
    priority: (['low', 'normal', 'high'].includes(r.priority) ? r.priority : 'normal') as TaskDTO['priority'],
    dueAt: iso(r.dueAt), subtasks, version: r.version ?? 1,
    createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
  };
}

function toNote(r: any): NoteDTO {
  return {
    id: r.id, title: r.title, content: r.content,
    projectId: r.projectId ?? null, version: r.version ?? 1,
    createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
  };
}

function toEvent(r: any): EventDTO {
  return {
    id: r.id, title: r.title, notes: r.notes ?? null,
    projectId: r.projectId ?? null,
    startsAt: r.startsAt.toISOString(), endsAt: iso(r.endsAt),
    allDay: Boolean(r.allDay), version: r.version ?? 1,
    createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
  };
}

/* ─── PROJECTS ────────────────────────────────────────────────────── */

export const projects = {
  async list(includeArchived = false): Promise<ProjectDTO[]> {
    const rows = await db.raw.project.findMany({
      where: includeArchived ? {} : { archivedAt: null },
      orderBy: { updatedAt: 'desc' },
    });
    return rows.map(toProject);
  },

  async get(id: string): Promise<ProjectDTO | null> {
    const r = await db.raw.project.findUnique({ where: { id } });
    return r ? toProject(r) : null;
  },

  /**
   * Finds a project the user named in speech.
   *
   * Exact match first, then case-insensitive, then a contains match — "add it
   * to packcheck" should find "PackCheck India" without the user having to say
   * the whole name. Ambiguity is returned rather than guessed at: two matches
   * means the caller asks which.
   */
  async resolve(name: string): Promise<{ match: ProjectDTO | null; candidates: ProjectDTO[] }> {
    const all = await this.list();
    const needle = name.trim().toLowerCase();
    if (!needle) return { match: null, candidates: [] };

    const exact = all.filter((p) => p.name.toLowerCase() === needle);
    if (exact.length === 1) return { match: exact[0], candidates: exact };

    const partial = all.filter(
      (p) => p.name.toLowerCase().includes(needle) || needle.includes(p.name.toLowerCase())
    );
    if (partial.length === 1) return { match: partial[0], candidates: partial };
    return { match: null, candidates: partial };
  },

  async create(input: {
    name: string; description?: string; instructions?: string; rootPath?: string;
  }, actor: Actor = {}): Promise<ProjectDTO> {
    const row = await db.raw.project.create({
      data: {
        workspaceId: WORKSPACE_ID,
        name: input.name.trim(),
        description: input.description ?? null,
        instructions: input.instructions ?? null,
        rootPath: input.rootPath ?? null,
        createdByDevice: actor.deviceId ?? null,
        updatedByDevice: actor.deviceId ?? null,
      },
    });
    const dto = toProject(row);
    await record({ entityType: 'project', entityId: dto.id, operation: 'created', deviceId: actor.deviceId, payload: dto });
    return dto;
  },

  async update(id: string, patch: {
    name?: string; description?: string | null; instructions?: string | null;
    rootPath?: string | null; archived?: boolean; version?: number;
  }, actor: Actor = {}): Promise<ProjectDTO> {
    const current = await db.raw.project.findUnique({ where: { id } });
    if (!current) throw new Error('That project no longer exists.');
    if (patch.version !== undefined && patch.version !== (current.version ?? 1)) {
      throw new Conflict(toProject(current), patch);
    }

    const row = await db.raw.project.update({
      where: { id },
      data: {
        ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.instructions !== undefined ? { instructions: patch.instructions } : {}),
        ...(patch.rootPath !== undefined ? { rootPath: patch.rootPath } : {}),
        ...(patch.archived !== undefined ? { archivedAt: patch.archived ? new Date() : null } : {}),
        updatedByDevice: actor.deviceId ?? null,
        version: { increment: 1 },
      },
    });
    const dto = toProject(row);
    await record({ entityType: 'project', entityId: id, operation: 'updated', deviceId: actor.deviceId, payload: dto });
    return dto;
  },

  async remove(id: string, actor: Actor = {}): Promise<void> {
    await db.raw.project.delete({ where: { id } });
    /* Children are cascaded by the database for knowledge and memories, but
       tasks and notes hold a bare projectId by design — losing a project must
       not silently delete the user's notes. They become unfiled. */
    await db.raw.workspaceTask.updateMany({ where: { projectId: id }, data: { projectId: null } });
    await db.raw.note.updateMany({ where: { projectId: id }, data: { projectId: null } });
    await record({ entityType: 'project', entityId: id, operation: 'deleted', deviceId: actor.deviceId, payload: { id } });
  },

  /** Everything filed under a project — what the project page shows. */
  async contents(id: string) {
    const [tasksList, notesList, eventsList] = await Promise.all([
      tasks.list({ projectId: id }),
      notes.list({ projectId: id }),
      events.list({ projectId: id }),
    ]);
    return { tasks: tasksList, notes: notesList, events: eventsList };
  },
};

/* ─── TASKS ───────────────────────────────────────────────────────── */

export const tasks = {
  async list(filter: {
    projectId?: string; status?: 'open' | 'done'; dueBefore?: Date; limit?: number;
  } = {}): Promise<TaskDTO[]> {
    const rows = await db.raw.workspaceTask.findMany({
      where: {
        workspaceId: WORKSPACE_ID,
        ...(filter.projectId ? { projectId: filter.projectId } : {}),
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.dueBefore ? { dueAt: { lte: filter.dueBefore } } : {}),
      },
      orderBy: [{ status: 'asc' }, { dueAt: 'asc' }, { createdAt: 'desc' }],
      take: filter.limit ?? 300,
    });
    return rows.map(toTask);
  },

  async get(id: string): Promise<TaskDTO | null> {
    const r = await db.raw.workspaceTask.findUnique({ where: { id } });
    return r ? toTask(r) : null;
  },

  /** Best-effort match on title, newest first — for "mark that task done". */
  async resolve(title: string): Promise<{ match: TaskDTO | null; candidates: TaskDTO[] }> {
    const needle = title.trim().toLowerCase();
    if (!needle) return { match: null, candidates: [] };
    const all = await this.list({ limit: 300 });
    const hits = all.filter(
      (t) => t.title.toLowerCase() === needle || t.title.toLowerCase().includes(needle)
    );
    /* Open tasks win over completed ones: "mark the PackCheck task done"
       almost never means the one that is already done. */
    const open = hits.filter((t) => t.status === 'open');
    const pool = open.length ? open : hits;
    return { match: pool.length === 1 ? pool[0] : null, candidates: pool.slice(0, 8) };
  },

  async create(input: {
    title: string; description?: string; projectId?: string | null;
    dueAt?: Date | string | null; priority?: TaskDTO['priority'];
    subtasks?: { title: string }[];
  }, actor: Actor = {}): Promise<TaskDTO> {
    const row = await db.raw.workspaceTask.create({
      data: {
        workspaceId: WORKSPACE_ID,
        title: input.title.trim(),
        description: input.description ?? null,
        projectId: input.projectId ?? null,
        priority: input.priority ?? 'normal',
        dueAt: input.dueAt ? new Date(input.dueAt) : null,
        subtasks: input.subtasks?.length
          ? JSON.stringify(input.subtasks.map((s) => ({ id: crypto.randomUUID(), title: s.title, done: false })))
          : null,
        createdByDevice: actor.deviceId ?? null,
        updatedByDevice: actor.deviceId ?? null,
      },
    });
    const dto = toTask(row);
    await record({ entityType: 'task', entityId: dto.id, operation: 'created', deviceId: actor.deviceId, payload: dto });
    return dto;
  },

  async update(id: string, patch: {
    title?: string; description?: string | null; projectId?: string | null;
    status?: 'open' | 'done'; priority?: TaskDTO['priority'];
    dueAt?: Date | string | null;
    subtasks?: { id?: string; title: string; done?: boolean }[];
    addSubtask?: string;
    version?: number;
  }, actor: Actor = {}): Promise<TaskDTO> {
    const current = await db.raw.workspaceTask.findUnique({ where: { id } });
    if (!current) throw new Error('That task no longer exists.');
    if (patch.version !== undefined && patch.version !== (current.version ?? 1)) {
      throw new Conflict(toTask(current), patch);
    }

    let subtasks = patch.subtasks
      ? patch.subtasks.map((s) => ({ id: s.id ?? crypto.randomUUID(), title: s.title, done: Boolean(s.done) }))
      : undefined;

    if (patch.addSubtask) {
      const existing = toTask(current).subtasks;
      subtasks = [...existing, { id: crypto.randomUUID(), title: patch.addSubtask, done: false }];
    }

    const row = await db.raw.workspaceTask.update({
      where: { id },
      data: {
        ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
        ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
        ...(patch.dueAt !== undefined ? { dueAt: patch.dueAt ? new Date(patch.dueAt) : null } : {}),
        ...(subtasks !== undefined ? { subtasks: JSON.stringify(subtasks) } : {}),
        ...(patch.status !== undefined
          ? { status: patch.status, completedAt: patch.status === 'done' ? new Date() : null }
          : {}),
        updatedByDevice: actor.deviceId ?? null,
        version: { increment: 1 },
      },
    });
    const dto = toTask(row);
    await record({ entityType: 'task', entityId: id, operation: 'updated', deviceId: actor.deviceId, payload: dto });
    return dto;
  },

  async remove(id: string, actor: Actor = {}): Promise<void> {
    await db.raw.workspaceTask.delete({ where: { id } });
    await record({ entityType: 'task', entityId: id, operation: 'deleted', deviceId: actor.deviceId, payload: { id } });
  },

  /** Due today or earlier and still open — what "what's on today" means. */
  async today(): Promise<{ due: TaskDTO[]; overdue: TaskDTO[] }> {
    const endOfDay = new Date();
    endOfDay.setHours(23, 59, 59, 999);
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const open = await this.list({ status: 'open' });
    const due = open.filter((t) => t.dueAt && new Date(t.dueAt) >= startOfDay && new Date(t.dueAt) <= endOfDay);
    const overdue = open.filter((t) => t.dueAt && new Date(t.dueAt) < startOfDay);
    return { due, overdue };
  },
};

/* ─── NOTES ───────────────────────────────────────────────────────── */

export const notes = {
  async list(filter: { projectId?: string; limit?: number } = {}): Promise<NoteDTO[]> {
    const rows = await db.raw.note.findMany({
      where: { workspaceId: WORKSPACE_ID, ...(filter.projectId ? { projectId: filter.projectId } : {}) },
      orderBy: { updatedAt: 'desc' },
      take: filter.limit ?? 200,
    });
    return rows.map(toNote);
  },

  async get(id: string): Promise<NoteDTO | null> {
    const r = await db.raw.note.findUnique({ where: { id } });
    return r ? toNote(r) : null;
  },

  async search(query: string, limit = 20): Promise<NoteDTO[]> {
    const q = query.trim();
    if (!q) return [];
    const rows = await db.raw.note.findMany({
      where: {
        workspaceId: WORKSPACE_ID,
        OR: [{ title: { contains: q } }, { content: { contains: q } }],
      },
      orderBy: { updatedAt: 'desc' },
      take: limit,
    });
    return rows.map(toNote);
  },

  async create(input: {
    content: string; title?: string; projectId?: string | null;
  }, actor: Actor = {}): Promise<NoteDTO> {
    const row = await db.raw.note.create({
      data: {
        workspaceId: WORKSPACE_ID,
        title: (input.title ?? deriveTitle(input.content)).trim(),
        content: input.content,
        projectId: input.projectId ?? null,
        createdByDevice: actor.deviceId ?? null,
        updatedByDevice: actor.deviceId ?? null,
      },
    });
    const dto = toNote(row);
    await record({ entityType: 'note', entityId: dto.id, operation: 'created', deviceId: actor.deviceId, payload: dto });
    return dto;
  },

  async update(id: string, patch: {
    title?: string; content?: string; projectId?: string | null; version?: number;
  }, actor: Actor = {}): Promise<NoteDTO> {
    const current = await db.raw.note.findUnique({ where: { id } });
    if (!current) throw new Error('That note no longer exists.');
    if (patch.version !== undefined && patch.version !== (current.version ?? 1)) {
      throw new Conflict(toNote(current), patch);
    }
    const row = await db.raw.note.update({
      where: { id },
      data: {
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.content !== undefined ? { content: patch.content } : {}),
        ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
        updatedByDevice: actor.deviceId ?? null,
        version: { increment: 1 },
      },
    });
    const dto = toNote(row);
    await record({ entityType: 'note', entityId: id, operation: 'updated', deviceId: actor.deviceId, payload: dto });
    return dto;
  },

  async remove(id: string, actor: Actor = {}): Promise<void> {
    await db.raw.note.delete({ where: { id } });
    await record({ entityType: 'note', entityId: id, operation: 'deleted', deviceId: actor.deviceId, payload: { id } });
  },
};

/**
 * A note's title when the user did not give one.
 *
 * The first sentence, capped. "Save this as a note" while dictating a
 * paragraph should not produce a note called "Untitled" — the first line is
 * what the user would have called it anyway.
 */
function deriveTitle(content: string): string {
  const first = content.trim().split(/\n|(?<=[.!?])\s/)[0] ?? '';
  const t = first.trim().slice(0, 72);
  return t || 'Note';
}

/* ─── CALENDAR ────────────────────────────────────────────────────── */

export const events = {
  async list(filter: {
    projectId?: string; from?: Date; to?: Date; limit?: number;
  } = {}): Promise<EventDTO[]> {
    const rows = await db.raw.calendarEvent.findMany({
      where: {
        workspaceId: WORKSPACE_ID,
        ...(filter.projectId ? { projectId: filter.projectId } : {}),
        ...(filter.from || filter.to
          ? { startsAt: { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lte: filter.to } : {}) } }
          : {}),
      },
      orderBy: { startsAt: 'asc' },
      take: filter.limit ?? 300,
    });
    return rows.map(toEvent);
  },

  async create(input: {
    title: string; startsAt: Date | string; endsAt?: Date | string | null;
    notes?: string; projectId?: string | null; allDay?: boolean;
  }, actor: Actor = {}): Promise<EventDTO> {
    const row = await db.raw.calendarEvent.create({
      data: {
        workspaceId: WORKSPACE_ID,
        title: input.title.trim(),
        startsAt: new Date(input.startsAt),
        endsAt: input.endsAt ? new Date(input.endsAt) : null,
        notes: input.notes ?? null,
        projectId: input.projectId ?? null,
        allDay: Boolean(input.allDay),
        createdByDevice: actor.deviceId ?? null,
        updatedByDevice: actor.deviceId ?? null,
      },
    });
    const dto = toEvent(row);
    await record({ entityType: 'calendar', entityId: dto.id, operation: 'created', deviceId: actor.deviceId, payload: dto });
    return dto;
  },

  async update(id: string, patch: {
    title?: string; startsAt?: Date | string; endsAt?: Date | string | null;
    notes?: string | null; projectId?: string | null; allDay?: boolean; version?: number;
  }, actor: Actor = {}): Promise<EventDTO> {
    const current = await db.raw.calendarEvent.findUnique({ where: { id } });
    if (!current) throw new Error('That event no longer exists.');
    if (patch.version !== undefined && patch.version !== (current.version ?? 1)) {
      throw new Conflict(toEvent(current), patch);
    }
    const row = await db.raw.calendarEvent.update({
      where: { id },
      data: {
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.startsAt !== undefined ? { startsAt: new Date(patch.startsAt) } : {}),
        ...(patch.endsAt !== undefined ? { endsAt: patch.endsAt ? new Date(patch.endsAt) : null } : {}),
        ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
        ...(patch.allDay !== undefined ? { allDay: patch.allDay } : {}),
        updatedByDevice: actor.deviceId ?? null,
        version: { increment: 1 },
      },
    });
    const dto = toEvent(row);
    await record({ entityType: 'calendar', entityId: id, operation: 'updated', deviceId: actor.deviceId, payload: dto });
    return dto;
  },

  async remove(id: string, actor: Actor = {}): Promise<void> {
    await db.raw.calendarEvent.delete({ where: { id } });
    await record({ entityType: 'calendar', entityId: id, operation: 'deleted', deviceId: actor.deviceId, payload: { id } });
  },
};

/* ─── SNAPSHOT ────────────────────────────────────────────────────── */

/**
 * The whole workspace in one read.
 *
 * Used exactly twice: when a device pairs, and when one has been away longer
 * than the sync log retains. Ordinary catch-up is incremental — see sync/log.
 */
export async function snapshot() {
  const [projectList, taskList, noteList, eventList] = await Promise.all([
    projects.list(),
    tasks.list(),
    notes.list(),
    events.list(),
  ]);
  const { head } = await import('../sync/log.js');
  return {
    seq: await head(),
    projects: projectList,
    tasks: taskList,
    notes: noteList,
    events: eventList,
  };
}
