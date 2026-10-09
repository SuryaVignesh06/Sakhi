/**
 * Synthetic PDFs for tests, built byte by byte.
 *
 * Small enough to read: a catalog, a page tree, one font, and a content
 * stream per page. Nothing here is a real document, and building them by hand
 * means the tests do not depend on a PDF writer behaving a particular way.
 */

const escapeText = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

export interface PdfOptions {
  /** One entry per page. A string is drawn as text; `null` draws a grey box and no text at all. */
  pages: (string | null)[];
  /** Adds an /Encrypt dictionary whose keys match no password, so it cannot be opened. */
  encrypted?: boolean;
}

export function makePdf({ pages, encrypted = false }: PdfOptions): Buffer {
  const objects: string[] = [];
  const add = (body: string) => { objects.push(body); return objects.length; };

  add('<< /Type /Catalog /Pages 2 0 R >>');                                   // 1
  add('');                                                                    // 2, filled in below
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');              // 3

  const kids: number[] = [];
  for (const text of pages) {
    const stream = text === null
      ? '0.6 g 100 400 300 200 re f'
      : text.split('\n').map((line, i) => `BT /F1 12 Tf 72 ${720 - i * 16} Td (${escapeText(line)}) Tj ET`).join('\n');
    const content = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${content} 0 R >>`));
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

  let encrypt = 0;
  if (encrypted) {
    /* Standard security handler with owner and user keys that are just
       filler: no password, including the empty one, validates against them. */
    encrypt = add(`<< /Filter /Standard /V 1 /R 2 /O <${'ab'.repeat(32)}> /U <${'cd'.repeat(32)}> /P -44 >>`);
  }

  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R` +
    (encrypt ? ` /Encrypt ${encrypt} 0 R /ID [<${'01'.repeat(16)}> <${'01'.repeat(16)}>]` : '') +
    ` >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** A file that calls itself a PDF and is not one. */
export const NOT_A_PDF = Buffer.from('This is plain text saved with a .pdf name.\n', 'utf8');

/** A PDF header followed by rubbish: the right first bytes, nothing parseable after. */
export const BROKEN_PDF = Buffer.concat([Buffer.from('%PDF-1.7\n', 'latin1'), Buffer.alloc(600, 0x7f), Buffer.from('\n%%EOF\n', 'latin1')]);
