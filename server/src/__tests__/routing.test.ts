import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeByKeywords } from '../agents/router.js';
import { isSmallTalk, isConversational, isTaskRequest, needsFreshSources } from '../agents/triage.js';
import { videoWorthOffering, conversationTopic } from '../media/youtube.js';
import { tryLocalIntent } from '../intents/local.js';

/* ── Task or question ─────────────────────────────────────────────── */

const TASKS = [
  'open youtube and play paradise movie song',
  'can you please open notepad',
  'play perfect by ed sheeran',
  'organize my downloads',
  'analyze all the files',
  'hey sakhi, search for flights to delhi',
  'undo the organize',
];
const QUESTIONS = [
  'what is the paradise movie about',
  'how to make sourdough bread',
  'why is the sky blue',
  'explain closures in javascript',
];

for (const m of TASKS) test(`task: "${m}"`, () => assert.equal(isTaskRequest(m), true));
for (const m of QUESTIONS) test(`question: "${m}"`, () => assert.equal(isTaskRequest(m), false));

/* ── The video rail ───────────────────────────────────────────────── */

test('no videos beside a task, even one that names YouTube', () => {
  assert.equal(videoWorthOffering('open youtube and play paradise movie song').ok, false);
  assert.equal(videoWorthOffering('play perfect').ok, false);
});
test('videos beside a how-to question and an explicit request for them', () => {
  assert.equal(videoWorthOffering('how to make sourdough bread').ok, true);
  assert.equal(videoWorthOffering('suggest some videos on react hooks').ok, true);
});
test('a follow-up borrows the topic of the question before it', () => {
  const t = conversationTopic('i want them in order', ['list all the marvel movies']);
  assert.match(t, /marvel/i);
});

/* ── Triage ───────────────────────────────────────────────────────── */

test('small talk is recognised and real requests are not', () => {
  for (const m of ['hi', 'thanks!', 'good morning sakhi', 'ok cool']) assert.equal(isSmallTalk(m), true, m);
  for (const m of ['hi, open chrome', 'thanks, now delete that file']) assert.equal(isSmallTalk(m), false, m);
});
test('conversation vs action', () => {
  assert.equal(isConversational('what is the capital of japan'), true);
  assert.equal(isConversational('open my downloads folder'), false);
});
test('only time-sensitive questions pay for a live crawl', () => {
  assert.equal(needsFreshSources('latest news about AI regulation'), true);
  assert.equal(needsFreshSources('explain what a closure is'), false);
  assert.equal(needsFreshSources('hi'), false);
});

/* ── Keyword router ───────────────────────────────────────────────── */

test('play → Browser agent with a YouTube fallback, full song name kept', async () => {
  const r = await routeByKeywords('open youtube and play paradise movie song');
  assert.equal(r?.agent, 'browser');
  assert.deepEqual(r?.fallback, { tool: 'browser', args: { action: 'play_youtube', query: 'paradise movie song' } });
});
test('transport commands go straight to the media keys', async () => {
  assert.equal((await routeByKeywords('pause'))?.fallback?.args.action, 'play_pause');
  assert.equal((await routeByKeywords('next song'))?.fallback?.args.action, 'next');
});
test('a file name is opened on this machine', async () => {
  const r = await routeByKeywords('open my resume.pdf');
  assert.equal(r?.agent, 'desktop');
  assert.equal(r?.fallback?.args.file_path, 'resume.pdf');
});
test('local apps go to the Desktop agent', async () => {
  assert.equal((await routeByKeywords('open notepad'))?.agent, 'desktop');
});
test('memory, research and code are recognised', async () => {
  assert.equal((await routeByKeywords('remember that my sister is called Priya'))?.agent, 'memory');
  assert.equal((await routeByKeywords('research the latest news on fusion power'))?.agent, 'research');
  assert.equal((await routeByKeywords('commit my changes to the repo'))?.agent, 'coding');
});
test('describing an action is not doing it', async () => {
  assert.equal(await routeByKeywords('write a script that opens youtube'), null);
  assert.equal(await routeByKeywords('how do I open a jar file'), null);
});

/* ── On-device shortcuts must not fire on prose ───────────────────── */

test('"write me a script that sets the volume to 50" does not touch the volume', async () => {
  assert.equal(await tryLocalIntent('write me a script that sets the volume to 50'), null);
  assert.equal(await tryLocalIntent('explain how volume mixing works'), null);
});
