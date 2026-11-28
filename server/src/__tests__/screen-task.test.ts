import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asksToManipulateScreen, asksToReadScreen, routeByKeywords } from '../agents/router.js';
import { runScreenTask, requestedSubmission, browserFormSetup, nativeSnapshotReader, type FormDriver, type FormSnapshot } from '../tools/screenTask.js';
import { nativeFormFailure } from '../tools/nativeFormFailure.js';
import { extractJsonFromModelText, normalizeFormPlan } from '../tools/nativeFormJson.js';
import type { Provider, ProviderId, StreamOptions } from '../providers/types.js';
import type { ToolContext } from '../tools/registry.js';
import { formFollowup, clearForm, rememberForm } from '../tools/formFollowup.js';
import { currentScreenActivity } from '../remote/screenActivity.js';

test('browser setup preserves the exact form request and offers setup instead of upload', () => {
  const goal = 'Fill the form using Name Surya. Do not submit.';
  const result = browserFormSetup(goal);
  assert.equal(result.needsInput, true);
  assert.equal(result.complete, false);
  assert.equal(result.asked?.setup?.goal, goal);
  assert.equal(result.asked?.upload, undefined);
  assert.deepEqual(result.evidence, []);
});

test('native process failures explain recovery without leaking commands or form data', () => {
  for (const details of [{ killed: true }, { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }, { stderr: 'Access is denied.' }, {}]) {
    const error = Object.assign(new Error('Command failed: powershell.exe secret-form-payload'), details);
    const safe = nativeFormFailure(error);
    assert.match(safe.message, /helper|application/i);
    assert.doesNotMatch(safe.message, /powershell|secret-form-payload|Command failed/i);
    assert.doesNotMatch(safe.message, /connect.*helper|install.*helper|reload.*helper/i);
  }
  const aborted = Object.assign(new Error('Cancelled'), { name: 'AbortError' });
  assert.equal(nativeFormFailure(aborted), aborted);
});

test('form and quiz action requests are never routed to read-only screen vision', async () => {
  for (const text of ['Fill the form on my screen', 'Can you fill this form using name Surya?', 'Read the questions on my screen and answer the quiz', 'Write the quiz on screen', 'Answer this quiz', 'Select the checkbox on my screen', 'Complete this questionnaire']) {
    assert.equal(asksToManipulateScreen(text), true, text);
    assert.equal(asksToReadScreen(text), false, text);
    const route = await routeByKeywords(text);
    assert.equal(route?.fallback?.args.action, 'screen_task', text);
    assert.equal(route?.direct, true);
  }
  for (const text of ['Describe the form on my screen', 'What is on my screen?', 'How do I fill a form?', 'Create a quiz for class 5', 'Explain the answer to this quiz']) assert.equal(asksToManipulateScreen(text), false, text);
});

function fixture() {
  const screen: FormSnapshot = { ok: true, title: 'Form', url: 'https://test.local', controls: [
    { id: 'name', type: 'text', label: 'Name', value: '' },
    { id: 'radio-1', type: 'radio', label: '4', context: 'What is 2 + 2?', checked: false },
    { id: 'radio-2', type: 'radio', label: '4', context: 'What is 3 + 3?', checked: false },
    { id: 'check', type: 'checkbox', label: 'Music', checked: false },
    { id: 'country', type: 'select-one', label: 'Country', options: [{ label: 'India', value: 'IN', selected: false }] },
    { id: 'submit', type: 'submit', label: 'Submit' },
  ] };
  const actions: unknown[] = [];
  const driver: FormDriver = {
    async snapshot() { return structuredClone(screen); },
    async act(action) {
      actions.push(action);
      const control = screen.controls.find(c => c.id === action.id)!;
      if (action.action === 'fill') control.value = String(action.value);
      if (action.action === 'check') control.checked = action.checked;
      if (action.action === 'select') control.options!.forEach(o => { o.selected = o.label === action.value || o.value === action.value; });
      return { ok: true, verified: true };
    },
  };
  return { screen, actions, driver };
}
function context(plans: unknown[], id: ProviderId = 'ollama'): ToolContext {
  let index = 0;
  const provider: Provider = {
    id, label: id, isLocal: id === 'ollama' || id === 'lmstudio', supportsTools: false,
    async modelSupportsVision() { return false; },
    async isConfigured() { return true; }, async listModels() { return []; },
    async *stream(opts: StreamOptions) {
      assert.equal(opts.tools, undefined, 'Controller must work without native tool calling');
      const review = JSON.parse(opts.messages.at(-1)!.content).phase === 'review';
      const needsInput = (plans[index] as any)?.status === 'need_input';
      const plan = review && !needsInput ? { status: 'ready', actions: [] } : plans[index++];
      yield { text: JSON.stringify(plan, (key, value) => ['actions', 'checks'].includes(key) && Array.isArray(value)
        ? value.map(action => ({ confidence: 0.95, reason: 'Fixture action', ...action })) : value) };
      return {};
    },
  };
  return { signal: new AbortController().signal, progress() {}, reasoner: { provider, model: 'text-only-test-model' } };
}

for (const id of ['gemini', 'openai', 'anthropic', 'openrouter', 'ollama', 'lmstudio'] as ProviderId[]) {
  test(`answer-only layer fills text, radios and dropdowns using ${id} without model control IDs`, async () => {
    const { driver, screen, actions } = fixture();
    screen.controls = screen.controls.filter(c => !['radio-2', 'check', 'submit'].includes(c.id));
    const result = await runScreenTask('Fill this form: Name Surya, Country India. Answer 2 + 2.', context([
      { answers: [{ questionId: 'q1', answer: 'Surya' }, { questionId: 'q2', answer: '4' }, { question: 'Country', answer: 'India' }] },
      { status: 'done', actions: [] },
    ], id), driver);
    assert.equal(result.complete, true, JSON.stringify(result));
    assert.deepEqual(actions.map((a: any) => a.id), ['name', 'radio-1', 'country']);
    assert.equal(screen.controls[1].checked, true);
  });
}

test('the layer finishes a checkbox answer after DOM IDs change without another model choice', async () => {
  let generation = 0;
  const screen: FormSnapshot = { controls: [
    { id: 'a', type: 'checkbox', label: 'C++', context: 'Languages', checked: false },
    { id: 'b', type: 'checkbox', label: 'Python', context: 'Languages', checked: false },
    { id: 'c', type: 'checkbox', label: 'Java', context: 'Languages', checked: true },
  ] };
  const actions: string[] = [];
  const result = await runScreenTask('Fill this form. Languages C++ and Python.', context([
    { answers: [{ questionId: 'q1', answer: ['C++', 'Python'] }] }, { status: 'done', actions: [] },
  ]), {
    async snapshot() { return structuredClone(screen); },
    async act(action) {
      const c = screen.controls.find(c => c.id === action.id)!;
      actions.push(c.label); c.checked = action.checked;
      for (const c of screen.controls) c.id = `${c.label}-${++generation}`;
      return { ok: true, verified: true, after: structuredClone(c) };
    },
  });
  assert.equal(result.complete, true);
  assert.deepEqual(actions, ['C++', 'Python', 'Java']);
  assert.deepEqual(screen.controls.map(c => c.checked), [true, true, false]);
});

test('an unavailable action ID recovers into an answer-only plan using the same model', async () => {
  const { driver, screen, actions } = fixture();
  screen.controls = [screen.controls[0]];
  const result = await runScreenTask('Fill this form: Name Surya.', context([
    { status: 'continue', actions: [{ action: 'fill', id: 'unavailable-model-id', value: 'Wrong' }] },
    { answers: { q1: 'Surya' } }, { status: 'done', actions: [] },
  ]), driver);
  assert.equal(result.complete, true);
  assert.deepEqual(actions.map((a: any) => [a.id, a.value]), [['name', 'Surya']]);
});

test('pending answers cannot follow a page navigation into another form', async () => {
  const screen: FormSnapshot = { url: 'https://test.local/first', documentId: 'first', controls: [
    { id: 'one', type: 'text', label: 'First answer', value: '' },
    { id: 'two', type: 'text', label: 'Second answer', value: '' },
  ] };
  const actions: string[] = [];
  const result = await runScreenTask('Fill this form.', context([
    { answers: { q1: 'A', q2: 'B' } },
  ]), {
    async snapshot() { return structuredClone(screen); },
    async act(action) { actions.push(action.id); screen.controls[0].value = 'A'; screen.documentId = 'different'; screen.url = 'https://test.local/other'; return { ok: true, verified: true }; },
  });
  assert.equal(result.complete, false); assert.equal(result.needsInput, true);
  assert.deepEqual(actions, ['one']); assert.equal(screen.controls[1].value, '');
});

for (const id of ['ollama', 'lmstudio'] as ProviderId[]) {
  test(`${id} empty action output falls back to ordinary reasoning; application owns all input`, async () => {
    const { driver, screen, actions } = fixture();
    screen.controls = [screen.controls[1]];
    screen.plan = { status: 'continue', actions: [] };
    const ctx = context([], id); let calls = 0;
    ctx.reasoner!.provider.stream = async function* (opts) {
      calls++; assert.equal(opts.tools, undefined);
      const request = JSON.parse(opts.messages.at(-1)!.content);
      if (request.question) {
        assert.equal(opts.responseFormat, undefined, 'Plain-answer reasoning requires neither JSON mode nor tool calling');
        assert.equal(request.question.question, 'What is 2 + 2?');
        yield { text: 'The answer is 4.' };
      } else yield { text: '{"status":"continue","actions":[]}' };
      return {};
    };
    const result = await runScreenTask('Answer the questions on the screen.', ctx, driver);
    assert.equal(result.complete, true, JSON.stringify(result));
    assert.equal(calls, 2);
    assert.deepEqual(actions.map((a: any) => [a.action, a.id, a.checked]), [['check', 'radio-1', true]]);
  });
}

test('a local model can return a bare reasoning answer with no plan on a single question', async () => {
  const { driver, screen, actions } = fixture(); screen.controls = [screen.controls[1]];
  const ctx = context([]); let calls = 0;
  ctx.reasoner!.provider.stream = async function* () { calls++; yield { text: '4' }; return {}; };
  const result = await runScreenTask('Answer the questions on the screen.', ctx, driver);
  assert.equal(result.complete, true); assert.equal(calls, 1); assert.equal(actions.length, 1);
});

for (const id of ['gemini', 'openai', 'anthropic', 'openrouter', 'ollama', 'lmstudio'] as ProviderId[]) {
  test(`structured control uses ${id} with native tool calling disabled`, async () => {
    const { driver, screen, actions } = fixture();
    const result = await runScreenTask('Fill Name Surya, Country India, check Music and answer 2 + 2', context([
      ...[{ action: 'fill', id: 'name', value: 'Surya' }, { action: 'select', id: 'country', value: 'India' }, { action: 'check', id: 'check', checked: true }, { action: 'check', id: 'radio-1', checked: true }]
        .map(action => ({ status: 'continue', actions: [action] })),
      { status: 'done', actions: [], checks: [{ action: 'fill', id: 'name', value: 'Surya' }, { action: 'check', id: 'radio-1', checked: true }] },
    ], id), driver);
    assert.equal(result.complete, true);
    assert.equal(actions.length, 4);
    assert.equal(screen.controls.find(c => c.id === 'radio-2')?.checked, false, 'Same label in another question is untouched');
    assert.equal(actions.some((a: any) => a.id === 'submit'), false);
  });
}

test('missing personal information is requested without invented field values', async () => {
  const { driver, actions } = fixture();
  const result = await runScreenTask('Fill this form', context([{ status: 'need_input', actions: [], message: 'What name should I enter?' }]), driver);
  assert.equal(result.complete, false);
  assert.equal(result.needsInput, true);
  assert.match(result.reply || '', /name/);
  assert.equal(actions.length, 0);
});

test('an explicit radio answer resolves only to its unique observed option in the same question', async () => {
  const { driver, screen, actions } = fixture();
  screen.controls = [
    { id: 'wrong', type: 'radio', label: '3', context: 'What is 2 + 2?', checked: false },
    { id: 'correct', type: 'radio', label: '4', context: 'What is 2 + 2?', checked: false },
    { id: 'other', type: 'radio', label: '4', context: 'What is 3 + 3?', checked: false },
  ];
  const ctx = context([
    { status: 'continue', actions: [{ action: 'check', id: 'wrong', value: '4', confidence: 1 }] },
    { status: 'done', actions: [], checks: [{ action: 'check', id: 'correct', checked: true, confidence: 1 }] },
  ]);
  assert.equal((await runScreenTask('Answer 2 + 2', ctx, driver)).complete, true);
  assert.equal((actions[0] as any).id, 'correct');
  assert.equal(screen.controls[0].checked, false);
  assert.equal(screen.controls[2].checked, false);
});

test('a premature done reply receives explicit unanswered-question feedback before retrying', async () => {
  const { driver, screen } = fixture();
  screen.controls = [{ id: 'name', type: 'text', label: 'Name', value: '' }];
  const ctx = context([]);
  let decisions = 0;
  ctx.reasoner!.provider.stream = async function* (options) {
    const data = JSON.parse(options.messages.at(-1)!.content);
    if (decisions++ === 0) yield { text: JSON.stringify({ status: 'done', actions: [] }) };
    else if (decisions === 2) {
      assert.match(data.lastActionIssue, /skipped.*Name/);
      yield { text: JSON.stringify({ status: 'continue', actions: [{ action: 'fill', id: 'name', value: 'Surya', confidence: 1, reason: 'User supplied name' }] }) };
    } else yield { text: JSON.stringify({ status: 'done', actions: [], checks: [{ action: 'fill', id: 'name', value: 'Surya', confidence: 1, reason: 'Observed supplied value' }] }) };
    return {};
  };
  assert.equal((await runScreenTask('Fill this form. Name is Surya.', ctx, driver)).complete, true);
  assert.equal(screen.controls[0].value, 'Surya');
  assert.ok(decisions >= 2);
});

test('invalid IDs and implicit submission fail before changing any control', async () => {
  for (const bad of [{ action: 'fill', id: 'unknown', value: 'X' }, { action: 'click', id: 'submit' }]) {
    const { driver, actions } = fixture();
    await assert.rejects(runScreenTask('Fill this form', context([{ status: 'continue', actions: [{ action: 'fill', id: 'name', value: 'X' }, bad] }]), driver));
    assert.equal(actions.length, 0, 'Validate the whole batch before execution');
  }
  assert.equal(requestedSubmission('Fill and submit the form'), true);
  assert.equal(requestedSubmission("Fill the form, don't submit"), false);
});

test('a rejected value or false completion claim is never reported as success', async () => {
  const { driver } = fixture();
  driver.act = async () => ({ ok: false, error: 'value_did_not_stick' });
  await assert.rejects(runScreenTask('Fill Name X', context([{ status: 'continue', actions: [{ action: 'fill', id: 'name', value: 'X' }] }]), driver), /did_not_stick/);
  await assert.rejects(runScreenTask('Fill Name X', context([{ status: 'done', actions: [] }]), fixture().driver), /without an action/);
  await assert.rejects(runScreenTask('Fill Name X', context([{ status: 'done', actions: [], checks: [{ action: 'fill', id: 'name', value: 'X' }] }]), fixture().driver), /Completion check failed/);
});

test('Stop aborts a model that is still deciding and prevents input afterward', async () => {
  const { driver, actions } = fixture();
  const controller = new AbortController();
  const ctx = context([]);
  ctx.signal = controller.signal;
  ctx.reasoner!.provider.stream = async function* () { await new Promise(() => {}); return {}; };
  const result = runScreenTask('Fill Name X', ctx, driver);
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(result);
  assert.equal(actions.length, 0);
});

test('a reply resumes missing form details in the same conversation and clears after completion', async () => {
  const { driver, actions } = fixture();
  const first = context([{ status: 'need_input', actions: [], message: 'What name should I enter?' }]);
  first.conversationId = 'form-followup-test';
  await runScreenTask('Fill name', first, driver);
  assert.equal(formFollowup('another-conversation', 'Surya'), null);
  const goal = formFollowup(first.conversationId, 'My name is Surya');
  assert.match(goal!, /Fill name.*\n.*My name is Surya/);
  const reply = context([
    { status: 'continue', actions: [{ action: 'fill', id: 'name', value: 'Surya' }] },
    { status: 'done', actions: [], checks: [{ action: 'fill', id: 'name', value: 'Surya' }] },
  ]);
  reply.conversationId = first.conversationId;
  assert.equal((await runScreenTask(goal!, reply, driver)).complete, true);
  assert.equal(actions.length, 1);
  assert.equal(formFollowup(first.conversationId, 'More details'), null);
});

test('resuming after the page changed cannot type into a different form', async () => {
  const { driver, screen, actions } = fixture();
  const ctx = context([]); ctx.conversationId = 'form-changed-test';
  rememberForm(ctx.conversationId, 'Fill this form', screen);
  screen.url = 'https://other.local';
  await assert.rejects(runScreenTask(formFollowup(ctx.conversationId, 'Surya')!, ctx, driver), /waiting form changed/);
  assert.equal(actions.length, 0);
});

test('new commands and cancellation stop the form follow-up', () => {
  for (const text of ['Open Chrome', 'Can you play music', 'Describe my screen', 'Cancel', 'Fill this other form']) {
    rememberForm('new-command-test', 'Fill form', fixture().screen);
    assert.equal(formFollowup('new-command-test', text), null, text);
    assert.equal(formFollowup('new-command-test', 'Surya'), null);
  }
  clearForm('new-command-test');
});

test('native combo values are checked even when collapsed options are not exposed', async () => {
  const { driver, screen } = fixture();
  const country = screen.controls.find(c => c.id === 'country')!;
  country.type = 'combobox'; country.value = 'India'; country.options = [];
  const result = await runScreenTask('Use Country India', context([{ status: 'done', actions: [], checks: [{ action: 'select', id: 'country', value: 'India' }] }]), driver);
  assert.equal(result.complete, true);
});

test('completion on the first viewport scrolls and answers the next question before finishing', async () => {
  const controls = [{ id: 'q1', type: 'radio', label: '4', context: '2 + 2', checked: false }, { id: 'q2', type: 'radio', label: '6', context: '3 + 3', checked: false }];
  let page = 0; const actions: string[] = [];
  const driver: FormDriver = {
    async snapshot() {
      assert.equal(currentScreenActivity().mode, 'reading');
      return { ok: true, controls: [structuredClone(controls[page])], allControls: structuredClone(controls), scrollTargets: [{ id: 'quiz-panel', label: 'Quiz', canScrollUp: page > 0, canScrollDown: page === 0 }] };
    },
    async act(action) {
      assert.equal(currentScreenActivity().mode, 'acting'); actions.push(action.action);
      if (action.action === 'scroll') page = action.direction === 'top' ? 0 : 1;
      else controls.find(c => c.id === action.id)!.checked = action.checked!;
      return { ok: true, verified: true };
    },
  };
  const result = await runScreenTask('Answer all quiz questions', context([
    { status: 'continue', actions: [{ action: 'check', id: 'q1', checked: true }] },
    { status: 'done', actions: [], checks: [{ action: 'check', id: 'q1', checked: true }] },
    { status: 'continue', actions: [{ action: 'check', id: 'q2', checked: true }] },
    { status: 'done', actions: [], checks: [{ action: 'check', id: 'q2', checked: true }] },
  ]), driver);
  assert.equal(result.complete, true);
  assert.deepEqual(actions, ['check', 'scroll', 'check', 'scroll', 'scroll']);
  assert.ok(controls.every(c => c.checked));
});

test('a scroll that makes no progress cannot report a completed quiz', async () => {
  const driver: FormDriver = {
    async snapshot() { return { ok: true, controls: [], scrollTargets: [{ id: 'pane', label: 'Questions', canScrollUp: false, canScrollDown: true }] }; },
    async act() { return { ok: true, verified: false }; },
  };
  await assert.rejects(runScreenTask('Answer this quiz', context([{ status: 'done', actions: [] }]), driver), /Could not verify scrolling/);
});

test('Stop during lazy question loading prevents further actions', async () => {
  const abort = new AbortController(); let actions = 0;
  const ctx = context([]); ctx.signal = abort.signal;
  const driver: FormDriver = {
    async snapshot() { return { ok: true, controls: [], pending: true }; },
    async act() { actions++; return { ok: true, verified: true }; },
  };
  const work = runScreenTask('Answer this quiz', ctx, driver);
  setTimeout(() => { assert.equal(currentScreenActivity().mode, 'reading'); abort.abort(); }, 20);
  await assert.rejects(work); assert.equal(actions, 0);
});

test('a replaced field is inspected again before using its new observed ID', async () => {
  const { driver, screen, actions } = fixture();
  const apply = driver.act;
  let replaced = false;
  driver.act = async (...args) => {
    if (!replaced) { replaced = true; screen.controls[0].id = 'replacement-name'; return { ok: false, error: 'stale_control' }; }
    return apply(...args);
  };
  const result = await runScreenTask('Fill name Surya', context([
    { status: 'continue', actions: [{ action: 'fill', id: 'name', value: 'Surya' }] },
    { status: 'continue', actions: [{ action: 'fill', id: 'replacement-name', value: 'Surya' }] },
    { status: 'done', actions: [], checks: [{ action: 'fill', id: 'replacement-name', value: 'Surya' }] },
  ]), driver);
  assert.equal(result.complete, true);
  assert.deepEqual(actions, [{ action: 'fill', id: 'replacement-name', value: 'Surya', confidence: 0.95, reason: 'Fixture action' }]);
});

test('a failed completion check is rejected before scrolling past that question', async () => {
  const { driver, screen, actions } = fixture();
  let position = 0;
  driver.snapshot = async () => ({ ...structuredClone(screen), scrollTargets: [{ id: 'page', label: 'Page', canScrollUp: position > 0, canScrollDown: position === 0 }] });
  driver.act = async action => { actions.push(action); position = action.direction === 'top' ? 0 : 1; return { ok: true, verified: true }; };
  await assert.rejects(runScreenTask('Answer this quiz', context([{ status: 'done', actions: [], checks: [{ action: 'check', id: 'radio-1', checked: true }] }]), driver), /Completion check failed/);
  assert.ok(actions.every((a: any) => a.action === 'scroll'), 'Review may scroll, but a failed check cannot change a field');
});

test('a verified native field keeps its new observed ID after moving into view', async () => {
  const { driver, screen } = fixture();
  driver.act = async () => {
    screen.controls[0].id = 'visible-native-name'; screen.controls[0].value = 'Surya';
    return { ok: true, verified: true, after: structuredClone(screen.controls[0]) };
  };
  const result = await runScreenTask('Fill name Surya', context([
    { status: 'continue', actions: [{ action: 'fill', id: 'name', value: 'Surya' }] },
    { status: 'done', actions: [], checks: [{ action: 'fill', id: 'visible-native-name', value: 'Surya' }] },
  ]), driver);
  assert.equal(result.complete, true);
  assert.equal(result.evidence[0].action.id, 'visible-native-name');
});

test('a later accessibility timeout switches subsequent observations to screenshots without replaying input', async () => {
  const calls: Record<string, unknown>[] = [];
  const reader = nativeSnapshotReader('window', true, async (op, args) => {
    assert.equal(op, 'snapshot'); calls.push(args);
    if (calls.length === 2) throw nativeFormFailure({ killed: true });
    return { ok: true, window: 'window', controls: [{ id: 'name', type: 'text', label: 'Name' }], ...(args.visualOnly ? { via: 'windows-visual', image: { data: 'actual-frame' } } : {}) };
  });
  const signal = new AbortController().signal;
  await reader.read(signal);
  assert.equal((await reader.read(signal)).via, 'windows-visual');
  await reader.read(signal);
  assert.deepEqual(calls.map(c => c.visualOnly), [false, false, true, true]);
});

test('screenshot-only browsers expose a bounded page scroll probe', async () => {
  const reader = nativeSnapshotReader('window', true, async () => ({ ok: true, browser: true, window: 'window', via: 'windows-visual', controls: [],
    image: { mimeType: 'image/png', data: 'frame', width: 800, height: 600, bounds: { x: -800, y: 0, w: 800, h: 600 } } }));
  const snapshot = await reader.read(new AbortController().signal);
  assert.equal(snapshot.scrollTargets?.[0].probe, true);
  assert.equal(snapshot.scrollTargets?.[0].canScrollDown, true);
  assert.deepEqual(snapshot.scrollTargets?.[0].bounds, snapshot.image?.bounds);
});

test('a text-only native reader retries a smaller accessibility scan and never requests images', async () => {
  const calls: Record<string, unknown>[] = [];
  const reader = nativeSnapshotReader('window', false, async (op, args) => {
    assert.equal(op, 'snapshot'); calls.push(args);
    if (calls.length === 1) throw nativeFormFailure({ killed: true });
    return { ok: true, window: 'window', controls: [{ id: 'q', type: 'text', label: 'Question', value: '' }] };
  });
  const signal = new AbortController().signal;
  assert.equal((await reader.read(signal)).controls.length, 1);
  await reader.read(signal);
  assert.deepEqual(calls.map(c => c.lightweight), [false, true, true]);
  assert.ok(calls.every(c => c.capture === false && c.visualOnly === false));
});

test('post-dropdown inspection timeout resumes with the exposed option, answers later questions and reviews the form', async () => {
  let page = 0, opened = false, failRead = false;
  const country = { id: 'country', type: 'combobox', label: 'Country', value: '', context: 'Country' };
  const answer = { id: 'q2', type: 'radio', label: '4', context: '2 + 2', checked: false };
  const actions: string[] = [];
  const driver: FormDriver = {
    async snapshot() {
      if (failRead) { failRead = false; throw nativeFormFailure({ killed: true }); }
      return { ok: true, controls: page === 0 ? [structuredClone(country), ...(opened ? [{ id: 'india', type: 'listitem', label: 'India' }] : [])] : [structuredClone(answer)],
        allControls: [structuredClone(country), structuredClone(answer)],
        scrollTargets: [{ id: 'page', label: 'Form', canScrollUp: page > 0, canScrollDown: page === 0 }] };
    },
    async act(action) {
      actions.push(action.id);
      if (action.id === 'country') { opened = true; failRead = true; }
      if (action.id === 'india') { country.value = 'India'; opened = false; }
      if (action.id === 'q2') answer.checked = true;
      if (action.action === 'scroll') page = action.direction === 'top' ? 0 : 1;
      return { ok: true, verified: true };
    },
  };
  const result = await runScreenTask('Fill the entire form. Country India.', context([
    { status: 'continue', actions: [{ action: 'click', id: 'country' }] },
    { status: 'continue', actions: [{ action: 'click', id: 'india' }] },
    { status: 'done', actions: [], checks: [{ action: 'select', id: 'country', value: 'India' }] },
    { status: 'continue', actions: [{ action: 'check', id: 'q2', checked: true }] },
    { status: 'done', actions: [], checks: [{ action: 'check', id: 'q2', checked: true }] },
  ]), driver);
  assert.equal(result.complete, true);
  assert.equal(country.value, 'India'); assert.equal(answer.checked, true);
  assert.equal(actions.filter(id => id === 'country').length, 1, 'Interrupted opening click is never blindly replayed');
  assert.equal(actions.filter(id => id === 'page').length, 3, 'Answer traversal followed by top-to-bottom review');
  assert.ok(result.evidence.every(e => e.verified));
});

test('premature completion and forward scroll cannot skip an unanswered visible question', async () => {
  let answered = false; const actions: string[] = [];
  const driver: FormDriver = {
    async snapshot() { return { ok: true, controls: [{ id: 'q', type: 'radio', label: '4', context: '2 + 2', checked: answered }],
      scrollTargets: [{ id: 'page', label: 'Form', canScrollUp: false, canScrollDown: false }] }; },
    async act(action) { actions.push(action.action); answered = true; return { ok: true, verified: true }; },
  };
  const result = await runScreenTask('Answer all form questions', context([
    { status: 'done', actions: [] },
    { status: 'continue', actions: [{ action: 'scroll', id: 'page', direction: 'down' }] },
    { status: 'continue', actions: [{ action: 'check', id: 'q', checked: true }] },
    { status: 'done', actions: [], checks: [{ action: 'check', id: 'q', checked: true }] },
  ]), driver);
  assert.equal(result.complete, true); assert.deepEqual(actions, ['check']);
});

test('unknown scroll support needs two unchanged measured probes before treating the current viewport as the end', async () => {
  let probes = 0;
  const driver: FormDriver = {
    async snapshot() { return { ok: true, controls: [{ id: 'name', type: 'text', label: 'Name', value: 'Surya' }],
      scrollTargets: [{ id: 'probe', label: 'Form', probe: true, canScrollUp: false, canScrollDown: true }] }; },
    async act(action) { assert.equal(action.action, 'scroll'); probes++; return { ok: true, verified: false }; },
  };
  const done = { status: 'done', actions: [], checks: [{ action: 'fill', id: 'name', value: 'Surya' }] };
  const result = await runScreenTask('Fill the form. Name Surya.', context([done, done, done]), driver);
  assert.equal(result.complete, true); assert.equal(probes, 2);
});

test('the final viewport review repairs an earlier answer that changed while filling a later question', async () => {
  let page = 0, changedOnce = false;
  const controls = [{ id: 'q1', type: 'radio', label: '4', context: '2 + 2', checked: false }, { id: 'q2', type: 'radio', label: '6', context: '3 + 3', checked: false }];
  const answers: string[] = [];
  const driver: FormDriver = {
    async snapshot() { return { ok: true, controls: [structuredClone(controls[page])], allControls: structuredClone(controls),
      scrollTargets: [{ id: 'page', label: 'Questions', canScrollUp: page === 1, canScrollDown: page === 0 }] }; },
    async act(action) {
      if (action.action === 'scroll') page = action.direction === 'top' ? 0 : 1;
      else { answers.push(action.id); controls.find(c => c.id === action.id)!.checked = true;
        if (action.id === 'q2' && !changedOnce) { changedOnce = true; controls[0].checked = false; } }
      return { ok: true, verified: true };
    },
  };
  const result = await runScreenTask('Answer all quiz questions', context([
    { status: 'continue', actions: [{ action: 'check', id: 'q1', checked: true }] },
    { status: 'done', actions: [], checks: [{ action: 'check', id: 'q1', checked: true }] },
    { status: 'continue', actions: [{ action: 'check', id: 'q2', checked: true }] },
    { status: 'done', actions: [], checks: [{ action: 'check', id: 'q2', checked: true }] },
  ]), driver);
  assert.equal(result.complete, true); assert.ok(controls.every(c => c.checked));
  assert.deepEqual(answers, ['q1', 'q2', 'q1']);
});

test('checkbox requests normalize to explicit desired states and radio clicks stay selected', async () => {
  for (const [proposal, initial, expected, type] of [
    [{ action: 'check' }, false, true, 'checkbox'],
    [{ action: 'check', checked: 'true' }, false, true, 'checkbox'],
    [{ action: 'check', value: false }, true, false, 'checkbox'],
    [{ action: 'select', value: 'C++' }, false, true, 'checkbox'],
    [{ action: 'click' }, true, false, 'checkbox'],
    [{ action: 'click' }, true, true, 'radio'],
  ] as const) {
    let checked: boolean = initial;
    const driver: FormDriver = {
      async snapshot() { return { ok: true, controls: [{ id: 'cpp', type, label: 'C++', checked }] }; },
      async act(action) { assert.equal(action.action, 'check'); assert.equal(action.checked, expected);
        assert.equal(action.value, undefined); checked = action.checked!; return { ok: true, verified: true }; },
    };
    const result = await runScreenTask('Select only the C++ option', context([
      { status: 'continue', actions: [{ ...proposal, id: 'cpp' }] },
      { status: 'done', actions: [], checks: [{ action: 'check', id: 'cpp', checked: expected }] },
    ]), driver);
    assert.equal(result.complete, true); assert.equal(checked, expected);
  }
});

test('invalid checkbox state is corrected using feedback before any input', async () => {
  let checked = false, calls = 0, plans = 0;
  const ctx = context([]);
  ctx.reasoner!.provider.stream = async function* (opts) {
    assert.equal(opts.model, 'text-only-test-model');
    const request = JSON.parse(opts.messages.at(-1)!.content);
    if (plans === 1) assert.match(request.lastActionIssue, /checked must be true or false/);
    yield { text: JSON.stringify(plans++ === 0
      ? { status: 'continue', actions: [{ action: 'check', id: 'cpp', checked: 'C++', confidence: 1 }] }
      : checked ? { status: 'done', actions: [], checks: [{ action: 'check', id: 'cpp', checked: true, confidence: 1 }] }
      : { status: 'continue', actions: [{ action: 'check', id: 'cpp', checked: true, confidence: 1 }] }) }; return {};
  };
  const result = await runScreenTask('Select only C++', ctx, {
    async snapshot() { return { ok: true, controls: [{ id: 'cpp', type: 'checkbox', label: 'C++', checked }] }; },
    async act(a) { calls++; checked = a.checked!; return { ok: true, verified: true }; },
  });
  assert.equal(result.complete, true); assert.equal(calls, 1); assert.equal(plans, 3);
});

test('a covered checkbox is re-observed, then all multi-select choices and later questions are filled and reviewed', async () => {
  let page = 0, blocked = true;
  const fields = [
    { id: 'cpp', type: 'checkbox', label: 'C++', context: 'Select all compiled languages', checked: false },
    { id: 'rust', type: 'checkbox', label: 'Rust', context: 'Select all compiled languages', checked: false },
    { id: 'q2', type: 'radio', label: '4', context: '2 + 2', checked: false },
  ];
  const actions: string[] = [];
  const result = await runScreenTask('Answer every question on the form', context([
    { status: 'continue', actions: [{ action: 'check', id: 'cpp' }] },
    { status: 'continue', actions: [{ action: 'check', id: 'cpp' }] },
    { status: 'continue', actions: [{ action: 'check', id: 'rust', checked: 'true' }] },
    { status: 'done', actions: [], checks: [{ action: 'check', id: 'cpp' }, { action: 'check', id: 'rust' }] },
    { status: 'continue', actions: [{ action: 'check', id: 'q2' }] },
    { status: 'done', actions: [], checks: [{ action: 'check', id: 'q2' }] },
  ]), {
    async snapshot() { return { ok: true, controls: structuredClone(page === 0 ? fields.slice(0, 2) : fields.slice(2)),
      allControls: structuredClone(fields), scrollTargets: [{ id: 'page', label: 'Form', canScrollUp: page === 1, canScrollDown: page === 0 }] }; },
    async act(a) {
      actions.push(a.id);
      if (a.id === 'cpp' && blocked) { blocked = false; return { ok: false, error: 'control_covered' }; }
      if (a.action === 'scroll') {
        assert.ok(fields.slice(0, page === 0 ? 2 : 3).every(c => c.checked), 'Never scroll past unfinished choices');
        page = a.direction === 'top' ? 0 : 1;
      } else fields.find(c => c.id === a.id)!.checked = a.checked!;
      return { ok: true, verified: true };
    },
  });
  assert.equal(result.complete, true); assert.ok(fields.every(c => c.checked));
  assert.deepEqual(actions, ['cpp', 'cpp', 'rust', 'page', 'q2', 'page', 'page']);
  assert.ok(result.evidence.every(e => e.verified));
});

test('an unchanged covered target stops with a specific obstruction request and never scrolls past it', async () => {
  let attempts = 0;
  const plan = { status: 'continue', actions: [{ action: 'check', id: 'cpp' }] };
  const result = await runScreenTask('Fill the form', context([plan, plan]), {
    async snapshot() { return { ok: true, controls: [{ id: 'cpp', type: 'checkbox', label: 'C++', checked: false }],
      scrollTargets: [{ id: 'page', label: 'Form', canScrollDown: true, canScrollUp: false }] }; },
    async act(a) { assert.equal(a.id, 'cpp'); attempts++; return { ok: false, error: 'control_covered' }; },
  });
  assert.equal(result.complete, false); assert.equal(result.needsInput, true);
  assert.match(result.reply || '', /C\+\+.*covered/); assert.equal(attempts, 2); assert.equal(result.evidence.length, 0);
  assert.equal(result.asked?.upload, undefined, 'Targeting failures must not ask for personal data uploads');
});

test('a verified simple viewport advances immediately without needing a separate model done response', async () => {
  let page = 0;
  const fields = [{ id: 'q1', type: 'radio', label: '4', context: '2 + 2', checked: false },
    { id: 'q2', type: 'radio', label: '6', context: '3 + 3', checked: false }];
  const result = await runScreenTask('Answer all form questions', context([
    { status: 'continue', actions: [{ action: 'check', id: 'q1' }] },
    { status: 'continue', actions: [{ action: 'check', id: 'q2' }] },
    { status: 'done', actions: [], checks: [{ action: 'check', id: 'q2' }] },
  ]), {
    async snapshot() { return { ok: true, controls: [structuredClone(fields[page])], allControls: structuredClone(fields),
      scrollTargets: [{ id: 'page', label: 'Form', canScrollDown: page === 0, canScrollUp: page === 1 }] }; },
    async act(a) { if (a.action === 'scroll') page = a.direction === 'top' ? 0 : 1;
      else { assert.equal(a.id, fields[page].id); fields[page].checked = a.checked!; } return { ok: true, verified: true }; },
  });
  assert.equal(result.complete, true); assert.ok(fields.every(c => c.checked));
  assert.equal(result.evidence.filter(e => e.action.action === 'scroll').length, 3);
});

test('Google Forms style question lists select their child checkboxes individually before scrolling and reviewing', async () => {
  let page = 0;
  const options = [
    { id: 'cpp', type: 'checkbox', label: 'C++', context: 'Preferred Programming Languages', parentId: 'languages', checked: false },
    { id: 'python', type: 'checkbox', label: 'Python', context: 'Preferred Programming Languages', parentId: 'languages', checked: false },
    { id: 'java', type: 'checkbox', label: 'Java', context: 'Preferred Programming Languages', parentId: 'languages', checked: true },
  ];
  const answer = { id: 'math', type: 'edit', label: 'What is 2 + 2?', value: '' };
  const group = () => ({ id: 'languages', type: 'list', label: 'Preferred Programming Languages', choiceGroup: true,
    selectionSupported: false, optionIds: options.map(c => c.id), options: options.map(c => ({ label: c.label, value: c.label, selected: c.checked })) });
  const actions: string[] = [];
  const result = await runScreenTask('Fill the form. Choose C++ and Python for preferred programming languages and answer the math question.', context([
    { status: 'continue', actions: [{ action: 'select', id: 'languages', value: ['C++', 'Python'] }] },
    { status: 'done', actions: [], checks: [{ action: 'select', id: 'languages', value: ['C++', 'Python'] }] },
    { status: 'continue', actions: [{ action: 'fill', id: 'math', value: '4' }] },
    { status: 'done', actions: [], checks: [{ action: 'fill', id: 'math', value: '4' }] },
  ]), {
    async snapshot() { return { ok: true, controls: structuredClone(page === 0 ? [group(), ...options] : [answer]),
      allControls: structuredClone([group(), ...options, answer]),
      scrollTargets: [{ id: 'page', label: 'Form page', canScrollDown: page === 0, canScrollUp: page === 1 }] }; },
    async act(a) {
      assert.notEqual(a.id, 'languages', 'The question heading is never sent to native selection'); actions.push(a.id);
      if (a.action === 'scroll') {
        assert.deepEqual(options.map(c => c.checked), [true, true, false], 'Finish the requested set before advancing');
        page = a.direction === 'top' ? 0 : 1;
      } else if (a.action === 'fill') answer.value = String(a.value);
      else { assert.equal(a.action, 'check'); options.find(c => c.id === a.id)!.checked = a.checked!; }
      return { ok: true, verified: true };
    },
  });
  assert.equal(result.complete, true); assert.equal(answer.value, '4');
  assert.deepEqual(actions, ['cpp', 'python', 'java', 'page', 'math', 'page', 'page']);
});

test('pending group choices scroll into view and retain their desired state without replaying a stale batch', async () => {
  let page = 0, reads = 0;
  const options = [
    { id: 'cpp', type: 'checkbox', label: 'C++', context: 'Languages', parentId: 'languages', checked: false },
    { id: 'python', type: 'checkbox', label: 'Python', context: 'Languages', parentId: 'languages', checked: false },
  ];
  const group = { id: 'languages', type: 'list', label: 'Languages', choiceGroup: true, selectionSupported: false, optionIds: ['cpp', 'python'] };
  let lastInputRead = -1; const actions: string[] = [];
  const result = await runScreenTask('Fill all form questions', context([
    { status: 'continue', actions: [{ action: 'select', id: 'languages', value: ['C++', 'Python'] }] },
    { status: 'done', actions: [], checks: [{ action: 'select', id: 'languages', value: ['C++', 'Python'] }] },
  ]), {
    async snapshot() { reads++; return { ok: true, controls: structuredClone([group, options[page]]), allControls: structuredClone([group, ...options]),
      scrollTargets: [{ id: 'page', label: 'Tall form', canScrollDown: page === 0, canScrollUp: page === 1 }] }; },
    async act(a) {
      assert.ok(reads > lastInputRead, 'Each input must use a new observation'); lastInputRead = reads; actions.push(a.id);
      if (a.action === 'scroll') page = a.direction === 'top' ? 0 : 1;
      else { assert.equal(a.id, options[page].id, 'Only the current visible checkbox may be clicked'); options[page].checked = a.checked!; }
      return { ok: true, verified: true };
    },
  });
  assert.equal(result.complete, true); assert.deepEqual(actions, ['cpp', 'page', 'python', 'page', 'page']);
});

test('a same-label option in another question cannot be selected through a question container', async () => {
  let inputs = 0;
  const ctx = context([]);
  let call = 0;
  ctx.reasoner!.provider.stream = async function* (opts) {
    const request = JSON.parse(opts.messages.at(-1)!.content);
    if (call++) { assert.match(request.lastActionIssue, /unavailable or ambiguous/);
      yield { text: JSON.stringify({ status: 'need_input', actions: [], message: 'C++ is not available in the requested group.' }) };
    } else yield { text: JSON.stringify({ status: 'continue', actions: [{ action: 'select', id: 'languages', value: ['C++'], confidence: 1 }] }) };
    return {};
  };
  const result = await runScreenTask('Select the requested form languages', ctx, {
    async snapshot() { return { ok: true, controls: [
      { id: 'languages', type: 'list', label: 'Languages', choiceGroup: true, optionIds: ['python'] },
      { id: 'python', type: 'checkbox', label: 'Python', checked: false },
      { id: 'other-cpp', type: 'checkbox', label: 'C++', context: 'Another question', checked: false },
    ] }; }, async act() { inputs++; return { ok: true, verified: true }; },
  });
  assert.equal(result.needsInput, true); assert.equal(inputs, 0);
});

test('not_selectable is corrected through visible child controls using the same text model', async () => {
  let checked = false, failed = false; const actions: string[] = [];
  const result = await runScreenTask('Fill the form', context([
    { status: 'continue', actions: [{ action: 'select', id: 'languages', value: 'C++' }] },
    { status: 'continue', actions: [{ action: 'check', id: 'cpp', checked: true }] },
    { status: 'done', actions: [], checks: [{ action: 'check', id: 'cpp', checked: true }] },
  ]), {
    async snapshot() { return { ok: true, controls: [
      { id: 'languages', type: 'list', label: 'Preferred Programming Languages', ...(failed ? { choiceGroup: true, optionIds: ['cpp'] } : {}) },
      { id: 'cpp', type: 'checkbox', label: 'C++', checked },
    ] }; }, async act(a) { actions.push(a.id);
      if (a.id === 'languages') { failed = true; return { ok: false, error: 'not_selectable' }; }
      checked = a.checked!; return { ok: true, verified: true }; },
  });
  assert.equal(result.complete, true); assert.deepEqual(actions, ['languages', 'cpp']);
});

test('an inaccessible question container remains incomplete after bounded same-model recovery', async () => {
  let attempts = 0;
  const plan = { status: 'continue', actions: [{ action: 'select', id: 'languages', value: 'C++' }] };
  const result = await runScreenTask('Fill the form', context([plan, plan]), {
    async snapshot() { return { ok: true, controls: [{ id: 'languages', type: 'list', label: 'Preferred Programming Languages' }] }; },
    async act() { attempts++; return { ok: false, error: 'not_selectable' }; },
  });
  assert.equal(result.complete, false); assert.equal(result.needsInput, true);
  assert.match(result.reply || '', /selected model needs image support/); assert.equal(attempts, 2);
});

test('failed list selection falls back to actual on-screen answer targets with the exact selected image model', async () => {
  let cpp = false, python = false, containerAttempts = 0, clicks = 0, imageReads = 0;
  const ctx = context([]); ctx.reasoner!.model = 'chosen-image-model';
  ctx.reasoner!.provider.modelSupportsVision = async () => true;
  ctx.reasoner!.provider.stream = async function* (opts) {
    assert.equal(opts.model, 'chosen-image-model');
    const last = opts.messages.at(-1)!; const request = JSON.parse(last.content);
    let plan;
    if (last.images?.length) {
      imageReads++; assert.deepEqual(request.blockedControls.map((c: any) => c.id), ['languages']);
      assert.equal(request.accessibleControls.some((c: any) => c.id === 'languages'), false);
      plan = !cpp ? { status: 'continue', actions: [{ action: 'check', id: 0, checked: true, confidence: 1 }] }
        : !python ? { status: 'continue', actions: [{ action: 'check', id: 1, checked: true, confidence: 1 }] }
        : { status: 'done', actions: [], checks: [{ action: 'check', id: 0, checked: true, confidence: 1 }, { action: 'check', id: 1, checked: true, confidence: 1 }] };
      yield { text: JSON.stringify({ controls: [
        ['checkbox', 'C++', 'Preferred Programming Languages', null, cpp, [60, 70, 20, 20], '', 1],
        ['checkbox', 'Python', 'Preferred Programming Languages', null, python, [60, 110, 20, 20], '', 1],
      ], plan }) };
    } else {
      const controls = request.screen.controls;
      const target = controls.find((c: any) => c.type === 'checkbox' && !c.checked);
      const group = controls.find((c: any) => c.type === 'list' && c.label === 'Preferred Programming Languages');
      plan = target ? { status: 'continue', actions: [{ action: 'check', id: target.id, checked: true, confidence: 1 }] }
        : group ? { status: 'continue', actions: [{ action: 'select', id: group.id, value: ['C++', 'Python'], confidence: 1 }] }
        : { status: 'done', actions: [], checks: controls.map((c: any) => ({ action: 'check', id: c.id, checked: true, confidence: 1 })) };
      yield { text: JSON.stringify(plan) };
    }
    return {};
  };
  const result = await runScreenTask('Fill all form questions. Choose C++ and Python.', ctx, {
    async snapshot() { return { ok: true, window: 'test-window',
      controls: [{ id: 'languages', type: 'list', label: 'Preferred Programming Languages', selectionSupported: false, bounds: { x: 30, y: 30, w: 400, h: 200 } }],
      image: { mimeType: 'image/jpeg', data: `frame-${cpp}-${python}`, width: 800, height: 400, bounds: { x: 0, y: 0, w: 800, h: 400 } } }; },
    async act(a, before) {
      if (a.id === 'languages') { containerAttempts++; return { ok: false, error: 'not_selectable' }; }
      const target = before.controls.find(c => c.id === a.id)!;
      assert.equal(target.source, 'vision'); assert.equal(a.action, 'check'); assert.equal(a.checked, true);
      if (target.label === 'C++') cpp = true; else if (target.label === 'Python') python = true; else assert.fail('Unexpected answer target');
      clicks++; return { ok: true, verified: false };
    },
  });
  assert.equal(result.complete, true); assert.equal(containerAttempts, 1); assert.equal(clicks, 2);
  assert.equal(cpp && python, true); assert.equal(imageReads, 3);
});

test('extractJsonFromModelText handles markdown fences, preambles, and trailing commas', () => {
  const markdown = "Here is your form plan:\n```json\n{\n  \"status\": \"continue\",\n  \"actions\": [\n    {\"action\": \"fill\", \"id\": \"c1\", \"value\": \"Surya\",},\n  ],\n}\n```\nDone.";
  const parsed = extractJsonFromModelText(markdown);
  assert.equal(parsed.status, 'continue');
  assert.equal(parsed.actions[0].value, 'Surya');
});

test('normalizeFormPlan unwraps singular action, bare arrays, and status synonyms', () => {
  const bareArray = [{ action: 'fill', id: 'name', value: 4 }];
  const norm1 = normalizeFormPlan(bareArray);
  assert.equal(norm1.status, 'continue');
  assert.equal(norm1.actions[0].action, 'fill');
  assert.equal(norm1.actions[0].value, '4');

  const singleAction = { action: 'type', id: 'q1', value: 'Hello' };
  const norm2 = normalizeFormPlan(singleAction);
  assert.equal(norm2.status, 'continue');
  assert.equal(norm2.actions[0].action, 'fill');

  const completed = { status: 'completed', actions: [] };
  const norm3 = normalizeFormPlan(completed);
  assert.equal(norm3.status, 'done');

  const needInput = { status: 'need_input', message: 'What is your email?' };
  const norm4 = normalizeFormPlan(needInput);
  assert.equal(norm4.status, 'need_input');
  assert.deepEqual(norm4.actions, []);
  assert.equal(norm4.message, 'What is your email?');

  const manyActions = {
    status: 'continue',
    actions: Array.from({ length: 20 }, (_, i) => ({ action: 'fill', id: `q${i}`, value: `ans${i}` })),
  };
  const norm5 = normalizeFormPlan(manyActions);
  assert.equal(norm5.actions.length, 12);
});

test('screenTask parses real-world model outputs with markdown, numeric values, and radio fills', async () => {
  let nameValue = '';
  const driver: FormDriver = {
    async snapshot() { return { ok: true, controls: [{ id: 'name', type: 'text', label: 'Name', value: nameValue }] }; },
    async act(action) {
      assert.equal(action.action, 'fill');
      assert.equal(action.value, '42');
      nameValue = '42';
      return { ok: true, verified: true };
    },
  };
  const ctx = context([]);
  ctx.reasoner!.provider.stream = async function* (opts) {
    const isReview = JSON.parse(opts.messages.at(-1)!.content).phase === 'review';
    if (isReview) {
      yield { text: "```json\n{\"status\": \"ready\", \"actions\": []}\n```" };
    } else if (!nameValue) {
      yield { text: "Here is what to do:\n```json\n{\n  \"status\": \"continue\",\n  \"actions\": [\n    {\"action\": \"type\", \"id\": \"name\", \"value\": 42}\n  ]\n}\n```" };
    } else {
      yield { text: "```json\n{\n  \"status\": \"done\",\n  \"actions\": [],\n  \"checks\": [\n    {\"action\": \"fill\", \"id\": \"name\", \"value\": \"42\"}\n  ]\n}\n```" };
    }
    return {};
  };

  const result = await runScreenTask('Enter 42 for Name', ctx, driver);
  assert.equal(result.complete, true);
  assert.equal(nameValue, '42');
});

test('screenTask auto-converts fill on radio or checkbox to check: true', async () => {
  let checked = false;
  const driver: FormDriver = {
    async snapshot() { return { ok: true, controls: [{ id: 'radio-1', type: 'radio', label: '4', context: 'What is 2 + 2?', checked }] }; },
    async act(action) {
      assert.equal(action.action, 'check');
      assert.equal(action.checked, true);
      checked = true;
      return { ok: true, verified: true };
    },
  };
  const ctx = context([
    { status: 'continue', actions: [{ action: 'fill', id: 'radio-1', value: '4' }] },
    { status: 'done', actions: [], checks: [{ action: 'check', id: 'radio-1', checked: true }] },
  ]);
  const result = await runScreenTask('Answer 2 + 2', ctx, driver);
  assert.equal(result.complete, true);
  assert.equal(checked, true);
});

test('keyword routing accurately directs questions on screen and click screen to screen_task', async () => {
  for (const text of [
    'Answer the questions on my screen',
    'Solve the questions on screen',
    'Answer the quiz on my screen',
    'Solve the problems on my screen',
    'Click on the screen to select the option',
  ]) {
    assert.equal(asksToManipulateScreen(text), true, text);
    assert.equal(asksToReadScreen(text), false, text);
    const route = await routeByKeywords(text);
    assert.equal(route?.fallback?.args.action, 'screen_task', text);
  }
});


test('empty accessibility success retries local capture before reporting unreadable screen', async () => {
  const calls: Record<string, unknown>[] = [];
  const reader = nativeSnapshotReader('window', true, async (_op, args) => {
    calls.push(args);
    return args.visualOnly
      ? { ok: true, window: 'window', controls: [], via: 'windows-visual', image: { data: 'frame' } }
      : { ok: true, window: 'window', controls: [] };
  });
  assert.ok((await reader.read(new AbortController().signal)).image);
  assert.deepEqual(calls.map(c => c.visualOnly), [false, true]);
});
