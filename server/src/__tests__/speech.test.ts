import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixName } from '../audio/stt.js';

/* What the recognisers actually produce for the name, measured on this
   machine, all mapped to the name — and ordinary words left alone. */
test('the forms recognisers produce for the name become "Sakhi"', () => {
  assert.equal(fixName('Hey Sakai.'), 'Hey Sakhi.');
  assert.equal(fixName('Sakai, open YouTube'), 'Sakhi, open YouTube');
  assert.equal(fixName('saki play something'), 'Sakhi play something');
  assert.equal(fixName('Hei Sakhee'), 'Hei Sakhi');
});

test('words that only sound close are left alone', () => {
  for (const s of ['For goodness sake just stop.', 'Set the timer for 5 minutes.', 'the key to this', 'psyche', 'sock']) {
    assert.equal(fixName(s), s);
  }
});
