import assert from 'node:assert/strict';
import fs from 'node:fs';
import { transcribe, warmParakeet } from '../server/src/audio/stt.ts';
import { matchesWake } from '../server/src/audio/wakeWord.ts';
import { wakeWindow } from '../server/src/audio/wakeWindow.ts';
import { warmTts, speakStream } from '../server/src/audio/tts.ts';
const wav = fs.readFileSync('apk/qa-wake.wav');
let at = 12, bytes;
while (at + 8 <= wav.length) {
  const tag = wav.toString('ascii', at, at + 4), length = wav.readUInt32LE(at + 4);
  if (tag === 'data') { bytes = wav.subarray(at + 8, at + 8 + length); break; }
  at += 8 + length + (length % 2);
}
assert.ok(bytes?.length);
const speech = new Float32Array(bytes.length / 2);
for (let i = 0; i < speech.length; i++) speech[i] = bytes.readInt16LE(i * 2) / 32768;
const padded = new Float32Array(speech.length + 16000);
padded.set(speech, 16000);
await warmParakeet();
for (const [name, pcm] of [['old quiet window', padded], ['trimmed wake window', wakeWindow(padded)]]) {
  const start = performance.now(), result = await transcribe(pcm, 'moonshine');
  console.log(JSON.stringify({ name, audioSeconds: pcm.length / 16000, recognitionMs: Math.round(performance.now() - start), text: result.text, matchesWake: matchesWake(result.text) }));
  assert.equal(matchesWake(result.text), true);
}
await warmTts();
const start = performance.now();
for await (const chunk of speakStream('Yes, boss?')) {
  assert.ok(chunk.pcm.length); console.log(JSON.stringify({ cachedWakeReplyMs: Math.round(performance.now() - start) })); break;
}
process.exit(0);
