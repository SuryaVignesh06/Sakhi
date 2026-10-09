import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../security/atomic.js';
import { dpapi } from '../security/protectedStore.js';
import { securityDir } from '../gateway/context.js';
import { appendAudit } from '../gateway/audit.js';
import { getPolicy } from '../gateway/policy.js';
import type { Decision, PrincipalKind, ReasonCode, RiskLevel } from '../gateway/types.js';

/**
 * Where the trust layer keeps what it must not lose and must not leak.
 *
 * Two kinds of file live in the gateway's own folder, which no tool may read
 * or write (it is a restricted location):
 *
 *   protected   the PIN verifier and the voice profile. Sealed with Windows
 *               DPAPI for the current user before they touch the disk, so a
 *               copy of the file — a backup, a synced folder — is not a copy
 *               of something that can be attacked offline on another machine.
 *   plain       state that is not secret: whether Sakhi is locked, the rules.
 *
 * Reading either kind has three answers, and they are kept apart on purpose:
 * `missing` means nothing was ever set up; `unavailable` means something is
 * there and cannot be trusted. Callers treat the second as a failure, never
 * as "not configured" — a corrupt verifier must not read as "no PIN needed".
 */

export type Protector = (data: Buffer, decrypt?: boolean) => Buffer;

let protector: Protector | null = null;

/** For tests: seal with something that does not start PowerShell. `null` restores DPAPI. */
export function setTrustProtector(p: Protector | null) { protector = p; unsealed.clear(); }

/**
 * Unsealing starts a PowerShell process, and "is a PIN set?" is asked on
 * every request. The opened contents are remembered against the file's size
 * and modification time, so the file is unsealed once per change rather than
 * once per question — and a file that changed underneath is read again.
 */
const unsealed = new Map<string, { stamp: string; result: Stored<unknown> }>();
const stampOf = (file: string): string | null => {
  try { const s = fs.statSync(file); return `${s.mtimeMs}:${s.size}`; } catch { return null; }
};

const PLAIN_PREFIX = Buffer.from('SAKHI-LOCAL-1\n');
const SEALED_PREFIX = Buffer.from('SAKHI-TRUST-1\n');

function seal(data: Buffer): Buffer {
  if (protector) return Buffer.concat([SEALED_PREFIX, protector(data, false)]);
  if (process.platform === 'win32') return Buffer.concat([SEALED_PREFIX, dpapi(data, false)]);
  /* No platform keystore is wired on other systems. The file is still only
     readable by this user, and what it holds is a salted hash, not the PIN. */
  return Buffer.concat([PLAIN_PREFIX, data]);
}

function unseal(raw: Buffer): Buffer {
  if (raw.subarray(0, SEALED_PREFIX.length).equals(SEALED_PREFIX)) {
    const body = raw.subarray(SEALED_PREFIX.length);
    return protector ? protector(body, true) : dpapi(body, true);
  }
  if (raw.subarray(0, PLAIN_PREFIX.length).equals(PLAIN_PREFIX) && process.platform !== 'win32' && !protector) {
    return raw.subarray(PLAIN_PREFIX.length);
  }
  throw new Error('Unrecognised trust file.');
}

export type Stored<T> = { state: 'missing' } | { state: 'ok'; value: T } | { state: 'unavailable'; error: string };

export const trustFile = (name: string) => path.join(securityDir(), name);

export function readProtected<T>(name: string, valid: (v: unknown) => v is T): Stored<T> {
  const file = trustFile(name);
  const stamp = stampOf(file);
  if (stamp === null) { unsealed.delete(file); }
  else {
    const hit = unsealed.get(file);
    if (hit && hit.stamp === stamp) return structuredClone(hit.result) as Stored<T>;
  }
  let raw: Buffer;
  try { raw = fs.readFileSync(file); }
  catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { state: 'missing' } : { state: 'unavailable', error: 'unreadable' };
  }
  let result: Stored<T>;
  try {
    const value: unknown = JSON.parse(unseal(raw).toString('utf8'));
    result = valid(value) ? { state: 'ok', value } : { state: 'unavailable', error: 'invalid' };
  } catch {
    result = { state: 'unavailable', error: 'undecryptable' };
  }
  if (stamp !== null && stampOf(file) === stamp) unsealed.set(file, { stamp, result: structuredClone(result) });
  return result;
}

/** Throws when it cannot be written; the caller decides what that failure means. */
export function writeProtected(name: string, value: unknown): void {
  const file = trustFile(name);
  atomicWrite(file, seal(Buffer.from(JSON.stringify(value), 'utf8')));
  const stamp = stampOf(file);
  if (stamp) unsealed.set(file, { stamp, result: structuredClone({ state: 'ok', value }) as Stored<unknown> });
}

export function readPlain<T>(name: string, valid: (v: unknown) => v is T): Stored<T> {
  let text: string;
  try { text = fs.readFileSync(trustFile(name), 'utf8'); }
  catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { state: 'missing' } : { state: 'unavailable', error: 'unreadable' };
  }
  try {
    const value: unknown = JSON.parse(text);
    return valid(value) ? { state: 'ok', value } : { state: 'unavailable', error: 'invalid' };
  } catch {
    return { state: 'unavailable', error: 'corrupt' };
  }
}

export function writePlain(name: string, value: unknown): void {
  atomicWrite(trustFile(name), JSON.stringify(value, null, 2));
}

export function removeFile(name: string): boolean {
  unsealed.delete(trustFile(name));
  try { fs.unlinkSync(trustFile(name)); return true; }
  catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT'; }
}

/* ─── THE TRUST LAYER'S LINES IN THE SECURITY LOG ───────────────────── */

export interface TrustEvent {
  /** e.g. `auth.verify`, `guest.start`, `rule.approve`, `supervisor.admit`. */
  operation: string;
  message: string;
  decision?: Decision;
  reasonCode?: ReasonCode;
  risk?: RiskLevel;
  principal?: { kind: PrincipalKind; id: string; label: string };
  /** Short, already-safe labels: a rule id, a device name. Never a secret. */
  args?: Record<string, string>;
  trust?: string;
  rule?: string;
  deviceId?: string;
  requestId?: string;
  correlationId?: string;
  conversationId?: string;
  channel?: string;
  tool?: 'trust' | 'supervisor' | 'rules' | 'autonomy';
  failed?: boolean;
}

const LOCAL = { kind: 'user' as const, id: 'local-user', label: 'You (this computer)' };

/**
 * Writes one trust event to the same append-only log as every tool decision.
 *
 * What goes in is a category and a sentence. Never a PIN, a recovery code, a
 * voice sample or an embedding: the callers do not hand them over, and the
 * log's own redaction runs on top.
 */
export function logTrust(e: TrustEvent): boolean {
  const decision = e.decision ?? 'ALLOW';
  let version = 0;
  try { version = getPolicy().version; } catch { /* the log line matters more */ }
  const { persisted } = appendAudit({
    requestId: e.requestId ?? crypto.randomUUID(),
    correlationId: e.correlationId ?? 'trust',
    principal: e.principal ?? LOCAL,
    agent: e.tool === 'rules' && e.operation === 'rule.suggest' ? 'learning' : null,
    origin: 'router', surface: 'trust', tool: e.tool ?? 'trust', operation: e.operation.slice(0, 60),
    resources: [], args: e.args ?? {}, argsHash: '',
    risk: e.risk ?? (decision === 'DENY' ? 'prohibited' : 'medium'),
    effect: 'system',
    decision,
    reasonCode: e.reasonCode ?? (decision === 'ALLOW' ? 'ALLOWED_BY_POLICY' : decision === 'DENY' ? 'UNAUTHENTICATED' : 'APPROVAL_REQUIRED'),
    message: e.message.slice(0, 300),
    ruleId: `trust.${e.operation}`,
    policyVersion: version,
    approval: 'not-required',
    state: decision === 'DENY' ? 'DENIED' : decision === 'REQUIRE_APPROVAL' ? 'AWAITING_APPROVAL' : e.failed ? 'FAILED' : 'SUCCEEDED',
    conversationId: e.conversationId, channel: e.channel,
    trust: e.trust, rule: e.rule, deviceId: e.deviceId,
  });
  return persisted;
}
