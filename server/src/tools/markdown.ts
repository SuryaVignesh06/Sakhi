/**
 * A small markdown block parser for document generation.
 *
 * Models write documents as markdown whatever format was asked for, so one
 * parse feeds every writer — PDF (via HTML), DOCX, PPTX and HTML — and they
 * all agree on what a heading, a list or a table is. Deliberately covers the
 * subset models actually produce; anything unrecognised is a paragraph.
 */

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

export function blocksToHtml(blocks: Block[]): string {
  return blocks.map((b) => {
    switch (b.kind) {
      case 'heading': return `<h${b.level}>${inlineHtml(b.text)}</h${b.level}>`;
      case 'paragraph': return `<p>${inlineHtml(b.text)}</p>`;
      case 'list': {
        const tag = b.ordered ? 'ol' : 'ul';
        return `<${tag}>${b.items.map((it) => `<li>${inlineHtml(it)}</li>`).join('')}</${tag}>`;
      }
      case 'code': return `<pre><code>${esc(b.text)}</code></pre>`;
      case 'quote': return `<blockquote>${inlineHtml(b.text)}</blockquote>`;
      case 'rule': return '<hr/>';
      case 'image': return `<figure><img src="${esc(b.src)}" alt="${esc(b.alt)}"/>${b.alt ? `<figcaption>${esc(b.alt)}</figcaption>` : ''}</figure>`;
      case 'table':
        return `<table><thead><tr>${b.head.map((c) => `<th>${inlineHtml(c)}</th>`).join('')}</tr></thead><tbody>${
          b.rows.map((r) => `<tr>${r.map((c) => `<td>${inlineHtml(c)}</td>`).join('')}</tr>`).join('')
        }</tbody></table>`;
    }
  }).join('\n');
}

/** A complete, printable HTML document with a clean type scale. */
export function htmlDocument(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${esc(title)}</title>
<style>
  :root { --ink:#1d1d1f; --muted:#6e6e73; --line:#e5e5ea; --accent:#0a66ff; --soft:#f5f5f7; }
  * { box-sizing: border-box; }
  body { font: 11pt/1.6 -apple-system, "Segoe UI", Inter, Roboto, "Helvetica Neue", Arial, sans-serif; color: var(--ink); max-width: 800px; margin: 40px auto; padding: 0 28px; }
  h1 { font-size: 24pt; line-height: 1.2; margin: 0 0 14px; letter-spacing: -0.02em; }
  h2 { font-size: 16pt; margin: 26px 0 8px; padding-bottom: 4px; border-bottom: 1px solid var(--line); }
  h3 { font-size: 13pt; margin: 20px 0 6px; }
  h4, h5, h6 { font-size: 11pt; margin: 16px 0 4px; }
  p { margin: 0 0 10px; }
  ul, ol { margin: 0 0 12px; padding-left: 22px; }
  li { margin: 3px 0; }
  a { color: var(--accent); text-decoration: none; }
  code { font: 9.5pt ui-monospace, "Cascadia Code", Consolas, monospace; background: var(--soft); padding: 1px 5px; border-radius: 4px; }
  pre { background: #0f1115; color: #e6e6e6; padding: 14px 16px; border-radius: 10px; overflow-x: auto; page-break-inside: avoid; }
  pre code { background: none; padding: 0; color: inherit; }
  blockquote { margin: 12px 0; padding: 8px 14px; border-left: 3px solid var(--accent); background: var(--soft); border-radius: 0 8px 8px 0; color: #333; }
  table { width: 100%; border-collapse: collapse; margin: 12px 0 16px; font-size: 10pt; page-break-inside: avoid; }
  th, td { border: 1px solid var(--line); padding: 7px 10px; text-align: left; vertical-align: top; }
  th { background: var(--soft); font-weight: 600; }
  tr:nth-child(even) td { background: #fafafa; }
  hr { border: 0; border-top: 1px solid var(--line); margin: 20px 0; }
  figure { margin: 14px 0; text-align: center; } figure img { max-width: 100%; border-radius: 10px; }
  figcaption { color: var(--muted); font-size: 9pt; margin-top: 4px; }
  @page { margin: 18mm 16mm; }
  @media print { body { margin: 0 auto; } }
</style></head>
<body>
${bodyHtml}
</body></html>`;
}
