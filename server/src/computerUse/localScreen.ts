import { createHash } from 'node:crypto';
import { applicationPerception } from './applicationPerception.js';
import { imageBoundsToScreen } from './coordinates.js';
import type { FormControl, FormDriver, FormSnapshot } from '../tools/screenTask.js';

type Reader = typeof applicationPerception;

/** Screen interpretation belongs to the application, including for text-only
 * providers. OCR text targets are click locations, never inferred input fields. */
export function withLocalScreen(driver: FormDriver, readPixels: Reader = applicationPerception): FormDriver {
  let cached: { key: string; read: Awaited<ReturnType<Reader>> } | undefined;
  async function snapshot(signal: AbortSignal): Promise<FormSnapshot> {
    signal.throwIfAborted();
    const raw = await driver.snapshot(signal);
    if (!raw.image || raw.controls.some(c => c.password || c.type === 'password')) return raw;
    const key = createHash('sha256').update(raw.image.data).update(JSON.stringify([raw.window, raw.documentId, raw.image.bounds, raw.image.width, raw.image.height])).digest('hex');
    const read = cached?.key === key ? cached.read : await readPixels(raw, signal);
    signal.throwIfAborted();
    if (!read) return raw;
    cached = { key, read };
    const controls = [...raw.controls];
    const overlaps = (b: NonNullable<FormControl['bounds']>) => controls.some(c => c.bounds
      && b.x < c.bounds.x + c.bounds.w && b.x + b.w > c.bounds.x
      && b.y < c.bounds.y + c.bounds.h && b.y + b.h > c.bounds.y);
    for (const c of read.controls) if (c.bounds && !overlaps(c.bounds)) controls.push(c);
    const image = raw.image;
    if (image.width && image.height && image.bounds) for (const line of [...(read.lines || [])].sort((a, b) => b.text.length - a.text.length).slice(0, 200)) {
      const words = line.words.filter(w => [w.x, w.y, w.w, w.h].every(Number.isFinite) && w.w > 0 && w.h > 0);
      if (!words.length || !line.text.trim()) continue;
      const x = Math.min(...words.map(w => w.x)), y = Math.min(...words.map(w => w.y));
      const w = Math.max(...words.map(w => w.x + w.w)) - x, h = Math.max(...words.map(w => w.y + w.h)) - y;
      if (x < 0 || y < 0 || x + w > image.width || y + h > image.height) continue;
      const bounds = imageBoundsToScreen({ x, y, w, h }, { width: image.width, height: image.height, bounds: image.bounds });
      if (overlaps(bounds)) continue;
      const id = 'ocr:' + createHash('sha256').update(JSON.stringify([raw.window, raw.documentId, line.text, x, y, w, h])).digest('hex').slice(0, 20);
      controls.push({ id, type: 'ocr-text', label: line.text, source: 'vision', bounds, visible: true,
        context: 'Visible text location; click only. Interactivity is not established by OCR.' });
    }
    return { ...raw, controls, allControls: [...(raw.allControls || raw.controls), ...controls.slice(raw.controls.length)],
      text: [raw.text, read.text].filter(Boolean).join('\n') };
  }
  return { snapshot, async act(action, before, signal, allowSubmit) {
    const target = before.controls.find(c => c.id === action.id);
    if (target?.source !== 'vision') return driver.act(action, before, signal, allowSubmit);
    const fresh = await snapshot(signal);
    const current = fresh.controls.find(c => c.id === action.id);
    if (['window', 'url', 'documentId'].some(k => before[k as keyof FormSnapshot] !== fresh[k as keyof FormSnapshot])
      || !current?.bounds || !target.bounds || current.label !== target.label || current.type !== target.type
      || current.disabled || current.password || current.readOnly
      || (['x', 'y', 'w', 'h'] as const).some(k => Math.abs(current.bounds![k] - target.bounds![k]) > 3))
      return { ok: false, error: 'stale_control: the screen target changed before input.' };
    if (current.type === 'ocr-text' && action.action !== 'click') return { ok: false, error: 'OCR text is not an editable control.' };
    const result = await driver.act(action, fresh, signal, allowSubmit);
    signal.throwIfAborted();
    if (result.ok === false) return result;
    // Always read actual post-input state; never trust a requested value as evidence.
    return { ...result, snapshotAfter: await snapshot(signal) };
  } };
}
