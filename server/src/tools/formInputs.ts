import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

export interface FormAttachment { id: string; name: string; path?: string; text?: string; size?: number }
export interface FormSource extends FormAttachment { text: string; readError?: string }
export const FORM_FILE_LIMIT = 8 * 1024 * 1024;

/** These are files explicitly picked for this conversation, never filenames
 * discovered in page content or invented by the model. */
export function selectedFormFiles(raw: unknown): FormAttachment[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 8).filter(file => file && typeof file === 'object' && typeof file.name === 'string')
    .map((file, i) => ({ id: typeof file.id === 'string' ? file.id.slice(0, 100) : `attachment-${i}`,
      name: path.basename(file.name).slice(0, 240),
      ...(typeof file.path === 'string' && path.isAbsolute(file.path) ? { path: file.path } : {}),
      ...(typeof file.text === 'string' ? { text: file.text.slice(0, 20000) } : {}) }));
}

export async function readFormSources(files: FormAttachment[], signal: AbortSignal): Promise<FormSource[]> {
  const sources: FormSource[] = [];
  let budget = 60000;
  for (const file of files.slice(0, 8)) {
    signal.throwIfAborted();
    let text = file.text || '', readError: string | undefined;
    try {
      if (!text && file.path) {
        const info = await stat(file.path);
        if (!info.isFile() || info.size > FORM_FILE_LIMIT) throw new Error('Choose a file smaller than 8 MB.');
        const buffer = await readFile(file.path, { signal });
        const extension = path.extname(file.name).toLowerCase();
        if (extension === '.pdf') {
          const { PDFParse } = await import('pdf-parse');
          const parser = new PDFParse({ data: buffer });
          try { text = (await parser.getText()).text; } finally { await parser.destroy(); }
        } else if (extension === '.docx') {
          const mammoth = await import('mammoth');
          text = (await mammoth.extractRawText({ buffer })).value;
        } else if (extension === '.xlsx') {
          const ExcelJS = (await import('exceljs')).default;
          const workbook = new ExcelJS.Workbook();
          await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
          const rows: string[] = []; let chars = 0;
          for (const sheet of workbook.worksheets) {
            signal.throwIfAborted();
            rows.push(`Sheet: ${sheet.name}`);
            sheet.eachRow(row => {
              if (chars >= 20000) return;
              const values: string[] = [];
              row.eachCell(cell => { if (values.length < 50) values.push(cell.text.slice(0, 2000)); });
              const value = values.join('\t'); rows.push(value); chars += value.length;
            });
            if (chars >= 20000) break;
          }
          text = rows.join('\n');
        } else if (/^\.(?:txt|md|csv|tsv|json|ya?ml|xml|html?|log)$/.test(extension)) {
          text = buffer.toString('utf8');
        } else throw new Error('Use PDF, Word (.docx), or a text/data file, or type the missing details.');
        if (!text.trim()) throw new Error('This file has no readable text. Type the missing details or choose a text-based copy.');
      }
    } catch (error) {
      signal.throwIfAborted();
      readError = (error as Error).message;
    }
    signal.throwIfAborted();
    const excerpt = text.slice(0, Math.min(20000, budget)); budget -= excerpt.length;
    sources.push({ ...file, text: excerpt, ...(readError ? { readError } : {}) });
  }
  return sources;
}

export async function formUploadFiles(ids: string[], files: FormAttachment[], signal: AbortSignal) {
  let total = 0;
  const result = [];
  for (const id of ids) {
    const file = files.find(f => f.id === id);
    if (!file?.path) throw new Error('Choose the file using the widget Upload button before attaching it to the form.');
    const info = await stat(file.path);
    if (!info.isFile() || info.size > FORM_FILE_LIMIT) throw new Error('Choose a file smaller than 8 MB.');
    if ((total += info.size) > FORM_FILE_LIMIT) throw new Error('Attach no more than 8 MB of files at once.');
    const buffer = await readFile(file.path, { signal });
    signal.throwIfAborted();
    const mime: Record<string, string> = { '.pdf': 'application/pdf', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.csv': 'text/csv', '.txt': 'text/plain', '.json': 'application/json',
      '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml' };
    const type = mime[path.extname(file.name).toLowerCase()] || 'application/octet-stream';
    result.push({ name: file.name, type, base64: buffer.toString('base64') });
  }
  return result;
}
