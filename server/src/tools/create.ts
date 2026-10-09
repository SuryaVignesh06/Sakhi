import { mkdir, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ToolContext } from './registry.js';
import { FILES_ROOT } from './files.js';
import { getKey } from '../security/keystore.js';
import { currentSelection } from '../providers/selection.js';
import { blocksToHtml, htmlDocument, parseBlocks, parseInline, type Block } from './markdown.js';
import { chartFromTable, chartSvg, parseChart, PALETTE, type ChartSpec } from './charts.js';

/**
 * Making things: images and files in real formats.
 *
 * Everything lands in ~/Sakhi/Generated, is served back to the UI at
 * /api/artifacts/<relative path>, and is reported with an `artifact` object
 * in the tool result. The registry turns that object into an
 * `artifact.created` event, so the chat shows a card for the file whether or
 * not the model remembers to mention it.
 *
 * New files only, never an overwrite (a counter is appended to a taken name),
 * and only inside the Generated folder — which is why neither tool needs a
 * consent prompt.
 */

export const GENERATED_ROOT = path.join(FILES_ROOT, 'Generated');

export interface Artifact {
  kind: 'image' | 'file';
  name: string;
  /** Relative to GENERATED_ROOT, forward slashes. */
  rel: string;
  /** Served by the backend at this path. */
  url: string;
  path: string;
  mime: string;
  size: number;
  format: string;
  prompt?: string;
  provider?: string;
}

const MIME: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  md: 'text/markdown', txt: 'text/plain', html: 'text/html', csv: 'text/csv', json: 'application/json',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml',
};

function slug(s: string, max = 60): string {
  return s.toLowerCase().replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max) || 'untitled';
}

/** A free name in `dir`: `report.pdf`, then `report-2.pdf`, … */
async function freeName(dir: string, base: string, ext: string): Promise<string> {
  for (let n = 1; n < 500; n++) {
    const name = n === 1 ? `${base}.${ext}` : `${base}-${n}.${ext}`;
    try { await stat(path.join(dir, name)); } catch { return name; }
  }
  return `${base}-${Date.now()}.${ext}`;
}

export async function save(sub: string, base: string, ext: string, data: Buffer | string, kind: Artifact['kind'], extra: Partial<Artifact> = {}): Promise<Artifact> {
  const dir = path.join(GENERATED_ROOT, sub);
  await mkdir(dir, { recursive: true });
  const name = await freeName(dir, base, ext);
  const full = path.join(dir, name);
  await writeFile(full, data);
  const rel = path.posix.join(sub.replace(/\\/g, '/'), name);
  const size = typeof data === 'string' ? Buffer.byteLength(data) : data.length;
  return { kind, name, rel, url: `/api/artifacts/${rel.split('/').map(encodeURIComponent).join('/')}`, path: full, mime: MIME[ext] ?? 'application/octet-stream', size, format: ext, ...extra };
}

import { drawImage } from './drawImage.js';

/* ═══ IMAGES ════════════════════════════════════════════════════════════ */

export interface ImageArgs {
  prompt: string;
  aspect?: 'square' | 'portrait' | 'landscape' | 'wide';
  style?: string;
  /** Force a backend; normally the best configured one is used.
   *  'draw' / 'pixel' are painted by the chat model itself (drawImage.ts). */
  provider?: 'openai' | 'gemini' | 'free' | 'draw' | 'pixel';
}

const DIMS = {
  square: { w: 1024, h: 1024, openai: '1024x1024' },
  portrait: { w: 896, h: 1344, openai: '1024x1536' },
  landscape: { w: 1344, h: 896, openai: '1536x1024' },
  wide: { w: 1536, h: 864, openai: '1536x1024' },
} as const;

async function viaOpenAI(prompt: string, size: string, signal: AbortSignal): Promise<Buffer | null> {
  const key = getKey('openai');
  if (!key) return null;
  const r = await fetch('https://api.openai.com/v1/images/generations', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-image-1', prompt, size, n: 1 }),
    signal,
  });
  if (!r.ok) throw new Error(`OpenAI images: ${r.status} ${(await r.text()).slice(0, 200)}`);
  const j: any = await r.json();
  const b64 = j.data?.[0]?.b64_json;
  if (b64) return Buffer.from(b64, 'base64');
  const url = j.data?.[0]?.url;
  return url ? Buffer.from(await (await fetch(url, { signal })).arrayBuffer()) : null;
}

async function viaGemini(prompt: string, aspect: string, signal: AbortSignal): Promise<Buffer | null> {
  const key = getKey('gemini');
  if (!key) return null;
  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `${prompt}\n\nAspect: ${aspect}.` }] }],
        generationConfig: { responseModalities: ['IMAGE', 'TEXT'] },
      }),
      signal,
    }
  );
  if (!r.ok) throw new Error(`Gemini image: ${r.status} ${(await r.text()).slice(0, 200)}`);
  const j: any = await r.json();
  for (const part of j.candidates?.[0]?.content?.parts ?? []) {
    const data = part.inlineData?.data ?? part.inline_data?.data;
    if (data) return Buffer.from(data, 'base64');
  }
  return null;
}

/** Keyless, so image generation works on a fresh install with a local model. */
async function viaFree(prompt: string, w: number, h: number, signal: AbortSignal): Promise<Buffer | null> {
  const seed = Math.floor(Math.random() * 1e9);
  const r = await fetch(
    `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=${w}&height=${h}&nologo=true&enhance=true&seed=${seed}&model=flux`,
    { signal }
  );
  if (!r.ok || !/image\//.test(r.headers.get('content-type') ?? '')) throw new Error(`Image service returned ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

function sniffExt(b: Buffer): string {
  if (b[0] === 0x89 && b[1] === 0x50) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpg';
  if (b.slice(0, 4).toString() === 'RIFF') return 'webp';
  return 'png';
}

export async function runImage(args: ImageArgs, ctx: ToolContext): Promise<string> {
  const prompt = String(args.prompt ?? '').trim();
  if (!prompt) return JSON.stringify({ success: false, error: 'A "prompt" describing the image is required.' });

  const d = DIMS[args.aspect ?? 'square'] ?? DIMS.square;
  const full = args.style ? `${prompt}. Style: ${args.style}.` : prompt;
  const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(120_000)]);

  /* The model-drawn engine is the last resort of the automatic chain: it needs
     no image API and no internet when the chat model is local. */
  type Engine = 'openai' | 'gemini' | 'free' | 'draw' | 'pixel';
  const selectedModel = currentSelection();
  const order: Engine[] = selectedModel?.model
    ? [selectedModel.provider === 'openai' && selectedModel.model === 'gpt-image-1' ? 'openai'
      : selectedModel.provider === 'gemini' && selectedModel.model === 'gemini-2.5-flash-image' ? 'gemini'
      : args.provider === 'pixel' ? 'pixel' : 'draw']
    : args.provider === 'draw' || args.provider === 'pixel'
    ? [args.provider]
    : args.provider
      ? [args.provider, 'free', 'draw']
      : ['openai', 'gemini', 'free', 'draw'];

  const errors: string[] = [];
  for (const p of [...new Set(order)]) {
    try {
      ctx.progress(p === 'free' ? 30 : 20, `Generating with ${
        p === 'free' ? 'FLUX (free)' : p === 'openai' ? 'OpenAI gpt-image-1' : p === 'gemini' ? 'Gemini 2.5 Flash Image'
        : p === 'pixel' ? 'pixel art drawn by the chat model' : 'an illustration drawn by the chat model'
      }…`);
      const buf =
        p === 'openai' ? await viaOpenAI(full, d.openai, signal)
        : p === 'gemini' ? await viaGemini(full, args.aspect ?? 'square', signal)
        : p === 'free' ? await viaFree(full, d.w, d.h, signal)
        : (await drawImage({
            prompt: full, mode: p === 'pixel' ? 'pixel' : 'vector',
            width: Math.round(d.w * 0.75), height: Math.round(d.h * 0.75), signal,
            onProgress: (pct, t) => ctx.progress(pct, t),
          })).png;
      if (!buf || buf.length < 1000) continue;

      const art = await save('images', slug(prompt, 48), sniffExt(buf), buf, 'image', { prompt, provider: p });
      ctx.progress(100, 'Image ready.');
      return JSON.stringify({
        success: true,
        artifact: art,
        message: `Here's your image — saved as ${art.name}.`,
        instruction: 'The image is already shown to the user as a card. Describe it in one short sentence; do not paste the URL or markdown.',
      });
    } catch (e) {
      if (ctx.signal.aborted) throw e;
      errors.push((e as Error).message);
    }
  }
  return JSON.stringify({ success: false, error: `Image generation failed: ${errors.join(' | ') || 'no image backend answered'}` });
}

export const IMAGE_SCHEMA = {
  type: 'object',
  properties: {
    prompt: {
      type: 'string',
      description:
        'A vivid, specific description of the image: subject, setting, composition, lighting, colour, mood and medium ' +
        '(photo, 3D render, watercolour, flat illustration…). Expand a short request into a rich prompt.',
    },
    aspect: { type: 'string', enum: ['square', 'portrait', 'landscape', 'wide'], description: 'Frame shape. Default square.' },
    style: { type: 'string', description: 'Optional art style to apply.' },
    provider: {
      type: 'string',
      enum: ['openai', 'gemini', 'free', 'draw', 'pixel'],
      description: 'Normally omit. "draw" = an illustration painted by the chat model as vector code; "pixel" = pixel art painted by the chat model. Use these when the user asks for pixel art or for the model to draw it itself.',
    },
  },
  required: ['prompt'],
} as const;

/* ═══ FILES ═════════════════════════════════════════════════════════════ */

export interface CreateFileArgs {
  /** pdf, docx, xlsx, pptx, md, txt, html, csv, json — or any code extension. */
  format: string;
  filename?: string;
  title?: string;
  /** Markdown for documents and slides; raw text for code and data formats. */
  content?: string;
  /** For xlsx: one or more sheets of rows (first row = header). */
  sheets?: { name?: string; rows: (string | number | boolean | null)[][] }[];
}

const TEXT_FORMATS = new Set([
  'md', 'markdown', 'txt', 'csv', 'tsv', 'json', 'xml', 'yaml', 'yml', 'toml', 'ini', 'env', 'log', 'svg',
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cs', 'go', 'rs', 'rb', 'php',
  'swift', 'dart', 'scala', 'r', 'sql', 'sh', 'bash', 'ps1', 'bat', 'css', 'scss', 'less', 'vue', 'svelte', 'lua', 'pl', 'ipynb',
]);

function titleFrom(args: CreateFileArgs, blocks: Block[]): string {
  if (args.title) return args.title;
  const h = blocks.find((b) => b.kind === 'heading');
  if (h && h.kind === 'heading') return h.text.replace(/[*_`]/g, '');
  return args.filename?.replace(/\.[^.]+$/, '') ?? 'Document';
}

async function toPdf(title: string, md: string): Promise<Buffer> {
  const html = htmlDocument(title, blocksToHtml(parseBlocks(md)));
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    return await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: { top: '18mm', bottom: '18mm', left: '16mm', right: '16mm' },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: `<div style="width:100%;font:7.5px 'Segoe UI',Inter,sans-serif;color:#9a9aa6;padding:0 15mm;display:flex;justify-content:space-between"><span>${title.replace(/</g, '&lt;')}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
    });
  } finally {
    await browser.close();
  }
}

/** Charts as pictures, for the formats that cannot draw SVG (Word, Excel). One browser for all of them. */
async function chartPngs(specs: ChartSpec[]): Promise<Buffer[]> {
  if (!specs.length) return [];
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ deviceScaleFactor: 2, viewport: { width: 760, height: 420 } });
    const out: Buffer[] = [];
    for (const spec of specs) {
      await page.setContent(`<html><body style="margin:0;background:#fff">${chartSvg(spec)}</body></html>`);
      out.push(await page.locator('svg').screenshot({ omitBackground: false }));
    }
    return out;
  } finally {
    await browser.close();
  }
}

const chartBlocks = (blocks: Block[]) =>
  blocks.map((b) => (b.kind === 'code' && b.lang.toLowerCase() === 'chart' ? parseChart(b.text) : null));

/* The house style shared by Word and slides. */
const INDIGO = '4F46E5';
const INK = '16161D';
const BAND = 'F7F7FC';
const HEAD_FILL = 'EEF0FF';

async function toDocx(title: string, md: string): Promise<Buffer> {
  const docx = await import('docx');
  const {
    Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType, ExternalHyperlink,
    ShadingType, AlignmentType, ImageRun, Footer, PageNumber, BorderStyle,
  } = docx;

  const runs = (text: string, base: Record<string, unknown> = {}) =>
    parseInline(text).map((p) =>
      p.link
        ? new ExternalHyperlink({ link: p.link, children: [new TextRun({ text: p.text, style: 'Hyperlink', ...base })] })
        : new TextRun({ text: p.text, bold: p.bold, italics: p.italic, font: p.code ? 'Consolas' : undefined, shading: p.code ? { type: ShadingType.CLEAR, fill: 'F2F2F7', color: 'auto' } : undefined, ...base })
    );

  const blocks = parseBlocks(md);
  const specs = chartBlocks(blocks);
  const pngs = await chartPngs(specs.filter((s): s is ChartSpec => Boolean(s))).catch(() => [] as Buffer[]);
  let pngAt = 0;

  /* The first "# " heading is the title, set large on the first page with
     the date under it, rather than repeated as a heading. */
  const firstH1 = blocks.findIndex((b) => b.kind === 'heading' && b.level === 1);
  const docTitle = firstH1 >= 0 ? (blocks[firstH1] as Extract<Block, { kind: 'heading' }>).text.replace(/[*_`]/g, '') : title;
  const date = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const children: any[] = [
    new Paragraph({ children: [new TextRun({ text: 'SAKHI', bold: true, color: INDIGO, size: 18, characterSpacing: 60 }), new TextRun({ text: `   ·   ${date}`, color: '6B6B78', size: 18 })], spacing: { after: 200 } }),
    new Paragraph({ children: [new TextRun({ text: docTitle, bold: true, size: 52, color: INK })], spacing: { after: 160 } }),
    new Paragraph({ text: '', border: { bottom: { color: INDIGO, space: 1, style: BorderStyle.SINGLE, size: 18 } }, spacing: { after: 280 } }),
  ];

  let section = 0;
  blocks.forEach((b, bi) => {
    if (bi === firstH1) return;
    switch (b.kind) {
      case 'heading':
        if (b.level <= 2) {
          section += 1;
          children.push(new Paragraph({
            heading: HeadingLevel.HEADING_1,
            children: [new TextRun({ text: `${String(section).padStart(2, '0')}  `, color: INDIGO, bold: true }), ...runs(b.text, { color: INK, bold: true })],
            spacing: { before: 320, after: 120 },
            border: { bottom: { color: 'E6E6EE', space: 4, style: BorderStyle.SINGLE, size: 6 } },
          }));
        } else {
          children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: runs(b.text, { color: INDIGO, bold: true }), spacing: { before: 220, after: 80 } }));
        }
        break;
      case 'paragraph':
        children.push(new Paragraph({ children: runs(b.text), spacing: { after: 140, line: 300 } }));
        break;
      case 'list':
        b.items.forEach((it) =>
          children.push(new Paragraph({ children: runs(it), ...(b.ordered ? { numbering: { reference: 'num', level: 0 } } : { bullet: { level: 0 } }), spacing: { after: 70 } }))
        );
        break;
      case 'code': {
        const spec = specs[bi];
        if (spec) {
          const png = pngs[pngAt++];
          if (png) {
            children.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new ImageRun({ type: 'png', data: png, transformation: { width: 600, height: 317 } })], spacing: { before: 120, after: 160 } }));
            break;
          }
        }
        b.text.split('\n').forEach((l) =>
          children.push(new Paragraph({ children: [new TextRun({ text: l || ' ', font: 'Consolas', size: 18, color: 'E6E6F0' })], shading: { type: ShadingType.CLEAR, fill: '0F1020', color: 'auto' } }))
        );
        children.push(new Paragraph({ text: '' }));
        break;
      }
      case 'quote':
        children.push(new Paragraph({
          children: runs(b.text, { color: '312E81' }),
          shading: { type: ShadingType.CLEAR, fill: 'EEF2FF', color: 'auto' },
          border: { left: { color: INDIGO, space: 8, style: BorderStyle.SINGLE, size: 24 } },
          indent: { left: 200 },
          spacing: { before: 120, after: 160 },
        }));
        break;
      case 'rule':
        children.push(new Paragraph({ text: '', border: { bottom: { color: 'E6E6EE', space: 1, style: BorderStyle.SINGLE, size: 6 } } }));
        break;
      case 'image':
        children.push(new Paragraph({ children: [new TextRun({ text: `[Image: ${b.alt || b.src}]`, italics: true, color: '888888' })] }));
        break;
      case 'table': {
        const cols = Math.max(b.head.length, ...b.rows.map((r) => r.length));
        const numeric = (c: string) => /^[-+]?\s?[₹$€£]?\s?[\d,]+(\.\d+)?\s?%?$/.test(c.trim());
        const row = (cells: string[], header: boolean, ri: number) =>
          new TableRow({
            tableHeader: header,
            children: Array.from({ length: cols }, (_, i) =>
              new TableCell({
                children: [new Paragraph({
                  alignment: !header && numeric(cells[i] ?? '') ? AlignmentType.RIGHT : AlignmentType.LEFT,
                  children: runs(cells[i] ?? '', header ? { bold: true, color: '312E81', size: 18 } : { size: 20 }),
                })],
                shading: header ? { type: ShadingType.CLEAR, fill: HEAD_FILL, color: 'auto' } : ri % 2 ? { type: ShadingType.CLEAR, fill: BAND, color: 'auto' } : undefined,
                margins: { top: 80, bottom: 80, left: 120, right: 120 },
              })
            ),
          });
        const edge = { style: BorderStyle.SINGLE, size: 4, color: 'E6E6EE' };
        children.push(new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          borders: { top: edge, bottom: edge, left: edge, right: edge, insideHorizontal: edge, insideVertical: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' } },
          rows: [row(b.head, true, 0), ...b.rows.map((r, i) => row(r, false, i))],
        }));
        children.push(new Paragraph({ text: '' }));
        break;
      }
    }
  });

  const doc = new Document({
    creator: 'Sakhi',
    title: docTitle,
    styles: {
      default: { document: { run: { font: 'Segoe UI', size: 21, color: '2C2C35' } } },
      paragraphStyles: [
        { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', run: { size: 30, bold: true, color: INK } },
        { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', run: { size: 24, bold: true, color: INDIGO } },
      ],
    },
    numbering: {
      config: [{ reference: 'num', levels: [{ level: 0, format: 'decimal' as any, text: '%1.', alignment: AlignmentType.START, style: { paragraph: { indent: { left: 720, hanging: 360 } }, run: { color: INDIGO, bold: true } } }] }],
    },
    sections: [{
      properties: { page: { margin: { top: 1000, bottom: 1000, left: 1100, right: 1100 } } },
      footers: {
        default: new Footer({
          children: [new Paragraph({
            alignment: AlignmentType.RIGHT,
            children: [
              new TextRun({ text: `${docTitle}   ·   `, color: '9A9AA6', size: 16 }),
              new TextRun({ children: ['Page ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES], color: '9A9AA6', size: 16 }),
            ],
          })],
        }),
      },
      children,
    }],
  });
  return Buffer.from(await Packer.toBuffer(doc));
}

function tablesFromMarkdown(md: string): { name: string; rows: string[][] }[] {
  const tables = parseBlocks(md).filter((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table');
  return tables.map((t, i) => ({ name: `Sheet${i + 1}`, rows: [t.head, ...t.rows] }));
}

function rowsFromCsv(text: string): string[][] {
  const delim = text.split('\n')[0].includes('\t') ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur.replace(/\r$/, '')); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

/**
 * A spreadsheet that looks made: a title row, a coloured header, banded
 * rows, thin rules, numbers formatted as numbers (thousands, percentages,
 * currency kept), a Total row summing each number column, frozen headers
 * and filters — and, when the data is numbers by category, a chart of it
 * beside the table.
 */
async function toXlsx(title: string, args: CreateFileArgs): Promise<Buffer> {
  const ExcelJS: any = (await import('exceljs')).default ?? (await import('exceljs'));
  let sheets: { name?: string; rows: any[][] }[] = args.sheets?.length ? args.sheets : [];
  if (!sheets.length && args.content) {
    sheets = tablesFromMarkdown(args.content);
    if (!sheets.length) sheets = [{ name: 'Sheet1', rows: rowsFromCsv(args.content) }];
  }
  if (!sheets.length) sheets = [{ name: 'Sheet1', rows: [[title]] }];

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Sakhi';
  wb.title = title;
  const used = new Set<string>();
  const thin = { style: 'thin', color: { argb: 'FFE6E6EE' } };

  for (const [i, s] of sheets.entries()) {
    let name = String(s.name || `Sheet${i + 1}`).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || `Sheet${i + 1}`;
    while (used.has(name)) name = `${name.slice(0, 28)} ${i + 1}`;
    used.add(name);
    const rows = s.rows.filter((r) => Array.isArray(r));
    const width = Math.max(1, ...rows.map((r) => r.length));
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 2, showGridLines: false }] });

    /* Row 1: the title, across the table. */
    ws.addRow([sheets.length > 1 ? `${title} — ${name}` : title]);
    ws.mergeCells(1, 1, 1, width);
    const t = ws.getRow(1);
    t.height = 30;
    t.getCell(1).font = { bold: true, size: 15, color: { argb: 'FF16161D' } };
    t.getCell(1).alignment = { vertical: 'middle' };

    const formats: (string | null)[] = Array(width).fill(null);
    rows.forEach((r, ri) => {
      ws.addRow(r.map((v, ci) => {
        if (ri === 0 || typeof v !== 'string') return v;
        const tv = v.trim();
        if (/^=/.test(tv)) return { formula: tv.slice(1) };
        const n = tv.replace(/[,₹$€£\s]/g, '');
        if (!(/^-?\d+(\.\d+)?%?$/.test(n) && tv.length < 20)) return v;
        if (n.endsWith('%')) { formats[ci] = '0.0%'; return Number(n.slice(0, -1)) / 100; }
        const cur = tv.match(/[₹$€£]/)?.[0];
        formats[ci] ??= cur ? `"${cur}"#,##0.00` : /\./.test(n) ? '#,##0.00' : '#,##0';
        return Number(n);
      }));
    });

    const header = ws.getRow(2);
    header.height = 24;
    header.eachCell((c: any) => {
      c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F46E5' } };
      c.alignment = { vertical: 'middle', horizontal: 'left' };
    });

    const last = rows.length + 1;
    for (let r = 3; r <= last; r++) {
      const row = ws.getRow(r);
      for (let c = 1; c <= width; c++) {
        const cell = row.getCell(c);
        if (formats[c - 1]) { cell.numFmt = formats[c - 1]; cell.alignment = { horizontal: 'right' }; }
        cell.border = { bottom: thin };
        if (r % 2 === 0) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF7F7FC' } };
      }
    }

    /* A Total row for the number columns (not percentages). */
    const sumCols = formats.map((f, ci) => (f && !f.includes('%') && ci > 0 ? ci : -1)).filter((ci) => ci >= 0);
    if (rows.length > 2 && sumCols.length) {
      const total = ws.addRow(Array.from({ length: width }, (_, ci) =>
        ci === 0 ? 'Total' : sumCols.includes(ci) ? { formula: `SUM(${ws.getColumn(ci + 1).letter}3:${ws.getColumn(ci + 1).letter}${last})` } : null));
      total.font = { bold: true, color: { argb: 'FF16161D' } };
      total.eachCell({ includeEmpty: true }, (c: any, cn: number) => {
        c.border = { top: { style: 'medium', color: { argb: 'FF4F46E5' } } };
        if (formats[cn - 1]) { c.numFmt = formats[cn - 1]; c.alignment = { horizontal: 'right' }; }
      });
    }

    ws.columns.forEach((col: any, ci: number) => {
      let max = 10;
      rows.forEach((r) => { max = Math.max(max, String(r[ci] ?? '').length + 3); });
      col.width = Math.min(48, max);
    });
    if (rows.length > 1) ws.autoFilter = { from: { row: 2, column: 1 }, to: { row: 2, column: width } };

    /* Numbers by category: a chart beside the table. */
    const spec = rows.length > 2 ? chartFromTable(rows[0].map(String), rows.slice(1).map((r) => r.map((v) => String(v ?? ''))), name) : null;
    if (spec) {
      const [png] = await chartPngs([spec]).catch(() => [] as Buffer[]);
      if (png) {
        const id = wb.addImage({ buffer: png, extension: 'png' });
        ws.addImage(id, { tl: { col: width + 1, row: 1 }, ext: { width: 620, height: 327 } });
      }
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/**
 * Slides with a designed theme: a dark cover with the gradient accent, clean
 * content slides with numbered section tags, tables styled like the
 * documents, and charts as PowerPoint's own (editable) charts — from a
 * chart block, or from a table of numbers.
 */
async function toPptx(title: string, md: string): Promise<Buffer> {
  const mod: any = await import('pptxgenjs');
  const Pptx = mod.default ?? mod;
  const pptx = new Pptx();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = title;
  const FONT = 'Segoe UI';

  let chunks = md.split(/\n\s*---+\s*\n/).map((c) => c.trim()).filter(Boolean);
  if (chunks.length <= 1) chunks = md.split(/\n(?=#{1,2}\s)/).map((c) => c.trim()).filter(Boolean);

  const cover = pptx.addSlide();
  cover.background = { color: '0F1020' };
  cover.addShape(pptx.ShapeType.ellipse, { x: 9.6, y: -1.6, w: 5, h: 5, fill: { color: '4F46E5', transparency: 55 }, line: { color: '4F46E5', transparency: 100 } });
  cover.addShape(pptx.ShapeType.ellipse, { x: 11.2, y: 0.6, w: 3.2, h: 3.2, fill: { color: 'EC4899', transparency: 60 }, line: { color: 'EC4899', transparency: 100 } });
  cover.addText('SAKHI', { x: 0.8, y: 1.9, w: 6, h: 0.4, fontSize: 12, bold: true, color: 'A5B4FC', charSpacing: 6, fontFace: FONT });
  cover.addText(title, { x: 0.8, y: 2.4, w: 10.5, h: 1.8, fontSize: 44, bold: true, color: 'FFFFFF', fontFace: FONT, valign: 'top' });
  cover.addShape(pptx.ShapeType.rect, { x: 0.8, y: 4.4, w: 1.6, h: 0.08, fill: { color: '06B6D4' }, line: { color: '06B6D4' } });
  cover.addText(new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }), { x: 0.8, y: 4.65, w: 6, h: 0.4, fontSize: 14, color: 'C7C7D6', fontFace: FONT });

  const chartType = (t: ChartSpec['type']) =>
    t === 'line' ? pptx.ChartType.line : t === 'area' ? pptx.ChartType.area : t === 'pie' ? pptx.ChartType.pie : t === 'doughnut' ? pptx.ChartType.doughnut : pptx.ChartType.bar;
  const addChart = (slide: any, spec: ChartSpec, box: { x: number; y: number; w: number; h: number }) => {
    const data = spec.series.map((s) => ({ name: s.name, labels: spec.labels, values: s.data }));
    const round = spec.type === 'pie' || spec.type === 'doughnut';
    slide.addChart(chartType(spec.type), data, {
      ...box,
      barDir: spec.type === 'hbar' ? 'bar' : 'col',
      chartColors: PALETTE.map((c) => c.slice(1)),
      showLegend: spec.series.length > 1 || round, legendPos: round ? 'r' : 'b', legendFontFace: FONT, legendFontSize: 12,
      showTitle: Boolean(spec.title), title: spec.title, titleFontFace: FONT, titleFontSize: 14, titleColor: INK,
      catAxisLabelFontFace: FONT, catAxisLabelFontSize: 11, valAxisLabelFontFace: FONT, valAxisLabelFontSize: 10,
      valGridLine: { color: 'ECECF0', size: 1 }, catGridLine: { style: 'none' },
      showValue: round || (spec.series.length === 1 && spec.labels.length <= 8), dataLabelFontSize: 10, dataLabelFontFace: FONT,
      showPercent: round, holeSize: 58, lineSize: 3, lineDataSymbolSize: 7,
    });
  };

  let n = 0;
  for (const chunk of chunks) {
    const blocks = parseBlocks(chunk);
    const head = blocks.find((b) => b.kind === 'heading') as Extract<Block, { kind: 'heading' }> | undefined;
    if (head && blocks.length === 1 && head.text === title) continue;
    n += 1;
    const slide = pptx.addSlide();
    slide.background = { color: 'FFFFFF' };
    slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 13.33, h: 0.12, fill: { color: '4F46E5' }, line: { color: '4F46E5' } });
    slide.addText(String(n).padStart(2, '0'), { x: 0.6, y: 0.45, w: 0.8, h: 0.5, fontSize: 14, bold: true, color: '4F46E5', fontFace: FONT });
    slide.addText(head?.text.replace(/[*_`]/g, '') ?? '', { x: 1.2, y: 0.35, w: 11.4, h: 0.75, fontSize: 28, bold: true, color: INK, fontFace: FONT });
    slide.addText(`${title}`, { x: 0.6, y: 7.0, w: 9, h: 0.3, fontSize: 10, color: '9A9AA6', fontFace: FONT });
    slide.addText(String(n + 1), { x: 12.2, y: 7.0, w: 0.6, h: 0.3, fontSize: 10, color: '9A9AA6', align: 'right', fontFace: FONT });

    const bullets: { text: string; options: Record<string, unknown> }[] = [];
    let table: Extract<Block, { kind: 'table' }> | null = null;
    let chart: ChartSpec | null = null;
    for (const b of blocks) {
      if (b === head) continue;
      const plain = (t: string) => parseInline(t).map((p) => p.text).join('');
      if (b.kind === 'list') b.items.forEach((it) => bullets.push({ text: plain(it), options: { bullet: b.ordered ? { type: 'number' } : { code: '25CF', indent: 18 }, breakLine: true } }));
      else if (b.kind === 'paragraph' || b.kind === 'quote') bullets.push({ text: plain(b.text), options: { breakLine: true } });
      else if (b.kind === 'heading') bullets.push({ text: plain(b.text), options: { bold: true, color: '4F46E5', breakLine: true } });
      else if (b.kind === 'code' && b.lang.toLowerCase() === 'chart') chart ??= parseChart(b.text);
      else if (b.kind === 'code') bullets.push({ text: b.text, options: { fontFace: 'Consolas', fontSize: 14, breakLine: true } });
      else if (b.kind === 'table' && !table) table = b;
    }
    if (!chart && table) chart = chartFromTable(table.head, table.rows);
    const visual = Boolean(chart || table);
    const textBox = { x: 0.7, y: 1.45, w: visual ? 5.6 : 11.9, h: 5.4 };
    const visualBox = { x: bullets.length ? 6.6 : 0.7, y: 1.45, w: bullets.length ? 6.1 : 11.9, h: 5.3 };
    if (bullets.length) {
      slide.addText(bullets as any, { ...textBox, fontSize: 18, color: '2C2C35', fontFace: FONT, valign: 'top', paraSpaceAfter: 10 });
    }
    if (chart) addChart(slide, chart, visualBox);
    else if (table) {
      const rows = [table.head, ...table.rows].map((r, ri) => r.map((c) => ({
        text: c.replace(/[*_`]/g, ''),
        options: ri === 0 ? { bold: true, color: 'FFFFFF', fill: { color: '4F46E5' } } : ri % 2 ? {} : { fill: { color: 'F7F7FC' } },
      })));
      slide.addTable(rows as any, { ...visualBox, h: undefined, fontSize: 13, fontFace: FONT, color: '2C2C35', border: { type: 'solid', color: 'E6E6EE', pt: 1 } });
    }
  }
  const out = await pptx.write({ outputType: 'nodebuffer' });
  return Buffer.from(out as ArrayBuffer);
}

export async function runCreateFile(args: CreateFileArgs, ctx: ToolContext): Promise<string> {
  let fmt = String(args.format ?? '').toLowerCase().replace(/^\./, '').trim();
  const fromName = args.filename?.match(/\.([a-z0-9]{1,6})$/i)?.[1]?.toLowerCase();
  if (!fmt && fromName) fmt = fromName;
  if (fmt === 'markdown') fmt = 'md';
  if (fmt === 'word' || fmt === 'doc') fmt = 'docx';
  if (fmt === 'excel' || fmt === 'xls' || fmt === 'spreadsheet') fmt = 'xlsx';
  if (fmt === 'powerpoint' || fmt === 'ppt' || fmt === 'slides') fmt = 'pptx';
  if (fmt === 'text') fmt = 'txt';
  if (!fmt) return JSON.stringify({ success: false, error: 'Say which "format" to create: pdf, docx, xlsx, pptx, md, html, csv, json, txt or a code extension.' });

  const content = String(args.content ?? '');
  const blocks = parseBlocks(content);
  const title = titleFrom(args, blocks);
  const base = slug(args.filename || title);

  try {
    ctx.progress(25, `Building ${fmt.toUpperCase()}…`);
    let data: Buffer | string;
    switch (fmt) {
      case 'pdf': data = await toPdf(title, content); break;
      case 'docx': data = await toDocx(title, content); break;
      case 'xlsx': data = await toXlsx(title, args); break;
      case 'pptx': data = await toPptx(title, content); break;
      case 'html':
      case 'htm':
        fmt = 'html';
        data = /<html[\s>]|<body[\s>]|<!doctype/i.test(content) ? content : htmlDocument(title, blocksToHtml(blocks));
        break;
      case 'csv':
        data = args.sheets?.[0]
          ? args.sheets[0].rows.map((r) => r.map((c) => /[",\n]/.test(String(c ?? '')) ? `"${String(c).replace(/"/g, '""')}"` : String(c ?? '')).join(',')).join('\n')
          : content;
        break;
      default:
        if (!TEXT_FORMATS.has(fmt) && !/^[a-z0-9]{1,6}$/.test(fmt)) {
          return JSON.stringify({ success: false, error: `Cannot create ".${fmt}" files.` });
        }
        data = content;
    }
    const art = await save('files', base, fmt, data, 'file');
    ctx.progress(100, `Saved ${art.name}.`);
    return JSON.stringify({
      success: true,
      artifact: art,
      message: `Created ${art.name} (${(art.size / 1024).toFixed(1)} KB).`,
      instruction: 'The user sees this file as a card with Open and Show-in-folder buttons. Mention it in one line; do not paste its content again.',
    });
  } catch (e) {
    return JSON.stringify({ success: false, error: `Could not create the ${fmt}: ${(e as Error).message}` });
  }
}

export const CREATE_FILE_SCHEMA = {
  type: 'object',
  properties: {
    format: {
      type: 'string',
      description:
        'File type to produce: pdf, docx (Word), xlsx (Excel), pptx (PowerPoint), md, html, csv, json, txt, or any code extension (py, js, ts, java…).',
    },
    filename: { type: 'string', description: 'Short file name, e.g. "q3-sales-report". The extension is added automatically.' },
    title: { type: 'string', description: 'Document title (used for the PDF/DOCX heading and slide cover).' },
    content: {
      type: 'string',
      description:
        'The COMPLETE content. For pdf/docx/html: well-structured markdown — a "# " title, a one-paragraph summary, ' +
        '"## " sections, bullet lists, tables of figures, "> " callouts for key takeaways. ' +
        'Whenever there are numbers worth seeing, add a chart as a fenced block: ```chart\n' +
        '{"type":"bar|hbar|line|area|pie|doughnut","title":"…","labels":["A","B"],"series":[{"name":"…","data":[1,2]}],"unit":"%"}\n``` ' +
        '(it is drawn as a real chart in PDF, Word and PowerPoint). ' +
        'For pptx: markdown with one slide per "## Heading" (or slides separated by ---). For xlsx without `sheets`: a markdown table or CSV. ' +
        'For code/data formats: the raw file text. Never a placeholder or summary.',
    },
    sheets: {
      type: 'array',
      description: 'For xlsx: sheets as rows of cells; the first row is the header. Strings starting with "=" become formulas.',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          rows: { type: 'array', items: { type: 'array', items: {} } },
        },
        required: ['rows'],
      },
    },
  },
  required: ['format', 'content'],
} as const;
