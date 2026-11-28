import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  discoverLaptopFeatures,
  troubleshootLaptopProblem,
  WINDOWS_SETTINGS_MAP,
} from '../tools/laptopFeatures.js';
import { runDesktop } from '../tools/desktop.js';
import { tryTask } from '../intents/tasks.js';
import { tryLocalIntent } from '../intents/local.js';
import { routeByKeywords } from '../agents/router.js';
import { laptopSystem } from '../tools/laptopFeatures.js';
import { _internals as local } from '../intents/local.js';

/* SAFETY: nothing in this file may change the real computer. Every fix is
   applied through a recorder. Before this, each run of the backend suite
   opened Windows Settings → System → Power & battery (the battery fix list
   ends with "open Power & Battery settings") and set the real screen
   brightness and power mode. Reading battery and Wi-Fi state is left real. */
const applied: string[] = [];
for (const name of Object.keys(laptopSystem) as (keyof typeof laptopSystem)[]) {
  (laptopSystem as Record<string, unknown>)[name] = async (...args: unknown[]) => {
    applied.push(`${name}(${args.map(String).join(',')})`);
    return { success: true, message: `recorded ${name}` };
  };
}
const brightnessRule = (local.RULES as { name: string; run: (m: RegExpMatchArray) => Promise<string> }[]).find((r) => r.name === 'brightness.set')!;
brightnessRule.run = async (m) => { applied.push(`setBrightness(${Number(m[1] || m[2])})`); return `Screen brightness set to ${Number(m[1] || m[2])}% (recorded).`; };

function mockHandle(): any {
  return {
    id: 'test-handle',
    state: 'running',
    startedAt: Date.now(),
    channel: 'test',
    signal: new AbortController().signal,
    emit: () => {},
    cancel: () => {},
  };
}

test('laptopFeatures: discoverLaptopFeatures inspects all hardware & OS features', async () => {
  const status = await discoverLaptopFeatures();
  assert.ok(status, 'Status object should exist');
  assert.ok(typeof status.isLaptop === 'boolean', 'isLaptop should be a boolean');
  assert.ok(status.battery, 'Battery info should be present');
  assert.ok(typeof status.battery.percent === 'number', 'Battery percent should be a number');
  assert.ok(status.display, 'Display info should be present');
  assert.ok(typeof status.display.brightness === 'number', 'Brightness should be a number');
  assert.ok(status.network, 'Network info should be present');
  assert.ok(status.audio, 'Audio info should be present');
  assert.ok(status.storage, 'Storage info should be present');
  assert.ok(Array.isArray(status.storage.drives), 'Drives should be an array');
  assert.ok(status.performance, 'Performance info should be present');
  assert.ok(typeof status.summary === 'string' && status.summary.length > 0, 'Summary should be non-empty string');
});

test('laptopFeatures: troubleshootLaptopProblem provides diagnostic & step-by-step guidance for battery', async () => {
  const t = await troubleshootLaptopProblem('my battery is draining fast, how can I resolve it?');
  assert.equal(t.problemCategory, 'battery');
  assert.match(t.diagnostic, /battery|power/i, 'Diagnostic should mention battery or power');
  assert.ok(t.guidance.length >= 3, 'Should provide at least 3 steps of guidance');
  assert.ok(t.settingsPath.includes('Power & battery'), 'Settings path should mention Power & battery');
  assert.equal(t.settingsUri, 'ms-settings:powersleep');
  assert.ok(t.actions.some((a) => a.action === 'set_brightness'), 'Should propose brightness reduction');
  assert.ok(t.actions.some((a) => a.action === 'set_power_mode'), 'Should propose power mode change');
  assert.ok(t.offerText.includes('can you do that for me'), 'Should proactively offer "can you do that for me"');
});

test('laptopFeatures: troubleshootLaptopProblem handles Wi-Fi, audio, and performance issues', async () => {
  const wifi = await troubleshootLaptopProblem('how can I resolve my wifi disconnecting?');
  assert.equal(wifi.problemCategory, 'wifi');
  assert.ok(wifi.actions.some((a) => a.action === 'flush_dns'));

  const audio = await troubleshootLaptopProblem('my audio has no sound');
  assert.equal(audio.problemCategory, 'audio');
  assert.ok(audio.actions.some((a) => a.action === 'set_volume'));

  const perf = await troubleshootLaptopProblem('why is my laptop lagging and running slow');
  assert.equal(perf.problemCategory, 'performance');
  assert.ok(perf.actions.some((a) => a.action === 'clean_storage'));
});

test('laptopFeatures: settings map covers major Windows settings pages', () => {
  assert.equal(WINDOWS_SETTINGS_MAP.battery.uri, 'ms-settings:powersleep');
  assert.equal(WINDOWS_SETTINGS_MAP.display.uri, 'ms-settings:display');
  assert.equal(WINDOWS_SETTINGS_MAP.wifi.uri, 'ms-settings:network-wifi');
  assert.equal(WINDOWS_SETTINGS_MAP.sound.uri, 'ms-settings:sound');
  assert.equal(WINDOWS_SETTINGS_MAP.storage.uri, 'ms-settings:storagesense');
  assert.equal(WINDOWS_SETTINGS_MAP.bluetooth.uri, 'ms-settings:bluetooth');
});

test('desktop tool: runDesktop supports laptop_status, troubleshoot_laptop, and execute_laptop_fix', async () => {
  const ctx = { progress: () => {}, signal: new AbortController().signal };

  // 1. laptop_status
  const statusRaw = await runDesktop({ action: 'laptop_status' }, ctx);
  const statusRes = JSON.parse(statusRaw);
  assert.equal(statusRes.success, true);
  assert.ok(statusRes.summary);

  // 2. troubleshoot_laptop
  const diagRaw = await runDesktop({ action: 'troubleshoot_laptop', issue: 'battery draining fast' }, ctx);
  const diagRes = JSON.parse(diagRaw);
  assert.equal(diagRes.success, true);
  assert.equal(diagRes.problemCategory, 'battery');
  assert.ok(diagRes.guidance.length > 0);
  assert.ok(diagRes.offerText);

  // 3. execute_laptop_fix
  const fixRaw = await runDesktop(
    {
      action: 'execute_laptop_fix',
      fixes: [{ action: 'set_brightness', value: 35, label: 'Lower brightness' }],
    },
    ctx
  );
  const fixRes = JSON.parse(fixRaw);
  assert.equal(fixRes.success, true);
  assert.ok(fixRes.message);
  assert.ok(applied.includes('setBrightness(35)'), 'the fix did not go through the recorder');
});

test('tasks intent: handles troubleshooting guidance and "can you do that for me" follow-up', async () => {
  const h = mockHandle();
  const convoId = 'test-troubleshoot-convo';

  // Turn 1: User asks how to resolve a battery problem
  const turn1 = await tryTask(h, 'I have this kind problem my battery is draining fast so how can I resolve it', {
    conversationId: convoId,
  });
  assert.ok(turn1, 'Turn 1 should be handled by tasks');
  assert.equal(turn1.intent, 'laptop.troubleshoot_guide');
  assert.ok(turn1.text.includes('How to resolve it step-by-step'));
  assert.ok(turn1.text.includes('can you do that for me'));

  // Turn 2: User says "can you do that for me"
  const turn2 = await tryTask(h, 'can you do that for me', { conversationId: convoId });
  assert.ok(turn2, 'Turn 2 should be handled by tasks');
  assert.equal(turn2.intent, 'laptop.troubleshoot_fix');
  assert.ok(applied.some((a) => a.startsWith('openWindowsSetting(')), 'the battery fixes did not go through the recorders');
  assert.ok(turn2.text.includes("I've taken care of that for you, boss") || turn2.text.includes("I've done that for you, boss"));
});

test('tasks intent: handles direct "can you fix it for me" in a single turn', async () => {
  const h = mockHandle();
  const turn = await tryTask(h, 'my battery is draining fast can you fix it for me', {
    conversationId: 'test-single-turn',
  });
  assert.ok(turn);
  assert.equal(turn.intent, 'laptop.troubleshoot_executed');
  assert.ok(turn.text.includes('diagnosed the issue and resolved it for you, boss'));
});

test('tasks intent: handles "what laptop features do you have"', async () => {
  const h = mockHandle();
  const turn = await tryTask(h, 'what laptop features do you have', { conversationId: 'test-features-convo' });
  assert.ok(turn);
  assert.equal(turn.intent, 'laptop.features_status');
  assert.match(turn.text, /Battery|Power/, 'Should describe battery or desktop AC power');
  assert.ok(turn.text.includes('Brightness'));
  assert.ok(turn.text.includes('Wi-Fi'));
});

test('router: routes laptop features and troubleshooting to desktop agent', async () => {
  const routeStatus = await routeByKeywords('what laptop features do you have');
  assert.ok(routeStatus);
  assert.equal(routeStatus.agent, 'desktop');
  assert.equal(routeStatus.fallback?.args.action, 'laptop_status');

  const routeTroubleshoot = await routeByKeywords('how can I resolve my battery draining');
  assert.ok(routeTroubleshoot);
  assert.equal(routeTroubleshoot.agent, 'desktop');
  assert.equal(routeTroubleshoot.fallback?.args.action, 'troubleshoot_laptop');

  const routeExecute = await routeByKeywords('can you do that for me');
  assert.ok(routeExecute);
  assert.equal(routeExecute.agent, 'desktop');
  assert.equal(routeExecute.fallback?.args.action, 'execute_laptop_fix');
});

test('local intent: handles instant brightness and battery commands', async () => {
  const resBright = await tryLocalIntent('set brightness to 40%');
  assert.ok(resBright);
  assert.equal(resBright.intent, 'brightness.set');
  assert.ok(resBright.text.includes('brightness'));

  const resBattery = await tryLocalIntent('how much battery do I have');
  assert.ok(resBattery);
  assert.equal(resBattery.intent, 'battery.status');
  assert.ok(resBattery.text.includes('Battery') || resBattery.text.includes('power'));
});
