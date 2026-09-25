import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { supervise } from '../agents/supervisor.js';
import { toolsFor } from '../agents/registry.js';
import { getAgent } from '../agents/registry.js';
import { toAsked, askedInProse } from '../tools/askUser.js';
import { systemPrompt } from '../providers/openaiCompatible.js';
import { fakeHandle, fakeProvider, stubTools, systemOf, toolNames } from './helpers.js';

/**
 * Asking back for context. The model decides when; these check that when it
 * does, the turn stops, the choices reach the screen, and the answer carries
 * on from there.
 */

let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; });
const base = { baseSystem: 'You are Sakhi.', model: 'fake' };

test('every agent can ask the user a question', () => {
  for (const name of ['browser', 'desktop', 'coding', 'research', 'memory', 'planner']) {
    const names = toolsFor(getAgent(name)!).map((s) => s.function.name);
    assert.ok(names.includes('ask_user'), `${name} can ask`);
  }
});

test('the system prompt tells the model when to ask — and to prefer a sensible default', () => {
  const withTools = String(systemPrompt(['browser', 'ask_user']).content);
  assert.match(withTools, /call the ask_user tool/);
  assert.match(withTools, /sensible default/);
  const noTools = String(systemPrompt([]).content);
  assert.match(noTools, /bulleted list/);
});

test('an ambiguous request: the agent asks, the turn stops, the choices are shown', async () => {
  const stub = stubTools();
  restore = stub.restore;
  const { provider, requests } = fakeProvider(() => ({
    toolCalls: [{
      id: 'q1', name: 'ask_user',
      args: {
        question: 'Who is the email to',
        options: [
          { label: 'Your manager', description: 'Formal, short' },
          { label: 'A client' },
          { label: 'A friend' },
          { label: 'Other' },
        ],
      },
    }],
  }));
  const h = fakeHandle();
  const message = 'draft an email saying I will be late';

  const out = await supervise(h, { ...base, message, rawMessage: message, provider, history: [], toolsAllowed: true, routeHint: null });

  const asked = h.events.find((e) => e.type === 'clarify.required')?.payload;
  assert.equal(asked?.question, 'Who is the email to?', 'a question mark is added when missing');
  assert.deepEqual(asked?.choices.map((c: any) => c.label), ['Your manager', 'A client', 'A friend'], '"Other" is dropped — typing is always allowed');
  assert.equal(asked?.choices[0].detail, 'Formal, short');
  assert.equal(out.text.trim(), 'Who is the email to?');
  assert.equal(stub.calls.length, 0, 'nothing is executed while waiting for the answer');
  /* The Supervisor's planning call, then the agent that asked — and nothing
     after it: the model is not called again until the user answers. */
  assert.ok(toolNames(requests[requests.length - 1]).includes('ask_user'));
  assert.ok(requests.length <= 2);
});

test('the answer comes back with the question in history, and the work carries on', async () => {
  restore = stubTools().restore;
  const { provider, requests } = fakeProvider(() => ({ text: 'Hi Priya — running about 15 minutes late, sorry!' }));
  const history = [
    { role: 'user' as const, content: 'draft an email saying I will be late' },
    { role: 'assistant' as const, content: 'Who is the email to?' },
  ];

  const out = await supervise(fakeHandle(), { ...base, message: 'A friend', rawMessage: 'A friend', provider, history, toolsAllowed: true, routeHint: null });

  const seen = requests[requests.length - 1].messages.map((m) => m.content).join('\n');
  assert.match(seen, /Who is the email to\?/);
  assert.match(out.text, /late/);
});

test('a question asked mid-plan stops the plan instead of composing around it', async () => {
  restore = stubTools().restore;
  const { provider, requests } = fakeProvider((opts) => {
    if (/route a personal assistant/.test(systemOf(opts.messages))) {
      return { text: JSON.stringify({ mode: 'delegate', steps: [
        { agent: 'research', objective: 'Find flights' },
        { agent: 'memory', objective: 'Save the best one' },
      ] }) };
    }
    if (toolNames(opts).includes('research')) {
      return { toolCalls: [{ id: 'q', name: 'ask_user', args: { question: 'Which dates?', options: [{ label: 'This weekend' }, { label: 'Next month' }] } }] };
    }
    return { text: 'should not run' };
  });
  const h = fakeHandle();
  const message = 'dig up the cheapest flights to goa and keep the best one somewhere I can find it';

  const out = await supervise(h, { ...base, message, rawMessage: message, provider, history: [], toolsAllowed: true, routeHint: null });

  assert.equal(out.text, 'Which dates?');
  assert.deepEqual(out.agentsUsed, ['research'], 'the memory step never ran');
  assert.ok(!requests.some((r) => /The request was:/.test(r.messages[r.messages.length - 1].content)), 'no compose call');
});

test('toAsked tidies what the model sends', () => {
  assert.equal(toAsked({ question: '  ' }), null);
  const a = toAsked({ question: 'Which one', options: [{ label: 'A' }, { label: 'a' }, { label: 'B' }, { label: 'C' }, { label: 'D' }, { label: 'E' }] })!;
  assert.deepEqual(a.choices.map((c) => c.label), ['A', 'B', 'C', 'D'], 'deduplicated and capped at four');
});

test('a question asked in prose becomes choices, an ordinary reply does not', () => {
  const asked = askedInProse('Happy to help with that.\n\nWhich format do you want?\n- A short summary\n- A detailed report\n- Bullet points');
  assert.equal(asked?.question, 'Which format do you want?');
  assert.deepEqual(asked?.choices.map((c) => c.label), ['A short summary', 'A detailed report', 'Bullet points']);

  assert.equal(askedInProse('Here are the steps:\n1. Open settings\n2. Click Save\n\nDone!'), null, 'no question');
  assert.equal(askedInProse('Did that work?'), null, 'no choices');
  assert.equal(
    askedInProse('Which one?\n- a\n- b\n\nAnyway, here is a long explanation that follows the list and carries on.'),
    null,
    'the question is not where a question-back sits'
  );
});
