import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSchedule, resolveTime } from '../scheduler/when.js';
import { verdict } from '../scheduler/verdict.js';
import { quickReply } from '../agents/triage.js';

/* A fixed "now": Monday 29 Sep 2025, 10:00 local. */
const NOW = new Date(2025, 8, 29, 10, 0, 0, 0);

const at = (d: Date | undefined) => d && `${d.getDate()}/${d.getMonth() + 1} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;

/* ── Schedules ───────────────────────────────────────────────────── */

test('reads a time and a task from either end of the message', () => {
  const cases: [string, string, string][] = [
    ['tomorrow at 9am register me for the hackathon on devfolio', 'register me for the hackathon on devfolio', '30/9 9:00'],
    ['register me for the hackathon on devfolio tomorrow at 9am', 'register me for the hackathon on devfolio', '30/9 9:00'],
    ['at 6pm open youtube and play lofi', 'open youtube and play lofi', '29/9 18:00'],
    ['in 10 minutes open notepad', 'open notepad', '29/9 10:10'],
    ['please book the badminton court on friday at 7pm', 'book the badminton court', '3/10 19:00'],
    ['schedule a task to check my github notifications tomorrow morning', 'check my github notifications', '30/9 9:00'],
  ];
  for (const [msg, instruction, when] of cases) {
    const s = parseSchedule(msg, NOW);
    assert.ok(s, `should schedule: ${msg}`);
    assert.equal(s!.kind, 'task', msg);
    assert.equal(s!.instruction, instruction, msg);
    assert.equal(at(s!.runAt), when, msg);
  }
});

test('reminders are their own kind', () => {
  const s = parseSchedule('remind me to call mum at 6pm', NOW);
  assert.equal(s?.kind, 'remind');
  assert.equal(s?.instruction, 'call mum');
  assert.equal(at(s?.runAt), '29/9 18:00');

  const lead = parseSchedule('tomorrow at 8am remind me to take the medicine', NOW);
  assert.equal(lead?.kind, 'remind');
  assert.equal(lead?.instruction, 'take the medicine');
  assert.equal(at(lead?.runAt), '30/9 8:00');
});

test('repeats', () => {
  assert.equal(parseSchedule('every day at 8am open my email', NOW)?.repeat, 'daily');
  assert.equal(parseSchedule('check the attendance portal every monday at 9am', NOW)?.repeat, 'weekly');
});

test('leaves questions, calendar entries, ambiguous times and plain requests alone', () => {
  for (const msg of [
    'hi',
    'open youtube',
    'what is the weather tomorrow',
    'will it rain tomorrow at 5pm?',
    'add a meeting tomorrow at 3pm to my calendar',
    'look at 5 examples of closures',
    'set an alarm at 7am',
    'all about quantum time',
    'tomorrow is my exam',
  ]) {
    assert.equal(parseSchedule(msg, NOW), null, msg);
  }
});

test('a bare time already past today means tomorrow', () => {
  assert.equal(at(resolveTime('at 8am', NOW)?.at), '30/9 8:00');
  assert.equal(at(resolveTime('at 11am', NOW)?.at), '29/9 11:00');
  assert.equal(resolveTime('today at 8am', NOW), null);
});

/* ── Verdict ─────────────────────────────────────────────────────── */

test('reads the closing status line', () => {
  assert.deepEqual(verdict('Opened the form and submitted it.\nStatus: done — registered on devfolio'), {
    status: 'done', report: 'registered on devfolio',
  });
  assert.equal(verdict('Tried.\n**Status: not done** — the site asked for a login').status, 'failed');
  assert.equal(verdict("I couldn't find the registration page.").status, 'failed');
  assert.equal(verdict('').status, 'failed');
});

/* ── Instant replies ─────────────────────────────────────────────── */

test('greetings get an instant reply; requests and answers do not', () => {
  for (const msg of ['hi', 'Hello!', 'hey sakhi', 'thanks', 'good morning', 'how are you', 'bye', 'what are you', 'who are you?', 'what can you do']) {
    assert.ok(quickReply(msg), msg);
  }
  for (const msg of ['ok', 'yes', 'no', 'hi open youtube', 'all about quantum time', 'what are you doing']) {
    assert.equal(quickReply(msg), null, msg);
  }
});
