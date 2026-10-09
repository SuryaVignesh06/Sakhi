import { embedText } from './Embedder.js';
import { search, getTotalChunks, Chunk } from './LocalVectorStore.js';

/**
 * Chunks from the local store that are actually about `query`.
 *
 * May legitimately return nothing: the store is a cache of pages crawled for
 * earlier questions, and most questions have no relevant page in it. Callers
 * must treat an empty result as "no reference material", never as a reason to
 * lower the bar — see MIN_RELEVANCE in LocalVectorStore.
 */
export async function retrieveContext(
  query: string,
  limit: number = 5,
  projectId?: string,
  minScore?: number,
  namespace?: 'project' | 'book',
  bookId?: string
): Promise<Chunk[]> {
  if (!await getTotalChunks()) return [];
  const vector = await embedText(query);
  return await search(vector, limit, projectId, minScore, namespace, bookId);
}
