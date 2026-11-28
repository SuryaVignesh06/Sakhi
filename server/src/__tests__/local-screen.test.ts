import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withLocalScreen } from '../computerUse/localScreen.js';
import { SelectedComputerProvider } from '../computerUse/provider.js';
import { ComputerUseSession } from '../computerUse/session.js';
import { restoreOcrCoordinates } from '../remote/ocr.js';
import type { FormSnapshot, FormDriver } from '../tools/screenTask.js';
import type { ToolContext } from '../tools/registry.js';

function fixture() {
  let moved = false, clicked = false;
  const raw: FormSnapshot = { window: 'test', controls: [], image: { mimeType: 'image/png', data: 'fixture',
    width: 400, height: 300, bounds: { x: -800, y: 100, w: 800, h: 600 } } };
  const base: FormDriver = { async snapshot() { return structuredClone(raw); }, async act() { clicked = true; raw.image!.data = 'clicked'; return { ok: true }; } };
  const driver = withLocalScreen(base, async () => ({ controls: [], text: clicked ? 'Opened' : 'Settings', lines: [
    { text: clicked ? 'Opened' : 'Settings', words: [{ text: clicked ? 'Opened' : 'Settings', x: moved ? 100 : 20, y: 30, w: 80, h: 20 }] },
  ] }));
  return { raw, driver, move() { moved = true; raw.image!.data = 'moved'; }, clicked: () => clicked };
}
const signal = () => new AbortController().signal;

test('Windows OCR deskew coordinates rotate back around the image center', () => {
  const lines = [{ text: 'Test', words: [{ text: 'Test', x: 60, y: 40, w: 20, h: 10 }] }];
  const word = restoreOcrCoordinates(lines, 90, 100, 100)[0].words[0];
  assert.ok(Math.abs(word.x - 50) < 0.001 && Math.abs(word.y - 60) < 0.001);
  assert.ok(Math.abs(word.w - 10) < 0.001 && Math.abs(word.h - 20) < 0.001);
  assert.equal(restoreOcrCoordinates(lines, null, 100, 100), lines);
});

test('identical captures reuse OCR but changed frames are read again', async () => {
  let reads = 0;
  const raw: FormSnapshot = { controls: [], image: { mimeType: 'image/png', data: 'frame', width: 10, height: 10, bounds: { x: 0, y: 0, w: 10, h: 10 } } };
  const driver = withLocalScreen({ async snapshot() { return raw; }, async act() { return { ok: true }; } },
    async () => { reads++; return { controls: [], text: 'Screen' }; });
  await driver.snapshot(signal()); await driver.snapshot(signal());
  assert.equal(reads, 1);
  raw.image!.data = 'new frame'; await driver.snapshot(signal());
  assert.equal(reads, 2);
});

test('local OCR text becomes grounded click targets with scaled negative desktop origins', async () => {
  const f = fixture(), s = signal(), before = await f.driver.snapshot(s);
  const c = before.controls[0];
  assert.equal(c.type, 'ocr-text');
  assert.deepEqual(c.bounds, { x: -760, y: 160, w: 160, h: 40 });
  const result = await f.driver.act({ action: 'click', id: c.id }, before, s, false);
  assert.equal(f.clicked(), true); assert.equal(result.snapshotAfter?.text, 'Opened');
});

test('moved OCR targets and typing into plain text do not dispatch input', async () => {
  for (const move of [false, true]) {
    const f = fixture(), s = signal(), before = await f.driver.snapshot(s);
    if (move) f.move();
    const result = await f.driver.act({ action: move ? 'click' : 'fill', id: before.controls[0].id, value: 'hello' }, before, s, false);
    assert.equal(result.ok, false); assert.equal(f.clicked(), false);
  }
});

test('semantic targets take precedence and password screens skip local OCR', async () => {
  const f = fixture();
  f.raw.controls = [{ id: 'native', label: 'Settings', type: 'button', bounds: { x: -780, y: 140, w: 200, h: 80 } }];
  assert.deepEqual((await f.driver.snapshot(signal())).controls.map(c => c.id), ['native']);
  f.raw.controls[0].password = true;
  assert.equal((await f.driver.snapshot(signal())).text, undefined);
});

test('text-only selected provider receives OCR text and IDs without screenshot payloads', async () => {
  const f = fixture(); let called = false;
  const ctx: ToolContext = { signal: signal(), progress() {}, reasoner: { model: 'local-text', provider: {
    id: 'ollama', label: 'local', isLocal: true,
    async isConfigured() { return true; }, async listModels() { return [{ id: 'local-text', name: 'local-text', supportsVision: false }]; },
    async *stream(opts) {
      called = true;
      assert.ok(opts.messages.every(m => !m.images?.length));
      const screen = JSON.parse(String(opts.messages.at(-1)!.content)).screen;
      assert.equal(screen.text, 'Settings'); assert.equal(screen.controls[0].id, 'c1');
      yield { text: JSON.stringify({ status: 'continue', action: { type: 'CLICK', target: { id: 'c1' }, confidence: 0.95, reason: 'Open settings' } }) };
      return {};
    },
  } } };
  const snapshot = await f.driver.snapshot(ctx.signal);
  const observation = new ComputerUseSession(ctx, 'Open settings').observe(snapshot);
  const result = await new SelectedComputerProvider(ctx).nextAction('Open settings', observation, [], ctx.signal);
  assert.equal(called, true); assert.equal(result.action?.target?.id, snapshot.controls[0].id);
});
