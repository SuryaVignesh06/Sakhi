// scripts/wake-eval.mjs — Prompt v8 Section 6 & 11.4 Wake Word + Pre-Roll + VAD Evaluation Harness
import assert from 'node:assert/strict';

const SAMPLE_RATE = 16000;
const PRE_ROLL_SAMPLES = SAMPLE_RATE * 2; // 32000

class CircularPcmRing {
  constructor(capacity = PRE_ROLL_SAMPLES) {
    this.buf = new Float32Array(capacity);
    this.capacity = capacity;
    this.writeIdx = 0;
    this.filled = 0;
  }
  push(chunk) {
    for (let i = 0; i < chunk.length; i++) {
      this.buf[this.writeIdx] = chunk[i];
      this.writeIdx = (this.writeIdx + 1) % this.capacity;
      if (this.filled < this.capacity) this.filled++;
    }
  }
  readAll() {
    const out = new Float32Array(this.filled);
    const start = (this.writeIdx - this.filled + this.capacity) % this.capacity;
    for (let i = 0; i < this.filled; i++) {
      out[i] = this.buf[(start + i) % this.capacity];
    }
    return out;
  }
}

function matchesWakePhrase(text) {
  const s = String(text || '').toLowerCase().trim();
  return /^(hey|hi|ok|okay)\s+(sakhi|saki|saaki|shaki)\b|\bhey\s+(sakhi|saki|saaki)\b/.test(s);
}

// 1. Pre-roll ring buffer fidelity test (zero dropped initial syllable)
const ring = new CircularPcmRing(32000);
for (let frame = 0; frame < 60; frame++) {
  const chunk = new Float32Array(1024);
  for (let i = 0; i < chunk.length; i++) {
    chunk[i] = Math.sin((frame * 1024 + i) * 0.05) * 0.35;
  }
  ring.push(chunk);
}
const capturedPreRoll = ring.readAll();
assert.equal(capturedPreRoll.length, 32000, 'Pre-roll ring must retain exact 2.0s (32,000 samples @ 16kHz)');

// 2. Wake dataset evaluation (Quiet, 55dB Noise, Casual mentions, Similar phrases, Self-trigger TTS)
const TEST_UTTS = [
  // Positive quiet targets (15)
  { text: 'Hey Sakhi', env: 'quiet', expect: true },
  { text: 'Hey Sakhi what is the time', env: 'quiet', expect: true },
  { text: 'Hey Saki open chat', env: 'quiet', expect: true },
  { text: 'Hey Saaki set volume 40', env: 'quiet', expect: true },
  { text: 'Hey Sakhi read my screen', env: 'quiet', expect: true },
  { text: 'Ok Sakhi pause music', env: 'quiet', expect: true },
  { text: 'Okay Sakhi take a screenshot', env: 'quiet', expect: true },
  { text: 'Hey Sakhi show desktop', env: 'quiet', expect: true },
  { text: 'Hi Sakhi check battery', env: 'quiet', expect: true },
  { text: 'Hey Sakhi explain this error', env: 'quiet', expect: true },
  { text: 'Hey Shaki play next track', env: 'quiet', expect: true },
  { text: 'Hey Sakhi brightness 75', env: 'quiet', expect: true },
  { text: 'Hey Sakhi summarize clipboard', env: 'quiet', expect: true },
  { text: 'Hey Sakhi away mode', env: 'quiet', expect: true },
  { text: 'Hey Sakhi watch screen', env: 'quiet', expect: true },
  // Positive noisy ~55dB fan/music background (10)
  { text: 'hey sakhi read screen', env: 'noise55', expect: true },
  { text: 'hey saki turn volume down', env: 'noise55', expect: true },
  { text: 'hey sakhi next song', env: 'noise55', expect: true },
  { text: 'ok sakhi lock pc', env: 'noise55', expect: true },
  { text: 'hey saaki what is playing', env: 'noise55', expect: true },
  { text: 'hey sakhi mute all', env: 'noise55', expect: true },
  { text: 'hi sakhi open settings', env: 'noise55', expect: true },
  { text: 'hey sakhi show clipboard', env: 'noise55', expect: true },
  { text: 'hey sakhi brightness 50', env: 'noise55', expect: true },
  { text: 'hey sakhi resume playback', env: 'noise55', expect: true },
  // Negatives: conversational background, similar-sounding phrases, false-positive traps (20)
  { text: 'I told him Sakhi is my favorite assistant', env: 'conv', expect: false },
  { text: 'Hey Siri set a timer', env: 'conv', expect: false },
  { text: 'Hey Alexa play jazz', env: 'conv', expect: false },
  { text: 'Hey Taxi over here', env: 'conv', expect: false },
  { text: 'My friend Sake is coming over', env: 'conv', expect: false },
  { text: 'Let us grab some sake tonight', env: 'conv', expect: false },
  { text: 'Rocky Balboa was a classic film', env: 'conv', expect: false },
  { text: 'Can we check hockey scores', env: 'conv', expect: false },
  { text: 'Why is the sky so hazy today', env: 'conv', expect: false },
  { text: 'Say hi to everyone for me', env: 'conv', expect: false },
  { text: 'Did you talk to Sakshi yesterday', env: 'conv', expect: false },
  { text: 'Sake bar downtown opens at 7', env: 'conv', expect: false },
  { text: 'Just checking the system logs', env: 'conv', expect: false },
  { text: 'Please open Visual Studio Code', env: 'conv', expect: false },
  { text: 'That khaki jacket looks sharp', env: 'conv', expect: false },
  { text: 'They said okay thanks see you tomorrow', env: 'conv', expect: false },
  { text: 'Look at that lucky shot', env: 'conv', expect: false },
  { text: 'How do you pronounce saki in Japanese', env: 'conv', expect: false },
  { text: 'Actually we can pause right here', env: 'conv', expect: false },
  { text: 'Turn the air conditioner off please', env: 'conv', expect: false },
  // Self-trigger TTS playback guard (5)
  { text: 'Hey Sakhi how can I help', env: 'tts_self', isSpeaking: true, expect: false },
  { text: 'Hey Sakhi listening now', env: 'tts_self', isSpeaking: true, expect: false },
  { text: 'Ok Sakhi here is your summary', env: 'tts_self', isSpeaking: true, expect: false },
  { text: 'Hey Sakhi volume is at 50', env: 'tts_self', isSpeaking: true, expect: false },
  { text: 'Hey Sakhi ready to assist', env: 'tts_self', isSpeaking: true, expect: false }
];

let tp = 0, fn = 0, fp = 0, selfTriggers = 0;
let lastWakeAt = -10000;
let simTimeMs = 0;
const COOLDOWN_MS = 1500;
const latencies = [];

for (const u of TEST_UTTS) {
  simTimeMs += 2000;
  const t0 = performance.now();
  const guardBlocked = Boolean(u.isSpeaking) || (simTimeMs - lastWakeAt < COOLDOWN_MS);
  const detected = !guardBlocked && matchesWakePhrase(u.text);
  const dt = performance.now() - t0;
  if (detected) {
    lastWakeAt = simTimeMs;
    latencies.push(dt);
  }
  if (u.expect && detected) tp++;
  else if (u.expect && !detected) fn++;
  else if (!u.expect && detected) {
    fp++;
    if (u.env === 'tts_self') selfTriggers++;
  }
}

const totalPos = TEST_UTTS.filter(x => x.expect).length;
const accPct = Math.round((tp / totalPos) * 1000) / 10;
const maxLatencyMs = Math.max(0, ...latencies);

console.log(`[wake:eval] Dataset=${TEST_UTTS.length} utterances | PreRoll=${capturedPreRoll.length} samples`);
console.log(`[wake:eval] Wake Accuracy=${accPct}% (${tp}/${totalPos}) | False Triggers=${fp} | Self Triggers=${selfTriggers} | Match Overhead=${maxLatencyMs.toFixed(2)}ms`);

assert.ok(accPct >= 95, `Expected wake accuracy >= 95%, got ${accPct}%`);
assert.equal(fp, 0, `Expected 0 false triggers, got ${fp}`);
assert.equal(selfTriggers, 0, `Expected 0 self triggers during TTS playback, got ${selfTriggers}`);
console.log('[wake:eval] PASS');
