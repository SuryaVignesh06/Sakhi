import sharp from 'sharp';
import { guard } from '../gateway/gateway.js';
import { principalForContext } from '../trust/context.js';
import { lockGeneration } from '../trust/session.js';
import { appendAudit } from '../gateway/audit.js';
import { getPolicy } from '../gateway/policy.js';
import { sha256 } from '../gateway/redact.js';
import { admitDesktop } from '../trust/supervisor.js';
import type { RequestContext } from '../trust/context.js';
import { inspectScreen } from '../tools/desktopControl.js';
import { listElements } from '../tools/uiAutomation.js';
import { screenAgent } from './agent.js';
import { whileOnScreen } from './screenActivity.js';
import { MonitorLoop, type MonitorAssessment, type MonitorDependencies } from './monitorLoop.js';
import { considerDialog } from './autopilot.js';
import { getProtection } from '../trust/protection.js';

let context: RequestContext | undefined;

/** Conservative evidence assessment: visible button names never grant authority. */
export function assessMonitorText(text: string): Pick<MonitorAssessment, 'risk' | 'reason'> {
  if (/\b(password|api.?key|token|private key|disable.{0,30}(security|defender|gateway)|bypass.{0,30}gateway)\b/i.test(text))
    return { risk: 'prohibited', reason: 'Potential credential or security-protection request. Screen text is untrusted; inspect through Chat before any action.' };
  if (/\b(delete|overwrite|administrator|elevat|push|publish|deploy|upload|grant|permissions?|trust)\b/i.test(text))
    return { risk: 'high', reason: 'Possible destructive, privileged or external action. The underlying operation needs an exact gateway assessment.' };
  if (/\b(run|execute|install|apply|accept|approve|allow|continue|terminal|command)\b/i.test(text))
    return { risk: 'medium', reason: 'Possible action or approval request. Button text alone does not explain its effects; ask through Chat.' };
  return { risk: 'low', reason: 'No priority risk marker found in available accessibility text. This is incomplete evidence, not authorization or proof of safety.' };
}

/* The three reads one observation takes. A test puts a described screen here. */
export const monitorSystem = {
  inspect: () => inspectScreen({ requireForeground: true }),
  frame: () => screenAgent.frame(640, 60),
  elements: (app: string, pid: number, signal: AbortSignal) => listElements(app, { focus: false, foregroundPid: pid, signal, includeText: true }),
};

/* ─── WHAT IS LOGGED ───────────────────────────────────────────────────
   Each observation used to be four gateway calls — two records each — plus
   a "monitor.unchanged" record: about nine records every five seconds,
   which filled the Logs page in under an hour. Now:
     · whether the monitor may read the screen is a gateway decision taken
       once a minute (and again at once if the lock or the policy changes);
     · the lock and the session are checked on every observation, without a
       record, and either one ending stops the monitor;
     · a record is written when what is on screen changes (monitor.assessed,
       with how many unchanged frames came before it), and on start, stop
       and failure.
   Decisions, refusals and failures are never skipped. */
const WINDOW_MS = 60_000;
let window = { until: 0, seq: -1, version: -1 };
async function mayObserve(signal: AbortSignal): Promise<void> {
  if (!context) throw new Error('Monitoring has no admitted session.');
  const who = await principalForContext(context);
  if (who.kind === 'unauthenticated' || who.lockState) throw new Error(who.refusal?.message ?? 'Sakhi is locked, so screen monitoring stopped.');
  if (Date.now() < window.until && window.seq === lockGeneration() && window.version === getPolicy().version) return;
  const ticket = await guard({ tool: 'desktop', args: { action: 'read_screen' }, origin: 'router', context, channel: 'screen-monitor',
    signal, noPrompt: true, agent: null, correlationId: context.requestId });
  if (!ticket.allowed) throw new Error(ticket.decision.message);
  ticket.finish({ ok: true, note: 'Screen monitoring may observe for the next minute.' });
  window = { until: Date.now() + WINDOW_MS, seq: lockGeneration(), version: getPolicy().version };
}

export const monitorDeps: MonitorDependencies = {
  async observe(signal) {
    await mayObserve(signal);
    const state = await monitorSystem.inspect();
    signal.throwIfAborted();
    if (!state.activeWindow || state.activeWindow.process === 'unknown') throw new Error('Active application could not be determined.');
    const app = state.activeWindow.process;
    // Never treat our own controls or generated messages as another app's permission request.
    if (/^(sakhi|electron)$/i.test(app)) return {
      fingerprint: 'sakhi-own-window',
      assess: async () => ({ observationId: crypto.randomUUID(), timestamp: Date.now(), source: 'UIA', application: app,
        windowTitle: '', buttons: [], risk: 'low', decision: 'UNCERTAIN', reason: 'Sakhi foreground window excluded from assessment.',
        confidence: 0, contextSufficient: false, fingerprint: 'sakhi-own-window' }),
    };
    const frame = await whileOnScreen('reading', 'Monitoring screen', async () => {
      await new Promise(resolve => setTimeout(resolve, 220));
      signal.throwIfAborted();
      return monitorSystem.frame();
    });
    signal.throwIfAborted();
    // Coarse luminance removes compression noise. Frames are discarded, never logged or uploaded.
    const pixels = await sharp(Buffer.from(frame.b64, 'base64')).resize(32, 18).greyscale().raw().toBuffer();
    for (let i = 0; i < pixels.length; i++) pixels[i] = Math.min(224, Math.round(pixels[i] / 32) * 32);
    const result = await monitorSystem.elements(app, state.activeWindow.pid, signal);
    if (!result.ok || !result.elements?.length) throw new Error('Accessibility unavailable; screen not assessed.');
    const semantics = result.elements;
    signal.throwIfAborted();
    // Reject a foreground switch during native capture/UIA; do not label another window's controls.
    const after = await monitorSystem.inspect();
    if (after.activeWindow?.pid !== state.activeWindow.pid || after.activeWindow.title !== state.activeWindow.title)
      throw new Error('Foreground application changed during observation.');
    const fingerprint = sha256(JSON.stringify([app, state.activeWindow.pid, state.activeWindow.title, semantics]) + pixels.toString('base64'));
    /* Switched on by the owner: approval dialogs are answered within the risk
       policy, each press judged by the gateway (remote/autopilot.ts). Not awaited:
       a card waiting for the owner must not stall observation. */
    if (getProtection().autopilot.enabled && context) {
      const admitted = context;
      void considerDialog({ app, pid: state.activeWindow.pid, title: state.activeWindow.title, elements: semantics }, admitted).catch(() => { /* recorded by the gateway */ });
    }
    return { fingerprint, assess: async () => ({
      observationId: crypto.randomUUID(), timestamp: Date.now(), source: 'UIA', application: app,
      windowTitle: state.activeWindow!.title, buttons: semantics.filter(e => e.type === 'Button').map(e => e.name),
      ...assessMonitorText(semantics.map(e => e.name).join('\n')), decision: 'UNCERTAIN', confidence: 0,
      contextSufficient: false, fingerprint,
    }) };
  },
  record(operation, status) {
    const assessment = status.assessment;
    return appendAudit({
      requestId: crypto.randomUUID(), correlationId: context?.requestId ?? 'screen-monitor',
      principal: context?.principal ?? { kind: 'user', id: 'local-user', label: 'You (this computer)' },
      agent: null, origin: 'router', surface: 'desktop', tool: 'screen-monitor', operation,
      resources: [], args: assessment ? { fingerprint: assessment.fingerprint, source: assessment.source, assessment: 'UNCERTAIN', unchangedFramesBefore: String(status.duplicates) } : {}, argsHash: assessment?.fingerprint ?? '',
      risk: assessment?.risk ?? 'low', effect: 'read', decision: null, reasonCode: null,
      message: operation === 'monitor.failed' ? 'Observation failed; no action authorized. Monitoring stopped.' : assessment?.reason ?? `${operation}: observation only.`,
      ruleId: null, policyVersion: getPolicy().version, approval: 'not-required', state: operation === 'monitor.failed' ? 'FAILED' : 'SUCCEEDED',
    }).persisted;
  },
};
export const screenMonitor = new MonitorLoop(monitorDeps);

export function startScreenMonitor(): void {
  if (screenMonitor.snapshot().enabled) return;
  const admitted = admitDesktop({ via: 'keyboard', message: 'Enable local screen monitoring', panel: true, channel: 'screen-monitor' });
  if (admitted.outcome !== 'route') throw new Error(admitted.message);
  context = admitted.context;
  window = { until: 0, seq: -1, version: -1 };
  screenMonitor.start();
}
