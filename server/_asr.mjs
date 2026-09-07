import { KokoroTTS } from 'kokoro-js';
import { pipeline } from '@huggingface/transformers';

const PHRASES = [
  'Hey Sakhi',
  'Sakhi, open YouTube and play some music',
  'Sakhi can you open my report dot pdf',
  'Pause the video please',
  'Okay so we can use the calendar for that',
];

const tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { device:'cpu', dtype:'fp32' });

// Kokoro emits 24k; the pipeline wants 16k mono.
function to16k(f32, from) {
  const ratio = from / 16000;
  const out = new Float32Array(Math.floor(f32.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const x = i * ratio, i0 = Math.floor(x), frac = x - i0;
    out[i] = (f32[i0] ?? 0) * (1 - frac) + (f32[i0 + 1] ?? 0) * frac;
  }
  return out;
}

const clips = [];
for (const p of PHRASES) {
  const a = await tts.generate(p, { voice: 'af_heart' });
  clips.push({ truth: p, pcm: to16k(a.audio, a.sampling_rate) });
}
console.log(`generated ${clips.length} clips\n`);

const MODELS = [
  ['moonshine-base (current)', 'onnx-community/moonshine-base-ONNX', 'q8'],
  ['whisper-base.en',          'onnx-community/whisper-base.en',      'q8'],
  ['whisper-small.en',         'onnx-community/whisper-small.en',     'q8'],
];

const norm = s => s.toLowerCase().replace(/[^a-z0-9 ]/g,'').replace(/\s+/g,' ').trim();
function wer(ref, hyp) {
  const r = norm(ref).split(' '), h = norm(hyp).split(' ');
  const d = Array.from({length:r.length+1},(_,i)=>Array.from({length:h.length+1},(_,j)=>i===0?j:j===0?i:0));
  for (let i=1;i<=r.length;i++) for (let j=1;j<=h.length;j++)
    d[i][j] = r[i-1]===h[j-1] ? d[i-1][j-1] : 1+Math.min(d[i-1][j],d[i][j-1],d[i-1][j-1]);
  return d[r.length][h.length] / r.length;
}

for (const [label, id, dtype] of MODELS) {
  try {
    const t0 = Date.now();
    const asr = await pipeline('automatic-speech-recognition', id, { dtype, device: 'cpu' });
    const load = Date.now() - t0;
    await asr(clips[0].pcm);
    let totalWer = 0, totalMs = 0;
    const lines = [];
    for (const c of clips) {
      const t1 = Date.now();
      const o = await asr(c.pcm);
      totalMs += Date.now() - t1;
      const said = String(Array.isArray(o) ? o[0]?.text ?? '' : o?.text ?? '').trim();
      const w = wer(c.truth, said);
      totalWer += w;
      lines.push(`      "${c.truth}"\n        → "${said}"   WER ${(w*100).toFixed(0)}%`);
    }
    console.log(`${label}  load ${load}ms  avg ${Math.round(totalMs/clips.length)}ms/clip  AVG WER ${((totalWer/clips.length)*100).toFixed(0)}%`);
    console.log(lines.join('\n'));
    console.log();
  } catch (e) {
    console.log(`${label}  FAILED: ${String(e.message).slice(0,110)}\n`);
  }
}
