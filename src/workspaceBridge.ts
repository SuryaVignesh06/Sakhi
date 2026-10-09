import { useSyncExternalStore } from 'react';
import { connect, type CalEvent, type Task } from './connect/api';
import type { WorkspaceApi } from './connect/useWorkspace';
import type { CalItem, Kind, Priority, Status } from './CalendarView';
import type { TaskItem } from './taskTypes';

/**
 * The Calendar and the Planner, backed by the shared workspace.
 *
 * Tasks and events live on the server (WorkspaceTask / CalendarEvent) — the
 * same rows the phone, the chat ("remind me tomorrow at 5") and the scheduler
 * read. So a task added in the Planner at 3pm on Friday is on the Calendar at
 * 3pm on Friday, and on the phone's calendar a second later.
 *
 * The server keeps what every client understands (title, when, done, notes,
 * subtasks). The desktop views have richer vocabulary — a colour category, an
 * "Urgent" priority, a Meeting vs an Event, a duration for a task — which is
 * kept here, per record, in local storage. Losing it loses decoration, never
 * the task.
 */

/* ─── local extras ─────────────────────────────────────────────────── */

type CalExtras = Partial<Pick<CalItem, 'kind' | 'category' | 'priority' | 'status' | 'duration' | 'allDay' | 'location'>>;
type PlanExtras = Partial<Pick<TaskItem, 'status' | 'priority' | 'category' | 'project' | 'estimatedTime' | 'notes' | 'dependencies'>>;
interface Extras { cal?: CalExtras; plan?: PlanExtras }

const META_KEY = 'sakhi.workspace.meta.v1';
let meta: Record<string, Extras> = (() => {
  try { return JSON.parse(localStorage.getItem(META_KEY) ?? '{}') ?? {}; } catch { return {}; }
})();
const listeners = new Set<() => void>();

function setExtras(key: string, part: Extras) {
  const cur = meta[key] ?? {};
  meta = {
    ...meta,
    [key]: {
      cal: part.cal ? { ...cur.cal, ...part.cal } : cur.cal,
      plan: part.plan ? { ...cur.plan, ...part.plan } : cur.plan,
    },
  };
  try { localStorage.setItem(META_KEY, JSON.stringify(meta)); } catch { /* decoration only */ }
  listeners.forEach((l) => l());
}

export function useWorkspaceMeta(): Record<string, Extras> {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => listeners.delete(l); },
    () => meta,
  );
}

/* ─── dates ────────────────────────────────────────────────────────── */

const pad = (n: number) => String(n).padStart(2, '0');
const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const minutesOf = (d: Date) => d.getHours() * 60 + d.getMinutes();
function at(date: string, minutes: number): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d, Math.floor(minutes / 60), minutes % 60);
}

const TASK_KINDS: Kind[] = ['Task', 'Deadline', 'Reminder'];
const isTaskKind = (k: Kind) => TASK_KINDS.includes(k);

/* ─── calendar ─────────────────────────────────────────────────────── */

function serverPriority(p: Priority | TaskItem['priority']): Task['priority'] {
  return p === 'Urgent' || p === 'Critical' || p === 'High' ? 'high' : p === 'Low' || p === 'None' ? 'low' : 'normal';
}

export function taskToCal(t: Task, extras: Extras = {}): CalItem | null {
  if (!t.dueAt) return null;
  const due = new Date(t.dueAt);
  const x = extras.cal ?? {};
  return {
    id: `task:${t.id}`,
    title: t.title,
    date: isoDay(due),
    start: x.allDay ? 0 : minutesOf(due),
    duration: x.duration ?? 60,
    allDay: x.allDay ?? false,
    kind: x.kind && isTaskKind(x.kind) ? x.kind : 'Task',
    category: x.category ?? 'personal',
    priority: x.priority ?? (t.priority === 'high' ? 'High' : t.priority === 'low' ? 'Low' : 'Medium'),
    status: t.status === 'done' ? 'Completed' : (x.status && x.status !== 'Completed' ? x.status : 'Upcoming'),
    location: x.location,
    notes: t.description ?? undefined,
    subtasks: t.subtasks.map((s) => ({ id: s.id, title: s.title, done: s.done })),
  };
}

export function eventToCal(e: CalEvent, extras: Extras = {}): CalItem {
  const start = new Date(e.startsAt);
  const end = e.endsAt ? new Date(e.endsAt) : null;
  const x = extras.cal ?? {};
  return {
    id: `event:${e.id}`,
    title: e.title,
    date: isoDay(start),
    start: e.allDay ? 0 : minutesOf(start),
    duration: end ? Math.max(15, Math.round((end.getTime() - start.getTime()) / 60_000)) : (x.duration ?? 60),
    allDay: e.allDay,
    kind: x.kind && !isTaskKind(x.kind) ? x.kind : 'Event',
    category: x.category ?? 'meetings',
    priority: x.priority ?? 'Medium',
    status: (x.status as Status | undefined) ?? 'Upcoming',
    location: x.location,
    notes: e.notes ?? undefined,
    subtasks: [],
  };
}

export function calItemsFromWorkspace(ws: WorkspaceApi | null, m: Record<string, Extras>): CalItem[] {
  if (!ws) return [];
  const out: CalItem[] = [];
  for (const t of ws.tasks) {
    const it = taskToCal(t, m[`task:${t.id}`]);
    if (it) out.push(it);
  }
  for (const e of ws.events) out.push(eventToCal(e, m[`event:${e.id}`]));
  return out;
}

/** Creates or updates the server record behind a calendar item. */
export async function saveCalItem(ws: WorkspaceApi | null, item: CalItem): Promise<string> {
  let [type, sid] = item.id.includes(':') ? item.id.split(':') as [string, string] : [null, null] as [null, null];
  const wantTask = isTaskKind(item.kind);

  /* A Task turned into a Meeting (or back) changes which table it lives in. */
  if (type && (type === 'task') !== wantTask) {
    await removeCalItem(ws, item);
    type = null; sid = null;
  }

  const when = at(item.date, item.allDay ? 9 * 60 : item.start);
  let key: string;
  if (wantTask) {
    const body = {
      title: item.title,
      description: item.notes ?? null,
      dueAt: when.toISOString(),
      priority: serverPriority(item.priority),
      status: item.status === 'Completed' ? 'done' as const : 'open' as const,
      subtasks: item.subtasks.map((s) => ({ id: s.id, title: s.title, done: s.done })),
    };
    let { task } = sid ? await connect.updateTask(sid, body) : await connect.createTask(body);
    /* Create does not take a status; a task made already-done needs a second write. */
    if (!sid && body.status === 'done') ({ task } = await connect.updateTask(task.id, { status: 'done' }));
    ws?.apply({ entityType: 'task', entityId: task.id, operation: sid ? 'updated' : 'created', payload: task });
    key = `task:${task.id}`;
  } else {
    const end = new Date(when.getTime() + Math.max(15, item.duration) * 60_000);
    const body = {
      title: item.title,
      startsAt: (item.allDay ? at(item.date, 0) : when).toISOString(),
      endsAt: item.allDay ? null : end.toISOString(),
      allDay: item.allDay,
      notes: item.notes ?? null,
    };
    const { event } = sid ? await connect.updateEvent(sid, body) : await connect.createEvent(body);
    ws?.apply({ entityType: 'calendar', entityId: event.id, operation: sid ? 'updated' : 'created', payload: event });
    key = `event:${event.id}`;
  }
  setExtras(key, {
    cal: {
      kind: item.kind, category: item.category, priority: item.priority, status: item.status,
      duration: item.duration, allDay: item.allDay, location: item.location,
    },
  });
  return key;
}

export async function removeCalItem(ws: WorkspaceApi | null, item: Pick<CalItem, 'id'>): Promise<void> {
  const [type, sid] = item.id.split(':');
  if (!sid) return;
  if (type === 'task') {
    await connect.deleteTask(sid);
    ws?.apply({ entityType: 'task', entityId: sid, operation: 'deleted', payload: { id: sid } });
  } else if (type === 'event') {
    await connect.deleteEvent(sid);
    ws?.apply({ entityType: 'calendar', entityId: sid, operation: 'deleted', payload: { id: sid } });
  }
}

/**
 * Moves a calendar kept only in this browser (before the calendar was shared)
 * onto the workspace, once. The old demo seed (ids s1…s10) is left behind —
 * it was never the user's.
 */
export async function migrateLocalCalendar(ws: WorkspaceApi | null): Promise<void> {
  const FLAG = 'sakhi.calendar.migrated.v1';
  try {
    if (!ws?.ready || localStorage.getItem(FLAG)) return;
    localStorage.setItem(FLAG, '1');
    const raw = localStorage.getItem('sakhi.calendar.v2');
    const list = raw ? (JSON.parse(raw) as CalItem[]) : [];
    for (const it of list) {
      if (!it?.id || /^s\d+$/.test(it.id) || !it.title?.trim()) continue;
      await saveCalItem(ws, { ...it, id: `local-${it.id}`, subtasks: it.subtasks ?? [] }).catch(() => {});
    }
  } catch { /* nothing to move */ }
}

/* ─── planner ──────────────────────────────────────────────────────── */

export function plannerTasksFromWorkspace(ws: WorkspaceApi | null, m: Record<string, Extras>): TaskItem[] {
  if (!ws) return [];
  return ws.tasks.map((t) => {
    const x = m[`task:${t.id}`]?.plan ?? {};
    return {
      id: t.id,
      title: t.title,
      description: t.description ?? '',
      status: t.status === 'done' ? 'Completed' : (x.status && x.status !== 'Completed' ? x.status : 'Not Started'),
      priority: x.priority ?? (t.priority === 'high' ? 'High' : t.priority === 'low' ? 'Low' : 'Medium'),
      category: x.category ?? 'Personal',
      project: x.project ?? 'Sakhi',
      dueDate: t.dueAt ?? t.createdAt,
      estimatedTime: x.estimatedTime ?? '1h',
      subtasks: t.subtasks.map((s) => ({ id: s.id, title: s.title, completed: s.done })),
      dependencies: x.dependencies ?? [],
      notes: x.notes ?? '',
    };
  });
}

export async function addPlannerTask(ws: WorkspaceApi | null, title: string, dueISO?: string): Promise<void> {
  const { task } = await connect.createTask({
    title,
    /* A slot click supplies the exact time. Otherwise later today, so the
       task lands on the grid rather than in an unscheduled pile. */
    dueAt: dueISO ?? new Date(Date.now() + 3 * 3600_000).toISOString(),
  });
  ws?.apply({ entityType: 'task', entityId: task.id, operation: 'created', payload: task });
}

export async function editPlannerTask(ws: WorkspaceApi | null, id: string, patch: Partial<TaskItem>): Promise<void> {
  const body: Partial<Task> & { subtasks?: Task['subtasks'] } = {};
  if (patch.title !== undefined) body.title = patch.title;
  if (patch.description !== undefined) body.description = patch.description;
  if (patch.dueDate !== undefined) body.dueAt = patch.dueDate;
  if (patch.status !== undefined) body.status = patch.status === 'Completed' ? 'done' : 'open';
  if (patch.priority !== undefined) body.priority = serverPriority(patch.priority);
  if (patch.subtasks !== undefined) body.subtasks = patch.subtasks.map((s) => ({ id: s.id, title: s.title, done: s.completed }));

  const plan: PlanExtras = {};
  for (const k of ['status', 'priority', 'category', 'project', 'estimatedTime', 'notes', 'dependencies'] as const) {
    if (patch[k] !== undefined) (plan as Record<string, unknown>)[k] = patch[k];
  }
  if (Object.keys(plan).length) setExtras(`task:${id}`, { plan });

  if (Object.keys(body).length) {
    const { task } = await connect.updateTask(id, body);
    ws?.apply({ entityType: 'task', entityId: task.id, operation: 'updated', payload: task });
  }
}
