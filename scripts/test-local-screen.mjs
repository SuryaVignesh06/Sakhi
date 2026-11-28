import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { ComputerUseEngine } from '../server/src/computerUse/engine.ts';
import { ocr } from '../server/src/remote/ocr.ts';

// A real rendered screen and real pointer/keyboard events; the test provider
// receives only application-generated text, never images or DOM selectors.
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 500 } });
  await page.setContent(`<style>body{font:28px Arial;padding:40px}label{display:block}input{display:block;width:320px;height:40px;font:24px Arial;margin:15px 0 35px}button{font:28px Arial;padding:12px}</style>
    <label>Full name<input id="name"></label><button onclick="document.getElementById('result').textContent='Welcome '+document.getElementById('name').value">Preview</button><p id="result"></p>`);
  let calls = 0, inputs = 0;
  const result = await new ComputerUseEngine().execute('Type Surya into Full name and click Preview', {
    signal: AbortSignal.timeout(90000), progress() {}, reasoner: { model: 'text-only-test', provider: {
      id: 'ollama', label: 'Text only test', isLocal: true,
      async isConfigured() { return true; }, async listModels() { return [{ id: 'text-only-test', name: 'Test', supportsVision: false }]; },
      async *stream(opts) {
        calls++; assert.ok(opts.messages.every(m => !m.images?.length));
        const screen = JSON.parse(opts.messages.at(-1).content).screen;
        if (process.env.SAKHI_SCREEN_TEST_DEBUG) console.log('Observed', JSON.stringify(screen));
        let plan;
        if (screen.text.includes('Welcome Surya')) plan = { status: 'done', checks: [{ textIncludes: 'Welcome Surya' }] };
        else {
          const field = screen.controls.find(c => c.type === 'edit' && c.label === 'Full name');
          assert.ok(field, 'OCR must locate the actual editable field');
          const target = field.value === 'Surya' ? screen.controls.find(c => c.label === 'Preview') : field;
          assert.ok(target, 'OCR must locate Preview');
          plan = { status: 'continue', action: { type: target === field ? 'TYPE' : 'CLICK', target: { id: target.id }, value: 'Surya', confidence: 0.95, reason: 'Requested operation' } };
        }
        yield { text: JSON.stringify(plan) }; return {};
      },
    } },
  }, { mode: 'desktop', driver: {
    async snapshot() { const snapshot = { window: 'fixture', controls: [], image: { mimeType: 'image/png', data: (await page.screenshot()).toString('base64'),
      width: 800, height: 500, bounds: { x: -1600, y: 50, w: 1600, h: 1000 } } };
      return snapshot; },
    async act(action, before) {
      inputs++;
      const c = before.controls.find(c => c.id === action.id); assert.ok(c?.bounds);
      if (process.env.SAKHI_SCREEN_TEST_DEBUG) console.log('Input', action, c);
      await page.mouse.click((c.bounds.x + c.bounds.w / 2 + 1600) / 2, (c.bounds.y + c.bounds.h / 2 - 50) / 2);
      if (action.action === 'fill') { await page.keyboard.press('Control+A'); await page.keyboard.insertText(action.value); }
      return { ok: true };
    },
  } });
  assert.equal(result.complete, true, JSON.stringify(result));
  assert.equal(await page.locator('#name').inputValue(), 'Surya');
  assert.equal(await page.locator('#result').textContent(), 'Welcome Surya');
  assert.equal(inputs, 2); assert.equal(calls, 3);
  console.log('PASS: real screenshot OCR → text-only planner → scaled pointer click and typing → fresh OCR verification');
} finally { await browser.close(); await ocr.close(); }
