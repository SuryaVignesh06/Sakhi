import { randomUUID } from 'node:crypto';
import { hub } from '../events/emitter.js';
import type { ToolContext } from '../tools/registry.js';
import type { FormSnapshot, FormAction, FormDriver } from '../tools/screenTask.js';
import { formAction, type ComputerAction, type ComputerEventType, type ComputerStatus, type ComputerTaskState, type ScreenObservation } from './protocol.js';
import { screenChanged } from './recovery.js';
import { ComputerUseDebugger } from './debugger.js';
import { whileOnScreen } from '../remote/screenActivity.js';
import { stateMatches } from '../tools/screenTask.js';

/** One lifecycle for forms, desktop tasks, the event stream and cancellation. */
export class ComputerUseSession {
  private grounding?: ScreenObservation['grounding'];
  readonly state: ComputerTaskState;
  readonly debugger = new ComputerUseDebugger();
  constructor(readonly ctx: ToolContext, goal: string) {
    this.state = { taskId: randomUUID(), goal, status: 'OBSERVING', currentStep: 'Reading screen', completedSteps: [], failedSteps: [], retryCount: 0 };
    this.emit('computer_use.started', 'OBSERVING', 'Reading screen');
  }
  emit(type: ComputerEventType, status: ComputerStatus, message: string, extra: Partial<Parameters<typeof hub.emit<ComputerEventType>>[1]> = {}) {
    this.state.status = status; this.state.currentStep = message;
    hub.emit(type, { taskId: this.state.taskId, state: status, message, provider: this.ctx.reasoner?.provider.id,
      model: this.ctx.reasoner?.model, observationId: this.state.lastObservationId, actionId: this.state.lastActionId,
      grounding: this.grounding,
      retryCount: this.state.retryCount, ...extra }, this.ctx.channel);
    this.ctx.progress(Math.min(90, 10 + this.state.completedSteps.length * 2), message);
  }
  observe(snapshot: FormSnapshot): ScreenObservation {
    this.ctx.signal.throwIfAborted();
    const viewport = snapshot.image?.bounds || snapshot.viewport;
    const observation: ScreenObservation = { observationId: randomUUID(), timestamp: Date.now(),
      screenWidth: viewport?.w || snapshot.image?.width || 0, screenHeight: viewport?.h || snapshot.image?.height || 0,
      activeWindow: snapshot.window, activeApp: snapshot.title, viewport, scaleFactor: snapshot.scaleFactor,
      windows: snapshot.windows,
      coordinateSpace: snapshot.image?.coordinateSpace === 'desktop-physical' || snapshot.window ? 'desktop-physical' : 'viewport-css',
      grounding: snapshot.controls.some(c => c.source === 'vision') ? 'VISION' : snapshot.window ? 'UIA' : 'DOM',
      semanticElements: snapshot.controls, screenshot: snapshot.image, snapshot };
    this.state.lastObservationId = observation.observationId;
    this.grounding = observation.grounding;
    this.debugger.observation(observation);
    return observation;
  }
  proposed(action: ComputerAction) {
    this.ctx.signal.throwIfAborted();
    this.state.lastActionId = action.actionId; this.state.confidence = action.confidence;
    this.emit('computer_use.action_proposed', 'PLANNING', `Preparing ${action.type.toLowerCase().replaceAll('_', ' ')}`, { actionType: action.type, confidence: action.confidence });
    this.debugger.action(action);
  }
  started(action: ComputerAction) {
    this.ctx.signal.throwIfAborted();
    const state = action.type === 'TYPE' ? 'TYPING' : action.type === 'SCROLL' ? 'SCROLLING' : action.type === 'WAIT' ? 'WAITING' : 'CLICKING';
    this.emit('computer_use.action_started', state, state === 'TYPING' ? 'Typing into the observed field' : state === 'SCROLLING' ? 'Scrolling the observed panel' : 'Using the observed control', { actionType: action.type });
  }
  verification(verified: boolean) {
    this.emit('computer_use.verification_completed', 'VERIFYING', verified ? 'Change verified' : 'Checking an unexpected result', { verified });
    this.debugger.verification(verified);
    if (verified) this.state.completedSteps.push(this.state.lastActionId!);
    else this.state.failedSteps.push(this.state.lastActionId!);
  }
  recovery(message: string) {
    this.state.retryCount++;
    this.emit('computer_use.recovery_started', 'OBSERVING', message);
  }
  /** Driver instrumentation caches only the genuinely captured post-action observation.
   * The next loop uses it, avoiding another costly vision read of the same frame. */
  driver(base: FormDriver): FormDriver {
    let next: FormSnapshot | undefined;
    return {
      snapshot: async signal => {
        signal.throwIfAborted(); this.emit('computer_use.observing', 'OBSERVING', 'Reading the current screen');
        const snapshot = next || await base.snapshot(signal); next = undefined;
        signal.throwIfAborted(); this.observe(snapshot);
        this.emit('computer_use.thinking', 'UNDERSTANDING', 'Understanding the visible questions');
        return snapshot;
      },
      act: async (action: FormAction, before, signal, allowSubmit) => {
        signal.throwIfAborted(); const normalized = formAction(action, before);
        this.proposed(normalized); this.started(normalized);
        const result = await base.act(action, before, signal, allowSubmit);
        signal.throwIfAborted();
        this.emit('computer_use.action_completed', 'VERIFYING', 'Input finished; checking the screen');
        this.emit('computer_use.verification_started', 'VERIFYING', 'Verifying the change');
        if (result.ok === false && !result.snapshotAfter) { this.verification(false); return result; }
        next = result.snapshotAfter || await whileOnScreen('reading', 'reading', () => base.snapshot(signal));
        signal.throwIfAborted(); this.observe(next);
        let verified = result.verified === true;
        const current = (next.allControls || next.controls).find(c => c.id === (result.after?.id || action.id));
        if (action.action === 'fill') verified = !!current && stateMatches(action, current);
        if (action.action === 'check') verified = !!current && current.checked === action.checked;
        if (action.action === 'select') verified = !!current && stateMatches(action, current);
        if (action.action === 'click' || action.action === 'scroll') verified = screenChanged(before, next);
        this.verification(verified);
        return { ...result, verified, after: current || result.after, snapshotAfter: next };
      },
    };
  }
}
