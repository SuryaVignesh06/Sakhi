import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { pixelChoices, pixelFields, unlabeledOutlines, type OcrLine } from './pixelControls.js';
import { imageBoundsToScreen } from './coordinates.js';
import type { FormSnapshot, FormControl } from '../tools/screenTask.js';
const exec = promisify(execFile);

/** Local application-owned OCR and standard-choice geometry. No model,
 * network call or synthetic input. Unsupported widgets retain vision fallback. */
export async function applicationPerception(snapshot: FormSnapshot, signal: AbortSignal): Promise<{ controls: FormControl[]; text: string; lines?: OcrLine[] } | undefined> {
  const image = snapshot.image;
  if (process.platform !== 'win32' || !image?.data || !image.bounds || !image.width || !image.height) return undefined;
  const bytes = Buffer.from(image.data, 'base64');
  if (!(bytes[0] === 0x89 && bytes[1] === 0x50 || bytes[0] === 0xff && bytes[1] === 0xd8)) return undefined;
  const script = [new URL('../tools/formOcr.ps1', import.meta.url), new URL('../../src/tools/formOcr.ps1', import.meta.url)].map(url => fileURLToPath(url)).find(existsSync);
  if (!script) return undefined;
  let folder: string | undefined;
  try {
    signal.throwIfAborted();
    const decoded = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    if (decoded.info.width !== image.width || decoded.info.height !== image.height) return undefined;
    folder = await mkdtemp(join(tmpdir(), 'sakhi-form-ocr-'));
    const path = join(folder, 'frame.png'); await writeFile(path, await sharp(bytes).png().toBuffer());
    const ocr = async () => {
      const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, path],
        { signal, windowsHide: true, timeout: 12_000, maxBuffer: 2 * 1024 * 1024 });
      const result = JSON.parse(stdout.trim());
      return result.ok && Array.isArray(result.lines) ? result.lines as OcrLine[] : undefined;
    };
    let lines = await ocr(); if (!lines) return undefined;
    const detect = () => [...pixelChoices(decoded.data, image.width!, image.height!, decoded.info.channels, lines!),
      ...pixelFields(decoded.data, image.width!, image.height!, decoded.info.channels, lines!)];
    let observations = detect();
    const missing = unlabeledOutlines(decoded.data, image.width, image.height, decoded.info.channels, lines)
      .filter(b => !observations.some(c => b.x + b.w / 2 >= c.bounds.x && b.x + b.w / 2 <= c.bounds.x + c.bounds.w
        && b.y + b.h / 2 >= c.bounds.y && b.y + b.h / 2 <= c.bounds.y + c.bounds.h)).slice(0, 40);
    if (missing.length) {
      // Isolated digits are often omitted by OCR's page layout pass. Read
      // cropped labels beside actual detected outlines with a neutral OCR
      // prefix, then discard the prefix and map only original label pixels.
      const regions = missing.map(b => ({ left: Math.min(image.width! - 1, Math.ceil(b.x + b.w + 3)), top: Math.max(0, Math.floor(b.y - 12)),
        width: Math.min(210, image.width! - Math.ceil(b.x + b.w + 3)), height: Math.min(70, image.height! - Math.max(0, Math.floor(b.y - 12))) })).filter(r => r.width > 0);
      const composites: sharp.OverlayOptions[] = [];
      for (let i = 0; i < regions.length; i++) {
        const r = regions[i];
        composites.push({ input: await sharp(bytes).extract(r).png().toBuffer(), left: 130, top: i * 90 + 8 });
        composites.push({ input: Buffer.from('<svg width="120" height="70"><rect width="120" height="70" fill="white"/><text x="5" y="40" font-size="28" font-family="Arial" fill="black">Choice</text></svg>'), left: 0, top: i * 90 + 8 });
      }
      if (regions.length) {
        await writeFile(path, await sharp({ create: { width: 360, height: regions.length * 90, channels: 3, background: 'white' } }).composite(composites).png().toBuffer());
        const labels = await ocr();
        if (labels) for (const label of labels) {
          const words = label.words.filter(w => w.x >= 130).map(w => {
            const row = Math.floor(w.y / 90), r = regions[row];
            return r ? { ...w, x: w.x - 130 + r.left, y: w.y - row * 90 - 8 + r.top } : undefined;
          }).filter((w): w is NonNullable<typeof w> => !!w);
          if (words.length) lines.push({ text: words.map(w => w.text).join(' '), words });
        }
        lines.sort((a, b) => Math.min(...a.words.map(w => w.y)) - Math.min(...b.words.map(w => w.y)));
        observations = detect();
      }
    }
    const controls = observations.map(c => ({
      ...c, id: `pixel:${createHash('sha256').update(JSON.stringify([snapshot.window, c.type, c.label, c.context])).digest('hex').slice(0, 16)}`,
      source: 'vision' as const, visible: true, confidence: 1,
      password: /\b(?:password|passcode|pin|otp|captcha|mfa|verification code|security code|one[- ]time code)\b/i.test(c.label) || undefined,
      bounds: imageBoundsToScreen(c.bounds, { width: image.width!, height: image.height!, bounds: image.bounds! }),
    }));
    if (new Set(controls.map(c => c.id)).size !== controls.length) return { controls: [], text: lines.map(line => line.text).join('\n') };
    return { controls, text: lines.map(line => line.text).join('\n'), lines };
  } catch { signal.throwIfAborted(); return undefined; }
  finally { if (folder && dirname(folder) === tmpdir() && basename(folder).startsWith('sakhi-form-ocr-')) await rm(folder, { recursive: true, force: true }); }
}
