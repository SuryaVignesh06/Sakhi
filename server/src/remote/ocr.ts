import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OcrLine } from '../computerUse/pixelControls.js';
import { keepFullSpeed } from '../system/fullSpeed.js';

/**
 * Windows' own text recognition, kept running.
 *
 * Reading text off the screen is what most "read this" and "click Save"
 * requests come down to, and Windows ships an OCR engine that does it on the
 * device, with a box for every word. Started fresh each time it costs about
 * 1.4 s (PowerShell plus WinRT loading, measured); kept open, a full screen
 * takes a few hundred milliseconds. Nothing leaves the machine.
 *
 * One request at a time, in order. A request that takes too long kills the
 * worker; the next one starts a new worker.
 */

const IS_WIN = process.platform === 'win32';

const LOOP = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation${'`'}1' })[0]
function Await($op, $t) { $job = $asTask.MakeGenericMethod($t).Invoke($null, @($op)); $job.Wait(-1) | Out-Null; $job.Result }
[Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
[Console]::WriteLine('READY')
while ($true) {
  $path = [Console]::In.ReadLine()
  if ($null -eq $path -or $path -eq 'quit') { break }
  try {
    if ($null -eq $engine) { throw 'No installed OCR language' }
    $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
    $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    try {
      $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
      $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
      try {
        $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
        $lines = @($result.Lines | ForEach-Object {
          @{text=$_.Text; words=@($_.Words | ForEach-Object { @{text=$_.Text; x=$_.BoundingRect.X; y=$_.BoundingRect.Y; w=$_.BoundingRect.Width; h=$_.BoundingRect.Height} })}
        })
        [Console]::WriteLine('OCR:' + (@{ok=$true; lines=$lines; angle=$result.TextAngle; width=$bitmap.PixelWidth; height=$bitmap.PixelHeight} | ConvertTo-Json -Depth 6 -Compress))
      } finally { $bitmap.Dispose() }
    } finally { $stream.Dispose() }
  } catch { [Console]::WriteLine('OCR:{"ok":false}') }
}
`;

type Job = { path: string; resolve: (lines: OcrLine[] | null) => void; timer?: NodeJS.Timeout };

class OcrWorker {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<boolean> | null = null;
  private queue: Job[] = [];
  private current: Job | null = null;
  private buffer = '';
  private dir: Promise<string> | null = null;
  private seq = 0;

  private folder(): Promise<string> {
    return this.dir ??= mkdtemp(join(tmpdir(), 'sakhi-ocr-'));
  }

  private start(): Promise<boolean> {
    if (this.ready) return this.ready;
    this.ready = this.folder().then(async (dir) => {
      const script = join(dir, 'ocr-loop.ps1');
      await writeFile(script, LOOP, 'utf8');
      return script;
    }).then((script) => new Promise<boolean>((resolve) => {
      let proc: ChildProcessWithoutNullStreams;
      try {
        /* Run from a file, so the script's own stdin reads are the only reader of stdin. */
        proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
          { windowsHide: true, stdio: 'pipe' });
      } catch { resolve(false); return; }
      this.proc = proc;
      if (proc.pid) keepFullSpeed(proc.pid);
      const give = setTimeout(() => { resolve(false); this.stop(); }, 15_000);
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk: string) => {
        this.buffer += chunk;
        let nl: number;
        while ((nl = this.buffer.indexOf('\n')) >= 0) {
          const line = this.buffer.slice(0, nl).trim();
          this.buffer = this.buffer.slice(nl + 1);
          if (line === 'READY') { clearTimeout(give); resolve(true); continue; }
          if (line.startsWith('OCR:')) this.finish(line.slice(4));
        }
      });
      proc.stderr.on('data', () => { /* PowerShell progress noise */ });
      proc.on('exit', () => {
        clearTimeout(give);
        resolve(false);
        if (this.proc === proc) { this.proc = null; this.ready = null; this.buffer = ''; }
        this.current?.resolve(null);
        this.current = null;
        this.pump();
      });
    }), () => false);
    return this.ready;
  }

  private stop() {
    try { this.proc?.kill(); } catch { /* already gone */ }
    this.proc = null;
    this.ready = null;
  }

  private finish(json: string) {
    const job = this.current;
    this.current = null;
    if (job) {
      clearTimeout(job.timer);
      try {
        const r = JSON.parse(json);
        job.resolve(r.ok && Array.isArray(r.lines) ? restoreOcrCoordinates(r.lines, r.angle, r.width, r.height) : null);
      } catch { job.resolve(null); }
    }
    this.pump();
  }

  private async pump() {
    if (this.current || !this.queue.length) return;
    const job = this.queue.shift()!;
    this.current = job;
    if (!await this.start() || !this.proc) { this.current = null; job.resolve(null); this.pump(); return; }
    job.timer = setTimeout(() => {
      /* Stuck on one picture: the next request gets a fresh worker. */
      if (this.current === job) { this.current = null; job.resolve(null); this.stop(); }
    }, 8_000);
    this.proc.stdin.write(`${job.path}\n`);
  }

  async read(image: Buffer, ext: 'jpg' | 'png' = 'jpg'): Promise<OcrLine[] | null> {
    if (!IS_WIN) return null;
    const dir = await this.folder();
    const path = join(dir, `f${++this.seq % 8}.${ext}`);
    await writeFile(path, image);
    return new Promise<OcrLine[] | null>((resolve) => {
      this.queue.push({ path, resolve });
      void this.pump();
    });
  }

  /** Loads the engine ahead of the first read. */
  warm() { if (IS_WIN) void this.start(); }

  async close() {
    try { this.proc?.stdin.write('quit\n'); } catch { /* gone */ }
    this.stop();
    if (this.dir) await rm(await this.dir, { recursive: true, force: true }).catch(() => {});
  }
}

export const ocr = new OcrWorker();

/** WinRT reports boxes on its deskewed image. Rotate them clockwise around
 * the original image center before using them as screen coordinates.
 * https://learn.microsoft.com/en-us/uwp/api/windows.media.ocr.ocrresult.textangle */
export function restoreOcrCoordinates(lines: OcrLine[], angle: number | null, width: number, height: number): OcrLine[] {
  if (!angle || !Number.isFinite(angle) || !(width > 0 && height > 0)) return lines;
  const radians = angle * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians);
  return lines.map(line => ({ ...line, words: line.words.map(word => {
    const points = [[word.x, word.y], [word.x + word.w, word.y], [word.x, word.y + word.h], [word.x + word.w, word.y + word.h]]
      .map(([x, y]) => ({ x: width / 2 + (x - width / 2) * cos - (y - height / 2) * sin,
        y: height / 2 + (x - width / 2) * sin + (y - height / 2) * cos }));
    const x = Math.min(...points.map(p => p.x)), y = Math.min(...points.map(p => p.y));
    return { ...word, x, y, w: Math.max(...points.map(p => p.x)) - x, h: Math.max(...points.map(p => p.y)) - y };
  }) }));
}

/** Plain text of the lines, top to bottom, as the screen reads. */
export function ocrText(lines: OcrLine[]): string {
  return lines.map((l) => l.text).join('\n');
}

const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export interface TextHit { text: string; x: number; y: number; w: number; h: number; exact: boolean }

/**
 * Where `target` is written on the screen, in image pixels.
 *
 * Matches a run of consecutive words in one line. Exact runs beat a line that
 * merely contains the words; several equally good matches return all of them
 * so the caller can refuse to guess.
 */
export function findText(lines: OcrLine[], target: string): TextHit[] {
  const want = norm(target).split(' ').filter(Boolean);
  if (!want.length) return [];
  const hits: TextHit[] = [];
  for (const line of lines) {
    const words = line.words.map((w) => ({ ...w, n: norm(w.text) })).filter((w) => w.n);
    for (let i = 0; i + want.length <= words.length; i++) {
      const run = words.slice(i, i + want.length);
      if (!run.every((w, k) => w.n === want[k] || (k === want.length - 1 && want[k].length >= 3 && w.n.startsWith(want[k])))) continue;
      const x0 = Math.min(...run.map((w) => w.x)), y0 = Math.min(...run.map((w) => w.y));
      const x1 = Math.max(...run.map((w) => w.x + w.w)), y1 = Math.max(...run.map((w) => w.y + w.h));
      hits.push({ text: run.map((w) => w.text).join(' '), x: x0, y: y0, w: x1 - x0, h: y1 - y0,
        exact: words.length === want.length });
    }
  }
  const exact = hits.filter((h) => h.exact);
  return exact.length ? exact : hits;
}
