import { useCallback, useEffect, useState } from 'react';
import { API_BASE } from '../api';

/**
 * The desktop's bindings for /api/trust — who Sakhi listens to and what it
 * may do alone.
 *
 * Every function here asks the backend; none of them decides anything. The
 * PIN is passed to exactly one place (`verify`, and the two PIN routes),
 * straight from the field it was typed into, and is never kept: what comes
 * back and is held instead is a `proof` — single-use, a minute long, good
 * for the one purpose it was asked for.
 */

export type TrustState =
  | 'UNPROTECTED' | 'PIN_SET' | 'SPEAKER_CHECK' | 'OWNER_SESSION' | 'GUEST_SESSION'
  | 'AUTHENTICATION_REQUIRED' | 'LOCKED';

export interface GuestScope {
  tools: string[]; roots: string[]; apps: string[]; allowWrites: boolean; autoLowRisk: boolean;
  memory: boolean; schedule: boolean; external: 'deny' | 'confirm';
}

export interface PendingRequest { id: string; reason: string; via: 'keyboard' | 'voice'; expiresAt: number; createdAt: number; preview: string; message: string }
export interface PendingApproval { id: string; tool: string; channel: string; ownerAuth: boolean; risk: string; reason: string; expiresAt: number }

export interface TrustStatus {
  state: TrustState;
  protection: boolean;
  ownerOnlyVoice: boolean;
  storage: 'ok' | 'none' | 'unavailable';
  pin: { configured: boolean; kind: 'pin' | 'passcode' | null; hasRecovery: boolean; setAt: string | null; retryAfterMs: number };
  locked: boolean;
  ownerSession: { method: 'pin' | 'mobile'; startedAt: number; expiresAt: number } | null;
  ownerSessionMinutes: number;
  guest: { id: string; startedAt: number; expiresAt: number; startedBy: string; scope: GuestScope } | null;
  voice: { available: boolean; unavailableReason?: string; model?: string; enrolled: boolean; enrolledAt?: string; samples?: number; storage: string };
  pending: PendingRequest[];
  guestOffer?: string[];
  settings?: { ownerOnlyVoice: boolean; ownerSessionMinutes: number; pendingRequestSeconds: number; requireRule: boolean };
  approvals?: PendingApproval[];
}

export interface RuleSpec {
  name: string; kind: 'workflow' | 'preference';
  trigger: { type: 'manual' } | { type: 'schedule'; time: string; repeat: 'daily' | 'weekly' };
  objective: string; outcome: string; agents: string[]; operations: string[]; paths: string[]; hosts: string[] | '*';
  external: boolean; maxRisk: 'low' | 'medium'; confirm: 'never' | 'writes' | 'always';
  limits: { maxActions: number; maxMinutes: number; maxRetries: number };
  onFailure: 'pause' | 'notify'; preconditions: string[]; expiresAt: string | null;
}
export interface RuleVersion {
  version: number; spec: RuleSpec; createdAt: string; author: { kind: string; id: string; label: string };
  change: string; expands: string[]; approval: null | { by: string; at: string; method: string };
}
export interface Rule {
  id: string; state: string; versions: RuleVersion[]; approvedVersion: number | null; pendingVersion: number | null;
  reason: string; prohibited: string[]; data: string;
  provenance: { source: string; observations: string[] };
  stats: { runs: number; succeeded: number; failed: number; consecutiveFailures: number; lastRunAt?: string; lastResult?: string };
  history: { at: string; event: string; by: string; detail?: string }[];
  createdAt: string; updatedAt: string;
}

export interface AutonomyJob {
  id: string; title: string; status: string; runAt: string; repeat: string | null; startedAt?: string; finishedAt?: string;
  result?: string; evidence?: { allowed: number; succeeded: number; failed: number; denied: number; effects: number };
  waiting?: { operation: string; reason: string }; attempt: number; ruleId?: string; ruleVersion?: number; ruleName?: string;
}
export interface AutonomyView {
  jobs: AutonomyJob[];
  scheduled: { allowControl: boolean; allowWrites: boolean; allowCommit: boolean; requireRule: boolean; ruleChoice: 'unset' | 'made' };
  approvals: PendingApproval[];
  decisions: { at: string; tool: string; operation: string; decision: string | null; reasonCode: string | null; message: string; state: string }[];
}

export class TrustError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly retryAfterMs?: number) {
    super(message);
    this.name = 'TrustError';
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`${API_BASE}/api/trust${path}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new TrustError('Sakhi\'s backend is not reachable.', 0);
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new TrustError(j.error ?? `That did not work (${r.status}).`, r.status, j.code, j.retryAfterMs);
  return j as T;
}

export const trustApi = {
  status: () => call<TrustStatus>('GET', '/status'),

  /** Checks the PIN for one named purpose. The PIN is not kept; the proof is what is used next. */
  verify: (pin: string, purpose: string) => call<{ ok: true; proof: string }>('POST', '/auth/verify', { pin, purpose }),
  setPin: (pin: string, auth: { currentPin?: string; recoveryCode?: string } = {}) =>
    call<{ ok: true; recoveryCode?: string }>('POST', '/pin', { pin, ...auth }),
  removePin: (currentPin: string) => call<{ ok: true }>('DELETE', '/pin', { currentPin }),

  lock: () => call<{ ok: boolean }>('POST', '/lock'),
  unlock: (proof: string) => call<{ ok: boolean }>('POST', '/unlock', { proof }),
  endSession: () => call<{ ok: boolean }>('POST', '/session/end'),
  setVoiceOnly: (enabled: boolean, proof?: string) => call<{ ok: boolean; status: TrustStatus }>('POST', '/voice-only', { enabled, proof }),

  /** Releases a held request. The chat is told a turn is starting, so the answer lands in the conversation. */
  async resumePending(id: string, proof: string, unlock = false) {
    window.dispatchEvent(new Event('sakhi:turn-starting'));
    try { return await call<{ accepted: boolean; requestId: string | null; message: string }>('POST', `/pending/${id}/resume`, { proof, unlock }); }
    catch (e) { window.dispatchEvent(new Event('sakhi:turn-aborted')); throw e; }
  },
  cancelPending: (id: string) => call<{ ok: boolean }>('POST', `/pending/${id}/cancel`),

  startGuest: (proof: string, minutes: number, scope: Partial<GuestScope>) => call<{ ok: boolean }>('POST', '/guest/start', { proof, minutes, scope }),
  endGuest: () => call<{ ok: boolean }>('POST', '/guest/end'),

  beginEnroll: (proof?: string) => call<{ enrollmentId: string; needed: number; sentences: string[] }>('POST', '/voice/enroll/begin', { proof }),
  async addSample(enrollmentId: string, pcm: Float32Array): Promise<{ accepted: number; needed: number }> {
    const r = await fetch(`${API_BASE}/api/trust/voice/enroll/sample?id=${encodeURIComponent(enrollmentId)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: pcm.slice().buffer,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new TrustError(j.error ?? 'That sample could not be used.', r.status, j.code);
    return j;
  },
  finishEnroll: (enrollmentId: string) => call<{ ok: boolean }>('POST', '/voice/enroll/finish', { enrollmentId }),
  cancelEnroll: () => call<{ ok: boolean }>('POST', '/voice/enroll/cancel'),
  deleteVoice: (proof?: string) => call<{ ok: boolean }>('DELETE', '/voice/profile', { proof }),
  installVoiceModel: () => call<{ ok: boolean }>('POST', '/voice/model'),

  rules: () => call<{ available: boolean; rules: Rule[]; observations: number; protected: boolean }>('GET', '/rules'),
  createRule: (spec: Partial<RuleSpec>) => call<{ rule: Rule }>('POST', '/rules', { spec }),
  editRule: (id: string, spec: Partial<RuleSpec>) => call<{ rule: Rule; applied: boolean; expands: string[] }>('PATCH', `/rules/${id}`, { spec }),
  approveRule: (id: string, version: number, proof?: string) => call<{ rule: Rule }>('POST', `/rules/${id}/approve`, { version, proof }),
  rollbackRule: (id: string, version: number, proof?: string) => call<{ rule: Rule }>('POST', `/rules/${id}/rollback`, { version, proof }),
  resumeRule: (id: string, proof?: string) => call<{ rule: Rule }>('POST', `/rules/${id}/resume`, { proof }),
  rejectRule: (id: string) => call<{ rule: Rule }>('POST', `/rules/${id}/reject`),
  suspendRule: (id: string) => call<{ rule: Rule }>('POST', `/rules/${id}/suspend`),
  revokeRule: (id: string) => call<{ rule: Rule }>('POST', `/rules/${id}/revoke`),
  runRule: (id: string) => call<{ job: AutonomyJob }>('POST', `/rules/${id}/run`),
  scanRules: () => call<{ suggested: Rule[]; skipped: { text: string; why: string }[] }>('POST', '/rules/scan'),
  clearLearning: () => call<{ ok: boolean }>('DELETE', '/learning/observations'),

  autonomy: () => call<AutonomyView>('GET', '/autonomy'),
  /** The owner's choice: must an unattended task have an approved rule? Turning it off takes the PIN. */
  setRuleChoice: (requireRule: boolean, proof?: string) => call<{ ok: boolean }>('POST', '/autonomy/choice', { requireRule, proof }),
  cancelJob: (id: string) => call<{ ok: boolean }>('POST', `/autonomy/jobs/${id}/cancel`),
  rerunJob: (id: string) => call<{ accepted: boolean }>('POST', `/autonomy/jobs/${id}/rerun`),
};

/* ─── LIVE STATUS ───────────────────────────────────────────────────────
   The event stream announces every change (`trust.changed`); the one socket
   the app already holds re-broadcasts those as a window event so any number
   of components can listen without opening connections of their own. A slow
   poll underneath covers a missed event. */

export const TRUST_EVENT = 'sakhi:trust';
export interface TrustEventDetail { type: 'trust.changed' | 'trust.auth_required'; payload: any }

export function useTrust(): { status: TrustStatus | null; refresh: () => Promise<void>; error: string | null } {
  const [status, setStatus] = useState<TrustStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try { setStatus(await trustApi.status()); setError(null); }
    catch (e) { setError((e as Error).message); }
  }, []);

  useEffect(() => {
    void refresh();
    const onEvent = () => { void refresh(); };
    window.addEventListener(TRUST_EVENT, onEvent);
    const t = setInterval(() => { if (!document.hidden) void refresh(); }, 15_000);
    return () => { window.removeEventListener(TRUST_EVENT, onEvent); clearInterval(t); };
  }, [refresh]);

  return { status, refresh, error };
}

/** What each state is called, and the sentence under it. */
export const STATE_COPY: Record<TrustState, { label: string; line: string; tone: 'ok' | 'warn' | 'off' | 'guest' }> = {
  UNPROTECTED: { label: 'Not set up', line: 'No PIN yet. Sakhi takes every request at this computer as yours.', tone: 'off' },
  PIN_SET: { label: 'PIN set', line: 'Your PIN guards the lock and approvals. Voices are not being checked.', tone: 'ok' },
  SPEAKER_CHECK: { label: 'Owner-only voice', line: 'Each spoken request is checked against your voice. Typing is trusted.', tone: 'ok' },
  OWNER_SESSION: { label: 'Owner session', line: 'You verified with your PIN. Spoken requests are yours for now.', tone: 'ok' },
  GUEST_SESSION: { label: 'Guest Voice Mode', line: 'Someone else may talk to Sakhi, inside the scope you chose.', tone: 'guest' },
  AUTHENTICATION_REQUIRED: { label: 'Verify it\'s you', line: 'A request is waiting for your PIN. Nothing has been run.', tone: 'warn' },
  LOCKED: { label: 'Locked', line: 'Sakhi is not taking requests until you unlock it.', tone: 'warn' },
};
