/**
 * A small markdown block parser for document generation.
 *
 * Models write documents as markdown whatever format was asked for, so one
 * parse feeds every writer — PDF (via HTML), DOCX, PPTX and HTML — and they
 * all agree on what a heading, a list or a table is. Deliberately covers the
 * subset models actually produce; anything unrecognised is a paragraph.
 */

import { chartSvg, parseChart } from './charts.js';

export type Inline = { text: string; bold?: boolean; italic?: boolean; code?: boolean; link?: string };

export type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'table'; head: string[]; rows: string[][] }
  | { kind: 'rule' }
  | { kind: 'image'; alt: string; src: string };

export function parseBlocks(md: string): Block[] {
  const lines = md.replace(/\r/g, '').split('\n');
  const out: Block[] = [];
  let i = 0;

  const cells = (r: string) => {
    const parts = r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
    return parts.map((c) => c.trim());
  };

  while (i < lines.length) {
    const line = lines[i];

    if (/^\s*```/.test(line)) {
      const lang = line.trim().slice(3).trim();
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push({ kind: 'code', lang, text: body.join('\n') });
      continue;
    }

    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) { out.push({ kind: 'heading', level: h[1].length, text: h[2].trim() }); i++; continue; }

    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) { out.push({ kind: 'rule' }); i++; continue; }

    const img = line.trim().match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
    if (img) { out.push({ kind: 'image', alt: img[1], src: img[2] }); i++; continue; }

    if (line.includes('|') && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1] ?? '')) {
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      out.push({ kind: 'table', head, rows });
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/, ''));
      out.push({ kind: 'list', ordered: false, items });
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+[.)]\s+/, ''));
      out.push({ kind: 'list', ordered: true, items });
      continue;
    }

    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push({ kind: 'quote', text: body.join(' ') });
      continue;
    }

    if (!line.trim()) { i++; continue; }

    const para: string[] = [line.trim()];
    i++;
    while (i < lines.length && lines[i].trim() && !/^\s*([-*+]\s+|\d+[.)]\s+|#{1,6}\s|>|```|!\[)/.test(lines[i]) && !(lines[i].includes('|') && /^\s*\|?[\s:|-]+\|/.test(lines[i + 1] ?? ''))) {
      para.push(lines[i++].trim());
    }
    out.push({ kind: 'paragraph', text: para.join(' ') });
  }
  return out;
}

/** Bold, italic, inline code and links, in document order. */
export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|\*[^*\s][^*]*\*|_[^_\s][^_]*_|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push({ text: text.slice(last, m.index) });
    const t = m[0];
    if (t.startsWith('`')) out.push({ text: t.slice(1, -1), code: true });
    else if (t.startsWith('**') || t.startsWith('__')) out.push({ text: t.slice(2, -2), bold: true });
    else if (t.startsWith('[')) {
      const l = t.match(/^\[([^\]]+)\]\(([^)]+)\)$/)!;
      out.push({ text: l[1], link: l[2] });
    } else out.push({ text: t.slice(1, -1), italic: true });
    last = m.index! + t.length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function inlineHtml(text: string): string {
  return parseInline(text).map((p) => {
    const t = esc(p.text);
    if (p.code) return `<code>${t}</code>`;
    if (p.link) return `<a href="${esc(p.link)}">${t}</a>`;
    if (p.bold) return `<strong>${t}</strong>`;
    if (p.italic) return `<em>${t}</em>`;
    return t;
  }).join('');
}

/** A number, amount or percentage — right-aligned in a table, so columns line up. */
const NUMERIC = /^[-+]?\s?[₹$€£]?\s?[\d,]+(\.\d+)?\s?(%|[kKmMbB]|cr|lakh)?$/;

export function blocksToHtml(blocks: Block[]): string {
  let h2 = 0;
  return blocks.map((b) => {
    switch (b.kind) {
      case 'heading':
        if (b.level === 2) {
          h2 += 1;
          return `<h2 id="s${h2}"><span class="num">${String(h2).padStart(2, '0')}</span>${inlineHtml(b.text)}</h2>`;
        }
        return `<h${b.level}>${inlineHtml(b.text)}</h${b.level}>`;
      case 'paragraph': return `<p>${inlineHtml(b.text)}</p>`;
      case 'list': {
        const tag = b.ordered ? 'ol' : 'ul';
        return `<${tag}>${b.items.map((it) => `<li>${inlineHtml(it)}</li>`).join('')}</${tag}>`;
      }
      case 'code': {
        if (b.lang.toLowerCase() === 'chart') {
          const spec = parseChart(b.text);
          if (spec) return `<figure class="chart">${chartSvg(spec)}</figure>`;
        }
        return `<pre><code>${esc(b.text)}</code></pre>`;
      }
      case 'quote': return `<blockquote>${inlineHtml(b.text)}</blockquote>`;
      case 'rule': return '<hr/>';
      case 'image': return `<figure><img src="${esc(b.src)}" alt="${esc(b.alt)}"/>${b.alt ? `<figcaption>${esc(b.alt)}</figcaption>` : ''}</figure>`;
      case 'table':
        return `<table><thead><tr>${b.head.map((c, i) => `<th${i && b.rows.every((r) => NUMERIC.test((r[i] ?? '').trim())) ? ' class="n"' : ''}>${inlineHtml(c)}</th>`).join('')}</tr></thead><tbody>${
          b.rows.map((r) => `<tr>${r.map((c) => `<td${NUMERIC.test(c.trim()) ? ' class="n"' : ''}>${inlineHtml(c)}</td>`).join('')}</tr>`).join('')
        }</tbody></table>`;
    }
  }).join('\n');
}

/**
 * A complete, designed HTML document — what a PDF is printed from.
 *
 * A cover band (title, date, "Prepared by Sakhi"), a contents list when there
 * are four or more sections, numbered section headings, tables with aligned
 * numbers and banded rows, callouts for quotes, and charts in framed figures.
 * The first "# " heading becomes the cover title rather than repeating it.
 */
export function htmlDocument(title: string, bodyHtml: string, opts: { cover?: boolean } = {}): string {
  const cover = opts.cover !== false;
  let body = bodyHtml;
  let subtitle = '';
  if (cover) {
    body = body.replace(/^\s*<h1>[\s\S]*?<\/h1>\s*/, '');
    /* A short opening paragraph reads as the document's standfirst. */
    const first = body.match(/^\s*<p>([\s\S]*?)<\/p>/);
    if (first && first[1].replace(/<[^>]+>/g, '').length <= 260) {
      subtitle = first[1];
      body = body.slice(first[0].length);
    }
  }
  const sections = [...body.matchAll(/<h2 id="(s\d+)"><span class="num">(\d+)<\/span>([\s\S]*?)<\/h2>/g)];
  const toc = cover && sections.length >= 4
    ? `<nav class="toc"><div class="toc-h">Contents</div>${sections.map((m) => `<a href="#${m[1]}"><span>${m[2]}</span>${m[3].replace(/<[^>]+>/g, '')}</a>`).join('')}</nav>`
    : '';
  const date = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const head = cover
    ? `<header class="cover"><div class="brand">SAKHI <i></i> ${esc(date)}</div><h1 class="title">${esc(title)}</h1>${subtitle ? `<p class="standfirst">${subtitle}</p>` : ''}<div class="bar"></div></header>`
    : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${esc(title)}</title>
<style>
  :root { --ink:#16161d; --body:#2c2c35; --muted:#6b6b78; --line:#e6e6ee; --soft:#f6f6fb; --accent:#4f46e5; --accent2:#06b6d4; --accent3:#ec4899; }
  * { box-sizing: border-box; }
  body { font: 10.5pt/1.65 "Segoe UI", Inter, -apple-system, Roboto, "Helvetica Neue", Arial, sans-serif; color: var(--body); max-width: 820px; margin: 36px auto; padding: 0 28px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .cover { margin: 0 0 28px; padding: 28px 30px 26px; border-radius: 18px; background: linear-gradient(135deg, #0f1020 0%, #1e1b4b 55%, #312e81 100%); color: #fff; position: relative; overflow: hidden; }
  .cover::after { content: ""; position: absolute; right: -60px; top: -60px; width: 220px; height: 220px; border-radius: 50%; background: radial-gradient(circle, rgba(236,72,153,.55), rgba(6,182,212,.25) 55%, transparent 70%); }
  .brand { font-size: 8.5pt; letter-spacing: .22em; font-weight: 700; color: rgba(255,255,255,.7); display: flex; align-items: center; gap: 10px; }
  .brand i { width: 4px; height: 4px; border-radius: 50%; background: rgba(255,255,255,.5); }
  .title { position: relative; z-index: 1; font-size: 25pt; line-height: 1.15; margin: 14px 0 0; color: #fff; letter-spacing: -0.02em; }
  .standfirst { position: relative; z-index: 1; margin: 12px 0 0; font-size: 11.5pt; line-height: 1.55; color: rgba(255,255,255,.82); max-width: 92%; }
  .bar { position: relative; z-index: 1; margin-top: 18px; width: 72px; height: 4px; border-radius: 2px; background: linear-gradient(90deg, var(--accent2), var(--accent), var(--accent3)); }
  .toc { margin: 0 0 26px; padding: 14px 18px; border: 1px solid var(--line); border-radius: 14px; background: var(--soft); columns: 2; column-gap: 28px; }
  .toc-h { column-span: all; font-size: 8.5pt; letter-spacing: .16em; font-weight: 700; color: var(--muted); text-transform: uppercase; margin-bottom: 8px; }
  .toc a { display: block; color: var(--ink); text-decoration: none; padding: 3px 0; break-inside: avoid; }
  .toc a span { display: inline-block; width: 26px; color: var(--accent); font-weight: 700; font-size: 9pt; }
  h1 { font-size: 22pt; line-height: 1.2; margin: 0 0 14px; color: var(--ink); letter-spacing: -0.02em; }
  h2 { font-size: 15pt; color: var(--ink); margin: 30px 0 10px; padding-bottom: 6px; border-bottom: 1px solid var(--line); display: flex; align-items: baseline; gap: 10px; page-break-after: avoid; }
  h2 .num { font-size: 9.5pt; font-weight: 700; color: #fff; background: linear-gradient(135deg, var(--accent), var(--accent3)); border-radius: 6px; padding: 2px 6px; transform: translateY(-2px); }
  h3 { font-size: 12pt; color: var(--accent); margin: 22px 0 6px; page-break-after: avoid; }
  h4, h5, h6 { font-size: 10.5pt; color: var(--ink); margin: 16px 0 4px; }
  p { margin: 0 0 10px; }
  strong { color: var(--ink); }
  ul, ol { margin: 0 0 12px; padding-left: 22px; }
  li { margin: 4px 0; }
  ul li::marker { color: var(--accent); }
  ol li::marker { color: var(--accent); font-weight: 700; }
  a { color: var(--accent); text-decoration: none; }
  code { font: 9pt ui-monospace, "Cascadia Code", Consolas, monospace; background: var(--soft); padding: 1px 5px; border-radius: 4px; color: #3730a3; }
  pre { background: #0f1020; color: #e6e6f0; padding: 14px 16px; border-radius: 12px; overflow-x: auto; page-break-inside: avoid; font-size: 9pt; }
  pre code { background: none; padding: 0; color: inherit; }
  blockquote { margin: 14px 0; padding: 12px 16px; border-left: 4px solid var(--accent); background: linear-gradient(90deg, #eef2ff, #f8f7ff); border-radius: 0 12px 12px 0; color: #312e81; page-break-inside: avoid; }
  table { width: 100%; border-collapse: separate; border-spacing: 0; margin: 14px 0 18px; font-size: 9.5pt; page-break-inside: avoid; border: 1px solid var(--line); border-radius: 12px; overflow: hidden; }
  th, td { padding: 8px 12px; text-align: left; vertical-align: top; border-bottom: 1px solid var(--line); }
  th { background: #eef0ff; color: #312e81; font-weight: 700; font-size: 8.5pt; letter-spacing: .04em; text-transform: uppercase; }
  td.n, th.n { text-align: right; font-variant-numeric: tabular-nums; }
  tbody tr:nth-child(even) td { background: #fafafd; }
  tbody tr:last-child td { border-bottom: 0; }
  hr { border: 0; border-top: 1px solid var(--line); margin: 22px 0; }
  figure { margin: 16px 0; text-align: center; page-break-inside: avoid; }
  figure img { max-width: 100%; border-radius: 12px; }
  figure.chart { padding: 14px 10px 8px; border: 1px solid var(--line); border-radius: 14px; background: #fff; }
  figure.chart svg { max-width: 100%; height: auto; }
  figcaption { color: var(--muted); font-size: 9pt; margin-top: 6px; }
  @page { margin: 16mm 15mm 18mm; }
  @media print { body { margin: 0 auto; padding: 0; } }
</style></head>
<body>
${head}${toc}
${body}
</body></html>`;
}
