import { hub } from '../events/emitter.js';

export interface DiscoveryResult {
  url: string;
  title: string;
  snippet: string;
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122 Safari/537.36';

function extractText(html: string): string {
  let s = html.replace(/<[^>]+>/g, ' ');
  return s.trim();
}

/**
 * @param channel Which event stream these progress events belong to. Defaults
 *   to the main conversation; a contextual "Ask Sakhi" turn passes its own, so
 *   the favicons appear in the panel that asked rather than in the main thread.
 */
export async function discoverLinks(
  query: string,
  limit = 25,
  channel?: string
): Promise<DiscoveryResult[]> {
  hub.emit('discovery_start', { query }, channel);

  let hits: DiscoveryResult[] = [];

  // Primary: DDG HTML
  try {
    const r = await fetch('https://html.duckduckgo.com/html/', {
      method: 'POST',
      headers: {
        'User-Agent': UA,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'text/html,application/xhtml+xml',
      },
      body: new URLSearchParams({ q: query }),
      signal: AbortSignal.timeout(3_500),
    });
    
    if (r.ok) {
      const html = await r.text();
      const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
      let m: RegExpExecArray | null;

      while ((m = re.exec(html)) && hits.length < limit) {
        let url = m[1];
        const wrapped = url.match(/[?&]uddg=([^&]+)/);
        if (wrapped) url = decodeURIComponent(wrapped[1]);
        if (!/^https?:/i.test(url)) continue;

        hits.push({ title: extractText(m[2]), url, snippet: '' });
      }

      const snips = [...html.matchAll(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi)];
      hits.forEach((h, i) => {
        if (snips[i]) h.snippet = extractText(snips[i][1]).slice(0, 300);
      });
    }
  } catch {
    // Proceed to fallback
  }

  // Fallback: DDG Lite
  if (hits.length === 0) {
    try {
      const r = await fetch('https://lite.duckduckgo.com/lite/', {
        method: 'POST',
        headers: {
          'User-Agent': UA,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'text/html',
        },
        body: new URLSearchParams({ q: query }),
        signal: AbortSignal.timeout(3_500),
      });

      if (r.ok) {
        const html = await r.text();
        const linkRe = /<a[^>]+class=[\"']result-link[\"'][^>]+href=[\"']([^\"']+)[\"'][^>]*>([\s\S]*?)<\/a>/gi;
        let m: RegExpExecArray | null;

        while ((m = linkRe.exec(html)) && hits.length < limit) {
          let url = m[1];
          const wrapped = url.match(/[?&]uddg=([^&]+)/);
          if (wrapped) url = decodeURIComponent(wrapped[1]);
          if (!/^https?:/i.test(url)) continue;

          hits.push({ title: extractText(m[2]), url, snippet: '' });
        }

        const snipRe = /<td[^>]+class=[\"']result-snippet[\"'][^>]*>([\s\S]*?)<\/td>/gi;
        const snips = [...html.matchAll(snipRe)];
        hits.forEach((h, i) => {
          if (snips[i]) h.snippet = extractText(snips[i][1]).slice(0, 300);
        });
      }
    } catch {
      // Proceed with what was found
    }
  }

  hub.emit('discovery_complete', { query, candidate_count: hits.length }, channel);
  return hits;
}
