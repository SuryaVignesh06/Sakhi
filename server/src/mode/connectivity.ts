import dns from 'dns/promises';

export type SystemMode = 'online' | 'offline';

export interface ModeStatus {
  mode: SystemMode;
  reason?: string;
}

/* Asked at the start of every turn. Connectivity does not change between two
   messages a few seconds apart, and a resolver on a flaky network can take
   seconds to fail — so the answer is kept briefly and each probe is capped. */
const CACHE_MS = 30_000;
const PROBE_MS = 2_500;
let cached: { at: number; status: ModeStatus } | null = null;

const within = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('dns timeout')), ms).unref?.())]);

async function probe(): Promise<ModeStatus> {
  try {
    // Basic internet check: can we resolve a highly available host?
    await within(dns.lookup('1.1.1.1'), PROBE_MS);
  } catch {
    return { mode: 'offline', reason: 'no_internet' };
  }

  try {
    // Check if Gemini or OpenRouter endpoints are reachable via DNS
    await within(Promise.any([
      dns.lookup('generativelanguage.googleapis.com'),
      dns.lookup('openrouter.ai')
    ]), PROBE_MS);
    return { mode: 'online' };
  } catch {
    return { mode: 'offline', reason: 'provider_unreachable' };
  }
}

let probing: Promise<ModeStatus> | null = null;
function refresh(): Promise<ModeStatus> {
  if (!probing) {
    probing = probe()
      .then((status) => { cached = { at: Date.now(), status }; return status; })
      .finally(() => { probing = null; });
  }
  return probing;
}

/**
 * Online or offline. Only the very first turn waits for the probe; after
 * that the last answer is used at once and a stale one is refreshed behind
 * it — DNS lookups at the head of every turn were time the user sat through.
 */
export async function determineMode(): Promise<ModeStatus> {
  if (!cached) return refresh();
  if (Date.now() - cached.at >= CACHE_MS) void refresh().catch(() => {});
  return cached.status;
}
