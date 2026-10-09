import type { Provider, StreamOptions } from './types.js';

export interface CompletionLimits {
  firstTokenMs?: number;
  idleMs?: number;
  totalMs?: number;
  maxChars?: number;
  onFirstToken?: () => void;
}

/** Bounded generation for routing, screen reading and writing into apps. */
export async function completeText(provider: Provider, options: StreamOptions, limits: CompletionLimits = {}): Promise<string> {
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new Error('The model took too long to respond.')), ms);
  };
  let stop: () => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
  aborted.catch(() => {});
  const iterator = provider.stream({ ...options, signal });
  let text = '';
  const deadline = setTimeout(() => controller.abort(new Error('The model exceeded the generation time limit.')), limits.totalMs ?? 10 * 60_000);
  arm(limits.firstTokenMs ?? (provider.isLocal ? 180_000 : 90_000));
  let started = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      const item = await Promise.race([iterator.next(), aborted]);
      if (item.done) return text;
      arm(limits.idleMs ?? 120_000);
      if (!started && item.value.text) { started = true; limits.onFirstToken?.(); }
      text += item.value.text || '';
      if (text.length > (limits.maxChars ?? 100_000)) throw new Error('The generated response was too large.');
    }
  } finally {
    clearTimeout(timer);
    clearTimeout(deadline);
    signal.removeEventListener('abort', stop);
    controller.abort();
    void iterator.return({}).catch(() => {});
  }
}
