import { Router } from 'express';
import { db } from '../db/client.js';

/**
 * Real aggregates for the dashboard.
 *
 * Every tile on the home screen was rendering a literal — 24 projects, a 74%
 * Tuesday, a 41% donut, three named reminders — against a database that might
 * hold nothing at all. This is the source that replaces them.
 *
 * The rule this file follows: **report what the records say, or report
 * nothing.** Where the schema cannot answer a question, the field is `null`
 * and the UI empty-states it. Nothing here substitutes a zero for an unknown,
 * because a zero is a claim and an unknown is not.
 */

export const analytics = Router();

/** Midnight local time, `days` ago, so buckets line up with calendar days. */
function startOfDayBack(days: number): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - days);
  return d;
}

const dayKey = (d: Date) => {
  const c = new Date(d);
  c.setHours(0, 0, 0, 0);
  return c.toISOString().slice(0, 10);
};

export interface ProjectAnalytics {
  /** Whole-population counts. */
  projects: {
    total: number;
    active: number;
    archived: number;
    /**
     * Net change against the equivalent window immediately before this one.
     * `null` when there is no prior window to compare against — a first-month
     * user is not "up zero", they are uncomparable, and rendering +0 would be
     * an invented claim.
     */
    delta: number | null;
    /** No status enum exists on Project, so this cannot be derived at all. */
    pending: null;
  };
  tasks: {
    total: number;
    completed: number;
    running: number;
    pending: number;
    failed: number;
    /** Completed as a share of all tasks, or null when there are none. */
    completionRate: number | null;
  };
  /** One bucket per day, oldest first, always `days` long. */
  activity: { date: string; created: number; completed: number }[];
  /** The busiest day in the window, so the chart can mark it honestly. */
  peak: { date: string; total: number } | null;
  /** Tasks with a due date ahead of now, soonest first. */
  upcoming: { id: string; title: string; dueAt: string; status: string }[];
  /** Projects by recency. Projects carry no due date, so none is reported. */
  recentProjects: { id: string; name: string; updatedAt: string }[];
}

analytics.get('/analytics/projects', async (req, res) => {
  const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 90);

  const windowStart = startOfDayBack(days - 1);
  const priorStart = startOfDayBack(days * 2 - 1);

  try {
    const [projects, tasks] = await Promise.all([
      db.raw.project.findMany({
        select: { id: true, name: true, createdAt: true, updatedAt: true, archivedAt: true },
      }),
      db.raw.task.findMany({
        select: { id: true, title: true, status: true, dueAt: true, createdAt: true, updatedAt: true },
      }),
    ]);

    const archived = projects.filter((p) => p.archivedAt !== null).length;

    /* Two equal windows, back to back. Without a prior window there is no
       comparison to report, so the delta stays null rather than becoming 0. */
    const thisWindow = projects.filter((p) => p.createdAt >= windowStart).length;
    const priorWindow = projects.filter(
      (p) => p.createdAt >= priorStart && p.createdAt < windowStart,
    ).length;
    const hasPrior = projects.some((p) => p.createdAt < windowStart);

    const byStatus = (s: string) => tasks.filter((t) => t.status === s).length;
    const completed = byStatus('completed');

    /* Pre-seed every bucket so a quiet day reads as a real zero rather than a
       gap the chart has to guess at. */
    const buckets = new Map<string, { date: string; created: number; completed: number }>();
    for (let i = days - 1; i >= 0; i--) {
      const key = dayKey(startOfDayBack(i));
      buckets.set(key, { date: key, created: 0, completed: 0 });
    }

    for (const t of tasks) {
      const created = buckets.get(dayKey(t.createdAt));
      if (created && t.createdAt >= windowStart) created.created++;

      /* `updatedAt` is when a completed task last changed, which is the best
         available proxy for when it was finished — there is no completedAt. */
      if (t.status === 'completed' && t.updatedAt >= windowStart) {
        const done = buckets.get(dayKey(t.updatedAt));
        if (done) done.completed++;
      }
    }

    const activity = [...buckets.values()];
    const busiest = activity.reduce<{ date: string; total: number } | null>((best, d) => {
      const total = d.created + d.completed;
      if (total === 0) return best;
      return !best || total > best.total ? { date: d.date, total } : best;
    }, null);

    const now = new Date();
    const upcoming = tasks
      .filter((t) => t.dueAt !== null && t.dueAt > now && t.status !== 'completed')
      .sort((a, b) => a.dueAt!.getTime() - b.dueAt!.getTime())
      .slice(0, 6)
      .map((t) => ({
        id: t.id,
        title: t.title,
        dueAt: t.dueAt!.toISOString(),
        status: t.status,
      }));

    const payload: ProjectAnalytics = {
      projects: {
        total: projects.length,
        active: projects.length - archived,
        archived,
        delta: hasPrior ? thisWindow - priorWindow : null,
        pending: null,
      },
      tasks: {
        total: tasks.length,
        completed,
        running: byStatus('running'),
        pending: byStatus('pending'),
        failed: byStatus('failed'),
        completionRate: tasks.length ? completed / tasks.length : null,
      },
      activity,
      peak: busiest,
      upcoming,
      recentProjects: projects
        .filter((p) => p.archivedAt === null)
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
        .slice(0, 5)
        .map((p) => ({ id: p.id, name: p.name, updatedAt: p.updatedAt.toISOString() })),
    };

    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});
