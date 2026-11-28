// scripts/check-prod-bundle.mjs — Fail production build if mock data or canned placeholder strings are bundled
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

const FORBIDDEN_STRINGS = [
  'mock-bridge',
  'I inspected your screen',
  'I checked your screen',
  'Hear the rhythm drop',
  'Feel the fire burning',
  'Viktor Sheen',
  'Syndrom',
  "Surya's AirPods",
  'Sakhi Screen OCR: Text extraction completed successfully',
  'Yes boss, how can I help'
];

if (!fs.existsSync(DIST)) {
  console.error('[check-prod-bundle] FAIL: dist/ directory does not exist.');
  process.exit(1);
}

const files = [];
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.(js|css|html|json)$/i.test(entry.name)) files.push(full);
  }
};
walk(DIST);

const violations = [];
for (const file of files) {
  const txt = fs.readFileSync(file, 'utf8');
  for (const needle of FORBIDDEN_STRINGS) {
    if (txt.includes(needle)) {
      violations.push({ file: path.relative(ROOT, file), needle });
    }
  }
}

// Check widget.html exists in dist
if (!fs.existsSync(path.join(DIST, 'widget.html'))) {
  violations.push({ file: 'dist/widget.html', needle: 'MISSING_WIDGET_HTML' });
}

if (violations.length > 0) {
  console.error('[check-prod-bundle] FAIL: Forbidden mock/placeholder content found in production dist/:');
  for (const v of violations) {
    console.error(`  - ${v.file}: "${v.needle}"`);
  }
  process.exit(1);
}

console.log(`[check-prod-bundle] PASS (${files.length} dist files scanned, zero forbidden mock strings found)`);
