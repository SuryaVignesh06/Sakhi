import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeToCustomAgent } from '../agents/router.js';
import { customAgentId } from '../agents/registry.js';

/* The user's own agents, called by name. */

const roster = [
  { id: customAgentId('Email Writer'), title: 'Email Writer' },
  { id: customAgentId('Email Writer Pro'), title: 'Email Writer Pro' },
  { id: customAgentId('Study Buddy'), title: 'Study Buddy' },
];

test('ids are safe, and never a built-in agent name', () => {
  assert.equal(customAgentId('Email Writer'), 'custom-email-writer');
  assert.equal(customAgentId('browser'), 'custom-browser');
  assert.equal(customAgentId('  Tidy Up!! '), 'custom-tidy-up');
});

const CASES: [string, string | null, string][] = [
  ['@Email Writer reply to Sam saying yes', 'custom-email-writer', 'reply to Sam saying yes'],
  ['@email writer, reply to Sam', 'custom-email-writer', 'reply to Sam'],
  ['Email Writer: reply to Sam', 'custom-email-writer', 'reply to Sam'],
  ['ask Study Buddy to quiz me on photosynthesis', 'custom-study-buddy', 'quiz me on photosynthesis'],
  ['have my study buddy agent explain osmosis', 'custom-study-buddy', 'explain osmosis'],
  ['@Email Writer Pro draft the launch note', 'custom-email-writer-pro', 'draft the launch note'],
  ['write an email to Sam', null, ''],
  ['I asked a study buddy yesterday', null, ''],
];
for (const [said, agent, objective] of CASES) {
  test(`"${said}" → ${agent ?? 'no agent'}`, () => {
    const r = routeToCustomAgent(said, roster);
    assert.equal(r?.agent ?? null, agent);
    if (agent) assert.equal(r?.objective, objective);
  });
}
