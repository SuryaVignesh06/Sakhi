import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { judgePath } from '../gateway/scope.js';
import { getPolicy } from '../gateway/policy.js';

const exec = promisify(execFile);

/**
 * The laptop's file system, as a paired phone sees it.
 *
 * Deliberately a browser, not a tool: the phone asks for a directory and gets
 * its entries, asks for a file and gets its bytes. Nothing here is decided by
 * a model, so nothing here can be hallucinated into a path the user did not
 * tap.
 *
 * Every route that reaches this module is gated on the `files` scope in
 * routes/connect.ts. The scope is off for a freshly paired phone and switched
 * on from the desktop only — see devices/permissions.ts for why.
 *
 * Paths are absolute and normalised before use. Nothing is sandboxed to a
 * folder on purpose: the point of the feature is reaching whatever is on the
 * machine, and the gate is the scope, not the path. What IS refused is a path
 * that could not have come from a listing — relative, containing a NUL, or
 * pointing nowhere — and the security gateway's protected locations.
 *
 * Those are the one exception to "whatever is on the machine": credential
 * stores, browser profiles, Sakhi's own key vault and its security log are
 * not readable from a phone whatever scope it holds, and neither is anything
 * the user fenced off in Settings. The check is on the real path, so a
 * shortcut or junction pointing into one of them is refused as well.
 */

export interface Entry {
  name: string;
  path: string;
  kind: 'file' | 'directory' | 'other';
  size: number;
  modifiedAt: string | null;
  hidden: boolean;
  ext: string;
}

export interface Root { name: string; path: string; kind: 'drive' | 'folder'; }

export class FileError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export function normalise(input: unknown): string {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) throw new FileError('A path is required.', 400);
  if (raw.includes('\0')) throw new FileError('That path is not valid.', 400);
  const p = path.resolve(raw);
  if (!path.isAbsolute(p)) throw new FileError('Paths must be absolute.', 400);
  const verdict = judgePath(p, { approvedRoots: [], restrictedPaths: getPolicy().restrictedPaths });
  if (verdict.kind === 'invalid') throw new FileError('That path is not valid.', 400);
  if (verdict.kind === 'restricted') {
    throw new FileError('That is a protected location and cannot be opened from a phone.', 403);
  }
  return p;
}

/** Where browsing starts: the drives, and the folders a person actually keeps things in. */
export async function roots(): Promise<Root[]> {
  const home = os.homedir();
  const out: Root[] = [];
  const known: [string, string][] = [
    ['Home', home],
    ['Desktop', path.join(home, 'Desktop')],
    ['Documents', path.join(home, 'Documents')],
    ['Downloads', path.join(home, 'Downloads')],
    ['Pictures', path.join(home, 'Pictures')],
    ['Videos', path.join(home, 'Videos')],
    ['Music', path.join(home, 'Music')],
  ];
  /* OneDrive moves Desktop/Documents/Pictures under itself; both spellings
     get offered when they exist, because the user knows which one is theirs. */
  const oneDrive = process.env.OneDrive ?? process.env.OneDriveConsumer;
  if (oneDrive) {
    known.push(['OneDrive', oneDrive]);
    for (const f of ['Desktop', 'Documents', 'Pictures']) known.push([`OneDrive ${f}`, path.join(oneDrive, f)]);
  }
  for (const [name, p] of known) {
    if (await isDir(p)) out.push({ name, path: p, kind: 'folder' });
  }
  for (const d of await drives()) out.push({ name: d, path: d, kind: 'drive' });
  return out;
}

async function drives(): Promise<string[]> {
  if (process.platform !== 'win32') return ['/'];
  const found: string[] = [];
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  await Promise.all(Array.from(letters).map(async (l) => {
    if (await isDir(`${l}:\\`)) found.push(`${l}:\\`);
  }));
  return found.sort();
}

async function isDir(p: string): Promise<boolean> {
  try { return (await fs.stat(p)).isDirectory(); } catch { return false; }
}

export async function list(dir: string, showHidden = false): Promise<{ path: string; parent: string | null; entries: Entry[] }> {
  let dirents;
  try {
    dirents = await fs.readdir(dir, { withFileTypes: true });
  } catch (e) {
    throw mapErr(e, dir);
  }
  const entries: Entry[] = [];
  await Promise.all(dirents.map(async (d) => {
    const full = path.join(dir, d.name);
    const hidden = d.name.startsWith('.') || d.name.startsWith('$') || d.name === 'desktop.ini';
    if (hidden && !showHidden) return;
    let size = 0; let mtime: Date | null = null; let kind: Entry['kind'] = 'other';
    try {
      const st = await fs.stat(full);
      size = st.size; mtime = st.mtime;
      kind = st.isDirectory() ? 'directory' : st.isFile() ? 'file' : 'other';
    } catch {
      /* A broken symlink or a system file we may not stat still gets a row;
         the phone shows it greyed rather than pretending it is not there. */
      kind = d.isDirectory() ? 'directory' : d.isFile() ? 'file' : 'other';
    }
    entries.push({ name: d.name, path: full, kind, size, modifiedAt: mtime?.toISOString() ?? null, hidden, ext: path.extname(d.name).slice(1).toLowerCase() });
  }));
  entries.sort((a, b) => (a.kind === 'directory') === (b.kind === 'directory')
    ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })
    : a.kind === 'directory' ? -1 : 1);
  const parent = path.dirname(dir);
  return { path: dir, parent: parent === dir ? null : parent, entries };
}

export async function stat(p: string): Promise<Entry> {
  try {
    const st = await fs.stat(p);
    return {
      name: path.basename(p) || p, path: p,
      kind: st.isDirectory() ? 'directory' : st.isFile() ? 'file' : 'other',
      size: st.size, modifiedAt: st.mtime.toISOString(),
      hidden: path.basename(p).startsWith('.'), ext: path.extname(p).slice(1).toLowerCase(),
    };
  } catch (e) { throw mapErr(e, p); }
}

/** A readable stream for a file plus what the browser needs to render it. */
export async function open(p: string) {
  const st = await stat(p);
  if (st.kind !== 'file') throw new FileError('That is not a file.', 400);
  return { entry: st, type: mimeFor(st.ext), stream: (opts?: { start: number; end: number }) => createReadStream(p, opts) };
}

/**
 * Name search under a folder, breadth-first and bounded.
 *
 * Bounded in results and in directories visited: a phone typing "report" into
 * the root of C: must get an answer in a second or two, not a crawl of the
 * whole disk. Folders no person's files live in are skipped outright.
 */
const SKIP = new Set([
  'node_modules', '.git', 'Windows', '$Recycle.Bin', 'System Volume Information', 'AppData',
  'Program Files', 'Program Files (x86)', 'ProgramData', '.cache', 'Library', 'proc', 'sys',
]);
export async function search(root: string, q: string, limit = 60): Promise<Entry[]> {
  const needle = q.trim().toLowerCase();
  if (!needle) return [];
  const out: Entry[] = [];
  const queue: string[] = [root];
  let visited = 0;
  const deadline = Date.now() + 4000;
  while (queue.length && out.length < limit && visited < 4000 && Date.now() < deadline) {
    const dir = queue.shift()!;
    visited++;
    let dirents;
    try { dirents = await fs.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const d of dirents) {
      if (d.name.startsWith('.') || SKIP.has(d.name)) continue;
      const full = path.join(dir, d.name);
      if (d.name.toLowerCase().includes(needle)) {
        try { out.push(await stat(full)); } catch { /* vanished mid-search */ }
        if (out.length >= limit) break;
      }
      if (d.isDirectory()) queue.push(full);
    }
  }
  return out;
}

export async function mkdir(parent: string, name: string): Promise<Entry> {
  const target = path.join(parent, safeName(name));
  try { await fs.mkdir(target); } catch (e) { throw mapErr(e, target); }
  return stat(target);
}

export async function write(dir: string, name: string, body: Buffer, overwrite = false): Promise<Entry> {
  const target = path.join(dir, safeName(name));
  try {
    await fs.writeFile(target, body, { flag: overwrite ? 'w' : 'wx' });
  } catch (e) { throw mapErr(e, target); }
  return stat(target);
}

export async function rename(from: string, newName: string): Promise<Entry> {
  const to = path.join(path.dirname(from), safeName(newName));
  if (await exists(to)) throw new FileError('Something with that name already exists.', 409);
  try { await fs.rename(from, to); } catch (e) { throw mapErr(e, from); }
  return stat(to);
}

async function exists(p: string): Promise<boolean> {
  try { await fs.access(p); return true; } catch { return false; }
}

/**
 * Deletes go to the Recycle Bin / Trash where the OS has one. A phone is the
 * device most likely to be tapped by accident, and a wastebasket is the
 * difference between a mistake and a loss.
 */
export async function remove(p: string): Promise<void> {
  const st = await stat(p);
  if (process.platform === 'win32') {
    try {
      const esc = p.replace(/'/g, "''");
      const method = st.kind === 'directory' ? 'DeleteDirectory' : 'DeleteFile';
      await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command',
        `Add-Type -AssemblyName Microsoft.VisualBasic; ` +
        `[Microsoft.VisualBasic.FileIO.FileSystem]::${method}('${esc}','OnlyErrorDialogs','SendToRecycleBin')`,
      ], { timeout: 15000 });
      return;
    } catch { /* fall through to a plain delete */ }
  } else if (process.platform === 'darwin') {
    try {
      await exec('osascript', ['-e', `tell application "Finder" to delete POSIX file "${p.replace(/"/g, '\\"')}"`], { timeout: 15000 });
      return;
    } catch { /* fall through */ }
  }
  try { await fs.rm(p, { recursive: st.kind === 'directory' }); } catch (e) { throw mapErr(e, p); }
}

function safeName(name: unknown): string {
  const n = typeof name === 'string' ? name.trim() : '';
  if (!n || n === '.' || n === '..' || /[\\/\0]/.test(n)) throw new FileError('That name is not valid.', 400);
  return n;
}

function mapErr(e: unknown, p: string): FileError {
  const code = (e as NodeJS.ErrnoException)?.code;
  if (code === 'ENOENT') return new FileError(`Nothing at ${p}.`, 404);
  if (code === 'EACCES' || code === 'EPERM') return new FileError(`The system will not let Sakhi access ${p}.`, 403);
  if (code === 'EEXIST') return new FileError('Something with that name already exists.', 409);
  if (code === 'ENOTDIR') return new FileError(`${p} is not a folder.`, 400);
  if (code === 'EBUSY') return new FileError(`${p} is in use by another program.`, 423);
  return new FileError((e as Error)?.message ?? 'File operation failed.', 500);
}

const MIME: Record<string, string> = {
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', log: 'text/plain', json: 'application/json',
  js: 'text/javascript', ts: 'text/plain', tsx: 'text/plain', jsx: 'text/plain', py: 'text/plain',
  css: 'text/css', html: 'text/html', xml: 'text/xml', yml: 'text/plain', yaml: 'text/plain',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', heic: 'image/heic',
  pdf: 'application/pdf',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', flac: 'audio/flac',
  zip: 'application/zip', apk: 'application/vnd.android.package-archive',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
export function mimeFor(ext: string): string {
  return MIME[ext] ?? 'application/octet-stream';
}
