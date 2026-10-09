import './gateway-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { TMP } from './gateway-env.js';
import { GeminiProvider } from '../providers/gemini.js';
import { AnthropicProvider } from '../providers/anthropic.js';
import { OpenAICompatibleProvider } from '../providers/openaiCompatible.js';
import { completeText } from '../providers/complete.js';
import { ProtectedStore, dpapi } from '../security/protectedStore.js';
import { atomicWrite } from '../security/atomic.js';
import { publishDesktopSession, sessionFile, desktopAuthenticated, requireDesktop } from '../security/localAuth.js';
import { providerFetch, retryWait, providerTimings } from '../providers/transport.js';
import { ProviderUnavailable } from '../providers/types.js';
import { redactSecrets } from '../security/secrets.js';
import { boundedHistory, relevantText } from '../providers/contextPolicy.js';
import { getPolicy, resetPolicyCache } from '../gateway/policy.js';
import { guard, guarded } from '../gateway/gateway.js';
import { getAutonomy, setAutonomy, isAutoApprove } from '../tools/permissions.js';
import { afterYouTubeOpened } from '../media/adWatch.js';

const KEY = 'FAKE-API-SECRET-PS54-TEST-73192';
test('actual provider bodies contain no credential; auth is a header and errors are redacted', async () => {
  const original = globalThis.fetch;
  const requests: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    requests.push({ url, init });
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n');
  }) as typeof fetch;
  try {
    const providers = [new GeminiProvider(() => KEY), new AnthropicProvider(() => KEY),
      new OpenAICompatibleProvider('openai', 'OpenAI', { baseUrl: 'https://api.openai.com/v1', getKey: () => KEY })];
    for (const provider of providers) {
      await completeText(provider, { model: 'mock-model', messages: [{ role: 'user', content: 'Hello' }] });
      const { url, init } = requests.at(-1)!;
      assert.ok(!url.includes(KEY));
      assert.ok(!String(init.body).includes(KEY));
      const headers = new Headers(init.headers);
      assert.ok([headers.get('x-goog-api-key'), headers.get('x-api-key'), headers.get('authorization')].some(h => h?.includes(KEY)));
      const count = requests.length;
      await assert.rejects(completeText(provider, { model: 'mock-model', messages: [{ role: 'user', content: `Paste ${KEY}` }] }), /credential/);
      assert.equal(requests.length, count, 'credential-bearing body must never reach fetch');
    }
    assert.ok(!new ProviderUnavailable('gemini', `Upstream echoed ${KEY}`).message.includes(KEY));
    assert.equal(redactSecrets(KEY), '[redacted]');
  } finally { globalThis.fetch = original; }
});

test('Gemini metadata cache reuses only the current credential and refreshes after rotation', async () => {
  const original = globalThis.fetch; let calls = 0; let key = 'synthetic-key-one';
  globalThis.fetch = (async () => { calls++; return Response.json({ models: [] }); }) as typeof fetch;
  try {
    const provider = new GeminiProvider(() => key);
    await provider.listModels(); await provider.listModels(); assert.equal(calls, 1);
    key = 'synthetic-key-two'; await provider.listModels(); assert.equal(calls, 2);
  } finally { globalThis.fetch = original; }
});

test('protected store migrates atomically, survives reopening and preserves corrupt vaults', () => {
  const file = path.join(TMP, 'synthetic.vault');
  // Injected reversible protector tests the storage protocol, not DPAPI crypto.
  const fakeProtect = (data: Buffer) => Buffer.from(data).reverse();
  fs.writeFileSync(file, JSON.stringify({ gemini: KEY }));
  const store = new ProtectedStore(file, b => b, fakeProtect);
  assert.equal(store.read().gemini, KEY);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(KEY));
  assert.equal(new ProtectedStore(file, b => b, fakeProtect).read().gemini, KEY);
  fs.writeFileSync(file, 'corrupt');
  assert.throws(() => new ProtectedStore(file, b => b, fakeProtect).read(), /preserved/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'corrupt');
});

test('secure-storage failure preserves legacy ciphertext without plaintext fallback', () => {
  const file = path.join(TMP, 'unavailable.vault');
  fs.writeFileSync(file, JSON.stringify({ gemini: KEY }));
  const before = fs.readFileSync(file);
  const store = new ProtectedStore(file, b => b, () => { throw new Error('unavailable'); });
  assert.throws(() => store.read(), /preserved/);
  assert.deepEqual(fs.readFileSync(file), before);
});

test('Windows DPAPI round trip uses the logged-in account', { skip: process.platform !== 'win32' }, () => {
  const encrypted = dpapi(Buffer.from(KEY));
  assert.ok(!encrypted.includes(Buffer.from(KEY)));
  assert.equal(dpapi(encrypted, true).toString(), KEY);
});

test('failed atomic replacement leaves target and no temporary debris', () => {
  const dir = path.join(TMP, 'atomic-target'); fs.mkdirSync(dir);
  assert.throws(() => atomicWrite(dir, 'new'));
  assert.ok(fs.statSync(dir).isDirectory());
  assert.equal(fs.readdirSync(TMP).filter(n => n.startsWith('atomic-target.')).length, 0);
});

test('HTTP read/write/SSE paths require credentials even on loopback', async () => {
  publishDesktopSession();
  const token = fs.readFileSync(sessionFile, 'utf8');
  const app = express(); app.use(requireDesktop); app.use((_req, res) => res.json({ ok: true }));
  const server = http.createServer(app); await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as import('node:net').AddressInfo).port;
  try {
    for (const pathname of ['/conversations', '/events', '/settings', '/security/audit']) {
      assert.equal((await fetch(`http://127.0.0.1:${port}${pathname}`)).status, 401);
      assert.equal((await fetch(`http://127.0.0.1:${port}${pathname}`, { headers: { 'X-Sakhi-Session': token } })).status, 200);
      assert.equal((await fetch(`http://127.0.0.1:${port}${pathname}`, { headers: { 'X-Sakhi-Session': token, Origin: 'https://attacker.test' } })).status, 401);
    }
    assert.equal((await fetch(`http://127.0.0.1:${port}/chat`, { method: 'POST', headers: { 'X-Sakhi-Session': 'forged' } })).status, 401);
    assert.equal(desktopAuthenticated({ headers: { 'x-sakhi-session': token }, socket: { remoteAddress: '192.168.1.2' } } as any), false);
  } finally { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); }
});

test('corrupt or structurally invalid policy denies before executor invocation', async () => {
  const file = path.join(process.env.SAKHI_SECURITY_DIR!, 'policy.json');
  const before = fs.existsSync(file) ? fs.readFileSync(file) : null;
  fs.mkdirSync(path.dirname(file), { recursive: true }); let calls = 0;
  try {
    for (const content of ['{', '{}', 'null']) {
      fs.writeFileSync(file, content); resetPolicyCache(); assert.equal(getPolicy().unavailable, true);
      await assert.rejects(guarded({ tool: 'clipboard', args: { action: 'read' }, origin: 'agent', signal: new AbortController().signal }, async () => { calls++; }), /policy is unreadable/);
    }
    assert.equal(calls, 0);
  } finally { if (before) fs.writeFileSync(file, before); else fs.unlinkSync(file); resetPolicyCache(); }
});

test('autonomy survives reread; corruption fails to manual; AUTO_APPROVE cannot grant', () => {
  setAutonomy('manual'); assert.equal(getAutonomy(), 'manual');
  fs.writeFileSync(path.join(process.env.SAKHI_SECURITY_DIR!, 'autonomy.json'), '{');
  assert.equal(getAutonomy(), 'manual');
  process.env.AUTO_APPROVE_TOOLS = 'true'; assert.equal(isAutoApprove(), false);
  delete process.env.AUTO_APPROVE_TOOLS; setAutonomy('assisted');
});

test('disabled watcher cannot capture or click; unknown tools deny', async () => {
  const lines: string[] = [];
  afterYouTubeOpened({ resolved: false, log: s => lines.push(s) });
  assert.match(lines[0], /disabled/);
  assert.equal((await guard({ tool: 'fake-unregistered-tool', args: {}, origin: 'agent', signal: new AbortController().signal })).allowed, false);
});

test('context relevance and history have bounded disclosure', () => {
  assert.equal(relevantText('hello', 'private unrelated project'), false);
  assert.equal(relevantText('review payroll', 'payroll figures'), true);
  const history = boundedHistory(Array.from({ length: 30 }, () => ({ role: 'user' as const, content: 'x'.repeat(10_000) })));
  assert.ok(history.length <= 6);
  assert.ok(history.reduce((n, m) => n + m.content.length, 0) <= 12_000);
});

test('retries are bounded, honor Retry-After, and emit only metadata', async () => {
  const original = globalThis.fetch; let calls = 0;
  globalThis.fetch = (async () => { calls++; return new Response('busy', { status: 503, headers: { 'Retry-After': '0' } }); }) as typeof fetch;
  try {
    const response = await providerFetch('mock', 'https://mock.test', { method: 'POST', body: 'private query' }, 'mock-model');
    await response.text(); assert.equal(calls, 3);
    assert.equal(providerTimings().at(-1)!.retries, 2);
    assert.ok(!JSON.stringify(providerTimings()).includes('private query'));
    const ctl = new AbortController(); const pending = retryWait(60_000, ctl.signal); ctl.abort(); await assert.rejects(pending);
    calls = 0; await assert.rejects(providerFetch('mock', 'https://mock.test', { signal: ctl.signal })); assert.equal(calls, 0);
  } finally { globalThis.fetch = original; }
});
