// Keep the full spoken name and command, with a small lead/tail for ASR.
// Discarding old quiet audio reduces recognition work without removing words.
export function wakeWindow(pcm: Float32Array, sampleRate = 16000): Float32Array {
  const frame = Math.round(sampleRate * 0.02);
  let first = -1, last = -1;
  for (let at = 0; at < pcm.length; at += frame) {
    const end = Math.min(pcm.length, at + frame);
    let sum = 0;
    for (let i = at; i < end; i++) sum += pcm[i] * pcm[i];
    if (Math.sqrt(sum / (end - at)) > 0.008) { if (first < 0) first = at; last = end; }
  }
  if (first < 0) return new Float32Array(0);
  const lead = Math.round(sampleRate * 0.12);
  const start = Math.max(0, first - lead);
  const end = Math.min(pcm.length, Math.max(last + lead, start + sampleRate * 0.4));
  return pcm.slice(start, end);
}
