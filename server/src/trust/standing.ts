import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { securityDir } from '../gateway/context.js';
import { atomicWrite } from '../security/atomic.js';

/**
 * Standing approvals: the owner's yes, given in advance, to one narrow kind of
 * high-risk step.
 *
 * "Let Antigravity run `npm install` in my projects" is one. Each names the
 * exact operation, the applications it applies in, and — for commands — the
 * command it covers, and it expires. It never covers: anything prohibited,
 * administrator rights, credentials leaving the computer, a chained command
 * (`npm install x && rm -rf .`), another application, or another operation.
 * Creating one takes the PIN; revoking one never does. A damaged file reads
 * as "no approvals", so nothing is allowed by accident.
 */

export interface Standing {
  id: string;
  name: string;
  /** `desktop.screen.approve.<command|install|trust|access|destroy|send>` */
  operation: string;
  /** Process names, matched exactly (case-insensitive). */
  apps: string[];
  /** Commands only: the command must start with this, and be a single command. */
  command?: string;
  createdAt: string;
  expiresAt: string;
  approvedBy: 'pin' | 'desktop';
  revokedAt?: string | null;
}

const OPS = /^desktop\.screen\.approve\.(command|install|trust|access|destroy|send)$/;
const file = () => path.join(securityDir(), 'standing-approvals.json');

export class StandingRejected extends Error { constructor(m: string) { super(m); this.name = 'StandingRejected'; } }

function load(): Standing[] {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw.filter((s): s is Standing => !!s && typeof s.id === 'string' && typeof s.operation === 'string' && OPS.test(s.operation)
      && Array.isArray(s.apps) && s.apps.every((a: unknown) => typeof a === 'string') && typeof s.expiresAt === 'string');
  } catch { return []; }
}
function save(list: Standing[]) { fs.mkdirSync(securityDir(), { recursive: true }); atomicWrite(file(), JSON.stringify(list, null, 2)); }

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const CHAINED = /&&|\|\||;|\||`|\$\(|>|</;

export function listStanding(): (Standing & { active: boolean })[] {
  const now = Date.now();
  return load().map((s) => ({ ...s, active: !s.revokedAt && Date.parse(s.expiresAt) > now }));
}

export function addStanding(spec: { name?: unknown; operation?: unknown; apps?: unknown; command?: unknown; days?: unknown }, approvedBy: Standing['approvedBy']): Standing {
  const operation = String(spec.operation ?? '');
  if (!OPS.test(operation)) throw new StandingRejected('Choose what it may approve: running a command, installing, trusting, granting access, deleting, or sending.');
  const apps = (Array.isArray(spec.apps) ? spec.apps : [spec.apps]).map((a) => String(a ?? '').trim()).filter((a) => /^[\w .-]{2,40}$/.test(a)).slice(0, 4);
  if (!apps.length) throw new StandingRejected('Name the application it applies in, exactly as Windows names it (for example "Antigravity" or "Code").');
  if (apps.some((a) => /^(sakhi|electron)$/i.test(a))) throw new StandingRejected('Sakhi\'s own windows are always yours to answer.');
  let command: string | undefined;
  if (operation.endsWith('.command')) {
    command = String(spec.command ?? '').trim().replace(/\s+/g, ' ');
    if (command.length < 3 || command.length > 80 || CHAINED.test(command)) throw new StandingRejected('Give the single command it covers, like "npm install" — no pipes or chained commands.');
  }
  const days = Math.round(Number(spec.days ?? 30));
  if (!Number.isFinite(days) || days < 1 || days > 90) throw new StandingRejected('A standing approval lasts between 1 and 90 days.');
  const name = String(spec.name ?? '').trim().slice(0, 80) || `${operation.split('.').pop()} in ${apps.join(', ')}${command ? `: ${command}` : ''}`;
  const now = Date.now();
  const s: Standing = { id: crypto.randomUUID(), name, operation, apps, command, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + days * 86_400_000).toISOString(), approvedBy, revokedAt: null };
  save([...load(), s].slice(-50));
  return s;
}

export function revokeStanding(id: string): boolean {
  const list = load();
  const s = list.find((x) => x.id === id);
  if (!s || s.revokedAt) return false;
  s.revokedAt = new Date().toISOString();
  save(list);
  return true;
}

/**
 * The standing approval that covers this exact step, if any. `command` is the
 * command the step would run, as analysed by the gateway (not as described).
 */
export function matchStanding(q: { key: string; app?: string; command?: string }): { id: string; name: string } | null {
  if (!OPS.test(q.key) || !q.app) return null;
  const now = Date.now();
  for (const s of load()) {
    if (s.revokedAt || Date.parse(s.expiresAt) <= now || s.operation !== q.key) continue;
    if (!s.apps.some((a) => a.toLowerCase() === q.app!.toLowerCase())) continue;
    if (s.command) {
      const cmd = norm(q.command ?? '').replace(/[.?!]\s.*$/, '').trim();
      if (!cmd || CHAINED.test(cmd)) continue;
      const want = norm(s.command);
      if (cmd !== want && !cmd.startsWith(`${want} `)) continue;
    }
    return { id: s.id, name: s.name };
  }
  return null;
}

/** For tests. */
export function _resetStanding() { try { fs.unlinkSync(file()); } catch { /* none */ } }
