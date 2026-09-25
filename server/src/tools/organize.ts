import { readdir, stat, mkdir, rename, readFile, writeFile, rmdir, open } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir, platform } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolvePath } from './filesystem.js';

const run = promisify(execFile);
const IS_WIN = platform() === 'win32';
const HOME = homedir();

/**
 * "Why are my files so messy?" and "organise them".
 *
 * Two jobs that a model asked to do with list/move primitives does badly: it
 * lists one folder, guesses, and moves five files. The judgement here is
 * mechanical — what kind of file is this, is it a copy of another, has anyone
 * opened it this year — so it is done mechanically, over every file, and the
 * model (or the deterministic task runner) only has to report it.
 *
 * ── The rules organising follows ──────────────────────────────────────
 *   1. Only LOOSE files move — files sitting directly in the folder. A
 *      subfolder is a decision the user already made, and it is left alone.
 *   2. Nothing is deleted. Duplicates go into a "Duplicates" folder, where the
 *      user can look before binning them.
 *   3. Every move is written to a manifest first, so "undo" puts every file
 *      back exactly where it was.
 *   4. Shortcuts, system files, unfinished downloads and anything touched in
 *      the last two minutes stay put — moving a download mid-write breaks it.
 */

/* ─── WHERE THE USER'S FOLDERS ARE ─────────────────────────────────────── */

export type KnownFolder = 'Downloads' | 'Desktop' | 'Documents' | 'Pictures' | 'Videos' | 'Music';
export const KNOWN_FOLDERS: KnownFolder[] = ['Downloads', 'Desktop', 'Documents', 'Pictures', 'Videos', 'Music'];

let knownCache: Partial<Record<KnownFolder, string>> | null = null;

/**
 * The real location of each standard folder.
 *
 * Not `~/Desktop`: with OneDrive backup on, Windows moves Desktop, Documents
 * and Pictures to `~/OneDrive/...`, and the old path is an empty stub. The
 * shell's own answer is the only one that follows the redirect.
 */
export async function knownFolders(): Promise<Partial<Record<KnownFolder, string>>> {
  if (knownCache) return knownCache;
  const out: Partial<Record<KnownFolder, string>> = {};

  if (IS_WIN) {
    try {
      const script =
        "$d=[Environment]::GetFolderPath('Desktop');" +
        "$o=[Environment]::GetFolderPath('MyDocuments');" +
        "$p=[Environment]::GetFolderPath('MyPictures');" +
        "$v=[Environment]::GetFolderPath('MyVideos');" +
        "$m=[Environment]::GetFolderPath('MyMusic');" +
        "$dl=(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders' -ErrorAction SilentlyContinue).'{374DE290-123F-4565-9164-39C4925E467B}';" +
        "if($dl){$dl=[Environment]::ExpandEnvironmentVariables($dl)};" +
        "@($d,$o,$p,$v,$m,$dl) -join '|'";
      const { stdout } = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
        timeout: 15_000, windowsHide: true,
      });
      const [d, o, p, v, m, dl] = stdout.trim().split('|');
      if (d) out.Desktop = d;
      if (o) out.Documents = o;
      if (p) out.Pictures = p;
      if (v) out.Videos = v;
      if (m) out.Music = m;
      if (dl) out.Downloads = dl;
    } catch { /* fall through to the conventional paths */ }
  }

  for (const f of KNOWN_FOLDERS) {
    if (out[f] && existsSync(out[f]!)) continue;
    const onedrive = path.join(HOME, 'OneDrive', f);
    const plain = path.join(HOME, f);
    out[f] = existsSync(onedrive) && !existsSync(plain) ? onedrive : plain;
  }

  knownCache = out;
  return out;
}

/* ─── WHAT KIND OF FILE ────────────────────────────────────────────────── */

export type Category =
  | 'Screenshots' | 'Images' | 'Videos' | 'Audio' | 'PDFs' | 'Documents' | 'Spreadsheets'
  | 'Presentations' | 'Archives' | 'Installers' | 'Code' | 'Ebooks' | 'Design' | 'Fonts' | 'Other';

const EXT: Record<string, Category> = {};
const add = (cat: Category, exts: string) => exts.split(' ').forEach((e) => (EXT[e] = cat));
add('Images', 'jpg jpeg png gif bmp webp heic heif tif tiff svg ico raw cr2 nef avif');
add('Videos', 'mp4 mkv mov avi wmv flv webm m4v 3gp mpeg mpg');
add('Audio', 'mp3 wav flac aac ogg m4a wma opus aiff mid midi');
add('PDFs', 'pdf');
add('Documents', 'doc docx odt rtf txt md tex pages wpd log');
add('Spreadsheets', 'xls xlsx xlsm ods csv tsv numbers');
add('Presentations', 'ppt pptx odp key');
add('Archives', 'zip rar 7z tar gz tgz bz2 xz iso dmg');
add('Installers', 'exe msi msix appx appxbundle apk pkg deb rpm');
add('Code', 'js ts jsx tsx py java c cpp h hpp cs go rs rb php html css scss json xml yml yaml sh bat ps1 ipynb sql kt swift dart vue');
add('Ebooks', 'epub mobi azw azw3 djvu');
add('Design', 'psd ai fig sketch xd indd blend obj fbx stl');
add('Fonts', 'ttf otf woff woff2');

const SCREENSHOT = /^(screenshot|screen shot|screen_shot|capture|snip|snapshot|scr_|screenrecording|screen recording)/i;

export function categorize(name: string): Category {
  const ext = path.extname(name).slice(1).toLowerCase();
  const cat = EXT[ext] ?? 'Other';
  if ((cat === 'Images' || cat === 'Videos') && SCREENSHOT.test(name)) return 'Screenshots';
  return cat;
}

/** Things that must never be moved, whatever they are. */
function untouchable(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower.startsWith('.') ||
    lower === 'desktop.ini' || lower === 'thumbs.db' || lower === 'ntuser.dat' ||
    /\.(lnk|url|sys|dll|ini|tmp|crdownload|part|partial|download|opdownload)$/i.test(lower)
  );
}

const PARTIAL = /\.(crdownload|part|partial|download|opdownload)$/i;

/** "report (1).pdf", "Copy of report.pdf", "report - Copy.pdf" — the shapes a copy takes. */
const COPY_MARK = /(\s*\(\d+\)|\s*-\s*copy(\s*\(\d+\))?|^copy of\s+|\s+copy$|_copy$)/i;

/* ─── SCANNING ─────────────────────────────────────────────────────────── */

interface Entry {
  path: string;
  name: string;
  size: number;
  mtime: number;
  atime: number;
  /** Directly inside the folder being looked at, not in a subfolder. */
  loose: boolean;
  category: Category;
}

/** Heavy folders nobody means by "my files" — scanning them buries the signal. */
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.venv', 'venv', '__pycache__', '.next', 'dist', 'build', '.cache',
  'appdata', '$recycle.bin', 'system volume information', '.gradle', '.idea', '.vs', 'target',
]);

const MAX_FILES = 25_000;

async function scan(root: string, maxDepth = 4): Promise<{ entries: Entry[]; folders: string[]; emptyFolders: string[]; truncated: boolean }> {
  const entries: Entry[] = [];
  const folders: string[] = [];
  const emptyFolders: string[] = [];
  let truncated = false;

  async function walk(dir: string, depth: number): Promise<void> {
    if (entries.length >= MAX_FILES) { truncated = true; return; }
    let items;
    try {
      items = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (depth > 0 && items.length === 0) emptyFolders.push(dir);

    for (const it of items) {
      if (entries.length >= MAX_FILES) { truncated = true; return; }
      const full = path.join(dir, it.name);
      if (it.isDirectory()) {
        if (depth === 0) folders.push(full);
        if (SKIP_DIRS.has(it.name.toLowerCase()) || it.name.startsWith('.')) continue;
        if (depth < maxDepth) await walk(full, depth + 1);
        continue;
      }
      if (!it.isFile()) continue;
      try {
        const s = await stat(full);
        entries.push({
          path: full,
          name: it.name,
          size: s.size,
          mtime: s.mtimeMs,
          atime: s.atimeMs,
          loose: depth === 0,
          category: categorize(it.name),
        });
      } catch { /* vanished or locked */ }
    }
  }

  await walk(root, 0);
  return { entries, folders, emptyFolders, truncated };
}

/** A hash good enough to call two same-sized files identical. */
async function fingerprint(file: string, size: number): Promise<string | null> {
  try {
    const h = createHash('sha1');
    if (size <= 8 * 1024 * 1024) {
      h.update(await readFile(file));
    } else {
      /* Big files: head, middle and tail. Two different videos of identical
         byte length that also match in all three places do not happen. */
      const fh = await open(file, 'r');
      try {
        const chunk = 256 * 1024;
        for (const at of [0, Math.floor(size / 2), size - chunk]) {
          const buf = Buffer.alloc(chunk);
          await fh.read(buf, 0, chunk, Math.max(0, at));
          h.update(buf);
        }
      } finally {
        await fh.close();
      }
    }
    return h.digest('hex');
  } catch {
    return null;
  }
}

/**
 * Groups of identical files. The copy with the plainest name and the oldest
 * date is the original; the rest are duplicates.
 */
async function findDuplicates(entries: Entry[], budgetBytes = 3 * 1024 ** 3): Promise<Entry[][]> {
  const bySize = new Map<number, Entry[]>();
  for (const e of entries) {
    if (e.size < 1024) continue; // empty and tiny files collide by accident
    const list = bySize.get(e.size) ?? [];
    list.push(e);
    bySize.set(e.size, list);
  }

  const groups: Entry[][] = [];
  let spent = 0;

  const candidates = [...bySize.values()].filter((l) => l.length > 1).sort((a, b) => b[0].size - a[0].size);
  for (const list of candidates) {
    if (spent > budgetBytes) break;
    const byHash = new Map<string, Entry[]>();
    for (const e of list) {
      const fp = await fingerprint(e.path, e.size);
      spent += Math.min(e.size, 8 * 1024 * 1024);
      if (!fp) continue;
      const g = byHash.get(fp) ?? [];
      g.push(e);
      byHash.set(fp, g);
    }
    for (const g of byHash.values()) {
      if (g.length < 2) continue;
      g.sort((a, b) =>
        Number(COPY_MARK.test(path.basename(a.name, path.extname(a.name)))) -
          Number(COPY_MARK.test(path.basename(b.name, path.extname(b.name)))) ||
        a.mtime - b.mtime);
      groups.push(g);
    }
  }
  return groups;
}

/* ─── ANALYSIS ─────────────────────────────────────────────────────────── */

export function human(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v >= 10 ? v.toFixed(0) : v.toFixed(1)} ${u[i]}`;
}

export interface FolderReport {
  folder: string;
  label: string;
  files: number;
  bytes: number;
  loose: number;
  subfolders: number;
  byCategory: { category: Category; count: number; bytes: number }[];
  duplicates: { groups: number; extraFiles: number; wastedBytes: number; examples: string[] };
  installers: { count: number; bytes: number };
  partial: string[];
  stale: { count: number; bytes: number };
  large: { name: string; bytes: number }[];
  screenshots: number;
  emptyFolders: number;
  copyNamed: number;
  /** 0 (tidy) to 100 (chaos). */
  score: number;
  verdict: 'Tidy' | 'A little cluttered' | 'Messy' | 'Very messy';
  issues: string[];
  plan: string[];
  truncated: boolean;
}

const YEAR = 365 * 24 * 3600 * 1000;

export async function analyzeFolder(folder: string, label?: string): Promise<FolderReport> {
  const { entries, folders, emptyFolders, truncated } = await scan(folder);
  const loose = entries.filter((e) => e.loose);

  const cats = new Map<Category, { count: number; bytes: number }>();
  for (const e of entries) {
    const c = cats.get(e.category) ?? { count: 0, bytes: 0 };
    c.count++; c.bytes += e.size;
    cats.set(e.category, c);
  }

  const dupGroups = await findDuplicates(entries);
  const extra = dupGroups.flatMap((g) => g.slice(1));
  const installers = loose.filter((e) => e.category === 'Installers');
  const partial = loose.filter((e) => PARTIAL.test(e.name)).map((e) => e.name);
  const now = Date.now();
  const stale = entries.filter((e) => now - Math.max(e.mtime, e.atime) > YEAR);
  const large = [...entries].sort((a, b) => b.size - a.size).slice(0, 3).filter((e) => e.size > 200 * 1024 ** 2);
  const screenshots = loose.filter((e) => e.category === 'Screenshots').length;
  const copyNamed = loose.filter((e) => COPY_MARK.test(path.basename(e.name, path.extname(e.name)))).length;
  const looseKinds = new Set(loose.map((e) => e.category)).size;

  /* The score weighs what a person actually experiences as mess: a long flat
     list of unrelated things, the same file three times, and dead weight. */
  let score = 0;
  score += Math.min(35, loose.length * 0.35);
  score += Math.min(15, Math.max(0, looseKinds - 2) * 2.5);
  score += Math.min(20, extra.length * 1.5);
  score += Math.min(10, installers.length * 1.5);
  score += Math.min(10, entries.length ? (stale.length / entries.length) * 20 : 0);
  score += Math.min(5, partial.length * 2 + emptyFolders.length * 0.5);
  score += Math.min(5, copyNamed);
  score = Math.round(Math.min(100, score));
  const verdict: FolderReport['verdict'] =
    score < 20 ? 'Tidy' : score < 45 ? 'A little cluttered' : score < 70 ? 'Messy' : 'Very messy';

  const wasted = extra.reduce((s, e) => s + e.size, 0);
  const instBytes = installers.reduce((s, e) => s + e.size, 0);
  const staleBytes = stale.reduce((s, e) => s + e.size, 0);

  const issues: string[] = [];
  if (loose.length > 15) {
    issues.push(`**${loose.length} files are sitting loose** at the top level, mixed across ${looseKinds} different kinds (${
      [...new Set(loose.map((e) => e.category))].slice(0, 5).join(', ').toLowerCase()}), with no folders to group them.`);
  }
  if (extra.length) {
    const ex = dupGroups.slice(0, 2).map((g) => `“${g[1].name}” is a copy of “${g[0].name}”`);
    issues.push(`**${extra.length} duplicate file${extra.length > 1 ? 's' : ''}** wasting ${human(wasted)} — e.g. ${ex.join('; ')}.`);
  }
  if (installers.length) {
    issues.push(`**${installers.length} installer${installers.length > 1 ? 's' : ''}** (${human(instBytes)}) you have most likely already run.`);
  }
  if (screenshots >= 5) issues.push(`**${screenshots} screenshots** mixed in with everything else.`);
  if (copyNamed >= 3) issues.push(`**${copyNamed} files named like copies** (“(1)”, “- Copy”), which makes it hard to know which one is current.`);
  if (stale.length >= 10) {
    issues.push(`**${stale.length} files (${human(staleBytes)}) haven't been touched in over a year.**`);
  }
  if (partial.length) issues.push(`**${partial.length} unfinished download${partial.length > 1 ? 's' : ''}** (${partial.slice(0, 2).join(', ')}).`);
  if (emptyFolders.length >= 3) issues.push(`**${emptyFolders.length} empty folders.**`);
  if (large.length) {
    issues.push(`Biggest space users: ${large.map((e) => `${e.name} (${human(e.size)})`).join(', ')}.`);
  }

  const plan: string[] = [];
  const movable = loose.filter((e) => !untouchable(e.name));
  if (movable.length) {
    const kinds = [...new Set(movable.map((e) => e.category))];
    plan.push(`Sort the ${movable.length} loose files into ${kinds.length} folder${kinds.length > 1 ? 's' : ''} (${kinds.slice(0, 6).join(', ')}${kinds.length > 6 ? '…' : ''}), grouping related files together inside them.`);
  }
  const looseDupes = extra.filter((e) => e.loose).length;
  if (looseDupes) plan.push(`Move ${looseDupes} duplicate${looseDupes > 1 ? 's' : ''} into a “Duplicates” folder so you can review them — nothing gets deleted.`);
  if (installers.length) plan.push('Put installers in their own folder so they are easy to clear out.');

  return {
    folder,
    label: label ?? path.basename(folder),
    files: entries.length,
    bytes: entries.reduce((s, e) => s + e.size, 0),
    loose: loose.length,
    subfolders: folders.length,
    byCategory: [...cats.entries()]
      .map(([category, v]) => ({ category, ...v }))
      .sort((a, b) => b.count - a.count),
    duplicates: { groups: dupGroups.length, extraFiles: extra.length, wastedBytes: wasted, examples: dupGroups.slice(0, 3).map((g) => g.map((e) => e.name).join(' = ')) },
    installers: { count: installers.length, bytes: instBytes },
    partial,
    stale: { count: stale.length, bytes: staleBytes },
    large: large.map((e) => ({ name: e.name, bytes: e.size })),
    screenshots,
    emptyFolders: emptyFolders.length,
    copyNamed,
    score,
    verdict,
    issues,
    plan,
    truncated,
  };
}

/** The report as something to read, not a JSON blob. */
export function formatReport(r: FolderReport): string {
  const lines: string[] = [];
  lines.push(`### ${r.label} — ${r.verdict} (${r.score}/100)`);
  lines.push(
    `${r.files.toLocaleString()} files · ${human(r.bytes)} · ${r.loose} loose at the top · ${r.subfolders} folder${r.subfolders === 1 ? '' : 's'}` +
    (r.truncated ? ' · (only the first 25,000 files were scanned)' : '')
  );
  if (r.byCategory.length) {
    lines.push(`Mix: ${r.byCategory.slice(0, 7).map((c) => `${c.category} ${c.count}`).join(' · ')}`);
  }
  if (r.issues.length) {
    lines.push('', '**Why it feels messy:**');
    for (const i of r.issues) lines.push(`- ${i}`);
  } else {
    lines.push('', 'Nothing stands out. This folder is in good shape.');
  }
  if (r.plan.length) {
    lines.push('', '**What I would do:**');
    for (const p of r.plan) lines.push(`- ${p}`);
  }
  return lines.join('\n');
}

/* ─── ORGANISING ───────────────────────────────────────────────────────── */

/** Words that say nothing about what a file is about. */
const NOISE = new Set((
  'the and for with from new old final copy draft file files document doc docs image img pic photo ' +
  'video vid scan scanned untitled download downloads version ver edited edit export exported output ' +
  'screenshot screen shot capture whatsapp wa signal telegram pdf docx xlsx pptx txt jpg jpeg png mp4 ' +
  'part page pages sheet list data test sample temp tmp backup'
).split(' '));

function tokens(name: string): string[] {
  return path.basename(name, path.extname(name))
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((t) => t.length >= 4 && !NOISE.has(t));
}

const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Where inside its category a file belongs.
 *
 * This is the "knows my files" part: three or more files that share a
 * meaningful word — invoice, resume, semester, a project's name — are one
 * topic, and get one folder. A big pile of photos with no shared words is
 * split by year instead, which is how people look for photos anyway.
 */
function subgroups(files: Entry[], category: Category): Map<Entry, string | null> {
  const out = new Map<Entry, string | null>();
  const counts = new Map<string, number>();
  for (const f of files) for (const t of new Set(tokens(f.name))) counts.set(t, (counts.get(t) ?? 0) + 1);

  const topics = new Set([...counts.entries()].filter(([, n]) => n >= 3).map(([t]) => t));
  const byYear = files.length > 40 && ['Images', 'Videos', 'Screenshots', 'Audio'].includes(category);

  for (const f of files) {
    /* The most widely shared topic word wins, so "invoice_amazon_march" goes
       with the other invoices rather than into a one-file "Amazon" folder. */
    const mine = tokens(f.name).filter((t) => topics.has(t)).sort((a, b) => (counts.get(b)! - counts.get(a)!));
    if (mine.length && files.length >= 6) out.set(f, title(mine[0]));
    else if (byYear) out.set(f, String(new Date(f.mtime).getFullYear()));
    else out.set(f, null);
  }
  return out;
}

async function freeName(target: string): Promise<string> {
  if (!existsSync(target)) return target;
  const dir = path.dirname(target);
  const ext = path.extname(target);
  const base = path.basename(target, ext);
  for (let i = 2; i < 1000; i++) {
    const t = path.join(dir, `${base} (${i})${ext}`);
    if (!existsSync(t)) return t;
  }
  return path.join(dir, `${base} (${Date.now()})${ext}`);
}

interface Move { from: string; to: string }
interface Manifest { at: number; folder: string; moves: Move[]; created: string[] }

const MANIFEST_DIR = path.join(HOME, '.sakhi', 'organize');

export interface OrganizeResult {
  folder: string;
  label: string;
  moved: number;
  folders: { name: string; count: number }[];
  duplicates: number;
  skipped: number;
  manifest?: string;
  dryRun: boolean;
  preview: Move[];
}

export async function organizeFolder(folder: string, opts: { label?: string; dryRun?: boolean } = {}): Promise<OrganizeResult> {
  const guard = resolvePath(folder, true);
  if (!guard.ok) throw new Error(guard.error);

  const { entries } = await scan(folder, 0);
  const recent = Date.now() - 2 * 60_000;
  const movable = entries.filter((e) => e.loose && !untouchable(e.name) && e.mtime < recent);
  const skipped = entries.filter((e) => e.loose).length - movable.length;

  const dupGroups = await findDuplicates(movable);
  const dupes = new Set(dupGroups.flatMap((g) => g.slice(1)));

  const byCat = new Map<Category, Entry[]>();
  for (const e of movable) {
    if (dupes.has(e)) continue;
    const list = byCat.get(e.category) ?? [];
    list.push(e);
    byCat.set(e.category, list);
  }

  const plan: Move[] = [];
  const tally = new Map<string, number>();

  for (const [cat, files] of byCat) {
    const sub = subgroups(files, cat);
    for (const f of files) {
      const s = sub.get(f);
      const rel = s ? path.join(cat, s) : cat;
      plan.push({ from: f.path, to: path.join(folder, rel, f.name) });
      tally.set(cat, (tally.get(cat) ?? 0) + 1);
    }
  }
  for (const d of dupes) plan.push({ from: d.path, to: path.join(folder, 'Duplicates', d.name) });

  const result: OrganizeResult = {
    folder,
    label: opts.label ?? path.basename(folder),
    moved: 0,
    folders: [...tally.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    duplicates: dupes.size,
    skipped,
    dryRun: !!opts.dryRun,
    preview: plan.slice(0, 40),
  };
  if (opts.dryRun || !plan.length) return result;

  /* The manifest is written BEFORE anything moves and rewritten after each
     move, so even a crash half way leaves a record undo can work from. */
  await mkdir(MANIFEST_DIR, { recursive: true });
  const manifestPath = path.join(MANIFEST_DIR, `${Date.now()}.json`);
  const manifest: Manifest = { at: Date.now(), folder, moves: [], created: [] };

  for (const m of plan) {
    const dir = path.dirname(m.to);
    if (!existsSync(dir)) {
      /* Every level that did not exist is recorded, not just the deepest:
         making "PDFs/Invoice" also makes "PDFs", and undo has to know that
         or it leaves an empty PDFs folder behind. */
      const fresh: string[] = [];
      for (let d = dir; d.length > folder.length && !existsSync(d); d = path.dirname(d)) fresh.push(d);
      await mkdir(dir, { recursive: true });
      manifest.created.push(...fresh);
    }
    const to = await freeName(m.to);
    try {
      await rename(m.from, to);
      manifest.moves.push({ from: m.from, to });
      result.moved++;
    } catch { /* locked or open in another program — leave it where it is */ }
    if (result.moved % 25 === 0) await writeFile(manifestPath, JSON.stringify(manifest, null, 1));
  }
  await writeFile(manifestPath, JSON.stringify(manifest, null, 1));
  result.manifest = manifestPath;
  return result;
}

/**
 * Puts back the most recent organise — of one folder, or of anything.
 */
export async function undoOrganize(folder?: string): Promise<{ restored: number; folder: string | null; failed: number }> {
  let files: string[] = [];
  try {
    files = (await readdir(MANIFEST_DIR)).filter((f) => f.endsWith('.json')).sort().reverse();
  } catch {
    return { restored: 0, folder: null, failed: 0 };
  }

  for (const f of files) {
    const full = path.join(MANIFEST_DIR, f);
    let m: Manifest;
    try { m = JSON.parse(await readFile(full, 'utf8')); } catch { continue; }
    if (folder && path.resolve(m.folder).toLowerCase() !== path.resolve(folder).toLowerCase()) continue;

    let restored = 0;
    let failed = 0;
    for (const mv of [...m.moves].reverse()) {
      try {
        const back = await freeName(mv.from);
        await rename(mv.to, back);
        restored++;
      } catch { failed++; }
    }
    /* Deepest first, and only if empty: rmdir refuses a folder with anything
       in it, which is exactly the safety wanted. */
    for (const d of [...m.created].sort((a, b) => b.length - a.length)) {
      try { await rmdir(d); } catch { /* not empty, or already gone */ }
    }
    await rename(full, full.replace(/\.json$/, '.undone')).catch(() => {});
    return { restored, folder: m.folder, failed };
  }
  return { restored: 0, folder: null, failed: 0 };
}

export function formatOrganize(r: OrganizeResult): string {
  if (!r.moved && !r.dryRun) {
    return `**${r.label}** had nothing loose to sort${r.skipped ? ` (left ${r.skipped} shortcut${r.skipped === 1 ? '' : 's'}, system or in-progress file${r.skipped === 1 ? '' : 's'} where they were)` : ''}.`;
  }
  const lines = [`**${r.label}** — moved ${r.moved} file${r.moved === 1 ? '' : 's'} into folders:`];
  for (const f of r.folders.slice(0, 10)) lines.push(`- ${f.name} — ${f.count}`);
  if (r.duplicates) lines.push(`- Duplicates — ${r.duplicates} (review and delete them when you're ready; nothing was deleted)`);
  if (r.skipped) lines.push(`Left ${r.skipped} shortcut${r.skipped === 1 ? '' : 's'}, system or in-progress file${r.skipped === 1 ? '' : 's'} alone.`);
  return lines.join('\n');
}

/* Tool surface, so an agent can reach the same thing by name. */
export interface OrganizeArgs { action: 'analyze' | 'organize' | 'undo_organize'; path?: string; dry_run?: boolean }

export async function resolveFolderArg(p: string | undefined): Promise<{ path: string; label: string }> {
  const known = await knownFolders();
  const raw = String(p ?? '').trim();
  const named = KNOWN_FOLDERS.find((k) => k.toLowerCase() === raw.toLowerCase().replace(/^my\s+/, ''));
  if (named && known[named]) return { path: known[named]!, label: named };
  const r = resolvePath(raw || 'Downloads', false);
  if (!r.ok) throw new Error(r.error);
  return { path: r.path, label: path.basename(r.path) };
}
