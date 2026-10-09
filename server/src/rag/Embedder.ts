import { pipeline } from '@huggingface/transformers';

let embedder: Promise<any> | null = null;
const embeddings = new Map<string, Promise<number[]>>();

export async function getEmbedder() {
  if (!embedder) {
    // using a lightweight feature extraction model suitable for fast local execution
    embedder = pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', {
      device: 'cpu',
      dtype: 'q8', // quantized for speed
    }).catch(error => { embedder = null; throw error; });
  }
  return embedder;
}

export async function embedText(text: string): Promise<number[]> {
  const existing = embeddings.get(text);
  if (existing) return existing;
  const pending = (async () => {
    const extractor = await getEmbedder();
    const output = await extractor(text, { pooling: 'mean', normalize: true });
    return Array.from(output.data) as number[];
  })();
  // Project and book retrieval ask for the same query concurrently.
  embeddings.set(text, pending);
  if (embeddings.size > 32) embeddings.delete(embeddings.keys().next().value!);
  try { return await pending; }
  catch (error) { if (embeddings.get(text) === pending) embeddings.delete(text); throw error; }
}
