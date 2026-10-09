import { redactSecrets } from '../security/secrets.js';
export interface ProviderTiming {
  provider: string; model?: string; queueMs: number; headersMs?: number;
  firstByteMs?: number; totalMs: number; retries: number; timeouts: number;
  outcome: 'success' | 'failure' | 'cancelled'; fallback: false;
}
const timings: ProviderTiming[] = [];
export const providerTimings = () => timings.map(t => ({ ...t }));
function save(t: ProviderTiming) { timings.push(t); if (timings.length > 200) timings.shift(); }
export function retryWait(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const finish = () => { signal?.removeEventListener('abort', abort); resolve(); };
    const timer = setTimeout(finish, ms);
    const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(signal?.reason); };
    signal?.addEventListener('abort', abort, { once: true });
  });
}
/** Retries only before a body is returned. Never retries a partial stream or tool. */
export async function providerFetch(provider: string, url: string, init: RequestInit = {}, model?: string, timeoutMs = 120_000): Promise<Response> {
  const start = performance.now();
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
  const timing: ProviderTiming = { provider, model: model ? redactSecrets(model).slice(0, 100) : undefined, queueMs: 0, totalMs: 0, retries: 0, timeouts: 0, outcome: 'failure', fallback: false };
  let saved = false;
  const finish = (outcome: ProviderTiming['outcome']) => {
    if (saved) return; saved = true;
    timing.outcome = outcome; timing.totalMs = performance.now() - start;
    timing.timeouts = deadline.aborted ? 1 : 0; save(timing);
    signal.removeEventListener('abort', aborted);
  };
  const aborted = () => finish(deadline.aborted ? 'failure' : 'cancelled');
  signal.addEventListener('abort', aborted, { once: true });
  try {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      const res = await fetch(url, { ...init, signal, redirect: 'error' });
      if ((res.status === 429 || [502, 503, 504].includes(res.status)) && attempt < 2) {
        await res.body?.cancel();
        timing.retries++;
        const retry = res.headers.get('Retry-After');
        const requested = retry ? (/^\d+(\.\d+)?$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()) : NaN;
        // Do not retry earlier than a server's long Retry-After.
        if (Number.isFinite(requested) && requested > 30_000) { finish('failure'); throw new Error('Provider rate limit exceeds the retry budget. Try again later.'); }
        await retryWait(Number.isFinite(requested) ? Math.max(0, requested) : 500 * 2 ** attempt + Math.random() * 250, signal);
        continue;
      }
      timing.headersMs = performance.now() - start;
      if (!res.body) { finish(res.ok ? 'success' : 'failure'); return res; }
      const reader = res.body.getReader();
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            signal.throwIfAborted();
            const { done, value } = await reader.read();
            if (done) { finish(res.ok ? 'success' : 'failure'); controller.close(); }
            else { timing.firstByteMs ??= performance.now() - start; controller.enqueue(value); }
          } catch (e) { finish(signal.aborted && !deadline.aborted ? 'cancelled' : 'failure'); controller.error(e); }
        },
        async cancel(reason) { finish('cancelled'); await reader.cancel(reason); },
      });
      return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
    }
  } catch (e) { finish(signal.aborted && !deadline.aborted ? 'cancelled' : 'failure'); throw e; }
}
