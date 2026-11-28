// extract.js — Local file text extraction pipeline (SPEC B6)
const fs = require('fs');
const path = require('path');

const MAX_CHARS = 200000;

async function extractFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  let result = { kind: ext.replace('.', ''), text: '', meta: {}, truncated: false };

  try {
    if (!fs.existsSync(filePath)) {
      return { ...result, error: 'File not found' };
    }

    const stat = fs.statSync(filePath);
    result.meta = { size: stat.size, mtime: stat.mtimeMs };

    // 1. Plain text / Code / JSON / Markdown
    if (['.txt', '.md', '.json', '.csv', '.ts', '.tsx', '.js', '.jsx', '.css', '.html', '.py', '.rs', '.log'].includes(ext)) {
      let raw = fs.readFileSync(filePath, 'utf8');
      if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1); // remove BOM
      result.text = raw.slice(0, MAX_CHARS);
      result.truncated = raw.length > MAX_CHARS;
      return result;
    }

    // 2. DOCX
    if (ext === '.docx') {
      try {
        const mammoth = require('mammoth');
        const r = await mammoth.extractRawText({ path: filePath });
        result.text = (r.value || '').slice(0, MAX_CHARS);
        result.truncated = (r.value || '').length > MAX_CHARS;
        return result;
      } catch (err) {
        console.warn('[extract docx fallback]', err.message);
      }
    }

    // 3. XLSX
    if (ext === '.xlsx' || ext === '.xls') {
      try {
        const XLSX = require('xlsx');
        const workbook = XLSX.readFile(filePath);
        let out = '';
        for (const sheetName of workbook.SheetNames) {
          out += `--- Sheet: ${sheetName} ---\n`;
          out += XLSX.utils.sheet_to_txt(workbook.Sheets[sheetName]) + '\n\n';
        }
        result.text = out.slice(0, MAX_CHARS);
        result.truncated = out.length > MAX_CHARS;
        return result;
      } catch (err) {
        console.warn('[extract xlsx fallback]', err.message);
      }
    }

    // 4. PPTX
    if (ext === '.pptx') {
      try {
        const JSZip = require('jszip');
        const data = fs.readFileSync(filePath);
        const zip = await JSZip.loadAsync(data);
        let slidesText = [];
        const slideFiles = Object.keys(zip.files).filter(f => f.startsWith('ppt/slides/slide') && f.endsWith('.xml'));
        for (const f of slideFiles) {
          const xml = await zip.files[f].async('string');
          const matches = xml.match(/<a:t[^>]*>(.*?)<\/a:t>/g) || [];
          const text = matches.map(m => m.replace(/<[^>]+>/g, '')).join(' ');
          if (text) slidesText.push(text);
        }
        const full = slidesText.join('\n\n');
        result.text = full.slice(0, MAX_CHARS);
        result.truncated = full.length > MAX_CHARS;
        return result;
      } catch (err) {
        console.warn('[extract pptx fallback]', err.message);
      }
    }

    // Default fallback
    result.text = `[File: ${path.basename(filePath)} — ${Math.round(stat.size / 1024)} KB]`;
    return result;
  } catch (err) {
    return { ...result, error: err.message };
  }
}

module.exports = { extractFile };
