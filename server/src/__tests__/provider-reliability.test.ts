import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAICompatibleProvider } from '../providers/openaiCompatible.js';
import { OllamaProvider } from '../providers/ollama.js';
import { completeText } from '../providers/complete.js';
import type { Provider } from '../providers/types.js';
import { withSelection } from '../providers/selection.js';
import { resolveVision } from '../providers/vision.js';

test('OpenRouter retries an affordable budget once on the exact selected model and API key', async () => {
  const original = globalThis.fetch;
  const requests: { body: any; authorization: string | null }[] = [];
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
    requests.push({ body: JSON.parse(String(init.body)), authorization: new Headers(init.headers).get('Authorization') });
    return requests.length === 1
      ? Response.json({ error: { message: 'You requested up to 3500 tokens, but can only afford 1858 tokens.' } }, { status: 402 })
      : new Response('data: {"choices":[{"delta":{"content":"ready"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  }) as typeof fetch;
  try {
    const provider = new OpenAICompatibleProvider('openrouter', 'OpenRouter', { baseUrl: 'http://test', getKey: () => 'selected-key' });
    assert.equal(await completeText(provider, { model: 'selected/exact:free', messages: [], maxTokens: 3500 }), 'ready');
    assert.equal(requests.length, 2);
    assert.equal(requests[1].body.max_tokens, 1672);
    assert.equal(requests[1].body.model, requests[0].body.model);
    assert.deepEqual(requests[1].body.messages, requests[0].body.messages);
    assert.equal(requests[1].authorization, requests[0].authorization);
    assert.equal(requests[1].body.models, undefined);
  } finally { globalThis.fetch = original; }
});

test('a credit refusal without a usable token allowance never triggers model discovery or another request', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return Response.json({ error: { message: 'Insufficient credits' } }, { status: 402 }); }) as typeof fetch;
  try {
    const provider = new OpenAICompatibleProvider('openrouter', 'OpenRouter', { baseUrl: 'http://test' });
    await assert.rejects(completeText(provider, { model: 'selected', messages: [] }), /402.*selected model was kept/);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});

test('selection lock rejects another provider or model before any network call', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; throw new Error('Unexpected network request'); }) as typeof fetch;
  try {
    await withSelection({ provider: 'openrouter', model: 'selected' }, async () => {
      await assert.rejects(completeText(new OllamaProvider('http://test'), { model: 'selected', messages: [] }), /locked to/);
      await assert.rejects(completeText(new OpenAICompatibleProvider('openrouter', 'OpenRouter', { baseUrl: 'http://test' }),
        { model: 'mistral/substitute', messages: [] }), /locked to/);
    });
    assert.equal(calls, 0);
  } finally { globalThis.fetch = original; }
});

test('with smart switching off, screen reading rejects a text-only selection instead of choosing the first vision model', async () => {
  /* Smart switching (providers/autoRoute.ts) is the owner's choice; switched off, the old rule holds exactly. */
  process.env.SAKHI_AUTO_MODEL = 'off';
  let inventories = 0;
  const provider: Provider = {
    id: 'openrouter', label: 'test', isLocal: false, async isConfigured() { return true; },
    async modelSupportsVision() { return false; },
    async listModels() { inventories++; return [{ id: 'mistral/substitute', name: 'Mistral', supportsVision: true }]; },
    async *stream() { throw new Error('No inference expected'); },
  };
  try {
    await assert.rejects(resolveVision({ provider, model: 'inclusionai/ling-3.1-flash' }), /does not support image input/);
    assert.equal(inventories, 0);
  } finally { delete process.env.SAKHI_AUTO_MODEL; }
});

test('a provider refusing the picture is reported as the model not seeing, with models that can — and none is chosen', async () => {
  const { explainVisionError, modelsThatSee } = await import('../providers/vision.js');
  const refused = new Error('HTTP 404 — {"error":{"message":"No endpoints found that support image input","code":404,"metadata":{"routing_funnel":[{"step":"Initial Endpoints","endpoint_count":1}]}}}');
  assert.match(explainVisionError('nvidia/nemotron-3-ultra-550b-a55b:free', refused).message, /^nvidia\/nemotron-3-ultra-550b-a55b:free does not support image input, so it cannot read the screen\. Pick a model that accepts images/);
  /* Anything else is passed on as it was. */
  const other = new Error('HTTP 429 — rate limited');
  assert.equal(explainVisionError('some/model', other), other);

  const provider: Provider = {
    id: 'openrouter', label: 'test', isLocal: false, async isConfigured() { return true; },
    async listModels() {
      return [
        { id: 'paid/sees', name: 'a', supportsVision: true },
        { id: 'nvidia/content-safety:free', name: 'b', supportsVision: true },
        { id: 'text/only:free', name: 'c', supportsVision: false },
        { id: 'google/sees:free', name: 'd', supportsVision: true },
        { id: 'chosen/model:free', name: 'e', supportsVision: true },
      ];
    },
    async *stream() { throw new Error('No inference expected'); },
  };
  /* Free first for someone on a free model; never a classifier, never the model itself. */
  assert.deepEqual(await modelsThatSee(provider, 'chosen/model:free'), ['google/sees:free']);
  assert.deepEqual(await modelsThatSee(provider, 'chosen/paid'), ['paid/sees', 'google/sees:free', 'chosen/model:free']);
});

test('unknown image capabilities still retain the exact selected model', async () => {
  const provider: Provider = {
    id: 'openrouter', label: 'test', isLocal: false, async isConfigured() { return true; },
    async modelSupportsVision() { return undefined; }, async listModels() { return []; },
    async *stream() { return {}; },
  };
  const preferred = { provider, model: 'selected' };
  assert.equal(await resolveVision(preferred), preferred);
});

test('local warm-up shares one load and expires inactive weights', async () => {
  const original = globalThis.fetch;
  const previousKeepAlive = process.env.OLLAMA_KEEP_ALIVE;
  delete process.env.OLLAMA_KEEP_ALIVE;
  let calls = 0, body: any;
  let finish: (response: Response) => void = () => {};
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
    calls++; body = JSON.parse(String(init.body));
    return new Promise<Response>(resolve => { finish = resolve; });
  }) as typeof fetch;
  try {
    const provider = new OllamaProvider('http://test');
    const first = provider.preload('selected');
    assert.equal(provider.preload('selected'), first);
    assert.equal(calls, 1);
    assert.equal(body.prompt, '');
    assert.equal(body.keep_alive, '5m');
    finish(Response.json({ done: true }));
    assert.equal(await first, true);
  } finally {
    globalThis.fetch = original;
    if (previousKeepAlive === undefined) delete process.env.OLLAMA_KEEP_ALIVE;
    else process.env.OLLAMA_KEEP_ALIVE = previousKeepAlive;
  }
});

test('switching warm models waits for active generation before releasing the old model', async () => {
  const original = globalThis.fetch;
  const requests: any[] = [];
  globalThis.fetch = (async (url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    return String(url).endsWith('/api/chat')
      ? new Response('{"message":{"content":"hello"},"done":false}\n') : Response.json({ done: true });
  }) as typeof fetch;
  try {
    const provider = new OllamaProvider('http://test');
    await provider.preload('first');
    const iterator = provider.stream({ model: 'first', messages: [] });
    const firstToken = await iterator.next();
    if (firstToken.done) throw new Error('Expected a streaming token.');
    assert.equal(firstToken.value.text, 'hello');
    await provider.preload('second');
    assert.equal(requests.some(r => r.model === 'first' && r.keep_alive === 0), false);
    await iterator.return({});
    assert.equal(requests.some(r => r.model === 'first' && r.keep_alive === 0), true);
  } finally { globalThis.fetch = original; }
});

test('local structured replies use JSON mode and a bounded output budget', async () => {
  const original = globalThis.fetch;
  let body: any;
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
    body = JSON.parse(String(init.body));
    return new Response('{"done":true,"message":{"content":"{}"}}\n');
  }) as typeof fetch;
  try {
    await completeText(new OllamaProvider('http://test'), { model: 'selected', messages: [], responseFormat: 'json', maxTokens: 600 });
    assert.equal(body.format, 'json');
    assert.equal(body.options.num_predict, 600);
  } finally { globalThis.fetch = original; }
});

test('a slow screen-sized completion fails at its own deadline even when the provider ignores cancellation', async () => {
  const provider: Provider = {
    id: 'ollama', label: 'test', isLocal: true,
    async isConfigured() { return true; }, async listModels() { return []; },
    async *stream() { await new Promise(() => {}); return {}; },
  };
  await assert.rejects(completeText(provider, { model: 'selected', messages: [] },
    { firstTokenMs: 20, totalMs: 100, idleMs: 20 }), /too long/);
});

test('OpenRouter reports an error delivered inside an HTTP 200 stream', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response('data: {"error":{"code":429,"message":"Free model rate limited"}}\n\ndata: [DONE]\n\n')) as typeof fetch;
  try {
    const provider = new OpenAICompatibleProvider('openrouter', 'OpenRouter', { baseUrl: 'http://test' });
    await assert.rejects(completeText(provider, { model: 'model:free', messages: [] }), /429.*rate limited/);
  } finally { globalThis.fetch = original; }
});

test('a failed stream never returns a partial tool call for execution', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_a","function":{"name":"desktop","arguments":"{"}}]}}]}\n\ndata: {"choices":[{"finish_reason":"error"}]}\n\n')) as typeof fetch;
  try {
    const provider = new OpenAICompatibleProvider('openrouter', 'OpenRouter', { baseUrl: 'http://test' });
    await assert.rejects(completeText(provider, { model: 'model:free', messages: [] }), /stream with an error/);
  } finally { globalThis.fetch = original; }
});

test('OpenRouter capabilities distinguish unsupported tools and cache the catalog', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return Response.json({ data: [
    { id: 'text:free', supported_parameters: [], architecture: { input_modalities: ['text'] } },
    { id: 'vision:free', supported_parameters: ['tools'], architecture: { input_modalities: ['text', 'image'] } },
  ] }); }) as typeof fetch;
  try {
    const provider = new OpenAICompatibleProvider('openrouter', 'OpenRouter', { baseUrl: 'http://test' });
    assert.equal(await provider.modelSupportsTools('text:free'), false);
    assert.equal(await provider.modelSupportsTools('vision:free'), true);
    assert.equal(await provider.modelSupportsVision('vision:free'), true);
    assert.equal(await provider.modelSupportsVision('text:free'), false);
    assert.equal(await provider.modelSupportsVision('openrouter/free'), true);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});

test('Ollama disables hidden thinking and respects actual tool capabilities', async () => {
  const original = globalThis.fetch;
  const previous = process.env.OLLAMA_THINK;
  delete process.env.OLLAMA_THINK;
  let body: any;
  globalThis.fetch = (async (url: unknown, init: RequestInit) => {
    body = JSON.parse(String(init.body));
    if (String(url).endsWith('/api/show')) return Response.json({ capabilities: ['completion'] });
    return new Response('{"done":true,"message":{"content":"Hello"}}\n');
  }) as typeof fetch;
  try {
    const provider = new OllamaProvider('http://test');
    assert.equal(await provider.modelSupportsTools('text-model'), false);
    assert.equal(await provider.modelSupportsVision('text-model'), false);
    assert.equal(await completeText(provider, { model: 'text-model', messages: [] }), 'Hello');
    assert.equal(body.think, false);
  } finally {
    globalThis.fetch = original;
    if (previous === undefined) delete process.env.OLLAMA_THINK; else process.env.OLLAMA_THINK = previous;
  }
});

test('cancellation ends generation even when the provider ignores its signal', async () => {
  const controller = new AbortController();
  const provider: Provider = { id: 'ollama', label: 'Slow test model', isLocal: true, isConfigured: async () => true, listModels: async () => [], stream: async function* () {
    await new Promise<void>(() => {});
    yield { text: 'late' };
    return {};
  } };
  const pending = completeText(provider, { model: 'slow', messages: [], signal: controller.signal });
  controller.abort(new Error('Stopped by user'));
  await assert.rejects(pending, /Stopped by user/);
});
