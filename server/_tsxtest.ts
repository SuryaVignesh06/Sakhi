import { KokoroTTS, TextSplitterStream } from 'kokoro-js';
const TEXT = 'I found the problem. The WebSocket connection was closing early because the heartbeat interval was longer than the proxy timeout. I have raised the interval and the connection now stays open. Do you want me to run the tests?';
const tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { device: 'cpu', dtype: 'fp32' });
await tts.generate('warm', { voice: 'af_heart' as any });
const s = new TextSplitterStream(); s.push(TEXT); s.close();
const t0 = Date.now();
let first: number | null = null, sec = 0;
for await (const p of tts.stream(s, { voice: 'af_heart' as any })) {
  if (first === null) first = Date.now() - t0;
  sec += p.audio.audio.length / p.audio.sampling_rate;
}
const total = Date.now() - t0;
console.log(`UNDER TSX: first ${first}ms | total ${total}ms | ${(sec/(total/1000)).toFixed(2)}x RT`);
