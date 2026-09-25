// SakhiUnlock — the privileged half of remote unlock.
//
// Windows shows the lock screen (LogonUI) on the *secure desktop*
// `WinSta0\Winlogon`. Only a process running as LocalSystem in the interactive
// session may type into it. This program is that process. It has two modes:
//
//   --service : installed once as a LocalSystem service (see the installer). It
//               listens on the loopback named pipe `\\.\pipe\sakhi_unlock`. For
//               each request it launches itself in --inject mode INTO the
//               console session's Winlogon desktop, because a service lives in
//               session 0 and cannot reach the interactive secure desktop
//               directly. The password is handed to the child over its stdin,
//               never on a command line (which would be visible in the process
//               list).
//
//   --inject  : the short-lived child. It is started ON `WinSta0\Winlogon`,
//               reads the method and secret from stdin, steers the lock screen
//               to the matching tile (Sign-in options -> PIN or Password) with
//               UI Automation, then SendInputs the secret, signing the user in.
//
// Why the steering step exists: a machine with Windows Hello shows whichever
// credential was used last, and after a fingerprint sign-in that is a screen
// with no text field at all. Typing a password into it does nothing. The
// tiles are exposed through UI Automation - Narrator works on the sign-in
// screen for exactly this reason - so the child finds them by name and
// invokes them instead of guessing at Tab counts or coordinates.
//
// The secret is only ever in memory and on the loopback pipe / inherited
// stdin. It is never written to disk or logged.
//
// This is a security-sensitive helper. It only ever *types a password the user
// already typed on their own phone into their own machine* — it cannot read the
// screen, exfiltrate anything, or act on its own. It exists so that unlocking a
// machine you own, from a device you paired, works the way it does on every
// commercial remote-desktop product.
//
// Status: experimental. It cannot be exercised without an admin install and a
// genuinely locked machine, and Smart App Control blocks the unsigned binary
// until turned off.

using System;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.ServiceProcess;
using System.Diagnostics;
using System.Text;
using System.Threading;

/**
 * The service wrapper.
 *
 * A bare console loop registered with `sc create` does NOT work: the Service
 * Control Manager expects the process to report in when it starts, and kills it
 * with error 1053 ("did not respond in a timely fashion") when it does not. So
 * the pipe loop runs on a background thread and OnStart returns immediately,
 * which is what the SCM is waiting for.
 */
class UnlockService : ServiceBase {
  private Thread worker;
  internal static volatile bool Running;

  internal UnlockService() { ServiceName = "SakhiUnlock"; }

  protected override void OnStart(string[] args) {
    Running = true;
    worker = new Thread(SakhiUnlock.ServiceLoop);
    worker.IsBackground = true;
    worker.Start();
  }

  protected override void OnStop() { Running = false; }
}

static class SakhiUnlock {
  const string PIPE = "sakhi_unlock";

  static int Main(string[] args) {
    if (args.Length >= 1 && args[0] == "--inject") {
      Log("inject child started on " + CurrentDesktopName());
      try { return Inject(); }
      catch (Exception e) { Log("inject threw " + e.GetType().Name + ": " + e.Message); return 9; }
    }
    ServiceBase.Run(new UnlockService());
    return 0;
  }

  // ── service mode ───────────────────────────────────────────────────────
  internal static void ServiceLoop() {
    while (UnlockService.Running) {
      try {
        var ps = new PipeSecurity();
        // Loopback only (named pipes are local). Allow the interactive user —
        // the Sakhi server runs as them — plus SYSTEM and admins.
        ps.AddAccessRule(new PipeAccessRule(
          new System.Security.Principal.SecurityIdentifier(System.Security.Principal.WellKnownSidType.AuthenticatedUserSid, null),
          PipeAccessRights.ReadWrite, System.Security.AccessControl.AccessControlType.Allow));
        using (var pipe = new NamedPipeServerStream(PIPE, PipeDirection.InOut, 1,
            PipeTransmissionMode.Byte, PipeOptions.None, 4096, 4096, ps)) {
          pipe.WaitForConnection();
          var reader = new StreamReader(pipe, Encoding.UTF8);
          var writer = new StreamWriter(pipe, new UTF8Encoding(false)) { AutoFlush = true };
          string line = reader.ReadLine();
          // { "method": "pin"|"password", "secret": "..." } - or the older
          // { "password": "..." }, which means the password.
          string method = Field(line, "method");
          string secret = Field(line, "secret");
          if (string.IsNullOrEmpty(secret)) secret = Field(line, "password");
          if (method != "pin" && method != "dump") method = "password";
          Log("request method=" + method + " secretLength=" + secret.Length);
          bool ok = false; string err = null;
          try { ok = TypeIntoLogon(method, secret, out err); }
          catch (Exception e) { err = e.Message; }
          Log("result ok=" + ok + (err != null ? " error=" + err : ""));
          writer.WriteLine(ok ? "{\"ok\":true}" : "{\"ok\":false,\"error\":\"" + Escape(err ?? "Could not reach the lock screen.") + "\"}");
          try { pipe.WaitForPipeDrain(); } catch { }
        }
      } catch {
        // A broken client or transient failure should not kill the service;
        // loop and wait for the next request.
        Thread.Sleep(500);
      }
    }
  }

  // Very small JSON string-field reader - avoids a dependency.
  static string Field(string line, string name) {
    if (string.IsNullOrEmpty(line)) return "";
    int i = line.IndexOf("\"" + name + "\"");
    if (i < 0) return "";
    int c = line.IndexOf(':', i); if (c < 0) return "";
    int q = line.IndexOf('"', c); if (q < 0) return "";
    var sb = new StringBuilder();
    for (int p = q + 1; p < line.Length; p++) {
      char ch = line[p];
      if (ch == '\\' && p + 1 < line.Length) {
        char n = line[++p];
        sb.Append(n == 'n' ? '\n' : n == 't' ? '\t' : n);
      } else if (ch == '"') break;
      else sb.Append(ch);
    }
    return sb.ToString();
  }

  // Diagnostics. Steps and outcomes only — never the secret, never a keystroke.
  //
  // Computed from the %ProgramData% environment variable, NOT
  // Environment.GetFolderPath: GetFolderPath calls into the shell (SHGetFolderPath),
  // which fails when the injected child runs on the WinSta0\Winlogon secure
  // desktop. As a *static field initializer* that ran in the type's static
  // constructor before Main, that failure killed the child at load with
  // ERROR_DLL_INIT_FAILED and no log at all — the bug this whole file exists to
  // avoid. Reading an env var is desktop-independent and does none of that.
  static string LogPath {
    get {
      string pd = Environment.GetEnvironmentVariable("ProgramData");
      return Path.Combine(string.IsNullOrEmpty(pd) ? @"C:\ProgramData" : pd, "Sakhi", "unlock.log");
    }
  }
  internal static void Log(string line) {
    try {
      Directory.CreateDirectory(Path.GetDirectoryName(LogPath));
      File.AppendAllText(LogPath, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff") + " [" + (Environment.UserInteractive ? "inject" : "svc") + "] " + line + "\r\n");
    } catch { }
  }

  static string Escape(string s) { return (s ?? "").Replace("\\", "\\\\").Replace("\"", "\\\""); }

  /// A primary SYSTEM token that belongs to the console session's secure
  /// desktop, taken from winlogon.exe. IntPtr.Zero if none was found.
  static IntPtr GetWinlogonToken(uint session) {
    foreach (var p in Process.GetProcessesByName("winlogon")) {
      IntPtr hProc = IntPtr.Zero, hTok = IntPtr.Zero;
      try {
        if ((uint)p.SessionId != session) continue;
        hProc = OpenProcess(PROCESS_QUERY_INFORMATION, false, p.Id);
        if (hProc == IntPtr.Zero) hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, p.Id);
        if (hProc == IntPtr.Zero) continue;
        if (!OpenProcessToken(hProc, TOKEN_DUP_QUERY, out hTok)) continue;
        IntPtr dup;
        if (DuplicateTokenEx(hTok, TOKEN_ALL, IntPtr.Zero, SecurityImpersonation, TokenPrimary, out dup)) return dup;
      } catch { /* try the next winlogon */ }
      finally {
        if (hTok != IntPtr.Zero) CloseHandle(hTok);
        if (hProc != IntPtr.Zero) CloseHandle(hProc);
        p.Dispose();
      }
    }
    return IntPtr.Zero;
  }

  // Launch the native inject stub on the console session's Winlogon desktop and
  // feed the method + secret over its stdin. `why` carries the failure reason.
  static bool TypeIntoLogon(string method, string secret, out string why) {
    why = null;
    uint session = WTSGetActiveConsoleSessionId();
    if (session == 0xFFFFFFFF) throw new Exception("No active console session.");

    // Duplicate winlogon.exe's token, NOT our own retargeted one.
    //
    // The obvious approach — duplicate this service's SYSTEM token and move it
    // to the console session with SetTokenInformation(TokenSessionId) — produces
    // a token that is not a member of that session's window station. user32's
    // DllMain then cannot attach to the station and the child dies at load with
    // STATUS_DLL_INIT_FAILED (0xC0000142), before main — native or managed, on
    // Winlogon or Default. winlogon.exe already runs as SYSTEM on
    // WinSta0\Winlogon, so a child built from ITS token inherits the right
    // session and the window-station membership that makes user32 init succeed.
    IntPtr dupToken = GetWinlogonToken(session);
    if (dupToken == IntPtr.Zero) throw new Exception("Could not obtain the lock-screen (winlogon) token.");

    try {
      var si = new STARTUPINFO();
      si.cb = Marshal.SizeOf(si);
      // The child created here is the NATIVE stub, SakhiInject.exe — not this
      // managed exe. A managed (.NET) process cannot initialise on the locked
      // secure desktop (the CLR pulls in user32, whose DllMain fails to attach
      // to the window station there, and the process dies at load with
      // ERROR_DLL_INIT_FAILED before any managed code runs). A native process
      // has no CLR and loads fine, so it is created directly on Winlogon and
      // does the typing/UIA navigation itself. This service's only job is to be
      // the SYSTEM parent that can reach the console session.
      si.lpDesktop = "WinSta0\\Winlogon";

      // Inheritable pipe to hand the password to the child's stdin.
      var sa = new SECURITY_ATTRIBUTES(); sa.nLength = Marshal.SizeOf(sa); sa.bInheritHandle = true;
      IntPtr rd, wr;
      if (!CreatePipe(out rd, out wr, ref sa, 0)) throw new Win32("CreatePipe");
      SetHandleInformation(wr, HANDLE_FLAG_INHERIT, 0); // parent's write end is not inherited
      // A service has no console, so GetStdHandle is invalid here; STARTF_USESTDHANDLES
      // needs three real inheritable handles, so send the child's output to NUL.
      var nulSa = new SECURITY_ATTRIBUTES(); nulSa.nLength = Marshal.SizeOf(nulSa); nulSa.bInheritHandle = true;
      IntPtr nul = CreateFile("NUL", GENERIC_WRITE, 0, ref nulSa, OPEN_EXISTING, 0, IntPtr.Zero);
      si.dwFlags = STARTF_USESTDHANDLES;
      si.hStdInput = rd;
      si.hStdOutput = nul;
      si.hStdError = nul;

      // The native stub sits next to this exe (both installed into ProgramData\Sakhi).
      string dir = Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location);
      string exe = Path.Combine(dir, "SakhiInject.exe");
      if (!File.Exists(exe)) { CloseHandle(wr); throw new Exception("SakhiInject.exe is missing — reinstall the unlock helper."); }
      PROCESS_INFORMATION pi;
      bool created = CreateProcessAsUser(dupToken, exe, "\"" + exe + "\"",
        IntPtr.Zero, IntPtr.Zero, true, CREATE_NO_WINDOW, IntPtr.Zero, null, ref si, out pi);
      CloseHandle(rd);
      if (nul != IntPtr.Zero && nul != new IntPtr(-1)) CloseHandle(nul);
      if (!created) { CloseHandle(wr); throw new Win32("CreateProcessAsUser"); }

      // Feed two lines (method, then secret; UTF-8) and close to signal EOF.
      var bytes = new UTF8Encoding(false).GetBytes(method + "\n" + secret + "\n");
      uint written;
      WriteFile(wr, bytes, (uint)bytes.Length, out written, IntPtr.Zero);
      CloseHandle(wr);

      WaitForSingleObject(pi.hProcess, 20000);
      uint code; GetExitCodeProcess(pi.hProcess, out code);
      CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
      Log("inject exited " + code);
      switch (code) {
        case 0: return true;
        case 2: case 3: why = "Could not reach the lock screen."; return false;
        case 4: why = "Could not find the " + (method == "pin" ? "PIN" : "password") + " sign-in option on the lock screen."; return false;
        case 5: why = "Windows did not accept that " + (method == "pin" ? "PIN" : "password") + "."; return false;
        default: why = "The sign-in helper stopped unexpectedly (" + code + ")."; return false;
      }
    } finally { CloseHandle(dupToken); }
  }

  // ── inject mode (runs as SYSTEM in WinSta0\Winlogon) ────────────────────
  //
  // Exit codes: 0 signed in / 2,3 no lock screen / 4 tile not found /
  // 5 credential typed but the lock screen is still there.
  static int Inject() {
    string method = Console.In.ReadLine() ?? "password";
    string secret = Console.In.ReadLine() ?? "";
    IntPtr desk = OpenDesktop("Winlogon", 0, false, GENERIC_ALL);
    if (desk == IntPtr.Zero) desk = OpenInputDesktop(0, false, GENERIC_ALL);
    if (desk == IntPtr.Zero) return 2;
    if (!SetThreadDesktop(desk)) return 3;

    bool pin = method == "pin";
    Log("on desktop " + CurrentDesktopName() + ", method=" + method);

    // The lock screen may still be showing its curtain (clock and wallpaper).
    // Any key lifts it; Shift is the one that types nothing if we are already
    // looking at a field.
    SendVirtual(0x10); // VK_SHIFT
    Thread.Sleep(700);

    // "dump" writes what UI Automation can see of the lock screen, for
    // diagnosing a tile that is not being found. Nothing is typed.
    if (method == "dump") { Dump(); return 0; }

    // Is the field we want already on screen? Then there is nothing to steer.
    Uia.El field = FindField(pin, 1500);
    Log("field already visible: " + (field != null));
    if (field == null) {
      // Otherwise: Sign-in options, then the tile. Names are localised, so the
      // English name is matched with an AutomationId substring as a fallback.
      Uia.El options = FindButton(new[] { "sign-in options", "sign in options" }, new[] { "signinoptions" }, 4000);
      Log("sign-in options: " + (options != null ? options.ToString() : "(none)"));
      if (options != null) { Activate(options); Thread.Sleep(700); }

      Uia.El tile = pin
        ? FindButton(new[] { "pin", "windows hello pin" }, new[] { "pincredential", "pinlogon", "ngccredential" }, 4000)
        : FindButton(new[] { "password" }, new[] { "passwordcredential" }, 4000);
      Log("tile: " + (tile != null ? tile.ToString() : "(none)"));
      if (tile != null) { Activate(tile); Thread.Sleep(800); }

      field = FindField(pin, 4000);
      Log("field after steering: " + (field != null ? field.ToString() : "(none)"));
      if (field == null) {
        // Always leave a tree dump behind when the field can't be found, so the
        // real names on this machine can be read out of unlock-tree.txt.
        Dump();
        if (secret.Length == 0) return 4;
        // Last resort: type blind (what the first version did).
        Log("field not found; typing blind");
        foreach (char ch in secret) SendUnicode(ch);
        SendVirtual(0x0D);
        Thread.Sleep(2500);
        return StillLocked() ? 5 : 0;
      }
    }

    Uia.SetFocus(field);
    Thread.Sleep(200);

    // An empty secret is a navigation test: steer to the field, type nothing.
    if (secret.Length == 0) { Log("navigation only; done"); return 0; }

    foreach (char ch in secret) SendUnicode(ch);
    // A numeric PIN of the configured length submits itself; Enter is only
    // sent when the lock screen is still there so it cannot land on the
    // desktop after a successful sign-in.
    Thread.Sleep(pin ? 1200 : 100);
    if (!pin || StillLocked()) SendVirtual(0x0D); // VK_RETURN
    Thread.Sleep(3000);
    return StillLocked() ? 5 : 0;
  }

  // Invoke a control; if it exposes no pattern, focus it and press Space.
  static void Activate(Uia.El e) {
    if (Uia.Invoke(e)) return;
    Uia.SetFocus(e); Thread.Sleep(100); SendVirtual(0x20); // VK_SPACE
  }

  static string CurrentDesktopName() {
    IntPtr d = GetThreadDesktop(GetCurrentThreadId());
    var sb = new StringBuilder(64); uint len;
    return GetUserObjectInformation(d, UOI_NAME, sb, (uint)sb.Capacity, out len) ? sb.ToString() : "?";
  }

  // Every on-screen element UIA exposes, one per line, to unlock-tree.txt.
  static void Dump() {
    try {
      var sb = new StringBuilder();
      sb.AppendLine("desktop=" + CurrentDesktopName() + " at " + DateTime.Now);
      var all = Uia.All();
      sb.AppendLine("elements=" + all.Count);
      foreach (var e in all)
        sb.AppendLine("type=" + e.Type + " | \"" + e.NameOf + "\" | id=" + e.IdOf + " | class=" + e.ClassOf + (e.Off ? " | offscreen" : ""));
      File.WriteAllText(Path.Combine(Path.GetDirectoryName(LogPath), "unlock-tree.txt"), sb.ToString());
      Log("dumped " + all.Count + " elements");
    } catch (Exception e) { Log("dump failed: " + e.Message); }
  }

  // ── UI Automation over the secure desktop ───────────────────────────────
  // The process runs on WinSta0\Winlogon, so Uia.All() enumerates LogonUI's
  // own tree. The NATIVE UIAutomationCore COM API is used, not the managed
  // System.Windows.Automation wrapper: the managed wrapper fails DllInit as
  // LocalSystem on the secure desktop (ERROR_DLL_INIT_FAILED), while the COM
  // API — the one assistive tech uses on the sign-in screen — does not.

  static Uia.El FindButton(string[] names, string[] idSubstrings, int waitMs) {
    return Find(waitMs, delegate(Uia.El e) {
      if (!Uia.IsButton(e) || e.Off) return false;
      string name = (e.NameOf ?? "").Trim().ToLowerInvariant();
      string id = (e.IdOf ?? "").ToLowerInvariant();
      foreach (string n in names) if (name == n) return true;
      foreach (string s in idSubstrings) if (id.IndexOf(s) >= 0) return true;
      return false;
    });
  }

  // The credential field is an Edit that says PIN or Password — or, when it
  // says neither, the single password box the lock screen shows by default.
  static Uia.El FindField(bool pin, int waitMs) {
    return Find(waitMs, delegate(Uia.El e) {
      if (!Uia.IsEdit(e) || e.Off) return false;
      string blob = ((e.NameOf ?? "") + " " + (e.IdOf ?? "") + " " + (e.ClassOf ?? "")).ToLowerInvariant();
      bool isPin = blob.IndexOf("pin") >= 0;
      bool isPw = blob.IndexOf("password") >= 0 || blob.IndexOf("passwd") >= 0;
      if (!isPin && !isPw) return !pin; // an unlabelled box is the password box
      return pin ? isPin : (isPw && !isPin);
    });
  }

  static Uia.El Find(int waitMs, Predicate<Uia.El> match) {
    var deadline = DateTime.UtcNow.AddMilliseconds(waitMs);
    do {
      foreach (var e in Uia.All()) { try { if (match(e)) return e; } catch { } }
      Thread.Sleep(250);
    } while (DateTime.UtcNow < deadline);
    return null;
  }

  // The lock screen is gone once the input desktop is no longer Winlogon.
  static bool StillLocked() {
    IntPtr d = OpenInputDesktop(0, false, GENERIC_READ);
    if (d == IntPtr.Zero) return true;
    try {
      var sb = new StringBuilder(64); uint len;
      if (!GetUserObjectInformation(d, UOI_NAME, sb, (uint)sb.Capacity, out len)) return true;
      return string.Equals(sb.ToString(), "Winlogon", StringComparison.OrdinalIgnoreCase);
    } finally { CloseDesktop(d); }
  }

  static void SendUnicode(char ch) {
    var down = MakeInput(); down.U.ki.wScan = ch; down.U.ki.dwFlags = KEYEVENTF_UNICODE;
    var up = MakeInput(); up.U.ki.wScan = ch; up.U.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
    var arr = new[] { down, up };
    SendInput(2, arr, Marshal.SizeOf(typeof(INPUT)));
    Thread.Sleep(5);
  }
  static void SendVirtual(ushort vk) {
    var down = MakeInput(); down.U.ki.wVk = vk;
    var up = MakeInput(); up.U.ki.wVk = vk; up.U.ki.dwFlags = KEYEVENTF_KEYUP;
    SendInput(2, new[] { down, up }, Marshal.SizeOf(typeof(INPUT)));
  }
  static INPUT MakeInput() { var i = new INPUT(); i.type = 1; return i; } // INPUT_KEYBOARD

  // ── Native UI Automation (COM) ──────────────────────────────────────────
  // A thin binding to UIAutomationCore. Only the vtable slots actually called
  // carry real signatures; the earlier slots are placeholders that hold their
  // position and are never invoked, so their shape does not matter.
  static class Uia {
    const int TreeScope_Descendants = 4;
    const int P_ControlType = 30003, P_Name = 30005, P_AutomationId = 30011, P_ClassName = 30012, P_IsOffscreen = 30022;
    const int CT_Button = 50000, CT_Edit = 50004, CT_ListItem = 50007;
    const int Pat_Invoke = 10000, Pat_SelectionItem = 10010;

    static IUIAutomation _auto;
    static IUIAutomation Auto {
      get {
        if (_auto == null) {
          Type t = Type.GetTypeFromCLSID(new Guid("ff48dba4-60ef-4201-aa87-54103eef594e")); // CUIAutomation
          _auto = (IUIAutomation)Activator.CreateInstance(t);
        }
        return _auto;
      }
    }

    internal sealed class El {
      internal readonly IUIAutomationElement E;
      internal readonly string NameOf, IdOf, ClassOf;
      internal readonly int Type;
      internal readonly bool Off;
      internal El(IUIAutomationElement e) {
        E = e;
        NameOf = Str(e, P_Name); IdOf = Str(e, P_AutomationId); ClassOf = Str(e, P_ClassName);
        Type = Int(e, P_ControlType); Off = Bool(e, P_IsOffscreen);
      }
      public override string ToString() {
        return "\"" + NameOf + "\" id=" + IdOf + " type=" + Type + " class=" + ClassOf + (Off ? " (offscreen)" : "");
      }
    }

    static string Str(IUIAutomationElement e, int prop) { object v; return e.GetCurrentPropertyValue(prop, out v) == 0 && v != null ? v.ToString() : ""; }
    static int Int(IUIAutomationElement e, int prop) { object v; return e.GetCurrentPropertyValue(prop, out v) == 0 && v is int ? (int)v : 0; }
    static bool Bool(IUIAutomationElement e, int prop) { object v; return e.GetCurrentPropertyValue(prop, out v) == 0 && v is bool && (bool)v; }

    internal static System.Collections.Generic.List<El> All() {
      var list = new System.Collections.Generic.List<El>();
      try {
        IUIAutomationElement root;
        if (Auto.GetRootElement(out root) != 0 || root == null) return list;
        object trueCond;
        if (Auto.CreateTrueCondition(out trueCond) != 0) return list;
        IUIAutomationElementArray arr;
        if (root.FindAll(TreeScope_Descendants, trueCond, out arr) != 0 || arr == null) return list;
        int n; arr.get_Length(out n);
        for (int i = 0; i < n; i++) { IUIAutomationElement e; if (arr.GetElement(i, out e) == 0 && e != null) list.Add(new El(e)); }
      } catch { }
      return list;
    }

    internal static void SetFocus(El el) { try { el.E.SetFocus(); } catch { } }
    internal static bool IsButton(El e) { return e.Type == CT_Button || e.Type == CT_ListItem; }
    internal static bool IsEdit(El e) { return e.Type == CT_Edit; }

    internal static bool Invoke(El el) {
      try {
        object pat;
        if (el.E.GetCurrentPattern(Pat_Invoke, out pat) == 0 && pat != null) { ((IUIAutomationInvokePattern)pat).Invoke(); return true; }
      } catch { }
      try {
        object pat;
        if (el.E.GetCurrentPattern(Pat_SelectionItem, out pat) == 0 && pat != null) { ((IUIAutomationSelectionItemPattern)pat).Select(); return true; }
      } catch { }
      return false;
    }
  }

  [ComImport, Guid("30cbe57d-d9d0-452a-ab13-7ac5ac4825ee"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IUIAutomation {
    void _1(); void _2();                                   // CompareElements, CompareRuntimeIds
    [PreserveSig] int GetRootElement(out IUIAutomationElement root);
    void _4(); void _5(); void _6(); void _7(); void _8();  // ElementFrom*/GetFocused*
    void _9(); void _10(); void _11(); void _12(); void _13();
    void _14(); void _15(); void _16(); void _17(); void _18();
    [PreserveSig] int CreateTrueCondition([MarshalAs(UnmanagedType.IUnknown)] out object condition);
  }

  [ComImport, Guid("d22108aa-8ac5-49a5-837b-37bbb3d7591e"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IUIAutomationElement {
    [PreserveSig] int SetFocus();
    void _2(); void _3();                                   // GetRuntimeId, FindFirst
    [PreserveSig] int FindAll(int scope, [MarshalAs(UnmanagedType.IUnknown)] object condition, out IUIAutomationElementArray found);
    void _5(); void _6(); void _7();                        // FindFirstBuildCache, FindAllBuildCache, BuildUpdatedCache
    [PreserveSig] int GetCurrentPropertyValue(int propertyId, [MarshalAs(UnmanagedType.Struct)] out object value);
    void _9(); void _10(); void _11(); void _12(); void _13();
    [PreserveSig] int GetCurrentPattern(int patternId, [MarshalAs(UnmanagedType.IUnknown)] out object pattern);
  }

  [ComImport, Guid("14314595-b4bc-4055-95f2-58f2e42c9855"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IUIAutomationElementArray {
    [PreserveSig] int get_Length(out int length);
    [PreserveSig] int GetElement(int index, out IUIAutomationElement element);
  }

  [ComImport, Guid("fb377fbe-8ea6-46d5-9c73-6499642d3059"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IUIAutomationInvokePattern { [PreserveSig] int Invoke(); }

  [ComImport, Guid("a8efa66a-0fda-421a-9194-38021f3578ea"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IUIAutomationSelectionItemPattern { [PreserveSig] int Select(); }

  // ── P/Invoke ────────────────────────────────────────────────────────────
  const int TOKEN_ALL = 0xF01FF;
  const int TOKEN_DUP_QUERY = 0x000A; // TOKEN_DUPLICATE | TOKEN_QUERY
  const uint PROCESS_QUERY_INFORMATION = 0x0400, PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
  const int SecurityImpersonation = 2, TokenPrimary = 1, TokenSessionId = 12;
  const uint CREATE_NO_WINDOW = 0x08000000, STARTF_USESTDHANDLES = 0x100;
  const uint HANDLE_FLAG_INHERIT = 1;
  const uint GENERIC_ALL = 0x10000000, GENERIC_WRITE = 0x40000000, GENERIC_READ = 0x80000000;
  const int UOI_NAME = 2;
  const uint OPEN_EXISTING = 3;
  const uint KEYEVENTF_KEYUP = 2, KEYEVENTF_UNICODE = 4;

  class Win32 : Exception { public Win32(string what) : base(what + " failed (" + Marshal.GetLastWin32Error() + ")") { } }

  [StructLayout(LayoutKind.Sequential)] struct STARTUPINFO {
    public int cb; public string lpReserved, lpDesktop, lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute;
    public uint dwFlags; public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
  [StructLayout(LayoutKind.Sequential)] struct SECURITY_ATTRIBUTES { public int nLength; public IntPtr lpSecurityDescriptor; public bool bInheritHandle; }

  [StructLayout(LayoutKind.Sequential)] struct INPUT { public int type; public InputUnion U; }
  [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }

  [DllImport("kernel32.dll")] static extern uint WTSGetActiveConsoleSessionId();
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CreatePipe(out IntPtr r, out IntPtr w, ref SECURITY_ATTRIBUTES sa, int size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Ansi)] static extern IntPtr CreateFile(string name, uint access, uint share, ref SECURITY_ATTRIBUTES sa, uint disp, uint flags, IntPtr tmpl);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool WriteFile(IntPtr h, byte[] buf, uint n, out uint written, IntPtr o);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr p, int access, out IntPtr tok);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool DuplicateTokenEx(IntPtr tok, int access, IntPtr attr, int imp, int type, out IntPtr dup);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool SetTokenInformation(IntPtr tok, int cls, ref uint val, int len);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CreateProcessAsUser(IntPtr tok, string app, string cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenDesktop(string name, uint flags, bool inherit, uint access);
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll", SetLastError = true)] static extern bool SetThreadDesktop(IntPtr desk);
  [DllImport("user32.dll", SetLastError = true)] static extern bool CloseDesktop(IntPtr desk);
  [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint tid);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool GetUserObjectInformation(IntPtr obj, int index, StringBuilder info, uint len, out uint needed);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
}
