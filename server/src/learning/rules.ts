import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canLoosen, listOperations, TERMINAL_COMMANDS } from '../gateway/catalog.js';
import { getPolicy } from '../gateway/policy.js';
import { canonicalise, restrictedMatcher } from '../gateway/scope.js';
import type { RuleBinding } from '../gateway/types.js';
import { redactSecrets } from '../security/secrets.js';
import { logTrust, readPlain, writePlain } from '../trust/vault.js';
import type { Actor } from '../trust/session.js';

/**
 * Rules: what Sakhi may do by itself, written down and approved.
 *
 * A rule is a bounded description of one piece of work — what it is for,
 * which operations it uses, which folders and sites it may touch, how many
 * actions and minutes it gets — that the owner has read and agreed to. The
 * Learning Agent can PROPOSE one (learner.ts). It cannot approve one: there
 * is no tool that writes this file, the folder it lives in is a restricted
 * location, and the functions below that give a rule effect are reached only
 * from the owner's own routes.
 *
 * ── A rule is not a permission slip for the run ─────────────────────
 * An approved rule narrows what a scheduled run may attempt. It does not
 * pre-authorise any of it: every action the run takes is still put to the
 * gateway, which reads the rule again — as it stands at that moment — along
 * with everything else it always reads.
 *
 * ── Versions ────────────────────────────────────────────────────────
 * A rule is never edited in place. A change makes a new version, and a
 * version that reaches further than the approved one — a new operation, a
 * wider folder, more actions, a looser confirmation — waits for approval
 * while the approved one keeps running. Narrowing takes effect at once.
 */

export type RuleState =
  | 'SUGGESTED'         // proposed, never approved
  | 'PENDING_APPROVAL'  // written or edited by the owner, not yet approved
  | 'ACTIVE'            // approved and in force
  | 'SUSPENDED'         // approved, paused by the owner
  | 'REVOKED'           // withdrawn for good
  | 'EXPIRED'           // past its review date
  | 'REJECTED'          // proposed and turned down
  | 'FAILED';           // stopped itself after failing repeatedly

export type RuleTrigger =
  | { type: 'manual' }
  | { type: 'schedule'; time: string; repeat: 'daily' | 'weekly' };

export interface RuleSpec {
  name: string;
  /** A `preference` shapes how answers are written and grants nothing. */
  kind: 'workflow' | 'preference';
  trigger: RuleTrigger;
  /** The instruction a run carries out, or the preference itself. */
  objective: string;
  outcome: string;
  agents: string[];
  /** `tool.operation` keys. Nothing outside this list runs under the rule. */
  operations: string[];
  paths: string[];
  hosts: string[] | '*';
  /** Whether a run reaches the network or an online model at all. */
  external: boolean;
  maxRisk: 'low' | 'medium';
  /** `writes`: changing or sending waits for the owner. `always`: everything but reading does. */
  confirm: 'never' | 'writes' | 'always';
  limits: { maxActions: number; maxMinutes: number; maxRetries: number };
  onFailure: 'pause' | 'notify';
  preconditions: string[];
  /** ISO date after which the rule stops and asks to be reviewed. */
  expiresAt: string | null;
}

export interface RuleAuthor { kind: 'learning-agent' | 'owner' | 'device'; id: string; label: string }

export interface RuleVersion {
  version: number;
  spec: RuleSpec;
  createdAt: string;
  author: RuleAuthor;
  /** What changed from the version before, in words. */
  change: string;
  /** Ways this version reaches further than the approved one. Empty means it does not. */
  expands: string[];
  approval: null | { by: string; at: string; method: 'pin' | 'desktop' | 'mobile' | 'narrowing' };
}

export interface Rule {
  id: string;
  state: RuleState;
  versions: RuleVersion[];
  /** The version in force. */
  approvedVersion: number | null;
  /** A newer version waiting for the owner. */
  pendingVersion: number | null;
  /** Why it was suggested. */
  reason: string;
  /** What it will never do, whatever the run asks for. */
  prohibited: string[];
  /** What kinds of data a run touches. */
  data: string;
  provenance: { source: 'learning' | 'owner'; signature?: string; observations: string[]; session?: string };
  stats: { runs: number; succeeded: number; failed: number; consecutiveFailures: number; lastRunAt?: string; lastResult?: string };
  history: { at: string; event: string; by: string; detail?: string }[];
  createdAt: string;
  updatedAt: string;
}

const FILE = 'rules.json';
interface Store { v: 1; rules: Rule[] }

const isStore = (v: unknown): v is Store => {
  const x = v as Store;
  return !!x && x.v === 1 && Array.isArray(x.rules) && x.rules.every((r) =>
    r && typeof r.id === 'string' && typeof r.state === 'string' && Array.isArray(r.versions) && r.versions.length > 0
    && r.versions.every((ver) => ver && Number.isInteger(ver.version) && ver.spec && typeof ver.spec.name === 'string' && Array.isArray(ver.spec.operations))
    && (r.approvedVersion === null || r.versions.some((ver) => ver.version === r.approvedVersion && ver.approval))
    && r.stats && Array.isArray(r.history));
};

export class RuleRejected extends Error {
  constructor(message: string) { super(message); this.name = 'RuleRejected'; }
}

/**
 * Loads the rules. `available: false` means the file is there and cannot be
 * trusted: no rule is in force, and nothing is written over it.
 */
function load(): { available: boolean; rules: Rule[] } {
  const s = readPlain(FILE, isStore);
  if (s.state === 'missing') return { available: true, rules: [] };
  if (s.state === 'unavailable') return { available: false, rules: [] };
  return { available: true, rules: s.value.rules };
}

function save(rules: Rule[]) { writePlain(FILE, { v: 1, rules } satisfies Store); }

const changeHooks = new Set<() => void>();
/** The scheduler keeps its jobs in step with the rules through this. */
export function onRulesChanged(fn: () => void): () => void { changeHooks.add(fn); return () => changeHooks.delete(fn); }
const changed = () => { for (const fn of changeHooks) { try { fn(); } catch { /* an observer must not undo a rule change */ } } };

function mutate<T>(work: (rules: Rule[]) => T): T {
  const { available, rules } = load();
  if (!available) throw new RuleRejected('The rules file cannot be read, so no rule can be changed until it is restored.');
  const copy: Rule[] = JSON.parse(JSON.stringify(rules));
  const out = work(copy);
  save(copy);
  changed();
  return out;
}

export const rulesAvailable = (): boolean => load().available;

export function listRules(): Rule[] {
  return load().rules.map((r) => JSON.parse(JSON.stringify(r)) as Rule).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getRule(id: string): Rule | undefined {
  return listRules().find((r) => r.id === id);
}

const versionOf = (r: Rule, n: number | null) => (n === null ? undefined : r.versions.find((v) => v.version === n));
export const approvedSpec = (r: Rule): RuleSpec | undefined => versionOf(r, r.approvedVersion)?.spec;
const latest = (r: Rule) => r.versions[r.versions.length - 1];

/* ─── VALIDATION ─────────────────────────────────────────────────────── */

const SECRETISH = /\b(pass(?:word|code|phrase)|(?:my|the|your|our)\s+pin|pin\s*(?:code|number)|otp|cvv|api[\s_-]?key|secret[\s_-]?key|access[\s_-]?token|private key|recovery code|card number|ssn)\b/i;

/** Does this text hold, or ask for, a credential? Such text is never kept as a rule or learned from. */
export function mentionsSecret(text: string): boolean {
  return SECRETISH.test(text) || redactSecrets(text) !== text || /\b\d{12,19}\b/.test(text.replace(/[\s-]/g, ''));
}

function tooBroad(real: string): boolean {
  const home = path.resolve(os.homedir());
  const norm = (s: string) => s.toLowerCase().replace(/[\\/]+$/, '');
  return norm(real) === norm(home) || norm(real) === norm(path.dirname(home))
    || path.parse(real).root.toLowerCase().replace(/[\\/]+$/, '') === norm(real);
}

const within = (child: string, parent: string) => {
  const c = child.toLowerCase().replace(/[\\/]+$/, '');
  const p = parent.toLowerCase().replace(/[\\/]+$/, '');
  return c === p || c.startsWith(p + '\\') || c.startsWith(p + '/');
};

let opIndex: Map<string, { effect: string; risk: string }> | null = null;
function operationInfo(key: string): { effect: string; risk: string } | undefined {
  if (!opIndex) opIndex = new Map(listOperations().map((o) => [o.key, { effect: o.effect, risk: o.risk }]));
  if (opIndex.has(key)) return opIndex.get(key);
  const [tool, op] = [key.slice(0, key.indexOf('.')), key.slice(key.indexOf('.') + 1)];
  if (tool === 'terminal' && TERMINAL_COMMANDS.has(op)) return { effect: 'read', risk: 'low' };
  if (tool === 'media' && /^[\w-]{1,40}$/.test(op)) return { effect: 'open', risk: 'low' };
  if (tool === 'desktop' && op.startsWith('page.') && canLoosen(key)) return { effect: 'control', risk: 'medium' };
  return undefined;
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const list = (v: unknown, max: number) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()))].slice(0, max) : []);

/**
 * Checks a rule's content and returns it in canonical form.
 *
 * This is where "learning cannot create an irreversible capability" is made
 * true: an operation that deletes, overwrites or changes the system is not a
 * valid member of any rule, however often it was seen, and a folder as wide
 * as the home directory is not a valid scope.
 */
export function validateSpec(raw: Partial<RuleSpec>): RuleSpec {
  const name = str(raw.name, 80);
  const objective = str(raw.objective, 600);
  if (name.length < 3) throw new RuleRejected('Give the rule a name.');
  if (objective.length < 5) throw new RuleRejected('Say what the rule should do.');
  if (mentionsSecret(name) || mentionsSecret(objective)) throw new RuleRejected('A rule cannot contain or ask for a password, PIN, key or card number.');
  const kind = raw.kind === 'preference' ? 'preference' : 'workflow';

  let trigger: RuleTrigger = { type: 'manual' };
  if (raw.trigger?.type === 'schedule') {
    const time = str(raw.trigger.time, 5);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new RuleRejected('A schedule needs a time like 09:30.');
    trigger = { type: 'schedule', time, repeat: raw.trigger.repeat === 'weekly' ? 'weekly' : 'daily' };
  }

  if (kind === 'preference') {
    /* A preference is words in a prompt. It carries no operations, folders or
       schedule, so approving it cannot give anything access to anything. */
    return {
      name, kind, trigger: { type: 'manual' }, objective, outcome: str(raw.outcome, 200) || 'Answers follow this preference.',
      agents: [], operations: [], paths: [], hosts: [], external: false, maxRisk: 'low', confirm: 'always',
      limits: { maxActions: 0, maxMinutes: 0, maxRetries: 0 }, onFailure: 'notify', preconditions: [], expiresAt: null,
    };
  }

  const maxRisk = raw.maxRisk === 'medium' ? 'medium' : 'low';
  const operations = list(raw.operations, 40).sort();
  for (const key of operations) {
    if (!/^[\w]+\.[\w.\-]+$/.test(key)) throw new RuleRejected(`"${key}" is not an operation.`);
    if (key.includes('__') || key.startsWith('local.') || key.startsWith('remote.') || key.startsWith('demo_files.') || key.startsWith('memory.')) {
      throw new RuleRejected(`"${key}" cannot be part of a rule.`);
    }
    const info = operationInfo(key);
    if (!info) throw new RuleRejected(`"${key}" is not an operation Sakhi has.`);
    if (info.risk === 'high' || info.risk === 'prohibited' || info.effect === 'destroy' || info.effect === 'system') {
      throw new RuleRejected(`"${key}" deletes, overwrites or changes the system. That always needs you, so it cannot be part of a rule.`);
    }
    if (info.risk === 'medium' && maxRisk === 'low') throw new RuleRejected(`"${key}" is medium risk; the rule is limited to low.`);
  }

  /* The same fence the gateway uses: the folders the owner restricted AND
     the built-in ones (Sakhi's own security folder, credential stores…). A
     rule may not sit inside one, or be a folder that has one inside it. */
  const fenced = restrictedMatcher(getPolicy().restrictedPaths);
  const paths: string[] = [];
  for (const p of list(raw.paths, 8)) {
    const c = canonicalise(p);
    if (!c.ok) throw new RuleRejected(`"${p}" is not a usable folder.`);
    if (tooBroad(c.path)) throw new RuleRejected(`"${c.path}" is too broad for a rule. Name the specific folder.`);
    if (fenced.is(c.path) || fenced.inside(c.path)) throw new RuleRejected(`"${c.path}" is, or contains, a restricted location.`);
    if (!fs.existsSync(c.path)) throw new RuleRejected(`"${c.path}" does not exist.`);
    if (!paths.some((x) => x.toLowerCase() === c.path.toLowerCase())) paths.push(c.path);
  }

  let hosts: string[] | '*' = [];
  if (raw.hosts === '*') hosts = '*';
  else {
    hosts = list(raw.hosts, 20).map((h) => h.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')).sort();
    for (const h of hosts) if (!/^[a-z0-9.-]{3,120}$/.test(h) || !h.includes('.')) throw new RuleRejected(`"${h}" is not a site name.`);
  }

  const num = (v: unknown, lo: number, hi: number, def: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
  };

  let expiresAt: string | null = null;
  if (raw.expiresAt) {
    const t = Date.parse(String(raw.expiresAt));
    if (!Number.isFinite(t)) throw new RuleRejected('The review date is not a date.');
    expiresAt = new Date(t).toISOString();
  }

  return {
    name, kind, trigger, objective, outcome: str(raw.outcome, 200) || 'Reports what it did.',
    agents: list(raw.agents, 8).filter((a) => /^[\w-]{1,40}$/.test(a)).sort(),
    operations, paths, hosts,
    external: raw.external === true || hosts === '*' || (Array.isArray(hosts) && hosts.length > 0),
    maxRisk,
    confirm: raw.confirm === 'never' ? 'never' : raw.confirm === 'always' ? 'always' : 'writes',
    limits: {
      maxActions: num(raw.limits?.maxActions, 1, 60, 20),
      maxMinutes: num(raw.limits?.maxMinutes, 1, 15, 10),
      maxRetries: num(raw.limits?.maxRetries, 0, 2, 0),
    },
    onFailure: raw.onFailure === 'notify' ? 'notify' : 'pause',
    preconditions: list(raw.preconditions, 6).map((p) => p.slice(0, 160)),
    expiresAt,
  };
}

const CONFIRM_ORDER = ['always', 'writes', 'never'];

/**
 * In which ways does `next` reach further than `prev`?
 *
 * Anything listed here is a material expansion: the new version waits for
 * the owner, and until they approve it the old one stays in force. An empty
 * list means the change only narrows or rewords.
 */
export function expansion(prev: RuleSpec, next: RuleSpec): string[] {
  const out: string[] = [];
  if (prev.kind !== next.kind) out.push(`Becomes a ${next.kind}`);
  if (prev.objective !== next.objective) out.push('What it does was rewritten');
  for (const op of next.operations) if (!prev.operations.includes(op)) out.push(`New operation: ${op}`);
  for (const p of next.paths) if (!prev.paths.some((old) => within(p, old))) out.push(`New folder: ${p}`);
  if (next.hosts === '*' && prev.hosts !== '*') out.push('May reach any website');
  else if (Array.isArray(next.hosts) && Array.isArray(prev.hosts)) {
    for (const h of next.hosts) if (!prev.hosts.includes(h)) out.push(`New site: ${h}`);
  }
  if (next.external && !prev.external) out.push('Starts sending data outside this computer');
  if (next.maxRisk === 'medium' && prev.maxRisk === 'low') out.push('Risk limit raised to medium');
  if (CONFIRM_ORDER.indexOf(next.confirm) > CONFIRM_ORDER.indexOf(prev.confirm)) out.push('Asks you less often');
  if (next.limits.maxActions > prev.limits.maxActions) out.push(`More actions per run (${prev.limits.maxActions} → ${next.limits.maxActions})`);
  if (next.limits.maxMinutes > prev.limits.maxMinutes) out.push(`Longer runs (${prev.limits.maxMinutes} → ${next.limits.maxMinutes} min)`);
  if (next.limits.maxRetries > prev.limits.maxRetries) out.push('More retries');
  for (const a of next.agents) if (!prev.agents.includes(a)) out.push(`New agent: ${a}`);
  if (next.trigger.type === 'schedule' && (prev.trigger.type !== 'schedule' || (prev.trigger.repeat === 'weekly' && next.trigger.repeat === 'daily'))) {
    out.push('Runs by itself more often');
  }
  if (prev.expiresAt && (!next.expiresAt || Date.parse(next.expiresAt) > Date.parse(prev.expiresAt))) out.push('Review date pushed back');
  return out;
}

function prohibitedFor(spec: RuleSpec): string[] {
  if (spec.kind === 'preference') return ['Using any tool', 'Reading or changing any file', 'Running by itself'];
  return [
    'Deleting, moving or overwriting files',
    'Changing system or security settings',
    'Connected apps and saved custom tools',
    spec.paths.length ? 'Any folder not listed here' : 'Reading or changing your files',
    spec.hosts === '*' ? 'Local-network and private addresses' : 'Any site not listed here',
    'Anything not in the operations list',
  ];
}

function dataFor(spec: RuleSpec): string {
  if (spec.kind === 'preference') return 'None. A preference is a line in the prompt.';
  const parts = [];
  if (spec.paths.length) parts.push(`files in ${spec.paths.length} folder${spec.paths.length > 1 ? 's' : ''}`);
  if (spec.external) parts.push('public web pages');
  if (spec.operations.some((o) => o.startsWith('desktop.') || o.startsWith('browser.'))) parts.push('what is on screen');
  return parts.length ? parts.join(', ') : 'Only what the instruction itself contains.';
}

const note = (r: Rule, event: string, by: string, detail?: string) => {
  r.history.push({ at: new Date().toISOString(), event, by, detail });
  if (r.history.length > 80) r.history.splice(0, r.history.length - 80);
  r.updatedAt = new Date().toISOString();
};

const ruleRef = (r: Rule, v?: number | null) => `${r.id}@${v ?? r.approvedVersion ?? latest(r).version}`;

/* ─── PROPOSING ──────────────────────────────────────────────────────── */

export interface Proposal {
  spec: Partial<RuleSpec>;
  reason: string;
  author: RuleAuthor;
  provenance: Rule['provenance'];
}

/**
 * Adds a rule that is not in force. From the Learning Agent it arrives
 * SUGGESTED; written by the owner it arrives PENDING_APPROVAL. Either way
 * nothing runs under it until `approveRule`.
 */
export function proposeRule(p: Proposal): Rule {
  const spec = validateSpec(p.spec);
  return mutate((rules) => {
    if (p.provenance.signature && rules.some((r) => r.provenance.signature === p.provenance.signature)) {
      throw new RuleRejected('That pattern has already been suggested.');
    }
    if (rules.filter((r) => r.state === 'SUGGESTED').length >= 20 && p.author.kind === 'learning-agent') {
      throw new RuleRejected('There are already many suggestions waiting.');
    }
    const now = new Date().toISOString();
    const rule: Rule = {
      id: crypto.randomUUID(),
      state: p.author.kind === 'learning-agent' ? 'SUGGESTED' : 'PENDING_APPROVAL',
      versions: [{ version: 1, spec, createdAt: now, author: p.author, change: 'First version', expands: [], approval: null }],
      approvedVersion: null, pendingVersion: 1,
      reason: str(p.reason, 300), prohibited: prohibitedFor(spec), data: dataFor(spec),
      provenance: p.provenance,
      stats: { runs: 0, succeeded: 0, failed: 0, consecutiveFailures: 0 },
      history: [{ at: now, event: p.author.kind === 'learning-agent' ? 'suggested' : 'drafted', by: p.author.label }],
      createdAt: now, updatedAt: now,
    };
    rules.push(rule);
    logTrust({
      tool: 'rules', operation: 'rule.suggest', decision: 'REQUIRE_APPROVAL', reasonCode: 'APPROVAL_REQUIRED', risk: spec.maxRisk,
      rule: ruleRef(rule, 1), args: { name: spec.name, by: p.author.label, kind: spec.kind },
      message: `A rule was ${p.author.kind === 'learning-agent' ? 'suggested by the Learning Agent' : 'drafted'}: "${spec.name}". It does nothing until you approve it.`,
    });
    return rule;
  });
}

/* ─── THE OWNER'S DECISIONS ──────────────────────────────────────────── */

const actorLabel = (by: Actor) => by.label;

export function approveRule(id: string, version: number, by: Actor, method: 'pin' | 'desktop' | 'mobile'): Rule {
  return mutate((rules) => {
    const r = rules.find((x) => x.id === id);
    if (!r) throw new RuleRejected('No such rule.');
    if (r.state === 'REVOKED' || r.state === 'REJECTED') throw new RuleRejected('That rule was withdrawn. Create a new one instead.');
    const v = versionOf(r, version);
    /* Only the version that was actually put in front of the owner can be
       approved: the one waiting. Approving "the rule" in general would let a
       newer, wider version ride in on the yes given to an older one. */
    if (!v || r.pendingVersion !== version) throw new RuleRejected('That version is not waiting for approval. Reload and review the current one.');
    const spec = validateSpec(v.spec);          // the policy may have changed since it was written
    if (spec.expiresAt && Date.parse(spec.expiresAt) <= Date.now()) throw new RuleRejected('Its review date has already passed. Set a new one first.');
    v.spec = spec;
    v.approval = { by: actorLabel(by), at: new Date().toISOString(), method };
    r.approvedVersion = version;
    r.pendingVersion = null;
    r.state = 'ACTIVE';
    r.prohibited = prohibitedFor(spec); r.data = dataFor(spec);
    r.stats.consecutiveFailures = 0;
    note(r, 'approved', actorLabel(by), `version ${version}`);
    logTrust({
      tool: 'rules', operation: 'rule.approve', risk: 'high', principal: by, deviceId: by.kind === 'device' ? by.id : undefined,
      rule: ruleRef(r, version), args: { name: spec.name, method },
      message: `Rule "${spec.name}" version ${version} was approved by ${actorLabel(by)} and is now in force.`,
    });
    return r;
  });
}

export function rejectRule(id: string, by: Actor): Rule {
  return mutate((rules) => {
    const r = rules.find((x) => x.id === id);
    if (!r) throw new RuleRejected('No such rule.');
    if (r.pendingVersion === null) throw new RuleRejected('Nothing is waiting for approval on that rule.');
    const dropped = r.pendingVersion;
    r.pendingVersion = null;
    if (r.approvedVersion === null) r.state = 'REJECTED';
    note(r, 'rejected', actorLabel(by), `version ${dropped}`);
    logTrust({
      tool: 'rules', operation: 'rule.reject', principal: by, deviceId: by.kind === 'device' ? by.id : undefined, rule: ruleRef(r, dropped),
      message: `Version ${dropped} of rule "${latest(r).spec.name}" was rejected${r.approvedVersion !== null ? `; version ${r.approvedVersion} stays in force` : ''}.`,
    });
    return r;
  });
}

/**
 * Changes a rule by adding a version.
 *
 * Returns whether the change took effect (`applied`) or is waiting. A change
 * that reaches no further than what is approved applies now; anything that
 * reaches further is held, with the list of how.
 */
export function editRule(id: string, patch: Partial<RuleSpec>, by: Actor, author?: RuleAuthor): { rule: Rule; applied: boolean; expands: string[] } {
  return mutate((rules) => {
    const r = rules.find((x) => x.id === id);
    if (!r) throw new RuleRejected('No such rule.');
    if (r.state === 'REVOKED' || r.state === 'REJECTED') throw new RuleRejected('That rule was withdrawn and cannot be edited.');
    const base = (versionOf(r, r.pendingVersion) ?? versionOf(r, r.approvedVersion) ?? latest(r)).spec;
    const spec = validateSpec({ ...base, ...patch, limits: { ...base.limits, ...(patch.limits ?? {}) } });
    const approved = approvedSpec(r);
    const expands = approved ? expansion(approved, spec) : ['Not yet approved'];
    const version = latest(r).version + 1;
    const who: RuleAuthor = author ?? { kind: by.kind === 'device' ? 'device' : 'owner', id: by.id, label: by.label };
    /* Only the owner narrowing their own approved rule takes effect without a
       fresh approval. Nothing the Learning Agent writes ever does. */
    const applied = Boolean(approved) && expands.length === 0 && who.kind !== 'learning-agent';
    r.versions.push({
      version, spec, createdAt: new Date().toISOString(), author: who,
      change: applied ? 'Narrowed' : approved ? `Wider than approved: ${expands.join('; ')}` : 'Edited before approval',
      expands: approved ? expands : [],
      approval: applied ? { by: who.label, at: new Date().toISOString(), method: 'narrowing' } : null,
    });
    if (r.versions.length > 30) {
      const keep = new Set([r.approvedVersion, version]);
      r.versions = r.versions.filter((v, i) => keep.has(v.version) || i >= r.versions.length - 25);
    }
    if (applied) { r.approvedVersion = version; r.pendingVersion = null; r.prohibited = prohibitedFor(spec); r.data = dataFor(spec); }
    else {
      r.pendingVersion = version;
      if (r.approvedVersion === null) r.state = who.kind === 'learning-agent' ? 'SUGGESTED' : 'PENDING_APPROVAL';
    }
    note(r, applied ? 'narrowed' : 'edited', who.label, applied ? `version ${version} in force` : `version ${version} waiting: ${expands.slice(0, 4).join('; ')}`);
    logTrust({
      tool: 'rules', operation: 'rule.edit', decision: applied ? 'ALLOW' : 'REQUIRE_APPROVAL', reasonCode: applied ? 'ALLOWED_BY_POLICY' : 'APPROVAL_REQUIRED',
      principal: by, deviceId: by.kind === 'device' ? by.id : undefined, rule: ruleRef(r, version),
      message: applied
        ? `Rule "${spec.name}" was narrowed; version ${version} is in force.`
        : `Rule "${spec.name}" has a new version ${version} that reaches further than the approved one. It waits for approval${approved ? `; version ${r.approvedVersion} stays in force` : ''}.`,
    });
    return { rule: r, applied, expands: approved ? expands : [] };
  });
}

function setState(id: string, to: RuleState, from: RuleState[], event: string, by: Actor, sentence: (name: string) => string): Rule {
  return mutate((rules) => {
    const r = rules.find((x) => x.id === id);
    if (!r) throw new RuleRejected('No such rule.');
    if (!from.includes(r.state)) throw new RuleRejected(`That rule is ${r.state.toLowerCase().replace('_', ' ')}, so that does not apply.`);
    r.state = to;
    if (to === 'REVOKED') r.pendingVersion = null;
    if (to === 'ACTIVE') r.stats.consecutiveFailures = 0;
    note(r, event, actorLabel(by));
    const name = (approvedSpec(r) ?? latest(r).spec).name;
    logTrust({
      tool: 'rules', operation: `rule.${event}`, risk: to === 'ACTIVE' ? 'high' : 'medium', principal: by,
      deviceId: by.kind === 'device' ? by.id : undefined, rule: ruleRef(r), message: sentence(name),
    });
    return r;
  });
}

export const suspendRule = (id: string, by: Actor) =>
  setState(id, 'SUSPENDED', ['ACTIVE'], 'suspend', by, (n) => `Rule "${n}" was suspended. Nothing runs under it until it is resumed.`);

export function resumeRule(id: string, by: Actor): Rule {
  const r = getRule(id);
  const spec = r && approvedSpec(r);
  if (spec?.expiresAt && Date.parse(spec.expiresAt) <= Date.now()) throw new RuleRejected('Its review date has passed. Edit the date and approve it again.');
  return setState(id, 'ACTIVE', ['SUSPENDED', 'FAILED'], 'resume', by, (n) => `Rule "${n}" was resumed.`);
}

export const revokeRule = (id: string, by: Actor) =>
  setState(id, 'REVOKED', ['ACTIVE', 'SUSPENDED', 'FAILED', 'EXPIRED', 'SUGGESTED', 'PENDING_APPROVAL'], 'revoke', by,
    (n) => `Rule "${n}" was revoked. It cannot run again.`);

/** Puts an earlier approved version back in force. Only a version the owner once approved qualifies. */
export function rollbackRule(id: string, version: number, by: Actor): Rule {
  return mutate((rules) => {
    const r = rules.find((x) => x.id === id);
    if (!r) throw new RuleRejected('No such rule.');
    if (r.state === 'REVOKED' || r.state === 'REJECTED') throw new RuleRejected('That rule was withdrawn.');
    const v = versionOf(r, version);
    if (!v?.approval) throw new RuleRejected('Only a version you approved before can be restored.');
    v.spec = validateSpec(v.spec);
    r.approvedVersion = version;
    r.pendingVersion = null;
    if (r.state === 'PENDING_APPROVAL' || r.state === 'SUGGESTED') r.state = 'ACTIVE';
    r.prohibited = prohibitedFor(v.spec); r.data = dataFor(v.spec);
    note(r, 'rolled back', actorLabel(by), `to version ${version}`);
    logTrust({
      tool: 'rules', operation: 'rule.rollback', risk: 'high', principal: by, deviceId: by.kind === 'device' ? by.id : undefined,
      rule: ruleRef(r, version), message: `Rule "${v.spec.name}" was rolled back to version ${version}.`,
    });
    return r;
  });
}

/* ─── AT RUN TIME ────────────────────────────────────────────────────── */

/** Moves rules past their review date to EXPIRED. Called before anything reads "is it active". */
export function expireDue(now = Date.now()): string[] {
  const { available, rules } = load();
  if (!available) return [];
  const due = rules.filter((r) => r.state === 'ACTIVE' && approvedSpec(r)?.expiresAt && Date.parse(approvedSpec(r)!.expiresAt!) <= now);
  if (!due.length) return [];
  mutate((all) => {
    for (const d of due) {
      const r = all.find((x) => x.id === d.id)!;
      r.state = 'EXPIRED';
      note(r, 'expired', 'Sakhi');
      logTrust({ tool: 'rules', operation: 'rule.expire', rule: ruleRef(r), message: `Rule "${approvedSpec(r)!.name}" reached its review date and stopped.` });
    }
  });
  return due.map((d) => d.id);
}

/**
 * The rule a run is bound to, as it stands now.
 *
 * `version` is the one the run started under. If the rule has since been
 * suspended, revoked, expired or moved to another version, the binding comes
 * back inactive and the gateway refuses the run's next action — a run does
 * not get to finish on the terms it started with.
 */
export function bindingFor(id: string, version: number, usage: { used: number; overtime: boolean }): RuleBinding {
  const blank = (why: string, name = 'a rule'): RuleBinding => ({
    id, version, name, active: false, why, operations: [], paths: [], hosts: [], maxRisk: 'low', confirm: 'always',
    maxActions: 0, used: usage.used, overtime: usage.overtime,
  });
  const { available, rules } = load();
  if (!available) return blank('The rules file cannot be read');
  const r = rules.find((x) => x.id === id);
  if (!r) return blank('The rule no longer exists');
  const spec = approvedSpec(r);
  const name = (spec ?? latest(r).spec).name;
  if (r.state !== 'ACTIVE' || !spec) return blank(`The rule is ${r.state.toLowerCase().replace('_', ' ')}`, name);
  if (r.approvedVersion !== version) return blank('The rule changed after this run started', name);
  if (spec.expiresAt && Date.parse(spec.expiresAt) <= Date.now()) return blank('The rule is past its review date', name);
  if (spec.kind !== 'workflow') return blank('A preference cannot run anything', name);
  return {
    id, version, name, active: true, operations: spec.operations, paths: spec.paths, hosts: spec.hosts,
    maxRisk: spec.maxRisk, confirm: spec.confirm, maxActions: spec.limits.maxActions, used: usage.used, overtime: usage.overtime,
  };
}

/** Records how a run went. Three failures in a row stop the rule until the owner looks. */
export function recordRun(id: string, ok: boolean, result: string) {
  try {
    mutate((rules) => {
      const r = rules.find((x) => x.id === id);
      if (!r) return;
      r.stats.runs += 1;
      r.stats.lastRunAt = new Date().toISOString();
      r.stats.lastResult = str(redactSecrets(result), 240);
      if (ok) { r.stats.succeeded += 1; r.stats.consecutiveFailures = 0; }
      else {
        r.stats.failed += 1;
        r.stats.consecutiveFailures += 1;
        if (r.stats.consecutiveFailures >= 3 && r.state === 'ACTIVE') {
          r.state = 'FAILED';
          note(r, 'stopped after repeated failures', 'Sakhi');
          logTrust({ tool: 'rules', operation: 'rule.fail', failed: true, rule: ruleRef(r), message: `Rule "${approvedSpec(r)?.name ?? ''}" failed three runs in a row and was stopped.` });
        }
      }
      r.updatedAt = new Date().toISOString();
    });
  } catch { /* stats that cannot be saved do not change what was run */ }
}

/** Approved preferences, as lines for the prompt. Words only. */
export function activePreferences(): string[] {
  return load().rules
    .filter((r) => r.state === 'ACTIVE' && approvedSpec(r)?.kind === 'preference')
    .map((r) => approvedSpec(r)!.objective)
    .slice(0, 12);
}

/** For tests. */
export function _resetRuleIndex() { opIndex = null; }
