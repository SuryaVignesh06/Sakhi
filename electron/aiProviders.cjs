// electron/aiProviders.cjs — Real streaming AI providers in main process (keys never leave main)
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { app, safeStorage } = require('electron');

const VAULT_FILE = () => path.join(app.getPath('userData'), 'sakhi-ai-config.json');
const LEGACY_VAULT = path.join(__dirname, '..', 'server', '.data', 'keys.vault');

const SYSTEM_PROMPT = [
  'You are Sakhi, a concise and capable Windows desktop AI assistant.',
  'Always reply in the same language as the user.',
  'Keep answers short, direct, and easy to scan by default.',
  'CRITICAL: Never claim to have inspected the user\'s screen, open windows, files, or system status unless screen image/OCR or file content was actually attached in this message.',
  'Never fabricate system metrics, battery levels, or background task statuses.'
].join(' ');

const PROVIDER_DEFAULTS = {
  anthropic: {
    label: 'Claude',
    defaultModel: 'claude-3-5-sonnet-latest',
    models: ['claude-3-5-sonnet-latest', 'claude-3-5-haiku-latest', 'claude-3-7-sonnet-latest', 'claude-sonnet-4-20250514'],
    baseUrl: 'https://api.anthropic.com/v1',
    envKey: 'ANTHROPIC_API_KEY'
  },
  openai: {
    label: 'OpenAI',
    defaultModel: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1', 'o4-mini'],
    baseUrl: 'https://api.openai.com/v1',
    envKey: 'OPENAI_API_KEY'
  },
  gemini: {
    label: 'Gemini',
    defaultModel: 'gemini-2.5-flash',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    envKey: 'GEMINI_API_KEY'
  },
  ollama: {
    label: 'Ollama',
    defaultModel: 'llama3.2',
    models: ['llama3.2', 'llama3.1', 'qwen2.5', 'mistral', 'gemma3'],
    baseUrl: 'http://localhost:11434',
    envKey: 'OLLAMA_API_KEY'
  }
};

function encryptSecret(plain) {
  if (!plain) return '';
  try {
    if (safeStorage && safeStorage.isEncryptionAvailable()) {
      return 'safe:' + safeStorage.encryptString(plain).toString('base64');
    }
  } catch {}
  return 'raw:' + Buffer.from(plain, 'utf8').toString('base64');
}

function decryptSecret(stored) {
  if (!stored || typeof stored !== 'string') return '';
  try {
    if (stored.startsWith('safe:')) {
      const buf = Buffer.from(stored.slice(5), 'base64');
      return safeStorage.decryptString(buf);
    }
    if (stored.startsWith('raw:')) {
      return Buffer.from(stored.slice(4), 'base64').toString('utf8');
    }
    return stored;
  } catch {
    return '';
  }
}

function readLegacyVault() {
  try {
    if (process.platform !== 'win32' || !fs.existsSync(LEGACY_VAULT)) return {};
    const raw = fs.readFileSync(LEGACY_VAULT);
    const prefix = Buffer.from('SAKHI-DPAPI-1\n');
    if (!raw.subarray(0, prefix.length).equals(prefix)) return {};
    const payload = raw.subarray(prefix.length).toString('base64');
    const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $r=[Security.Cryptography.ProtectedData]::Unprotect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Text.Encoding]::UTF8.GetString($r))`;
    const out = execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      input: payload,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4000,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    return JSON.parse(out);
  } catch {
    return {};
  }
}

let legacyCache = null;
function getLegacyKey(provider) {
  if (legacyCache === null) legacyCache = readLegacyVault();
  return legacyCache?.[provider] || '';
}

function loadConfigFile() {
  try {
    const file = VAULT_FILE();
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    }
  } catch {}
  return {
    selectedProvider: '',
    providers: {}
  };
}

function saveConfigFile(cfg) {
  const file = VAULT_FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2), 'utf8');
}

function getApiKey(provider, overrideKey) {
  if (overrideKey && typeof overrideKey === 'string' && overrideKey.trim()) {
    return overrideKey.trim();
  }
  const cfg = loadConfigFile();
  const stored = decryptSecret(cfg.providers?.[provider]?.encKey || '');
  if (stored) return stored;
  const envName = PROVIDER_DEFAULTS[provider]?.envKey;
  if (envName && process.env[envName]) return process.env[envName];
  return getLegacyKey(provider) || '';
}

let ollamaCache = { ts: 0, baseUrl: '', result: { alive: false, models: [] } };

async function isOllamaAlive(baseUrl = 'http://localhost:11434', { force = false } = {}) {
  const cleanUrl = (baseUrl || 'http://localhost:11434').replace(/\/+$/, '');
  if (!force && ollamaCache.baseUrl === cleanUrl && Date.now() - ollamaCache.ts < 4000) {
    return ollamaCache.result;
  }
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 700);
    const res = await fetch(`${cleanUrl}/api/tags`, { signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) {
      ollamaCache = { ts: Date.now(), baseUrl: cleanUrl, result: { alive: false, models: [], details: [] } };
      return ollamaCache.result;
    }
    const data = await res.json();
    const details = (data.models || []).filter(m => m && m.name).map(m => ({
      name: m.name,
      sizeGB: m.size ? +(m.size / (1024 ** 3)).toFixed(1) : null,
      family: m.details?.family || '',
      paramSize: m.details?.parameter_size || ''
    }));
    const models = details.map(d => d.name);
    ollamaCache = { ts: Date.now(), baseUrl: cleanUrl, result: { alive: true, models, details } };
    return ollamaCache.result;
  } catch {
    ollamaCache = { ts: Date.now(), baseUrl: cleanUrl, result: { alive: false, models: [], details: [] } };
    return ollamaCache.result;
  }
}

async function probeOpenAICompatLocal(baseUrl, engineLabel) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 650);
    const res = await fetch(`${baseUrl}/models`, { signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) return [];
    const data = await res.json();
    return (data.data || []).filter(m => m && m.id).map(m => ({
      id: m.id,
      name: m.id,
      engine: engineLabel,
      provider: 'openai',
      baseUrl,
      live: true,
      sizeGB: null
    }));
  } catch {
    return [];
  }
}

function scanOnDiskLocalModels() {
  const found = [];
  const home = os.homedir();
  // 1. Ollama downloaded library manifests on disk (~/.ollama/models/manifests/registry.ollama.ai/library/<model>/<tag>)
  try {
    const ollamaLib = path.join(home, '.ollama', 'models', 'manifests', 'registry.ollama.ai', 'library');
    if (fs.existsSync(ollamaLib)) {
      for (const modelDir of fs.readdirSync(ollamaLib).slice(0, 24)) {
        const fullDir = path.join(ollamaLib, modelDir);
        try {
          if (!fs.statSync(fullDir).isDirectory()) continue;
          const tags = fs.readdirSync(fullDir).slice(0, 6);
          for (const tag of tags) {
            found.push({
              id: `${modelDir}:${tag}`,
              name: `${modelDir}:${tag}`,
              engine: 'Ollama (disk)',
              provider: 'ollama',
              baseUrl: 'http://localhost:11434',
              live: false,
              sizeGB: null
            });
          }
        } catch {}
      }
    }
  } catch {}

  // 2. Local GGUF files in LM Studio / Models folders (2-level shallow scan)
  const ggufRoots = [
    { dir: path.join(home, '.cache', 'lm-studio', 'models'), engine: 'LM Studio (disk)', baseUrl: 'http://127.0.0.1:1234/v1' },
    { dir: path.join(home, '.lmstudio', 'models'), engine: 'LM Studio (disk)', baseUrl: 'http://127.0.0.1:1234/v1' },
    { dir: path.join(home, 'Models'), engine: 'Local GGUF', baseUrl: 'http://127.0.0.1:8080/v1' }
  ];
  const walkShallow = (dir, depth, cb) => {
    if (depth > 3 || found.length > 40) return;
    try {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isFile() && /\.gguf$/i.test(ent.name)) cb(p, ent.name);
        else if (ent.isDirectory()) walkShallow(p, depth + 1, cb);
      }
    } catch {}
  };
  for (const r of ggufRoots) {
    if (fs.existsSync(r.dir)) {
      walkShallow(r.dir, 0, (fullPath, fname) => {
        let sizeGB = null;
        try { sizeGB = +(fs.statSync(fullPath).size / (1024 ** 3)).toFixed(1); } catch {}
        found.push({
          id: fname.replace(/\.gguf$/i, ''),
          name: fname.replace(/\.gguf$/i, ''),
          engine: r.engine,
          provider: 'openai',
          baseUrl: r.baseUrl,
          live: false,
          sizeGB
        });
      });
    }
  }
  return found;
}

async function detectLocalModels() {
  const cfg = loadConfigFile();
  const ollamaUrl = cfg.providers?.ollama?.baseUrl || PROVIDER_DEFAULTS.ollama.baseUrl;
  const [ollamaLive, lmStudio, llamaCpp, localAi] = await Promise.all([
    isOllamaAlive(ollamaUrl, { force: true }),
    probeOpenAICompatLocal('http://127.0.0.1:1234/v1', 'LM Studio'),
    probeOpenAICompatLocal('http://127.0.0.1:8080/v1', 'llama.cpp'),
    probeOpenAICompatLocal('http://127.0.0.1:4891/v1', 'GPT4All')
  ]);

  const byKey = new Map();
  const addItem = (item) => {
    const key = `${item.provider}::${item.name}`;
    if (!byKey.has(key) || item.live) byKey.set(key, item);
  };

  for (const d of (ollamaLive.details || [])) {
    addItem({
      id: d.name,
      name: d.name,
      engine: 'Ollama',
      provider: 'ollama',
      baseUrl: ollamaUrl.replace(/\/+$/, ''),
      live: true,
      sizeGB: d.sizeGB,
      paramSize: d.paramSize
    });
  }
  for (const item of [...lmStudio, ...llamaCpp, ...localAi]) {
    addItem(item);
  }
  for (const diskItem of scanOnDiskLocalModels()) {
    addItem(diskItem);
  }

  return {
    scannedAt: Date.now(),
    ollamaRunning: ollamaLive.alive,
    models: Array.from(byKey.values())
  };
}

async function getPublicConfig() {
  const cfg = loadConfigFile();
  const providersOut = {};
  for (const id of Object.keys(PROVIDER_DEFAULTS)) {
    const def = PROVIDER_DEFAULTS[id];
    const pCfg = cfg.providers?.[id] || {};
    const key = getApiKey(id);
    providersOut[id] = {
      id,
      label: def.label,
      configured: id === 'ollama' ? true : Boolean(key),
      hasKey: Boolean(key),
      maskedKey: key ? `••••${key.slice(-4)}` : '',
      model: pCfg.model || def.defaultModel,
      models: def.models,
      baseUrl: pCfg.baseUrl || def.baseUrl
    };
  }
  const ollamaStatus = await isOllamaAlive(providersOut.ollama.baseUrl);
  providersOut.ollama.configured = ollamaStatus.alive;
  if (ollamaStatus.models.length) {
    providersOut.ollama.models = ollamaStatus.models;
    if (!cfg.providers?.ollama?.model) {
      providersOut.ollama.model = ollamaStatus.models[0];
    }
  }

  let selectedProvider = cfg.selectedProvider || '';
  if (!selectedProvider || !providersOut[selectedProvider]?.configured) {
    // First provider that has a key; else Ollama if alive
    const withKey = ['anthropic', 'openai', 'gemini'].find(id => providersOut[id].hasKey);
    selectedProvider = withKey || (ollamaStatus.alive ? 'ollama' : '');
  }

  return {
    selectedProvider,
    hasAnyProvider: Boolean(selectedProvider && providersOut[selectedProvider]?.configured),
    providers: providersOut
  };
}

function updateConfig(patch = {}) {
  const cfg = loadConfigFile();
  cfg.providers = cfg.providers || {};
  if (patch.selectedProvider && PROVIDER_DEFAULTS[patch.selectedProvider]) {
    cfg.selectedProvider = patch.selectedProvider;
  }
  if (patch.provider && PROVIDER_DEFAULTS[patch.provider]) {
    const id = patch.provider;
    cfg.providers[id] = cfg.providers[id] || {};
    if (typeof patch.model === 'string' && patch.model.trim()) {
      cfg.providers[id].model = patch.model.trim();
    }
    if (typeof patch.baseUrl === 'string') {
      cfg.providers[id].baseUrl = patch.baseUrl.trim() || PROVIDER_DEFAULTS[id].baseUrl;
    }
    if (typeof patch.apiKey === 'string') {
      if (patch.apiKey.trim()) {
        cfg.providers[id].encKey = encryptSecret(patch.apiKey.trim());
      } else if (patch.clearKey) {
        delete cfg.providers[id].encKey;
      }
    }
    if (!cfg.selectedProvider || patch.select === true) {
      cfg.selectedProvider = id;
    }
  }
  saveConfigFile(cfg);
  return getPublicConfig();
}

function classifyHttpError(status, bodyText, headers) {
  if (status === 401 || status === 403) {
    return { code: 'AUTH_401', status, message: 'Invalid API key or unauthorized access (HTTP ' + status + ').' };
  }
  if (status === 429) {
    const retryAfter = headers?.get?.('retry-after') || '';
    return {
      code: 'RATE_LIMIT_429',
      status,
      retryAfter,
      message: `Rate limit reached (HTTP 429)${retryAfter ? ` — retry after ${retryAfter}s` : ''}.`
    };
  }
  return {
    code: 'PROVIDER_ERROR',
    status,
    message: `Provider returned HTTP ${status}: ${String(bodyText || '').slice(0, 220)}`
  };
}

function classifyNetworkError(err) {
  if (!err) return { code: 'PROVIDER_ERROR', message: 'Unknown error.' };
  if (err.name === 'AbortError' || err.code === 'ABORT_ERR') {
    return { code: err.reasonCode || 'CANCELLED', message: err.reasonMessage || 'Request cancelled.' };
  }
  const msg = String(err.message || err);
  if (/ENOTFOUND|ECONNREFUSED|ENETUNREACH|EAI_AGAIN|fetch failed|network/i.test(msg)) {
    return { code: 'OFFLINE', message: 'Network unreachable or provider offline.' };
  }
  return { code: 'PROVIDER_ERROR', message: msg };
}

async function* parseSseStream(res, signal) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  while (true) {
    if (signal?.aborted) throw signal.reason || new Error('Aborted');
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line.startsWith('data:')) {
        const data = line.slice(5).trim();
        if (data) yield data;
      }
    }
  }
}

async function* parseNdjsonStream(res, signal) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  while (true) {
    if (signal?.aborted) throw signal.reason || new Error('Aborted');
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line) yield line;
    }
  }
}

async function streamAnthropic({ apiKey, model, baseUrl, messages, system, signal }) {
  const root = (baseUrl || PROVIDER_DEFAULTS.anthropic.baseUrl).replace(/\/+$/, '');
  const formatted = messages.map(m => {
    if (m.role === 'user' && m.images?.length) {
      return {
        role: 'user',
        content: [
          ...m.images.map(img => ({
            type: 'image',
            source: { type: 'base64', media_type: img.mimeType || 'image/jpeg', data: img.data }
          })),
          { type: 'text', text: m.content || ' ' }
        ]
      };
    }
    return { role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content || ' ' };
  });

  const res = await fetch(`${root}/messages`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model,
      system,
      messages: formatted,
      max_tokens: 2048,
      temperature: 0.6,
      stream: true
    })
  });
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw classifyHttpError(res.status, errBody, res.headers);
  }
  return async function* () {
    for await (const data of parseSseStream(res, signal)) {
      if (data === '[DONE]') break;
      let j;
      try { j = JSON.parse(data); } catch { continue; }
      if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta' && j.delta.text) {
        yield j.delta.text;
      }
    }
  };
}

async function streamOpenAI({ apiKey, model, baseUrl, messages, system, signal }) {
  const root = (baseUrl || PROVIDER_DEFAULTS.openai.baseUrl).replace(/\/+$/, '');
  const formatted = [
    ...(system ? [{ role: 'system', content: system }] : []),
    ...messages.map(m => {
      if (m.role === 'user' && m.images?.length) {
        return {
          role: 'user',
          content: [
            { type: 'text', text: m.content || ' ' },
            ...m.images.map(img => ({
              type: 'image_url',
              image_url: { url: `data:${img.mimeType || 'image/jpeg'};base64,${img.data}` }
            }))
          ]
        };
      }
      return { role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content || ' ' };
    })
  ];

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const res = await fetch(`${root}/chat/completions`, {
    method: 'POST',
    signal,
    headers,
    body: JSON.stringify({
      model,
      messages: formatted,
      temperature: 0.6,
      stream: true
    })
  });
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw classifyHttpError(res.status, errBody, res.headers);
  }
  return async function* () {
    for await (const data of parseSseStream(res, signal)) {
      if (data === '[DONE]') break;
      let j;
      try { j = JSON.parse(data); } catch { continue; }
      if (j.error) {
        throw { code: 'PROVIDER_ERROR', message: j.error.message || 'Streaming error' };
      }
      const delta = j.choices?.[0]?.delta?.content;
      if (delta) yield delta;
    }
  };
}

async function streamGemini({ apiKey, model, baseUrl, messages, system, signal }) {
  const root = (baseUrl || PROVIDER_DEFAULTS.gemini.baseUrl).replace(/\/+$/, '');
  const contents = messages.map(m => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [
      { text: m.content || ' ' },
      ...(m.role === 'user' && m.images?.length
        ? m.images.map(img => ({ inlineData: { mimeType: img.mimeType || 'image/jpeg', data: img.data } }))
        : [])
    ]
  }));

  const res = await fetch(`${root}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify({
      contents,
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      generationConfig: { temperature: 0.6, maxOutputTokens: 2048 }
    })
  });
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw classifyHttpError(res.status, errBody, res.headers);
  }
  return async function* () {
    for await (const data of parseSseStream(res, signal)) {
      let j;
      try { j = JSON.parse(data); } catch { continue; }
      const parts = j.candidates?.[0]?.content?.parts || [];
      for (const p of parts) {
        if (p.text) yield p.text;
      }
    }
  };
}

async function streamOllama({ model, baseUrl, messages, system, signal }) {
  const root = (baseUrl || PROVIDER_DEFAULTS.ollama.baseUrl).replace(/\/+$/, '');
  const formatted = [
    ...(system ? [{ role: 'system', content: system }] : []),
    ...messages.map(m => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content || ' ',
      ...(m.role === 'user' && m.images?.length ? { images: m.images.map(i => i.data) } : {})
    }))
  ];

  const res = await fetch(`${root}/api/chat`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages: formatted, stream: true })
  });
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw classifyHttpError(res.status, errBody, res.headers);
  }
  return async function* () {
    for await (const line of parseNdjsonStream(res, signal)) {
      let j;
      try { j = JSON.parse(line); } catch { continue; }
      if (j.error) throw { code: 'PROVIDER_ERROR', message: j.error };
      if (j.message?.content) yield j.message.content;
      if (j.done) break;
    }
  };
}

async function runStream({ provider, model, baseUrl, apiKey, messages, system = SYSTEM_PROMPT, externalSignal, onPhase, onToken }) {
  const pub = await getPublicConfig();
  const resolvedProvider = provider || pub.selectedProvider;
  if (!resolvedProvider) {
    throw { code: 'NO_KEY', message: 'No AI provider is configured yet.' };
  }

  const pInfo = pub.providers[resolvedProvider];
  const resolvedModel = model || pInfo?.model || PROVIDER_DEFAULTS[resolvedProvider].defaultModel;
  const resolvedBaseUrl = baseUrl || pInfo?.baseUrl || PROVIDER_DEFAULTS[resolvedProvider].baseUrl;
  const resolvedKey = getApiKey(resolvedProvider, apiKey);

  if (resolvedProvider !== 'ollama' && !resolvedKey) {
    throw { code: 'NO_KEY', message: `No API key configured for ${PROVIDER_DEFAULTS[resolvedProvider]?.label || resolvedProvider}.` };
  }

  const ctrl = new AbortController();
  let timeoutReason = null;
  let gotFirstToken = false;

  const onExternalAbort = () => {
    timeoutReason = { code: 'CANCELLED', message: 'Generation stopped.' };
    ctrl.abort();
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      throw { code: 'CANCELLED', message: 'Generation stopped.' };
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  // Timeouts: connect 8s, first token 20s, total 120s
  const connectTimer = setTimeout(() => {
    timeoutReason = { code: 'TIMEOUT', message: 'Connection timed out after 8s.' };
    ctrl.abort();
  }, 8000);

  const firstTokenTimer = setTimeout(() => {
    if (!gotFirstToken) {
      timeoutReason = { code: 'TIMEOUT', message: 'No response within 20s.' };
      ctrl.abort();
    }
  }, 20000);

  const totalTimer = setTimeout(() => {
    timeoutReason = { code: 'TIMEOUT', message: 'Request timed out after 120s.' };
    ctrl.abort();
  }, 120000);

  try {
    onPhase?.('thinking');
    const args = { apiKey: resolvedKey, model: resolvedModel, baseUrl: resolvedBaseUrl, messages, system, signal: ctrl.signal };
    let iterFactory;
    if (resolvedProvider === 'anthropic') iterFactory = await streamAnthropic(args);
    else if (resolvedProvider === 'openai') iterFactory = await streamOpenAI(args);
    else if (resolvedProvider === 'gemini') iterFactory = await streamGemini(args);
    else if (resolvedProvider === 'ollama') iterFactory = await streamOllama(args);
    else throw { code: 'PROVIDER_ERROR', message: `Unsupported provider: ${resolvedProvider}` };

    clearTimeout(connectTimer);
    let fullText = '';

    for await (const chunk of iterFactory()) {
      if (!gotFirstToken) {
        gotFirstToken = true;
        clearTimeout(firstTokenTimer);
        onPhase?.('responding');
      }
      fullText += chunk;
      onToken?.(chunk);
    }

    clearTimeout(firstTokenTimer);
    clearTimeout(totalTimer);
    onPhase?.('done');
    return fullText;
  } catch (err) {
    clearTimeout(connectTimer);
    clearTimeout(firstTokenTimer);
    clearTimeout(totalTimer);
    if (timeoutReason) throw timeoutReason;
    if (err && err.code) throw err;
    throw classifyNetworkError(err);
  } finally {
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
}

async function testConnection({ provider, model, apiKey, baseUrl }) {
  const t0 = Date.now();
  try {
    const resolvedKey = getApiKey(provider, apiKey);
    if (provider !== 'ollama' && !resolvedKey) {
      return { ok: false, errorCode: 'NO_KEY', message: 'Enter an API key first.', latencyMs: 0 };
    }
    if (provider === 'ollama') {
      const alive = await isOllamaAlive(baseUrl || PROVIDER_DEFAULTS.ollama.baseUrl);
      if (!alive.alive) {
        return { ok: false, errorCode: 'OFFLINE', message: 'Ollama is not running on ' + (baseUrl || PROVIDER_DEFAULTS.ollama.baseUrl), latencyMs: Date.now() - t0 };
      }
    }
    const reply = await runStream({
      provider,
      model,
      baseUrl,
      apiKey: resolvedKey,
      messages: [{ role: 'user', content: 'Reply with OK' }],
      system: 'Reply only with OK.'
    });
    return {
      ok: true,
      latencyMs: Date.now() - t0,
      reply: String(reply || 'OK').trim().slice(0, 60)
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - t0,
      errorCode: err.code || 'PROVIDER_ERROR',
      message: err.message || 'Connection test failed.'
    };
  }
}

function matchLocalIntent(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  if (/^(?:take a |capture )?screenshot$/i.test(t)) return { type: 'action', action: 'screenshot', reply: 'Screenshot captured and copied to clipboard.' };
  if (/^(?:show |open )?clipboard$/i.test(t)) return { type: 'nav', page: 'clipboard', reply: 'Opened Clipboard history.' };
  const volMatch = t.match(/^volume\s+(?:to\s+)?(\d{1,3})%?$/i);
  if (volMatch) {
    const val = Math.max(0, Math.min(100, parseInt(volMatch[1], 10)));
    return { type: 'volume', value: val, reply: `Volume set to ${val}%.` };
  }
  const brightMatch = t.match(/^brightness\s+(?:to\s+)?(\d{1,3})%?$/i);
  if (brightMatch) {
    const val = Math.max(0, Math.min(100, parseInt(brightMatch[1], 10)));
    return { type: 'brightness', value: val, reply: `Brightness set to ${val}%.` };
  }
  const awayMatch = t.match(/^away mode\s+(on|off)$/i);
  if (awayMatch) {
    const on = awayMatch[1].toLowerCase() === 'on';
    return { type: 'away', value: on, reply: `Away mode turned ${on ? 'on' : 'off'}.` };
  }
  if (/^(?:pause|play|resume)(?:\s+(?:music|media|playback))?$/i.test(t)) {
    return { type: 'media', cmd: 'playPause', reply: 'Toggled playback.' };
  }
  return null;
}

module.exports = {
  PROVIDER_DEFAULTS,
  getPublicConfig,
  updateConfig,
  detectLocalModels,
  runStream,
  testConnection,
  matchLocalIntent
};
