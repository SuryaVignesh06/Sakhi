import fs from 'node:fs';
import path from 'node:path';
import { cosine, MATCH_THRESHOLD, speakerEmbedding, UNSURE_THRESHOLD, voiceStatus } from './voice.js';

/**
 * Evaluates owner-voice matching on real recordings.
 *
 *   node --import tsx src/trust/voiceEval.ts <folder> [--json out.json]
 *
 * The folder holds recordings made by people who agreed to it — nothing here
 * records, uploads or keeps anything, and the audio never leaves this
 * machine. 16 kHz mono 16-bit WAV, the format the app itself captures:
 *
 *   owner/enroll/*.wav      3 or more clips of the owner (as at enrollment)
 *   owner/test/*.wav        other clips of the owner: different days, rooms,
 *                           microphones, a cold, background noise
 *   others/<name>/*.wav     other people — include similar-sounding voices
 *   replay/*.wav            the owner played back through a speaker (optional)
 *   synthetic/*.wav         cloned or text-to-speech owner voice (optional)
 *
 * It reports counts first and rates only where the counts can carry them: a
 * false-accept "rate" from eleven clips is noise, so below 30 trials per
 * class it prints the counts and says so. Replay and synthetic clips are
 * reported separately and are EXPECTED to match — this model has no
 * anti-spoofing, and the report says that rather than implying otherwise.
 */

function readWav(file: string): Float32Array {
  const b = fs.readFileSync(file);
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not a WAV file');
  let at = 12, rate = 0, channels = 0, bits = 0, data: Buffer | null = null;
  while (at + 8 <= b.length) {
    const id = b.toString('ascii', at, at + 4), size = b.readUInt32LE(at + 4);
    if (id === 'fmt ') { channels = b.readUInt16LE(at + 10); rate = b.readUInt32LE(at + 12); bits = b.readUInt16LE(at + 22); }
    if (id === 'data') data = b.subarray(at + 8, Math.min(b.length, at + 8 + size));
    at += 8 + size + (size % 2);
  }
  if (!data || rate !== 16000 || channels !== 1 || bits !== 16) throw new Error(`needs 16 kHz mono 16-bit (found ${rate} Hz, ${channels} ch, ${bits}-bit)`);
  const out = new Float32Array(data.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = data.readInt16LE(i * 2) / 32768;
  return out;
}

const wavs = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.wav$/i.test(f)).map((f) => path.join(dir, f)) : []);

async function scores(files: string[], profile: Float32Array, skipped: string[]): Promise<number[]> {
  const out: number[] = [];
  for (const f of files) {
    try { out.push(cosine(await speakerEmbedding(readWav(f)), profile)); }
    catch (e) { skipped.push(`${path.basename(f)}: ${(e as Error).message}`); }
  }
  return out;
}

const MIN_FOR_RATE = 30;
const rate = (hits: number, n: number) => (n >= MIN_FOR_RATE ? `${((100 * hits) / n).toFixed(1)}%` : `too few trials to state a rate (${n} < ${MIN_FOR_RATE})`);

export async function evaluate(root: string) {
  const status = voiceStatus();
  if (!status.available) throw new Error(`Voice matching is not available: ${status.unavailableReason}`);
  const skipped: string[] = [];
  const enroll = wavs(path.join(root, 'owner', 'enroll'));
  if (enroll.length < 3) throw new Error('owner/enroll needs at least 3 clips.');

  const vectors: Float32Array[] = [];
  for (const f of enroll) vectors.push(await speakerEmbedding(readWav(f)));
  const profile = new Float32Array(vectors[0].length);
  for (const v of vectors) { let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1; v.forEach((x, i) => { profile[i] += x / n / vectors.length; }); }

  const genuine = await scores(wavs(path.join(root, 'owner', 'test')), profile, skipped);
  const others: Record<string, number[]> = {};
  const othersDir = path.join(root, 'others');
  for (const name of fs.existsSync(othersDir) ? fs.readdirSync(othersDir) : []) others[name] = await scores(wavs(path.join(othersDir, name)), profile, skipped);
  const impostor = Object.values(others).flat();
  const replay = await scores(wavs(path.join(root, 'replay')), profile, skipped);
  const synthetic = await scores(wavs(path.join(root, 'synthetic')), profile, skipped);

  const at = (t: number) => ({
    threshold: t,
    falseRejects: genuine.filter((s) => s < t).length, genuineTrials: genuine.length,
    falseAccepts: impostor.filter((s) => s >= t).length, impostorTrials: impostor.length,
  });
  return {
    model: status.model, thresholds: { match: MATCH_THRESHOLD, unsure: UNSURE_THRESHOLD },
    speakers: { others: Object.keys(others).length }, clips: { enroll: enroll.length, ownerTest: genuine.length, others: impostor.length, replay: replay.length, synthetic: synthetic.length },
    atMatchThreshold: at(MATCH_THRESHOLD),
    sweep: [0.4, 0.45, 0.5, 0.55, 0.6, 0.62, 0.65, 0.7, 0.75].map(at),
    spoofing: { replayAccepted: replay.filter((s) => s >= MATCH_THRESHOLD).length, replayTrials: replay.length, syntheticAccepted: synthetic.filter((s) => s >= MATCH_THRESHOLD).length, syntheticTrials: synthetic.length },
    scores: { genuine, others, replay, synthetic },
    skipped,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  const root = process.argv[2];
  if (!root) { console.error('usage: node --import tsx src/trust/voiceEval.ts <folder> [--json out.json]'); process.exit(2); }
  evaluate(path.resolve(root)).then((r) => {
    const m = r.atMatchThreshold;
    console.log(`Model ${r.model} · match threshold ${r.thresholds.match}`);
    console.log(`Clips: ${r.clips.enroll} enrollment, ${r.clips.ownerTest} owner test, ${r.clips.others} from ${r.speakers.others} other speakers`);
    console.log(`Owner rejected: ${m.falseRejects} of ${m.genuineTrials} — false rejection: ${rate(m.falseRejects, m.genuineTrials)}`);
    console.log(`Other speakers accepted: ${m.falseAccepts} of ${m.impostorTrials} — false acceptance: ${rate(m.falseAccepts, m.impostorTrials)}`);
    if (r.spoofing.replayTrials || r.spoofing.syntheticTrials) {
      console.log(`Replayed owner audio accepted: ${r.spoofing.replayAccepted} of ${r.spoofing.replayTrials}; synthetic owner voice accepted: ${r.spoofing.syntheticAccepted} of ${r.spoofing.syntheticTrials}`);
      console.log('  (Acceptance here is expected: this model does not detect recordings or cloned voices. That is why a match never authorises a sensitive action.)');
    }
    for (const s of r.sweep) console.log(`  threshold ${s.threshold.toFixed(2)}: ${s.falseRejects}/${s.genuineTrials} owner rejected, ${s.falseAccepts}/${s.impostorTrials} others accepted`);
    if (r.skipped.length) console.log(`Skipped ${r.skipped.length}: ${r.skipped.slice(0, 5).join('; ')}`);
    const j = process.argv.indexOf('--json');
    if (j > 0 && process.argv[j + 1]) fs.writeFileSync(process.argv[j + 1], JSON.stringify(r, null, 2));
    process.exit(0);
  }).catch((e) => { console.error((e as Error).message); process.exit(1); });
}
