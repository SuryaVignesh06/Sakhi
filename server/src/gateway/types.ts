/**
 * The Secure Tool Gateway's vocabulary.
 *
 * Every tool invocation — whichever agent, route, queue or scheduled job it
 * came from — is normalised into a `ToolRequest`, judged into a
 * `PolicyDecision`, and written to the audit log as `AuditRecord`s. Nothing in
 * these shapes is filled in by a model: the principal, the agent and its
 * grants are resolved by server code from the session the request arrived on.
 */

export type Decision = 'ALLOW' | 'REQUIRE_APPROVAL' | 'DENY';

/** `prohibited` is not a level of caution — it is a refusal no approval lifts. */
export type RiskLevel = 'low' | 'medium' | 'high' | 'prohibited';

/**
 * What an operation does to the world. Risk says how bad a mistake would be;
 * effect says what kind of thing is happening, which is what the autonomy
 * setting is expressed in.
 *
 *   read      observes, changes nothing
 *   open      raises a window, navigates, plays — visible and reversible
 *   control   clicks, types, presses keys inside an app or page
 *   write     creates or modifies data
 *   commit    hands data to something outside: submit, send, publish
 *   destroy   deletes, moves, overwrites
 *   system    changes machine or security state, or runs a program
 *   interact  talks to the user and nothing else
 */
export type Effect =
  | 'read' | 'open' | 'control' | 'write' | 'commit' | 'destroy' | 'system' | 'interact';

export type Surface =
  | 'browser' | 'desktop' | 'filesystem' | 'terminal' | 'clipboard' | 'apps' | 'media'
  | 'memory' | 'research' | 'create' | 'connected-app' | 'custom-tool' | 'remote-control'
  | 'local-intent' | 'interaction' | 'demo' | 'trust';

export type PrincipalKind = 'user' | 'device' | 'scheduled-job' | 'guest' | 'unauthenticated';

/**
 * How the person behind a desktop request was established.
 *
 *   owner        typed at this computer, or inside a session opened with the PIN
 *   owner-voice  spoken, and matched to the enrolled voice — a convenience
 *                signal, never enough on its own for a high-risk action
 *   guest        spoken by someone else while Guest Voice Mode is on
 */
export type TrustLevel = 'owner' | 'owner-voice' | 'guest';

/** What a guest session may reach. Set by the owner when it is started. */
export interface GuestScope {
  /** Tool names a guest request may use. Empty means conversation only. */
  tools: string[];
  /** Folders a guest request may read (and write, with `allowWrites`). */
  roots: string[];
  /** Applications a guest may open or control. Empty means none. */
  apps: string[];
  allowWrites: boolean;
  /** Whether read-only and "open" actions run without the owner. */
  autoLowRisk: boolean;
  /** Whether the owner's stored memory and past conversations are visible. */
  memory: boolean;
  /** Whether a guest may put work on the clock. */
  schedule: boolean;
  /** Sending or submitting outside this computer: refused, or the owner confirms. */
  external: 'deny' | 'confirm';
}

/**
 * The approved rule a scheduled run is bound to, as it stands at the moment
 * of the decision. `active: false` carries why, so the refusal can say.
 */
export interface RuleBinding {
  id: string;
  version: number;
  name: string;
  active: boolean;
  why?: string;
  operations: string[];
  paths: string[];
  /** Host names, or '*' for any public address. */
  hosts: string[] | '*';
  maxRisk: 'low' | 'medium';
  /** Whether writes and sends inside the rule run unattended, or wait for the owner. */
  confirm: 'never' | 'writes' | 'always';
  maxActions: number;
  /** Actions this run has already been allowed. */
  used: number;
  /** Set once the run's time limit has passed. */
  overtime: boolean;
}

/** Who is behind a request. Built by `principal.ts`, never by a caller's say-so. */
export interface Principal {
  kind: PrincipalKind;
  /** Stable id: 'local-user', a device id, or a job id. */
  id: string;
  label: string;
  /** Device principals only: the scopes the desktop granted that device. */
  scopes?: Record<string, boolean>;
  /** Whether a person is there to answer an approval card. */
  interactive: boolean;
  /**
   * The owner's request was running when Sakhi locked. `locked`: still locked —
   * it may read and compute, nothing more. `interrupted`: unlocked again —
   * anything consequential needs a fresh yes.
   */
  lockState?: 'locked' | 'interrupted';
  /** How a desktop principal was established. Absent for devices and jobs. */
  trust?: TrustLevel;
  /** Guest principals only: the scope the owner granted, re-read per decision. */
  guest?: GuestScope;
  /** Scheduled-job principals only: the rule this run is bound to. */
  rule?: RuleBinding;
  /**
   * An approval for this principal must be given by the authenticated owner
   * (the PIN, or a paired device permitted to approve), not by whoever can
   * reach the card.
   */
  ownerApproval?: boolean;
  /**
   * Unauthenticated principals only: the specific reason — Sakhi was locked,
   * the guest session ended — so the refusal says what actually happened.
   */
  refusal?: { code: ReasonCode; message: string };
}

/** The specialist a request is running under, and what it was granted. */
export interface AgentGrant {
  id: string;
  title: string;
  /** Tool names this agent may call. `'*'` only for the generalist. */
  tools: ReadonlySet<string> | '*';
  /** Whether connected-app tools are part of its grant. */
  connectionTools: boolean;
}

/** Where a request came from inside the server. */
export type Origin =
  | 'agent'          // a model issued the tool call
  | 'router'         // deterministic server code chose the tool from the user's words
  | 'local-intent'   // an exact-phrase on-device command
  | 'remote-queue'   // the cross-device action queue
  | 'recovery'       // a retry after a failed verification
  | 'nested'         // a tool invoking a lower-level action
  | 'remote-input'   // one tap or key from a paired phone's live screen mirror
  | 'demo';

export interface ResourceTarget {
  kind: 'path' | 'url' | 'app' | 'connector' | 'other';
  /** What the caller asked for. */
  requested: string;
  /** Canonical form the decision was made on (real path, normalised URL). */
  resolved: string;
  access: 'read' | 'write' | 'delete' | 'execute';
}

export interface ToolRequest {
  requestId: string;
  correlationId: string;
  conversationId?: string;
  channel: string;
  principal: Principal;
  agent: AgentGrant | null;
  origin: Origin;
  surface: Surface;
  tool: string;
  operation: string;
  args: Record<string, unknown>;
  resources: ResourceTarget[];
  at: string;
  policyVersion: number;
}

export type ReasonCode =
  | 'ALLOWED_BY_POLICY'
  | 'ALLOWED_BY_APPROVAL'
  | 'ALLOWED_BY_SESSION_GRANT'
  | 'APPROVAL_REQUIRED'
  | 'OUTSIDE_APPROVED_SCOPE'
  | 'UNAUTHENTICATED'
  | 'UNKNOWN_TOOL'
  | 'UNKNOWN_OPERATION'
  | 'INVALID_ARGUMENTS'
  | 'PROHIBITED_OPERATION'
  | 'RESTRICTED_RESOURCE'
  | 'RESOURCE_SCOPE_VIOLATION'
  | 'DESTINATION_NOT_ALLOWED'
  | 'AGENT_NOT_PERMITTED'
  | 'DEVICE_SCOPE_MISSING'
  | 'BLOCKED_BY_USER_RULE'
  | 'NEEDS_USER'
  | 'APPROVAL_DENIED'
  | 'APPROVAL_CANCELLED'
  | 'APPROVAL_EXPIRED'
  | 'APPROVAL_INVALID'
  | 'APPROVAL_BINDING_MISMATCH'
  | 'AUDIT_UNAVAILABLE'
  | 'GUEST_SCOPE'
  | 'OWNER_AUTH_REQUIRED'
  | 'LOCKED'
  | 'SESSION_EXPIRED'
  | 'RULE_NOT_ACTIVE'
  | 'RULE_SCOPE_VIOLATION'
  | 'RULE_LIMIT_REACHED'
  | 'DATA_EXPOSURE'
  | 'ALLOWED_BY_RULE';

export interface PolicyDecision {
  decision: Decision;
  reasonCode: ReasonCode;
  /** Written for the person reading the card or the log. */
  message: string;
  /** The rule that decided, e.g. `fs.restricted` or `autonomy.assisted`. */
  ruleId: string;
  risk: RiskLevel;
  effect: Effect;
  tool: string;
  operation: string;
  requiredPermission?: string;
  approvalId?: string;
  requestId: string;
  at: string;
  policyVersion: number;
}

/** Lifecycle of one request, as the audit log and the UI name it. */
export type ExecutionState =
  | 'REQUESTED' | 'VALIDATING' | 'ALLOWED' | 'AWAITING_APPROVAL' | 'DENIED'
  | 'EXECUTING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'EXPIRED';

export type ApprovalStatus =
  | 'not-required' | 'pending' | 'granted' | 'denied' | 'cancelled' | 'expired'
  | 'session-grant' | 'auto';

export interface AuditRecord {
  seq: number;
  id: string;
  requestId: string;
  correlationId: string;
  at: string;
  principal: { kind: PrincipalKind; id: string; label: string };
  agent: string | null;
  origin: Origin;
  surface: Surface;
  tool: string;
  operation: string;
  /** Redacted: paths and hosts, never contents. */
  resources: string[];
  /** Redacted argument summary — see redact.ts. */
  args: Record<string, string>;
  argsHash: string;
  risk: RiskLevel;
  effect: Effect;
  decision: Decision | null;
  reasonCode: ReasonCode | null;
  message: string;
  ruleId: string | null;
  policyVersion: number;
  approval: ApprovalStatus;
  state: ExecutionState;
  durationMs?: number;
  errorCategory?: string;
  conversationId?: string;
  channel?: string;
  /** How the principal was established: a category, never a voice feature. */
  trust?: string;
  /** The approved rule a scheduled run was bound to, as `id@version`. */
  rule?: string;
  /** The paired device a request came from or was confirmed on. */
  deviceId?: string;
  /** 0–100, from gateway/exposure.ts. */
  riskScore?: number;
  /** What would be exposed: none, local, external (+secrets, +personal → destination). */
  exposure?: string;
  /** AUTO_APPROVED · AWAITING_USER · USER_APPROVED · DENIED · EXECUTED · VERIFIED · EXECUTION_FAILED · CANCELLED */
  decisionSource?: string;
  /** The application acted in, for screen actions. */
  app?: string;
  /** How a person's approval arrived: desktop, desktop+pin, phone+pin, voice. Never the PIN. */
  approvedBy?: string;
  /** Hash chain: each record commits to the one before it. */
  prevHash: string;
  hash: string;
}

/** Thrown inside nested executors when the gateway refuses. */
export class GatewayDenied extends Error {
  constructor(readonly decision: PolicyDecision) {
    super(decision.message);
    this.name = 'GatewayDenied';
  }
}
