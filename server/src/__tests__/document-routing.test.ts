import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeByKeywords } from '../agents/router.js';

test('writing a topic in Word generates document content rather than literal typing', async () => {
  for (const message of ['write about photosynthesis in Word', 'write an article about rain in Microsoft Word', 'in Word, draft a letter about our project']) {
    const route = await routeByKeywords(message);
    assert.equal(route?.fallback?.args.action, 'write_document', message);
    assert.equal(route?.fallback?.args.goal, message);
    assert.equal(route?.direct, true);
  }
});

test('writing into the visible document uses screen automation', async () => {
  const route = await routeByKeywords('write a paragraph about our project in this document');
  assert.equal(route?.fallback?.args.action, 'screen_do');
  assert.match(String(route?.fallback?.args.goal), /Preserve existing content/);
});

test('literal typing in Word retains the literal typing route', async () => {
  const route = await routeByKeywords('type hello in Word');
  assert.equal(route?.fallback?.args.action, 'type_into');
  assert.equal(route?.fallback?.args.text, 'hello');
});
