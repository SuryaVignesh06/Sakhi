import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { supervise, needsPlan } from '../agents/supervisor.js';
import { routeByKeywords } from '../agents/router.js';
import { fakeHandle, fakeProvider, stubTools, systemOf, toolNames } from './helpers.js';

/**
 * The agent pipeline, end to end, with a scripted model.
 *
 * These drive the real Supervisor → router → specialist loop → tool registry
 * path. Only the two edges are fake: the model (a script) and the machine
 * (a recorder in place of tool execution).
 */

let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; });

const base = { baseSystem: 'You are Sakhi.', history: [], model: 'fake-model' };

test('an action is routed to the Browser agent, which calls its tool and reports back', async () => {
  const stub = stubTools(() => ({ success: true, title: 'Ed Sheeran - Perfect', playing: true }));
  restore = stub.restore;
  const { provider, requests } = fakeProvider((opts) => {
    const last = opts.messages[opts.messages.length - 1];
    if (last.role === 'tool') return { text: 'Playing “Ed Sheeran - Perfect”.' };
    return { toolCalls: [{ id: 't1', name: 'browser', args: { action: 'play_youtube', query: 'perfect ed sheeran' } }] };
  });
  const h = fakeHandle();
  const message = 'open youtube and play perfect by ed sheeran';

  const out = await supervise(h, { ...base, message, rawMessage: message, provider, toolsAllowed: true });

  assert.deepEqual(out.agentsUsed, ['browser']);
  assert.equal(stub.calls.length, 1);
  assert.equal(stub.calls[0].name, 'browser');
  assert.equal(stub.calls[0].args.action, 'play_youtube');
  assert.match(out.text, /Playing/);
  /* The specialist is only shown its own tools, never the whole registry. */
  assert.ok(toolNames(requests[0]).includes('browser'));
  assert.ok(!toolNames(requests[0]).includes('filesystem'));
  assert.ok(h.events.some((e) => e.type === 'agent.selected' && e.payload.agent === 'browser'));
});

test('a model that cannot call tools still gets the action done, without being asked', async () => {
  const stub = stubTools(() => ({ success: true, message: 'Playing.' }));
  restore = stub.restore;
  const { provider, requests } = fakeProvider(() => ({ text: 'I would open YouTube for you.' }));
  const message = 'play perfect by ed sheeran';

  const out = await supervise(fakeHandle(), { ...base, message, rawMessage: message, provider, toolsAllowed: false });

  assert.equal(requests.length, 0, 'the model is not consulted for a fully determined action');
  assert.equal(stub.calls[0]?.name, 'browser');
  assert.equal(stub.calls[0]?.args.action, 'play_youtube');
  assert.doesNotMatch(out.text, /would open/);
});

test('small talk gets a short reply with no tools offered', async () => {
  const stub = stubTools();
  restore = stub.restore;
  const { provider, requests } = fakeProvider(() => ({ text: 'Hi! What can I do for you?' }));

  const out = await supervise(fakeHandle(), { ...base, message: 'hi', rawMessage: 'hi', provider, toolsAllowed: true });

  assert.equal(requests.length, 1);
  assert.equal(requests[0].tools, undefined, 'a greeting must not be handed tool schemas');
  assert.equal(stub.calls.length, 0);
  assert.match(out.text, /Hi/);
});

test('a short answer to a waiting form executes its route using the selected model', async () => {
  const stub = stubTools(() => ({ success: true, complete: false, needsInput: true, reply: 'What email should I enter?' }));
  restore = stub.restore;
  const { provider, requests } = fakeProvider(() => ({ text: 'Yes, boss.' }), false);
  const h = fakeHandle();
  const goal = 'Fill the form on screen. Additional details: yes';
  const routeHint = await routeByKeywords(goal);
  const out = await supervise(h, { ...base, message: 'yes', rawMessage: 'yes', routeHint, provider, toolsAllowed: false });
  assert.equal(stub.calls[0]?.args.action, 'screen_task');
  assert.equal(stub.calls[0]?.args.goal, goal);
  assert.equal(h.reasoner?.provider, provider);
  assert.equal(h.reasoner?.model, base.model);
  assert.equal(requests.length, 0, 'The screen controller owns the model decision');
  assert.equal(out.text, 'What email should I enter?');
  assert.deepEqual(h.events.find(e => e.type === 'clarify.required')?.payload,
    { question: 'What email should I enter?', choices: [] }, 'Questions without preset options are emitted to the widget');
});

test('a knowledge question is answered directly, without a planning call', async () => {
  restore = stubTools().restore;
  const { provider, requests } = fakeProvider(() => ({ text: 'Tokyo.' }));

  const out = await supervise(fakeHandle(), {
    ...base, message: 'what is the capital of japan', rawMessage: 'what is the capital of japan', provider, toolsAllowed: true,
  });

  assert.equal(requests.length, 1);
  assert.doesNotMatch(systemOf(requests[0].messages), /route a personal assistant/);
  assert.equal(out.text.trim(), 'Tokyo.');
});

test('an ambiguous multi-step request is planned, run specialist by specialist, then composed', async () => {
  const stub = stubTools(() => ({ success: true }));
  restore = stub.restore;
  const seenAgents: string[] = [];
  const { provider, requests } = fakeProvider((opts) => {
    const sys = systemOf(opts.messages);
    if (/route a personal assistant/.test(sys)) {
      return {
        text: JSON.stringify({
          mode: 'delegate',
          steps: [
            { agent: 'research', objective: 'Find the three most-cited papers on retrieval augmentation' },
            { agent: 'memory', objective: 'Remember the list for later' },
          ],
        }),
      };
    }
    if (/The request was:/.test(opts.messages[opts.messages.length - 1].content)) {
      return { text: 'Here are the three papers, and I have saved them for later.' };
    }
    seenAgents.push(toolNames(opts).join(','));
    return { text: 'Done with my part.' };
  });
  const h = fakeHandle();
  const message = 'dig up the key retrieval augmentation papers and keep them somewhere I can find them';
  /* Nothing in the router claims this sentence, so it must be planned. */
  assert.equal(await routeByKeywords(message), null);

  const out = await supervise(h, { ...base, message, rawMessage: message, provider, toolsAllowed: true, routeHint: null });

  assert.deepEqual(out.agentsUsed, ['research', 'memory']);
  const selected = h.events.filter((e) => e.type === 'agent.selected').map((e) => e.payload.agent);
  assert.deepEqual(selected, ['research', 'memory'], 'specialists run in the planned order');
  assert.ok(seenAgents[0].includes('research') && seenAgents[1].includes('memory'));
  assert.match(out.text, /three papers/);
  assert.ok(requests.length >= 4, 'plan + two specialists + compose');
});

test('an unreadable plan falls back to a direct answer instead of failing the turn', async () => {
  restore = stubTools().restore;
  const { provider } = fakeProvider((opts) =>
    /route a personal assistant/.test(systemOf(opts.messages))
      ? { text: 'Sure! I think the browser should do it.' }
      : { text: 'Here is my answer.' });
  const message = 'dig up the key retrieval augmentation papers and keep them somewhere I can find them';

  const out = await supervise(fakeHandle(), { ...base, message, rawMessage: message, provider, toolsAllowed: true, routeHint: null });

  assert.deepEqual(out.agentsUsed, ['planner']);
  assert.match(out.text, /my answer/);
});

test('a declined tool is reported as not done, never as success', async () => {
  const stub = stubTools(() => ({ success: false, denied: true, error: 'User denied permission.' }));
  restore = stub.restore;
  const { provider } = fakeProvider((opts) => {
    const last = opts.messages[opts.messages.length - 1];
    if (last.role === 'tool') return { text: 'You declined, so I did not change anything.' };
    return { toolCalls: [{ id: 't1', name: 'browser', args: { action: 'play_youtube', query: 'perfect' } }] };
  });
  const message = 'play perfect by ed sheeran';

  const out = await supervise(fakeHandle(), { ...base, message, rawMessage: message, provider, toolsAllowed: true });

  assert.equal(stub.calls.length, 1);
  assert.doesNotMatch(out.text, /^Playing/);
});

test('one action goes straight to work; only chained actions are planned', () => {
  for (const one of ['open my downloads folder', 'play some lofi music', 'remind me to call mom at 6', 'summarise this page']) {
    assert.equal(needsPlan(one), false, one);
  }
  for (const many of ['open gmail, find the invoice from amazon and save it to downloads', 'search for flights to goa and then send the cheapest to my brother']) {
    assert.equal(needsPlan(many), true, many);
  }
});
