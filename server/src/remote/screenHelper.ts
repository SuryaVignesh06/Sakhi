import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const run = promisify(execFile);

/**
 * The fast path for live screen frames: one long-lived native helper that
 * captures on demand, instead of spawning PowerShell per frame.
 *
 * Spawning `powershell -File capture.ps1` for every frame costs ~385ms of
 * process startup — a hard ceiling of ~2.5fps that felt like lag. The capture
 * itself (a GDI BitBlt + JPEG encode) is ~30ms. So the win is to pay the
 * startup once: a tiny C# program, compiled at first use with the .NET
 * compiler that ships in every Windows, sits running and answers each request
 * over a pipe. That turns ~2.5fps into ~25-30fps.
 *
 * It is compiled, not a script, so it is not AMSI-scanned the way the
 * PowerShell path is — but a compiled unsigned binary is what Smart App
 * Control blocks, so on a machine with SAC on this helper will not spawn and
 * the caller falls back to the PowerShell capture (which SAC also blocks, but
 * that is the caller's problem to report, not this module's). Every failure
 * here is silent and returns {@link NoHelper} so the caller can fall back.
 */

/** Thrown when the fast helper cannot be used at all; the caller falls back. */
export class NoHelper extends Error {
  constructor() { super('screen helper unavailable'); this.name = 'NoHelper'; }
}

/* The helper. Reads "<width> <quality>\n" lines on stdin; for each, writes a
   frame to stdout as [int32 width][int32 height][int32 len][len bytes JPEG],
   all big-endian. A len of -1 signals a capture error for that request. */
const HELPER_SOURCE = `using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Windows.Forms;
using System.IO;
using System.Runtime.InteropServices;

class SakhiScreen {
  // Become DPI-aware before touching the screen. On a display scaled above 100%
  // an unaware process captures only the top-left corner (a quarter of the
  // screen at 200%), because it measures physical pixels but copies in the
  // smaller virtualised space. Per-monitor-v2 makes both agree in real pixels.
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("shcore.dll")] static extern int SetProcessDpiAwareness(int v);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  static void EnableDpi() {
    try { if (SetProcessDpiAwarenessContext((IntPtr)(-4))) return; } catch {}
    try { SetProcessDpiAwareness(2); return; } catch {}
    try { SetProcessDPIAware(); } catch {}
  }
  static ImageCodecInfo Jpeg() {
    foreach (var e in ImageCodecInfo.GetImageEncoders()) if (e.MimeType == "image/jpeg") return e;
    return null;
  }
  static byte[] Grab(int width, int quality, out int ow, out int oh) {
    var b = Screen.PrimaryScreen.Bounds;
    var shot = new Bitmap(b.Width, b.Height, PixelFormat.Format24bppRgb);
    using (var g = Graphics.FromImage(shot)) {
      g.CopyFromScreen(b.Location, Point.Empty, b.Size);
      try { var cp = Cursor.Position; using (var pen = new Pen(Color.White, 2)) g.DrawEllipse(pen, cp.X - 7, cp.Y - 7, 14, 14); } catch {}
    }
    Image img = shot;
    if (width > 0 && width < b.Width) {
      int h = (int)Math.Round(b.Height * (double)width / b.Width);
      var rs = new Bitmap(width, h, PixelFormat.Format24bppRgb);
      using (var rg = Graphics.FromImage(rs)) {
        // Downscaling a 5-megapixel grab is the single most expensive step in a
        // frame, and the default compositing/smoothing settings pay for quality
        // nobody can see on a phone. SourceCopy skips alpha blending entirely
        // and the HighSpeed modes cut the per-pixel work, which is most of the
        // difference between a mirror that feels live and one that stutters.
        rg.CompositingMode = System.Drawing.Drawing2D.CompositingMode.SourceCopy;
        rg.CompositingQuality = System.Drawing.Drawing2D.CompositingQuality.HighSpeed;
        rg.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.Bilinear;
        rg.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.None;
        rg.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.Half;
        rg.DrawImage(shot, 0, 0, width, h);
      }
      img = rs; shot.Dispose();
    }
    // Report the SCREEN dimensions, not the downscaled image's. The phone maps
    // taps as a fraction of these, and the desktop turns that fraction into a
    // cursor position against its real resolution — so this must be the real
    // screen size, or every tap lands compressed toward the top-left.
    ow = b.Width; oh = b.Height;
    var ms = new MemoryStream();
    var ep = new EncoderParameters(1);
    ep.Param[0] = new EncoderParameter(Encoder.Quality, (long)quality);
    img.Save(ms, Jpeg(), ep); img.Dispose();
    return ms.ToArray();
  }
  static void WriteInt(Stream s, int v) {
    s.Write(new byte[] { (byte)(v >> 24), (byte)(v >> 16), (byte)(v >> 8), (byte)v }, 0, 4);
  }
  static int Main() {
    EnableDpi();
    var stdout = Console.OpenStandardOutput();
    var stdin = Console.In;
    string line;
    while ((line = stdin.ReadLine()) != null) {
      var parts = line.Split(' ');
      int w = 0, q = 45;
      if (parts.Length > 0) int.TryParse(parts[0], out w);
      if (parts.Length > 1) int.TryParse(parts[1], out q);
      try {
        int ow, oh; var jpg = Grab(w, q, out ow, out oh);
        WriteInt(stdout, ow); WriteInt(stdout, oh); WriteInt(stdout, jpg.Length);
        stdout.Write(jpg, 0, jpg.Length); stdout.Flush();
      } catch (Exception) {
        WriteInt(stdout, 0); WriteInt(stdout, 0); WriteInt(stdout, -1); stdout.Flush();
      }
    }
    return 0;
  }
}
`;

/** The .NET Framework C# compiler, present on every Windows. */
function findCsc(): string | null {
  for (const base of [
    'C:\\Windows\\Microsoft.NET\\Framework64',
    'C:\\Windows\\Microsoft.NET\\Framework',
  ]) {
    try {
      const versions = fs.readdirSync(base).filter((d) => d.startsWith('v4.')).sort().reverse();
      for (const v of versions) {
        const p = path.join(base, v, 'csc.exe');
        if (fs.existsSync(p)) return p;
      }
    } catch { /* directory not present */ }
  }
  return null;
}

interface Pending {
  resolve: (f: { b64: string; sw: number; sh: number }) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

class ScreenHelper {
  private proc: ChildProcess | null = null;
  private compiled: Promise<string | null> | null = null;
  private buf: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private pending: Pending | null = null;
  /** Set once when the helper can never work here (no compiler, spawn refused). */
  private disabled = false;

  available(): boolean { return process.platform === 'win32' && !this.disabled; }

  private ensureExe(): Promise<string | null> {
    if (!this.compiled) {
      this.compiled = (async () => {
        const csc = findCsc();
        if (!csc) return null;
        const dir = path.resolve(process.cwd(), '.data');
        await fsp.mkdir(dir, { recursive: true });
        const cs = path.join(dir, 'sakhi-screen.cs');
        const exe = path.join(dir, 'sakhi-screen.exe');
        await fsp.writeFile(cs, HELPER_SOURCE, 'utf8');
        try {
          await run(csc, [
            '-nologo', '-optimize', '-target:exe', `-out:${exe}`,
            '-reference:System.Drawing.dll', '-reference:System.Windows.Forms.dll', cs,
          ], { windowsHide: true, timeout: 30_000 });
        } catch { return null; }
        return fs.existsSync(exe) ? exe : null;
      })().catch(() => null);
    }
    return this.compiled;
  }

  private async ensureProc(): Promise<ChildProcess | null> {
    if (this.proc && !this.proc.killed && this.proc.exitCode === null) return this.proc;
    const exe = await this.ensureExe();
    if (!exe) { this.disabled = true; return null; }
    let p: ChildProcess;
    try {
      p = spawn(exe, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch {
      /* Spawn refused (e.g. Smart App Control). Never worth retrying. */
      this.disabled = true;
      return null;
    }
    this.buf = Buffer.alloc(0);
    p.stdout?.on('data', (chunk: Buffer) => this.onData(chunk));
    p.on('exit', () => { this.proc = null; this.failPending(new Error('screen helper exited')); });
    p.on('error', () => { this.proc = null; });
    /* A process that dies on its very first launch (started, then exited
       before answering) is treated by the caller's fallback; we do not disable
       it, because a crash is not the same as "cannot run here". */
    this.proc = p;
    return p;
  }

  private onData(chunk: Buffer) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    while (this.buf.length >= 12) {
      const sw = this.buf.readInt32BE(0);
      const sh = this.buf.readInt32BE(4);
      const len = this.buf.readInt32BE(8);
      if (len < 0) { this.buf = this.buf.subarray(12); this.failPending(new Error('capture failed')); continue; }
      if (this.buf.length < 12 + len) break;
      const jpg = this.buf.subarray(12, 12 + len);
      this.buf = this.buf.subarray(12 + len);
      const p = this.pending;
      this.pending = null;
      if (p) { clearTimeout(p.timer); p.resolve({ b64: jpg.toString('base64'), sw, sh }); }
    }
  }

  private failPending(err: Error) {
    const p = this.pending;
    this.pending = null;
    if (p) { clearTimeout(p.timer); p.reject(err); }
  }

  /**
   * One frame. Callers are serial (the phone requests the next only after the
   * last resolves), so a request arriving while one is pending is a bug, not a
   * queue — it rejects rather than interleaving two frames on the pipe.
   */
  async frame(width: number, quality: number): Promise<{ b64: string; sw: number; sh: number }> {
    if (!this.available()) throw new NoHelper();
    const proc = await this.ensureProc();
    if (!proc || !proc.stdin) throw new NoHelper();
    if (this.pending) throw new Error('screen helper busy');
    const w = Math.max(0, Math.round(width));
    const q = Math.max(20, Math.min(90, Math.round(quality)));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.failPending(new Error('screen helper timed out'));
        try { proc.kill(); } catch { /* already gone */ }
        this.proc = null;
      }, 6_000);
      this.pending = { resolve, reject, timer };
      try { proc.stdin!.write(`${w} ${q}\n`); }
      catch (e) { this.failPending(e as Error); }
    });
  }

  stop() {
    this.failPending(new Error('stopped'));
    try { this.proc?.kill(); } catch { /* already gone */ }
    this.proc = null;
  }
}

export const screenHelper = new ScreenHelper();
