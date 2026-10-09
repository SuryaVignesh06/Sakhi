import fs from 'node:fs';
import { transcribe, localParakeetInstalled } from '../server/src/audio/stt.ts';
import { matchesWake } from '../server/src/audio/wakeWord.ts';
const wav = fs.readFileSync('apk/qa-wake.wav');
let at = 12, bytes;
while (at + 8 <= wav.length) {
 const tag = wav.toString('ascii', at, at+4), length = wav.readUInt32LE(at+4);
 if (tag === 'data') { bytes = wav.subarray(at+8, at+8+length); break; }
 at += 8 + length + (length % 2);
}
if (!bytes?.length || !localParakeetInstalled()) throw new Error('Missing local voice sample or model');
const pcm = new Float32Array(bytes.length / 2);
for (let i=0; i<pcm.length; i++) pcm[i] = bytes.readInt16LE(i*2) / 32768;
const result = await transcribe(pcm, 'moonshine');
console.log(JSON.stringify({ ...result, matchesWake: matchesWake(result.text), seconds: pcm.length / 16000 }));
process.exit(matchesWake(result.text) ? 0 : 1);
