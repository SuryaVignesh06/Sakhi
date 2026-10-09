/**
 * Speaker embeddings (sherpa-onnx) in their own process.
 *
 * Same reason Parakeet has one: sherpa-onnx brings its own ONNX Runtime, and a
 * Windows process gets a single onnxruntime.dll. See parakeet-worker.cjs.
 *
 * This process turns a stretch of speech into a vector that describes the
 * voice, and nothing else. It never sees a transcript, never writes a file
 * and never talks to the network; the audio it is handed is dropped when the
 * vector has been computed.
 *
 * Protocol (IPC, advanced serialization so PCM travels as a typed array):
 *   parent → { id, pcm: Float32Array }
 *   child  → { id, embedding: Float32Array } | { id, error }
 *   child  → { ready: true, dim } once the model is loaded, or { fatal } if not.
 */
const sherpa = require('sherpa-onnx-node');

const cfg = JSON.parse(process.env.SPEAKER_CONFIG || '{}');
let extractor = null;

try {
  extractor = new sherpa.SpeakerEmbeddingExtractor({
    model: cfg.model,
    numThreads: cfg.numThreads || 2,
    debug: false,
    provider: 'cpu',
  });
  process.send({ ready: true, dim: extractor.dim });
} catch (e) {
  process.send({ fatal: String((e && e.message) || e) });
  process.exit(1);
}

process.on('message', (msg) => {
  if (!msg || typeof msg.id !== 'number') return;
  try {
    const stream = extractor.createStream();
    stream.acceptWaveform({ samples: msg.pcm, sampleRate: cfg.sampleRate || 16000 });
    stream.inputFinished();
    if (!extractor.isReady(stream)) throw new Error('too-short');
    /* A copy rather than a view of native memory: it has to cross to the parent. */
    const embedding = Float32Array.from(extractor.compute(stream, false));
    process.send({ id: msg.id, embedding });
  } catch (e) {
    process.send({ id: msg.id, error: String((e && e.message) || e) });
  }
});

process.on('disconnect', () => process.exit(0));
