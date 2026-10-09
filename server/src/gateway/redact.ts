import crypto from 'node:crypto';
import { redactSecrets } from '../security/secrets.js';
import os from 'node:os';

/**
 * Turns tool arguments into something safe to keep.
 *
 * The audit log has to say what was attempted without becoming a second copy
 * of the user's data. So it keeps the shape of a request — which file, which
 * site, which app — and replaces what was typed, written or pasted with a
 * length and a fingerprint. A fingerprint still answers "was this the same
 * text as last time?" without being able to answer "what was it?".
 */

/** Argument names whose values are never recorded, whatever they contain. */
const SECRET_KEY = /pass(word|code|phrase|key)?$|secret|token|api[-_]?key|authori[sz]ation|cookie|credential|private[-_]?key|^pin$|otp|session[-_]?id|bearer/i;

/** Argument names that carry user content rather than a target. */
const CONTENT_KEY = /^(content|text|body|message|goal|question|prompt|note|html|markdown|data|sheets|value|query_text)$/i;

/** Shapes that are credentials wherever they turn up. */
const SECRET_VALUE: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,                  // OpenAI / Anthropic style
  /\bAIza[0-9A-Za-z_-]{20,}/g,                 // Google API keys
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,             // GitHub tokens
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,           // Slack
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, // JWT
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b[A-Fa-f0-9]{40,}\b/g,                     // long hex: hashes, keys
];

const HOME = os.homedir();

export const fingerprint = (s: string): string =>
  crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);

/** Removes credential-shaped substrings and shortens the home folder to `~`. */
export function scrub(text: string): string {
  let out = redactSecrets(String(text));
  for (const re of SECRET_VALUE) out = out.replace(re, '[redacted]');
  if (HOME && out.toLowerCase().includes(HOME.toLowerCase())) {
    out = out.replace(new RegExp(HOME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '~');
  }
  return out;
}

/** A URL with its query values and any embedded credentials removed. */
export function safeUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.username = '';
    u.password = '';
    const keys = [...u.searchParams.keys()];
    u.search = keys.length ? `?${keys.map((k) => `${k}=…`).join('&')}` : '';
    u.hash = '';
    return scrub(u.toString()).slice(0, 240);
  } catch {
    return scrub(raw).slice(0, 240);
  }
}

function summarise(key: string, value: unknown): string {
  if (value === null || value === undefined) return '';
  if (SECRET_KEY.test(key)) return '[redacted]';

  if (typeof value === 'string') {
    if (CONTENT_KEY.test(key) || value.length > 200) {
      return `[${value.length} chars · ${fingerprint(value)}]`;
    }
    if (/^https?:\/\//i.test(value)) return safeUrl(value);
    return scrub(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return `[${value.length} items]`;
  return `[object · ${fingerprint(JSON.stringify(value))}]`;
}

/** The argument summary kept in the audit log and shown on approval cards. */
export function redactArgs(args: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(args ?? {})) {
    const s = summarise(k, v);
    if (s !== '') out[k] = s;
  }
  return out;
}

/** Stable JSON: keys sorted at every depth, so equal objects hash equally. */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o).sort()
    .filter((k) => o[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
}

export const sha256 = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
