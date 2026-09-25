import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

/**
 * GET/POST for search-engine result pages.
 *
 * Measured on this machine: Brave's results page answered Node's fetch with
 * 429 and the identical request from curl with 200 and eighteen results.
 * The difference is the TLS handshake, not the headers — Node's fingerprint
 * is on the bot lists, the OS client's is not. So when a curl binary exists
 * (every Windows 10+ install ships one in System32) the request goes through
 * it; otherwise it falls back to fetch.
 *
 * Arguments are passed as an argv array to execFile — never through a shell
 * — so a query can contain any characters without being interpreted.
 */

const CURL =
  process.platform === 'win32'
    ? ['C:\\Windows\\System32\\curl.exe'].find((p) => existsSync(p)) ?? null
    : ['/usr/bin/curl', '/bin/curl', '/usr/local/bin/curl', '/opt/homebrew/bin/curl'].find((p) => existsSync(p)) ?? null;

export interface HttpResult {
  status: number;
  body: string;
}

export async function httpText(
  url: string,
  opts: { headers?: Record<string, string>; timeoutMs?: number; form?: Record<string, string> } = {}
): Promise<HttpResult> {
  const timeoutMs = opts.timeoutMs ?? 8_000;

  if (CURL) {
    const args = ['-s', '-L', '--compressed', '-m', String(Math.ceil(timeoutMs / 1000)), '-w', '\n%{http_code}'];
    for (const [k, v] of Object.entries(opts.headers ?? {})) args.push('-H', `${k}: ${v}`);
    if (opts.form) args.push('--data', new URLSearchParams(opts.form).toString());
    args.push(url);
    try {
      return await new Promise<HttpResult>((resolve, reject) => {
        execFile(CURL, args, { maxBuffer: 12 * 1024 * 1024, windowsHide: true, timeout: timeoutMs + 1500, encoding: 'utf8' }, (err, out) => {
          if (err && !out) return reject(err);
          const cut = out.lastIndexOf('\n');
          resolve({ status: Number(out.slice(cut + 1)) || 0, body: out.slice(0, cut) });
        });
      });
    } catch {
      /* fall through to fetch */
    }
  }

  const r = await fetch(url, {
    method: opts.form ? 'POST' : 'GET',
    headers: { ...(opts.form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), ...(opts.headers ?? {}) },
    body: opts.form ? new URLSearchParams(opts.form) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { status: r.status, body: await r.text() };
}
