import { appendAudit } from '../gateway/audit.js';
import { currentAgent, currentTurn } from '../gateway/context.js';
import type { RequestContext } from '../trust/context.js';
import { getPolicy } from '../gateway/policy.js';
import { sha256 } from '../gateway/redact.js';
import type { AppEvent } from './protocol.js';

// The trust layer registers its reader. Keeping this dependency one-way avoids
// loading guest/session hooks while the event hub itself is still initializing.
let contextReader: () => RequestContext | null = () => null;
export function setActivityContextReader(reader: typeof contextReader): void { contextReader = reader; }

/** Persist lifecycle metadata, never transcripts, model output or tool payloads. */
export function recordActivity(event: AppEvent): void {
  if (!/^(conversation\.started|response\.completed|agent\.selected|planner\.stage|tool\.(started|completed|failed)|computer_use\.)/.test(event.type)) return;
  const payload = event.payload as Record<string, unknown>;
  const ctx = contextReader();
  const turn = currentTurn();
  const correlation = ctx?.requestId ?? turn.correlationId ?? sha256(String(payload.taskId ?? payload.conversationId ?? event.channel ?? 'main'));
  const failed = event.type.endsWith('.failed') || payload.verified === false;
  const cancelled = payload.state === 'CANCELLED';
  // Fingerprints permit correlation without retaining potentially private labels.
  const args: Record<string, string> = {};
  for (const key of ['tool', 'agent', 'taskId', 'actionId', 'observationId']) {
    if (typeof payload[key] === 'string') args[`${key}Fingerprint`] = sha256(String(payload[key]));
  }
  if (typeof payload.verified === 'boolean') args.verified = String(payload.verified);
  appendAudit({
    requestId: crypto.randomUUID(), correlationId: String(correlation),
    conversationId: ctx?.conversationId ?? turn.conversationId,
    principal: ctx?.principal ?? (event.channel?.startsWith('mobile:')
      ? { kind: 'device', id: event.channel.split(':')[1] || 'unknown-device', label: 'Phone application activity' }
      : event.channel?.startsWith('job:')
      ? { kind: 'scheduled-job', id: event.channel.slice(4), label: 'Scheduled application activity' }
      : { kind: 'user', id: 'local-user', label: 'Local application activity' }),
    agent: currentAgent()?.id ?? null, origin: 'router', surface: 'interaction',
    tool: 'activity', operation: event.type, resources: [], args, argsHash: sha256(JSON.stringify(args)),
    risk: 'low', effect: 'interact', decision: null, reasonCode: null,
    message: `Application event: ${event.type}${payload.verified === false ? ' (verification did not pass)' : ''}.`,
    ruleId: null, policyVersion: getPolicy().version, approval: 'not-required',
    state: cancelled ? 'CANCELLED' : failed ? 'FAILED' : /\.(started|stage)$/.test(event.type) ? 'EXECUTING' : 'SUCCEEDED',
    durationMs: typeof payload.duration === 'number' ? payload.duration : undefined,
  });
}
