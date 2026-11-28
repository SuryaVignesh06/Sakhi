import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needsOf, routeModel, autoRouteSystem } from '../providers/autoRoute.js';
import { providers } from '../providers/manager.js';
import type { Provider } from '../providers/types.js';

const fake = (id: string, isLocal: boolean, models: { id: string; vision?: boolean; tools?: boolean }[]): Provider => ({
  id: id as any, label: id, isLocal, supportsTools: true,
  async isConfigured() { return true; },
  async listModels() { return models.map((m) => ({ id: m.id, name: m.id, supportsVision: m.vision, supportsTools: m.tools })); },
  async modelSupportsVision(model: string) { return models.find((m) => m.id === model)?.vision ?? false; },
  async modelSupportsTools(model: string) { return models.find((m) => m.id === model)?.tools ?? false; },
  async *stream() { return {}; },
});

test('a turn says what it needs: seeing, acting or thinking hard', () => {
  assert.ok(needsOf("what's on my screen?").includes('vision'));
  assert.ok(needsOf('summarise this', { images: true }).includes('vision'));
  assert.ok(needsOf('open spotify and play perfect').includes('tools'));
  assert.ok(needsOf('explain why TCP needs a three-way handshake, step by step').includes('reasoning'));
  assert.deepEqual(needsOf('hi'), []);
});

test('a model that cannot see is swapped for one that can, online first; one that can see is kept', async () => {
  const local = fake('ollama', true, [{ id: 'qwen:4b', tools: false }, { id: 'gemma4:e2b', vision: true, tools: true }]);
  const gemini = fake('gemini', false, [{ id: 'gemini-2.5-pro', vision: true, tools: true }, { id: 'gemini-2.5-flash', vision: true, tools: true }, { id: 'gemini-2.5-flash-lite', vision: true, tools: true }]);
  const realGet = providers.get.bind(providers);
  (providers as any).get = (id: string) => (id === 'gemini' ? gemini : id === 'ollama' ? local : { ...realGet(id as any), isConfigured: async () => false });
  try {
    autoRouteSystem.online = async () => true;
    const sw = await routeModel({ provider: local, model: 'qwen:4b' }, ['vision']);
    assert.equal(sw?.model, 'gemini-2.5-flash');
    assert.equal(sw?.need, 'vision');
    assert.match(sw!.reason, /can see/);

    autoRouteSystem.online = async () => false;
    const off = await routeModel({ provider: local, model: 'qwen:4b' }, ['vision']);
    assert.equal(off?.model, 'gemma4:e2b', 'offline: the local model that can see');

    assert.equal(await routeModel({ provider: gemini, model: 'gemini-2.5-flash' }, ['vision', 'tools']), null, 'a capable choice is kept');
    process.env.SAKHI_AUTO_MODEL = 'off';
    assert.equal(await routeModel({ provider: local, model: 'qwen:4b' }, ['vision']), null, 'switched off: never switches');
  } finally {
    delete process.env.SAKHI_AUTO_MODEL;
    (providers as any).get = realGet;
  }
});
