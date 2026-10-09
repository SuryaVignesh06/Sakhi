import { providers, type ProviderId } from '../providers/manager.js';

/**
 * Images from ANY model — even a small local one with no image output.
 *
 * The model is asked to reason like a painter first — where each thing sits
 * on the canvas, its shape, its colour, what is in front of what, where the
 * light comes from — and then to write the picture down in a form code can
 * paint exactly:
 *
 *   vector  an SVG: shapes, paths, gradients, blur for soft light.
 *   pixel   a pixel-art grid: a palette and N rows of N characters, one per
 *           pixel — literally "what each pixel should contain".
 *
 * This file turns that answer into a PNG. The model's plan is streamed back
 * as its reasoning, so the user sees how the picture was composed.
 */

export type DrawMode = 'vector' | 'pixel';

export interface DrawOptions {
  prompt: string;
  mode: DrawMode;
  width: number;
  height: number;
  provider?: ProviderId;
  model?: string;
  signal: AbortSignal;
  /** The model's plan as it streams, for display. */
  onThinking?: (text: string) => void;
  onProgress?: (pct: number, text: string) => void;
}

export interface Drawn { png: Buffer; engine: string; plan: string }

const PIXEL_N = 24;

function vectorPrompt(prompt: string, w: number, h: number): string {
  return [
    `You are an illustrator who paints with SVG code. Draw: "${prompt}".`,
    '',
    `Step 1 — PLAN (at most 14 short lines). The canvas is ${w}×${h} pixels. Name every element, and for each give:`,
    'its position as x/y pixel ranges, its shape, its colours as hex, and its layer (back to front).',
    'Say where the light comes from and where the shadows and highlights fall.',
    '',
    'Step 2 — the picture. Output ONE complete SVG in a ```svg code block:',
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"> … </svg>`,
    'Use rect, circle, ellipse, polygon, path (curves), linearGradient/radialGradient, opacity, transforms,',
    'and <filter><feGaussianBlur/></filter> for glow and soft shadows. Paint the whole background first.',
    'Aim for a rich, finished illustration: 30+ elements, layered depth, shading on every major object.',
    'No text unless the request asks for words. No <image>, no external links, no scripts.',
  ].join('\n');
}

function pixelPrompt(prompt: string): string {
  const n = PIXEL_N;
  return [
    `You are a pixel artist. Draw "${prompt}" as ${n}×${n} pixel art.`,
    '',
    'Step 1 — PLAN (at most 10 short lines): which rows and columns each object occupies, the outline colour,',
    'the palette, and where the light and shadow shades go.',
    '',
    'Step 2 — the pixels. Output JSON in a ```json code block:',
    '{"palette": {".": "#RRGGBB", "a": "#RRGGBB", "b": "#RRGGBB", …}, "rows": ["…", "…"]}',
    `"rows" is exactly ${n} strings of exactly ${n} characters. Each character is one pixel and must be a palette key.`,
    '"." is the background colour. Use 8–16 colours with darker and lighter shades for depth, and a dark outline.',
  ].join('\n');
}

/* ─── model call ─────────────────────────────────────────────────────── */

async function ask(opts: DrawOptions, prompt: string): Promise<{ text: string; engine: string }> {
  try {
    return await askOnce(opts, prompt);
  } catch (e) {
    /* One retry for a busy provider (HTTP 503/429) — common and brief. */
    if (opts.signal.aborted || !/\b(503|429|overloaded|high demand|rate)\b/i.test((e as Error).message)) throw e;
    await new Promise((r) => setTimeout(r, 2500));
    return await askOnce(opts, prompt);
  }
}

async function askOnce(opts: DrawOptions, prompt: string): Promise<{ text: string; engine: string }> {
  const { provider, model } = await providers
    .resolve({ provider: opts.provider, model: opts.model });
  const it = provider.stream({
    model,
    messages: [{ role: 'user', content: prompt }],
    temperature: 0.6,
    maxTokens: prompt.includes('pixel artist') ? 3_500 : 12_000,
    signal: opts.signal,
  });
  let text = '';
  let shownUpTo = 0;
  for (;;) {
    const { value, done } = await it.next();
    if (done) break;
    if (!value?.text) continue;
    text += value.text;
    /* Only the plan is "reasoning"; stop showing once the code starts. */
    const codeAt = text.search(/```(?:svg|json|xml)?\s*[<{]/i);
    const visibleEnd = codeAt >= 0 ? codeAt : text.length;
    if (visibleEnd > shownUpTo) {
      opts.onThinking?.(text.slice(shownUpTo, visibleEnd));
      shownUpTo = visibleEnd;
    }
    if (text.length % 1500 < value.text.length) opts.onProgress?.(40, 'Drawing…');
  }
  return { text, engine: `${provider.label} · ${model}` };
}

/* ─── vector ─────────────────────────────────────────────────────────── */

export function extractSvg(text: string): string | null {
  const fenced = text.match(/```(?:svg|xml|html)?\s*(<svg[\s\S]*?<\/svg>)\s*```/i);
  const raw = fenced?.[1] ?? text.match(/<svg[\s\S]*?<\/svg>/i)?.[0];
  if (raw) return raw;
  /* A long drawing cut off by the output limit: keep every element that was
     finished and close the document, rather than throwing the picture away. */
  const start = text.search(/<svg\b/i);
  if (start < 0) return null;
  let body = text.slice(start).replace(/```[\s\S]*$/, '');
  body = body.slice(0, body.lastIndexOf('>') + 1);
  /* Close whatever containers are still open, innermost first. */
  const stack: string[] = [];
  const tag = /<(\/)?(g|defs|linearGradient|radialGradient|filter|pattern|clipPath|mask|symbol|text)\b[^>]*?(\/)?>/gi;
  for (let m = tag.exec(body); m; m = tag.exec(body)) {
    if (m[3]) continue; // self-closing
    if (m[1]) { const i = stack.lastIndexOf(m[2]); if (i >= 0) stack.splice(i, 1); }
    else stack.push(m[2]);
  }
  return body + stack.reverse().map((t) => `</${t}>`).join('') + '</svg>';
}

/** Strips anything that could run code or reach the network. */
export function sanitizeSvg(svg: string, w: number, h: number): string {
  let s = svg
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<image\b[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*')/gi, '')
    .replace(/\s(?:xlink:)?href\s*=\s*("(?!#)[^"]*"|'(?!#)[^']*')/gi, '');
  /* Size the root to the canvas, keeping (or adding) a viewBox so the
     drawing scales rather than crops. */
  s = s.replace(/<svg\b([^>]*)>/i, (_m, attrs: string) => {
    let a = attrs.replace(/\s(width|height)\s*=\s*("[^"]*"|'[^']*')/gi, '');
    if (!/viewBox/i.test(a)) a += ` viewBox="0 0 ${w} ${h}"`;
    if (!/xmlns=/i.test(a)) a += ' xmlns="http://www.w3.org/2000/svg"';
    return `<svg${a} width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice">`;
  });
  return s;
}

/* ─── pixel ──────────────────────────────────────────────────────────── */

export interface PixelArt { palette: Record<string, string>; rows: string[] }

export function extractPixelArt(text: string): PixelArt | null {
  const fenced = text.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/i)?.[1];
  const candidates = [fenced, text.match(/\{[\s\S]*"rows"[\s\S]*\}/)?.[0]].filter(Boolean) as string[];
  for (const c of candidates) {
    try {
      const j = JSON.parse(c);
      if (j && typeof j.palette === 'object' && Array.isArray(j.rows) && j.rows.length) {
        const palette: Record<string, string> = {};
        for (const [k, v] of Object.entries(j.palette)) {
          if (k.length === 1 && typeof v === 'string' && /^#?[0-9a-f]{3,8}$/i.test(v.trim())) {
            palette[k] = v.trim().startsWith('#') ? v.trim() : `#${v.trim()}`;
          }
        }
        return { palette, rows: j.rows.map((r: unknown) => String(r ?? '')) };
      }
    } catch { /* try the next candidate */ }
  }
  return null;
}

/** A pixel grid as crisp SVG rects, one run of equal colour per rect. */
export function pixelArtToSvg(art: PixelArt, size: number): string {
  const n = Math.max(8, Math.min(64, art.rows.length));
  const cell = size / n;
  const bg = art.palette['.'] ?? '#101014';
  const rects: string[] = [`<rect width="${size}" height="${size}" fill="${bg}"/>`];
  for (let y = 0; y < n; y++) {
    const row = (art.rows[y] ?? '').padEnd(n, '.').slice(0, n);
    let x = 0;
    while (x < n) {
      const ch = row[x];
      let run = 1;
      while (x + run < n && row[x + run] === ch) run++;
      const fill = art.palette[ch];
      if (fill && ch !== '.') {
        rects.push(`<rect x="${(x * cell).toFixed(2)}" y="${(y * cell).toFixed(2)}" width="${(run * cell + 0.5).toFixed(2)}" height="${(cell + 0.5).toFixed(2)}" fill="${fill}"/>`);
      }
      x += run;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" shape-rendering="crispEdges">${rects.join('')}</svg>`;
}

/* ─── paint ──────────────────────────────────────────────────────────── */

async function rasterize(svg: string, w: number, h: number): Promise<Buffer> {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: w, height: h } });
    /* Nothing in a drawing may load anything. */
    await page.route('**/*', (r) => (r.request().url().startsWith('data:') ? r.continue() : r.abort()));
    await page.setContent(`<!doctype html><html><body style="margin:0;overflow:hidden;background:#fff">${svg}</body></html>`);
    return await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: w, height: h } });
  } finally {
    await browser.close();
  }
}

export async function drawImage(opts: DrawOptions): Promise<Drawn> {
  opts.onProgress?.(15, opts.mode === 'pixel' ? 'Planning the pixels…' : 'Planning the picture…');
  if (opts.mode === 'pixel') {
    const { text, engine } = await ask(opts, pixelPrompt(opts.prompt));
    const art = extractPixelArt(text);
    if (!art || !Object.keys(art.palette).length) throw new Error('The model did not return a pixel grid.');
    opts.onProgress?.(80, 'Painting the pixels…');
    const size = 1024;
    const png = await rasterize(pixelArtToSvg(art, size), size, size);
    return { png, engine, plan: planOf(text) };
  }
  const { text, engine } = await ask(opts, vectorPrompt(opts.prompt, opts.width, opts.height));
  const raw = extractSvg(text);
  if (!raw) throw new Error('The model did not return a drawing.');
  opts.onProgress?.(80, 'Painting…');
  const png = await rasterize(sanitizeSvg(raw, opts.width, opts.height), opts.width, opts.height);
  return { png, engine, plan: planOf(text) };
}

function planOf(text: string): string {
  const cut = text.search(/```/);
  return (cut >= 0 ? text.slice(0, cut) : text).trim().slice(0, 2000);
}
