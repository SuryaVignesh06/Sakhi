import { readFile } from 'node:fs/promises';
import { atomicWrite } from '../security/atomic.js';
import os from 'node:os';
import path from 'node:path';
import type { Repeat } from './when.js';

/**
 * Scheduled jobs: things the user asked Sakhi to do at a later time, whether
 * or not they are at the computer when it comes.
 *
 * Kept in a small JSON file beside the voice models rather than in the
 * database: a job list is a few dozen rows, it has to survive a schema
 * change, and it must be readable by hand when something did not run.
 */

export type JobStatus =
  | 'scheduled'  // waiting for its time
  | 'running'
  | 'done'       // the agent says it finished
  | 'failed'     // it ran and did not finish, or could not run
  | 'needs_you'  // stopped on a question or an action only the user may approve
  | 'missed'     // the computer was off or Sakhi closed for too long past its time
  | 'cancelled';

export interface Job {
  id: string;
  kind: 'task' | 'remind';
  title: string;
  instruction: string;
  runAt: string;
  repeat: Repeat;
  status: JobStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  /** What the agent reported, or why it could not run. */
  result?: string;
  /** Where the run's full transcript lives, so it can be opened from chat history. */
  conversationId?: string;
  /** The calendar entry that shows this job, when there is one. */
  eventId?: string;
  /** False until a client has been told how it went. */
  seen: boolean;
  /**
   * The approved rule this run is bound to, and the version it was put on the
   * clock under. A run whose rule has since moved on does not start.
   */
  ruleId?: string;
  ruleVersion?: number;
  /**
   * What the security gateway recorded for the run. `status` is read from
   * this as well as from the agent's words: a run that says "done" while
   * every action failed is not done.
   */
  evidence?: { allowed: number; succeeded: number; failed: number; denied: number; effects: number };
  /** What a stopped run is waiting for the owner to decide. */
  waiting?: { operation: string; reason: string };
  /** How many times this run has been retried. */
  attempt?: number;
}

const DIR = process.platform === 'win32'
  ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Sakhi')
  : path.join(os.homedir(), '.sakhi');
const FILE = process.env.SAKHI_JOBS_FILE ?? path.join(DIR, 'scheduled-jobs.json');

let cache: Job[] | null = null;
/* Writes are chained so two quick updates can never interleave on disk. */
let writing: Promise<void> = Promise.resolve();

async function load(): Promise<Job[]> {
  if (cache) return cache;
  try {
    const parsed = JSON.parse(await readFile(FILE, 'utf8'));
    if (!Array.isArray(parsed) || parsed.some(j => !j || typeof j.id !== 'string' || typeof j.instruction !== 'string' || !Number.isFinite(Date.parse(j.runAt)))) throw new Error('Invalid job state');
    cache = parsed;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Scheduled job storage is unreadable; scheduler is disabled until restored.');
    cache = [];
  }
  return cache;
}

function mutate<T>(change: (all: Job[]) => T): Promise<T> {
  const operation = writing.then(async () => {
    const next = (await load()).map(j => ({ ...j }));
    const result = change(next);
    atomicWrite(FILE, JSON.stringify(next, null, 2));
    cache = next;
    return result;
  });
  writing = operation.then(() => {}, () => {});
  return operation;
}

export const jobs = {
  async list(): Promise<Job[]> {
    return (await load()).map(j => ({ ...j })).sort((a, b) => a.runAt.localeCompare(b.runAt));
  },

  async get(id: string): Promise<Job | undefined> {
    const job = (await load()).find(j => j.id === id);
    return job ? { ...job } : undefined;
  },

  async add(input: Pick<Job, 'kind' | 'title' | 'instruction' | 'runAt' | 'repeat'> & Partial<Pick<Job, 'eventId' | 'ruleId' | 'ruleVersion' | 'attempt'>>): Promise<Job> {
    return mutate(all => {
    const job: Job = {
      id: crypto.randomUUID(),
      status: 'scheduled',
      createdAt: new Date().toISOString(),
      seen: true,
      ...input,
    };
    all.push(job);
    return { ...job };
    });
  },

  async update(id: string, patch: Partial<Job>): Promise<Job | undefined> {
    return mutate(all => {
    const job = all.find((j) => j.id === id);
    if (!job) return undefined;
    Object.assign(job, patch);
    return { ...job };
    });
  },

  /**
   * Takes a waiting, due job for running — or returns nothing.
   *
   * Checked and marked in one step, on the same queue every write goes
   * through, so a job is started once however many callers reach for it: a
   * job that was cancelled, is not due yet, or was already taken is left
   * alone.
   */
  async claim(id: string, now = Date.now()): Promise<Job | undefined> {
    return mutate(all => {
      const job = all.find((j) => j.id === id);
      if (!job || job.status !== 'scheduled' || new Date(job.runAt).getTime() > now + 1000) return undefined;
      job.status = 'running';
      job.startedAt = new Date(now).toISOString();
      return { ...job };
    });
  },

  /** Finished jobs older than a month are dropped so the file stays small. */
  async prune(): Promise<void> {
    await mutate(all => {
    const cutoff = Date.now() - 30 * 86_400_000;
    const keep = all.filter((j) => j.status === 'scheduled' || j.status === 'running' || !j.seen ||
      new Date(j.finishedAt ?? j.runAt).getTime() > cutoff);
    if (keep.length !== all.length) {
      all.splice(0, all.length, ...keep);
    }
    });
  },

  /** For tests: forget the in-memory copy. */
  _reset() { cache = null; },
};
