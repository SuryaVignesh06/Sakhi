import fs from 'fs/promises';
import path from 'path';

export interface Chunk {
  id: string;
  url: string;
  text: string;
  vector: number[];
  projectId?: string;
  bookId?: string;
  namespace?: 'project' | 'book';
}

const STORE_PATH = path.join(process.env.SAKHI_DATA_DIR ?? path.join(process.cwd(), '.data'), 'rag_store.json');

let store: Chunk[] | null = null;

async function loadStore() {
  if (store) return store;
  try {
    const data = await fs.readFile(STORE_PATH, 'utf-8');
    store = JSON.parse(data);
  } catch {
    store = [];
  }
  return store!;
}

async function saveStore() {
  if (!store) return;
  await fs.mkdir(path.dirname(STORE_PATH), { recursive: true });
  await fs.writeFile(STORE_PATH, JSON.stringify(store));
}

function cosineSimilarity(a: number[], b: number[]): number {
  let dotProduct = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
}

export async function addChunks(chunks: Omit<Chunk, 'id'>[]) {
  const currentStore = await loadStore();
  const newChunks = chunks.map(c => ({
    ...c,
    id: crypto.randomUUID()
  }));
  currentStore.push(...newChunks);
  await saveStore();
}

/**
 * The similarity below which a chunk is noise rather than context.
 *
 * Without a floor this function returned the top N chunks no matter how
 * unrelated they were — the store is never empty, so there was always an
 * "answer". Asked to explain a passage about SQLite it returned cached pages
 * about Krishna and YouTube, which then went into the prompt labelled as
 * reference material and were duly summarised. Retrieving nothing is a valid
 * and common result; returning the least-bad chunk in the cache is not.
 *
 * Tuned for all-MiniLM-L6-v2 with normalised vectors, where genuinely related
 * text lands around 0.45+ and unrelated text sits near 0.1.
 */
const MIN_RELEVANCE = 0.35;

export async function search(
  queryVector: number[],
  limit: number = 5,
  projectId?: string,
  minScore: number = MIN_RELEVANCE,
  namespace?: 'project' | 'book',
  bookId?: string
): Promise<Chunk[]> {
  const currentStore = await loadStore();

  const filteredStore = currentStore.filter(c => {
    if (namespace && c.namespace !== namespace) return false;
    if (namespace === 'book' && bookId && c.bookId !== bookId) return false;
    if (namespace === 'project' && (projectId ? c.projectId !== projectId : Boolean(c.projectId))) return false;
    // Default to the original logic if no namespace is provided (backwards compatibility)
    if (!namespace) return projectId ? c.projectId === projectId : !c.projectId;
    return true;
  });

  const scored = filteredStore.map(chunk => ({
    chunk,
    score: cosineSimilarity(queryVector, chunk.vector)
  }));

  scored.sort((a, b) => b.score - a.score);
  return scored
    .filter(s => s.score >= minScore)
    .slice(0, limit)
    .map(s => s.chunk);
}

export async function getTotalChunks(): Promise<number> {
  const currentStore = await loadStore();
  return currentStore.length;
}

export async function getUniqueSources(): Promise<string[]> {
  const currentStore = await loadStore();
  const urls = new Set(currentStore.map(c => c.url));
  return Array.from(urls);
}
