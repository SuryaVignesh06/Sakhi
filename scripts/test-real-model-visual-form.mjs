import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { OllamaProvider } from '../server/src/providers/ollama.ts';
import { runScreenTask } from '../server/src/tools/screenTask.ts';
import { applicationPerception } from '../server/src/computerUse/applicationPerception.ts';

// Real screenshot perception and reasoning, with application-owned pixel
// input on a disposable page. No DOM field inventory is supplied to the model.
const model = process.env.SAKHI_QA_MODEL || 'gemma4:e2b';
const browser = await chromium.launch({ headless: true });
const host = createServer((_req, res) => res.end('<title>Sakhi visual QA</title>'));
await new Promise(resolve => host.listen(0, '127.0.0.1', resolve));
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 400 } });
  await page.goto(`http://127.0.0.1:${host.address().port}`);
  await page.setContent(`<style>body{font:28px Arial;padding:30px}fieldset{border:0}label{display:block;margin:28px 0}input{width:26px;height:26px;margin-right:20px}</style>
    <form><fieldset><legend>What is 2 + 2?</legend>
    <label><input type="radio" name="math" value="3">3</label>
    <label><input type="radio" name="math" value="4">4</label></fieldset></form>`);
  const started = Date.now(); let inputs = 0, imageReads = 0, captures = 0;
  const provider = new OllamaProvider(), stream = provider.stream.bind(provider);
  assert.equal(await provider.modelSupportsVision(model), true, 'Use the installed selected image-capable model');
  provider.stream = async function* (opts) {
    if (opts.messages.at(-1)?.images?.length) imageReads++;
    assert.equal(opts.tools, undefined); let reply = '';
    for await (const delta of stream(opts)) { reply += delta.text || ''; yield delta; }
    console.log('Model observation/answer:', reply); return {};
  };
  const origin = { x: 100, y: 50, w: 1600, h: 800 };
  await page.screenshot({ path: 'apk/qa-app-pixel-form.png' });
  const application = await applicationPerception({ controls: [], window: 'disposable-image-form', image: { mimeType: 'image/png',
    data: (await page.screenshot()).toString('base64'), width: 800, height: 400, bounds: origin } }, AbortSignal.timeout(20_000));
  console.log('Application OCR preflight:', JSON.stringify(application));
  assert.equal(application?.controls.length, 2, 'Application locates both choices before requesting model reasoning');
  const result = await runScreenTask('Answer the math question on the screen. Do not submit.', {
    signal: AbortSignal.timeout(360_000), progress(_percent, message) { console.log(`${((Date.now() - started) / 1000).toFixed(1)}s ${message}`); },
    reasoner: { provider, model },
  }, {
    async snapshot() { captures++; return { ok: true, window: 'disposable-image-form', url: page.url(), documentId: 'visual-qa', controls: [],
      image: { mimeType: 'image/png', data: (await page.screenshot()).toString('base64'), width: 800, height: 400, bounds: origin } }; },
    async act(action, snapshot) {
      const target = snapshot.controls.find(c => c.id === action.id);
      assert.equal(target?.source, 'vision'); assert.ok(target.bounds);
      assert.equal(action.action, 'check'); assert.equal(action.checked, true);
      inputs++;
      // The application chooses the center of the observed target and maps
      // physical desktop coordinates back to this isolated browser surface.
      const x = (target.bounds.x + target.bounds.w / 2 - origin.x) / 2;
      const y = (target.bounds.y + target.bounds.h / 2 - origin.y) / 2;
      await page.mouse.click(x, y); return { ok: true, verified: false };
    },
  });
  assert.equal(result.complete, true, JSON.stringify(result));
  assert.equal(await page.locator('[value="4"]').isChecked(), true);
  assert.equal(await page.locator('[value="3"]').isChecked(), false);
  assert.equal(inputs, 1, 'Only the application sends one click'); assert.ok(captures >= 2, 'Verify actual screenshot state after input');
  assert.equal(imageReads, 0, 'Application perception does not require model-generated pixel coordinates');
  console.log(`PASS: application read screenshot pixels; ${model} supplied only the answer; application click and pixel readback selected and verified 4 (${((Date.now() - started) / 1000).toFixed(1)}s)`);
} finally { await browser.close(); await new Promise(resolve => host.close(resolve)); }
