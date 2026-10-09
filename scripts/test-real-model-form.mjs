import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { OllamaProvider } from '../server/src/providers/ollama.ts';
import { runScreenTask } from '../server/src/tools/screenTask.ts';

// A real selected model and production form input bridge, on a disposable page.
const model = process.env.SAKHI_QA_MODEL || 'gemma4:e2b';
const browser = await chromium.launch({ headless: true });
const host = createServer((_req, res) => res.end('<title>Sakhi QA</title>'));
await new Promise(resolve => host.listen(0, '127.0.0.1', resolve));
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${host.address().port}`);
  await page.setContent(`<title>Sakhi real model form QA</title>
    <form><label>Name <input name="name"></label>
    <fieldset><legend>What is 2 + 2?</legend>
    <label><input type="radio" name="math" value="3">3</label>
    <label><input type="radio" name="math" value="4">4</label></fieldset>
    <label>Already answered <input name="existing" value="Keep this answer"></label>
    <button type="submit">Submit</button></form>
    <script>document.querySelector('form').onsubmit=e=>{e.preventDefault();window.submitted=true}</script>`);
  await page.evaluate(fs.readFileSync('extensions/sakhi-youtube/page.js', 'utf8'));
  await page.evaluate(() => {
    window.existingAnswerInputs = 0;
    document.querySelector('[name="existing"]').addEventListener('input', () => window.existingAnswerInputs++);
  });
  const started = Date.now();
  const provider = new OllamaProvider();
  const stream = provider.stream.bind(provider);
  provider.stream = async function* (options) {
    console.log('Test prompt characters:', options.messages.reduce((n, m) => n + m.content.length, 0));
    let reply = '';
    for await (const delta of stream(options)) { reply += delta.text || ''; yield delta; }
    console.log('Test model plan:', reply);
    return {};
  };
  const result = await runScreenTask('Fill this form: Name is Surya. Answer the math question yourself. Preserve the already answered field. Do not submit.', {
    signal: AbortSignal.timeout(300_000),
    progress(_percent, message) { console.log(`${((Date.now() - started) / 1000).toFixed(1)}s ${message}`); },
    reasoner: { provider, model },
  }, {
    snapshot: () => page.evaluate(() => window.__sakhiPage.run('form_snapshot', {})),
    act: (action, _before, _signal, allowSubmit) => page.evaluate(({ action, allowSubmit }) =>
      window.__sakhiPage.run(action.action === 'scroll' ? 'form_scroll' : 'form_act', { ...action, allowSubmit }), { action, allowSubmit }),
  });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.ok(result.complete || result.status === 'READY_FOR_SUBMISSION', JSON.stringify(result));
  assert.equal(await page.locator('[name="name"]').inputValue(), 'Surya');
  assert.equal(await page.locator('[name="math"][value="4"]').isChecked(), true);
  assert.equal(await page.locator('[name="existing"]').inputValue(), 'Keep this answer');
  assert.equal(await page.evaluate(() => window.existingAnswerInputs), 0, 'An existing answer must not receive unnecessary input events');
  assert.equal(await page.evaluate(() => Boolean(window.submitted)), false);
  console.log(`PASS: ${model} filled text, answered the question, preserved an existing answer and did not submit (${((Date.now() - started) / 1000).toFixed(1)}s)`);
} finally { await browser.close(); await new Promise(resolve => host.close(resolve)); }
