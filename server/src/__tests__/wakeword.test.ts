import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixName, matchesWake } from '../audio/wakeWord.js';

test('the ways recognisers write the name all become "Sakhi"', () => {
  assert.equal(fixName('hey Sakai open youtube'), 'hey Sakhi open youtube');
  assert.equal(fixName('Sa khee, what time is it'), 'Sakhi, what time is it');
  assert.equal(fixName('Sakshi called'), 'Sakshi called');
  assert.equal(fixName('Heisaki.'), 'Hei Sakhi.');
  assert.equal(fixName('Heysaki open Chrome'), 'Hey Sakhi open Chrome');
});

test('calling Sakhi wakes her', () => {
  for (const said of ['Saki', 'Hey Saki', 'Sakhi', 'Sakai.', 'Hey Sakhi', 'hey sakhee open youtube', 'OK Saki', 'Sakhi, play music', 'sa khi']) {
    assert.equal(matchesWake(said), true, said);
  }
});

test('other names and passing mentions do not', () => {
  for (const said of [
    'Sakshi', 'hey Sakshi', 'Sachin', 'Sukhi', 'Suki', 'Sakura', 'Shakti', 'sake', 'set the timer',
    'for goodness sake', 'I was talking to Sakhi about the report yesterday',
  ]) {
    assert.equal(matchesWake(said), false, said);
  }
});
