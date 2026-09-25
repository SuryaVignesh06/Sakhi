/**
 * Parakeet (NVIDIA Parakeet TDT 0.6B v2, via sherpa-onnx) in its own process.
 *
 * Why a separate process: the server also runs Kokoro and Moonshine through
 * transformers.js, which loads ONNX Runtime 1.21. sherpa-onnx is built
 * against a newer ONNX Runtime, and on Windows a process gets ONE
 * onnxruntime.dll — whichever loaded first. Sharing the process crashed the
 * server ("API version 28 is not available"). Here sherpa has the process to
 * itself.
 *
 * Protocol (IPC, advanced serialization so PCM travels as a typed array):
 *   parent → { id, pcm: Float32Array, hotwords?: string }
 *   child  → { id, text } | { id, error }
 *   child  → { ready: true } once the model is loaded, or { fatal } if not.
 */
const sherpa = require('sherpa-onnx-node');

const cfg = JSON.parse(process.env.PARAKEET_CONFIG || '{}');
let recognizer = null;

sherpa.OfflineRecognizer.createAsync(cfg)
  .then((r) => {
    recognizer = r;
    process.send({ ready: true });
  })
  .catch((e) => {
    process.send({ fatal: String((e && e.message) || e) });
    process.exit(1);
  });

/* One decode at a time: concurrent decodes only fight over the same cores. */
let chain = Promise.resolve();

process.on('message', (msg) => {
  if (!msg || typeof msg.id !== 'number') return;
  chain = chain.then(async () => {
    try {
      if (!recognizer) throw new Error('Parakeet is still loading.');
      const stream = msg.hotwords ? recognizer.createStream(msg.hotwords) : recognizer.createStream();
      stream.acceptWaveform({ samples: msg.pcm, sampleRate: cfg.featConfig.sampleRate });
      const result = await recognizer.decodeAsync(stream);
      process.send({ id: msg.id, text: String((result && result.text) || '').trim() });
    } catch (e) {
      process.send({ id: msg.id, error: String((e && e.message) || e) });
    }
  });
});

process.on('disconnect', () => process.exit(0));
