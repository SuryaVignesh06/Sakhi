import { test } from 'node:test';
import { answerPermission, listPending } from '../tools/permissions.js';
import assert from 'node:assert/strict';
import { imageToScreen, imageBoundsToScreen, assertPoint, cssToPhysical } from '../computerUse/coordinates.js';
import { normalizeAction, type ScreenObservation } from '../computerUse/protocol.js';
import { validateComputerAction, ConfirmationRequired, UserRequired } from '../computerUse/policy.js';
import { ComputerUseEngine } from '../computerUse/engine.js';
import { LoopDetector, RecoveryEngine, screenChanged } from '../computerUse/recovery.js';
import { withVisualControls } from '../tools/visualForm.js';
import { runScreenTask, type FormDriver, type FormSnapshot } from '../tools/screenTask.js';
import { formFollowup, clearForm } from '../tools/formFollowup.js';
import { FormFillingEngine, profileKey } from '../computerUse/forms.js';
import type { ToolContext } from '../tools/registry.js';
import type { Provider } from '../providers/types.js';

function ctx(plans: unknown[] = []): ToolContext {
  let at = 0;
  const provider: Provider = { id: 'ollama', label: 'selected', isLocal: true,
    async isConfigured() { return true; }, async listModels() { return [{ id: 'chosen', name: 'chosen', supportsVision: false }]; },
    async *stream(options) { assert.equal(options.model, 'chosen'); yield { text: JSON.stringify(plans[at++]) }; return {}; } };
  return { signal: new AbortController().signal, progress() {}, reasoner: { provider, model: 'chosen' } };
}
function fixture(): { driver: FormDriver; snapshot: FormSnapshot; actions: string[] } {
  const snapshot: FormSnapshot = { ok: true, title: 'Fixture', controls: [{ id: 'name', type: 'text', label: 'Name', value: '', required: true }], viewport: { x: 0, y: 0, w: 800, h: 600 } };
  const actions: string[] = [];
  return { snapshot, actions, driver: { async snapshot() { return structuredClone(snapshot); }, async act(action) {
    actions.push(action.id); const c = snapshot.controls.find(c => c.id === action.id)!;
    if (action.action === 'fill') c.value = String(action.value);
    else if (action.action === 'check') c.checked = action.checked;
    else if (action.action === 'click') snapshot.text = 'Thank you. Submitted.';
    return { ok: true, verified: true };
  } } };
}
test('switching from accessibility to vision does not certify input when the captured screen did not change', () => {
  const before = fixture().snapshot;
  before.window = 'window';
  before.image = { mimeType: 'image/jpeg', data: 'same-frame', width: 800, height: 600, bounds: before.viewport };
  const after = structuredClone(before);
  after.via = 'windows-visual'; after.controls[0].source = 'vision'; after.controls[0].id = 'new-vision-id';
  assert.equal(screenChanged(before, after), false);
  after.image!.data = 'actual-changed-frame'; assert.equal(screenChanged(before, after), true);
});
test('verified progress resets transient recovery limits while repeated unchanged failures remain bounded', () => {
  const recovery = new RecoveryEngine();
  assert.equal(recovery.retry('Windows accessibility timed out'), true);
  assert.equal(recovery.retry('Windows accessibility timed out'), true);
  assert.equal(recovery.retry('Windows accessibility timed out'), false);
  recovery.progress();
  assert.equal(recovery.retry('Windows accessibility timed out'), true);
});
test('coordinate mapping handles resized/cropped captures, DPI and negative monitor origins', () => {
  const image = { width: 1000, height: 500, bounds: { x: -1920, y: -200, w: 2000, h: 1000 } };
  assert.deepEqual(imageToScreen({ x: 500, y: 250 }, image), { x: -920, y: 300 });
  assert.deepEqual(imageBoundsToScreen({ x: 100, y: 50, w: 200, h: 100 }, image), { x: -1720, y: -100, w: 400, h: 200 });
  for (const factor of [1, 1.25, 1.5, 2]) assert.deepEqual(cssToPhysical({ x: 100, y: 40 }, { x: -800, y: 20 }, factor), { x: -800 + 100 * factor, y: 20 + 40 * factor });
  for (const point of [{ x: NaN, y: 5 }, { x: 1000, y: 2 }, { x: -1, y: 10 }, { x: 2, y: Infinity }]) assert.throws(() => imageToScreen(point, image));
  assert.throws(() => assertPoint({ x: 3000, y: 5 }, { x: 0, y: 0, w: 2560, h: 1440 }));
});
test('malformed actions, low confidence, passwords and sensitive actions never silently execute', () => {
  assert.throws(() => normalizeAction({ type: 'RUN_SHELL', confidence: 1, reason: 'x' }));
  assert.throws(() => normalizeAction({ type: 'CLICK', reason: 'x' }));
  const snapshot = fixture().snapshot;
  const observation: ScreenObservation = { observationId: 'o', timestamp: 1, screenWidth: 800, screenHeight: 600,
    coordinateSpace: 'viewport-css', grounding: 'DOM', semanticElements: snapshot.controls, snapshot, viewport: snapshot.viewport };
  assert.throws(() => validateComputerAction(normalizeAction({ type: 'CLICK', target: { id: 'name' }, confidence: 0.2, reason: 'x' }), observation), /Low confidence/);
  assert.throws(() => validateComputerAction(normalizeAction({ type: 'CLICK', target: { label: 'Pay', x: 1, y: 1 }, confidence: 0.95, reason: 'x' }), observation), ConfirmationRequired);
  snapshot.controls[0].password = true;
  assert.throws(() => validateComputerAction(normalizeAction({ type: 'TYPE', target: { id: 'name' }, value: 'secret', confidence: 0.95, reason: 'x' }), observation), UserRequired);
});
test('semantic controls skip screenshot interpretation, even with an attached image', async () => {
  const f = fixture(); f.snapshot.image = { mimeType: 'image/jpeg', data: 'fake', width: 800, height: 600, bounds: f.snapshot.viewport };
  const context = ctx(); context.reasoner!.provider.stream = async function* () { throw new Error('Vision should not be called'); };
  const observed = await withVisualControls(f.driver, context).snapshot(context.signal);
  assert.equal(observed.controls[0].id, 'name');
});
test('generic desktop loop uses the chosen text model and verifies semantic input', async () => {
  const f = fixture();
  const result = await new ComputerUseEngine().execute('Write Surya in Name', ctx([
    { status: 'continue', action: { type: 'TYPE', target: { id: 'name' }, value: 'Surya', confidence: 0.98, reason: 'Requested name' } },
    { status: 'done', checks: [{ id: 'name', value: 'Surya' }] },
  ]), { mode: 'desktop', driver: f.driver });
  assert.equal(result.complete, true); assert.equal(f.snapshot.controls[0].value, 'Surya'); assert.deepEqual(f.actions, ['name']);
});

test('desktop actions and completion checks resolve provider-independent short control references', async () => {
  const f = fixture();
  const result = await new ComputerUseEngine().execute('Write Surya in Name', ctx([
    { status: 'continue', action: { type: 'TYPE', target: { id: 'c1', label: 'Name' }, value: 'Surya', confidence: 0.98, reason: 'Requested name' } },
    { status: 'done', checks: [{ id: 'c1', value: 'Surya' }] },
  ]), { mode: 'desktop', driver: f.driver });
  assert.equal(result.complete, true); assert.deepEqual(f.actions, ['name']);
});
test('false model completion requires observable checks', async () => {
  const f = fixture();
  const result = await new ComputerUseEngine().execute('Write Surya', ctx([{ status: 'done', message: 'Done' }]), { mode: 'desktop', driver: f.driver });
  assert.equal(result.complete, false); assert.equal(result.needsInput, true); assert.deepEqual(f.actions, []);
});
test('later batch proposals are discarded when a field changes after the first action', async () => {
  const f = fixture(); f.snapshot.controls.push({ id: 'second', type: 'text', label: 'Second', value: '' });
  const act = f.driver.act;
  f.driver.act = async (...args) => { const result = await act(...args); f.snapshot.controls[1].id = 'replacement'; return result; };
  const result = await runScreenTask('Fill name Surya and second field B', ctx([
    { status: 'continue', actions: [{ action: 'fill', id: 'name', value: 'Surya', confidence: 0.95 }, { action: 'fill', id: 'second', value: 'Wrong', confidence: 0.95 }] },
    { status: 'continue', actions: [{ action: 'fill', id: 'replacement', value: 'B', confidence: 0.95 }] },
    { status: 'done', actions: [], checks: [{ action: 'fill', id: 'replacement', value: 'B', confidence: 0.95 }] },
  ]), f.driver);
  assert.equal(result.complete, true); assert.deepEqual(f.actions, ['name', 'replacement']);
});
test('final review waits for confirmation, anchors the form and submits once after yes', async () => {
  const f = fixture(); f.snapshot.controls.push({ id: 'submit', type: 'submit', label: 'Submit' });
  const context = ctx([{ status: 'continue', actions: [{ action: 'fill', id: 'name', value: 'Surya', confidence: 0.95 }] },
    { status: 'done', actions: [], checks: [{ action: 'fill', id: 'name', value: 'Surya', confidence: 0.95 }] }]);
  context.conversationId = 'computer-submit-test';
  const result = await runScreenTask('Fill this form using Name Surya. Do not submit.', context, f.driver);
  assert.equal(result.status, 'READY_FOR_SUBMISSION'); assert.deepEqual(f.actions, ['name']);
  const goal = formFollowup(context.conversationId, 'Yes')!; assert.match(goal, /user now confirms/);
  const confirmed = ctx([{ status: 'continue', actions: [{ action: 'click', id: 'submit', confidence: 0.95 }] }, { status: 'done', actions: [] }]);
  confirmed.conversationId = context.conversationId;
  const submitting = runScreenTask(goal, confirmed, f.driver);
  /* Pressing Submit sends something, so the gateway asks on a card of its own
     for exactly that click — and nothing is pressed until it is answered. */
  let card: { id: string; tool: string } | undefined;
  for (let i = 0; i < 300 && !card; i++) { card = listPending().find((p) => p.tool === 'desktop'); if (!card) await new Promise((r) => setTimeout(r, 10)); }
  assert.ok(card, 'pressing Submit raised no approval');
  assert.deepEqual(f.actions, ['name'], 'Submit was pressed before it was approved');
  assert.equal(answerPermission(card!.id, true).ok, true);
  const submitted = await submitting;
  assert.equal(submitted.complete, true); assert.deepEqual(f.actions, ['name', 'submit']); clearForm(context.conversationId);
});
test('required fields, invalid input and security challenges prevent completion', () => {
  const f = fixture(), engine = new FormFillingEngine(); engine.observe(f.snapshot);
  assert.deepEqual(engine.missing(f.snapshot), ['Name']);
  f.snapshot.controls[0].value = 'Surya'; f.snapshot.validationErrors = [{ message: 'Invalid email' }];
  assert.deepEqual(engine.missing(f.snapshot), ['Invalid email']);
  f.snapshot.text = 'Verify you are human'; assert.equal(engine.securityChallenge(f.snapshot), true);
  for (const label of ['Full Name', 'Applicant Name', 'Candidate Name', 'Your Name']) assert.equal(profileKey(label), 'name');
});
test('personal information is never guessed and explicit saved facts have a fast path', async () => {
  const f = fixture();
  const result = await runScreenTask('Fill this form', ctx([{ status: 'continue', actions: [{ action: 'fill', id: 'name', value: 'Invented Person', confidence: 0.99 }] }]), f.driver);
  assert.equal(result.needsInput, true); assert.deepEqual(f.actions, []);
  const engine = new FormFillingEngine(); engine.observe(f.snapshot);
  const action = engine.nextKnownAction(f.snapshot, 'Fill this form', JSON.stringify({ profile: { name: 'User fact' } }));
  assert.equal(action?.value, 'User fact');
  assert.equal(engine.nextKnownAction(f.snapshot, 'Fill this form using name Somebody Else', JSON.stringify({ profile: { name: 'User fact' } })), undefined);
});
test('recovery and loop limits stop unchanged repeated actions', () => {
  const recovery = new RecoveryEngine(); assert.equal(recovery.retry('stale_control'), true); assert.equal(recovery.retry('stale_control'), true); assert.equal(recovery.retry('stale_control'), false);
  assert.equal(recovery.retry('HTTP 402 credits'), false);
  const loops = new LoopDetector(), snapshot = fixture().snapshot;
  loops.check('click name', snapshot); loops.check('click name', snapshot); assert.throws(() => loops.check('click name', snapshot), /without progress/);
});
test('cancellation during selected-model generation stops without touching controls', async () => {
  const f = fixture(), abort = new AbortController(), context = ctx(); context.signal = abort.signal;
  context.reasoner!.provider.stream = async function* () { await new Promise(() => {}); return {}; };
  const result = new ComputerUseEngine().execute('Write Surya', context, { mode: 'desktop', driver: f.driver });
  setTimeout(() => abort.abort(), 20); await assert.rejects(result); assert.deepEqual(f.actions, []);
});
