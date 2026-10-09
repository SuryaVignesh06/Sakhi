import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const server = await createServer({ server: { host: '127.0.0.1', port: 4201 }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
const errors = [];
const pageForWake = async (text, delayed = false) => {
  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/speech/preload', route => route.fulfill({ json: { ok: true } }));
  await page.route('**/api/stt?**', async route => {
    const pcm = new Float32Array(route.request().postDataBuffer().buffer.slice(
      route.request().postDataBuffer().byteOffset,
      route.request().postDataBuffer().byteOffset + route.request().postDataBuffer().byteLength));
    assert.ok(pcm.length >= 6400 && pcm.length <= 32000);
    assert.ok(pcm.some(value => Math.abs(value) > 0.01), 'AudioWorklet delivers real PCM');
    if (delayed) { page.pendingStt = route; return; }
    await route.fulfill({ json: { text, engine: 'moonshine' } });
  });
  await page.goto('http://127.0.0.1:4201/scripts/voice-widget-qa.html');
  return page;
};
try {
  for (const name of ['Saki', 'Hey Saki, open Chrome']) {
    const page = await pageForWake(name);
    await page.waitForFunction(() => window.qa.wakes.length === 1);
    assert.equal(await page.evaluate(() => window.qa.wakes[0]), name.includes('Chrome') ? 'open Chrome' : '');
    assert.equal(await page.evaluate(() => window.qa.micRequests), 1, 'StrictMode opens only one mic');
    await page.waitForFunction(() => window.qa.tracks.every(track => track.readyState === 'ended'));
    await page.close();
  }
  console.log('PASS: Saki / Hey Saki, one microphone in StrictMode, real AudioWorklet PCM and handoff');

  const stale = await pageForWake('Hey Saki', true);
  await stale.waitForFunction(() => window.qa.wake.listening);
  while (!stale.pendingStt) await new Promise(resolve => setTimeout(resolve, 50));
  await stale.evaluate(() => window.qa.enable(false));
  await stale.pendingStt.fulfill({ json: { text: 'Hey Saki', engine: 'moonshine' } }).catch(() => {});
  await stale.waitForTimeout(300);
  assert.equal(await stale.evaluate(() => window.qa.wakes.length), 0, 'Disabled listener rejects stale recognition');
  assert.ok(await stale.evaluate(() => window.qa.tracks.every(track => track.readyState === 'ended')));
  await stale.close();
  console.log('PASS: disabling wake word aborts recognition and releases microphone');

  const call = await browser.newPage();
  call.on('pageerror', error => errors.push(error.message));
  let finalRoute;
  await call.route('**/api/stt?**', route => { finalRoute = route; });
  await call.goto('http://127.0.0.1:4201/scripts/voice-widget-qa.html?call');
  await call.waitForFunction(() => window.qa.call.hearing);
  await call.waitForTimeout(500);
  assert.equal(await call.evaluate(() => window.qa.call.finishNow()), true);
  while (!finalRoute) await new Promise(resolve => setTimeout(resolve, 50));
  await call.evaluate(() => window.qa.endCall());
  await call.waitForFunction(() => window.qa.tracks.every(track => track.readyState === 'ended'));
  await finalRoute.fulfill({ json: { text: 'open Chrome', engine: 'moonshine' } }).catch(() => {});
  await call.waitForTimeout(250);
  assert.equal(await call.evaluate(() => window.qa.wakes.length), 0, 'Stopping discards an in-flight command');
  await call.close();
  console.log('PASS: ending a voice call closes capture immediately and rejects late commands');

  const pending = await browser.newPage();
  await pending.route('**/api/speech/preload', route => route.fulfill({ json: { ok: true } }));
  await pending.goto('http://127.0.0.1:4201/scripts/voice-widget-qa.html');
  await pending.waitForFunction(() => window.qa.wake.listening);
  await pending.evaluate(() => { window.qa.enable(false); });
  await pending.waitForTimeout(50);
  await pending.evaluate(() => { window.qa.deferMic = true; window.qa.enable(true); });
  await pending.waitForFunction(() => window.qa.pending.length === 1);
  await pending.evaluate(() => window.qa.enable(false));
  await pending.waitForTimeout(50);
  await pending.evaluate(() => window.qa.pending[0]());
  await pending.waitForFunction(() => window.qa.tracks.every(track => track.readyState === 'ended'));
  assert.equal(await pending.evaluate(() => window.qa.wake.listening), false);
  await pending.close();
  console.log('PASS: cancelling pending microphone permission cannot reopen capture');

  const speech = await browser.newPage();
  await speech.route('**/api/speech/preload', route => route.fulfill({ status: 503, json: { error: 'starting' } }));
  await speech.goto('http://127.0.0.1:4201/scripts/voice-widget-qa.html');
  await speech.waitForFunction(() => window.qa.wake.error);
  assert.equal(await speech.evaluate(() => window.qa.micRequests), 0, 'Backend outage must not reopen microphone');
  await speech.evaluate(async () => {
    window.qa.enable(false);
    const originalFetch = window.fetch;
    let release;
    let paused = false, played = false;
    window.Audio = class {
      constructor(src) { this.src = src; }
      pause() { paused = true; }
      play() { played = true; return Promise.resolve(); }
    };
    window.fetch = () => new Promise(resolve => { release = () => resolve(new Response(new Blob(['audio']))); });
    const pending = window.qa.speak('delayed synthesis');
    window.qa.stopSpeaking();
    release();
    await pending;
    if (played) throw new Error('Cancelled synthesis resumed playback');
    window.fetch = async () => new Response(new Blob(['audio']));
    const playing = window.qa.speak('playing synthesis');
    await new Promise(resolve => setTimeout(resolve, 30));
    window.qa.stopSpeaking();
    await playing;
    if (!played || !paused) throw new Error('Stop failed to pause current audio');
    window.fetch = originalFetch;
  });
  await speech.close();
  console.log('PASS: no microphone during backend outage; Stop cancels late TTS and pauses active playback');

  const widget = await browser.newPage({ viewport: { width: 1100, height: 850 } });
  widget.on('pageerror', error => errors.push(error.message));
  await widget.route('**/api/**', route => route.fulfill({ json: { devices: [], events: [], active: false } }));
  await widget.goto('http://127.0.0.1:4201/scripts/voice-widget-qa.html?widget');
  await widget.locator('.di-island').waitFor();
  await widget.waitForTimeout(500);
  await widget.evaluate(() => { window.qa.commits = 0; window.qa.state({ active: true, state: 'executing', mode: 'voice' }); });
  await widget.getByRole('button', { name: 'Stop', exact: true }).click();
  await widget.waitForFunction(() => document.querySelector('.di-island').classList.contains('is-rest'));
  assert.equal(await widget.evaluate(() => window.qa.stopCount), 1, 'Stop resets UI before any main-process acknowledgement');
  await widget.getByRole('button', { name: 'Show clock', exact: true }).click();
  await widget.waitForTimeout(350);
  assert.ok(await widget.evaluate(() => window.qa.commits < 12), 'Expansion must not rerender React every frame');
  assert.equal(await widget.locator('.di-shape').count(), 0);
  assert.equal(await widget.locator('.di-island').evaluate(el => getComputedStyle(el).transitionDuration.split(',')[0].trim()), '0.28s');
  await widget.screenshot({ path: 'apk/qa-widget-smooth.png' });
  await widget.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await widget.locator('.di-island').evaluate(el => getComputedStyle(el).transitionDuration), '0s');
  await widget.close();
  console.log('PASS: immediate Stop feedback, bounded React commits while resizing, 280ms motion, reduced motion');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server.close();
}
