import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { runScreenTask } from '../server/src/tools/screenTask.ts';
const source = await readFile('extensions/sakhi-youtube/page.js', 'utf8');
const browser = await chromium.launch({ headless: true });
try {
  for (const nested of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 900, height: 650 } });
    await page.route('http://localhost/sakhi-fixture', route => route.fulfill({ contentType: 'text/html', body: '<title>Fixture</title>' }));
    await page.goto('http://localhost/sakhi-fixture');
    await page.setContent(`<style>body{font:18px Arial;margin:24px}label{display:block;padding:20px 8px}input{display:block;height:32px;width:300px}#panel{${nested ? 'height:420px;overflow:auto;border:1px solid #aaa' : ''}}</style>
      <h1>Profile form</h1><div id="panel">${Array.from({ length: 12 }, (_, i) => `<label>Field ${i + 1}<input id="f${i + 1}"></label>`).join('')}</div>`);
    await page.evaluate(source);
    const run = (op, args = {}) => page.evaluate(({ op, args }) => globalThis.__sakhiPage.run(op, args), { op, args });
    let calls = 0, scrolls = 0; const started = performance.now();
    const result = await runScreenTask('Fill every field in this form with its label as the value. Do not submit.', {
      signal: AbortSignal.timeout(60000), progress() {}, reasoner: { model: 'text-test', provider: {
        id: 'ollama', label: 'Text test', isLocal: true, async isConfigured() { return true; }, async listModels() { return []; }, async modelSupportsVision() { return false; },
        async *stream(opts) {
          calls++;
          const screen = JSON.parse(opts.messages.at(-1).content).screen;
          if (process.env.SAKHI_SCREEN_TEST_DEBUG) console.log('Questions', JSON.stringify(screen.answerQuestions));
          yield { text: JSON.stringify({ answers: screen.answerQuestions.map(q => ({ question: q.question, answer: q.question })) }) }; return {};
        },
      } },
    }, { snapshot: () => run('form_snapshot'), async act(action, before) {
      if (action.action === 'scroll') { scrolls++; return run('form_scroll', action); }
      const c = before.controls.find(c => c.id === action.id);
      const result = await run('form_act', { ...action, expected: { type: c.type, label: c.label } });
      if (process.env.SAKHI_SCREEN_TEST_DEBUG) console.log('Action', action, result);
      return result;
    } });
    assert.equal(result.complete, true, JSON.stringify(result));
    assert.deepEqual(await page.locator('input').evaluateAll(inputs => inputs.map(i => i.value)), Array.from({ length: 12 }, (_, i) => `Field ${i + 1}`));
    assert.ok(scrolls > 0, 'The engine must discover and scroll later questions itself');
    console.log(`PASS ${nested ? 'nested panel' : 'whole page'}: 12 fields verified; ${scrolls} automatic scrolls, ${calls} reasoning calls, ${Math.round(performance.now() - started)}ms`);
    // Cancellation interrupts the bounded settle loop before it can continue.
    const snap = await run('form_snapshot');
    const cancelled = await page.evaluate(async id => {
      globalThis.__sakhiPage.cancel('cancel-test');
      return globalThis.__sakhiPage.run('form_scroll', { id, direction: 'down', _requestId: 'cancel-test' });
    }, snap.scrollTargets[0].id);
    assert.equal(cancelled.ok, false); assert.match(cancelled.error, /Cancelled/);
    await page.close();
  }
} finally { await browser.close(); }
