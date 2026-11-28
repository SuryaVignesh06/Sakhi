import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { FULL_SPEED_CS } from '../system/fullSpeed.js';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const run = promisify(execFile);

/**
 * The fast path for the phone's touch and typing: one long-lived native helper
 * that turns each instruction into real Windows input at once.
 *
 * Every tap used to start a PowerShell that compiled a C# snippet (Add-Type)
 * before it could press anything — half a second to a second per event, and
 * a fast typist's letters could land out of order because each was its own
 * process. This is the input twin of screenHelper.ts: compiled once with the
 * .NET compiler that ships with Windows, started once, then fed one line per
 * action. A tap lands in a few milliseconds.
 *
 * Input only — capture stays in its own helper, so neither process looks like
 * a screen-recording remote-control tool to a security scanner.
 *
 * It also answers one question the phone needs: after a tap, is the thing now
 * focused a text box? (UI Automation, plus the Win32 caret as a second
 * opinion.) Then the phone opens its keyboard by itself.
 *
 * Every failure is reported as {@link NoInputHelper} so callers fall back to
 * the PowerShell path; a machine where the helper cannot run loses speed, not
 * the feature.
 */

export class NoInputHelper extends Error {
  constructor() { super('input helper unavailable'); this.name = 'NoInputHelper'; }
}

/* One command per stdin line; one reply line per command ("ok", JSON for F,
   "err …" on failure):
     M x y            move, x/y absolute 0..65535 on the primary monitor
     C x y L|R n      move there and click n times
     W dx dy          wheel (dy > 0 scrolls up, as mouse_event)
     N dx dy          move the pointer BY dx, dy (a trackpad)
     H L|R n          click n times where the pointer already is
     B L|R d|u        press or release a button (dragging)
     K vks mods       press vk codes (comma list) with modifiers held ("-" = none)
     T base64         type UTF-8 text as Unicode keystrokes (\n = Enter)
     F                what has keyboard focus: {"editable","password","name","type"}
     I p | I f | I x y  what is under the pointer, has focus, or is at a pixel:
                      {"ok","name","type","window","process","modal","context"}.
                      Read-only — it describes a control, it never presses one. */
const SOURCE = String.raw`using System;
using System.Text;
using System.Threading;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Windows.Automation;

/* Core Audio, for turning other apps down while the user speaks. */
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCo { }
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
  [PreserveSig] int EnumAudioEndpoints(int flow, int mask, out IntPtr devices);
  [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
}
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
  [PreserveSig] int Activate(ref Guid iid, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o);
}
[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionManager2 {
  [PreserveSig] int GetAudioSessionControl(IntPtr g, int f, out IntPtr c);
  [PreserveSig] int GetSimpleAudioVolume(IntPtr g, int f, out IntPtr v);
  [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator e);
}
[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionEnumerator {
  [PreserveSig] int GetCount(out int n);
  [PreserveSig] int GetSession(int i, out IAudioSessionControl2 s);
}
[ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionControl2 {
  [PreserveSig] int GetState(out int state);
  [PreserveSig] int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string s);
  [PreserveSig] int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string s, ref Guid g);
  [PreserveSig] int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string s);
  [PreserveSig] int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string s, ref Guid g);
  [PreserveSig] int GetGroupingParam(out Guid g);
  [PreserveSig] int SetGroupingParam(ref Guid g, ref Guid ctx);
  [PreserveSig] int RegisterAudioSessionNotification(IntPtr n);
  [PreserveSig] int UnregisterAudioSessionNotification(IntPtr n);
  [PreserveSig] int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string s);
  [PreserveSig] int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string s);
  [PreserveSig] int GetProcessId(out uint pid);
  [PreserveSig] int IsSystemSoundsSession();
  [PreserveSig] int SetDuckingPreference(bool optOut);
}
[ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ISimpleAudioVolume {
  [PreserveSig] int SetMasterVolume(float level, ref Guid ctx);
  [PreserveSig] int GetMasterVolume(out float level);
}

static class Duck {
  static readonly Dictionary<string, float> saved = new Dictionary<string, float>();
  static readonly object gate = new object();
  static Timer watchdog;
  static Guid ctx = Guid.Empty;
  /* Sakhi's own voice plays through Electron: never turn that down. */
  static bool Own(uint pid) {
    try {
      var n = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName.ToLower();
      return n == "electron" || n == "sakhi" || n == "audiodg";
    } catch { return true; }
  }
  static List<KeyValuePair<string, ISimpleAudioVolume>> Sessions(bool activeOnly) {
    var list = new List<KeyValuePair<string, ISimpleAudioVolume>>();
    var en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCo();
    IMMDevice dev;
    if (en.GetDefaultAudioEndpoint(0, 1, out dev) != 0) return list;
    var iid = typeof(IAudioSessionManager2).GUID;
    object o;
    if (dev.Activate(ref iid, 23, IntPtr.Zero, out o) != 0) return list;
    IAudioSessionEnumerator e;
    if (((IAudioSessionManager2)o).GetSessionEnumerator(out e) != 0) return list;
    int n; e.GetCount(out n);
    for (int i = 0; i < n; i++) {
      IAudioSessionControl2 s;
      if (e.GetSession(i, out s) != 0 || s == null) continue;
      if (s.IsSystemSoundsSession() == 0) continue;
      int state; s.GetState(out state);
      uint pid; s.GetProcessId(out pid);
      if (pid == 0 || Own(pid)) continue;
      if (activeOnly && state != 1) continue;
      string id; s.GetSessionInstanceIdentifier(out id);
      var v = s as ISimpleAudioVolume;
      if (v != null && id != null) list.Add(new KeyValuePair<string, ISimpleAudioVolume>(id, v));
    }
    return list;
  }
  public static int Down(float level) {
    lock (gate) {
      int n = 0;
      foreach (var kv in Sessions(true)) {
        float cur; kv.Value.GetMasterVolume(out cur);
        if (!saved.ContainsKey(kv.Key)) saved[kv.Key] = cur;
        float want = saved[kv.Key] * level;
        if (cur > want) kv.Value.SetMasterVolume(want, ref ctx);
        n++;
      }
      /* Never left down by accident: back up on its own if no one says so. */
      if (watchdog != null) watchdog.Dispose();
      watchdog = new Timer(_ => Up(), null, 30000, Timeout.Infinite);
      return n;
    }
  }
  public static int Up() {
    lock (gate) {
      int n = 0;
      if (saved.Count > 0) {
        foreach (var kv in Sessions(false)) {
          float v;
          if (saved.TryGetValue(kv.Key, out v)) { kv.Value.SetMasterVolume(v, ref ctx); n++; }
        }
      }
      saved.Clear();
      if (watchdog != null) { watchdog.Dispose(); watchdog = null; }
      return n;
    }
  }
}

class SakhiInput {
${FULL_SPEED_CS}
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int l, t, r, b; }
  [StructLayout(LayoutKind.Sequential)] struct GUITHREADINFO { public int cbSize; public int flags; public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret; public RECT rcCaret; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint tid, ref GUITHREADINFO info);
  [StructLayout(LayoutKind.Sequential)] struct CURSORPOINT { public int X; public int Y; }
  [DllImport("user32.dll")] static extern bool GetCursorPos(out CURSORPOINT p);

  const uint MOVE = 0x0001, ABS = 0x8000, LDOWN = 0x0002, LUP = 0x0004, RDOWN = 0x0008, RUP = 0x0010, WHEEL = 0x0800, HWHEEL = 0x1000;
  const uint KUP = 0x0002, UNI = 0x0004, EXT = 0x0001;
  static readonly int SIZE = Marshal.SizeOf(typeof(INPUT));

  static INPUT Mouse(int dx, int dy, uint data, uint flags) {
    var i = new INPUT(); i.type = 0; i.u.mi.dx = dx; i.u.mi.dy = dy; i.u.mi.mouseData = data; i.u.mi.dwFlags = flags; return i;
  }
  static INPUT Key(ushort vk, ushort scan, uint flags) {
    var i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i;
  }
  static void Send(INPUT[] a) { if (a.Length > 0) SendInput((uint)a.Length, a, SIZE); }
  static bool Ext(int vk) {
    return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C || vk == 0x5D || vk == 0xA3 || vk == 0xA5;
  }

  static void Move(int x, int y) { Send(new[] { Mouse(x, y, 0, MOVE | ABS) }); }
  static void Click(int x, int y, bool right, int count) {
    Move(x, y);
    Thread.Sleep(12);
    uint d = right ? RDOWN : LDOWN, u = right ? RUP : LUP;
    for (int i = 0; i < count; i++) {
      Send(new[] { Mouse(0, 0, 0, d), Mouse(0, 0, 0, u) });
      if (i + 1 < count) Thread.Sleep(40);
    }
  }
  static void Wheel(int dx, int dy) {
    if (dy != 0) Send(new[] { Mouse(0, 0, unchecked((uint)dy), WHEEL) });
    if (dx != 0) Send(new[] { Mouse(0, 0, unchecked((uint)dx), HWHEEL) });
  }
  static void Combo(int[] vks, int[] mods) {
    var l = new List<INPUT>();
    foreach (var m in mods) l.Add(Key((ushort)m, 0, Ext(m) ? EXT : 0));
    foreach (var v in vks) {
      l.Add(Key((ushort)v, 0, Ext(v) ? EXT : 0));
      l.Add(Key((ushort)v, 0, KUP | (Ext(v) ? EXT : 0)));
    }
    for (int i = mods.Length - 1; i >= 0; i--) l.Add(Key((ushort)mods[i], 0, KUP | (Ext(mods[i]) ? EXT : 0)));
    Send(l.ToArray());
  }
  static void Type(string text) {
    var l = new List<INPUT>();
    foreach (char c in text) {
      if (c == '\r') continue;
      if (c == '\n') { l.Add(Key(0x0D, 0, 0)); l.Add(Key(0x0D, 0, KUP)); continue; }
      if (c == '\t') { l.Add(Key(0x09, 0, 0)); l.Add(Key(0x09, 0, KUP)); continue; }
      l.Add(Key(0, c, UNI)); l.Add(Key(0, c, UNI | KUP));
    }
    var all = l.ToArray();
    for (int i = 0; i < all.Length; i += 64) {
      int n = Math.Min(64, all.Length - i);
      var part = new INPUT[n];
      Array.Copy(all, i, part, 0, n);
      Send(part);
      if (i + n < all.Length) Thread.Sleep(4);
    }
  }

  static string Esc(string s) {
    var b = new StringBuilder();
    foreach (char c in s ?? "") {
      if (c == '"' || c == '\\') { b.Append('\\'); b.Append(c); }
      else if (c < 0x20) b.Append(' ');
      else b.Append(c);
    }
    return b.ToString();
  }
  static string Focus() {
    string found = null;
    var t = new Thread(() => {
      try {
        var el = AutomationElement.FocusedElement;
        if (el == null) return;
        var ct = el.Current.ControlType;
        object p;
        bool hasValue = el.TryGetCurrentPattern(ValuePattern.Pattern, out p);
        bool readOnly = hasValue && ((ValuePattern)p).Current.IsReadOnly;
        bool editable = (ct == ControlType.Edit && !readOnly)
          || (hasValue && !readOnly && (ct == ControlType.Document || ct == ControlType.ComboBox || ct == ControlType.Custom));
        string name = el.Current.Name ?? "";
        if (name.Length > 60) name = name.Substring(0, 60);
        found = "{\"editable\":" + (editable ? "true" : "false") + ",\"password\":" + (el.Current.IsPassword ? "true" : "false") +
          ",\"name\":\"" + Esc(name) + "\",\"type\":\"" + Esc(ct.ProgrammaticName.Replace("ControlType.", "")) + "\"";
      } catch { }
    });
    t.IsBackground = true;
    t.SetApartmentState(ApartmentState.MTA);
    t.Start();
    t.Join(900);
    bool caret = false;
    try {
      var g = new GUITHREADINFO();
      g.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
      if (GetGUIThreadInfo(0, ref g)) caret = g.hwndCaret != IntPtr.Zero;
    } catch { }
    if (found == null) return "{\"editable\":" + (caret ? "true" : "false") + ",\"caret\":" + (caret ? "true" : "false") + "}";
    if (caret && found.StartsWith("{\"editable\":false")) found = "{\"editable\":true" + found.Substring(17);
    return found + ",\"caret\":" + (caret ? "true" : "false") + "}";
  }

  static bool Pressable(ControlType t) {
    return t == ControlType.Button || t == ControlType.SplitButton || t == ControlType.Hyperlink || t == ControlType.MenuItem
      || t == ControlType.CheckBox || t == ControlType.RadioButton || t == ControlType.TabItem || t == ControlType.ListItem || t == ControlType.TreeItem;
  }
  /* Names of the text-bearing things under a node, a bounded walk: enough to
     read a dialog, never a whole application. */
  static void Words(AutomationElement node, StringBuilder into, ref int visited, int depth) {
    if (node == null || visited > 90 || depth > 6 || into.Length > 700) return;
    visited++;
    try {
      var t = node.Current.ControlType;
      if (t == ControlType.Text || t == ControlType.Document || t == ControlType.Hyperlink || t == ControlType.Button
          || t == ControlType.CheckBox || t == ControlType.Window || t == ControlType.TitleBar || t == ControlType.Group || t == ControlType.Pane) {
        string n = node.Current.Name ?? "";
        if (n.Length > 300) n = n.Substring(0, 300);
        if (n.Length > 0 && into.ToString().IndexOf(n, StringComparison.Ordinal) < 0) { into.Append(n); into.Append(" | "); }
      }
      var child = TreeWalker.ControlViewWalker.GetFirstChild(node);
      while (child != null && visited <= 90 && into.Length <= 700) {
        Words(child, into, ref visited, depth + 1);
        child = TreeWalker.ControlViewWalker.GetNextSibling(child);
      }
    } catch { }
  }
  /* What a click here, or a key press now, would land on: the control's own
     name and kind, the window and program it belongs to, and the words around
     it. The server judges the press from this; nothing here sends input. */
  static string Inspect(string[] a) {
    string found = null;
    var t = new Thread(() => {
      try {
        AutomationElement el;
        if (a.Length > 1 && a[1] == "f") el = AutomationElement.FocusedElement;
        else {
          int x, y;
          if (a.Length > 2) { x = int.Parse(a[1]); y = int.Parse(a[2]); }
          else { CURSORPOINT p; GetCursorPos(out p); x = p.X; y = p.Y; }
          el = AutomationElement.FromPoint(new System.Windows.Point(x, y));
        }
        if (el == null) return;
        var walker = TreeWalker.ControlViewWalker;
        /* A click on the words inside a button lands on the words: name the button. */
        var cur = el;
        for (int i = 0; i < 4 && cur != null; i++) {
          if (Pressable(cur.Current.ControlType)) { el = cur; break; }
          cur = walker.GetParent(cur);
        }
        string name = el.Current.Name ?? "";
        if (name.Length > 120) name = name.Substring(0, 120);
        string type = el.Current.ControlType.ProgrammaticName.Replace("ControlType.", "");
        string process = "";
        try { process = System.Diagnostics.Process.GetProcessById(el.Current.ProcessId).ProcessName; } catch { }
        string window = ""; bool modal = false;
        AutomationElement nearest = null; var up = el;
        for (int i = 0; i < 40 && up != null; i++) {
          if (up.Current.ControlType == ControlType.Window) {
            if (nearest == null) nearest = up;
            string title = up.Current.Name ?? "";
            if (title.Length > 0) window = title;
          }
          var parent = walker.GetParent(up);
          if (parent == null || parent == AutomationElement.RootElement) break;
          up = parent;
        }
        if (nearest != null) {
          string title = nearest.Current.Name ?? "";
          if (title.Length > 0) window = title;
          object wp;
          if (nearest.TryGetCurrentPattern(WindowPattern.Pattern, out wp)) modal = ((WindowPattern)wp).Current.IsModal;
        }
        if (window.Length > 120) window = window.Substring(0, 120);
        string head = "{\"ok\":true,\"name\":\"" + Esc(name) + "\",\"type\":\"" + Esc(type) + "\",\"window\":\"" + Esc(window)
          + "\",\"process\":\"" + Esc(process) + "\",\"modal\":" + (modal ? "true" : "false");
        found = head + ",\"context\":\"\"}";
        /* The words around it: widen from its parent until there is something to read. */
        var words = new StringBuilder();
        var scope = el;
        for (int level = 0; level < 5 && words.Length < 120; level++) {
          var parent = walker.GetParent(scope);
          if (parent == null || parent == AutomationElement.RootElement) break;
          scope = parent;
          words.Length = 0;
          int visited = 0;
          Words(scope, words, ref visited, 0);
        }
        string context = words.ToString();
        if (context.Length > 700) context = context.Substring(0, 700);
        found = head + ",\"context\":\"" + Esc(context) + "\"}";
      } catch { }
    });
    t.IsBackground = true;
    t.SetApartmentState(ApartmentState.MTA);
    t.Start();
    t.Join(1200);
    return found ?? "{\"ok\":false}";
  }

  static int[] Ints(string s) {
    if (string.IsNullOrEmpty(s) || s == "-") return new int[0];
    var parts = s.Split(',');
    var r = new int[parts.Length];
    for (int i = 0; i < parts.Length; i++) r[i] = int.Parse(parts[i]);
    return r;
  }

  static int Main() {
    FullSpeed();
    /* Control names are not always ASCII; say them as what they are. */
    try { Console.OutputEncoding = new UTF8Encoding(false); } catch { }
    var stdin = Console.In;
    var stdout = Console.Out;
    string line;
    while ((line = stdin.ReadLine()) != null) {
      string reply = "ok";
      try {
        var p = line.Split(' ');
        switch (p[0]) {
          case "M": Move(int.Parse(p[1]), int.Parse(p[2])); break;
          case "C": Click(int.Parse(p[1]), int.Parse(p[2]), p[3] == "R", int.Parse(p[4])); break;
          case "W": Wheel(int.Parse(p[1]), int.Parse(p[2])); break;
          case "N": Send(new[] { Mouse(int.Parse(p[1]), int.Parse(p[2]), 0, MOVE) }); break;
          case "H": { bool r = p[1] == "R"; int n = int.Parse(p[2]); for (int i = 0; i < n; i++) { Send(new[] { Mouse(0, 0, 0, r ? RDOWN : LDOWN), Mouse(0, 0, 0, r ? RUP : LUP) }); if (i + 1 < n) Thread.Sleep(40); } break; }
          case "B": { bool r = p[1] == "R"; bool d = p[2] == "d"; Send(new[] { Mouse(0, 0, 0, r ? (d ? RDOWN : RUP) : (d ? LDOWN : LUP)) }); break; }
          case "K": Combo(Ints(p[1]), p.Length > 2 ? Ints(p[2]) : new int[0]); break;
          case "T": Type(Encoding.UTF8.GetString(Convert.FromBase64String(p.Length > 1 ? p[1] : ""))); break;
          case "F": reply = Focus(); break;
          case "I": reply = Inspect(p); break;
          case "P": reply = "pong"; break;
          case "D": reply = "ducked " + Duck.Down(p.Length > 1 ? float.Parse(p[1], System.Globalization.CultureInfo.InvariantCulture) : 0.2f); break;
          case "R": reply = "restored " + Duck.Up(); break;
          case "S": reply = "sent " + SendInput(1, new[] { Mouse(0, 0, 0, MOVE) }, SIZE) + " size " + SIZE; break;
          default: reply = "err unknown command"; break;
        }
      } catch (Exception e) { reply = "err " + e.Message.Replace("\r", " ").Replace("\n", " "); }
      stdout.WriteLine(reply);
      stdout.Flush();
    }
    /* The server went away: put every app's volume back first. */
    try { Duck.Up(); } catch { }
    return 0;
  }
}
`;

/** The .NET Framework C# compiler, present on every Windows. */
function findCsc(): string | null {
  for (const base of ['C:\\Windows\\Microsoft.NET\\Framework64', 'C:\\Windows\\Microsoft.NET\\Framework']) {
    try {
      const versions = fs.readdirSync(base).filter((d) => d.startsWith('v4.')).sort().reverse();
      for (const v of versions) {
        const p = path.join(base, v, 'csc.exe');
        if (fs.existsSync(p)) return p;
      }
    } catch { /* not present */ }
  }
  return null;
}

interface Waiting { resolve: (line: string) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }

class InputHelper {
  private proc: ChildProcess | null = null;
  private built: Promise<string | null> | null = null;
  private disabled = false;
  private answered = false;
  private buf = '';
  private waiting: Waiting[] = [];

  available(): boolean { return process.platform === 'win32' && !this.disabled; }

  /** Compiled once per version of the source; reused across restarts. */
  private ensureExe(): Promise<string | null> {
    if (!this.built) {
      this.built = (async () => {
        const csc = findCsc();
        if (!csc) return null;
        const dir = path.resolve(process.cwd(), '.data');
        await fsp.mkdir(dir, { recursive: true });
        const tag = createHash('sha1').update(SOURCE).digest('hex').slice(0, 8);
        const exe = path.join(dir, `sakhi-input-${tag}.exe`);
        if (fs.existsSync(exe)) return exe;
        const cs = path.join(dir, `sakhi-input-${tag}.cs`);
        await fsp.writeFile(cs, SOURCE, 'utf8');
        const wpf = path.join(path.dirname(csc), 'WPF');
        try {
          await run(csc, [
            '-nologo', '-optimize', '-target:exe', `-out:${exe}`,
            `-reference:${path.join(wpf, 'UIAutomationClient.dll')}`,
            `-reference:${path.join(wpf, 'UIAutomationTypes.dll')}`,
            `-reference:${path.join(wpf, 'WindowsBase.dll')}`,
            cs,
          ], { windowsHide: true, timeout: 45_000 });
        } catch (e) {
          console.warn('[input] could not build the input helper — phone input falls back to PowerShell:', (e as Error).message.slice(0, 200));
          return null;
        }
        return fs.existsSync(exe) ? exe : null;
      })().catch(() => null);
    }
    return this.built;
  }

  private async ensureProc(): Promise<ChildProcess | null> {
    if (this.proc && this.proc.exitCode === null && !this.proc.killed) return this.proc;
    const exe = await this.ensureExe();
    if (!exe) { this.disabled = true; return null; }
    let p: ChildProcess;
    try {
      p = spawn(exe, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch {
      this.disabled = true; // refused outright (e.g. Smart App Control)
      return null;
    }
    this.buf = '';
    p.stdout?.setEncoding('utf8');
    p.stdout?.on('data', (chunk: string) => this.onData(chunk));
    p.on('exit', () => { if (this.proc === p) this.proc = null; this.failAll(new NoInputHelper()); });
    p.on('error', () => {
      if (this.proc === p) this.proc = null;
      /* Never answered once: it cannot run here. Stop trying. */
      if (!this.answered) this.disabled = true;
      this.failAll(new NoInputHelper());
    });
    this.proc = p;
    return p;
  }

  private onData(chunk: string) {
    this.buf += chunk;
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, '');
      this.buf = this.buf.slice(i + 1);
      const w = this.waiting.shift();
      if (!w) continue;
      this.answered = true;
      clearTimeout(w.timer);
      w.resolve(line);
    }
  }

  private failAll(e: Error) {
    const all = this.waiting.splice(0);
    for (const w of all) { clearTimeout(w.timer); w.reject(e); }
  }

  /** One command, answered in order. Rejects with NoInputHelper when it cannot run. */
  async send(cmd: string, timeoutMs = 3000): Promise<string> {
    if (!this.available()) throw new NoInputHelper();
    const p = await this.ensureProc();
    if (!p || !p.stdin) throw new NoInputHelper();
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        /* A wedged helper (a hung app under UI Automation) is replaced, and
           everything waiting on it falls back. */
        try { p.kill(); } catch { /* gone */ }
        if (this.proc === p) this.proc = null;
        this.failAll(new NoInputHelper());
      }, timeoutMs);
      this.waiting.push({ resolve, reject, timer });
      try { p.stdin!.write(cmd + '\n'); } catch { this.failAll(new NoInputHelper()); }
    });
  }

  stop() {
    this.failAll(new NoInputHelper());
    try { this.proc?.kill(); } catch { /* gone */ }
    this.proc = null;
  }
}

export const inputHelper = new InputHelper();
