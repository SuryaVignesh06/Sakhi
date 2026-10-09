import fs from 'node:fs';
import { atomicWrite } from '../security/atomic.js';
import os from 'node:os';
import path from 'node:path';
import { securityDir } from './context.js';
import { canonicalise } from './scope.js';

/**
 * The user's security policy: the part of the gateway that is configurable.
 *
 * Read by the policy engine on every decision; written only by `updatePolicy`,
 * which is reached only from loopback-only HTTP routes. No tool writes this
 * file and the folder it lives in is a restricted location, so an agent has
 * no path — direct or through the filesystem tools — to loosen its own rules.
 *
 * What is NOT here is as deliberate as what is: there is no "disable the
 * gateway" switch and no way to mark a prohibited operation allowed.
 */

export type Override = 'ask' | 'deny' | 'allow';

export interface GatewayPolicy {
  unavailable?: boolean;
  /** Bumped on every change. Approvals are bound to the version they were asked under. */
  version: number;
  updatedAt: string;
  /** A path outside every approved folder: stop and ask, or refuse outright. */
  outsideScope: 'ask' | 'deny';
  /** Folders the user added on top of the defaults. */
  approvedRoots: string[];
  /** Folders the user fenced off. Wins over any approved folder containing them. */
  restrictedPaths: string[];
  /** Per-operation rules, keyed `tool.operation`. */
  overrides: Record<string, Override>;
  /** Per-agent revocations. A user can take tools away from an agent here. */
  agents: Record<string, { denyTools: string[] }>;
  /** Per-connector handling for connected apps. */
  connectors: Record<string, { mode: 'ask' | 'trust-reads' | 'blocked' }>;
  scheduled: {
    /** May an unattended run click, type and navigate? */
    allowControl: boolean;
    /** May it create or change files inside approved folders? */
    allowWrites: boolean;
    /** May it submit forms and send messages? */
    allowCommit: boolean;
    /**
     * Must every unattended run be bound to an approved rule? Off keeps tasks
     * you scheduled yourself running under the three switches above; on means
     * a task with no approved rule behind it does not start.
     */
    requireRule: boolean;
    /**
     * Whether the owner has decided the switch above. A new installation
     * starts decided, with rules required. An installation that already had
     * scheduled tasks before this switch existed starts `unset`: until the
     * owner chooses, a task with no rule behind it may read and open things
     * but may not click, type, write or send.
     */
    ruleChoice: 'unset' | 'made';
  };
  /** How long an approval card stays answerable, in seconds. */
  approvalTtlSeconds: number;
  trust: {
    /**
     * Owner-only voice. Off until the owner switches it on in Settings: with
     * it off, a spoken request is taken as the owner's, as it always was.
     * With it on, a spoken request has to match the enrolled voice, fall
     * inside a PIN session, or be a guest's — otherwise it waits for the PIN.
     */
    ownerOnlyVoice: boolean;
    /** How long a PIN keeps spoken requests trusted without re-checking, in minutes. */
    ownerSessionMinutes: number;
    /** How long a request waits for the owner to verify before it is dropped, in seconds. */
    pendingRequestSeconds: number;
  };
}

export const DEFAULT_POLICY: GatewayPolicy = {
  version: 1,
  updatedAt: new Date(0).toISOString(),
  outsideScope: 'ask',
  approvedRoots: [],
  restrictedPaths: [],
  overrides: {},
  agents: {},
  connectors: {},
  /* Matches what scheduling meant before the gateway: a task that was put on
     the clock may do what it plainly involves. Anything high-risk is refused
     for an unattended run regardless — there is nobody there to ask. */
  /* New installations: unattended work needs an approved rule. */
  scheduled: { allowControl: true, allowWrites: true, allowCommit: true, requireRule: true, ruleChoice: 'made' },
  approvalTtlSeconds: 300,
  trust: { ownerOnlyVoice: false, ownerSessionMinutes: 15, pendingRequestSeconds: 120 },
};

const file = () => path.join(securityDir(), 'policy.json');

let cache: GatewayPolicy | null = null;

function sanitise(raw: unknown): GatewayPolicy {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Partial<GatewayPolicy>;
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && s.trim() !== '') : []);
  const overrides: Record<string, Override> = {};
  for (const [k, v] of Object.entries(p.overrides ?? {})) {
    if (/^[\w.:-]{1,120}$/.test(k) && (v === 'ask' || v === 'deny' || v === 'allow')) overrides[k] = v;
  }
  const agents: GatewayPolicy['agents'] = {};
  for (const [k, v] of Object.entries(p.agents ?? {})) {
    if (/^[\w-]{1,80}$/.test(k)) agents[k] = { denyTools: strings((v as { denyTools?: unknown })?.denyTools) };
  }
  const connectors: GatewayPolicy['connectors'] = {};
  for (const [k, v] of Object.entries(p.connectors ?? {})) {
    const mode = (v as { mode?: unknown })?.mode;
    if (/^[\w-]{1,80}$/.test(k) && (mode === 'ask' || mode === 'trust-reads' || mode === 'blocked')) connectors[k] = { mode };
  }
  const ttl = Number(p.approvalTtlSeconds);
  const sessionMinutes = Number(p.trust?.ownerSessionMinutes);
  const pendingSeconds = Number(p.trust?.pendingRequestSeconds);
  return {
    version: Number.isInteger(p.version) && p.version! > 0 ? p.version! : 1,
    updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : new Date().toISOString(),
    outsideScope: p.outsideScope === 'deny' ? 'deny' : 'ask',
    approvedRoots: strings(p.approvedRoots),
    restrictedPaths: strings(p.restrictedPaths),
    overrides,
    agents,
    connectors,
    scheduled: {
      allowControl: p.scheduled?.allowControl !== false,
      allowWrites: p.scheduled?.allowWrites !== false,
      allowCommit: p.scheduled?.allowCommit !== false,
      requireRule: p.scheduled?.requireRule === true,
      ruleChoice: p.scheduled?.ruleChoice === 'made' ? 'made' : 'unset',
    },
    /* Bounded both ways: an approval that never expires is a standing grant,
       and one that expires in a second cannot be answered. */
    approvalTtlSeconds: Number.isFinite(ttl) ? Math.min(1800, Math.max(30, Math.round(ttl))) : 300,
    trust: {
      ownerOnlyVoice: p.trust?.ownerOnlyVoice === true,
      /* Bounded both ways for the same reason: a session that never closes is
         a PIN typed once and trusted for good. */
      ownerSessionMinutes: Number.isFinite(sessionMinutes) ? Math.min(120, Math.max(1, Math.round(sessionMinutes))) : 15,
      pendingRequestSeconds: Number.isFinite(pendingSeconds) ? Math.min(600, Math.max(30, Math.round(pendingSeconds))) : 120,
    },
  };
}

/**
 * A policy file written before a setting existed is not a damaged one.
 *
 * `getPolicy` refuses any file that does not read back exactly as written —
 * that is how a hand-edited or truncated policy is caught. A setting added
 * later is absent from every older file, so it is filled with its default
 * here first; otherwise upgrading Sakhi would turn every existing policy into
 * an "unreadable" one and the gateway would refuse everything.
 */
function upgraded(raw: Record<string, unknown>): Record<string, unknown> {
  const scheduled = raw.scheduled && typeof raw.scheduled === 'object' ? raw.scheduled as Record<string, unknown> : undefined;
  const trust = raw.trust && typeof raw.trust === 'object' ? raw.trust as Record<string, unknown> : undefined;
  return {
    ...raw,
    /* A file from before the choice existed keeps what it had — tasks without
       a rule are not suddenly refused — but the choice is marked as not yet
       made, which is what restricts them until the owner decides. */
    ...(scheduled && !('ruleChoice' in scheduled)
      ? { scheduled: { ...scheduled, requireRule: scheduled.requireRule === true, ruleChoice: 'unset' } } : {}),
    ...(!('trust' in raw) ? { trust: DEFAULT_POLICY.trust }
      : trust && !('ownerOnlyVoice' in trust) ? { trust: { ownerOnlyVoice: false, ...trust } } : {}),
  };
}

export function getPolicy(): GatewayPolicy {
  const f = file();
  try {
    const raw = upgraded(JSON.parse(fs.readFileSync(f, 'utf8')));
    const clean = sanitise(raw);
    for (const key of Object.keys(clean) as (keyof GatewayPolicy)[]) {
      if (JSON.stringify(raw[key]) !== JSON.stringify(clean[key])) throw new Error('Invalid policy');
    }
    cache = clean;
  } catch (e) {
    cache = sanitise(DEFAULT_POLICY);
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') cache.unavailable = true;
  }
  return cache;
}

export class PolicyRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PolicyRejected';
  }
}

/**
 * Folders that may never be approved wholesale.
 *
 * Approving the home folder or a drive root would quietly turn "these
 * folders" into "everything", which is the one thing a scope list exists to
 * prevent. They are refused here rather than warned about.
 */
function tooBroad(real: string): boolean {
  const home = path.resolve(os.homedir());
  const norm = (s: string) => s.toLowerCase().replace(/[\\/]+$/, '');
  if (norm(real) === norm(home)) return true;
  if (norm(real) === norm(path.dirname(home))) return true;
  return path.parse(real).root.toLowerCase().replace(/[\\/]+$/, '') === norm(real);
}

export type PolicyPatch = Partial<Pick<GatewayPolicy,
  'outsideScope' | 'approvedRoots' | 'restrictedPaths' | 'overrides' | 'agents' | 'connectors' | 'approvalTtlSeconds'>>
  & { scheduled?: Partial<GatewayPolicy['scheduled']>; trust?: Partial<GatewayPolicy['trust']> };

/**
 * Applies a change from Settings. Returns the new policy and a plain-language
 * list of what changed, which the caller writes to the audit log.
 *
 * `canLoosen` answers whether an operation may be set to `allow` at all: the
 * catalogue says which operations are high-risk or prohibited, and those can
 * be made stricter here but never looser.
 */
export function updatePolicy(
  patch: PolicyPatch,
  canLoosen: (operationKey: string) => boolean
): { policy: GatewayPolicy; changes: string[] } {
  const current = getPolicy();
  const next: GatewayPolicy = JSON.parse(JSON.stringify(current));
  const changes: string[] = [];

  if (patch.outsideScope && patch.outsideScope !== current.outsideScope) {
    if (patch.outsideScope !== 'ask' && patch.outsideScope !== 'deny') throw new PolicyRejected('outsideScope must be "ask" or "deny".');
    next.outsideScope = patch.outsideScope;
    changes.push(`Files outside approved folders: ${patch.outsideScope === 'deny' ? 'always refused' : 'ask first'}`);
  }

  if (patch.approvedRoots) {
    const roots: string[] = [];
    for (const raw of patch.approvedRoots) {
      const c = canonicalise(String(raw));
      if (!c.ok) throw new PolicyRejected(`"${raw}" is not a usable folder: ${c.reason}`);
      if (tooBroad(c.path)) throw new PolicyRejected(`"${c.path}" is too broad to approve. Pick the specific folders Sakhi should work in.`);
      if (!fs.existsSync(c.path) || !fs.statSync(c.path).isDirectory()) throw new PolicyRejected(`"${c.path}" is not an existing folder.`);
      if (!roots.some((r) => r.toLowerCase() === c.path.toLowerCase())) roots.push(c.path);
    }
    if (JSON.stringify(roots) !== JSON.stringify(current.approvedRoots)) {
      next.approvedRoots = roots;
      changes.push(`Approved folders: ${roots.length ? roots.join(', ') : 'defaults only'}`);
    }
  }

  if (patch.restrictedPaths) {
    const list: string[] = [];
    for (const raw of patch.restrictedPaths) {
      const c = canonicalise(String(raw));
      if (!c.ok) throw new PolicyRejected(`"${raw}" is not a usable path: ${c.reason}`);
      if (!list.some((r) => r.toLowerCase() === c.path.toLowerCase())) list.push(c.path);
    }
    if (JSON.stringify(list) !== JSON.stringify(current.restrictedPaths)) {
      next.restrictedPaths = list;
      changes.push(`Restricted locations: ${list.length ? list.join(', ') : 'built-in only'}`);
    }
  }

  if (patch.overrides) {
    for (const [key, value] of Object.entries(patch.overrides)) {
      if (!/^[\w.:-]{1,120}$/.test(key)) throw new PolicyRejected(`"${key}" is not a valid operation name.`);
      if (value === null || (value as string) === 'default') {
        if (next.overrides[key]) { delete next.overrides[key]; changes.push(`${key}: back to default`); }
        continue;
      }
      if (value !== 'ask' && value !== 'deny' && value !== 'allow') throw new PolicyRejected(`"${value}" is not a rule. Use ask, deny or allow.`);
      if (value === 'allow' && !canLoosen(key)) {
        throw new PolicyRejected(`${key} is high-risk or prohibited, so it cannot be set to run without asking.`);
      }
      if (next.overrides[key] !== value) { next.overrides[key] = value; changes.push(`${key}: ${value}`); }
    }
  }

  if (patch.agents) {
    for (const [agent, cfg] of Object.entries(patch.agents)) {
      if (!/^[\w-]{1,80}$/.test(agent)) throw new PolicyRejected(`"${agent}" is not a valid agent id.`);
      const deny = [...new Set((cfg?.denyTools ?? []).filter((t) => typeof t === 'string' && /^[\w.:-]{1,120}$/.test(t)))].sort();
      if (JSON.stringify(deny) !== JSON.stringify(next.agents[agent]?.denyTools ?? [])) {
        if (deny.length) next.agents[agent] = { denyTools: deny }; else delete next.agents[agent];
        changes.push(`${agent} agent: ${deny.length ? `may not use ${deny.join(', ')}` : 'default tools restored'}`);
      }
    }
  }

  if (patch.connectors) {
    for (const [id, cfg] of Object.entries(patch.connectors)) {
      if (!/^[\w-]{1,80}$/.test(id)) throw new PolicyRejected(`"${id}" is not a valid connection id.`);
      const mode = cfg?.mode;
      if (mode !== 'ask' && mode !== 'trust-reads' && mode !== 'blocked') throw new PolicyRejected('A connector mode must be ask, trust-reads or blocked.');
      if (next.connectors[id]?.mode !== mode) { next.connectors[id] = { mode }; changes.push(`Connected app ${id}: ${mode}`); }
    }
  }

  if (patch.scheduled) {
    for (const k of ['allowControl', 'allowWrites', 'allowCommit', 'requireRule'] as const) {
      const v = patch.scheduled[k];
      if (typeof v === 'boolean' && v !== next.scheduled[k]) {
        next.scheduled[k] = v;
        changes.push(`Scheduled tasks ${k}: ${v ? 'on' : 'off'}`);
      }
    }
    /* Setting the switch either way is the owner's decision being made. */
    const choice = patch.scheduled.ruleChoice ?? (typeof patch.scheduled.requireRule === 'boolean' ? 'made' : undefined);
    if ((choice === 'made' || choice === 'unset') && choice !== next.scheduled.ruleChoice) {
      next.scheduled.ruleChoice = choice;
      changes.push(choice === 'made' ? 'Scheduled tasks: the approved-rule choice was made' : 'Scheduled tasks: waiting for the approved-rule choice');
    }
  }

  if (patch.trust) {
    if (typeof patch.trust.ownerOnlyVoice === 'boolean' && patch.trust.ownerOnlyVoice !== next.trust.ownerOnlyVoice) {
      next.trust.ownerOnlyVoice = patch.trust.ownerOnlyVoice;
      changes.push(`Owner-only voice: ${patch.trust.ownerOnlyVoice ? 'on' : 'off'}`);
    }
    const minutes = patch.trust.ownerSessionMinutes;
    if (minutes !== undefined) {
      if (!Number.isFinite(Number(minutes)) || Number(minutes) < 1 || Number(minutes) > 120) throw new PolicyRejected('An owner session lasts between 1 and 120 minutes.');
      if (Math.round(Number(minutes)) !== next.trust.ownerSessionMinutes) {
        next.trust.ownerSessionMinutes = Math.round(Number(minutes));
        changes.push(`Owner session: ${next.trust.ownerSessionMinutes} minutes`);
      }
    }
    const seconds = patch.trust.pendingRequestSeconds;
    if (seconds !== undefined) {
      if (!Number.isFinite(Number(seconds)) || Number(seconds) < 30 || Number(seconds) > 600) throw new PolicyRejected('A request can wait for verification for between 30 seconds and 10 minutes.');
      if (Math.round(Number(seconds)) !== next.trust.pendingRequestSeconds) {
        next.trust.pendingRequestSeconds = Math.round(Number(seconds));
        changes.push(`Requests wait ${next.trust.pendingRequestSeconds}s for verification`);
      }
    }
  }

  if (patch.approvalTtlSeconds !== undefined) {
    const ttl = Number(patch.approvalTtlSeconds);
    if (!Number.isFinite(ttl) || ttl < 30 || ttl > 1800) throw new PolicyRejected('An approval must stay open for between 30 seconds and 30 minutes.');
    if (Math.round(ttl) !== next.approvalTtlSeconds) {
      next.approvalTtlSeconds = Math.round(ttl);
      changes.push(`Approval cards expire after ${next.approvalTtlSeconds}s`);
    }
  }

  if (!changes.length) return { policy: current, changes };

  next.version = current.version + 1;
  next.updatedAt = new Date().toISOString();
  const f = file();
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  /* Written beside the target and renamed over it, so a crash mid-write
     leaves the old policy in place rather than a truncated one — which would
     read back as the defaults and silently drop every restriction. */
  atomicWrite(f, JSON.stringify(next, null, 2));
  cache = next;
  return { policy: next, changes };
}

/** Whether a policy has ever been saved on this machine. */
export const policyFileExists = (): boolean => fs.existsSync(file());

/** For tests: forget the cached policy so the next read comes from disk. */
export function resetPolicyCache() {
  cache = null;
}
