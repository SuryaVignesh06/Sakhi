const known = new Set<string>();
export function rememberSecret(value: string | undefined): string | undefined {
  if (value) known.add(value);
  return value;
}
export function redactSecrets(value: string): string {
  let out = value;
  for (const secret of [...known].sort((a, b) => b.length - a.length)) {
    out = out.split(secret).join('[redacted]').split(encodeURIComponent(secret)).join('[redacted]');
  }
  return out.replace(/\b(?:sk-[\w-]{16,}|AIza[\w-]{20,}|FAKE-API-SECRET-[\w-]+)/g, '[redacted]')
    .replace(/(Bearer\s+)[^\s"',}]+/gi, '$1[redacted]');
}
/** Reject credential-bearing bodies before network I/O, including tool schemas. */
export function privateBody(value: unknown, credential?: string): string {
  rememberSecret(credential);
  const body = JSON.stringify(value);
  const decoded = JSON.stringify(value, (_key, v) => typeof v === 'string' ? redactSecrets(v) : v);
  if (decoded !== body) throw new Error('Provider request blocked: credential found in model-visible content.');
  return body;
}
