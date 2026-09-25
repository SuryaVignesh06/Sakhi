
import { discoverLinks } from './Discovery.js';
import { fetchAndExtract, getFaviconUrl, chunkText } from './Extractor.js';
import { addChunks, getUniqueSources } from '../rag/LocalVectorStore.js';
import { embedText } from '../rag/Embedder.js';
import { hub } from '../events/emitter.js';
import crypto from 'crypto';

export interface CrawlOptions {
  query: string;
  maxSources?: number;
  maxHops?: number;
  projectId?: string;
  /**
   * The event stream this crawl's progress belongs to.
   *
   * Omitted means the main conversation. Without it every crawl reported into
   * the main thread no matter who started it, so a contextual question that
   * went to the web showed its search trace in the wrong place — or nowhere,
   * if the panel was the only thing on screen.
   */
  channel?: string;
}

export async function runAgenticCrawl(options: CrawlOptions) {
  const maxSources = options.maxSources || 6;
  const maxHops = options.maxHops || 1;
  const query = options.query;
  const channel = options.channel;

  let totalSourcesAdded = 0;
  let totalHops = 0;

  const visitedUrls = new Set<string>(await getUniqueSources());
  const linkQueue: { url: string; depth: number }[] = [];

  // Step 1: Discover initial candidates
  const candidates = await discoverLinks(query, 20, channel);
  for (const c of candidates) {
    if (!visitedUrls.has(c.url)) {
      linkQueue.push({ url: c.url, depth: 0 });
    }
  }

  // Step 2: Agentic loop
  const MAX_CONCURRENT = 8;

  while (linkQueue.length > 0 && totalSourcesAdded < maxSources) {
    const batch = [];
    while (linkQueue.length > 0 && batch.length < MAX_CONCURRENT && totalSourcesAdded + batch.length < maxSources) {
      const current = linkQueue.shift()!;
      if (visitedUrls.has(current.url)) continue;
      visitedUrls.add(current.url); // Mark visited immediately
      batch.push(current);
    }

    if (batch.length === 0) break;

    await Promise.all(batch.map(async (current) => {
      totalHops++;

      const domain = new URL(current.url).hostname;
      const faviconUrl = getFaviconUrl(domain);
      const sourceId = crypto.randomUUID();

      hub.emit('frontier_select', {
        url: current.url,
        domain,
        reason: 'Agentic selection from candidate pool',
        reasoning_provider: 'gemini',
        source: current.depth === 0 ? 'candidate_pool' : 'discovered_link',
        depth: current.depth
      }, channel);

      hub.emit('source_fetch_start', {
        id: sourceId,
        url: current.url,
        domain,
        favicon_url: faviconUrl
      }, channel);

      try {
        const page = await fetchAndExtract(current.url);

        hub.emit('source_fetch_complete', {
          id: sourceId,
          url: current.url,
          domain,
          favicon_url: faviconUrl,
          success: true
        }, channel);

        // RAG ingestion - Embed chunks concurrently
        hub.emit('embedding_start', {}, channel);
        const chunks = chunkText(page.title + "\n\n" + page.textContent);
        
        const vectorChunks = await Promise.all(chunks.map(async (text) => {
          const vector = await embedText(text);
          return { url: current.url, text, vector, projectId: options.projectId };
        }));

        await addChunks(vectorChunks);
        totalSourcesAdded++;
        hub.emit('embedding_complete', { chunk_count: chunks.length }, channel);
        hub.emit('rag_indexed', { chunk_count: chunks.length }, channel);

        // If we haven't reached max depth, consider outbound links
        if (current.depth < maxHops) {
          const newLinks = page.links.slice(0, 10).filter(l => !visitedUrls.has(l));
          
          for (const link of newLinks) {
             linkQueue.push({ url: link, depth: current.depth + 1 });
          }
        }

      } catch (e) {
        console.error(`Failed to fetch ${current.url}`, e);
        hub.emit('source_fetch_complete', {
          id: sourceId,
          url: current.url,
          domain,
          favicon_url: faviconUrl,
          success: false
        }, channel);
      }
    }));
  }

  hub.emit('search_trace_complete', {
    total_sources: totalSourcesAdded,
    total_hops: totalHops
  }, channel);
}
