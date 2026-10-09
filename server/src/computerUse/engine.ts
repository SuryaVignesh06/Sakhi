import type { ToolContext } from '../tools/registry.js';
import { executeFormTask, screenFormDriver, stateMatches, type FormDriver, type ScreenTaskResult } from '../tools/screenTask.js';
import { ComputerUseSession } from './session.js';
import { SelectedComputerProvider, type ComputerUseProvider } from './provider.js';
import { ActionExecutor } from './executor.js';
import { validateComputerAction, UserRequired, ConfirmationRequired } from './policy.js';
import { requestPermission } from '../tools/permissions.js';
import { LoopDetector, RecoveryEngine, screenFingerprint } from './recovery.js';
import { imageToScreen } from './coordinates.js';
import { resolveVision } from '../providers/vision.js';
import { whileOnScreen } from '../remote/screenActivity.js';
import { FormFillingEngine } from './forms.js';
import { withVisualControls } from '../tools/visualForm.js';
import type { FormSnapshot } from '../tools/screenTask.js';

export interface ComputerUseOptions { mode?: 'form' | 'desktop'; driver?: FormDriver; provider?: ComputerUseProvider; maxSteps?: number }
export type ComputerUseResult = ScreenTaskResult;
// One physical desktop: separate chat/device tasks must not interleave input.
let activeTask: string | undefined;
export class ComputerUseEngine {
  async execute(goal: string, ctx: ToolContext, options: ComputerUseOptions = {}): Promise<ComputerUseResult> {
    ctx.signal.throwIfAborted();
    if (activeTask) throw new Error('Another computer-use task is running. Stop it before starting another screen task.');
    const session = new ComputerUseSession(ctx, goal); activeTask = session.state.taskId;
    try {
      const form = options.mode === 'form' || options.mode !== 'desktop' && /\b(?:fill|complete|answer|solve)\b.*\b(?:form|quiz|questionnaire|survey|questions?|problems?|mcq|test|exam)\b/i.test(goal);
      const result = await whileOnScreen('reading', 'screen-task', () => form
        ? executeFormTask(goal, ctx, options.driver, session) : this.desktop(goal, ctx, options, session));
      ctx.signal.throwIfAborted();
      session.emit(result.needsInput ? 'computer_use.user_required' : result.complete ? 'computer_use.completed' : 'computer_use.failed',
        result.status === 'READY_FOR_SUBMISSION' ? 'READY_FOR_SUBMISSION' : result.needsInput ? 'WAITING' : result.complete ? 'COMPLETED' : 'FAILED',
        result.needsInput ? result.status === 'READY_FOR_SUBMISSION' ? 'Ready for submission confirmation' : 'Waiting for your information' : result.complete ? 'Task verified' : 'Task incomplete');
      return { ...result, taskId: session.state.taskId, status: result.status || session.state.status };
    } catch (error) {
      session.emit('computer_use.failed', ctx.signal.aborted ? 'CANCELLED' : 'FAILED', ctx.signal.aborted ? 'Stopped' : 'Stopped without claiming completion');
      throw error;
    } finally { activeTask = undefined; }
  }
  private async desktop(goal: string, ctx: ToolContext, options: ComputerUseOptions, session: ComputerUseSession): Promise<ComputerUseResult> {
    const provider = options.provider || new SelectedComputerProvider(ctx);
    let base: FormDriver, vision = false;
    try { base = options.driver || await whileOnScreen('reading', 'reading', () => screenFormDriver(ctx.signal, [], undefined, false, 'auto', true)); }
    catch (error) {
      ctx.signal.throwIfAborted();
      if (options.driver) throw error;
      const selected = await resolveVision(ctx.reasoner, ctx.signal);
      if (!selected) throw error;
      session.recovery('Accessibility did not respond; using the selected model for screen grounding');
      base = withVisualControls(await whileOnScreen('reading', 'reading', () => screenFormDriver(ctx.signal, [], undefined, true, 'auto', true)), ctx);
      vision = true;
    }
    const recovery = new RecoveryEngine(), loops = new LoopDetector(), formSafety = new FormFillingEngine();
    let driver = base;
    const evidence: ScreenTaskResult['evidence'] = [], history: unknown[] = [];
    const executor = () => new ActionExecutor(driver, ctx);
    const max = Math.max(1, Math.min(80, options.maxSteps ?? 40));
    for (let step = 0; step < max; step++) {
      ctx.signal.throwIfAborted(); session.emit('computer_use.observing', 'OBSERVING', 'Reading the current screen');
      try {
        const snapshot = await whileOnScreen('reading', 'reading', () => driver.snapshot(ctx.signal));
        ctx.signal.throwIfAborted();
        const observation = session.observe(snapshot); if (vision) observation.grounding = 'VISION';
        if (formSafety.securityChallenge(snapshot)) return this.ask('Complete the security challenge yourself, then ask me to continue.', evidence);
        session.emit('computer_use.thinking', 'PLANNING', 'Choosing the next action');
        const plan = await whileOnScreen('reading', 'reading', () => provider.nextAction(goal, observation, history, ctx.signal));
        ctx.signal.throwIfAborted();
        if (plan.status === 'need_input') return this.ask(plan.message || 'Please clarify the target or missing information.', evidence);
        if (plan.status === 'need_vision') {
          if (vision) throw new Error('The selected model cannot locate a grounded action on this screen.');
          await resolveVision(ctx.reasoner, ctx.signal); // exact selected model only
          if (options.driver) throw new Error('This observation source cannot supply an image.');
          driver = withVisualControls(await screenFormDriver(ctx.signal, [], snapshot.window ? { window: snapshot.window } : undefined, true), ctx);
          vision = true; session.recovery('Reading pixels because semantic controls are incomplete'); continue;
        }
        if (plan.status === 'done') {
          if (!plan.checks?.length) return this.ask('Please verify the current result. The model supplied no observable completion checks.', evidence);
          const verified = plan.checks.every(check => {
            if (check.textIncludes !== undefined) return typeof check.textIncludes === 'string' && !!check.textIncludes.trim() && snapshot.text?.includes(check.textIncludes);
            if (check.title !== undefined) return snapshot.title === check.title;
            if (check.url !== undefined) return snapshot.url === check.url;
            const c = snapshot.controls.find(control => control.id === check.id); if (!c) return false;
            if (check.value !== undefined) return stateMatches({ action: 'fill', id: c.id, value: check.value }, c);
            if (check.checked !== undefined) return c.checked === check.checked;
            if (check.selected !== undefined) return c.selected === check.selected;
            if (check.focused !== undefined) return (snapshot.focusedControl?.id === c.id) === check.focused;
            return false;
          });
          if (!verified) throw new Error('Completion checks could not be verified.');
          return { success: true, complete: true, reply: 'The requested result is present and verified.', evidence };
        }
        const action = plan.action!;
        if (action.type === 'OPEN_URL' && (typeof action.value !== 'string' || !goal.includes(action.value))) return this.ask('Please provide the exact web address you want me to open.', evidence);
        // Pixel proposals are mapped once through the actual capture bounds.
        if (!action.target?.id && action.target && snapshot.image?.bounds && snapshot.image.width && snapshot.image.height) {
          const map = (p: { x: number; y: number }) => imageToScreen(p, { width: snapshot.image!.width!, height: snapshot.image!.height!, bounds: snapshot.image!.bounds! });
          if (typeof action.target.x === 'number' && typeof action.target.y === 'number') Object.assign(action.target, map({ x: action.target.x, y: action.target.y }));
          if (action.destination) action.destination = map(action.destination);
        }
        session.proposed(action);
        let confirmed = false;
        try { validateComputerAction(action, observation); }
        catch (error) {
          if (!(error instanceof ConfirmationRequired)) throw error;
          session.emit('computer_use.user_required', 'WAITING', 'Waiting for confirmation of this action');
          const approval = await requestPermission(`computer-action:${action.actionId}`, `${action.type}: ${action.target?.label || action.reason}. ${error.message}`, ctx.signal, ctx.channel);
          ctx.signal.throwIfAborted();
          if (!approval.granted) return this.ask('The action was declined. Nothing further was changed.', evidence);
          confirmed = true; validateComputerAction(action, observation, true);
        }
        loops.check({ ...action, actionId: undefined }, snapshot); session.started(action);
        const result = await whileOnScreen('acting', action.type === 'TYPE' ? 'typing' : 'working', () => executor().execute(action, observation, confirmed));
        ctx.signal.throwIfAborted();
        if (result.ok === false) throw new Error(result.error || 'The observed control rejected the action.');
        if ('nextWindow' in result && typeof result.nextWindow === 'string' && !options.driver) {
          driver = await screenFormDriver(ctx.signal, [], { window: result.nextWindow }, vision, 'auto', true);
        }
        session.emit('computer_use.action_completed', 'VERIFYING', 'Input finished');
        session.emit('computer_use.verification_started', 'VERIFYING', 'Verifying the changed screen');
        const after: FormSnapshot = result.snapshotAfter || await whileOnScreen('reading', 'reading', () => driver.snapshot(ctx.signal));
        ctx.signal.throwIfAborted(); session.observe(after);
        const current = after.controls.find(c => c.id === action.target?.id);
        const verified = action.type === 'TYPE' || action.type === 'PASTE' ? !!current && current.value === action.value
          : ['CHECK', 'UNCHECK'].includes(action.type) ? !!current && current.checked === (action.type === 'CHECK')
          : action.type === 'SELECT' ? !!current && stateMatches({ action: 'select', id: current.id, value: action.value }, current)
          : action.type === 'WAIT' || action.type === 'SCREENSHOT' ? true : action.type === 'COPY' ? result.verified === true
          : ['FOCUS_WINDOW', 'SWITCH_WINDOW'].includes(action.type) ? after.window === action.target?.id
          : screenFingerprint(snapshot) !== screenFingerprint(after);
        session.verification(verified);
        history.push({ type: action.type, targetId: action.target?.id, verified });
        if (!verified) throw new Error('The action could not be verified from the fresh observation.');
      } catch (error) {
        ctx.signal.throwIfAborted();
        const message = (error as Error).message;
        if (error instanceof UserRequired || recovery.diagnose(message) === 'user') return this.ask(message, evidence);
        if (!recovery.retry(message)) {
          if (/Low confidence|without progress/.test(message)) return this.ask("I couldn't safely determine the next action. Please clarify the intended target.", evidence);
          throw error;
        }
        session.recovery('The screen changed unexpectedly; re-observing before the next action');
        history.push({ failure: message.slice(0, 300) });
      }
    }
    return { success: false, complete: false, error: 'The action limit was reached. The task is incomplete.', evidence };
  }
  private ask(question: string, evidence: ScreenTaskResult['evidence']): ScreenTaskResult {
    return { success: true, complete: false, needsInput: true, reply: question, asked: { question, choices: [] }, evidence };
  }
}
