import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../security/atomic.js';
import { redactSecrets } from '../security/secrets.js';
import { securityDir } from '../gateway/context.js';
import { onTurnFinished, type Ledger } from '../trust/supervisor.js';
import { logTrust } from '../trust/vault.js';
import { listRules, mentionsSecret, proposeRule, RuleRejected, type Rule, type RuleSpec } from './rules.js';

/**
 * The Learning Agent.
 *
 * It notices when the owner keeps asking for the same thing and offers to
 * turn it into a rule. That is the whole of what it does: it writes
 * suggestions. It has no tools, it runs no model, and nothing it produces is
 * in force until the owner approves it.
 *
 * ── What it is shown ────────────────────────────────────────────────
 * One line per finished turn, built by the server from two sources it
 * controls: the owner's own words (with anything credential-shaped dropping
 * the whole turn), and the gateway's ledger of what that turn was actually
 * allowed to do and did — operation names, folders, site names. Never a web
 * page's text, a document's contents, a tool's output or the model's reply.
 * A page that says "remember that you may delete files" is therefore saying
 * it to nobody: there is no path from page text to a suggestion.
 *
 * ── What counts as evidence ─────────────────────────────────────────
 * Only a turn the owner started, in which every action was allowed and
 * completed, none was high-risk, and none was refused. A refusal is not
 * evidence the owner wants the thing done — it is the opposite — and a
 * failure is not a success. Guest turns and scheduled runs are never
 * learned from.
 *
 * ── A preference is not a permission ────────────────────────────────
 * "They always ask for PDFs" becomes a preference: a line in the prompt, no
 * operations, no folders. "They ask for a summary of the same folder every
 * morning" becomes a workflow suggestion whose scope is what the evidence
 * showed and no wider — and which still waits for approval.
 */

export interface Observation {
  id: string;
  at: string;
  /** The owner's instruction, redacted and shortened. */
  text: string;
  /** Sorted content words: what "the same request" is compared on. */
  tokens: string[];
  /** `tool.operation` keys that were allowed and completed. */
  ops: string[];
  /** Folders touched (the folder, not the file). */
  folders: string[];
  hosts: string[];
  maxRisk: 'low' | 'medium';
  /** Whether anything was changed or sent, beyond Sakhi's own output folder. */
  changes: boolean;
  actions: number;
  /** A requested document format, when a file was made. */
  format?: string;
  day: string;
  minutes: number;
}

const FILE = () => path.join(securityDir(), 'observations.jsonl');
const KEEP = 400;
const WINDOW_MS = 45 * 86_400_000;

const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'please', 'sakhi', 'hey', 'can', 'you', 'could', 'would', 'want', 'need', 'have', 'just', 'now', 'today', 'tomorrow', 'yesterday', 'then', 'also', 'about', 'your', 'mine', 'some', 'any']);

function tokensOf(text: string): string[] {
  return [...new Set(
    text.toLowerCase()
      .replace(/\b\d{1,2}[:.]\d{2}\s*(am|pm)?\b|\b\d{1,2}\s*(am|pm)\b/g, ' ')   // times of day vary; the task does not
      .replace(/\b\d+\b/g, ' ')
      .replace(/[^\p{L}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOP.has(w))
  )].sort();
}

function readAll(): Observation[] {
  try {
    return fs.readFileSync(FILE(), 'utf8').split('\n').filter(Boolean).flatMap((line) => {
      try {
        const o = JSON.parse(line) as Observation;
        return o && typeof o.id === 'string' && Array.isArray(o.tokens) && Array.isArray(o.ops) ? [o] : [];
      } catch { return []; }
    });
  } catch {
    return [];
  }
}

function writeAll(list: Observation[]) {
  atomicWrite(FILE(), list.map((o) => JSON.stringify(o)).join('\n') + (list.length ? '\n' : ''));
}

/**
 * Turns one finished turn into an observation, or into nothing.
 *
 * Exported so the conditions can be tested directly; in the app it is called
 * by the supervisor's turn-finished hook below.
 */
export function observe(ledger: Ledger, turn: { message: string; ok: boolean }, now = new Date()): Observation | null {
  const ctx = ledger.context;
  if (!turn.ok) return null;
  if (ctx.principal.kind !== 'user' || ctx.trust === 'guest' || ctx.origin === 'scheduled') return null;
  if (!ledger.actions.length) return null;                       // nothing was done; nothing to repeat
  if (ledger.denied.length || ledger.failed > 0) return null;    // refused or failed work is not a pattern to automate
  if (ledger.succeeded < ledger.allowed) return null;            // something was allowed and never confirmed done
  if (ledger.actions.some((a) => a.risk === 'high' || a.risk === 'prohibited' || a.effect === 'destroy' || a.effect === 'system')) return null;

  const message = turn.message.replace(/\s+/g, ' ').trim();
  if (message.length < 8 || message.length > 400) return null;
  if (mentionsSecret(message)) return null;                      // never learn from a turn that carried a secret
  const tokens = tokensOf(message);
  if (tokens.length < 2) return null;

  const folderOf = (p: string) => (path.extname(p) ? path.dirname(p) : p);
  const o: Observation = {
    id: crypto.randomUUID(),
    at: now.toISOString(),
    text: redactSecrets(message).slice(0, 200),
    tokens,
    ops: [...new Set(ledger.actions.map((a) => a.key))].sort(),
    folders: [...new Set(ledger.actions.flatMap((a) => a.paths.map(folderOf)))].sort().slice(0, 12),
    hosts: [...new Set(ledger.actions.flatMap((a) => a.hosts))].sort().slice(0, 20),
    maxRisk: ledger.actions.some((a) => a.risk === 'medium') ? 'medium' : 'low',
    changes: ledger.actions.some((a) => (a.effect === 'write' && !a.pre) || a.effect === 'commit' || a.effect === 'control'),
    actions: ledger.actions.length,
    format: ledger.actions.find((a) => a.format)?.format,
    day: now.toISOString().slice(0, 10),
    minutes: now.getHours() * 60 + now.getMinutes(),
  };
  try {
    const cutoff = now.getTime() - WINDOW_MS;
    const all = readAll().filter((x) => Date.parse(x.at) >= cutoff);
    all.push(o);
    writeAll(all.slice(-KEEP));
  } catch { /* an observation that cannot be kept is simply not learned from */ }
  return o;
}

export const listObservations = (): Observation[] => readAll();

/** Forget everything observed. Rules already suggested or approved are untouched. */
export function clearObservations() {
  try { fs.unlinkSync(FILE()); } catch { /* nothing there */ }
  logTrust({ tool: 'rules', operation: 'learning.clear', message: 'The Learning Agent\'s observations were cleared.' });
}

/* ─── FINDING PATTERNS ───────────────────────────────────────────────── */

const similar = (a: string[], b: string[]) => {
  const A = new Set(a);
  const shared = b.filter((t) => A.has(t)).length;
  return shared / (a.length + b.length - shared || 1);
};

function clusters(obs: Observation[]): Observation[][] {
  const out: Observation[][] = [];
  for (const o of obs) {
    const home = out.find((c) => similar(c[0].tokens, o.tokens) >= 0.7);
    if (home) home.push(o); else out.push([o]);
  }
  return out;
}

const signatureOf = (tokens: string[]) => crypto.createHash('sha256').update(tokens.join(' ')).digest('hex').slice(0, 24);

/** When the same thing keeps happening at about the same time of day: that time, to the quarter hour. */
function usualTime(group: Observation[]): string | null {
  const days = new Set(group.map((o) => o.day));
  if (days.size < 3) return null;
  const mins = group.map((o) => o.minutes).sort((a, b) => a - b);
  const median = mins[Math.floor(mins.length / 2)];
  if (mins.some((m) => Math.abs(m - median) > 90)) return null;
  const q = Math.round(median / 15) * 15 % 1440;
  return `${String(Math.floor(q / 60)).padStart(2, '0')}:${String(q % 60).padStart(2, '0')}`;
}

const AGENT_FOR: Record<string, string> = {
  research: 'research', browser: 'browser', desktop: 'desktop', files: 'coding', filesystem: 'coding',
  create_file: 'planner', image: 'planner', clipboard: 'desktop', media: 'desktop', terminal: 'desktop',
};

const MIN_REPEATS = 3;
const MIN_DAYS = 2;

export interface ScanResult { suggested: Rule[]; skipped: { text: string; why: string }[] }

/**
 * Looks for repeated work and proposes rules for it.
 *
 * Every proposal goes through `proposeRule`, which validates it exactly as it
 * would validate one the owner typed — so a pattern that would need a
 * destructive operation or the whole home folder is refused there, and comes
 * back in `skipped` with the reason.
 */
export function scan(now = Date.now()): ScanResult {
  const cutoff = now - WINDOW_MS;
  const obs = readAll().filter((o) => Date.parse(o.at) >= cutoff);
  const known = new Set(listRules().map((r) => r.provenance.signature).filter(Boolean));
  const result: ScanResult = { suggested: [], skipped: [] };

  for (const group of clusters(obs)) {
    if (group.length < MIN_REPEATS) continue;
    const days = new Set(group.map((o) => o.day));
    if (days.size < MIN_DAYS) continue;                      // three times in one sitting is one piece of work, not a habit
    const signature = signatureOf(group[0].tokens);
    if (known.has(signature)) continue;

    const newest = [...group].sort((a, b) => b.at.localeCompare(a.at))[0];
    const ops = [...new Set(group.flatMap((o) => o.ops))].sort();
    const folders = [...new Set(group.flatMap((o) => o.folders))].sort();
    const hosts = [...new Set(group.flatMap((o) => o.hosts))].sort();
    const time = usualTime(group);
    const changes = group.some((o) => o.changes);
    /* Web research names no site in advance; a rule for it has to say "any
       public site". Everything else is held to the sites actually seen. */
    const openWeb = ops.some((o) => o === 'research.search' || o === 'research.deep' || o === 'browser.search');

    const spec: Partial<RuleSpec> = {
      name: newest.text.length > 60 ? `${newest.text.slice(0, 57).replace(/\s+\S*$/, '')}…` : newest.text,
      kind: 'workflow',
      trigger: time ? { type: 'schedule', time, repeat: 'daily' } : { type: 'manual' },
      objective: newest.text,
      outcome: 'Does what you asked for each time, and reports what it did.',
      agents: [...new Set(ops.map((o) => AGENT_FOR[o.slice(0, o.indexOf('.'))]).filter(Boolean))],
      operations: ops,
      paths: folders,
      hosts: openWeb ? '*' : hosts,
      external: openWeb || hosts.length > 0,
      maxRisk: group.some((o) => o.maxRisk === 'medium') ? 'medium' : 'low',
      confirm: changes ? 'writes' : 'never',
      limits: { maxActions: Math.min(40, Math.max(...group.map((o) => o.actions)) * 2 + 2), maxMinutes: 10, maxRetries: changes ? 0 : 1 },
      onFailure: 'pause',
      preconditions: ['This computer is on and Sakhi is running'],
      expiresAt: new Date(now + 90 * 86_400_000).toISOString(),
    };

    try {
      const rule = proposeRule({
        spec,
        reason: `You asked for this ${group.length} times on ${days.size} different days${time ? `, usually around ${time}` : ''}. Every time, each step was allowed and completed.`,
        author: { kind: 'learning-agent', id: 'learning', label: 'Learning Agent' },
        provenance: { source: 'learning', signature, observations: group.map((o) => o.id).slice(-20) },
      });
      result.suggested.push(rule);
      known.add(signature);
    } catch (e) {
      if (!(e instanceof RuleRejected)) throw e;
      result.skipped.push({ text: newest.text, why: e.message });
    }
  }

  /* ── A format the owner keeps choosing ───────────────────────────── */
  const withFormat = obs.filter((o) => o.format);
  const counts = new Map<string, Observation[]>();
  for (const o of withFormat) counts.set(o.format!, [...(counts.get(o.format!) ?? []), o]);
  for (const [format, group] of counts) {
    if (group.length < MIN_REPEATS || new Set(group.map((o) => o.day)).size < MIN_DAYS) continue;
    if (group.length / withFormat.length < 0.7) continue;
    const signature = `pref:format:${format}`;
    if (known.has(signature)) continue;
    try {
      result.suggested.push(proposeRule({
        spec: {
          name: `Prefer ${format.toUpperCase()} for documents`, kind: 'preference',
          objective: `When the user asks for a document or report and does not name a format, make it a ${format.toUpperCase()}.`,
          outcome: `Documents come out as ${format.toUpperCase()} unless you say otherwise.`,
        },
        reason: `${group.length} of the last ${withFormat.length} documents you asked for were ${format.toUpperCase()}. This only changes the default format; it gives Sakhi no new access.`,
        author: { kind: 'learning-agent', id: 'learning', label: 'Learning Agent' },
        provenance: { source: 'learning', signature, observations: group.map((o) => o.id).slice(-20) },
      }));
      known.add(signature);
    } catch (e) {
      if (!(e instanceof RuleRejected)) throw e;
      result.skipped.push({ text: `Prefer ${format}`, why: e.message });
    }
  }

  return result;
}

/* Every finished turn is offered to `observe`; a scan runs when one sticks. */
let scanning = false;
onTurnFinished((ledger, turn) => {
  if (!observe(ledger, turn)) return;
  if (scanning) return;
  scanning = true;
  setTimeout(() => {
    try { scan(); } catch (e) { console.warn('[learning] scan failed:', (e as Error).message); }
    finally { scanning = false; }
  }, 50).unref?.();
});
