import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { applicationPerception } from '../server/src/computerUse/applicationPerception.ts';
import { runScreenTask } from '../server/src/tools/screenTask.ts';
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 800 } });
  await page.setContent(`<style>body{font:28px Arial;padding:30px}fieldset{border:0}label{display:block;margin:22px 0}input{width:26px;height:26px;margin-right:20px}</style>
    <label>Full name<input name="name" type="text" style="display:block;width:320px;height:38px;font:24px Arial"></label>
    <fieldset><legend>What is 2 + 2?</legend><label><input type="radio" name="math" value="3">3</label><label><input type="radio" name="math" value="4">4</label></fieldset>
    <fieldset><legend>Languages</legend><label><input type="checkbox" name="python">Python</label><label><input type="checkbox" name="java">Java</label></fieldset>`);
  const snapshot = async () => ({ window: 'qa', controls: [], image: { mimeType: 'image/png', data: (await page.screenshot()).toString('base64'), width: 800, height: 800, bounds: { x: -1600, y: 50, w: 1600, h: 1600 } } });
  const started = Date.now(), before = await applicationPerception(await snapshot(), AbortSignal.timeout(20_000));
  console.log('Application observations:', JSON.stringify(before));
  assert.equal(before.controls.length, 5);
  assert.equal(before.controls.find(c => c.label === 'Full name').type, 'edit');
  assert.equal(before.controls.find(c => c.label === 'Full name').value, '');
  for (const [label, type, context] of [['3', 'radiobutton', 'What is 2 + 2?'], ['4', 'radiobutton', 'What is 2 + 2?'], ['Python', 'checkbox', 'Languages'], ['Java', 'checkbox', 'Languages']]) {
    const c = before.controls.find(c => c.label === label);
    assert.ok(c, label); assert.equal(c.type, type); assert.equal(c.context, context); assert.equal(c.checked, false);
  }
  const answer = before.controls.find(c => c.label === '4');
  await page.mouse.click((answer.bounds.x + answer.bounds.w / 2 + 1600) / 2, (answer.bounds.y + answer.bounds.h / 2 - 50) / 2);
  await page.locator('[name="python"]').check();
  await page.locator('[name="name"]').fill('Surya');
  const after = await applicationPerception(await snapshot(), AbortSignal.timeout(20_000));
  assert.equal(after.controls.find(c => c.label === '4').checked, true);
  assert.equal(after.controls.find(c => c.label === 'Python').checked, true);
  assert.equal(after.controls.find(c => c.label === 'Java').checked, false);
  assert.equal(after.controls.find(c => c.label === 'Full name').value, 'Surya');
  assert.deepEqual(after.controls.map(c => c.id), before.controls.map(c => c.id));
  console.log(`PASS: application OCR detects choice pixels, DPI mapping, negative monitor origin and actual selected states without any model (${Date.now() - started}ms)`);
  await page.locator('[name="math"]').evaluateAll(inputs => inputs.forEach(input => input.checked = false));
  await page.locator('[name="python"]').uncheck(); await page.locator('[name="name"]').fill('');
  let modelCalls = 0, inputCalls = 0;
  const result = await runScreenTask('Fill this form. Full name is Surya. Languages Python. Answer the math question.', {
    signal: AbortSignal.timeout(90_000), progress() {}, reasoner: { model: 'text-only-reasoning-model', provider: {
      id: 'lmstudio', label: 'text-only QA', isLocal: true, supportsTools: false,
      async isConfigured() { return true; }, async listModels() { return []; }, async modelSupportsVision() { return false; },
      async *stream(opts) {
        modelCalls++; assert.equal(opts.tools, undefined); assert.equal(opts.messages.at(-1).images, undefined);
        const questions = JSON.parse(opts.messages.at(-1).content).screen.answerQuestions;
        console.log('Text-only reasoning questions:', JSON.stringify(questions));
        yield { text: JSON.stringify(Object.fromEntries(questions.map(q => [q.id, q.question === 'Full name' ? 'Surya' : q.question === 'Languages' ? ['Python'] : '4']))) };
        return {};
      },
    } },
  }, {
    snapshot,
    async act(action, observed) {
      inputCalls++; const c = observed.controls.find(c => c.id === action.id);
      assert.ok(c.id.startsWith('pixel:')); assert.equal(c.source, 'vision');
      await page.mouse.click((c.bounds.x + c.bounds.w / 2 + 1600) / 2, (c.bounds.y + c.bounds.h / 2 - 50) / 2);
      if (action.action === 'fill') { await page.keyboard.press('Control+A'); await page.keyboard.insertText(action.value); }
      return { ok: true, verified: false };
    },
  });
  assert.equal(result.complete, true, JSON.stringify(result)); assert.equal(modelCalls, 1); assert.equal(inputCalls, 3);
  assert.equal(await page.locator('[name="name"]').inputValue(), 'Surya');
  assert.equal(await page.locator('[value="4"]').isChecked(), true);
  assert.equal(await page.locator('[name="python"]').isChecked(), true); assert.equal(await page.locator('[name="java"]').isChecked(), false);
  console.log('PASS: a text-only local provider supplied only answers; application-owned screenshot pixels filled text, radio and checkbox controls and verified every change');
} finally { await browser.close(); }
