import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { FULL_SPEED_CS } from '../system/fullSpeed.js';
import { promisify } from 'node:util';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const run = promisify(execFile);

/**
 * The fast path for live screen frames: one long-lived native helper, instead
 * of spawning PowerShell per frame.
 *
 * Spawning `powershell -File capture.ps1` for every frame costs ~385ms of
 * process startup. So a tiny C# program, compiled at first use with the .NET
 * compiler that ships in every Windows, sits running and answers each request
 * over a pipe.
 *
 * How it captures matters as much. Copying a 2880×1800 screen through GDI and
 * shrinking it on the CPU measured ~92ms a frame here — a ceiling of ~10fps
 * before a byte crossed the wifi, which is what made the mirror lag. The
 * helper now uses DXGI desktop duplication: Windows hands over the desktop as
 * a GPU texture only when something on it changed, the GPU shrinks it (a mip
 * chain — an exact box filter, kind to text), and only the small image comes
 * back to the CPU. Measured: ~2ms for 1440×900, ~1ms for 720×450, plus ~3ms
 * of JPEG. Where duplication is unavailable (remote desktop sessions, a
 * rotated screen, odd drivers) it falls back to GDI, into reused buffers —
 * still about twice as fast as before.
 *
 * It can also WAIT for a change ("<w> <q> <waitMs>"): the mirror asks for the
 * next frame and the answer comes the moment the screen (or the pointer)
 * moves, or as "unchanged" when nothing did — so a still screen costs nothing
 * and a moving one is sent as soon as it moves.
 *
 * It is compiled, not a script, so it is not AMSI-scanned the way the
 * PowerShell path is — but a compiled unsigned binary is what Smart App
 * Control blocks, so there this helper will not spawn and the caller falls
 * back to the PowerShell capture. Every failure here is silent and returns
 * {@link NoHelper} so the caller can fall back.
 */

/** Thrown when the fast helper cannot be used at all; the caller falls back. */
export class NoHelper extends Error {
  constructor() { super('screen helper unavailable'); this.name = 'NoHelper'; }
}

/* The helper. Reads "<width> <quality> [waitMs]" lines on stdin; for each,
   writes [int32 screenWidth][int32 screenHeight][int32 len][len bytes JPEG],
   big-endian. len 0 = nothing changed within waitMs; len -1 = capture failed. */
const HELPER_SOURCE = String.raw`using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

class SakhiScreen {
${FULL_SPEED_CS}
  // Become DPI-aware before touching the screen. On a display scaled above 100%
  // an unaware process sees only part of it, and desktop duplication refuses
  // to run at all. Per-monitor-v2 makes everything agree in real pixels.
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("shcore.dll")] static extern int SetProcessDpiAwareness(int v);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  static void EnableDpi() {
    try { if (SetProcessDpiAwarenessContext((IntPtr)(-4))) return; } catch {}
    try { SetProcessDpiAwareness(2); return; } catch {}
    try { SetProcessDPIAware(); } catch {}
  }

  [DllImport("user32.dll")] static extern bool GetCursorPos(out PT p);
  public struct PT { public int X, Y; }
  static PT sentCursor = new PT { X = int.MinValue, Y = int.MinValue };
  static PT Cursor() {
    PT p;
    if (!GetCursorPos(out p)) { p.X = int.MinValue; p.Y = int.MinValue; }
    return p;
  }
  public static bool CursorMoved() { var p = Cursor(); return p.X != sentCursor.X || p.Y != sentCursor.Y; }
  public static void Sent() { sentCursor = Cursor(); }

  // The pointer, drawn as a ring a phone can see: white on a dark halo.
  // The primary screen's top-left is (0,0), so its pixels need only scaling.
  public static void DrawCursor(Bitmap img, double k) {
    var p = Cursor();
    if (p.X == int.MinValue) return;
    float cx = (float)(p.X * k), cy = (float)(p.Y * k), r = 7f;
    if (cx < -r || cy < -r || cx > img.Width + r || cy > img.Height + r) return;
    using (var g = Graphics.FromImage(img)) {
      g.SmoothingMode = SmoothingMode.AntiAlias;
      using (var dark = new Pen(Color.FromArgb(150, 0, 0, 0), 4f)) g.DrawEllipse(dark, cx - r, cy - r, 2 * r, 2 * r);
      using (var pen = new Pen(Color.White, 2f)) g.DrawEllipse(pen, cx - r, cy - r, 2 * r, 2 * r);
    }
  }

  static ImageCodecInfo codec;
  public static byte[] Encode(Image img, int q) {
    var ms = new MemoryStream();
    var ep = new EncoderParameters(1);
    ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)q);
    img.Save(ms, codec, ep);
    return ms.ToArray();
  }

  public static Bitmap Scale(Image src, int w) {
    int h = Math.Max(1, (int)Math.Round(src.Height * (double)w / src.Width));
    var dst = new Bitmap(w, h, PixelFormat.Format24bppRgb);
    using (var g = Graphics.FromImage(dst)) {
      g.CompositingMode = CompositingMode.SourceCopy;
      g.CompositingQuality = CompositingQuality.HighSpeed;
      g.InterpolationMode = InterpolationMode.Bilinear;
      g.SmoothingMode = SmoothingMode.None;
      g.PixelOffsetMode = PixelOffsetMode.Half;
      g.DrawImage(src, 0, 0, w, h);
    }
    return dst;
  }

  static Dup dup;
  static int dupRetryAt = 0;
  static Gdi gdi = new Gdi();

  // Duplication first; GDI when it is unavailable. A lost duplication (the
  // desktop switched: UAC, lock, a resolution change) is rebuilt at once; one
  // that cannot be built is retried every few seconds.
  static bool Capture(int w, int q, int wait, out byte[] jpg, out int sw, out int sh) {
    if (dup == null && Environment.TickCount - dupRetryAt >= 0) {
      try { dup = new Dup(); } catch { dup = null; dupRetryAt = Environment.TickCount + 5000; }
    }
    if (dup != null) {
      try { return dup.Frame(w, q, wait, out jpg, out sw, out sh); }
      catch (DupLost) { dup.Dispose(); dup = null; dupRetryAt = Environment.TickCount; }
      catch { dup.Dispose(); dup = null; dupRetryAt = Environment.TickCount + 5000; }
    }
    return gdi.Frame(w, q, wait, out jpg, out sw, out sh);
  }

  static void WriteInt(Stream s, int v) {
    s.Write(new byte[] { (byte)(v >> 24), (byte)(v >> 16), (byte)(v >> 8), (byte)v }, 0, 4);
  }

  static int Main() {
    FullSpeed();
    EnableDpi();
    foreach (var e in ImageCodecInfo.GetImageEncoders()) if (e.MimeType == "image/jpeg") codec = e;
    var stdout = Console.OpenStandardOutput();
    var stdin = Console.In;
    string line;
    while ((line = stdin.ReadLine()) != null) {
      var parts = line.Split(' ');
      int w = 0, q = 45, wait = 0;
      if (parts.Length > 0) int.TryParse(parts[0], out w);
      if (parts.Length > 1) int.TryParse(parts[1], out q);
      if (parts.Length > 2) int.TryParse(parts[2], out wait);
      try {
        byte[] jpg; int sw, sh;
        bool fresh = Capture(w, q, wait, out jpg, out sw, out sh);
        WriteInt(stdout, sw); WriteInt(stdout, sh);
        if (!fresh || jpg == null) { WriteInt(stdout, 0); }
        else { WriteInt(stdout, jpg.Length); stdout.Write(jpg, 0, jpg.Length); }
        stdout.Flush();
      } catch (Exception) {
        WriteInt(stdout, 0); WriteInt(stdout, 0); WriteInt(stdout, -1); stdout.Flush();
      }
    }
    return 0;
  }
}

class DupLost : Exception {}

// DXGI desktop duplication, called through the COM vtables directly (the
// indices are from the Windows SDK headers), so no wrapper library is needed.
class Dup : IDisposable {
  [DllImport("dxgi.dll")] static extern int CreateDXGIFactory1(ref Guid riid, out IntPtr f);
  [DllImport("d3d11.dll")] static extern int D3D11CreateDevice(IntPtr adapter, int driverType, IntPtr software, uint flags, IntPtr levels, uint nLevels, uint sdk, out IntPtr device, out int level, out IntPtr ctx);

  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int EnumFn(IntPtr self, uint i, out IntPtr o);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int DescFn(IntPtr self, IntPtr desc);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int DupFn(IntPtr self, IntPtr device, out IntPtr dup);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int AcquireFn(IntPtr self, uint timeout, IntPtr info, out IntPtr res);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int HrFn(IntPtr self);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int CreateTexFn(IntPtr self, IntPtr desc, IntPtr init, out IntPtr tex);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int CreateSrvFn(IntPtr self, IntPtr res, IntPtr desc, out IntPtr srv);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int MapFn(IntPtr self, IntPtr res, uint sub, int type, uint flags, IntPtr mapped);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void UnmapFn(IntPtr self, IntPtr res, uint sub);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void CopySubFn(IntPtr self, IntPtr dst, uint dstSub, uint x, uint y, uint z, IntPtr src, uint srcSub, IntPtr box);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void SrvFn(IntPtr self, IntPtr srv);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void TexDescFn(IntPtr self, IntPtr desc);

  static T F<T>(IntPtr o, int i) where T : class {
    return (T)(object)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(Marshal.ReadIntPtr(o), i * IntPtr.Size), typeof(T));
  }
  static IntPtr QI(IntPtr o, string iid) {
    var g = new Guid(iid); IntPtr r;
    int hr = Marshal.QueryInterface(o, ref g, out r);
    if (hr < 0) throw new Exception("QueryInterface " + hr);
    return r;
  }
  static void Check(int hr) { if (hr < 0) throw new Exception("DXGI 0x" + hr.ToString("X8")); }
  static void Rel(IntPtr p) { if (p != IntPtr.Zero) Marshal.Release(p); }

  const int WAIT_TIMEOUT = unchecked((int)0x887A0027);
  const int ACCESS_LOST = unchecked((int)0x887A0026);
  const string TEX2D = "6f15aaf2-d208-4e89-9ab4-489535d34f9c";

  IntPtr device, ctx, dup, mip, srv;
  IntPtr[] stage = new IntPtr[8];
  int W, H, fmt, levels;
  bool haveImage, mipsDirty;
  AcquireFn acquire; HrFn releaseFrame; CopySubFn copySub; SrvFn genMips; MapFn map; UnmapFn unmap; CreateTexFn createTex; CreateSrvFn createSrv;
  IntPtr info = Marshal.AllocHGlobal(64), td = Marshal.AllocHGlobal(64), mapped = Marshal.AllocHGlobal(32);

  public Dup() {
    var gf = new Guid("770aae78-f26f-4dba-a829-253c83d1b387");
    IntPtr factory; Check(CreateDXGIFactory1(ref gf, out factory));
    IntPtr adapter = IntPtr.Zero, output = IntPtr.Zero;
    IntPtr desc = Marshal.AllocHGlobal(256);
    try {
      var enumAdapters = F<EnumFn>(factory, 12);
      for (uint a = 0; output == IntPtr.Zero; a++) {
        IntPtr ad; if (enumAdapters(factory, a, out ad) < 0) break;
        var enumOutputs = F<EnumFn>(ad, 7);
        for (uint o = 0; output == IntPtr.Zero; o++) {
          IntPtr op; if (enumOutputs(ad, o, out op) < 0) break;
          F<DescFn>(op, 7)(op, desc);
          int left = Marshal.ReadInt32(desc, 64), top = Marshal.ReadInt32(desc, 68), rot = Marshal.ReadInt32(desc, 84);
          // The primary screen, unrotated (a rotated one comes back sideways).
          if (left == 0 && top == 0 && (rot == 0 || rot == 1)) output = op; else Rel(op);
        }
        if (output != IntPtr.Zero) adapter = ad; else Rel(ad);
      }
    } finally { Marshal.FreeHGlobal(desc); Rel(factory); }
    if (output == IntPtr.Zero) throw new Exception("no primary output");
    try {
      int level;
      // The device must live on the adapter that drives the screen.
      Check(D3D11CreateDevice(adapter, 0, IntPtr.Zero, 0x20, IntPtr.Zero, 0, 7, out device, out level, out ctx));
      IntPtr out1 = QI(output, "00cddea8-939b-4b83-a340-a685226666cc");
      try { Check(F<DupFn>(out1, 22)(out1, device, out dup)); } finally { Rel(out1); }
    } catch { Dispose(); throw; }
    finally { Rel(output); Rel(adapter); }
    acquire = F<AcquireFn>(dup, 8); releaseFrame = F<HrFn>(dup, 14);
    createTex = F<CreateTexFn>(device, 5); createSrv = F<CreateSrvFn>(device, 7);
    map = F<MapFn>(ctx, 14); unmap = F<UnmapFn>(ctx, 15); copySub = F<CopySubFn>(ctx, 46); genMips = F<SrvFn>(ctx, 54);
  }

  void TexDesc(int w, int h, int mips, int usage, int bind, int cpu, int misc) {
    for (int i = 0; i < 64; i++) Marshal.WriteByte(td, i, 0);
    Marshal.WriteInt32(td, 0, w); Marshal.WriteInt32(td, 4, h); Marshal.WriteInt32(td, 8, mips); Marshal.WriteInt32(td, 12, 1);
    Marshal.WriteInt32(td, 16, fmt); Marshal.WriteInt32(td, 20, 1); Marshal.WriteInt32(td, 28, usage);
    Marshal.WriteInt32(td, 32, bind); Marshal.WriteInt32(td, 36, cpu); Marshal.WriteInt32(td, 40, misc);
  }

  // The desktop texture's size and format decide the mip chain it is copied into.
  void Build(IntPtr tex) {
    F<TexDescFn>(tex, 10)(tex, td);
    W = Marshal.ReadInt32(td, 0); H = Marshal.ReadInt32(td, 4); fmt = Marshal.ReadInt32(td, 16);
    if (fmt != 87 && fmt != 91) throw new Exception("unexpected desktop format " + fmt);
    levels = 1;
    while (levels < 6 && (W >> levels) >= 320) levels++;
    TexDesc(W, H, levels, 0, 0x8 | 0x20, 0, 0x1);            // shader resource + render target, generate mips
    Check(createTex(device, td, IntPtr.Zero, out mip));
    Check(createSrv(device, mip, IntPtr.Zero, out srv));
  }

  // One look for new frames. True when the desktop picture itself changed
  // (a pointer-only update is not; the pointer is drawn by us).
  bool Pull(int timeout) {
    IntPtr res;
    int hr = acquire(dup, (uint)Math.Max(0, timeout), info, out res);
    if (hr == WAIT_TIMEOUT) return false;
    if (hr == ACCESS_LOST) throw new DupLost();
    Check(hr);
    bool image = false;
    try {
      if (Marshal.ReadInt64(info, 0) != 0) {
        IntPtr tex = QI(res, TEX2D);
        try {
          if (mip == IntPtr.Zero) Build(tex);
          copySub(ctx, mip, 0, 0, 0, 0, tex, 0, IntPtr.Zero);
          image = true; haveImage = true; mipsDirty = true;
        } finally { Rel(tex); }
      }
    } finally { Rel(res); releaseFrame(dup); }
    return image;
  }

  public bool Frame(int w, int q, int wait, out byte[] jpg, out int sw, out int sh) {
    jpg = null;
    bool changed = Pull(0);
    // A new duplication's first frame carries only the pointer; the picture
    // follows a few milliseconds later.
    if (!haveImage) {
      int until = Environment.TickCount + 700;
      while (!haveImage && Environment.TickCount - until < 0) Pull(100);
      if (!haveImage) throw new Exception("no first frame");
      changed = true;
    }
    if (wait > 0 && !changed) {
      int deadline = Environment.TickCount + wait;
      while (!changed) {
        if (SakhiScreen.CursorMoved()) { changed = true; break; }
        int left = deadline - Environment.TickCount;
        if (left <= 0) break;
        changed = Pull(Math.Min(left, 40));
      }
    }
    sw = W; sh = H;
    if (wait > 0 && !changed && !SakhiScreen.CursorMoved()) return false;

    // The smallest level at least ~85% of the width asked for.
    int L = 0;
    if (w > 0) for (int i = levels - 1; i >= 0; i--) if ((W >> i) >= w * 0.85) { L = i; break; }
    if (L > 0 && mipsDirty) { genMips(ctx, srv); mipsDirty = false; }
    int lw = Math.Max(1, W >> L), lh = Math.Max(1, H >> L);
    if (stage[L] == IntPtr.Zero) {
      TexDesc(lw, lh, 1, 3, 0, 0x20000, 0);                  // staging, CPU read
      Check(createTex(device, td, IntPtr.Zero, out stage[L]));
    }
    copySub(ctx, stage[L], 0, 0, 0, 0, mip, (uint)L, IntPtr.Zero);
    Check(map(ctx, stage[L], 0, 1, 0, mapped));
    try {
      IntPtr bits = Marshal.ReadIntPtr(mapped, 0);
      int pitch = Marshal.ReadInt32(mapped, IntPtr.Size);
      using (var view = new Bitmap(lw, lh, pitch, PixelFormat.Format32bppRgb, bits)) {
        if (w > 0 && lw > w * 1.15) {
          using (var small = SakhiScreen.Scale(view, w)) {
            SakhiScreen.DrawCursor(small, small.Width / (double)W);
            jpg = SakhiScreen.Encode(small, q);
          }
        } else {
          SakhiScreen.DrawCursor(view, lw / (double)W);
          jpg = SakhiScreen.Encode(view, q);
        }
      }
    } finally { unmap(ctx, stage[L], 0); }
    SakhiScreen.Sent();
    return true;
  }

  public void Dispose() {
    for (int i = 0; i < stage.Length; i++) { Rel(stage[i]); stage[i] = IntPtr.Zero; }
    Rel(srv); Rel(mip); Rel(dup); Rel(ctx); Rel(device);
    srv = mip = dup = ctx = device = IntPtr.Zero;
  }
}

// The fallback: GDI, into buffers kept between frames.
class Gdi {
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
  [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
  [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
  [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr o);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr o);
  [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr d, int x, int y, int w, int h, IntPtr s, int sx, int sy, int rop);
  [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr dc, ref BITMAPINFO bmi, uint usage, out IntPtr bits, IntPtr sec, uint off);
  [StructLayout(LayoutKind.Sequential)] struct BITMAPINFO { public int biSize, biWidth, biHeight; public short biPlanes, biBitCount; public int biCompression, biSizeImage, biXPelsPerMeter, biYPelsPerMeter, biClrUsed, biClrImportant; }

  IntPtr mdc, dib, bits, old;
  int W, H;
  Bitmap full;
  long lastSig = long.MinValue;

  void Ensure(int w, int h) {
    if (dib != IntPtr.Zero && w == W && h == H) return;
    Free();
    IntPtr sdc = GetDC(IntPtr.Zero);
    mdc = CreateCompatibleDC(sdc);
    ReleaseDC(IntPtr.Zero, sdc);
    var bmi = new BITMAPINFO { biSize = 40, biWidth = w, biHeight = -h, biPlanes = 1, biBitCount = 32 };
    dib = CreateDIBSection(mdc, ref bmi, 0, out bits, IntPtr.Zero, 0);
    if (dib == IntPtr.Zero) throw new Exception("no bitmap");
    old = SelectObject(mdc, dib);
    full = new Bitmap(w, h, w * 4, PixelFormat.Format32bppRgb, bits);
    W = w; H = h;
  }

  void Free() {
    if (full != null) { full.Dispose(); full = null; }
    if (mdc != IntPtr.Zero) { SelectObject(mdc, old); DeleteDC(mdc); mdc = IntPtr.Zero; }
    if (dib != IntPtr.Zero) { DeleteObject(dib); dib = IntPtr.Zero; }
  }

  // A sparse fingerprint of the picture, to tell a still screen from a changed one.
  long Signature() {
    long s = 17; int n = W * H;
    for (int i = 0; i < n; i += 13) s = s * 31 + Marshal.ReadInt32(bits, i * 4);
    return s;
  }

  public bool Frame(int w, int q, int wait, out byte[] jpg, out int sw, out int sh) {
    var b = Screen.PrimaryScreen.Bounds;
    Ensure(b.Width, b.Height);
    sw = W; sh = H; jpg = null;
    int deadline = Environment.TickCount + Math.Max(0, wait);
    while (true) {
      IntPtr sdc = GetDC(IntPtr.Zero);
      try {
        // Fails on the secure desktop (locked machine): reported as an error.
        if (!BitBlt(mdc, 0, 0, W, H, sdc, b.X, b.Y, 0x00CC0020)) throw new Exception("capture failed");
      } finally { ReleaseDC(IntPtr.Zero, sdc); }
      long sig = Signature();
      if (wait <= 0 || sig != lastSig || SakhiScreen.CursorMoved()) { lastSig = sig; break; }
      int left = deadline - Environment.TickCount;
      if (left <= 0) return false;
      Thread.Sleep(Math.Min(left, 60));
    }
    if (w > 0 && w < W) {
      using (var small = SakhiScreen.Scale(full, w)) {
        SakhiScreen.DrawCursor(small, small.Width / (double)W);
        jpg = SakhiScreen.Encode(small, q);
      }
    } else {
      SakhiScreen.DrawCursor(full, 1.0);
      jpg = SakhiScreen.Encode(full, q);
    }
    SakhiScreen.Sent();
    return true;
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

export interface Frame { b64: string; sw: number; sh: number; /** The JPEG itself, for a binary response. */ jpg?: Buffer }

interface Pending {
  resolve: (f: Frame | null) => void;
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

  /** Compiled once per version of the source, and reused across restarts. */
  private ensureExe(): Promise<string | null> {
    if (!this.compiled) {
      this.compiled = (async () => {
        const csc = findCsc();
        if (!csc) return null;
        const dir = path.resolve(process.cwd(), '.data');
        await fsp.mkdir(dir, { recursive: true });
        const tag = createHash('sha1').update(HELPER_SOURCE).digest('hex').slice(0, 8);
        const exe = path.join(dir, `sakhi-screen-${tag}.exe`);
        if (fs.existsSync(exe)) return exe;
        const cs = path.join(dir, `sakhi-screen-${tag}.cs`);
        await fsp.writeFile(cs, HELPER_SOURCE, 'utf8');
        try {
          await run(csc, [
            '-nologo', '-optimize', '-target:exe', `-out:${exe}`,
            '-reference:System.Drawing.dll', '-reference:System.Windows.Forms.dll', cs,
          ], { windowsHide: true, timeout: 45_000 });
        } catch (e) {
          console.warn('[screen] could not build the screen helper — mirroring falls back to PowerShell:', (e as Error).message.slice(0, 300));
          return null;
        }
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
    p.on('exit', () => { if (this.proc === p) this.proc = null; this.failPending(new Error('screen helper exited')); });
    p.on('error', () => { if (this.proc === p) this.proc = null; });
    /* A process that dies on its very first launch is treated by the caller's
       fallback; it is not disabled, because a crash is not "cannot run here". */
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
      if (!p) continue;
      clearTimeout(p.timer);
      /* Length 0: nothing changed while it waited. */
      p.resolve(len === 0 ? null : { b64: '', sw, sh, jpg: Buffer.from(jpg) });
    }
  }

  private failPending(err: Error) {
    const p = this.pending;
    this.pending = null;
    if (p) { clearTimeout(p.timer); p.reject(err); }
  }

  private chain: Promise<unknown> = Promise.resolve();

  /**
   * One frame, now. Requests are queued, one on the pipe at a time: a look by
   * the vision model can arrive in the middle of a mirror.
   */
  async frame(width: number, quality: number): Promise<Frame> {
    const f = await this.queued(width, quality, 0);
    if (!f) throw new Error('capture failed');
    if (!f.b64 && f.jpg) f.b64 = f.jpg.toString('base64');
    return f;
  }

  /**
   * The next frame that differs from the last one sent: as soon as the
   * screen or the pointer moves, or null if nothing did within `waitMs`.
   * The mirror's stream; `b64` is left empty, the JPEG is in `jpg`.
   */
  nextFrame(width: number, quality: number, waitMs: number): Promise<Frame | null> {
    return this.queued(width, quality, Math.max(0, Math.round(waitMs)));
  }

  private queued(width: number, quality: number, waitMs: number): Promise<Frame | null> {
    const job = this.chain.then(() => this.frameNow(width, quality, waitMs), () => this.frameNow(width, quality, waitMs));
    this.chain = job.catch(() => {});
    return job;
  }

  private async frameNow(width: number, quality: number, waitMs: number): Promise<Frame | null> {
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
        if (this.proc === proc) this.proc = null;
      }, waitMs + 6_000);
      this.pending = { resolve, reject, timer };
      try { proc.stdin!.write(waitMs ? `${w} ${q} ${waitMs}\n` : `${w} ${q}\n`); }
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

/** For tests: the C# source, to compile and exercise it directly. */
export const _internals = { HELPER_SOURCE };
