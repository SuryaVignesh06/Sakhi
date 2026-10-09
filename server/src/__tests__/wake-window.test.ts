import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wakeWindow } from '../audio/wakeWindow.js';

test('the wake window keeps all words and lead/tail while dropping old silence', () => {
  const pcm = new Float32Array(32000);
  pcm.fill(0.08, 18000, 20000); pcm.fill(0.05, 22000, 24000);
  const cropped = wakeWindow(pcm);
  assert.ok(cropped.length < 14000);
  assert.equal([...cropped].filter(x => x > 0).length, 4000);
  assert.ok(cropped[0] === 0 && cropped.at(-1) === 0);
});
test('silence is never sent to the wake recognizer', () => {
  assert.equal(wakeWindow(new Float32Array(32000)).length, 0);
});
