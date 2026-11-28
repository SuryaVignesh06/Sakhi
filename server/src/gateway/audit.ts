import fs from 'node:fs';
import path from 'node:path';
import { securityDir } from './context.js';
import { sha256 } from './redact.js';
import { redactSecrets } from '../security/secrets.js';
import type { AuditRecord } from './types.js';

/**
 * The security log: everything an agent tried, whether or not it was allowed.
 *
 * ── Where it lives ──────────────────────────────────────────────────
 * One append-only file per month, on this computer, in the gateway's own
 * folder. It is never synced to a paired phone, never mirrored into the
 * Obsidian vault, never sent to a model and never part of telemetry; the only
 * way to read it is the loopback-only API the desktop app uses.
 *
 * ── What it holds ───────────────────────────────────────────────────
 * Records are written as things happen and never rewritten: the decision is
 * one line, the approval another, the outcome a third, all sharing a request
 * id. A tool that crashes after being allowed therefore cannot take its
 * "allowed" line with it, and a denial stays on the page whatever the agent
 * does next. Arguments are stored redacted (see redact.ts): targets, not
 * contents.
 *
 * ── What the hash chain is and is not ──────────────────────────────
 * Each record carries the hash of the one before it, so an edit or a deleted
 * line in the middle of the file is detectable by `verifyChain`. That is
 * tamper-EVIDENCE against casual editing. It is not protection against
 * someone with the user's own access to this machine, who can rewrite the
 * whole file and recompute every hash.
 */

const GENESIS = '0'.repeat(64);
const MEMORY_LIMIT = 5000;

let loadedFrom = '';
let records: AuditRecord[] = [];
let lastHash = GENESIS;
let seq = 0;
/** Set when the last write to disk failed; surfaced in the gateway status. */
let storageError: string | null = null;

const monthFile = (d = new Date()) =>
  path.join(securityDir(), `audit-${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}.jsonl`);

function hashOf(r: Omit<AuditRecord, 'hash'>): string {
  return sha256(JSON.stringify(r));
}

function readFile(file: string): AuditRecord[] {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((line) => {
      try { return [JSON.parse(line) as AuditRecord]; } catch { return []; }
    });
  } catch {
    return [];
  }
}

function load() {
  const dir = securityDir();
  if (loadedFrom === dir) return;
  loadedFrom = dir;
  records = [];
  lastHash = GENESIS;
  seq = 0;
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^audit-\d{4}-\d{2}\.jsonl$/.test(f)).sort();
  } catch { /* nothing written yet */ }
  /* The chain runs across month files, so the tail of the newest file is
     where the next record links in. Only the recent months are kept in
     memory for the Logs page; older files stay on disk untouched. */
  for (const f of files.slice(-3)) records.push(...readFile(path.join(dir, f)));
  if (records.length > MEMORY_LIMIT) records = records.slice(-MEMORY_LIMIT);
  const last = records[records.length - 1];
  if (last) { lastHash = last.hash; seq = last.seq; }
}

export type AuditInput = Omit<AuditRecord, 'seq' | 'id' | 'at' | 'prevHash' | 'hash'>;

/**
 * Appends one record. Returns false when it could not be written to disk.
 *
 * The write is synchronous on purpose: the record of a decision has to be on
 * disk before the action it authorises starts, or a crash in between leaves
 * something done that the log never heard of.
 */
export function appendAudit(input: AuditInput): { record: AuditRecord; persisted: boolean } {
  load();
  const body: Omit<AuditRecord, 'hash'> = {
    ...JSON.parse(JSON.stringify(input, (_key, value) => typeof value === 'string' ? redactSecrets(value) : value)),
    seq: seq + 1,
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    prevHash: lastHash,
  };
  const record: AuditRecord = { ...body, hash: hashOf(body) };

  let persisted = true;
  try {
    const file = monthFile();
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const fd = fs.openSync(file, 'a', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(record) + '\n'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    seq = record.seq;
    lastHash = record.hash;
    records.push(record);
    if (records.length > MEMORY_LIMIT) records.shift();
    storageError = null;
  } catch (e) {
    persisted = false;
    storageError = (e as Error).message;
    console.error('[gateway] audit log could not be written:', storageError);
  }
  return { record, persisted };
}

export interface AuditQuery {
  q?: string;
  /** 'allowed' | 'denied' | 'approval' | 'failed' */
  outcome?: string;
  /** 'security': decisions, approvals, executions, trust and monitoring. 'activity': app lifecycle diagnostics only. */
  category?: string;
  risk?: string;
  agent?: string;
  tool?: string;
  principal?: string;
  /** Who decided or what came of it: AUTO_APPROVED, USER_APPROVED, ALLOWED_BY_RULE, POLICY_DENIED, USER_DENIED, EXPIRED, AWAITING_USER — or EXECUTED, VERIFIED, EXECUTION_FAILED. */
  source?: string;
  /** The application acted in, as recorded (e.g. "Code", "Antigravity"). */
  app?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}

/** One request, folded from its records: what was asked, decided, and what happened. */
export interface AuditEntry {
  requestId: string;
  at: string;
  lastAt: string;
  principal: AuditRecord['principal'];
  agent: string | null;
  origin: string;
  surface: string;
  tool: string;
  operation: string;
  resources: string[];
  args: Record<string, string>;
  risk: string;
  effect: string;
  decision: string | null;
  reasonCode: string | null;
  message: string;
  ruleId: string | null;
  policyVersion: number;
  approval: string;
  state: string;
  durationMs?: number;
  errorCategory?: string;
  conversationId?: string;
  /** 0–100, and its band: LOW < 30 ≤ MEDIUM < 60 ≤ HIGH < 90 ≤ CRITICAL. */
  riskScore?: number;
  riskLevel?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  /** Where data would go: "none", "local", or "external: host" with secret/personal marks. */
  exposure?: string;
  app?: string;
  /** Who made the decision. */
  decidedBy?: 'AUTO_APPROVED' | 'USER_APPROVED' | 'ALLOWED_BY_RULE' | 'POLICY_DENIED' | 'USER_DENIED' | 'EXPIRED' | 'AWAITING_USER' | 'CANCELLED';
  /** What came of it, once it ran. */
  result?: 'EXECUTED' | 'VERIFIED' | 'EXECUTION_FAILED' | 'CANCELLED';
  /** How a person approved it: desktop, desktop+pin, phone, phone+pin, voice. */
  approvedBy?: string;
  /** Every step, oldest first. */
  timeline: { at: string; state: string; message: string; approval: string; decision: string | null; reasonCode: string | null }[];
}

export const levelOfScore = (n: number): NonNullable<AuditEntry['riskLevel']> =>
  n >= 90 ? 'CRITICAL' : n >= 60 ? 'HIGH' : n >= 30 ? 'MEDIUM' : 'LOW';

/** Reads one record's decision source into the request's decider and result. */
function attribute(e: AuditEntry, r: AuditRecord) {
  if (typeof r.riskScore === 'number') { e.riskScore = Math.max(e.riskScore ?? 0, r.riskScore); e.riskLevel = levelOfScore(e.riskScore); }
  if (r.exposure && (!e.exposure || e.exposure === 'none')) e.exposure = r.exposure;
  if (r.app && !e.app) e.app = r.app;
  if (r.approvedBy) e.approvedBy = r.approvedBy;
  switch (r.decisionSource) {
    case 'AUTO_APPROVED': case 'USER_APPROVED': case 'ALLOWED_BY_RULE': case 'AWAITING_USER':
      e.decidedBy = r.decisionSource; break;
    case 'DENIED':
      e.decidedBy = r.state === 'EXPIRED' || r.approval === 'expired' ? 'EXPIRED'
        : r.state === 'CANCELLED' || r.approval === 'cancelled' ? 'CANCELLED'
        : r.approval === 'denied' ? 'USER_DENIED' : 'POLICY_DENIED'; break;
    case 'CANCELLED':
      if (e.decidedBy === 'AWAITING_USER' || !e.decidedBy) e.decidedBy = 'CANCELLED';
      else e.result = 'CANCELLED';
      break;
    case 'EXECUTED': if (e.result !== 'VERIFIED') e.result = 'EXECUTED'; break;
    case 'VERIFIED': e.result = 'VERIFIED'; break;
    case 'EXECUTION_FAILED': e.result = 'EXECUTION_FAILED'; break;
    default: break;
  }
}

function fold(list: AuditRecord[]): AuditEntry[] {
  const byRequest = new Map<string, AuditEntry>();
  for (const r of list) {
    const step = { at: r.at, state: r.state, message: r.message, approval: r.approval, decision: r.decision, reasonCode: r.reasonCode };
    const e = byRequest.get(r.requestId);
    if (!e) {
      byRequest.set(r.requestId, {
        requestId: r.requestId, at: r.at, lastAt: r.at, principal: r.principal, agent: r.agent,
        origin: r.origin, surface: r.surface, tool: r.tool, operation: r.operation,
        resources: r.resources, args: r.args, risk: r.risk, effect: r.effect,
        decision: r.decision, reasonCode: r.reasonCode, message: r.message, ruleId: r.ruleId,
        policyVersion: r.policyVersion, approval: r.approval, state: r.state,
        durationMs: r.durationMs, errorCategory: r.errorCategory, conversationId: r.conversationId,
        timeline: [step],
      });
      attribute(byRequest.get(r.requestId)!, r);
      continue;
    }
    attribute(e, r);
    e.timeline.push(step);
    e.lastAt = r.at;
    e.state = r.state;
    e.message = r.message;
    /* The latest decision stands as the request's decision — a request that
       was paused for approval and then allowed reads as allowed — but the
       timeline keeps every step, including the pause. */
    if (r.decision) { e.decision = r.decision; e.reasonCode = r.reasonCode; e.ruleId = r.ruleId; }
    if (r.approval !== 'not-required') e.approval = r.approval;
    if (r.durationMs !== undefined) e.durationMs = r.durationMs;
    if (r.errorCategory) e.errorCategory = r.errorCategory;
  }
  return [...byRequest.values()];
}

const outcomeOf = (e: AuditEntry): string =>
  e.state === 'DENIED' || e.state === 'EXPIRED' || (e.state === 'CANCELLED' && e.decision !== 'ALLOW') ? 'denied'
  : e.state === 'AWAITING_APPROVAL' ? 'approval'
  : e.state === 'FAILED' ? 'failed'
  : 'allowed';

export function queryAudit(query: AuditQuery = {}): { entries: AuditEntry[]; total: number } {
  load();
  let entries = fold(records).reverse();
  const q = query.q?.trim().toLowerCase();
  const from = query.from ? Date.parse(query.from) : NaN;
  const to = query.to ? Date.parse(query.to) : NaN;

  entries = entries.filter((e) => {
    if (query.outcome && outcomeOf(e) !== query.outcome) return false;
    if (query.category === 'security' && e.tool === 'activity') return false;
    if (query.category === 'activity' && e.tool !== 'activity') return false;
    if (query.risk && e.risk !== query.risk) return false;
    if (query.agent && (e.agent ?? 'none') !== query.agent) return false;
    if (query.tool && e.tool !== query.tool) return false;
    if (query.principal && e.principal.kind !== query.principal) return false;
    if (query.source && e.decidedBy !== query.source && e.result !== query.source) return false;
    if (query.app && (e.app ?? '').toLowerCase() !== query.app.toLowerCase()) return false;
    if (Number.isFinite(from) && Date.parse(e.at) < from) return false;
    if (Number.isFinite(to) && Date.parse(e.at) > to) return false;
    if (q) {
      const hay = [e.tool, e.operation, e.agent, e.message, e.reasonCode, e.principal.label, e.app, ...e.resources, ...Object.values(e.args)]
        .filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const total = entries.length;
  const offset = Math.max(0, query.offset ?? 0);
  const limit = Math.min(500, Math.max(1, query.limit ?? 100));
  return { entries: entries.slice(offset, offset + limit), total };
}

/** Every request since `fromIso`, newest first, unfiltered and unpaged (for the plain-language view). */
export function entriesSince(fromIso: string): AuditEntry[] {
  load();
  const from = Date.parse(fromIso);
  return fold(records.filter((r) => !Number.isFinite(from) || Date.parse(r.at) >= from)).reverse();
}

export function auditFacets(): { agents: string[]; tools: string[]; apps: string[]; total: number } {
  load();
  const entries = fold(records);
  return {
    agents: [...new Set(entries.map((e) => e.agent ?? 'none'))].sort(),
    tools: [...new Set(entries.map((e) => e.tool))].sort(),
    apps: [...new Set(entries.map((e) => e.app).filter((x): x is string => Boolean(x)))].sort(),
    total: entries.length,
  };
}

export function auditCounts(): { total: number; allowed: number; denied: number; approval: number; failed: number } {
  load();
  const out = { total: 0, allowed: 0, denied: 0, approval: 0, failed: 0 };
  for (const e of fold(records)) {
    out.total++;
    out[outcomeOf(e) as 'allowed' | 'denied' | 'approval' | 'failed']++;
  }
  return out;
}

/**
 * Re-walks every file on disk and checks each record links to the one before.
 * Reports the first break, if any.
 */
export function verifyChain(): { ok: boolean; checked: number; brokenAt?: { file: string; seq: number } } {
  const dir = securityDir();
  let files: string[] = [];
  try { files = fs.readdirSync(dir).filter((f) => /^audit-\d{4}-\d{2}\.jsonl$/.test(f)).sort(); } catch { /* none */ }
  let prev = GENESIS;
  let checked = 0;
  for (const f of files) {
    for (const r of readFile(path.join(dir, f))) {
      const { hash, ...body } = r;
      if (r.prevHash !== prev || hashOf(body) !== hash) return { ok: false, checked, brokenAt: { file: f, seq: r.seq } };
      prev = hash;
      checked++;
    }
  }
  return { ok: true, checked };
}

export const auditStatus = () => ({ storageError, file: monthFile(), directory: securityDir() });

/** For tests: drop the in-memory view so the next call re-reads the directory. */
export function resetAuditCache() {
  loadedFrom = '';
}
