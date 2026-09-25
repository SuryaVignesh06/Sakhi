import { mkdir, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ToolContext } from './registry.js';
import { FILES_ROOT } from './files.js';
import { getKey } from '../security/keystore.js';
import { blocksToHtml, htmlDocument, parseBlocks, parseInline, type Block } from './markdown.js';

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

async function save(sub: string, base: string, ext: string, data: Buffer | string, kind: Artifact['kind'], extra: Partial<Artifact> = {}): Promise<Artifact> {
  const dir = path.join(GENERATED_ROOT, sub);
  await mkdir(dir, { recursive: true });
  const name = await freeName(dir, base, ext);
  const full = path.join(dir, name);
  await writeFile(full, data);
  const rel = path.posix.join(sub.replace(/\\/g, '/'), name);
  const size = typeof data === 'string' ? Buffer.byteLength(data) : data.length;
  return { kind, name, rel, url: `/api/artifacts/${rel.split('/').map(encodeURIComponent).join('/')}`, path: full, mime: MIME[ext] ?? 'application/octet-stream', size, format: ext, ...extra };
}

/* ═══ IMAGES ════════════════════════════════════════════════════════════ */

export interface ImageArgs {
  prompt: string;
  aspect?: 'square' | 'portrait' | 'landscape' | 'wide';
  style?: string;
  /** Force a backend; normally the best configured one is used. */
  provider?: 'openai' | 'gemini' | 'free';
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
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent?key=${encodeURIComponent(key)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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

  const order: ('openai' | 'gemini' | 'free')[] = args.provider
    ? [args.provider, 'free']
    : ['openai', 'gemini', 'free'];

  const errors: string[] = [];
  for (const p of [...new Set(order)]) {
    try {
      ctx.progress(p === 'free' ? 30 : 20, `Generating with ${p === 'free' ? 'FLUX (free)' : p === 'openai' ? 'OpenAI gpt-image-1' : 'Gemini 2.5 Flash Image'}…`);
      const buf =
        p === 'openai' ? await viaOpenAI(full, d.openai, signal)
        : p === 'gemini' ? await viaGemini(full, args.aspect ?? 'square', signal)
        : await viaFree(full, d.w, d.h, signal);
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
      footerTemplate: `<div style="width:100%;font:8px sans-serif;color:#888;padding:0 16mm;display:flex;justify-content:space-between"><span>${title.replace(/</g, '&lt;')}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
    });
  } finally {
    await browser.close();
  }
}

async function toDocx(title: string, md: string): Promise<Buffer> {
  const docx = await import('docx');
  const { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType, ExternalHyperlink, ShadingType, AlignmentType } = docx;

  const runs = (text: string, base: Record<string, unknown> = {}) =>
    parseInline(text).map((p) =>
      p.link
        ? new ExternalHyperlink({ link: p.link, children: [new TextRun({ text: p.text, style: 'Hyperlink', ...base })] })
        : new TextRun({ text: p.text, bold: p.bold, italics: p.italic, font: p.code ? 'Consolas' : undefined, shading: p.code ? { type: ShadingType.CLEAR, fill: 'F2F2F2', color: 'auto' } : undefined, ...base })
    );

  const HEAD = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];
  const children: any[] = [];
  const blocks = parseBlocks(md);
  if (!blocks.some((b) => b.kind === 'heading' && b.level === 1)) {
    children.push(new Paragraph({ text: title, heading: HeadingLevel.TITLE }));
  }

  for (const b of blocks) {
    switch (b.kind) {
      case 'heading':
        children.push(new Paragraph({ children: runs(b.text), heading: HEAD[b.level - 1], spacing: { before: 240, after: 120 } }));
        break;
      case 'paragraph':
        children.push(new Paragraph({ children: runs(b.text), spacing: { after: 140 } }));
        break;
      case 'list':
        b.items.forEach((it) =>
          children.push(new Paragraph({ children: runs(it), ...(b.ordered ? { numbering: { reference: 'num', level: 0 } } : { bullet: { level: 0 } }), spacing: { after: 60 } }))
        );
        break;
      case 'code':
        b.text.split('\n').forEach((l) =>
          children.push(new Paragraph({ children: [new TextRun({ text: l || ' ', font: 'Consolas', size: 19 })], shading: { type: ShadingType.CLEAR, fill: 'F4F4F6', color: 'auto' } }))
        );
        children.push(new Paragraph({ text: '' }));
        break;
      case 'quote':
        children.push(new Paragraph({ children: runs(b.text, { italics: true }), indent: { left: 480 }, spacing: { after: 140 } }));
        break;
      case 'rule':
        children.push(new Paragraph({ text: '', border: { bottom: { color: 'D0D0D0', space: 1, style: 'single', size: 6 } } }));
        break;
      case 'image':
        children.push(new Paragraph({ children: [new TextRun({ text: `[Image: ${b.alt || b.src}]`, italics: true, color: '888888' })] }));
        break;
      case 'table': {
        const cols = Math.max(b.head.length, ...b.rows.map((r) => r.length));
        const row = (cells: string[], header: boolean) =>
          new TableRow({
            tableHeader: header,
            children: Array.from({ length: cols }, (_, i) =>
              new TableCell({
                children: [new Paragraph({ children: runs(cells[i] ?? '', header ? { bold: true } : {}) })],
                shading: header ? { type: ShadingType.CLEAR, fill: 'EDEDF2', color: 'auto' } : undefined,
                margins: { top: 60, bottom: 60, left: 100, right: 100 },
              })
            ),
          });
        children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [row(b.head, true), ...b.rows.map((r) => row(r, false))] }));
        children.push(new Paragraph({ text: '' }));
        break;
      }
    }
  }

  const doc = new Document({
    creator: 'Sakhi',
    title,
    styles: { default: { document: { run: { font: 'Calibri', size: 22 } } } },
    numbering: {
      config: [{ reference: 'num', levels: [{ level: 0, format: 'decimal' as any, text: '%1.', alignment: AlignmentType.START, style: { paragraph: { indent: { left: 720, hanging: 360 } } } }] }],
    },
    sections: [{ children }],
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
  for (const [i, s] of sheets.entries()) {
    let name = String(s.name || `Sheet${i + 1}`).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || `Sheet${i + 1}`;
    while (used.has(name)) name = `${name.slice(0, 28)} ${i + 1}`;
    used.add(name);
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    for (const r of s.rows) {
      /* Numbers written as text in a CSV or markdown table become numbers,
         so the sheet can sum them — "1,200" and "₹45.5" included. */
      ws.addRow(r.map((v) => {
        if (typeof v !== 'string') return v;
        const t = v.trim();
        if (/^=/.test(t)) return { formula: t.slice(1) };
        const n = t.replace(/[,₹$€£\s]/g, '');
        return /^-?\d+(\.\d+)?%?$/.test(n) && t.length < 20 ? (n.endsWith('%') ? Number(n.slice(0, -1)) / 100 : Number(n)) : v;
      }));
    }
    const header = ws.getRow(1);
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F2937' } };
    header.alignment = { vertical: 'middle' };
    header.height = 22;
    ws.columns.forEach((col: any) => {
      let max = 8;
      col.eachCell?.({ includeEmpty: false }, (c: any) => { max = Math.max(max, String(c.value?.formula ?? c.value ?? '').length + 2); });
      col.width = Math.min(60, max);
    });
    if (s.rows.length > 1 && s.rows[0]?.length) {
      ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: s.rows[0].length } };
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

async function toPptx(title: string, md: string): Promise<Buffer> {
  const mod: any = await import('pptxgenjs');
  const Pptx = mod.default ?? mod;
  const pptx = new Pptx();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = title;

  /* A slide per `---` separated chunk; without separators, per heading. */
  let chunks = md.split(/\n\s*---+\s*\n/).map((c) => c.trim()).filter(Boolean);
  if (chunks.length <= 1) chunks = md.split(/\n(?=#{1,2}\s)/).map((c) => c.trim()).filter(Boolean);

  const INK = '1D1D1F';
  const ACCENT = '0A66FF';

  const cover = pptx.addSlide();
  cover.background = { color: '0F1115' };
  cover.addText(title, { x: 0.8, y: 2.6, w: 11.7, h: 1.4, fontSize: 44, bold: true, color: 'FFFFFF', fontFace: 'Segoe UI' });
  cover.addShape(pptx.ShapeType.rect, { x: 0.8, y: 4.1, w: 1.4, h: 0.08, fill: { color: ACCENT } });

  for (const chunk of chunks) {
    const blocks = parseBlocks(chunk);
    const head = blocks.find((b) => b.kind === 'heading') as Extract<Block, { kind: 'heading' }> | undefined;
    if (head && blocks.length === 1 && head.text === title) continue;
    const slide = pptx.addSlide();
    slide.background = { color: 'FFFFFF' };
    slide.addText(head?.text.replace(/[*_`]/g, '') ?? '', { x: 0.6, y: 0.4, w: 12, h: 0.9, fontSize: 30, bold: true, color: INK, fontFace: 'Segoe UI' });
    slide.addShape(pptx.ShapeType.rect, { x: 0.6, y: 1.25, w: 0.9, h: 0.06, fill: { color: ACCENT } });

    const bullets: { text: string; options: Record<string, unknown> }[] = [];
    let table: Extract<Block, { kind: 'table' }> | null = null;
    for (const b of blocks) {
      if (b === head) continue;
      const plain = (t: string) => parseInline(t).map((p) => p.text).join('');
      if (b.kind === 'list') b.items.forEach((it) => bullets.push({ text: plain(it), options: { bullet: b.ordered ? { type: 'number' } : true, breakLine: true } }));
      else if (b.kind === 'paragraph' || b.kind === 'quote') bullets.push({ text: plain(b.text), options: { breakLine: true } });
      else if (b.kind === 'heading') bullets.push({ text: plain(b.text), options: { bold: true, breakLine: true } });
      else if (b.kind === 'code') bullets.push({ text: b.text, options: { fontFace: 'Consolas', fontSize: 14, breakLine: true } });
      else if (b.kind === 'table' && !table) table = b;
    }
    if (bullets.length) {
      slide.addText(bullets as any, { x: 0.7, y: 1.6, w: table ? 5.8 : 11.9, h: 5.3, fontSize: 20, color: '333333', fontFace: 'Segoe UI', valign: 'top', paraSpaceAfter: 8 });
    }
    if (table) {
      const rows = [table.head, ...table.rows].map((r, ri) => r.map((c) => ({ text: c.replace(/[*_`]/g, ''), options: ri === 0 ? { bold: true, fill: { color: 'EDEDF2' } } : {} })));
      slide.addTable(rows as any, { x: bullets.length ? 6.8 : 0.7, y: 1.6, w: bullets.length ? 5.9 : 11.9, fontSize: 14, border: { type: 'solid', color: 'D0D0D0', pt: 1 } });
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
        'The COMPLETE content. For pdf/docx/html: well-structured markdown (headings, lists, tables, code blocks). ' +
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
