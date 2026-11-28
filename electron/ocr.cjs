// electron/ocr.cjs — Fast Local Offline Windows WinRT OcrEngine (with optional Tesseract fallback)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

let tesseractWorker = null;

async function recognizeViaNativeExe(buf) {
  const exePath = path.join(__dirname, '..', 'native', 'sakhi-native.exe');
  if (!fs.existsSync(exePath)) return '';
  const tmpFile = path.join(os.tmpdir(), `sakhi_ocr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.png`);
  try {
    fs.writeFileSync(tmpFile, buf);
    return await new Promise((resolve) => {
      execFile(exePath, ['--ocr', tmpFile], { timeout: 6000, windowsHide: true }, (err, stdout) => {
        resolve(err ? '' : String(stdout || '').trim());
      });
    });
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

async function getWorker() {
  if (tesseractWorker) return tesseractWorker;
  try {
    const { createWorker } = require('tesseract.js');
    tesseractWorker = await createWorker('eng');
    return tesseractWorker;
  } catch {
    return null;
  }
}

async function recognizeImage(imageBufferOrBase64) {
  try {
    let buf;
    if (typeof imageBufferOrBase64 === 'string') {
      const base64Data = imageBufferOrBase64.replace(/^data:image\/\w+;base64,/, '');
      buf = Buffer.from(base64Data, 'base64');
    } else {
      buf = imageBufferOrBase64;
    }
    if (!buf || !buf.length) return { text: '', confidence: 0, lines: [] };

    // 1. Primary: Native long-lived Windows WinRT OcrEngine via sakhi-native.exe
    try {
      const nativeSupervisor = require('./nativeSupervisor.cjs');
      if (nativeSupervisor?.state?.ready) {
        const res = await nativeSupervisor.ocrPng(buf);
        if (res && res.ok) {
          const text = String(res.text || '').trim();
          return {
            text,
            confidence: text ? 92 : 0,
            lines: text ? text.split(/\r?\n/).filter(Boolean).map(t => ({ text: t, box: [0, 0, 0, 0] })) : []
          };
        }
      }
    } catch {}

    // 2. Standalone CLI fallback via sakhi-native.exe --ocr
    const exeText = await recognizeViaNativeExe(buf);
    if (exeText) {
      return {
        text: exeText,
        confidence: 92,
        lines: exeText.split(/\r?\n/).filter(Boolean).map(t => ({ text: t, box: [0, 0, 0, 0] }))
      };
    }

    // 3. Optional tesseract.js fallback if bundled
    const w = await getWorker();
    if (w) {
      const ret = await w.recognize(buf);
      return {
        text: (ret.data.text || '').trim(),
        confidence: ret.data.confidence || 0,
        lines: (ret.data.lines || []).map(l => ({
          text: l.text,
          box: [l.bbox.x0, l.bbox.y0, l.bbox.x1, l.bbox.y1]
        }))
      };
    }

    return { text: '', confidence: 0, lines: [], error: 'No OCR engine available' };
  } catch (err) {
    console.error('[OCR execution error]', err);
    return { text: '', confidence: 0, lines: [], error: err?.message || 'OCR error' };
  }
}

module.exports = { getWorker, recognizeImage };
