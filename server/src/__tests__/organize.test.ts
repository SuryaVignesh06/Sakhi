import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, utimes, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { categorize, analyzeFolder, organizeFolder, undoOrganize } from '../tools/organize.js';

/**
 * The file organiser, on a throwaway folder in the temp directory.
 * Real files, real moves, real undo — nothing outside that folder is touched.
 */

let dir = '';
const old = new Date(Date.now() - 400 * 24 * 3600 * 1000);

async function file(name: string, body: string | Buffer = `content of ${name}\n`.repeat(80)) {
  const p = path.join(dir, name);
  await writeFile(p, body);
  await utimes(p, old, old); // older than the two-minute "still downloading" guard
}

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'sakhi-organize-'));
  const same = Buffer.alloc(4096, 7);
  await file('report.pdf', same);
  await file('report (1).pdf', same); // an exact copy
  for (const m of ['jan', 'feb', 'mar', 'apr']) await file(`invoice_${m}.pdf`);
  await file('thesis.pdf');
  await file('holiday.png');
  await file('Screenshot 2026-01-01.png');
  await file('setup.exe');
  await file('notes.txt');
  await file('shortcut.lnk');
  await file('movie.part'); // an unfinished download
});

after(async () => { await rm(dir, { recursive: true, force: true }); });

test('files are sorted into the kind a person would call them', () => {
  assert.equal(categorize('a.pdf'), 'PDFs');
  assert.equal(categorize('Screenshot 2026.png'), 'Screenshots');
  assert.equal(categorize('photo.JPG'), 'Images');
  assert.equal(categorize('setup.msi'), 'Installers');
  assert.equal(categorize('data.xlsx'), 'Spreadsheets');
  assert.equal(categorize('weird.qqq'), 'Other');
});

test('analysis finds the loose files, the duplicate, the installer and the stale files', async () => {
  const r = await analyzeFolder(dir, 'Test');
  assert.equal(r.loose, 13);
  assert.equal(r.duplicates.extraFiles, 1);
  assert.equal(r.installers.count, 1);
  assert.deepEqual(r.partial, ['movie.part']);
  assert.ok(r.stale.count >= 10);
  assert.ok(r.score > 0 && r.issues.length > 0);
});

test('a dry run moves nothing', async () => {
  const before = (await readdir(dir)).sort();
  const r = await organizeFolder(dir, { dryRun: true });
  assert.ok(r.preview.length > 0);
  assert.deepEqual((await readdir(dir)).sort(), before);
});

let manifest = '';

test('organising sorts by kind, groups by topic, parks duplicates and leaves the rest alone', async () => {
  const r = await organizeFolder(dir, { label: 'Test' });
  manifest = r.manifest ?? '';
  assert.ok(existsSync(path.join(dir, 'PDFs', 'Invoice', 'invoice_jan.pdf')), 'four invoices share a topic folder');
  assert.ok(existsSync(path.join(dir, 'PDFs', 'thesis.pdf')));
  assert.ok(existsSync(path.join(dir, 'Screenshots', 'Screenshot 2026-01-01.png')));
  assert.ok(existsSync(path.join(dir, 'Installers', 'setup.exe')));
  assert.ok(existsSync(path.join(dir, 'Duplicates', 'report (1).pdf')), 'the copy is parked, not deleted');
  assert.ok(existsSync(path.join(dir, 'shortcut.lnk')), 'shortcuts stay put');
  assert.ok(existsSync(path.join(dir, 'movie.part')), 'unfinished downloads stay put');
  assert.equal(r.duplicates, 1);
});

test('undo puts every file back exactly where it was and removes the new folders', async () => {
  const r = await undoOrganize(dir);
  assert.ok(r.restored >= 11);
  assert.equal(r.failed, 0);
  for (const n of ['report.pdf', 'report (1).pdf', 'invoice_jan.pdf', 'holiday.png', 'setup.exe']) {
    assert.ok(existsSync(path.join(dir, n)), `${n} is back`);
  }
  for (const d of ['PDFs', 'Duplicates', 'Installers']) assert.ok(!existsSync(path.join(dir, d)), `${d} removed`);
  if (manifest) await rm(manifest.replace(/\.json$/, '.undone'), { force: true });
});
