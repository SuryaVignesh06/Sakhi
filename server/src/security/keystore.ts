import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { ProviderId } from '../providers/types.js';

import { ProtectedStore } from './protectedStore.js';
import { rememberSecret } from './secrets.js';

// CurrentUser DPAPI, with atomic migration of the legacy AES vault.
const DIR = process.env.SAKHI_DATA_DIR ?? path.join(process.cwd(), '.data');
const VAULT = path.join(DIR, 'keys.vault');
const SEED = path.join(DIR, '.seed');
/* Connection credentials live in their own file rather than alongside the
   provider keys: they are keyed by free-form names, not the fixed ProviderId
   union, and keeping them separate means a corrupt connections vault cannot
   cost the user their model API keys. */
const SECRETS = path.join(DIR, 'secrets.vault');

type Vault = Partial<Record<ProviderId, string>>;

function legacyDecrypt(raw: Buffer): Buffer {
  // Migration may READ the old seed; never generate a replacement on failure.
  const seed = fs.readFileSync(SEED);
  if (seed.length !== 32 || raw.length < 28) throw new Error('Invalid legacy vault');
  const key = crypto.scryptSync(seed, `${os.hostname()}:${os.userInfo().username}`, 32);
  const d = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]);
}
const providersStore = new ProtectedStore(VAULT, legacyDecrypt);
const secretsStore = new ProtectedStore(SECRETS, legacyDecrypt);
const read = () => providersStore.read() as Vault;
const write = (v: Vault) => providersStore.write(v as Record<string, string>);

/** Env wins over the vault, so a deployment can inject keys without writing them. */
const ENV_VAR: Record<ProviderId, string> = {
  gemini: 'GEMINI_API_KEY',
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  ollama: 'OLLAMA_API_KEY',
  lmstudio: 'LMSTUDIO_API_KEY',
};

export function getKey(p: ProviderId): string | undefined {
  return rememberSecret(process.env[ENV_VAR[p]] || read()[p] || undefined);
}

export function setKey(p: ProviderId, key: string) {
  const v = { ...read() };
  if (key.trim()) v[p] = key.trim();
  else delete v[p];
  write(v);
}

export function hasKey(p: ProviderId): boolean {
  return Boolean(getKey(p));
}

/** Safe for API responses and logs. */
export function maskKey(p: ProviderId): string | null {
  const k = getKey(p);
  if (!k) return null;
  return '[configured]';
}

/* ─── Connection secrets ──────────────────────────────────────────────
   The tokens an app connection needs (a GitHub PAT, a Slack bot token).
   Same AES-256-GCM-at-rest treatment and the same honest threat model as the
   provider keys above: this keeps them out of the plaintext connections file
   and out of anything that gets committed, not out of the hands of code
   already running as this user.

   These are handed to a child process as environment variables at spawn time
   and are never returned by any route — only a masked form is. */

type SecretBag = Record<string, string>;
const readSecrets = () => secretsStore.read();
const writeSecrets = (v: SecretBag) => secretsStore.write(v);

export function setSecret(name: string, value: string) {
  const v = { ...readSecrets() };
  if (value.trim()) v[name] = value.trim();
  else delete v[name];
  writeSecrets(v);
}

export function getSecret(name: string): string | undefined {
  /* Env wins, so a machine can inject a token without it ever being written. */
  return rememberSecret(process.env[name] || readSecrets()[name] || undefined);
}

export function hasSecret(name: string): boolean {
  return Boolean(getSecret(name));
}

export function deleteSecrets(names: string[]) {
  const v = { ...readSecrets() };
  let touched = false;
  for (const n of names) {
    if (n in v) {
      delete v[n];
      touched = true;
    }
  }
  if (touched) writeSecrets(v);
}

/** Safe for API responses and logs. */
export function maskSecret(name: string): string | null {
  const s = getSecret(name);
  if (!s) return null;
  return '[configured]';
}

export function listKeyStatus(): Record<string, { configured: boolean; masked: string | null; fromEnv: boolean }> {
  const out: Record<string, { configured: boolean; masked: string | null; fromEnv: boolean }> = {};
  for (const p of Object.keys(ENV_VAR) as ProviderId[]) {
    out[p] = { configured: hasKey(p), masked: maskKey(p), fromEnv: Boolean(process.env[ENV_VAR[p]]) };
  }
  return out;
}
