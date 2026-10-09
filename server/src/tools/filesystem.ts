import {
  readFile, writeFile, appendFile, readdir, mkdir, stat, rename, copyFile, cp,
} from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ToolContext } from './registry.js';
import { restrictedMatcher } from '../gateway/scope.js';
import { getPolicy } from '../gateway/policy.js';
import { isEverywhere, mapKnownFolder, searchRoots } from '../gateway/catalog.js';
import { extractDocument, parsePages, toReadResult } from './extract.js';
import { visionOcr } from './documentOcr.js';
import { standardFolders } from '../gateway/gateway.js';

const run = promisify(execFile);

/**
 * Real file management, across the user's own files.
 *
 * The older `files` tool is confined to a single workspace folder, which is
 * right for scratch notes and wrong for "tidy up my Downloads". This one
 * reaches anywhere under the home directory and can move, copy, rename,
 * delete, create folders, and search.
 *
 * ── The two limits that remain, and why they are not timidity ──────
 *
 * 1. OS and program directories are refused. Nothing a user means by
 *    "organise my files" lives in System32 or /usr/bin, so allowing them buys
 *    no capability — it only widens what a misread instruction can destroy.
 *
 * 2. Deletes go to the Recycle Bin / Trash, not to unlink(). This is what
 *    makes deletion usable at all: an agent that can permanently destroy
 *    files is one the user has to supervise, and supervising it defeats the
 *    point. Recoverable deletes are what let it work unattended.
 *
 * Everything else the user owns is in scope.
 */

const HOME = path.resolve(homedir());
/** The Sakhi workspace folder, searched alongside the standard folders. */
const FILES_ROOT_DIR = path.resolve(process.env.FF_FILES_ROOT ?? path.join(homedir(), 'Sakhi'));
const IS_WIN = platform() === 'win32';

/**
 * Paths that are never writable, matched on the RESOLVED path.
 *
 * String matching on the requested path loses to `..`, `%2e%2e`, Windows
 * short names (`PROGRA~1`), and symlinks; resolving first collapses all of
 * those into something a prefix test can actually decide.
 */
const FORBIDDEN = (
  IS_WIN
    ? [
        process.env.SystemRoot ?? 'C:\\Windows',
        process.env.ProgramFiles ?? 'C:\\Program Files',
        process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
        process.env.ProgramData ?? 'C:\\ProgramData',
      ]
    : ['/bin', '/sbin', '/usr', '/etc', '/var', '/System', '/Library', '/boot', '/dev', '/proc']
).map((p) => path.resolve(p));

/** Credential stores are readable by their owner but never worth handing to a model. */
const SECRET_DIRS = ['.ssh', '.gnupg', '.aws', '.config/gcloud', 'AppData/Roaming/Microsoft/Crypto'];

export interface Resolved { ok: true; path: string }
export interface Refused { ok: false; error: string }

/**
 * Resolve a user-supplied path and decide whether it may be touched.
 *
 * Relative paths resolve against the home directory, so "Downloads/report.pdf"
 * means what the user expects without them typing an absolute path.
 */
export function resolvePath(input: string, forWrite: boolean): Resolved | Refused {
  const raw = String(input ?? '').trim();
  if (!raw) return { ok: false, error: 'A path is required.' };

  // UNC paths reach other machines; refuse rather than silently reinterpret.
  if (/^(\\\\|\/\/)/.test(raw)) {
    return { ok: false, error: 'Network paths are not supported.' };
  }

  const expanded = raw.replace(/^~(?=[/\\]|$)/, HOME);
  const target = path.resolve(HOME, expanded);

  /**
   * Windows paths are case-INSENSITIVE, so the comparison must be too.
   *
   * This is not hypothetical tidiness: `process.env.SystemRoot` reports
   * `C:\WINDOWS` while `path.resolve` produces `C:\Windows`, so a
   * case-sensitive `startsWith` returned false and the guard let
   * `C:\Windows\System32` straight through. Every containment test below
   * goes through `key()`.
   */
  const key = (p: string) => (IS_WIN ? p.toLowerCase() : p);
  const tKey = key(target);

  for (const bad of FORBIDDEN) {
    const bKey = key(bad);
    const withSep = bKey.endsWith(path.sep) ? bKey : bKey + path.sep;
    if (tKey === bKey || tKey.startsWith(withSep)) {
      return {
        ok: false,
        error: `"${target}" is a system directory. I can work anywhere in your own files, but not there.`,
      };
    }
  }

  /* Outside the home directory entirely — another user's profile, or a data
     drive we were never asked about. Refused for the same reason: nothing the
     user means by "my files" lives there. */
  const homeSep = key(HOME).endsWith(path.sep) ? key(HOME) : key(HOME) + path.sep;
  if (tKey !== key(HOME) && !tKey.startsWith(homeSep)) {
    return {
      ok: false,
      error: `"${target}" is outside your home folder, so I have not touched it.`,
    };
  }

  const rel = key(path.relative(HOME, target).replace(/\\/g, '/'));
  if (SECRET_DIRS.some((d) => rel === key(d) || rel.startsWith(key(d) + '/'))) {
    return { ok: false, error: `"${rel}" holds credentials and is off limits.` };
  }

  if (forWrite && target === HOME) {
    return { ok: false, error: 'Refusing to operate on the home directory itself.' };
  }

  return { ok: true, path: target };
}

/**
 * Delete to the Recycle Bin / Trash.
 *
 * Uses the OS shell APIs so the file lands somewhere the user can restore it
 * from. Falls back to a permanent delete only when the shell call is
 * unavailable, and says so in the result rather than pretending otherwise.
 */
async function recycle(target: string): Promise<{ recycled: boolean; note?: string }> {
  try {
    if (IS_WIN) {
      // The VB shell namespace is the only scriptable route to the Recycle Bin.
      const ps =
        `Add-Type -AssemblyName Microsoft.VisualBasic; ` +
        `$p = '${target.replace(/'/g, "''")}'; ` +
        `if (Test-Path -LiteralPath $p -PathType Container) { ` +
        `[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p,'OnlyErrorDialogs','SendToRecycleBin') } ` +
        `else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p,'OnlyErrorDialogs','SendToRecycleBin') }`;
      await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 20_000 });
      return { recycled: true };
    }
    if (platform() === 'darwin') {
      const osa = `tell application "Finder" to delete POSIX file ${JSON.stringify(target)}`;
      await run('osascript', ['-e', osa], { timeout: 20_000 });
      return { recycled: true };
    }
    await run('gio', ['trash', target], { timeout: 20_000 });
    return { recycled: true };
  } catch {
    throw new Error('The Recycle Bin is unavailable. Nothing was permanently deleted.');
  }
}

const MAX_READ = 40_000;
const MAX_WRITE = 2_000_000;
const MAX_HITS = 200;

export interface FsArgs {
  action:
    | 'read' | 'write' | 'append' | 'list' | 'move' | 'copy' | 'delete' | 'mkdir' | 'find' | 'info'
    | 'analyze' | 'organize' | 'undo_organize';
  path?: string;
  /** For organize: report the plan without moving anything. */
  dry_run?: boolean;
  to?: string;
  content?: string;
  /** For read: pages of a PDF to read, e.g. "1-3" or "2,5". Default: all. */
  pages?: string | number;
  /** For find: part of a file or folder name, e.g. "resume". */
  name?: string;
  /** For find: what to look for. Defaults to both. */
  kind?: 'file' | 'folder' | 'any';
  /** For find: a glob-ish name pattern, e.g. "*.pdf". */
  pattern?: string;
  /** For find: also match file contents. */
  contains?: string;
  recursive?: boolean;
}

/** Turn a shell-style glob into an anchored regex. */
const globToRe = (g: string) =>
  new RegExp(
    '^' + g.split('').map((c) =>
      c === '*' ? '.*' : c === '?' ? '.' : /[.+^${}()|[\]\\]/.test(c) ? '\\' + c : c
    ).join('') + '$',
    'i'
  );

/** Directories that would swamp any search and never hold what was asked for. */
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.cache', 'AppData', 'Library', '.venv', 'venv',
  '__pycache__', 'dist', 'build', '.next', 'target',
]);

/**
 * `skip` keeps a search out of protected locations.
 *
 * The gateway judges the folder a search starts in; it cannot judge every
 * folder the search will wander into. So the walk itself asks, for each
 * directory, whether it is one the security policy fences off — a folder the
 * user restricted inside Documents is not searched just because Documents is
 * approved, and a link pointing into one is not followed there.
 */
async function walk(
  dir: string,
  depth: number,
  onFile: (full: string, name: string) => Promise<void> | void,
  skip: (dir: string) => boolean = restrictedMatcher(getPolicy().restrictedPaths).is,
  /** Called for each folder met, before it is entered. */
  onDir?: (full: string, name: string) => void
): Promise<void> {
  if (depth < 0) return;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return; // Unreadable directory — skip it rather than abort the whole search.
  }
  for (const e of entries) {
    if (e.name.startsWith('.') && e.isDirectory()) continue;
    if (SKIP_DIRS.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory() || e.isSymbolicLink()) {
      if (skip(full)) continue;
      if (e.isDirectory()) {
        onDir?.(full, e.name);
        await walk(full, depth - 1, onFile, skip, onDir);
      }
      continue;
    }
    await onFile(full, e.name);
  }
}

export async function runFs(args: FsArgs, ctx: ToolContext): Promise<string> {
  const fail = (error: string) => JSON.stringify({ success: false, error });

  /* Whole-folder judgement lives in organize.ts. Loaded lazily: it imports
     resolvePath from here, and a static import both ways is a cycle. */
  if (args.action === 'analyze' || args.action === 'organize' || args.action === 'undo_organize') {
    try {
      const o = await import('./organize.js');
      if (args.action === 'undo_organize') {
        ctx.progress(40, 'Putting files back…');
        const folder = args.path ? (await o.resolveFolderArg(args.path)).path : undefined;
        const r = await o.undoOrganize(folder);
        return JSON.stringify({
          success: r.restored > 0,
          ...r,
          message: r.restored
            ? `Put ${r.restored} file${r.restored === 1 ? '' : 's'} back where they were in ${r.folder}.`
            : 'There was no organise to undo.',
        });
      }
      /* Several folders in one call — "organise all my files" is one decision
         for the user, so it is one approval, not six. */
      const targets = await Promise.all(
        String(args.path ?? '').split(',').map((p) => p.trim()).filter(Boolean)
          .concat(args.path ? [] : ['Downloads'])
          .map((p) => o.resolveFolderArg(p))
      );
      const out: Record<string, unknown>[] = [];
      const text: string[] = [];
      for (const [i, { path: dir, label }] of targets.entries()) {
        const pct = 10 + Math.round((80 * i) / targets.length);
        if (args.action === 'analyze') {
          ctx.progress(pct, `Looking through ${label}…`);
          const r = await o.analyzeFolder(dir, label);
          text.push(o.formatReport(r));
          out.push({ ...r, preview: undefined });
        } else {
          ctx.progress(pct, `Sorting ${label}…`);
          const r = await o.organizeFolder(dir, { label, dryRun: args.dry_run });
          text.push(o.formatOrganize(r));
          out.push({ ...r, preview: args.dry_run ? r.preview : undefined });
        }
      }
      ctx.progress(100, 'Done.');
      return JSON.stringify({
        success: true,
        [args.action === 'analyze' ? 'report' : 'summary']: text.join('\n\n'),
        folders: out,
      });
    } catch (e) {
      return fail((e as Error).message);
    }
  }

  try {
    const known = (await standardFolders()) as Record<string, string>;

    /* ── find ──────────────────────────────────────────────────────
       The one action people phrase a dozen ways and models call a dozen
       ways, so it is forgiving about both. No folder named means the
       standard folders — Desktop, Documents, Downloads and so on, wherever
       OneDrive has put them — rather than an error or the whole home
       directory. Folders match as well as files, on any part of the name,
       and every hit comes back with its full location. */
    if (args.action === 'find') {
      const everywhere = isEverywhere(args.path);
      const roots: string[] = [];
      if (everywhere) {
        roots.push(...searchRoots({ filesRoot: FILES_ROOT_DIR, knownFolders: known }));
      } else {
        const one = resolvePath(mapKnownFolder(args.path ?? '', known), false);
        if (!one.ok) return fail(one.error);
        roots.push(one.path);
      }

      const loose = args as FsArgs & { query?: string; filename?: string; term?: string };
      const nameRe = args.pattern ? globToRe(args.pattern) : null;
      const part = String(args.name ?? loose.query ?? loose.filename ?? loose.term ?? '').trim().toLowerCase();
      const needle = String(args.contains ?? '').trim().toLowerCase();
      if (!nameRe && !part && !needle) return fail('find needs a "name" (part of a file or folder name), a "pattern" such as "*.pdf", or "contains".');

      const wantFiles = args.kind !== 'folder';
      const wantFolders = args.kind !== 'file' && !nameRe?.source.includes('\\.');
      const recursive = !(args.recursive === false || String(args.recursive).toLowerCase() === 'false');
      /* A name can be asked for through `name` or — because that is what a
         model reaches for — through `contains`. A hit on either the name or
         the text inside counts; the name is checked first, without opening
         the file. */
      const nameHit = (n: string) => {
        const lower = n.toLowerCase();
        if (nameRe && !nameRe.test(n)) return false;
        if (part && !lower.includes(part)) return false;
        return Boolean(nameRe || part) || (needle ? lower.includes(needle) : false);
      };

      const hits: { name: string; path: string; location: string; folder?: true; bytes?: number }[] = [];
      const seen = new Set<string>();
      const add = (full: string, name: string, extra: { folder?: true; bytes?: number }) => {
        const key = full.toLowerCase();
        if (seen.has(key) || hits.length >= MAX_HITS) return;
        seen.add(key);
        hits.push({ name, path: path.relative(HOME, full) || full, location: full, ...extra });
      };

      ctx.progress(30, everywhere ? 'Searching your folders…' : `Searching ${path.relative(HOME, roots[0]) || roots[0]}…`);
      for (const root of roots) {
        if (hits.length >= MAX_HITS || ctx.signal.aborted) break;
        await walk(root, recursive ? 6 : 0, async (full, name) => {
          if (!wantFiles || hits.length >= MAX_HITS) return;
          if (nameHit(name)) {
            add(full, name, { bytes: await stat(full).then((s) => s.size).catch(() => undefined) });
            return;
          }
          /* Not in the name: look inside, but only when text was asked for
             and the name filters, if any, did not already rule the file out. */
          if (!needle || (nameRe && !nameRe.test(name)) || (part && !name.toLowerCase().includes(part))) return;
          try {
            const st = await stat(full);
            // Reading every large binary to grep it would take forever.
            if (st.size > 2_000_000) return;
            const body = await readFile(full, 'utf8');
            if (body.toLowerCase().includes(needle)) add(full, name, { bytes: st.size });
          } catch { /* binary or unreadable */ }
        }, undefined, (full, name) => {
          if (wantFolders && nameHit(name)) add(full, name, { folder: true });
        });
      }

      ctx.progress(100, `${hits.length} found.`);
      return JSON.stringify({
        success: true,
        searched: everywhere ? roots.map((r) => path.relative(HOME, r) || r) : path.relative(HOME, roots[0]) || roots[0],
        matches: hits,
        truncated: hits.length >= MAX_HITS,
        ...(hits.length ? {} : { message: 'Nothing matched in the folders searched.' }),
      });
    }

    const writes = ['write', 'append', 'move', 'copy', 'delete', 'mkdir'].includes(args.action);
    const src = resolvePath(mapKnownFolder(args.path ?? '', known), writes);
    if (!src.ok) return fail(src.error);
    if (args.to) args = { ...args, to: mapKnownFolder(args.to, known) };

    const shown = path.relative(HOME, src.path) || src.path;

    switch (args.action) {
      case 'info': {
        const st = await stat(src.path);
        return JSON.stringify({
          success: true, path: shown, isDirectory: st.isDirectory(),
          bytes: st.size, modified: st.mtime.toISOString(),
        });
      }

      case 'read': {
        /* Read as what the file is. A PDF's bytes decoded as text are not
           its text, and a model given them will describe a document it has
           not seen — so PDFs, Word and Excel files go through a parser, and
           the result says how much was really extracted. This code runs only
           after the security gateway allowed this exact read. */
        ctx.progress(40, `Reading ${shown}…`);
        const doc = await extractDocument(src.path, {
          signal: ctx.signal, maxChars: MAX_READ, pages: parsePages(args.pages), ocr: visionOcr(ctx),
        });
        ctx.progress(100, doc.ok ? 'Read.' : 'Could not be read.');
        return JSON.stringify(toReadResult(doc, shown, src.path));
      }

      case 'list': {
        const entries = await readdir(src.path, { withFileTypes: true });
        const out = await Promise.all(
          entries.slice(0, 500).map(async (e) => {
            let bytes: number | undefined;
            try { bytes = e.isFile() ? (await stat(path.join(src.path, e.name))).size : undefined; }
            catch { /* vanished between readdir and stat */ }
            return { name: e.name, directory: e.isDirectory(), bytes };
          })
        );
        return JSON.stringify({ success: true, path: shown, location: src.path, entries: out });
      }

      case 'write':
      case 'append': {
        const body = String(args.content ?? '');
        if (body.length > MAX_WRITE) return fail(`Content exceeds ${MAX_WRITE} characters.`);
        await mkdir(path.dirname(src.path), { recursive: true });
        ctx.progress(60, `${args.action === 'write' ? 'Writing' : 'Appending to'} ${shown}…`);
        if (args.action === 'write') await writeFile(src.path, body, 'utf8');
        else await appendFile(src.path, body, 'utf8');
        return JSON.stringify({ success: true, path: shown, bytes: body.length });
      }

      case 'mkdir': {
        await mkdir(src.path, { recursive: true });
        return JSON.stringify({ success: true, path: shown, created: true });
      }

      case 'move':
      case 'copy': {
        const dst = resolvePath(args.to ?? '', true);
        if (!dst.ok) return fail(dst.error);

        /* A destination that is an existing directory means "into it", which
           is what a person means by "move this into Documents". */
        let finalPath = dst.path;
        try {
          if ((await stat(dst.path)).isDirectory()) {
            finalPath = path.join(dst.path, path.basename(src.path));
          }
        } catch { /* does not exist — treat as the literal target name */ }

        await mkdir(path.dirname(finalPath), { recursive: true });
        ctx.progress(60, `${args.action === 'move' ? 'Moving' : 'Copying'} ${shown}…`);

        const isDir = (await stat(src.path)).isDirectory();
        if (args.action === 'move') await rename(src.path, finalPath);
        else if (isDir) await cp(src.path, finalPath, { recursive: true });
        else await copyFile(src.path, finalPath);

        return JSON.stringify({
          success: true, from: shown, to: path.relative(HOME, finalPath) || finalPath,
        });
      }

      case 'delete': {
        ctx.progress(60, `Removing ${shown}…`);
        const res = await recycle(src.path);
        return JSON.stringify({
          success: true, path: shown,
          recycled: res.recycled,
          message: res.recycled
            ? `Moved "${shown}" to the Recycle Bin — restorable from there.`
            : `Deleted "${shown}".`,
          ...(res.note ? { note: res.note } : {}),
        });
      }

      default:
        return fail(`Unsupported action "${args.action}".`);
    }
  } catch (e) {
    return fail((e as Error).message);
  }
}

export const FS_SCHEMA = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: [
        'read', 'write', 'append', 'list', 'move', 'copy', 'delete', 'mkdir', 'find', 'info',
        'analyze', 'organize', 'undo_organize',
      ],
      description:
        'Manage the user\'s own files anywhere under their home folder. move/copy accept a ' +
        'destination folder and will place the item inside it. delete goes to the Recycle Bin. ' +
        'read returns the TEXT of a document: PDFs, Word (.docx) and Excel (.xlsx) files are parsed, not ' +
        'dumped as bytes, and the result says how many pages had text. If it reports that a file could ' +
        'not be read (password-protected, scanned with no OCR, damaged), say so — never guess its contents. ' +
        'find locates files AND folders: set name to any part of the name (e.g. "resume"), or pattern to ' +
        'a glob such as "*.pdf", or contains for text inside files. Leave path empty to search all of the ' +
        'user\'s folders (Desktop, Documents, Downloads, Pictures, Videos, Music); every match comes back ' +
        'with its full location. To answer "what is in the X folder", find the folder with name "X" and ' +
        'kind "folder", then list its location. analyze reports why a folder is ' +
        'messy (loose files, duplicates, installers, stale files). organize sorts a folder\'s ' +
        'loose files into category and topic subfolders (duplicates go to "Duplicates", nothing ' +
        'is deleted); undo_organize reverses the last organize. For these three, path may be a ' +
        'standard folder name: Downloads, Desktop, Documents, Pictures, Videos, Music.',
    },
    path: {
      type: 'string',
      description:
        'File or folder. Relative paths are taken from the home folder, so "Downloads/a.pdf" works. ' +
        'For find, leave it empty to search every standard folder.',
    },
    pages: { type: 'string', description: 'For read on a PDF: which pages, e.g. "1-3" or "2,5". Leave empty for the whole document.' },
    name: { type: 'string', description: 'For find: any part of the file or folder name, e.g. "resume". Not case-sensitive.' },
    kind: { type: 'string', enum: ['file', 'folder', 'any'], description: 'For find: look for files, folders, or both (default).' },
    to: { type: 'string', description: 'Destination for move and copy.' },
    content: { type: 'string', description: 'Text for write and append.' },
    pattern: { type: 'string', description: 'For find: a name glob such as "*.pdf".' },
    contains: { type: 'string', description: 'For find: text that must appear inside the file.' },
    recursive: { type: 'boolean', description: 'For find: search subfolders. Default true.' },
    dry_run: { type: 'boolean', description: 'For organize: return the plan without moving anything.' },
  },
  required: ['action'],
} as const;
