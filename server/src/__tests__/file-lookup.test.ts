import { TMP, DIRS } from './gateway-env.js';
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setKnownFolders } from '../gateway/gateway.js';
import { resetPolicyCache, updatePolicy } from '../gateway/policy.js';
import { canLoosen } from '../gateway/catalog.js';
import { queryAudit } from '../gateway/audit.js';
import { setDeviceLookup } from '../gateway/principal.js';
import { tools, repairCall } from '../tools/registry.js';
import { _internals } from '../intents/tasks.js';
import { fakeHandle } from './helpers.js';

/* Finding and listing files by name, end to end with the real file tool —
   pointed at a throwaway "Desktop" and "Downloads" full of made-up files. */

const P = (...parts: string[]) => path.join(...parts);
const desktop = P(TMP, 'Desktop');
const lookup = (msg: string, h = fakeHandle()) => _internals.fileLookup(h, msg);
const parse = (s: string) => JSON.parse(s);

before(() => {
  for (const d of [P(desktop, 'Resume'), P(DIRS.downloads, 'PDFs', 'Resume'), P(desktop, 'Portfolio'), P(DIRS.vault, 'Resume')]) {
    fs.mkdirSync(d, { recursive: true });
  }
  fs.writeFileSync(P(desktop, 'Resume', 'AI engineer Resume.pdf'), 'x');
  fs.writeFileSync(P(desktop, 'Resume', 'UI designer Resume.pdf'), 'x');
  fs.writeFileSync(P(desktop, 'Resume', 'cover letter.docx'), 'x');
  fs.writeFileSync(P(DIRS.downloads, 'PDFs', 'Resume', 'Overall resume.pdf'), 'x');
  fs.writeFileSync(P(desktop, 'Portfolio', 'NAME.RESUME.pdf'), 'x');
  fs.writeFileSync(P(desktop, 'Portfolio', 'resume-notes.txt'), 'x');
  fs.writeFileSync(P(DIRS.vault, 'Resume', 'private resume.pdf'), 'x');
  setKnownFolders({ Desktop: desktop, Documents: DIRS.docs, Downloads: DIRS.downloads });
  resetPolicyCache();
  updatePolicy({ restrictedPaths: [DIRS.vault], outsideScope: 'deny' }, canLoosen);
});

test('"give file locations of the file in the resume folder" lists the folder with full paths', async () => {
  const h = fakeHandle();
  const r = await lookup('give file locations of the file in the resume folder', h);
  assert.ok(r, 'the request was not recognised');
  assert.equal(r.intent, 'files.lookup');
  for (const f of ['AI engineer Resume.pdf', 'UI designer Resume.pdf', 'cover letter.docx']) {
    assert.ok(r.text.includes(P(desktop, 'Resume', f)), `missing ${f}`);
  }
  /* Both folders of that name are shown, nearest the top first. */
  assert.ok(r.text.includes(P(DIRS.downloads, 'PDFs', 'Resume', 'Overall resume.pdf')));
  assert.ok(r.text.indexOf(P(desktop, 'Resume')) < r.text.indexOf(P(DIRS.downloads, 'PDFs', 'Resume')));
  /* It went through the gateway as ordinary reads, with no approval card. */
  assert.equal(h.events.some((e) => e.type === 'security.decision' && e.payload.decision !== 'ALLOW'), false);
  assert.ok(h.events.some((e) => e.type === 'security.decision' && e.payload.tool === 'filesystem' && e.payload.operation === 'find'));
});

test('"which are in resume folder" and "what is in my downloads folder" work the same way', async () => {
  const a = await lookup('which are in resume folder');
  assert.ok(a?.text.includes(P(desktop, 'Resume', 'AI engineer Resume.pdf')));
  const b = await lookup('what is in my downloads folder?');
  assert.ok(b?.text.includes(P(DIRS.downloads, 'PDFs')), b?.text);
  const c = await lookup('list the pdfs in the resume folder');
  assert.ok(c?.text.includes('AI engineer Resume.pdf'));
  assert.equal(c?.text.includes('cover letter.docx'), false, 'a non-PDF was listed');
});

test('"list the resume pdf in the device" finds PDFs by name everywhere it may look', async () => {
  const r = await lookup('list the resume pdf in the device');
  assert.ok(r);
  for (const f of [
    P(desktop, 'Resume', 'AI engineer Resume.pdf'), P(desktop, 'Portfolio', 'NAME.RESUME.pdf'),
    P(DIRS.downloads, 'PDFs', 'Resume', 'Overall resume.pdf'),
  ]) assert.ok(r.text.includes(f), `missing ${f}`);
  assert.equal(r.text.includes('resume-notes.txt'), false, 'a non-PDF was listed');
  assert.equal(r.text.includes('cover letter'), false);
  assert.ok((await lookup('find my resume pdf'))?.text.includes('NAME.RESUME.pdf'));
});

test('a protected folder is neither listed nor searched, whatever it is called', async () => {
  for (const msg of ['give file locations of the file in the resume folder', 'list the resume pdf in the device', 'find my private resume pdf']) {
    const r = await lookup(msg);
    assert.equal(r?.text.includes('private resume.pdf'), false, msg);
    assert.equal(r?.text.includes(DIRS.vault), false, msg);
  }
});

test('nothing found is said plainly, with where it looked', async () => {
  const r = await lookup('what is in the unicorn folder');
  assert.match(r!.text, /find a folder or a file with “unicorn”/);
  assert.match(r!.text, /Approved folders/);
  assert.match((await lookup('find my zebra pdf'))!.text, /find any “zebra” PDFs/);
});

test('requests that are not a file lookup are left for the agents', async () => {
  for (const msg of [
    'what is a pdf file', 'give me a pdf of this report', 'find a pdf about transformers online',
    'list pdf tools', 'open the resume folder', 'delete the files in the resume folder',
    'summarize the pdf in the resume folder', 'what files are in this repo', 'list my files',
    'how are you', 'where is my phone', 'write a resume for me', 'what is in the folder',
  ]) {
    assert.equal(await lookup(msg), null, `"${msg}" was treated as a file lookup`);
  }
});

test('a phone without the files permission gets a refusal, not a listing', async () => {
  setDeviceLookup(async () => ({ id: 'phone', name: 'Pixel', revokedAt: null, permissions: JSON.stringify({ files: false, remote: true }) }));
  const h = fakeHandle();
  (h as any).channel = 'mobile:phone:t1';
  const r = await lookup('which are in resume folder', h);
  assert.match(r!.text, /does not have the "files" permission/);
  assert.equal(r!.text.includes('AI engineer'), false);
});

test('a model that calls an action as a tool is understood, and still judged', async () => {
  /* Exactly what the local model sent. */
  const h = fakeHandle();
  const out = parse(await tools.invoke('find', { contains: 'resume', path: '.', recursive: 'true' }, h));
  assert.equal(out.success, true, JSON.stringify(out).slice(0, 200));
  const names = (out.matches as { name: string; location: string; folder?: boolean }[]).map((m) => m.name);
  assert.ok(names.includes('AI engineer Resume.pdf'));
  assert.ok(out.matches.some((m: any) => m.folder && m.location === P(desktop, 'Resume')), 'the folder itself was not found');
  assert.ok(out.matches.every((m: any) => path.isAbsolute(m.location)));
  assert.equal(names.some((n) => n.includes('private')), false);

  /* Logged as the real tool and operation, not as an unknown one. */
  const d = h.events.find((e) => e.type === 'security.decision')!;
  assert.equal(d.payload.tool, 'filesystem');
  assert.equal(d.payload.operation, 'find');
  assert.equal(queryAudit({ limit: 50 }).entries.find((e) => e.requestId === d.payload.requestId)?.decision, 'ALLOW');

  assert.deepEqual(repairCall('read_file', { file_path: 'a.txt' }, (n) => n === 'filesystem'),
    { name: 'filesystem', args: { file_path: 'a.txt', action: 'read', path: 'a.txt' } });
  assert.deepEqual(repairCall('list_dir', { directory: 'Downloads' }, (n) => n === 'filesystem').args,
    { directory: 'Downloads', action: 'list', path: 'Downloads' });
  /* A real tool is never rewritten, and an unknown name stays unknown. */
  assert.equal(repairCall('filesystem', { action: 'delete' }, () => true).name, 'filesystem');
  assert.equal(repairCall('rm_rf', {}, (n) => n === 'filesystem').name, 'rm_rf');

  /* The repair gives no way round the gateway: the rewritten call is refused like any other. */
  const blocked = parse(await tools.invoke('read_file', { path: P(DIRS.vault, 'secret.txt') }, fakeHandle()));
  assert.equal(blocked.reasonCode, 'RESTRICTED_RESOURCE');
  const outside = parse(await tools.invoke('find', { name: 'other', path: DIRS.outside }, fakeHandle()));
  assert.equal(outside.reasonCode, 'RESOURCE_SCOPE_VIOLATION');
});

test('a standard folder name means where that folder really is', async () => {
  const listed = parse(await tools.invoke('filesystem', { action: 'list', path: 'Desktop/Resume' }, fakeHandle()));
  assert.equal(listed.success, true);
  assert.equal(listed.location, P(desktop, 'Resume'));
  assert.equal(listed.entries.length, 3);
  const byGlob = parse(await tools.invoke('filesystem', { action: 'find', pattern: '*.docx' }, fakeHandle()));
  assert.deepEqual(byGlob.matches.map((m: any) => m.name), ['cover letter.docx']);
});
