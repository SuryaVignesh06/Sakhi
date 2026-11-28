import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendAudit, resetAuditCache, type AuditInput } from '../gateway/audit.js';
import { plainActivity } from '../gateway/plainLog.js';

const you = { kind: 'user' as const, id: 'local-user', label: 'You (this computer)' };
const phone = { kind: 'device' as const, id: 'dev-1', label: 'Android' };

function rec(over: Partial<AuditInput>): void {
  appendAudit({
    requestId: crypto.randomUUID(), correlationId: 'c', principal: you, agent: null, origin: 'router', surface: 'desktop',
    tool: 'desktop', operation: 'launch_app', resources: [], args: {}, argsHash: '', risk: 'low', effect: 'open',
    decision: 'ALLOW', reasonCode: 'ALLOWED_BY_POLICY', message: 'Open an application.', ruleId: null, policyVersion: 1,
    approval: 'not-required', state: 'SUCCEEDED', ...over,
  } as AuditInput);
}

test('the plain log says what happened in words and leaves out background chatter', () => {
  resetAuditCache();
  const marker = `Notes${Date.now()}`;
  rec({ args: { action: 'launch_app', app_name: marker.toLowerCase() } });
  for (let i = 0; i < 5; i++) rec({ surface: 'remote-control', tool: 'remote', operation: 'media.read', message: 'Read now playing.' });
  rec({ tool: 'activity', surface: 'interaction', operation: 'planner.stage', message: 'Application event: planner.stage.' });
  for (let i = 0; i < 3; i++) rec({ principal: phone, surface: 'remote-control', tool: 'remote', operation: 'screen.control' });
  rec({ tool: 'filesystem', surface: 'filesystem', operation: 'delete', args: { action: 'delete', path: 'Desktop\\Old report.pdf' },
    decision: 'DENY', reasonCode: 'APPROVAL_DENIED' as never, state: 'DENIED', approval: 'denied', decisionSource: 'DENIED' } as Partial<AuditInput>);
  rec({ tool: 'trust', surface: 'trust', operation: 'lock', message: 'Sakhi was locked.' });

  const { items, summary } = plainActivity({ since: new Date(Date.now() - 60_000).toISOString() });
  const titles = items.map((i) => i.title);
  assert.ok(titles.includes(`Opened ${marker}`), titles.join(' | '));
  assert.ok(!titles.some((t) => /media|planner/i.test(t)), 'polls and app diagnostics are hidden');

  const control = items.find((i) => i.title === 'Your phone controlled the laptop screen')!;
  assert.equal(control.count, 3, 'repeats fold into one line');
  assert.equal(control.who, 'Your phone (Android)');

  const deleted = items.find((i) => i.title === 'Moved Old report.pdf to the Recycle Bin')!;
  assert.equal(deleted.tone, 'blocked');
  assert.equal(deleted.detail, 'You said no, so it did not run.');

  const locked = items.find((i) => i.title === 'Sakhi was locked')!;
  assert.equal(locked.tone, 'info', 'a lock is noted, not counted as work done');
  assert.ok(summary.done >= 2 && summary.blocked >= 1);
});

test('a phone without security oversight sees only its own requests', () => {
  resetAuditCache();
  const since = new Date(Date.now() - 60_000).toISOString();
  const mine = plainActivity({ since, deviceId: 'dev-1' }).items;
  assert.ok(mine.length > 0);
  assert.ok(mine.every((i) => i.who === 'Your phone (Android)'));
});
