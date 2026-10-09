import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Document, Packer, Paragraph } from 'docx';
import { parseFormJson, parseNativeFormResult } from '../tools/nativeFormJson.js';
import { readFormSources, formUploadFiles } from '../tools/formInputs.js';
import ExcelJS from 'exceljs';

test('large native form data preserves raw control characters and Unicode without changing JSON structure', () => {
  const expected = { text: 'x'.repeat(91448) + '\u000b\n漢字', value: 'literal "quote" and \\ path' };
  const malformed = JSON.stringify(expected).replace('\\u000b', '\u000b').replace('\\n', '\n');
  assert.deepEqual(parseFormJson(malformed), expected);
  assert.deepEqual(parseNativeFormResult('diagnostic\nSAKHI_FORM_RESULT:' + Buffer.from(malformed).toString('base64') + '\n'), expected);
  assert.throws(() => parseFormJson('{"text":"unfinished'), /invalid screen data/);
  assert.throws(() => parseFormJson('{"a":1,}'), /invalid screen data/);
});

test('a selected Word resume and CSV supply actual text; uploading never accepts a model-invented file', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'sakhi-form-sources-'));
  try {
    const resume = path.join(directory, 'resume.docx'), data = path.join(directory, 'answers.csv');
    await writeFile(resume, await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('Candidate: Priya Rao'), new Paragraph('Email: priya@example.test')] }] })));
    await writeFile(data, 'name,email\nPriya Rao,priya@example.test');
    const files = [{ id: 'resume', name: 'resume.docx', path: resume }, { id: 'data', name: 'answers.csv', path: data }];
    const sources = await readFormSources(files, new AbortController().signal);
    assert.match(sources[0].text, /Priya Rao/); assert.match(sources[0].text, /priya@example.test/);
    assert.match(sources[1].text, /name,email/);
    assert.deepEqual(Buffer.from((await formUploadFiles(['resume'], files, new AbortController().signal))[0].base64, 'base64'), await readFile(resume));
    await assert.rejects(formUploadFiles(['invented'], files, new AbortController().signal), /Choose the file/);
  } finally {
    if (path.resolve(directory).startsWith(path.resolve(tmpdir()) + path.sep) && path.basename(directory).startsWith('sakhi-form-sources-')) await rm(directory, { recursive: true, force: true });
  }
});
test('selected XLSX extracts worksheet facts without executing formulas', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'sakhi-form-sources-'));
  try {
    const file = path.join(directory, 'profile.xlsx'), workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Applicant'); sheet.addRow(['Name', 'Priya Rao']); sheet.addRow(['Email', 'priya@example.test']);
    await workbook.xlsx.writeFile(file);
    const result = await readFormSources([{ id: 'xlsx', name: 'profile.xlsx', path: file }], new AbortController().signal);
    assert.match(result[0].text, /Applicant/); assert.match(result[0].text, /Name\tPriya Rao/); assert.equal(result[0].readError, undefined);
  } finally {
    if (path.resolve(directory).startsWith(path.resolve(tmpdir()) + path.sep) && path.basename(directory).startsWith('sakhi-form-sources-')) await rm(directory, { recursive: true, force: true });
  }
});
