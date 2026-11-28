import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ComputerUseEngine } from '../computerUse/engine.js';
import { matchControl, targetVariants } from '../computerUse/directTarget.js';
import { describeComputerAction } from '../computerUse/authorize.js';
import { textClick } from '../computerUse/directTarget.js';
import { compactTools, contextFor, estimateTokens } from '../providers/localPrompt.js';
import { findText } from '../remote/ocr.js';
import type { FormDriver, FormSnapshot } from '../tools/screenTask.js';
import type { ToolContext } from '../tools/registry.js';
import type { Provider, ToolSchema } from '../providers/types.js';
import type { ScreenObservation } from '../computerUse/protocol.js';

function ctx(onModel: () => unknown): ToolContext & { calls: number } {
  const out = { calls: 0 } as ToolContext & { calls: number };
  const provider: Provider = { id: 'ollama', label: 'selected', isLocal: true,
    async isConfigured() { return true; }, async listModels() { return [{ id: 'chosen', name: 'chosen' }]; },
    async *stream() { out.calls++; yield { text: JSON.stringify(onModel()) }; return {}; } };
  return Object.assign(out, { signal: new AbortController().signal, progress() {}, reasoner: { provider, model: 'chosen' } });
}

function fixture(controls: FormSnapshot['controls']) {
  const snapshot: FormSnapshot = { ok: true, title: 'Fixture', controls, viewport: { x: 0, y: 0, w: 800, h: 600 } };
  const actions: string[] = [];
  const driver: FormDriver = {
    async snapshot() { return structuredClone(snapshot); },
    async act(action) {
      actions.push(`${action.action}:${action.id}`);
      const c = snapshot.controls.find((x) => x.id === action.id)!;
      if (action.action === 'fill') c.value = String(action.value);
      if (action.action === 'click') snapshot.text = `pressed ${c.label}`;
      return { ok: true, verified: true };
    },
  };
  return { snapshot, actions, driver };
}

test('a named click is done by accessible name, with no model call', async () => {
  const f = fixture([{ id: 'b1', type: 'button', label: 'Save' }, { id: 'b2', type: 'button', label: 'Cancel' }]);
  const c = ctx(() => { throw new Error('the model must not be asked'); });
  const r = await new ComputerUseEngine().execute('Click Save', c, { mode: 'desktop', driver: f.driver, direct: { kind: 'click', target: 'the Save button' } });
  assert.equal(r.complete, true);
  assert.equal(c.calls, 0);
  assert.deepEqual(f.actions, ['click:b1']);
  assert.match(r.reply!, /Save/);
});

test('a named type fills the named field and verifies its value, with no model call', async () => {
  const f = fixture([{ id: 'q', type: 'edit', label: 'Search', value: '' }, { id: 'b', type: 'button', label: 'Search' }]);
  const c = ctx(() => { throw new Error('the model must not be asked'); });
  const r = await new ComputerUseEngine().execute('Type', c, { mode: 'desktop', driver: f.driver, direct: { kind: 'type', target: 'search box', text: 'weather' } });
  assert.equal(r.complete, true);
  assert.equal(c.calls, 0);
  assert.equal(f.snapshot.controls[0].value, 'weather');
});

test('two equally good matches are never guessed: the model decides', async () => {
  const f = fixture([{ id: 'a', type: 'button', label: 'Save' }, { id: 'b', type: 'button', label: 'Save' }]);
  const c = ctx(() => ({ status: 'need_input', message: 'Which Save?' }));
  const r = await new ComputerUseEngine().execute('Click Save', c, { mode: 'desktop', driver: f.driver, direct: { kind: 'click', target: 'Save' } });
  assert.equal(c.calls, 1);
  assert.equal(r.needsInput, true);
  assert.deepEqual(f.actions, []);
});

test('password, disabled and hidden controls are never matched', () => {
  const s: FormSnapshot = { controls: [
    { id: 'p', type: 'edit', label: 'Password', password: true },
    { id: 'd', type: 'button', label: 'Send', disabled: true },
    { id: 'h', type: 'button', label: 'Open', visible: false },
  ] };
  assert.equal(matchControl(s, { kind: 'type', target: 'password', text: 'x' }), null);
  assert.equal(matchControl(s, { kind: 'click', target: 'Send' }), null);
  assert.equal(matchControl(s, { kind: 'click', target: 'Open' }), null);
});

test('target wording is reduced to the name a control would carry', () => {
  assert.ok(targetVariants('the Send button in WhatsApp').includes('send'));
  assert.ok(targetVariants('Search box').includes('search'));
});

test('a click on OCR-read text is judged as a click on that text, not an unidentified point', () => {
  const snapshot: FormSnapshot = { controls: [], title: 'Paint', viewport: { x: 0, y: 0, w: 800, h: 600 } };
  const observation = { observationId: 'o', timestamp: 1, screenWidth: 800, screenHeight: 600, coordinateSpace: 'desktop-physical',
    grounding: 'UIA', semanticElements: [], snapshot, viewport: snapshot.viewport } as ScreenObservation;
  const action = textClick({ text: 'Resize', x: 100, y: 50 });
  const seen = describeComputerAction(action, observation, 'Resize')!;
  assert.equal(seen.label, 'Resize');
  assert.notEqual(seen.identified, false);
  /* Without Sakhi's own reading the same point stays unidentified. */
  assert.equal(describeComputerAction(action, observation)!.identified, false);
});

test('OCR text search finds a run of words and refuses nothing it cannot see', () => {
  const w = (text: string, x: number) => ({ text, x, y: 10, w: 40, h: 12 });
  const lines = [{ text: 'File Edit View', words: [w('File', 0), w('Edit', 50), w('View', 100)] },
    { text: 'Save as PDF', words: [w('Save', 0), w('as', 50), w('PDF', 100)] }];
  assert.equal(findText(lines, 'save as').length, 1);
  assert.equal(findText(lines, 'Edit')[0].x, 50);
  assert.equal(findText(lines, 'Print').length, 0);
});

test('local prompts keep every tool and parameter, in fewer words', () => {
  const long = 'x'.repeat(50);
  const tool: ToolSchema = { type: 'function', function: { name: 'desktop', description: `Controls the desktop. ${long} ${long} ${long} ${long} ${long}.`,
    parameters: { type: 'object', properties: {
      action: { type: 'string', enum: ['open', 'close'], description: `open opens an app — ${long}. close closes it. ${long} ${long} ${long} ${long} ${long} ${long} ${long}` },
      app: { type: 'string', description: `The app. ${long} ${long} ${long}` },
    }, required: ['action'] } } };
  const [c] = compactTools([tool]);
  const props = (c.function.parameters as any).properties;
  assert.equal(c.function.name, 'desktop');
  assert.deepEqual(props.action.enum, ['open', 'close']);
  assert.deepEqual((c.function.parameters as any).required, ['action']);
  assert.ok(JSON.stringify(c).length < JSON.stringify(tool).length);
  assert.match(props.action.description, /open opens an app/);
  assert.match(props.action.description, /close closes it/);
});

test('the Ollama window fits the prompt and never shrinks for a model', () => {
  assert.equal(contextFor('m-test', 1000, 500), 12288);
  assert.equal(contextFor('m-test', 12000, 2048), 16384);
  assert.equal(contextFor('m-test', 100, 100), 16384);
  assert.ok(estimateTokens([{ role: 'user', content: 'a'.repeat(3300) }]) >= 1000);
});
