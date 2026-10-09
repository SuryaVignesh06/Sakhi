import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeByKeywords, wantsFileOfPrevious } from '../agents/router.js';
import { isSmallTalk, isConversational, isTaskRequest, needsFreshSources, isPunt } from '../agents/triage.js';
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
test('box-office and "details about X" questions go to the web', () => {
  assert.equal(needsFreshSources('can you get all the deteils like about paradise movie the total collection till now'), true);
  assert.equal(needsFreshSources('paradise movie collection'), true);
  assert.equal(needsFreshSources('tell me the details about the new iphone'), true);
  assert.equal(needsFreshSources('how does garbage collection work in java'), false);
});
test('"make a pdf of the research" packages the last answer, not a new search', () => {
  for (const m of ['create a pdf of the research', 'make this a pdf', 'convert it to word', 'export the answer as pdf', 'save the whole chat as a pdf'])
    assert.equal(wantsFileOfPrevious(m), true, m);
  for (const m of ['create a pdf about solar panels', 'research EV batteries and give me a pdf', 'what is a pdf'])
    assert.equal(wantsFileOfPrevious(m), false, m);
});
test('a reply that dodges the question is a punt', () => {
  assert.equal(isPunt('- What kind of details are you looking for?\n- Where are you looking to find this information?\n\nPlease specify.'), true);
  assert.equal(isPunt("I don't have access to real-time box office data."), true);
  assert.equal(isPunt('Paradise has collected ₹120 crore worldwide so far.'), false);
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
test('folders are opened on this machine', async () => {
  const r = await routeByKeywords('open screenshots folder');
  assert.equal(r?.agent, 'desktop');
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

/* ── "open youtube and play X" plays X (phone and voice path) ─────── */

import { quickClassify } from '../intents/workspaceIntent.js';

test('page typing keeps literal text and targets named form fields', () => {
  const hint = { site: 'example.com' };
  for (const message of ['fill the Email field with Surya.Example@example.com', 'can you type Surya.Example@example.com into the Email field']) {
    const fields = quickClassify(message, hint)?.steps[0]?.fields;
    assert.equal(fields?.action, 'page.type');
    assert.equal(fields?.field, 'Email');
    assert.equal(fields?.text, 'Surya.Example@example.com');
    assert.equal(fields?.submit, false);
  }
  const text = 'Terms and Conditions.\nKeep THIS Case!';
  assert.equal(quickClassify(`type ${text}`, hint)?.steps[0]?.fields.text, text);
  assert.equal(quickClassify('type "Research and write"', hint)?.steps[0]?.fields.text, 'Research and write');
  assert.equal(quickClassify('type Hello and press enter', hint)?.steps[0]?.fields.submit, true);
  assert.equal(quickClassify('type Hello')?.steps[0]?.fields.action, 'screen.type');
  assert.equal(quickClassify('write an essay about history', hint), null);
});

test('multiple form fields preserve values and page scrolling accepts screen amounts', () => {
  const plan = quickClassify('fill Name with Surya and fill Email with Surya@example.com', { site: 'example.com' });
  assert.deepEqual(plan?.steps.map(step => [step.fields.field, step.fields.text]), [['Name', 'Surya'], ['Email', 'Surya@example.com']]);
  assert.equal(quickClassify('scroll the page down')?.steps[0]?.fields.direction, 'down');
  assert.equal(quickClassify('scroll down 2 pages')?.steps[0]?.fields.amount, 2);
  assert.equal(quickClassify('scroll to the bottom')?.steps[0]?.fields.direction, 'bottom');
});

test('voice routing carries the requested field and scroll amount to the tool', async () => {
  const route = await routeByKeywords('on the example.com page type Surya in the Name field');
  assert.equal(route?.fallback?.args.field, 'Name');
  assert.equal(route?.fallback?.args.text, 'Surya');
  assert.equal(route?.fallback?.args.command, 'type');
  const scroll = await routeByKeywords('scroll down 2 pages');
  assert.equal(scroll?.fallback?.args.steps, 2);
});

test('open/go to youtube and play X resolves to playing the video, not the results page', () => {
  for (const m of ['open youtube and play perfect by ed sheeran', 'go to youtube and play believer', 'open YouTube play shape of you']) {
    const step = quickClassify(m)?.steps[0];
    assert.equal(step?.fields.action, 'browser.playVideo', m);
  }
  /* Searching stays a search. */
  assert.notEqual(quickClassify('open youtube and search believer')?.steps[0]?.fields.action, 'browser.playVideo');
  /* Other apps are still launched with their query. */
  assert.equal(quickClassify('open spotify and play lofi')?.steps[0]?.fields.action, 'system.openApplication');
});

test('open an app and type into it goes to the app workflow, not "open an app named notepad and type…"', () => {
  for (const m of ['open notepad and type hello world', 'can you open notepad and type i love sakhi', 'open notepad type hello']) {
    const step = quickClassify(m)?.steps[0];
    assert.equal(step?.fields.action, 'app.write', m);
    assert.equal(step?.fields.application, 'notepad', m);
  }
});

test('skipping: ads are skipped, "skip this video" goes to the next one', () => {
  assert.equal(quickClassify('skip the ad')?.steps[0]?.fields.action, 'youtube.skipAd');
  assert.equal(quickClassify('skip this video')?.steps[0]?.fields.command, 'next');
  assert.equal(quickClassify('open youtube and play believer and skip the ads')?.steps[0]?.fields.query, 'believer');
});
