import type { ToolContext } from '../tools/registry.js';
import { executeFormTask, screenFormDriver, stateMatches, type FormDriver, type ScreenTaskResult } from '../tools/screenTask.js';
import { ComputerUseSession } from './session.js';
import { SelectedComputerProvider, type ComputerUseProvider } from './provider.js';
import { ActionExecutor } from './executor.js';
import { validateComputerAction, UserRequired } from './policy.js';
import { authorizeScreenStep, describeComputerAction, sameTarget, type ScreenGate } from './authorize.js';
import { LoopDetector, RecoveryEngine, screenFingerprint } from './recovery.js';
import { imageToScreen } from './coordinates.js';
import { whileOnScreen } from '../remote/screenActivity.js';
import { FormFillingEngine } from './forms.js';
import { withVisualControls } from '../tools/visualForm.js';
import type { FormSnapshot } from '../tools/screenTask.js';
import type { ComputerAction, ScreenObservation } from './protocol.js';
import type { ComputerPlan } from './provider.js';
import { directAction, matchControl, targetVariants, textClick, type DirectRequest } from './directTarget.js';
import { withLocalScreen } from './localScreen.js';

export interface ComputerUseOptions {
  mode?: 'form' | 'desktop'; driver?: FormDriver; provider?: ComputerUseProvider; maxSteps?: number;
  /** A single named click or type: tried by name (accessibility, then on-screen text) before any model is asked. */
  direct?: DirectRequest & { finishAfter?: boolean };
}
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
    try { base = options.driver || await whileOnScreen('reading', 'reading', () => screenFormDriver(ctx.signal, [], undefined, true, 'auto', true)); }
    catch (error) {
      ctx.signal.throwIfAborted();
      if (options.driver) throw error;
      session.recovery('Accessibility did not respond; retrying with local screen reading');
      base = await whileOnScreen('reading', 'reading', () => screenFormDriver(ctx.signal, [], undefined, true, 'auto', true));
    }
    const recovery = new RecoveryEngine(), loops = new LoopDetector(), formSafety = new FormFillingEngine();
    let driver = withLocalScreen(base);
    const evidence: ScreenTaskResult['evidence'] = [], history: unknown[] = [];
    const executor = () => new ActionExecutor(driver, ctx);
    const max = Math.max(1, Math.min(80, options.maxSteps ?? 40));
    let directPending = !!options.direct, directId: string | undefined;
    const seenAt = new WeakMap<ComputerAction, string>();
    let nextSnapshot: FormSnapshot | undefined;
    for (let step = 0; step < max; step++) {
      ctx.signal.throwIfAborted(); session.emit('computer_use.observing', 'OBSERVING', 'Reading the current screen');
      let gate: ScreenGate | undefined;
      try {
        const snapshot = nextSnapshot || await whileOnScreen('reading', 'reading', () => driver.snapshot(ctx.signal));
        nextSnapshot = undefined;
        ctx.signal.throwIfAborted();
        const observation = session.observe(snapshot); if (vision) observation.grounding = 'VISION';
        if (formSafety.securityChallenge(snapshot)) return this.ask('Complete the security challenge yourself, then ask me to continue.', evidence);
        let plan: ComputerPlan | undefined;
        if (directPending && options.direct) {
          directPending = false;
          session.emit('computer_use.thinking', 'PLANNING', 'Finding it by name');
          const found = await this.directStep(options.direct, snapshot, observation, ctx.signal).catch(() => null);
          ctx.signal.throwIfAborted();
          if (found) {
            plan = { status: 'continue', action: found.action };
            directId = found.action.actionId;
            if (found.seen) seenAt.set(found.action, found.seen);
          }
        }
        if (!plan) session.emit('computer_use.thinking', 'PLANNING', 'Choosing the next action');
        plan ??= await whileOnScreen('reading', 'reading', () => provider.nextAction(goal, observation, history, ctx.signal));
        ctx.signal.throwIfAborted();
        if (plan.status === 'need_input') return this.ask(plan.message || 'Please clarify the target or missing information.', evidence);
        if (plan.status === 'need_vision') {
          if (vision) throw new Error('The selected model cannot locate a grounded action on this screen.');
          const selected = ctx.reasoner;
          const supportsImages = selected && (selected.provider.modelSupportsVision
            ? await selected.provider.modelSupportsVision(selected.model).catch(() => false)
            : (await selected.provider.listModels().catch(() => [])).find(m => m.id === selected.model)?.supportsVision);
          if (supportsImages !== true) return this.ask('Local screen reading could not locate this target. Describe a visible text label, or select a vision-capable model for this control.', evidence);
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
        /* Structure and grounding first: a stale id, a point off the screen
           or a password box is refused before anyone is asked anything. */
        validateComputerAction(action, observation, true);
        /* Then the step itself goes to the gateway, described from what was
           observed. A button called Allow, Run, Trust, Approve, Continue or
           Install is not a decision: what it would approve is classified from
           the dialog around it and judged like any other request, and what
           cannot be read is not guessed at (gateway/screenAction.ts). */
        const described = describeComputerAction(action, observation, seenAt.get(action));
        gate = await authorizeScreenStep(described, ctx);
        ctx.signal.throwIfAborted();
        if (!gate.allowed) {
          return this.ask(gate.reasonCode === 'APPROVAL_DENIED' ? 'The action was declined. Nothing further was changed.'
            : `I stopped before that step and pressed nothing. ${gate.message}`, evidence);
        }
        if (gate.approved && described) {
          /* The yes was for what was on screen when it was asked for. Approval
             takes as long as it takes; the step runs only if that is still
             what is there. */
          const fresh = await whileOnScreen('reading', 'reading', () => driver.snapshot(ctx.signal));
          ctx.signal.throwIfAborted();
          if (!sameTarget(described, { targetId: action.target?.id }, snapshot, fresh)) {
            gate.finish(false, 'The screen changed after this was approved, so nothing was pressed.');
            throw new Error('stale_control: the screen changed while the step was waiting for approval.');
          }
        }
        loops.check({ ...action, actionId: undefined }, snapshot); session.started(action);
        const result = await whileOnScreen('acting', action.type === 'TYPE' ? 'typing' : 'working', () => executor().execute(action, observation, gate!.approved));
        ctx.signal.throwIfAborted();
        if (result.ok === false) throw new Error(result.error || 'The observed control rejected the action.');
        if ('nextWindow' in result && typeof result.nextWindow === 'string' && !options.driver) {
          const next = await screenFormDriver(ctx.signal, [], { window: result.nextWindow }, true, 'auto', true);
          driver = vision ? withVisualControls(next, ctx) : withLocalScreen(next);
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
        gate.finish(verified, verified ? 'Sent, and its effect was seen on screen.' : 'Sent, but its effect could not be seen on screen.');
        history.push({ type: action.type, targetId: action.target?.id, verified });
        if (!verified) throw new Error('The action could not be verified from the fresh observation.');
        nextSnapshot = after;
        recovery.progress();
        /* A named click or type that landed and was seen to land is the whole job. */
        if (action.actionId === directId && options.direct?.finishAfter !== false) {
          const label = action.target?.label ? `"${action.target.label}"` : 'it';
          return { success: true, complete: true, evidence,
            reply: action.type === 'TYPE' ? `Typed it into ${label}.` : `Clicked ${label}.` };
        }
      } catch (error) {
        /* Whatever stopped it, a step that was allowed and did not finish is recorded as that. */
        gate?.finish(false, ctx.signal.aborted ? 'Stopped before it finished.' : (error as Error).message);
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
  /**
   * The named target, without a model: first by its accessible name in the
   * window, then — for a click — as text written on the screen, read with
   * on-device OCR. Null when it is not there exactly once.
   */
  private async directStep(req: DirectRequest, snapshot: FormSnapshot, observation: ScreenObservation, signal: AbortSignal):
    Promise<{ action: ComputerAction; seen?: string } | null> {
    const control = matchControl(snapshot, req);
    if (control) return { action: directAction(req, control) };
    const viewport = observation.viewport;
    if (req.kind !== 'click' || !req.target?.trim() || snapshot.image || !viewport || !observation.activeWindow) return null;
    const [{ screenAgent }, { ocr, findText }, { default: sharp }] = await Promise.all([
      import('../remote/agent.js'), import('../remote/ocr.js'), import('sharp')]);
    const { sw, sh } = await screenAgent.screenSize();
    const frame = await screenAgent.frame(sw, 90);
    signal.throwIfAborted();
    const jpg = frame.jpg ?? Buffer.from(frame.b64, 'base64');
    const meta = await sharp(jpg).metadata();
    const lines = await ocr.read(jpg, 'jpg');
    signal.throwIfAborted();
    if (!lines || !meta.width || !meta.height) return null;
    const kx = (frame.sw || sw) / meta.width, ky = (frame.sh || sh) / meta.height;
    for (const want of targetVariants(req.target)) {
      const hits = findText(lines, want)
        .map((h) => ({ text: h.text, x: (h.x + h.w / 2) * kx, y: (h.y + h.h / 2) * ky }))
        .filter((p) => p.x >= viewport.x && p.y >= viewport.y && p.x < viewport.x + viewport.w && p.y < viewport.y + viewport.h);
      if (hits.length === 1) return { action: textClick(hits[0]), seen: hits[0].text };
      if (hits.length > 1) return null;
    }
    return null;
  }
  private ask(question: string, evidence: ScreenTaskResult['evidence']): ScreenTaskResult {
    return { success: true, complete: false, needsInput: true, reply: question, asked: { question, choices: [] }, evidence };
  }
}
