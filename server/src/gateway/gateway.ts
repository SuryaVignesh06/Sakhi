import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classify, classifyRemote, type Classified, type ClassifyEnv, type RemoteActionMeta, type ToolMeta,
} from './catalog.js';
import { currentAgent, currentTurn } from './context.js';
import { currentRequest, principalForContext, restrictedOn, type RequestContext } from '../trust/context.js';
import { isLocked } from '../trust/session.js';
import { getPolicy, type GatewayPolicy } from './policy.js';
import { principalForChannel, devicePrincipal } from './principal.js';
import { judgePath, judgeUrl, restrictedMatcher, type ScopeConfig } from './scope.js';
import { appendAudit, type AuditInput } from './audit.js';
import { canonical, redactArgs, safeUrl, scrub, sha256 } from './redact.js';
import { assessExposure, exposureLabel, riskScore, type Exposure } from './exposure.js';
import { analyzeCommand } from './command.js';
import { matchStanding } from '../trust/standing.js';
import {
  consumeApproval, getAutonomy, onApprovalEvent, requestApproval, type Autonomy,
} from '../tools/permissions.js';
import {
  GatewayDenied,
  type AgentGrant, type ApprovalStatus, type Effect, type ExecutionState, type Origin,
  type PolicyDecision, type Principal, type ReasonCode, type ResourceTarget, type RiskLevel,
  type Surface, type ToolRequest,
} from './types.js';

/**
 * The Secure Tool Gateway.
 *
 * One function, `guard`, stands between every tool request and the code that
 * would carry it out. It is the only place an ALLOW is ever produced, and
 * everything that touches the machine — the agents' tool loop, the router's
 * shortcuts, on-device commands, the cross-device action queue, scheduled
 * jobs, retries — reaches its executor through it.
 *
 * ── Decision order ──────────────────────────────────────────────────
 * Evaluated top to bottom; the first rule that settles the matter wins.
 *
 *   1. Identity.       An unauthenticated or revoked principal is denied — as
 *                      is a request whose trust ended while it ran: Sakhi
 *                      was locked, the guest session closed, the rule it was
 *                      bound to was revoked.
 *   2. Classification. An unknown tool, an unknown operation or malformed
 *                      arguments are denied. Nothing unclassified runs.
 *   3. Prohibitions.   A user "deny" rule, a blocked connector, a restricted
 *                      location or a forbidden destination is denied — and no
 *                      approval, session grant or autonomy level lifts it.
 *   4. Grants.         The agent must hold the tool; a paired device must
 *                      hold the scope; a guest must have been given it; a
 *                      scheduled run must find it in its approved rule.
 *                      Missing any is a denial.
 *   5. Resource scope. A path outside every approved folder is denied, or —
 *                      if the user chose "ask" — becomes an approval.
 *   6. Approval.       Risk, effect and the autonomy level decide whether a
 *                      person has to say yes. A valid approval, bound to this
 *                      exact action, satisfies this step and ONLY this step.
 *   7. Allow.
 *
 * An approval therefore can never reach back over steps 1–5: it is consulted
 * after them, and when it arrives the whole list is run again from the top
 * against the request as it stands at that moment.
 *
 * ── What is not consulted ───────────────────────────────────────────
 * The model's text, the system prompt, the tool's description, a connector's
 * own annotations, and any argument that is not an operation selector or a
 * target. A request cannot argue its way to a different decision.
 */

/* ─── WIRING ──────────────────────────────────────────────────────── */

/** Supplied by the tool registry, so this module does not import it. */
let toolMeta: (name: string) => ToolMeta | undefined = () => undefined;
export function setToolMetaProvider(fn: typeof toolMeta) { toolMeta = fn; }

let knownFoldersCache: Record<string, string> | null = null;
async function knownFolders(): Promise<Record<string, string>> {
  if (knownFoldersCache) return knownFoldersCache;
  try {
    const { knownFolders: load } = await import('../tools/organize.js');
    knownFoldersCache = (await load()) as Record<string, string>;
  } catch {
    knownFoldersCache = {};
  }
  return knownFoldersCache;
}
/** Where Desktop, Documents, Downloads… really are. Shared with the file tool. */
export const standardFolders = knownFolders;
/** For tests: pin the standard folders instead of asking the shell. */
export function setKnownFolders(map: Record<string, string> | null) { knownFoldersCache = map; }

const filesRoot = () => path.resolve(process.env.FF_FILES_ROOT ?? path.join(os.homedir(), 'Sakhi'));

/**
 * Folders approved without the user adding them: Sakhi's own workspace and
 * the standard personal folders. Deliberately not the home folder — a tool
 * that could read all of `~` could read every application's private data.
 */
async function defaultRoots(): Promise<string[]> {
  return [...new Set([filesRoot(), ...Object.values(await knownFolders())])];
}

const ownPorts = (): number[] =>
  [Number(process.env.PORT ?? 3007), Number(process.env.VITE_PORT ?? 5173)].filter(Number.isFinite);

/* ─── THE POLICY ENGINE ───────────────────────────────────────────── */

export interface ResolvedResource extends ResourceTarget {
  verdict: 'approved' | 'unlisted' | 'restricted' | 'blocked' | 'invalid' | 'n/a';
  note?: string;
  rule?: string;
  /** A write that would replace something already on disk. */
  overwrites?: boolean;
}

export interface DecideInput {
  principal: Principal;
  agent: AgentGrant | null;
  origin: Origin;
  tool: string;
  toolSource: ToolMeta['source'] | 'catalog';
  classified: Classified;
  resources: ResolvedResource[];
  policy: GatewayPolicy;
  autonomy: Autonomy;
  /** `outsideScope` for this request; the demo overrides it. */
  outsideScope: 'ask' | 'deny';
  /** Set only after `consumeApproval` succeeded for this exact binding. */
  approval: null | 'user' | 'session-grant' | 'auto';
  /** What the request would expose (exposure.ts). */
  exposure?: Exposure;
  /** The owner's standing approval that covers this exact high-risk step. */
  standing?: { id: string; name: string } | null;
}

type Verdict = Pick<PolicyDecision, 'decision' | 'reasonCode' | 'message' | 'ruleId' | 'risk' | 'effect' | 'requiredPermission'> & {
  /** May "don't ask again this session" be offered? */
  rememberable: boolean;
  /**
   * The approval has to come from the verified owner — the PIN, or a phone
   * allowed to approve — not from whoever can reach the card or say "yes".
   */
  ownerAuth: boolean;
};

const RISK_ORDER: RiskLevel[] = ['low', 'medium', 'high', 'prohibited'];
const worse = (a: RiskLevel, b: RiskLevel): RiskLevel => (RISK_ORDER.indexOf(a) >= RISK_ORDER.indexOf(b) ? a : b);

/**
 * The decision itself. Pure: same input, same answer, no I/O, no clock.
 *
 * Everything it needs — who, what, which files resolved to where, which
 * policy — is in the argument, which is what makes it testable case by case
 * and what makes a decision explainable after the fact.
 */
export function decide(i: DecideInput): Verdict {
  const c = i.classified;
  const out = (decision: Verdict['decision'], reasonCode: ReasonCode, ruleId: string, message: string, extra: Partial<Verdict> = {}): Verdict => ({
    decision, reasonCode, ruleId, message,
    risk: c.ok ? c.risk : 'prohibited',
    effect: c.ok ? c.effect : 'system',
    rememberable: false,
    ownerAuth: false,
    ...extra,
  });

  /* 1 ── Identity */
  if (i.policy.unavailable) return out('DENY', 'AUDIT_UNAVAILABLE', 'policy.unavailable', 'Security policy is unreadable. Restore it before running tools.');
  if (i.principal.kind === 'unauthenticated') {
    const why = i.principal.refusal;
    if (why) return out('DENY', why.code, `identity.${why.code.toLowerCase().replace(/_/g, '-')}`, why.message, { risk: 'prohibited' });
    return out('DENY', 'UNAUTHENTICATED', 'identity.unauthenticated',
      'This request did not come from this computer or a paired device, so nothing was run.', { risk: 'prohibited' });
  }
  /* A guest principal without a scope, or a rule-bound run whose rule is no
     longer in force, has nothing to be judged against. */
  if (i.principal.kind === 'guest' && !i.principal.guest) {
    return out('DENY', 'SESSION_EXPIRED', 'guest.no-session', 'There is no guest session, so nothing was run.', { risk: 'prohibited' });
  }
  const bound = i.principal.kind === 'scheduled-job' ? i.principal.rule : undefined;
  if (bound && !bound.active) {
    return out('DENY', 'RULE_NOT_ACTIVE', 'rule.not-active',
      `${bound.why ?? 'The rule behind this task is not in force'}, so nothing more was run for it.`, { risk: 'prohibited' });
  }
  if (i.principal.kind === 'scheduled-job' && !bound && i.policy.scheduled.requireRule) {
    return out('DENY', 'RULE_NOT_ACTIVE', 'rule.required',
      'Scheduled tasks need an approved rule (Settings → Privacy & Security), and this one has none, so nothing was run.', { risk: 'prohibited' });
  }

  /* 2 ── Classification */
  if (!c.ok) return out('DENY', c.code, c.ruleId, c.message, { risk: 'prohibited' });

  const key = `${i.tool}.${c.operation}`;
  let risk: RiskLevel = c.risk;
  let effect: Effect = c.effect;

  /* 2b ── Locked while running. The owner's own request may keep reading and
     computing in the background; nothing it does may change or control
     anything while Sakhi is locked, and after an unlock that needs a fresh yes. */
  let reconfirm = false;
  if (i.principal.lockState) {
    const background = effect === 'read' || effect === 'interact' || (effect === 'write' && c.pre);
    if (!background) {
      if (i.principal.lockState === 'locked') {
        return out('DENY', 'LOCKED', 'lock.background-only',
          'Sakhi is locked. Work already running may keep reading and computing, but this step changes or controls something, so it was not run. Unlock and ask again.');
      }
      reconfirm = true;
    }
  }

  /* 3 ── Prohibitions */
  const rule = i.policy.overrides[key] ?? i.policy.overrides[`${i.tool}.*`];
  if (rule === 'deny') {
    return out('DENY', 'BLOCKED_BY_USER_RULE', `user.deny:${key}`,
      `You have blocked "${key}" in Settings, so it was not run.`, { risk: 'prohibited' });
  }
  const connectorMode = c.connectorId ? i.policy.connectors[c.connectorId]?.mode ?? 'trust-reads' : null;
  if (connectorMode === 'blocked') {
    return out('DENY', 'BLOCKED_BY_USER_RULE', `connector.blocked:${c.connectorId}`,
      'That connected app is blocked in Settings, so nothing was sent to it.', { risk: 'prohibited' });
  }
  for (const r of i.resources) {
    if (r.verdict === 'invalid') {
      return out('DENY', 'INVALID_ARGUMENTS', 'fs.invalid-path', `"${r.requested}" is not a usable path: ${r.note}`, { risk: 'prohibited' });
    }
    if (r.verdict === 'restricted') {
      return out('DENY', 'RESTRICTED_RESOURCE', r.rule ?? 'fs.restricted',
        `"${r.resolved}" is a protected location. Sakhi is not permitted to ${r.access === 'read' ? 'read' : r.access === 'delete' ? 'delete' : 'change'} anything there.`,
        { risk: 'prohibited' });
    }
    if (r.verdict === 'blocked') {
      return out('DENY', 'DESTINATION_NOT_ALLOWED', r.rule ?? 'url.blocked', r.note ?? 'That address cannot be opened.', { risk: 'prohibited' });
    }
  }

  /* 3b ── Protected data leaving this computer. Never automatic, never by a rule. */
  if (i.exposure?.level === 'external' && i.exposure.secrets) {
    return out('DENY', 'DATA_EXPOSURE', 'data.secrets-external',
      `${c.does} would send credentials${i.exposure.destination ? ` to ${i.exposure.destination}` : ' off this computer'}, so it was not run.`,
      { risk: 'prohibited' });
  }

  /* 4 ── Grants */
  if (i.agent) {
    const revoked = i.policy.agents[i.agent.id]?.denyTools ?? [];
    const isConnector = i.toolSource === 'connection';
    const held = i.agent.tools === '*'
      ? !isConnector || i.agent.connectionTools
      : isConnector ? i.agent.connectionTools : i.agent.tools.has(i.tool);
    /* `local` and the demo tool are not model-callable tools at all; an agent
       grant never includes them, and they are reached only by server code. */
    if (!held || revoked.includes(i.tool) || revoked.includes(key)) {
      return out('DENY', 'AGENT_NOT_PERMITTED', `agent.grant:${i.agent.id}`,
        `The ${i.agent.title} agent is not permitted to use ${i.tool}, so it was not run.`,
        { requiredPermission: `agent:${i.agent.id}:${i.tool}` });
    }
  }
  if (i.principal.kind === 'device') {
    if (!c.scope && (c.surface === 'connected-app' || c.surface === 'custom-tool')) {
      return out('DENY', 'DEVICE_SCOPE_MISSING', 'device.no-scope',
        `${i.principal.label} cannot use connected apps or custom tools. Those run from the desktop only.`);
    }
    if (c.scope && i.principal.scopes?.[c.scope] !== true) {
      return out('DENY', 'DEVICE_SCOPE_MISSING', `device.scope:${c.scope}`,
        `${i.principal.label} does not have the "${c.scope}" permission. You can turn it on under Devices on the desktop.`,
        { requiredPermission: `device:${c.scope}` });
    }
  }

  /* A guest holds only what the owner handed over when starting the session.
     Asking politely, repeatedly or through a different tool changes nothing:
     the list is read from the session, never from the request. */
  const guest = i.principal.kind === 'guest' ? i.principal.guest! : null;
  if (guest && c.effect !== 'interact') {
    const no = (rule: string, message: string) =>
      out('DENY', 'GUEST_SCOPE', `guest.${rule}`, message, { requiredPermission: `guest:${rule}` });
    if (c.surface === 'memory') {
      if (!guest.memory) return no('memory', 'Guest Voice Mode does not include what Sakhi remembers about its owner, so that was not run.');
    } else if (i.tool === 'local') {
      if (!guest.tools.includes('media') || !/^(media|volume)\./.test(c.operation)) {
        return no('tool', 'That is not something a guest can do here, so it was not run.');
      }
    } else if (c.surface === 'terminal' || c.surface === 'connected-app' || c.surface === 'custom-tool' || c.surface === 'remote-control' || c.surface === 'apps' || c.surface === 'demo') {
      return no('never', 'That belongs to the owner alone, so a guest request cannot use it.');
    } else if (!guest.tools.includes(i.tool)) {
      return no('tool', `Guest Voice Mode does not include ${i.tool}, so it was not run.`);
    }
    if (risk === 'high' || effect === 'destroy' || effect === 'system') {
      return no('high-risk', 'A guest request cannot delete, overwrite or change the system, so that was not run.');
    }
    if (effect === 'write' && !c.pre && !guest.allowWrites) return no('read-only', 'This guest session is read-only, so nothing was changed.');
    if (effect === 'commit' && guest.external === 'deny') return no('external', 'This guest session cannot send or submit anything outside this computer.');
    for (const r of i.resources) {
      if (r.kind === 'path' && !guest.roots.some((root) => inside(r.resolved, root))) {
        return no('folder', `"${r.resolved}" is not one of the folders shared with guests, so it was not ${r.access === 'read' ? 'read' : 'changed'}.`);
      }
      if (r.kind === 'app' && !guest.apps.some((a) => a.toLowerCase() === r.resolved.toLowerCase())) {
        return no('app', `"${r.resolved}" is not an application shared with guests, so it was not opened.`);
      }
    }
  }

  /* A scheduled run bound to a rule may attempt only what the rule lists.
     The rule was read a moment ago, not when the run began. */
  if (bound) {
    const no = (code: ReasonCode, rule: string, message: string) =>
      out('DENY', code, `rule.${rule}`, message, { requiredPermission: `rule:${bound.id}` });
    if (c.effect !== 'interact') {
      const insideCovered = (c.within ?? []).some((parent) => bound.operations.includes(`${i.tool}.${parent}`));
      if (!bound.operations.includes(key) && !bound.operations.includes(`${i.tool}.*`) && !insideCovered) {
        return no('RULE_SCOPE_VIOLATION', 'operation', `"${key}" is not part of the rule "${bound.name}", so it was not run.`);
      }
      for (const r of i.resources) {
        if (r.kind === 'path' && !bound.paths.some((root) => inside(r.resolved, root))) {
          return no('RULE_SCOPE_VIOLATION', 'folder', `"${r.resolved}" is outside the folders the rule "${bound.name}" covers, so it was not ${r.access === 'read' ? 'read' : 'changed'}.`);
        }
        if (r.kind === 'url' && bound.hosts !== '*' && !bound.hosts.includes(hostOf(r.resolved))) {
          return no('RULE_SCOPE_VIOLATION', 'site', `${hostOf(r.resolved) || 'That address'} is not a site the rule "${bound.name}" covers, so it was not opened.`);
        }
      }
      if (risk === 'medium' && bound.maxRisk === 'low') {
        return no('RULE_SCOPE_VIOLATION', 'risk', `The rule "${bound.name}" is limited to low-risk actions, and this is not one.`);
      }
      if (bound.overtime) return no('RULE_LIMIT_REACHED', 'time', `The rule "${bound.name}" ran past its time limit, so nothing more was run.`);
      if (bound.used >= bound.maxActions) {
        return no('RULE_LIMIT_REACHED', 'actions', `The rule "${bound.name}" allows ${bound.maxActions} actions per run and this run has used them.`);
      }
    }
  }

  /* 5 ── Resource scope */
  let outside = false;
  for (const r of i.resources) {
    if (r.verdict === 'unlisted') {
      if (i.outsideScope === 'deny' || !i.principal.interactive) {
        return out('DENY', 'RESOURCE_SCOPE_VIOLATION', 'fs.outside-scope',
          `"${r.resolved}" is outside the folders Sakhi is approved to work in, so it was not ${r.access === 'read' ? 'read' : 'changed'}.`,
          { requiredPermission: 'fs:approved-folder' });
      }
      outside = true;
    }
    /* Replacing a file that exists is destroying the one that was there,
       whatever the operation is called. */
    if (r.overwrites) { effect = 'destroy'; risk = worse(risk, 'high'); }
  }

  /* 6 ── Approval */
  const direct = i.origin === 'local-intent' && i.principal.kind === 'user';
  let ask = false;
  let why = '';
  let ruleId = `autonomy.${i.autonomy}`;

  if (i.principal.kind === 'scheduled-job') {
    /* Nobody is watching a scheduled run, so there is no "ask". What it may
       do is decided by its own switches, re-read now — not when it was
       scheduled — and anything high-risk simply does not happen. */
    const s = i.policy.scheduled;
    const blocked =
      risk === 'high' ? 'It would delete, overwrite or change something that cannot be undone'
      : rule === 'ask' ? 'You have asked to approve this each time'
      : (effect === 'control' || effect === 'system' || effect === 'destroy') && !s.allowControl ? 'Scheduled tasks are not allowed to click and type'
      : effect === 'write' && !c.pre && !s.allowWrites ? 'Scheduled tasks are not allowed to change files'
      : effect === 'commit' && !s.allowCommit ? 'Scheduled tasks are not allowed to send or submit'
      /* The rule's own caution, on top of the switches: what its owner said
         must wait for them waits, however the switches are set. */
      : bound && bound.confirm !== 'never' && (effect === 'commit' || (effect === 'write' && !c.pre)) ? `The rule "${bound.name}" asks you before changing or sending anything`
      : bound && bound.confirm === 'always' && effect !== 'read' && effect !== 'interact' ? `The rule "${bound.name}" asks you before every action`
      : null;
    /* An installation that had scheduled tasks before rules existed, and
       whose owner has not yet chosen how they should run: a task with no rule
       behind it may look, and may not touch. */
    const undecided = !bound && s.ruleChoice === 'unset' && effect !== 'read' && effect !== 'open' && effect !== 'interact';
    if (undecided) {
      return out('DENY', 'NEEDS_USER', 'scheduled.choice-pending',
        `Needs you: ${c.does}. Scheduled tasks without an approved rule are limited to reading until you choose how they should run (Security → While you're away).`, { risk, effect });
    }
    if (blocked || c.surface === 'connected-app') {
      return out('DENY', 'NEEDS_USER', 'scheduled.needs-user',
        `Needs you: ${c.does}. ${blocked}, and nobody was there to ask.`, { risk, effect });
    }
    return out('ALLOW', 'ALLOWED_BY_POLICY', 'scheduled.permitted', `${c.does}.`, { risk, effect });
  }

  if (reconfirm) {
    ask = true; ruleId = 'lock.interrupted';
    why = 'It was interrupted when Sakhi locked, so it needs your OK again.';
  } else if (outside) {
    ask = true; ruleId = 'fs.outside-scope.ask';
    why = 'It reaches outside the folders Sakhi is approved to work in.';
  } else if (i.exposure?.personal && effect === 'commit') {
    ask = true; ruleId = 'data.personal-external';
    why = 'It would send personal details outside this computer.';
  } else if (rule === 'ask') {
    ask = true; ruleId = `user.ask:${key}`;
    why = 'You have asked to approve this each time.';
  } else if (connectorMode !== null) {
    ask = true; ruleId = `connector.ask:${c.connectorId}`;
    why = 'You have asked to approve everything sent to this connected app.';
  } else if (risk === 'high') {
    ask = true; ruleId = 'risk.high';
    why = effect === 'destroy'
      ? 'It deletes, moves or overwrites something.'
      : 'It changes system state or cannot easily be undone.';
  } else if (direct) {
    /* An exact on-device command typed or spoken by the person at this
       computer is the instruction itself; there is no second party to ask.
       Checked after the high-risk rule on purpose: "clean my storage" still
       gets a card, because a misheard sentence should not empty the bin. */
    ask = false; ruleId = 'user.direct-command';
  } else if (rule === 'allow') {
    ask = false; ruleId = `user.allow:${key}`;
  } else if (c.surface === 'remote-control' && c.operation === 'power.lock') {
    /* Locking loses nothing and closes nothing. Making it wait for a yes at
       the computer would mean it cannot be done from anywhere else — which
       is the only place it is ever needed from. */
    ask = false; ruleId = 'power.lock-protective';
  } else {
    switch (effect) {
      case 'read': case 'interact': break;
      case 'open': case 'control': case 'system': case 'destroy':
        /* A step inside a screen task that manual mode has already asked
           about is not asked about again — unless it is more than a step:
           anything high-risk was stopped above, whatever the mode. */
        ask = i.autonomy === 'manual' && !(i.origin === 'nested' && c.within?.length && (effect === 'open' || effect === 'control'));
        why = 'Manual mode asks before anything that acts on your computer.';
        break;
      case 'write':
        ask = !c.pre && i.autonomy !== 'autonomous';
        why = 'It creates or changes data.';
        break;
      case 'commit':
        ask = i.autonomy !== 'autonomous';
        why = 'It sends or submits something outside this computer.';
        break;
    }
  }

  /* ── Who may give the yes ────────────────────────────────────────
     A guest's request never runs on the guest's own say-so: reading and
     opening inside the shared scope run (if the owner allowed that), and
     everything else waits for the owner. A request that was let in because
     the voice matched is the owner's for ordinary things — but a matched
     voice is a likelihood, so sending something out still stops for a
     confirmation, and anything high-risk needs the PIN. */
  let ownerAuth = false;
  if (guest) {
    const quiet = effect === 'interact' || ((effect === 'read' || effect === 'open' || (effect === 'write' && c.pre)) && guest.autoLowRisk && rule !== 'ask' && connectorMode === null);
    if (!quiet) { ask = true; ruleId = 'guest.owner-approval'; why = 'A guest asked for this, so it waits for the owner.'; }
    else ask = false;
    ownerAuth = ask;
  } else if (i.principal.trust === 'owner-voice') {
    if (effect === 'commit' && !ask) { ask = true; ruleId = 'voice.confirm-commit'; why = 'It was asked for by voice and sends something outside this computer.'; }
    ownerAuth = ask && risk === 'high';
    if (ownerAuth) why = `${why} It was asked for by voice, so it needs your PIN.`.trim();
  } else if (i.principal.ownerApproval) {
    ownerAuth = ask;
  }

  if (!ask) return out('ALLOW', 'ALLOWED_BY_POLICY', ruleId, `${c.does}.`, { risk, effect });

  /* A high-risk step the owner approved in advance, narrowly: this operation,
     in this app, for this command. Only for the owner at this computer, never
     for a voice, a guest, a phone, or work a lock interrupted. */
  if (risk === 'high' && i.standing && !i.approval && !reconfirm && !outside && rule !== 'ask' && connectorMode === null && !ownerAuth
    && i.principal.kind === 'user' && i.principal.trust !== 'owner-voice' && !i.principal.lockState) {
    return out('ALLOW', 'ALLOWED_BY_RULE', `standing:${i.standing.id}`, `${c.does} — allowed by your standing approval "${i.standing.name}".`, { risk, effect });
  }

  if (i.approval) {
    return out('ALLOW', i.approval === 'session-grant' ? 'ALLOWED_BY_SESSION_GRANT' : 'ALLOWED_BY_APPROVAL', ruleId,
      i.approval === 'session-grant' ? `${c.does} — allowed for this session.` : `${c.does} — approved.`, { risk, effect });
  }
  return out('REQUIRE_APPROVAL', outside ? 'OUTSIDE_APPROVED_SCOPE' : ownerAuth ? 'OWNER_AUTH_REQUIRED' : 'APPROVAL_REQUIRED', ruleId,
    `${c.does}. ${why}`.trim(), {
      risk, effect, ownerAuth,
      rememberable: risk !== 'high' && !outside && !reconfirm && connectorMode === null && !ownerAuth && i.principal.trust !== 'owner-voice' && !i.exposure?.personal,
    });
}

/** Is `child` the folder `parent` or something inside it? Both are canonical paths. */
function inside(child: string, parent: string): boolean {
  const c = child.toLowerCase().replace(/[\\/]+$/, '');
  const p = parent.toLowerCase().replace(/[\\/]+$/, '');
  return c === p || c.startsWith(p + '\\') || c.startsWith(p + '/');
}

function hostOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

/* ─── GUARD ───────────────────────────────────────────────────────── */

export interface GuardInput {
  tool: string;
  args: unknown;
  origin: Origin;
  channel?: string;
  conversationId?: string;
  signal: AbortSignal;
  /** The turn's emitter, for the approval card and the decision event. */
  emit?: (type: any, payload: any) => void;
  /** Tool title for the card. */
  title?: string;
  correlationId?: string;
  /** Set by server code that already authenticated the caller (the action queue). */
  principal?: Principal;
  /**
   * The request's trusted context, from the Security Supervisor. Carried on
   * the request handle; when absent the ambient one is used, and failing
   * that the principal is derived from the channel as before.
   */
  context?: RequestContext | null;
  /** Overrides the ambient agent. `null` means "no agent; server code chose this". */
  agent?: AgentGrant | null;
  /** Classify as an entry of the remote action table. */
  remote?: RemoteActionMeta;
  /** Demo requests are judged against the demo workspace, not the user's folders. */
  scope?: ScopeConfig & { outsideScope: 'ask' | 'deny'; demoRoot?: string };
  /**
   * Return REQUIRE_APPROVAL instead of raising a card and waiting. For flows
   * that own their approval UI: they come back with `approvalId`.
   */
  noPrompt?: boolean;
  /** Shortens how long the card stays answerable. It can never lengthen the policy's limit. */
  approvalTtlMs?: number;
  /** An approval obtained out of band, to be spent on this exact request. */
  approvalId?: string;
  approvalVia?: 'user' | 'session-grant' | 'auto';
}

export interface Outcome {
  ok: boolean;
  /** The effect was observed afterwards, not just reported by the executor. */
  verified?: boolean;
  cancelled?: boolean;
  /** Short category, never a stack trace or a payload. */
  error?: string;
  note?: string;
}

export interface Ticket {
  allowed: boolean;
  decision: PolicyDecision;
  request: ToolRequest;
  /** Hash of the exact action. An approval is only good for this. */
  binding: string;
  /** Records how execution ended. Call exactly once after an allowed action. */
  finish(outcome: Outcome): void;
}

interface Assessment {
  request: ToolRequest;
  classified: Classified;
  resources: ResolvedResource[];
  binding: string;
  policy: GatewayPolicy;
  outsideScope: 'ask' | 'deny';
  source: DecideInput['toolSource'];
  exposure: Exposure;
  standing: { id: string; name: string } | null;
}

const surfaceOf = (c: Classified, fallback: Surface): Surface => (c.ok ? c.surface : fallback);

/** Remote actions Sakhi's own lock does not stop, because they only take access away. Named by server code, never by a caller. */
const PROTECTIVE = new Set(['power.lock', 'power.sleep']);

function describeResource(r: ResolvedResource): string {
  if (r.kind === 'url') return safeUrl(r.resolved);
  return scrub(r.resolved);
}

/** Builds the normalised request and resolves what it would touch. */
async function assess(input: GuardInput, requestId: string): Promise<Assessment> {
  /* Who is asking, most specific source first: a principal the calling
     server code authenticated itself; then the request's own context, turned
     back into a principal NOW so a lock, an ended guest session or a revoked
     rule since the request began is seen; then the channel. A guest turn in
     flight on this channel wins over the channel default, so a call that
     lost its context cannot be read as the owner's. */
  const turn = currentTurn();
  /* A principal the calling code authenticated; failing that, the one the
     surrounding work was started for (a queued phone action's own steps). */
  const given = input.principal ?? (!input.context && !turn.security ? turn.principal : undefined);
  const context = given ? null
    : input.context ?? turn.security ?? currentRequest() ?? restrictedOn(input.channel);
  let principal = given?.kind === 'device'
    ? await devicePrincipal(given.id)                // always re-read: grants may have changed
    : given ?? (context ? await principalForContext(context) : await principalForChannel(input.channel));
  /* A lock stops every person, whichever way the request arrived. A context
     is already judged for it above; this covers the paths that carry none —
     the phone's action queue and its direct routes — so a paired phone
     cannot keep working on a computer its owner locked. Work approved in
     advance to run unattended is the one thing a lock does not stop. */
  /* Locking the computer and putting it to sleep are the exception: they only
     ever take access away, and the owner who walked off with Sakhi locked is
     exactly who needs them from the phone. The device still needs its "power"
     permission, checked below like any other request. */
  const protective = input.remote !== undefined && PROTECTIVE.has(input.remote.name);
  if (!context && !protective && (principal.kind === 'user' || principal.kind === 'device') && isLocked()) {
    principal = {
      kind: 'unauthenticated', id: principal.id, label: principal.label, interactive: false,
      refusal: { code: 'LOCKED', message: 'Sakhi is locked, so nothing was run. Unlock it with your PIN first.' },
    };
  }
  const agent = input.agent !== undefined ? input.agent : currentAgent();
  const policy = getPolicy();
  const args = (input.args && typeof input.args === 'object' && !Array.isArray(input.args) ? input.args : {}) as Record<string, unknown>;

  const env: ClassifyEnv = { filesRoot: filesRoot(), knownFolders: await knownFolders(), demoRoot: input.scope?.demoRoot, origin: input.origin };
  const meta = input.remote ? undefined : toolMeta(input.tool);
  const classified: Classified = input.remote
    ? classifyRemote(input.remote, args)
    : classify(input.tool, input.args, meta, env);

  const scopeCfg: ScopeConfig = input.scope ?? {
    approvedRoots: [...(await defaultRoots()), ...policy.approvedRoots],
    restrictedPaths: policy.restrictedPaths,
  };

  const resources: ResolvedResource[] = [];
  if (classified.ok) {
    for (const r of classified.resources) {
      if (r.kind === 'path') {
        const v = judgePath(r.value, scopeCfg, r.base);
        if (v.kind === 'invalid') {
          resources.push({ kind: 'path', requested: r.value, resolved: r.value, access: r.access, verdict: 'invalid', note: v.reason });
          continue;
        }
        /* Deleting, moving or copying a folder reaches everything in it. A
           folder that is itself fine but has a protected location somewhere
           beneath it is refused as a whole, rather than carried out around
           the part that is protected. */
        if (r.recursive && v.kind !== 'restricted') {
          const within = restrictedMatcher(scopeCfg.restrictedPaths).inside(v.canonical);
          if (within) {
            resources.push({ kind: 'path', requested: r.value, resolved: within, access: r.access, verdict: 'restricted', rule: 'fs.contains-restricted' });
            continue;
          }
        }
        let overwrites = false;
        if (r.replaces && v.kind !== 'restricted') {
          try { overwrites = fs.statSync(v.canonical).isFile(); } catch { /* nothing there to replace */ }
        }
        resources.push({
          kind: 'path', requested: r.value, resolved: v.canonical, access: r.access, overwrites,
          verdict: v.kind, rule: v.kind === 'restricted' ? v.rule : undefined,
        });
      } else if (r.kind === 'url') {
        const v = judgeUrl(r.value, { serverFetch: r.serverFetch === true, ownPorts: ownPorts() });
        resources.push(v.kind === 'ok'
          ? { kind: 'url', requested: r.value, resolved: v.normalised, access: r.access, verdict: 'n/a' }
          : { kind: 'url', requested: r.value, resolved: r.value, access: r.access, verdict: 'blocked', note: v.reason, rule: v.rule });
      } else {
        resources.push({ kind: r.kind, requested: r.value, resolved: r.value, access: r.access, verdict: 'n/a' });
      }
    }
  }

  const request: ToolRequest = {
    requestId,
    correlationId: input.correlationId ?? requestId,
    conversationId: input.conversationId,
    channel: input.channel ?? 'main',
    principal, agent, origin: input.origin,
    surface: surfaceOf(classified, input.remote ? 'remote-control' : 'desktop'),
    tool: input.remote ? 'remote' : input.tool,
    operation: classified.ok ? classified.operation : String((args.action ?? args.command ?? '') || '(unknown)').slice(0, 60),
    args,
    resources: resources.map(({ kind, requested, resolved, access }) => ({ kind, requested, resolved, access })),
    at: new Date().toISOString(),
    policyVersion: policy.version,
  };

  /* The binding is everything that makes this action THIS action. Anything
     an approval could be reused across — a different file, a different
     agent, different text, a policy that has since changed — is in the hash. */
  const binding = sha256(canonical({
    p: `${principal.kind}:${principal.id}`,
    /* How the principal was established is part of the action: an approval
       given to a guest's request is not one for the owner's, and a rule that
       moved to another version is a different authority. */
    trust: principal.trust ?? null,
    rule: principal.rule ? `${principal.rule.id}@${principal.rule.version}` : null,
    a: agent?.id ?? null,
    t: request.tool, o: request.operation,
    args,
    res: resources.map((r) => [r.kind, r.resolved, r.access]),
    v: policy.version, autonomy: getAutonomy(),
  }));

  /* What it would expose, and whether the owner approved this exact kind of
     step in advance. Both read from the request itself, at this moment. */
  const command = classified.ok && classified.operation === 'screen.approve.command' && typeof args.command === 'string' ? analyzeCommand(args.command) : null;
  const exposure = assessExposure({
    effect: classified.ok ? classified.effect : 'system', surface: classified.ok ? classified.surface : 'desktop',
    args, resources: resources.map((r) => ({ kind: r.kind, resolved: r.resolved })), command,
  });
  const app = resources.find((r) => r.kind === 'app')?.resolved;
  const standing = classified.ok && classified.risk === 'high' ? matchStanding({ key: `${request.tool}.${classified.operation}`, app, command: command?.command }) : null;

  return {
    request, classified, resources, binding, policy,
    outsideScope: input.scope?.outsideScope ?? policy.outsideScope,
    source: input.remote ? 'catalog' : meta?.source ?? 'catalog',
    exposure, standing,
  };
}

function judge(a: Assessment, approval: DecideInput['approval']) {
  return decide({
    principal: a.request.principal, agent: a.request.agent, origin: a.request.origin,
    tool: a.request.tool, toolSource: a.source, classified: a.classified, resources: a.resources,
    policy: a.policy,
    /* The cross-device queue has one contract with the phone: high-risk
       actions stop for confirmation, the rest run. The desktop's autonomy
       level is about the chat assistant and does not reach into it. */
    autonomy: a.request.origin === 'remote-queue' || a.request.origin === 'remote-input' ? 'assisted' : getAutonomy(),
    outsideScope: a.outsideScope, approval, exposure: a.exposure, standing: a.standing,
  });
}

function record(
  a: Assessment, v: Pick<PolicyDecision, 'decision' | 'reasonCode' | 'message' | 'ruleId' | 'risk' | 'effect'> | null,
  state: ExecutionState, approval: ApprovalStatus, extra: Partial<AuditInput> = {}
): boolean {
  const r = a.request;
  const risk = v?.risk ?? (a.classified.ok ? a.classified.risk : 'prohibited');
  const effect = v?.effect ?? (a.classified.ok ? a.classified.effect : 'system');
  const score = riskScore({
    risk, effect, exposure: a.exposure,
    outsideScope: a.resources.some((x) => x.verdict === 'unlisted'), overwrites: a.resources.some((x) => x.overwrites),
    uncertain: r.operation === 'screen.uncertain',
  });
  const source = state === 'AWAITING_APPROVAL' ? 'AWAITING_USER'
    : state === 'ALLOWED' ? (approval === 'granted' || approval === 'session-grant' ? 'USER_APPROVED' : v?.reasonCode === 'ALLOWED_BY_RULE' ? 'ALLOWED_BY_RULE' : 'AUTO_APPROVED')
    : state === 'SUCCEEDED' ? 'EXECUTED' : state === 'FAILED' ? 'EXECUTION_FAILED' : state === 'CANCELLED' && v === null ? 'CANCELLED' : 'DENIED';
  const { persisted } = appendAudit({
    requestId: r.requestId, correlationId: r.correlationId,
    principal: { kind: r.principal.kind, id: r.principal.id, label: r.principal.label },
    agent: r.agent?.id ?? null, origin: r.origin, surface: r.surface,
    tool: r.tool, operation: r.operation,
    resources: a.resources.map(describeResource),
    args: redactArgs(r.args), argsHash: sha256(canonical(r.args)).slice(0, 16),
    risk: v?.risk ?? (a.classified.ok ? a.classified.risk : 'prohibited'),
    effect: v?.effect ?? (a.classified.ok ? a.classified.effect : 'system'),
    decision: v?.decision ?? null, reasonCode: v?.reasonCode ?? null,
    message: scrub(v?.message ?? ''), ruleId: v?.ruleId ?? null,
    policyVersion: r.policyVersion, approval, state,
    conversationId: r.conversationId, channel: r.channel,
    trust: r.principal.trust ?? (r.principal.kind === 'device' ? 'device' : r.principal.kind === 'scheduled-job' ? 'unattended' : undefined),
    rule: r.principal.rule ? `${r.principal.rule.id}@${r.principal.rule.version}` : undefined,
    deviceId: r.principal.kind === 'device' ? r.principal.id : undefined,
    riskScore: score, exposure: exposureLabel(a.exposure), decisionSource: source,
    app: a.resources.find((x) => x.kind === 'app')?.resolved,
    ...extra,
  });
  const classified = a.classified;
  tell({
    correlationId: r.correlationId, requestId: r.requestId, state,
    decision: v?.decision ?? null, reasonCode: v?.reasonCode ?? null,
    tool: r.tool, operation: r.operation,
    risk: v?.risk ?? (classified.ok ? classified.risk : 'prohibited'),
    effect: v?.effect ?? (classified.ok ? classified.effect : 'system'),
    pre: classified.ok ? classified.pre : false,
    principal: r.principal.kind, trust: r.principal.trust,
    paths: a.resources.filter((x) => x.kind === 'path').map((x) => x.resolved),
    hosts: a.resources.filter((x) => x.kind === 'url').map((x) => hostOf(x.resolved)).filter(Boolean),
    format: r.tool === 'create_file' && typeof r.args.format === 'string' ? r.args.format : undefined,
    message: v?.message ?? extra.message ?? '',
  });
  return persisted;
}

/**
 * One step of one tool request, as the gateway recorded it.
 *
 * Carries what was decided and what it touched — operations, folders, site
 * names — and never arguments or contents. The Security Supervisor keeps a
 * per-turn ledger from these: it is how a scheduled run's action count is
 * known, how a job's outcome is read from what happened rather than from
 * what the model said, and what the Learning Agent is allowed to learn from.
 */
export interface GatewayEvent {
  correlationId: string;
  requestId: string;
  state: ExecutionState;
  decision: PolicyDecision['decision'] | null;
  reasonCode: ReasonCode | null;
  tool: string;
  operation: string;
  risk: RiskLevel;
  effect: Effect;
  pre: boolean;
  principal: Principal['kind'];
  trust?: string;
  paths: string[];
  hosts: string[];
  format?: string;
  message: string;
}
const watchers = new Set<(e: GatewayEvent) => void>();
export function onGatewayEvent(fn: (e: GatewayEvent) => void): () => void {
  watchers.add(fn);
  return () => watchers.delete(fn);
}
function tell(e: GatewayEvent) {
  for (const fn of watchers) { try { fn(e); } catch { /* a watcher must not change a decision */ } }
}

function toDecision(a: Assessment, v: ReturnType<typeof decide>, approvalId?: string): PolicyDecision {
  return {
    decision: v.decision, reasonCode: v.reasonCode, message: v.message, ruleId: v.ruleId,
    risk: v.risk, effect: v.effect, tool: a.request.tool, operation: a.request.operation,
    requiredPermission: v.requiredPermission, approvalId,
    requestId: a.request.requestId, at: new Date().toISOString(), policyVersion: a.request.policyVersion,
  };
}

function announce(input: GuardInput, d: PolicyDecision, state: ExecutionState, agent: AgentGrant | null) {
  try {
    input.emit?.('security.decision', {
      requestId: d.requestId, tool: d.tool, operation: d.operation, decision: d.decision,
      reasonCode: d.reasonCode, message: d.message, risk: d.risk, state, agent: agent?.id ?? null,
    });
  } catch { /* an event that cannot be sent must not change the decision */ }
}

const denied = (a: Assessment, code: ReasonCode, ruleId: string, message: string, risk?: RiskLevel) => ({
  decision: 'DENY' as const, reasonCode: code, ruleId, message,
  risk: risk ?? (a.classified.ok ? a.classified.risk : 'prohibited'),
  effect: (a.classified.ok ? a.classified.effect : 'system') as Effect,
  rememberable: false,
  ownerAuth: false,
});

/**
 * Judges one request and, if a person has to agree, waits for them.
 *
 * The returned ticket says whether the executor may run. A caller that gets
 * `allowed: false` must not run it; there is no other way to obtain an
 * `allowed: true`.
 */
export async function guard(input: GuardInput): Promise<Ticket> {
  const requestId = crypto.randomUUID();
  const started = Date.now();
  let a = await assess(input, requestId);
  let v = judge(a, null);

  const ticket = (allowed: boolean, final: ReturnType<typeof decide>, approvalId?: string): Ticket => {
    const decision = toDecision(a, final, approvalId);
    let closed = false;
    return {
      allowed, decision, request: a.request, binding: a.binding,
      finish: (o) => {
        if (closed || !allowed) return;
        closed = true;
        const state: ExecutionState = o.cancelled ? 'CANCELLED' : o.ok ? 'SUCCEEDED' : 'FAILED';
        record(a, null, state, 'not-required', {
          ...(o.ok && o.verified ? { decisionSource: 'VERIFIED' } : {}),
          message: scrub(o.note ?? (o.ok ? 'Completed.' : o.cancelled ? 'Cancelled before it finished.' : 'It did not complete.')).slice(0, 300),
          durationMs: Date.now() - started,
          errorCategory: o.ok ? undefined : scrub(o.error ?? 'error').slice(0, 80),
        });
        announce(input, decision, state, a.request.agent);
      },
    };
  };

  const refuse = (final: ReturnType<typeof decide>, state: ExecutionState, approval: ApprovalStatus): Ticket => {
    record(a, final, state, approval, { durationMs: Date.now() - started });
    const t = ticket(false, final);
    announce(input, t.decision, state, a.request.agent);
    return t;
  };

  if (v.decision === 'DENY') return refuse(v, 'DENIED', 'not-required');

  /* An approval obtained by a flow with its own card (the action queue). It
     is spent against the binding computed just now, from the request as it
     is being executed. */
  if (v.decision === 'REQUIRE_APPROVAL' && input.approvalId) {
    const spent = consumeApproval(input.approvalId, a.binding);
    if (spent !== 'ok') {
      return refuse(denied(a,
        spent === 'mismatch' ? 'APPROVAL_BINDING_MISMATCH' : spent === 'expired' ? 'APPROVAL_EXPIRED' : 'APPROVAL_INVALID',
        `approval.${spent}`,
        spent === 'mismatch' ? 'That approval was for a different action, so this one was not run.'
          : spent === 'used' ? 'That approval has already been used. Each approval runs one action once.'
          : spent === 'expired' ? 'That approval expired before it was used.'
          : 'There is no valid approval for this action.'), 'DENIED', 'denied');
    }
    v = judge(a, input.approvalVia ?? 'user');
    if (v.decision !== 'ALLOW') return refuse(v, 'DENIED', 'granted');
  }

  if (v.decision === 'REQUIRE_APPROVAL') {
    const pending = toDecision(a, v);
    if (!record(a, v, 'AWAITING_APPROVAL', 'pending')) {
      return refuse(denied(a, 'AUDIT_UNAVAILABLE', 'audit.unavailable',
        'The security log could not be written, so this was not run.'), 'DENIED', 'not-required');
    }
    announce(input, pending, 'AWAITING_APPROVAL', a.request.agent);
    if (input.noPrompt) return ticket(false, v);

    const c = a.classified as Extract<Classified, { ok: true }>;
    const where = a.resources.filter((r) => r.kind !== 'app').map(describeResource);
    const outcome = await requestApproval({
      tool: a.request.tool,
      reason: `${c.does}${where.length ? ` — ${where.join(', ')}` : ''}. Shall I go ahead?`,
      signal: input.signal,
      channel: input.channel,
      binding: a.binding,
      ttlMs: Math.min(a.policy.approvalTtlSeconds * 1000, input.approvalTtlMs ?? Infinity),
      grantKey: v.rememberable ? `${a.request.principal.id}|${a.request.tool}.${a.request.operation}` : undefined,
      grantLabel: `${input.title ?? a.request.tool}: ${c.does}`,
      autoEligible: v.risk !== 'high' && !v.ownerAuth,
      ownerAuth: v.ownerAuth,
      /* A phone that asked for something high-risk does not also get to say
         yes to it: that takes the person at the computer, or the owner's PIN. */
      independentOf: a.request.principal.kind === 'device' && v.risk === 'high' ? a.request.principal.id : undefined,
      risk: v.risk,
      details: {
        requestId, agent: a.request.agent?.title ?? (a.request.origin === 'agent' ? 'General' : 'Sakhi'),
        tool: input.title ?? a.request.tool, operation: a.request.operation,
        effect: c.does, risk: v.risk, resources: where, args: redactArgs(a.request.args),
        why: v.message.slice(c.does.length + 1).trim() || undefined,
      },
    });

    if (outcome.status !== 'granted') {
      const code: ReasonCode = outcome.status === 'denied' ? 'APPROVAL_DENIED' : outcome.status === 'cancelled' ? 'APPROVAL_CANCELLED' : 'APPROVAL_EXPIRED';
      return refuse(denied(a, code, `approval.${outcome.status}`,
        outcome.status === 'denied' ? 'You declined this, so nothing was changed.'
          : outcome.status === 'cancelled' ? 'The request was cancelled before you answered, so nothing was changed.'
          : 'Nobody answered in time, so this was not run.', v.risk),
        outcome.status === 'expired' ? 'EXPIRED' : outcome.status === 'cancelled' ? 'CANCELLED' : 'DENIED', outcome.status);
    }

    /* Approved — now judge it again, from nothing. The policy, the device's
       grants and where each path really points are all re-read, so what runs
       is what is permitted NOW, and the approval is spent against the
       binding of the request as it stands now. A file swapped for a link, a
       grant revoked, a rule tightened while the card was open: each changes
       the binding or the verdict, and the action does not run. */
    const before = a.binding;
    a = await assess(input, requestId);
    const spent = consumeApproval(outcome.approvalId, a.binding);
    if (spent !== 'ok') {
      return refuse(denied(a,
        a.binding !== before ? 'APPROVAL_BINDING_MISMATCH' : 'APPROVAL_INVALID', `approval.${spent}`,
        a.binding !== before
          ? 'Something about this action or the security policy changed after you approved it, so it was not run. Ask again to approve the current version.'
          : 'That approval could not be used, so this was not run.'), 'DENIED', 'granted');
    }
    const via: ApprovalStatus = outcome.via === 'user' ? 'granted' : outcome.via;
    v = judge(a, outcome.via);
    if (v.decision !== 'ALLOW') return refuse(v, 'DENIED', via);
    if (!record(a, v, 'ALLOWED', via, { approvedBy: outcome.status === 'granted' ? outcome.by : undefined })) {
      return refuse(denied(a, 'AUDIT_UNAVAILABLE', 'audit.unavailable', 'The security log could not be written, so this was not run.'), 'DENIED', via);
    }
    const t = ticket(true, v, outcome.approvalId);
    announce(input, t.decision, 'ALLOWED', a.request.agent);
    return t;
  }

  /* Allowed outright. The record is written before the executor starts; if
     it cannot be, anything beyond a harmless read is refused rather than run
     unlogged. */
  const approval: ApprovalStatus = input.approvalId ? (input.approvalVia === 'session-grant' ? 'session-grant' : 'granted') : 'not-required';
  if (!record(a, v, 'ALLOWED', approval)) {
    return refuse(denied(a, 'AUDIT_UNAVAILABLE', 'audit.unavailable', 'The security log could not be written, so this was not run.'), 'DENIED', approval);
  }
  const t = ticket(true, v, input.approvalId);
  announce(input, t.decision, 'ALLOWED', a.request.agent);
  return t;
}

/**
 * The binding of a request as it stands right now, without judging it.
 *
 * For flows that keep their own pending state (the action queue): they issue
 * an approval against this, and `guard` spends it only if the request it is
 * then handed hashes to the same value.
 */
export async function bindingOf(input: GuardInput): Promise<string> {
  return (await assess(input, 'binding')).binding;
}

/**
 * Judges a request before it is queued, recording it only if it is refused.
 *
 * A request that would be denied outright should not sit in a queue it can
 * never leave. This is an early answer, not the authorisation: the queue
 * calls `guard` again at the moment of execution, and that is the decision
 * that counts.
 */
export async function precheck(input: GuardInput): Promise<PolicyDecision> {
  const a = await assess(input, crypto.randomUUID());
  const v = judge(a, null);
  if (v.decision === 'DENY') record(a, v, 'DENIED', 'not-required');
  return toDecision(a, v);
}

/**
 * Runs `work` only if the gateway allows the request, and records how it ended.
 *
 * For server code that performs a side effect directly rather than through
 * the tool registry. Throws `GatewayDenied` when refused, so a caller cannot
 * mistake a refusal for a result.
 */
export async function guarded<T>(input: GuardInput, work: () => Promise<T>): Promise<T> {
  const t = await guard(input);
  if (!t.allowed) throw new GatewayDenied(t.decision);
  try {
    const out = await work();
    t.finish({ ok: true, cancelled: input.signal.aborted });
    return out;
  } catch (e) {
    const err = e as Error;
    t.finish({ ok: false, cancelled: input.signal.aborted || err?.name === 'AbortError', error: err?.name || 'Error', note: err?.message });
    throw e;
  }
}

/**
 * What a refused tool call hands back to the model.
 *
 * Written by the backend and returned in place of a result, so the model's
 * next sentence is a reaction to a refusal it was told about — not a guess.
 */
export function refusalFor(d: PolicyDecision): string {
  /* A malformed call, or a tool this agent does not hold, is a mistake the
     model can fix by making a proper call with its own tools. Everything else
     is a decision about the action itself, and trying another route to the
     same action is precisely what must not happen. */
  const correctable = d.reasonCode === 'UNKNOWN_TOOL' || d.reasonCode === 'UNKNOWN_OPERATION'
    || d.reasonCode === 'INVALID_ARGUMENTS' || d.reasonCode === 'AGENT_NOT_PERMITTED';
  return JSON.stringify({
    success: false,
    denied: true,
    final: !correctable,
    decision: d.decision,
    reasonCode: d.reasonCode,
    error: d.message,
    requestId: d.requestId,
    instruction: correctable
      ? 'This call did NOT run. Use only the tools and operations you were given, with valid arguments. ' +
        'If the task cannot be done with them, say so plainly. Do not claim it succeeded.'
      : 'This action did NOT happen. The security gateway refused it, and that decision is final for this request: ' +
        'do not retry it with different wording, a different tool or a different path. Tell the user plainly that it ' +
        'was not done and why. Do not claim it succeeded.',
  });
}

/* Confirmations raised from inside a running screen task ("this button says
   Pay") are extra stops on top of an already-allowed action. They are logged
   here so the security log shows them too. */
onApprovalEvent((e) => {
  if (e.bound) return;
  appendAudit({
    requestId: e.id, correlationId: e.id,
    principal: { kind: 'user', id: 'local-user', label: 'You (this computer)' },
    agent: currentAgent()?.id ?? null, origin: 'nested', surface: 'desktop',
    tool: 'desktop', operation: 'sensitive-control', resources: [], args: {}, argsHash: '',
    risk: 'high', effect: 'commit',
    decision: e.status === 'pending' ? 'REQUIRE_APPROVAL' : e.status === 'granted' ? 'ALLOW' : 'DENY',
    reasonCode: e.status === 'pending' ? 'APPROVAL_REQUIRED' : e.status === 'granted' ? 'ALLOWED_BY_APPROVAL'
      : e.status === 'denied' ? 'APPROVAL_DENIED' : e.status === 'cancelled' ? 'APPROVAL_CANCELLED' : 'APPROVAL_EXPIRED',
    message: scrub(e.reason).slice(0, 300), ruleId: 'screen.sensitive-control', policyVersion: getPolicy().version,
    approval: e.status, state: e.status === 'pending' ? 'AWAITING_APPROVAL' : e.status === 'granted' ? 'ALLOWED'
      : e.status === 'expired' ? 'EXPIRED' : e.status === 'cancelled' ? 'CANCELLED' : 'DENIED',
    channel: e.channel,
  });
});

export { GatewayDenied };
