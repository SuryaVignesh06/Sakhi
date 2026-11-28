import type { Bounds } from './protocol.js';

export interface OcrWord extends Bounds { text: string }
export interface OcrLine { text: string; words: OcrWord[] }
const CONTROL_GLYPH = /^(?:O|o|○|●|☐|☑|□|✓|✔|[OCc]?\]|\[\])$/;
export interface PixelChoice { type: 'checkbox' | 'radiobutton'; label: string; context: string; checked: boolean; bounds: Bounds }

export interface PixelField { type: 'edit'; label: string; context: string; value: string; bounds: Bounds }

/** Find small closed outlines whose labels OCR omitted. Known text regions
 * are excluded, so letter outlines cannot turn into clickable controls. */
export function unlabeledOutlines(pixels: Uint8Array, width: number, height: number, channels: number, lines: OcrLine[]): Bounds[] {
  const colors = new Map<string, { color: number[]; count: number }>();
  const rgb = (x: number, y: number) => { const n = (y * width + x) * channels; return [pixels[n], pixels[n + 1], pixels[n + 2]]; };
  for (let y = 0; y < height; y += 20) for (let x = 0; x < width; x += 20) {
    const color = rgb(x, y), k = color.map(v => Math.round(v / 24)).join(',');
    const previous = colors.get(k); if (previous) previous.count++; else colors.set(k, { color, count: 1 });
  }
  const background = [...colors.values()].sort((a, b) => b.count - a.count)[0].color;
  const ink = (x: number, y: number) => rgb(x, y).some((v, c) => Math.abs(v - background[c]) > 40);
  const visited = new Uint8Array(width * height), found: Bounds[] = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const start = y * width + x; if (visited[start] || !ink(x, y)) continue;
    const queue = [start]; visited[start] = 1;
    let x1 = x, x2 = x, y1 = y, y2 = y;
    for (let head = 0; head < queue.length; head++) {
      const at = queue[head], cx = at % width, cy = Math.floor(at / width);
      x1 = Math.min(x1, cx); x2 = Math.max(x2, cx); y1 = Math.min(y1, cy); y2 = Math.max(y2, cy);
      for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]]) {
        const nx = cx + dx, ny = cy + dy, n = ny * width + nx;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height || visited[n] || !ink(nx, ny)) continue;
        visited[n] = 1; queue.push(n);
      }
    }
    const w = x2 - x1 + 1, h = y2 - y1 + 1;
    if (w < 14 || h < 14 || w > 60 || h > 60 || w / h < 0.85 || w / h > 1.15 || queue.length / (w * h) < 0.1
      || x1 === 0 || y1 === 0 || x2 === width - 1 || y2 === height - 1) continue;
    const cx = Math.round((x1 + x2) / 2), cy = Math.round((y1 + y2) / 2);
    if (!ink(cx, y1) || !ink(cx, y2) || !ink(x1, cy) || !ink(x2, cy)) continue;
    if (lines.flatMap(l => l.words).some(word => cx >= word.x && cx <= word.x + word.w && cy >= word.y && cy <= word.y + word.h
      && !CONTROL_GLYPH.test(word.text))) continue;
    found.push({ x: x1, y: y1, w, h });
  }
  return found.filter(a => !found.some(b => a !== b && a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h));
}

/** Standard outlined text boxes below their labels. Reject clipped outlines
 * and multiple candidates rather than guessing among neighboring fields. */
export function pixelFields(pixels: Uint8Array, width: number, height: number, channels: number, lines: OcrLine[]): PixelField[] {
  const fields: PixelField[] = [];
  const color = (x: number, y: number) => { const at = (y * width + x) * channels; return [pixels[at], pixels[at + 1], pixels[at + 2]]; };
  for (const line of lines) {
    if (!line.words.length || CONTROL_GLYPH.test(line.text.trim())) continue;
    // A previously detected field's value is not the label of the next box.
    if (fields.some(f => line.words.every(w => w.x + w.w / 2 >= f.bounds.x && w.x + w.w / 2 <= f.bounds.x + f.bounds.w
      && w.y + w.h / 2 >= f.bounds.y && w.y + w.h / 2 <= f.bounds.y + f.bounds.h))) continue;
    const x = Math.min(...line.words.map(w => w.x)), bottom = Math.max(...line.words.map(w => w.y + w.h));
    const left = Math.max(0, Math.floor(x - 24)), right = Math.min(width, Math.ceil(x + 720));
    const top = Math.max(0, Math.floor(bottom - 2)), end = Math.min(height, Math.ceil(bottom + 110));
    const rw = right - left, rh = end - top;
    const background = color(right - 1, top), ink = (px: number, py: number) => color(px, py).some((v, c) => Math.abs(v - background[c]) > 40);
    const visited = new Uint8Array(rw * rh), boxes: Bounds[] = [];
    for (let row = 0; row < rh; row++) for (let col = 0; col < rw; col++) {
      const start = row * rw + col;
      if (visited[start] || !ink(left + col, top + row)) continue;
      const queue = [start]; visited[start] = 1;
      let minX = col, maxX = col, minY = row, maxY = row;
      for (let head = 0; head < queue.length; head++) {
        const at = queue[head], cx = at % rw, cy = Math.floor(at / rw);
        minX = Math.min(minX, cx); maxX = Math.max(maxX, cx); minY = Math.min(minY, cy); maxY = Math.max(maxY, cy);
        for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]]) {
          const nx = cx + dx, ny = cy + dy, next = ny * rw + nx;
          if (nx < 0 || ny < 0 || nx >= rw || ny >= rh || visited[next] || !ink(left + nx, top + ny)) continue;
          visited[next] = 1; queue.push(next);
        }
      }
      const w = maxX - minX + 1, h = maxY - minY + 1;
      if (w < 80 || h < 18 || w / h < 2 || minX === 0 || maxX === rw - 1 || minY <= 1 || maxY === rh - 1
        || left + minX > x + 25 || queue.length / (w * h) > 0.3) continue;
      // A rectangle must have continuous top/bottom and both side strokes.
      let topInk = 0, bottomInk = 0, sideInk = 0;
      for (let n = minX + 5; n < maxX - 5; n++) { if (ink(left + n, top + minY)) topInk++; if (ink(left + n, top + maxY)) bottomInk++; }
      for (let n = minY + 4; n < maxY - 4; n++) { if (ink(left + minX, top + n)) sideInk++; if (ink(left + maxX, top + n)) sideInk++; }
      if (topInk < (w - 10) * 0.7 || bottomInk < (w - 10) * 0.7 || sideInk < (h - 8) * 1.4) continue;
      boxes.push({ x: left + minX, y: top + minY, w, h });
    }
    if (boxes.length !== 1) continue;
    const bounds = boxes[0];
    // Windows OCR may extend a glyph box a few pixels beyond the border.
    const inside = lines.flatMap(l => l.words).filter(w => w.x >= bounds.x - 4 && w.x + w.w <= bounds.x + bounds.w + 4
      && w.y >= bounds.y + 2 && w.y + w.h <= bounds.y + bounds.h - 2).sort((a, b) => a.y - b.y || a.x - b.x);
    // Centered button captions are not editable values. Unsupported styles
    // retain their native/vision path instead of receiving guessed typing.
    if (inside.length && Math.min(...inside.map(w => w.x)) - bounds.x > Math.max(24, bounds.w * 0.15)) continue;
    if (inside.length) {
      const leftText = Math.min(...inside.map(w => w.x)), rightText = Math.max(...inside.map(w => w.x + w.w));
      if (leftText - bounds.x > 6 && Math.abs((leftText + rightText) / 2 - (bounds.x + bounds.w / 2)) < Math.max(5, bounds.w * 0.05)) continue;
    }
    const value = inside.map(w => w.text).join(' ');
    fields.push({ type: 'edit', label: line.text, context: line.text, value, bounds });
  }
  return fields;
}

/** Detect closed standard choice outlines beside OCR option labels. Geometry
 * and state come from the pixels, never from an answer model's coordinates. */
export function pixelChoices(pixels: Uint8Array, width: number, height: number, channels: number, lines: OcrLine[]): PixelChoice[] {
  const candidates: (PixelChoice & { line: number })[] = [];
  const rgb = (x: number, y: number) => { const at = (Math.max(0, Math.min(height - 1, y)) * width + Math.max(0, Math.min(width - 1, x))) * channels; return [pixels[at], pixels[at + 1], pixels[at + 2]]; };
  for (let index = 0; index < lines.length; index++) {
    const words = lines[index].words.filter((w, n, all) => !(n === 0 && all.length > 1 && (CONTROL_GLYPH.test(w.text)
      // OCR calls an empty radio circle "0". Preserve real zero answers:
      // only discard a square glyph larger than the adjacent label text.
      || w.text === '0' && w.w / w.h >= 0.8 && w.w / w.h <= 1.2
        && w.h > Math.max(...all.slice(1).map(word => word.h)) * 1.25)))
      .map((w, n) => {
        const fused = n === 0 ? w.text.match(/^[Oo○●•]\s*([0-9]+)$/) : undefined;
        return fused ? { ...w, text: fused[1], x: w.x + w.w * 0.6, w: w.w * 0.4 } : w;
      });
    if (!words.length) continue;
    const label = words.map(w => w.text).join(' ').trim();
    const x = Math.min(...words.map(w => w.x)), y = Math.min(...words.map(w => w.y));
    const bottom = Math.max(...words.map(w => w.y + w.h)), h = bottom - y;
    if (h < 5 || x < 12) continue;
    const left = Math.max(0, Math.floor(x - Math.max(100, h * 5))), right = Math.min(width, Math.floor(x - 3));
    const top = Math.max(0, Math.floor(y - h)), end = Math.min(height, Math.ceil(bottom + h));
    const rw = right - left, rh = end - top;
    if (rw < 8 || rh < 8) continue;
    const samples = [rgb(left, top), rgb(right - 1, top), rgb(left, end - 1), rgb(right - 1, end - 1)];
    const groups = new Map<string, number[]>();
    for (const color of samples) { const k = color.map(v => Math.round(v / 24)).join(','); const group = groups.get(k) || []; group.push(samples.indexOf(color)); groups.set(k, group); }
    const largest = [...groups.values()].sort((a, b) => b.length - a.length)[0];
    const background = samples[largest[0]];
    const ink = (px: number, py: number) => rgb(px, py).some((v, c) => Math.abs(v - background[c]) > 40);
    const visited = new Uint8Array(rw * rh), outlines: Bounds[] = [];
    for (let row = 0; row < rh; row++) for (let col = 0; col < rw; col++) {
      const start = row * rw + col;
      if (visited[start] || !ink(left + col, top + row)) continue;
      const queue = [start]; visited[start] = 1;
      let minX = col, maxX = col, minY = row, maxY = row;
      for (let head = 0; head < queue.length; head++) {
        const at = queue[head], cx = at % rw, cy = Math.floor(at / rw);
        minX = Math.min(minX, cx); maxX = Math.max(maxX, cx); minY = Math.min(minY, cy); maxY = Math.max(maxY, cy);
        for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]]) {
          const nx = cx + dx, ny = cy + dy, next = ny * rw + nx;
          if (nx < 0 || ny < 0 || nx >= rw || ny >= rh || visited[next] || !ink(left + nx, top + ny)) continue;
          visited[next] = 1; queue.push(next);
        }
      }
      const w = maxX - minX + 1, bh = maxY - minY + 1;
      // Reject text strokes, partial/offscreen outlines, and filled glyphs.
      if (w < Math.max(10, h * 0.55) || bh < Math.max(10, h * 0.55) || w > Math.max(48, h * 2.5)
        || w / bh < 0.75 || w / bh > 1.3 || minX === 0 || maxX === rw - 1 || minY === 0 || maxY === rh - 1
        || Math.abs(top + minY + bh / 2 - (y + bottom) / 2) > Math.max(12, h)
        || queue.length / (w * bh) < 0.1) continue;
      outlines.push({ x: left + minX, y: top + minY, w, h: bh });
    }
    // A selected radio has an inner dot component. Keep its enclosing ring.
    const outer = outlines.filter(a => !outlines.some(b => a !== b && a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h));
    if (outer.length !== 1) continue;
    const b = outer[0], margin = Math.max(2, Math.round(Math.min(b.w, b.h) * 0.25));
    let innerInk = 0, innerPixels = 0, cornerInk = 0;
    for (let py = b.y + margin; py < b.y + b.h - margin; py++) for (let px = b.x + margin; px < b.x + b.w - margin; px++) { innerPixels++; if (ink(px, py)) innerInk++; }
    for (const [cx, cy] of [[b.x, b.y], [b.x + b.w - 3, b.y], [b.x, b.y + b.h - 3], [b.x + b.w - 3, b.y + b.h - 3]])
      for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++) if (ink(cx + dx, cy + dy)) cornerInk++;
    candidates.push({ type: cornerInk > 5 ? 'checkbox' : 'radiobutton', label, context: '', checked: innerInk / innerPixels > 0.15, bounds: b, line: index });
  }
  const optionLines = new Set(candidates.map(c => c.line));
  for (const c of candidates) {
    const heading = lines.slice(0, c.line).map((line, index) => ({ line, index })).reverse().find(({ line, index }) =>
      !optionLines.has(index) && !CONTROL_GLYPH.test(line.text.trim())
      && line.words.some(w => w.y + w.h <= c.bounds.y && c.bounds.y - w.y - w.h < 250));
    const previous = candidates.filter(option => option.line < c.line).at(-1);
    const newHeading = heading && (!previous || heading.line.words.some(w => w.y > previous.bounds.y + previous.bounds.h));
    if (!newHeading && previous && Math.abs(previous.bounds.x - c.bounds.x) < 12
      && c.bounds.y - previous.bounds.y < Math.max(160, c.bounds.h * 5)) {
      c.context = previous.context;
    } else if (heading) {
      const paragraph = [heading.line];
      for (let index = heading.index - 1; index >= 0; index--) {
        const line = lines[index], first = paragraph[0];
        if (!line.words.length || optionLines.has(index)) break;
        const gap = Math.min(...first.words.map(w => w.y)) - Math.max(...line.words.map(w => w.y + w.h));
        if (gap < 0 || gap > Math.max(...first.words.map(w => w.h)) * 1.2
          || Math.abs(line.words[0].x - first.words[0].x) > 30) break;
        paragraph.unshift(line);
      }
      c.context = paragraph.map(line => line.text).join(' ');
    } else c.context = c.label;
  }
  return candidates.map(({ line: _line, ...c }) => c);
}
