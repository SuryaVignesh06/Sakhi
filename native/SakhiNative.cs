// native/SakhiNative.cs — High-performance native Win32/COM/WinRT helper for Sakhi Desktop
// Event-driven CoreAudio + Peak Meter, WMI brightness, WinRT SMTC (all sessions), Clipboard listener,
// Fullscreen detector, Bluetooth device query & system stats.
// Protocol: Newline-delimited JSON on stdin/stdout.

using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Management;
using System.Runtime.InteropServices;
using System.Diagnostics;
using System.Collections.Generic;
using Windows.Media.Control;
using Windows.Storage.Streams;

namespace SakhiNative
{
    class Program
    {
        private static bool _statsSubscribed = false;
        private static Timer _statsTimer;
        private static Timer _audioMeterTimer;
        private static Timer _fullscreenTimer;
        private static Timer _dragTimer;
        private static bool _dragDown = false;
        private static int _dragStartX = 0;
        private static int _dragStartY = 0;
        private static DateTime _lastDragEmit = DateTime.MinValue;
        private static MessageWindow _msgWin;
        private static CoreAudioController _audio;
        private static WmiBrightnessController _brightness;
        private static SmtcController _smtc;
        private static bool _lastFullscreen = false;

        // CPU calculation state
        private static long _prevIdleTime = 0;
        private static long _prevKernelTime = 0;
        private static long _prevUserTime = 0;

        [MTAThread]
        static void Main(string[] args)
        {
            try
            {
                Console.InputEncoding = Encoding.UTF8;
                Console.OutputEncoding = Encoding.UTF8;
            }
            catch {}

            if (args != null && args.Length >= 2 && args[0] == "--ocr")
            {
                try
                {
                    string txt = RunWinRtOcrFromBytesAsync(File.ReadAllBytes(args[1])).GetAwaiter().GetResult();
                    Console.Write(txt ?? "");
                }
                catch {}
                return;
            }

            SendJson("{\"t\":\"ready\",\"version\":\"7.0.0\"}");

            // Initialize Core Audio + Peak Meter
            try
            {
                _audio = new CoreAudioController();
                _audio.VolumeChanged += (vol, muted, dev) =>
                {
                    SendJson(string.Format(System.Globalization.CultureInfo.InvariantCulture,
                        "{{\"t\":\"vol\",\"v\":{0:F2},\"m\":{1},\"dev\":\"{2}\"}}",
                        vol, muted ? "true" : "false", EscapeJson(dev)));
                };
                _audio.EmitCurrent();
            }
            catch (Exception ex)
            {
                SendJson("{\"t\":\"error\",\"module\":\"audio\",\"msg\":\"" + EscapeJson(ex.Message) + "\"}");
            }

            // Initialize Brightness
            try
            {
                _brightness = new WmiBrightnessController();
                _brightness.BrightnessChanged += (val) =>
                {
                    SendJson(string.Format("{{\"t\":\"bright\",\"v\":{0}}}", val));
                };
                _brightness.EmitCurrent();
            }
            catch (Exception ex)
            {
                SendJson("{\"t\":\"error\",\"module\":\"brightness\",\"msg\":\"" + EscapeJson(ex.Message) + "\"}");
            }

            // Initialize Event-Driven WinRT SMTC Controller
            try
            {
                _smtc = new SmtcController();
                _smtc.InitAsync().Wait(3000);
            }
            catch (Exception ex)
            {
                SendJson("{\"t\":\"error\",\"module\":\"smtc\",\"msg\":\"" + EscapeJson(ex.Message) + "\"}");
            }

            // Audio loopback peak meter (runs at ~25Hz ONLY while media is playing)
            _audioMeterTimer = new Timer(_ =>
            {
                try
                {
                    if (_smtc != null && _smtc.IsPlaying && _audio != null)
                    {
                        float peak = _audio.GetPeakLevel();
                        if (float.IsNaN(peak) || float.IsInfinity(peak)) peak = 0f;
                        SendJson("{\"t\":\"audio_level\",\"v\":" + peak.ToString("0.000", System.Globalization.CultureInfo.InvariantCulture) + "}");
                    }
                }
                catch {}
            }, null, 200, 40);

            // Foreground fullscreen watcher (600ms)
            _fullscreenTimer = new Timer(_ =>
            {
                try
                {
                    bool fs = IsForegroundFullscreen();
                    uint foregroundPid;
                    NativeMethods.GetWindowThreadProcessId(NativeMethods.GetForegroundWindow(), out foregroundPid);
                    using (var foregroundProcess = Process.GetProcessById((int)foregroundPid))
                    {
                        SendJson("{\"t\":\"foreground\",\"app\":\"" + EscapeJson(foregroundProcess.ProcessName) + "\"}");
                    }
                    if (fs != _lastFullscreen)
                    {
                        _lastFullscreen = fs;
                        SendJson("{\"t\":\"fullscreen\",\"v\":" + (fs ? "true" : "false") + "}");
                    }
                }
                catch {}
            }, null, 800, 600);

            // Screen drag-to-top-island detector (90ms lightweight polling, zero input hooks)
            _dragTimer = new Timer(_ =>
            {
                try
                {
                    bool isDown = (NativeMethods.GetAsyncKeyState(0x01) & 0x8000) != 0;
                    NativeMethods.POINT pt;
                    if (!NativeMethods.GetCursorPos(out pt)) return;

                    if (isDown)
                    {
                        if (!_dragDown)
                        {
                            _dragDown = true;
                            _dragStartX = pt.X;
                            _dragStartY = pt.Y;
                        }
                        else if (_dragStartY > 96 && pt.Y <= 84)
                        {
                            double dx = pt.X - _dragStartX;
                            double dy = pt.Y - _dragStartY;
                            double dist = Math.Sqrt(dx * dx + dy * dy);
                            int sw = NativeMethods.GetSystemMetrics(0);
                            if (dist >= 42 && Math.Abs(pt.X - sw / 2) <= 380 &&
                                (DateTime.UtcNow - _lastDragEmit).TotalMilliseconds >= 2500)
                            {
                                _lastDragEmit = DateTime.UtcNow;
                                SendJson(string.Format("{{\"t\":\"screen_drag\",\"x\":{0},\"y\":{1},\"dist\":{2}}}",
                                    pt.X, pt.Y, (int)Math.Round(dist)));
                            }
                        }
                    }
                    else
                    {
                        _dragDown = false;
                    }
                }
                catch {}
            }, null, 900, 90);

            // Start message window thread (for clipboard & device notifications)
            Thread winThread = new Thread(() =>
            {
                _msgWin = new MessageWindow();
                _msgWin.ClipboardChanged += OnClipboardChanged;
                _msgWin.DeviceChanged += () => SendJson("{\"t\":\"dev_change\"}");
                _msgWin.Run();
            });
            winThread.SetApartmentState(ApartmentState.STA);
            winThread.IsBackground = true;
            winThread.Start();

            // Stats timer (1Hz when subscribed)
            _statsTimer = new Timer(OnStatsTick, null, Timeout.Infinite, Timeout.Infinite);

            // Stdin reading loop
            string line;
            while (true)
            {
                try
                {
                    line = Console.ReadLine();
                    if (line == null) break;
                    line = line.Trim();
                    if (string.IsNullOrEmpty(line)) continue;
                    ProcessCommand(line);
                }
                catch {}
            }
        }

        private static async Task<string> RunWinRtOcrFromBytesAsync(byte[] bytes)
        {
            if (bytes == null || bytes.Length == 0) return "";
            using (var ms = new MemoryStream(bytes))
            {
                var ras = WindowsRuntimeStreamExtensions.AsRandomAccessStream(ms);
                var dec = await Windows.Graphics.Imaging.BitmapDecoder.CreateAsync(ras);
                var bmp = await dec.GetSoftwareBitmapAsync();
                var engine = Windows.Media.Ocr.OcrEngine.TryCreateFromUserProfileLanguages()
                    ?? Windows.Media.Ocr.OcrEngine.TryCreateFromLanguage(new Windows.Globalization.Language("en-US"));
                if (engine == null) return "";
                var res = await engine.RecognizeAsync(bmp);
                return res != null ? (res.Text ?? "").Trim() : "";
            }
        }

        private static readonly object _consoleLock = new object();
        public static void SendJson(string json)
        {
            try
            {
                lock (_consoleLock)
                {
                    Console.WriteLine(json);
                }
            }
            catch {}
        }

        private static void ProcessCommand(string json)
        {
            try
            {
                if (json.Contains("\"cmd\":\"ping\""))
                {
                    long ts = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
                    SendJson("{\"t\":\"pong\",\"ts\":" + ts + "}");
                }
                else if (json.Contains("\"cmd\":\"get_vol\""))
                {
                    if (_audio != null) _audio.EmitCurrent();
                }
                else if (json.Contains("\"cmd\":\"set_vol\""))
                {
                    float v = ParseFloat(json, "\"v\":", -1);
                    bool? m = ParseBool(json, "\"m\":");
                    if (v >= 0 && _audio != null)
                    {
                        _audio.SetVolume(v, m);
                    }
                }
                else if (json.Contains("\"cmd\":\"get_bright\""))
                {
                    if (_brightness != null) _brightness.EmitCurrent();
                }
                else if (json.Contains("\"cmd\":\"set_bright\""))
                {
                    int b = ParseInt(json, "\"v\":", -1);
                    if (b >= 0 && _brightness != null)
                    {
                        _brightness.SetBrightness(b);
                    }
                }
                else if (json.Contains("\"cmd\":\"stats_sub\""))
                {
                    _statsSubscribed = true;
                    _statsTimer.Change(0, 1000);
                }
                else if (json.Contains("\"cmd\":\"stats_unsub\""))
                {
                    _statsSubscribed = false;
                    _statsTimer.Change(Timeout.Infinite, Timeout.Infinite);
                }
                else if (json.Contains("\"cmd\":\"toggle_desktop\""))
                {
                    ToggleDesktop();
                }
                else if (json.Contains("\"cmd\":\"lock_pc\""))
                {
                    NativeMethods.LockWorkStation();
                }
                else if (json.Contains("\"cmd\":\"disable_shadow\""))
                {
                    long h = ParseLong(json, "\"hwnd\":", 0);
                    if (h != 0)
                    {
                        DisableWindowShadow(new IntPtr(h));
                    }
                }
                else if (json.Contains("\"cmd\":\"media_ctrl\""))
                {
                    string action = ParseString(json, "\"action\":");
                    string reqId = ParseString(json, "\"reqId\":");
                    string sessionId = ParseString(json, "\"sessionId\":");
                    double pos = ParseFloat(json, "\"pos\":", -1);
                    if (_smtc != null)
                    {
                        _smtc.ControlAsync(reqId, sessionId, action, pos);
                    }
                    else
                    {
                        SendJson("{\"t\":\"media_ack\",\"reqId\":\"" + EscapeJson(reqId) + "\",\"ok\":false,\"error\":\"SMTC not initialized\"}");
                    }
                }
                else if (json.Contains("\"cmd\":\"get_media\""))
                {
                    if (_smtc != null) _smtc.RefreshNow(true);
                }
                else if (json.Contains("\"cmd\":\"ocr_b64\""))
                {
                    string reqId = ParseString(json, "\"reqId\":");
                    string b64 = ParseString(json, "\"b64\":");
                    Task.Run(async () =>
                    {
                        try
                        {
                            byte[] bytes = Convert.FromBase64String(b64 ?? "");
                            string text = await RunWinRtOcrFromBytesAsync(bytes);
                            SendJson(string.Format("{{\"t\":\"ocr_res\",\"reqId\":\"{0}\",\"ok\":true,\"text\":\"{1}\"}}",
                                EscapeJson(reqId ?? ""), EscapeJson(text ?? "")));
                        }
                        catch (Exception ex)
                        {
                            SendJson(string.Format("{{\"t\":\"ocr_res\",\"reqId\":\"{0}\",\"ok\":false,\"error\":\"{1}\"}}",
                                EscapeJson(reqId ?? ""), EscapeJson(ex.Message)));
                        }
                    });
                }
                else if (json.Contains("\"cmd\":\"get_devices\""))
                {
                    EmitBluetoothDevices();
                }
                else if (json.Contains("\"cmd\":\"get_state\""))
                {
                    if (_audio != null) _audio.EmitCurrent();
                    if (_brightness != null) _brightness.EmitCurrent();
                    if (_smtc != null) _smtc.RefreshNow(true);
                    EmitStats();
                }
            }
            catch (Exception ex)
            {
                SendJson("{\"t\":\"error\",\"cmd\":\"process\",\"msg\":\"" + EscapeJson(ex.Message) + "\"}");
            }
        }

        private static bool IsForegroundFullscreen()
        {
            IntPtr fg = NativeMethods.GetForegroundWindow();
            if (fg == IntPtr.Zero) return false;
            StringBuilder cls = new StringBuilder(128);
            NativeMethods.GetClassName(fg, cls, cls.Capacity);
            string c = cls.ToString();
            if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd") return false;

            uint pid;
            NativeMethods.GetWindowThreadProcessId(fg, out pid);
            if (pid == (uint)Process.GetCurrentProcess().Id) return false;

            NativeMethods.RECT wr;
            if (!NativeMethods.GetWindowRect(fg, out wr)) return false;

            IntPtr mon = NativeMethods.MonitorFromWindow(fg, 2 /* MONITOR_DEFAULTTONEAREST */);
            if (mon == IntPtr.Zero) return false;
            NativeMethods.MONITORINFO mi = new NativeMethods.MONITORINFO();
            mi.cbSize = Marshal.SizeOf(typeof(NativeMethods.MONITORINFO));
            if (!NativeMethods.GetMonitorInfo(mon, ref mi)) return false;

            return wr.Left <= mi.rcMonitor.Left &&
                   wr.Top <= mi.rcMonitor.Top &&
                   wr.Right >= mi.rcMonitor.Right &&
                   wr.Bottom >= mi.rcMonitor.Bottom;
        }

        private static void EmitBluetoothDevices()
        {
            // Query real connected Bluetooth audio / HID devices via WMI; never invent battery levels
            List<string> items = new List<string>();
            try
            {
                using (var searcher = new ManagementObjectSearcher(
                    "SELECT Name, DeviceID, PNPClass, Status FROM Win32_PnPEntity WHERE Status='OK' AND (PNPClass='AudioEndpoint' OR PNPClass='Bluetooth')"))
                {
                    HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    foreach (ManagementObject obj in searcher.Get())
                    {
                        string name = (obj["Name"] ?? "").ToString().Trim();
                        string pnpClass = (obj["PNPClass"] ?? "").ToString();
                        string devId = (obj["DeviceID"] ?? "").ToString();
                        if (string.IsNullOrEmpty(name)) continue;
                        if (devId.StartsWith("USB\\", StringComparison.OrdinalIgnoreCase) || devId.StartsWith("PCI\\", StringComparison.OrdinalIgnoreCase)) continue;
                        if (pnpClass == "Bluetooth" && (name.Contains("Enumerator") || name.Contains("Adapter") || name.Contains("Radio") || name.Contains("Protocol") || name.Contains("Service") || name.Contains("Avrcp") || name.Contains("Hands-Free") || name.Contains("A2DP") || name.Contains("Wireless Bluetooth")))
                            continue;
                        if (pnpClass == "AudioEndpoint" && !devId.Contains("BTHENUM") && !name.ToLower().Contains("airpods") && !name.ToLower().Contains("headphone") && !name.ToLower().Contains("buds") && !name.ToLower().Contains("bluetooth"))
                            continue;
                        string clean = name.Replace("Stereo", "").Replace("Hands-Free", "").Trim();
                        if (seen.Contains(clean)) continue;
                        seen.Add(clean);

                        string kind = "audio";
                        string nl = clean.ToLower();
                        if (nl.Contains("airpods") || nl.Contains("buds") || nl.Contains("earbud")) kind = "earbuds";
                        else if (nl.Contains("headphone") || nl.Contains("wh-") || nl.Contains("qc")) kind = "headphones";
                        else if (nl.Contains("speaker") || nl.Contains("jbl") || nl.Contains("bose")) kind = "speaker";

                        items.Add(string.Format(
                            "{{\"id\":\"{0}\",\"name\":\"{1}\",\"connected\":true,\"type\":\"{2}\",\"battery\":null}}",
                            EscapeJson(devId), EscapeJson(clean), kind));
                    }
                }
            }
            catch {}
            SendJson("{\"t\":\"devices\",\"items\":[" + string.Join(",", items.ToArray()) + "]}");
        }

        private static void OnClipboardChanged()
        {
            try
            {
                uint lastInput = GetLastInputTime();
                uint now = (uint)Environment.TickCount;
                bool isUserInput = (now - lastInput) <= 1200;

                string owner = GetClipboardOwnerProcessName();
                string text = "";
                string type = "unknown";
                int length = 0;

                if (NativeMethods.IsClipboardFormatAvailable(NativeMethods.CF_UNICODETEXT))
                {
                    type = "text";
                    if (NativeMethods.OpenClipboard(IntPtr.Zero))
                    {
                        IntPtr handle = NativeMethods.GetClipboardData(NativeMethods.CF_UNICODETEXT);
                        if (handle != IntPtr.Zero)
                        {
                            IntPtr ptr = NativeMethods.GlobalLock(handle);
                            if (ptr != IntPtr.Zero)
                            {
                                text = Marshal.PtrToStringUni(ptr) ?? "";
                                length = text.Length;
                                NativeMethods.GlobalUnlock(handle);
                            }
                        }
                        NativeMethods.CloseClipboard();
                    }

                    if (text.StartsWith("http://") || text.StartsWith("https://")) type = "link";
                }
                else if (NativeMethods.IsClipboardFormatAvailable(NativeMethods.CF_HDROP))
                {
                    type = "files";
                }
                else if (NativeMethods.IsClipboardFormatAvailable(NativeMethods.CF_BITMAP))
                {
                    type = "image";
                }

                string preview = text.Length > 2000 ? text.Substring(0, 2000) : text;
                SendJson(string.Format("{{\"t\":\"clip\",\"type\":\"{0}\",\"len\":{1},\"owner\":\"{2}\",\"user\":{3},\"text\":\"{4}\"}}",
                    type, length, EscapeJson(owner), isUserInput ? "true" : "false", EscapeJson(preview)));
            }
            catch {}
        }

        private static void OnStatsTick(object state)
        {
            if (!_statsSubscribed) return;
            EmitStats();
        }

        private static void EmitStats()
        {
            try
            {
                double cpu = GetCpuUsage();

                NativeMethods.MEMORYSTATUSEX mem = new NativeMethods.MEMORYSTATUSEX();
                mem.dwLength = (uint)Marshal.SizeOf(typeof(NativeMethods.MEMORYSTATUSEX));
                NativeMethods.GlobalMemoryStatusEx(ref mem);

                double ramTotalGB = Math.Round((double)mem.ullTotalPhys / (1024 * 1024 * 1024), 1);
                double ramUsedGB = Math.Round((double)(mem.ullTotalPhys - mem.ullAvailPhys) / (1024 * 1024 * 1024), 1);
                int ramPct = (int)mem.dwMemoryLoad;

                ulong freeBytes, totalBytes, totalFree;
                string sysDrive = Path.GetPathRoot(Environment.SystemDirectory);
                NativeMethods.GetDiskFreeSpaceEx(sysDrive, out freeBytes, out totalBytes, out totalFree);
                double diskTotalGB = Math.Round((double)totalBytes / (1024 * 1024 * 1024), 1);
                double diskUsedGB = Math.Round((double)(totalBytes - freeBytes) / (1024 * 1024 * 1024), 1);
                int diskPct = totalBytes > 0 ? (int)Math.Round(((double)(totalBytes - freeBytes) / totalBytes) * 100) : 0;

                NativeMethods.SYSTEM_POWER_STATUS pwr;
                NativeMethods.GetSystemPowerStatus(out pwr);
                int batteryPct = pwr.BatteryLifePercent != 255 ? pwr.BatteryLifePercent : -1;
                bool isCharging = (pwr.BatteryFlag & 8) != 0 || pwr.ACLineStatus == 1;

                SendJson(string.Format(System.Globalization.CultureInfo.InvariantCulture,
                    "{{\"t\":\"stats\",\"cpu\":{0:F1},\"ram\":{1},\"ramUsed\":{2:F1},\"ramTotal\":{3:F1},\"disk\":{4},\"diskUsed\":{5:F1},\"diskTotal\":{6:F1},\"battery\":{7},\"charging\":{8}}}",
                    cpu, ramPct, ramUsedGB, ramTotalGB, diskPct, diskUsedGB, diskTotalGB, batteryPct, isCharging ? "true" : "false"));
            }
            catch {}
        }

        private static double GetCpuUsage()
        {
            long idleTime, kernelTime, userTime;
            if (NativeMethods.GetSystemTimes(out idleTime, out kernelTime, out userTime))
            {
                if (_prevKernelTime == 0)
                {
                    _prevIdleTime = idleTime;
                    _prevKernelTime = kernelTime;
                    _prevUserTime = userTime;
                    return 0;
                }

                long usrDiff = userTime - _prevUserTime;
                long kerDiff = kernelTime - _prevKernelTime;
                long idlDiff = idleTime - _prevIdleTime;

                long sys = usrDiff + kerDiff;
                if (sys > 0)
                {
                    double cpu = ((double)(sys - idlDiff) / sys) * 100.0;
                    _prevIdleTime = idleTime;
                    _prevKernelTime = kernelTime;
                    _prevUserTime = userTime;
                    return Math.Max(0.0, Math.Min(100.0, cpu));
                }
            }
            return 0;
        }

        private static uint GetLastInputTime()
        {
            NativeMethods.LASTINPUTINFO lii = new NativeMethods.LASTINPUTINFO();
            lii.cbSize = (uint)Marshal.SizeOf(typeof(NativeMethods.LASTINPUTINFO));
            if (NativeMethods.GetLastInputInfo(ref lii))
            {
                return lii.dwTime;
            }
            return 0;
        }

        private static string GetClipboardOwnerProcessName()
        {
            try
            {
                IntPtr hwnd = NativeMethods.GetClipboardOwner();
                if (hwnd != IntPtr.Zero)
                {
                    uint pid;
                    NativeMethods.GetWindowThreadProcessId(hwnd, out pid);
                    if (pid > 0)
                    {
                        using (Process p = Process.GetProcessById((int)pid))
                        {
                            return p.ProcessName + ".exe";
                        }
                    }
                }
            }
            catch {}
            return "unknown";
        }

        private static void ToggleDesktop()
        {
            try
            {
                Type shellType = Type.GetTypeFromProgID("Shell.Application");
                if (shellType != null)
                {
                    dynamic shell = Activator.CreateInstance(shellType);
                    shell.ToggleDesktop();
                    return;
                }
            }
            catch {}

            NativeMethods.keybd_event(0x5B, 0, 0, UIntPtr.Zero);
            NativeMethods.keybd_event(0x44, 0, 0, UIntPtr.Zero);
            NativeMethods.keybd_event(0x44, 0, 2, UIntPtr.Zero);
            NativeMethods.keybd_event(0x5B, 0, 2, UIntPtr.Zero);
        }

        public static string EscapeJson(string s)
        {
            if (s == null) return "";
            StringBuilder sb = new StringBuilder(s.Length);
            foreach (char ch in s)
            {
                if (ch == '\\') sb.Append("\\\\");
                else if (ch == '"') sb.Append("\\\"");
                else if (ch == '\r') sb.Append("\\r");
                else if (ch == '\n') sb.Append("\\n");
                else if (ch == '\t') sb.Append("\\t");
                else if (ch < ' ') sb.AppendFormat("\\u{0:X4}", (int)ch);
                else sb.Append(ch);
            }
            return sb.ToString();
        }

        private static string ParseString(string s, string key)
        {
            try
            {
                int idx = s.IndexOf(key);
                if (idx < 0) return "";
                int start = s.IndexOf('\"', idx + key.Length);
                if (start < 0) return "";
                start++;
                int end = s.IndexOf('\"', start);
                if (end < 0) return "";
                return s.Substring(start, end - start);
            }
            catch { return ""; }
        }

        private static float ParseFloat(string s, string key, float def)
        {
            int idx = s.IndexOf(key);
            if (idx >= 0)
            {
                int start = idx + key.Length;
                int end = s.IndexOfAny(new char[] { ',', '}', ']' }, start);
                string sub = (end > start ? s.Substring(start, end - start) : s.Substring(start)).Trim();
                float val;
                if (float.TryParse(sub, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out val))
                    return val;
            }
            return def;
        }

        private static int ParseInt(string s, string key, int def)
        {
            int idx = s.IndexOf(key);
            if (idx >= 0)
            {
                int start = idx + key.Length;
                int end = s.IndexOfAny(new char[] { ',', '}', ']' }, start);
                string sub = (end > start ? s.Substring(start, end - start) : s.Substring(start)).Trim();
                int val;
                if (int.TryParse(sub, out val))
                    return val;
            }
            return def;
        }

        private static bool? ParseBool(string s, string key)
        {
            int idx = s.IndexOf(key);
            if (idx >= 0)
            {
                int start = idx + key.Length;
                int end = s.IndexOfAny(new char[] { ',', '}', ']' }, start);
                string sub = (end > start ? s.Substring(start, end - start) : s.Substring(start)).Trim().ToLower();
                if (sub == "true") return true;
                if (sub == "false") return false;
            }
            return null;
        }

        private static long ParseLong(string s, string key, long def)
        {
            try
            {
                int idx = s.IndexOf(key);
                if (idx < 0) return def;
                int start = idx + key.Length;
                int end = s.IndexOfAny(new char[] { ',', '}', ']' }, start);
                string sub = (end > start ? s.Substring(start, end - start) : s.Substring(start)).Trim().Trim('"');
                long val;
                if (long.TryParse(sub, out val)) return val;
            }
            catch {}
            return def;
        }

        public static void DisableWindowShadow(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero) return;
            try
            {
                SendJson("{\"t\":\"shadow_disabled\",\"hwnd\":\"" + hwnd.ToString() + "\"}");
            }
            catch (Exception ex)
            {
                SendJson("{\"t\":\"error\",\"module\":\"shadow\",\"msg\":\"" + EscapeJson(ex.Message) + "\"}");
            }
        }
    }

    // ── Event-Driven WinRT SMTC Controller (All Sessions) ──
    class SmtcController
    {
        private GlobalSystemMediaTransportControlsSessionManager _mgr;
        private readonly object _lock = new object();
        private readonly Dictionary<string, GlobalSystemMediaTransportControlsSession> _subscribed =
            new Dictionary<string, GlobalSystemMediaTransportControlsSession>();
        private readonly Dictionary<string, long> _lastEventTicks = new Dictionary<string, long>();
        private GlobalSystemMediaTransportControlsSession _activeSession;
        private string _activeSessionId = "";
        private DateTime _lastAnyEventUtc = DateTime.UtcNow;
        private Timer _safetyTimer;
        private string _lastEmitSig = "";
        private string _lastArtSig = "";
        private string _cachedArtDataUrl = "";
        private int _artFetchGen = 0;
        private readonly object _ackLock = new object();
        private ManualResetEventSlim _ackWaiter = null;

        public bool IsPlaying { get; private set; }

        public async Task InitAsync()
        {
            _mgr = await GlobalSystemMediaTransportControlsSessionManager.RequestAsync().AsTask();
            _mgr.SessionsChanged += (s, e) => { NoteEvent(); SyncSessions(); RefreshNow(false); };
            _mgr.CurrentSessionChanged += (s, e) => { NoteEvent(); SyncSessions(); RefreshNow(false); };
            SyncSessions();
            RefreshNow(true);

            // Safety net: if no event arrived for 5s and a known media process exists, re-read every 2s
            _safetyTimer = new Timer(_ =>
            {
                try
                {
                    if ((DateTime.UtcNow - _lastAnyEventUtc).TotalSeconds >= 5.0 && HasKnownMediaProcess())
                    {
                        SyncSessions();
                        RefreshNow(false);
                    }
                }
                catch {}
            }, null, 2000, 2000);
        }

        private void NoteEvent()
        {
            _lastAnyEventUtc = DateTime.UtcNow;
            lock (_ackLock)
            {
                if (_ackWaiter != null) _ackWaiter.Set();
            }
        }

        private bool HasKnownMediaProcess()
        {
            string[] names = { "Spotify", "chrome", "msedge", "firefox", "brave", "opera", "Music.UI" };
            foreach (string n in names)
            {
                try
                {
                    if (Process.GetProcessesByName(n).Length > 0) return true;
                }
                catch {}
            }
            return false;
        }

        private void SyncSessions()
        {
            if (_mgr == null) return;
            lock (_lock)
            {
                var sessions = _mgr.GetSessions();
                var aliveIds = new HashSet<string>();
                for (int i = 0; i < sessions.Count; i++)
                {
                    var s = sessions[i];
                    string id = s.SourceAppUserModelId + "#" + i;
                    aliveIds.Add(id);
                    if (!_subscribed.ContainsKey(id))
                    {
                        _subscribed[id] = s;
                        _lastEventTicks[id] = DateTime.UtcNow.Ticks;
                        string capturedId = id;
                        s.PlaybackInfoChanged += (sender, args) =>
                        {
                            NoteEvent();
                            lock (_lock) { _lastEventTicks[capturedId] = DateTime.UtcNow.Ticks; }
                            RefreshNow(false);
                        };
                        s.MediaPropertiesChanged += (sender, args) =>
                        {
                            NoteEvent();
                            lock (_lock) { _lastEventTicks[capturedId] = DateTime.UtcNow.Ticks; }
                            RefreshNow(true);
                        };
                        s.TimelinePropertiesChanged += (sender, args) =>
                        {
                            NoteEvent();
                            EmitTimelineOnly(sender);
                        };
                    }
                }
                var dead = new List<string>();
                foreach (var kv in _subscribed)
                {
                    if (!aliveIds.Contains(kv.Key)) dead.Add(kv.Key);
                }
                foreach (var k in dead)
                {
                    _subscribed.Remove(k);
                    _lastEventTicks.Remove(k);
                }
            }
        }

        private GlobalSystemMediaTransportControlsSession PickBestSession()
        {
            if (_mgr == null) return null;
            var sessions = _mgr.GetSessions();
            GlobalSystemMediaTransportControlsSession bestPlaying = null;
            long bestPlayingTicks = -1;
            GlobalSystemMediaTransportControlsSession bestPaused = null;
            long bestPausedTicks = -1;

            lock (_lock)
            {
                for (int i = 0; i < sessions.Count; i++)
                {
                    var s = sessions[i];
                    string id = s.SourceAppUserModelId + "#" + i;
                    long ticks = _lastEventTicks.ContainsKey(id) ? _lastEventTicks[id] : 0;
                    var status = s.GetPlaybackInfo().PlaybackStatus;
                    if (status == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing)
                    {
                        if (bestPlaying == null || ticks >= bestPlayingTicks)
                        {
                            bestPlaying = s;
                            bestPlayingTicks = ticks;
                        }
                    }
                    else if (status == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused)
                    {
                        if (bestPaused == null || ticks >= bestPausedTicks)
                        {
                            bestPaused = s;
                            bestPausedTicks = ticks;
                        }
                    }
                }
            }
            if (bestPlaying != null) return bestPlaying;
            return bestPaused ?? _mgr.GetCurrentSession();
        }

        private string GetSessionId(GlobalSystemMediaTransportControlsSession target)
        {
            if (target == null) return "";
            lock (_lock)
            {
                foreach (var kv in _subscribed)
                {
                    if (kv.Value == target) return kv.Key;
                }
            }
            return target.SourceAppUserModelId ?? "";
        }

        private void EmitTimelineOnly(GlobalSystemMediaTransportControlsSession s)
        {
            try
            {
                if (_activeSession == null || s != _activeSession) return;
                var tl = s.GetTimelineProperties();
                var pb = s.GetPlaybackInfo();
                bool playing = pb.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
                double pos = tl.Position.TotalSeconds;
                double dur = tl.EndTime.TotalSeconds;
                Program.SendJson(string.Format(System.Globalization.CultureInfo.InvariantCulture,
                    "{{\"t\":\"media_tl\",\"sessionId\":\"{0}\",\"pos\":{1:F1},\"dur\":{2:F1},\"playing\":{3}}}",
                    Program.EscapeJson(_activeSessionId), pos, dur, playing ? "true" : "false"));
            }
            catch {}
        }

        public void RefreshNow(bool forceArt)
        {
            Task.Run(async () =>
            {
                try
                {
                    var s = PickBestSession();
                    _activeSession = s;
                    _activeSessionId = GetSessionId(s);
                    if (s == null)
                    {
                        IsPlaying = false;
                        if (_lastEmitSig != "inactive")
                        {
                            _lastEmitSig = "inactive";
                            _lastArtSig = "";
                            _cachedArtDataUrl = "";
                            Program.SendJson("{\"t\":\"media\",\"active\":false,\"playing\":false}");
                        }
                        return;
                    }

                    var pb = s.GetPlaybackInfo();
                    bool playing = pb.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
                    var ctrls = pb.Controls;
                    bool canPlay = ctrls != null && ctrls.IsPlayEnabled;
                    bool canPause = ctrls != null && ctrls.IsPauseEnabled;
                    bool canNext = ctrls != null && ctrls.IsNextEnabled;
                    bool canPrev = ctrls != null && ctrls.IsPreviousEnabled;
                    bool canSeek = ctrls != null && ctrls.IsPlaybackPositionEnabled;
                    IsPlaying = playing;
                    var tl = s.GetTimelineProperties();
                    double pos = tl.Position.TotalSeconds;
                    double dur = tl.EndTime.TotalSeconds;
                    string appId = s.SourceAppUserModelId ?? "";
                    string appName = NormalizeAppName(appId, "");

                    var props = await s.TryGetMediaPropertiesAsync().AsTask();
                    string title = (props != null ? props.Title : "") ?? "";
                    string artist = (props != null ? props.Artist : "") ?? "";
                    string album = (props != null ? props.AlbumTitle : "") ?? "";

                    if (title.EndsWith(" - YouTube", StringComparison.OrdinalIgnoreCase))
                    {
                        title = title.Substring(0, title.Length - 10).Trim();
                        appName = "YouTube";
                    }
                    else if (title.EndsWith(" - YouTube Music", StringComparison.OrdinalIgnoreCase))
                    {
                        title = title.Substring(0, title.Length - 16).Trim();
                        appName = "YouTube Music";
                    }
                    else
                    {
                        appName = NormalizeAppName(appId, title);
                    }

                    if (string.IsNullOrEmpty(title) && string.IsNullOrEmpty(artist))
                    {
                        IsPlaying = false;
                        if (_lastEmitSig != "inactive")
                        {
                            _lastEmitSig = "inactive";
                            Program.SendJson("{\"t\":\"media\",\"active\":false,\"playing\":false}");
                        }
                        return;
                    }

                    string trackSig = title + "|" + artist + "|" + album + "|" + appName;
                    bool trackChanged = (trackSig != _lastArtSig);
                    if (trackChanged)
                    {
                        _lastArtSig = trackSig;
                        _cachedArtDataUrl = "";
                    }

                    // Emit metadata IMMEDIATELY (0ms artwork race block)
                    string emitSig = _activeSessionId + "|" + trackSig + "|" + (playing ? "1" : "0");
                    if (emitSig != _lastEmitSig || forceArt)
                    {
                        _lastEmitSig = emitSig;
                        EmitTrackJson(_activeSessionId, title, artist, album, appName, playing, pos, dur, _cachedArtDataUrl, canPlay, canPause, canNext, canPrev, canSeek);
                    }

                    // Fetch thumbnail (with retry up to 5 times, 150ms backoff when SMTC thumbnail arrives late)
                    if (trackChanged || forceArt || string.IsNullOrEmpty(_cachedArtDataUrl))
                    {
                        int gen = Interlocked.Increment(ref _artFetchGen);
                        string art = await ReadThumbnailWithRetryAsync(s, props, gen);
                        if (gen == _artFetchGen && !string.IsNullOrEmpty(art) && art != _cachedArtDataUrl)
                        {
                            _cachedArtDataUrl = art;
                            EmitTrackJson(_activeSessionId, title, artist, album, appName, playing, pos, dur, _cachedArtDataUrl, canPlay, canPause, canNext, canPrev, canSeek);
                        }
                    }
                }
                catch {}
            });
        }

        private async Task<string> ReadThumbnailWithRetryAsync(
            GlobalSystemMediaTransportControlsSession session,
            GlobalSystemMediaTransportControlsSessionMediaProperties initialProps,
            int gen)
        {
            var props = initialProps;
            for (int attempt = 0; attempt < 5; attempt++)
            {
                if (gen != _artFetchGen) return "";
                try
                {
                    if (props != null && props.Thumbnail != null)
                    {
                        using (var stream = await props.Thumbnail.OpenReadAsync().AsTask())
                        using (var netStream = stream.AsStreamForRead())
                        {
                            if (netStream.Length > 0 && netStream.Length < 4194304)
                            {
                                using (var ms = new MemoryStream())
                                {
                                    netStream.CopyTo(ms);
                                    byte[] bytes = ms.ToArray();
                                    if (bytes.Length >= 16)
                                    {
                                        return "data:image/jpeg;base64," + Convert.ToBase64String(bytes);
                                    }
                                }
                            }
                        }
                    }
                }
                catch {}

                await Task.Delay(150);
                if (gen != _artFetchGen) return "";
                try { props = await session.TryGetMediaPropertiesAsync().AsTask(); } catch {}
            }
            return "";
        }

        private static void EmitTrackJson(string sessionId, string title, string artist, string album, string app, bool playing, double pos, double dur, string art,
            bool canPlay, bool canPause, bool canNext, bool canPrev, bool canSeek)
        {
            Program.SendJson(string.Format(System.Globalization.CultureInfo.InvariantCulture,
                "{{\"t\":\"media\",\"active\":true,\"sessionId\":\"{0}\",\"title\":\"{1}\",\"artist\":\"{2}\",\"album\":\"{3}\",\"app\":\"{4}\",\"playing\":{5},\"pos\":{6:F1},\"duration\":{7:F1},\"art\":\"{8}\",\"controls\":{{\"play\":{9},\"pause\":{10},\"next\":{11},\"prev\":{12},\"seek\":{13}}}}}",
                Program.EscapeJson(sessionId ?? ""),
                Program.EscapeJson(title),
                Program.EscapeJson(artist),
                Program.EscapeJson(album),
                Program.EscapeJson(app),
                playing ? "true" : "false",
                pos,
                dur,
                Program.EscapeJson(art ?? ""),
                canPlay ? "true" : "false",
                canPause ? "true" : "false",
                canNext ? "true" : "false",
                canPrev ? "true" : "false",
                canSeek ? "true" : "false"));
        }

        private static string NormalizeAppName(string appId, string title)
        {
            string l = (appId ?? "").ToLower();
            if (l.Contains("spotify")) return "Spotify";
            if (l.Contains("applemusic") || l.Contains("itunes")) return "Apple Music";
            if (l.Contains("chrome") || l.Contains("msedge") || l.Contains("firefox") || l.Contains("brave"))
            {
                try
                {
                    foreach (var p in Process.GetProcesses())
                    {
                        string wt = p.MainWindowTitle ?? "";
                        if (!string.IsNullOrEmpty(wt) && (wt.IndexOf("YouTube Music", StringComparison.OrdinalIgnoreCase) >= 0))
                            return "YouTube Music";
                        if (!string.IsNullOrEmpty(wt) && (wt.IndexOf("YouTube", StringComparison.OrdinalIgnoreCase) >= 0))
                            return "YouTube";
                        if (!string.IsNullOrEmpty(wt) && (wt.IndexOf("Spotify", StringComparison.OrdinalIgnoreCase) >= 0))
                            return "Spotify";
                    }
                }
                catch {}
                return "Browser";
            }
            return string.IsNullOrEmpty(appId) ? "Media" : appId;
        }

        private GlobalSystemMediaTransportControlsSession ResolveTargetSession(string sessionId)
        {
            SyncSessions();
            lock (_lock)
            {
                if (!string.IsNullOrEmpty(sessionId))
                {
                    if (_subscribed.ContainsKey(sessionId)) return _subscribed[sessionId];
                    string appPrefix = sessionId.Split('#')[0];
                    foreach (var kv in _subscribed)
                    {
                        if (!string.IsNullOrEmpty(appPrefix) && kv.Key.StartsWith(appPrefix, StringComparison.OrdinalIgnoreCase))
                            return kv.Value;
                    }
                }
            }
            return _activeSession ?? PickBestSession();
        }

        public void ControlAsync(string reqId, string sessionId, string action, double posSec)
        {
            Task.Run(async () =>
            {
                var s = ResolveTargetSession(sessionId);
                string resolvedId = GetSessionId(s);
                bool smtcOk = false;
                string method = "smtc";
                string err = "";

                var waiter = new ManualResetEventSlim(false);
                lock (_ackLock) { _ackWaiter = waiter; }

                try
                {
                    if (s != null)
                    {
                        var pb = s.GetPlaybackInfo();
                        bool wasPlaying = pb.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
                        var ctrls = pb.Controls;
                        string effAction = action;
                        if (effAction == "playPause" || effAction == "toggle")
                        {
                            effAction = wasPlaying ? "pause" : "play";
                        }

                        if (effAction == "pause")
                        {
                            if (!wasPlaying)
                            {
                                smtcOk = true; // already paused; avoid toggling back on
                            }
                            else if (ctrls != null && ctrls.IsPauseEnabled)
                                smtcOk = await s.TryPauseAsync().AsTask();
                            else
                                smtcOk = await s.TryTogglePlayPauseAsync().AsTask();
                        }
                        else if (effAction == "play")
                        {
                            if (wasPlaying)
                            {
                                smtcOk = true; // already playing; avoid toggling off
                            }
                            else if (ctrls != null && ctrls.IsPlayEnabled)
                                smtcOk = await s.TryPlayAsync().AsTask();
                            else
                                smtcOk = await s.TryTogglePlayPauseAsync().AsTask();
                        }
                        else if (effAction == "next")
                        {
                            if (ctrls == null || ctrls.IsNextEnabled)
                                smtcOk = await s.TrySkipNextAsync().AsTask();
                        }
                        else if (effAction == "previous" || effAction == "prev")
                        {
                            if (ctrls == null || ctrls.IsPreviousEnabled)
                                smtcOk = await s.TrySkipPreviousAsync().AsTask();
                        }
                        else if (effAction == "seek" && posSec >= 0)
                        {
                            if (ctrls == null || ctrls.IsPlaybackPositionEnabled)
                                smtcOk = await s.TryChangePlaybackPositionAsync((long)(posSec * 10000000.0)).AsTask();
                        }
                    }
                    else
                    {
                        err = "No active SMTC session";
                    }

                    bool eventConfirmed = smtcOk && waiter.Wait(700);
                    if (!smtcOk || !eventConfirmed)
                    {
                        byte vk = 0;
                        if (action == "playPause" || action == "play" || action == "pause" || action == "toggle") vk = 0xB3;
                        else if (action == "next") vk = 0xB0;
                        else if (action == "previous" || action == "prev") vk = 0xB1;

                        if (vk != 0)
                        {
                            method = "sendinput";
                            waiter.Reset();
                            NativeMethods.SendMediaKey(vk);
                            smtcOk = waiter.Wait(450);
                            if (!smtcOk && string.IsNullOrEmpty(err)) err = "No playback confirmation within timeout";
                        }
                        else if (!smtcOk && string.IsNullOrEmpty(err))
                        {
                            err = "Command not supported by active player";
                        }
                    }

                    RefreshNow(false);
                    bool curPlaying = s != null
                        ? (s.GetPlaybackInfo().PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing)
                        : IsPlaying;

                    Program.SendJson(string.Format(
                        "{{\"t\":\"media_ack\",\"reqId\":\"{0}\",\"ok\":{1},\"playing\":{2},\"method\":\"{3}\",\"sessionId\":\"{4}\",\"error\":\"{5}\"}}",
                        Program.EscapeJson(reqId ?? ""),
                        smtcOk ? "true" : "false",
                        curPlaying ? "true" : "false",
                        method,
                        Program.EscapeJson(resolvedId),
                        Program.EscapeJson(err)));
                }
                catch (Exception ex)
                {
                    Program.SendJson(string.Format(
                        "{{\"t\":\"media_ack\",\"reqId\":\"{0}\",\"ok\":false,\"playing\":{1},\"method\":\"{2}\",\"sessionId\":\"{3}\",\"error\":\"{4}\"}}",
                        Program.EscapeJson(reqId ?? ""),
                        IsPlaying ? "true" : "false",
                        method,
                        Program.EscapeJson(resolvedId),
                        Program.EscapeJson(ex.Message)));
                }
                finally
                {
                    lock (_ackLock) { if (_ackWaiter == waiter) _ackWaiter = null; }
                    waiter.Dispose();
                }
            });
        }
    }

    // ── Windows Message-Only Window for Event Notifications ──
    class MessageWindow
    {
        public event Action ClipboardChanged;
        public event Action DeviceChanged;

        private IntPtr _hwnd;
        private NativeMethods.WndProc _wndProcDelegate;

        public void Run()
        {
            _wndProcDelegate = CustomWndProc;
            NativeMethods.WNDCLASSEX wx = new NativeMethods.WNDCLASSEX();
            wx.cbSize = (uint)Marshal.SizeOf(typeof(NativeMethods.WNDCLASSEX));
            wx.lpfnWndProc = _wndProcDelegate;
            wx.lpszClassName = "SakhiNativeMsgWin_" + Guid.NewGuid().ToString("N");

            NativeMethods.RegisterClassEx(ref wx);
            _hwnd = NativeMethods.CreateWindowEx(0, wx.lpszClassName, "SakhiNativeMsgWin", 0, 0, 0, 0, 0, new IntPtr(-3), IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);

            if (_hwnd != IntPtr.Zero)
            {
                NativeMethods.AddClipboardFormatListener(_hwnd);
            }

            NativeMethods.MSG msg;
            while (NativeMethods.GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
            {
                NativeMethods.TranslateMessage(ref msg);
                NativeMethods.DispatchMessage(ref msg);
            }

            if (_hwnd != IntPtr.Zero)
            {
                NativeMethods.RemoveClipboardFormatListener(_hwnd);
            }
        }

        private IntPtr CustomWndProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam)
        {
            const uint WM_CLIPBOARDUPDATE = 0x031D;
            const uint WM_DEVICECHANGE = 0x0219;

            if (msg == WM_CLIPBOARDUPDATE)
            {
                if (ClipboardChanged != null) ClipboardChanged();
                return IntPtr.Zero;
            }
            else if (msg == WM_DEVICECHANGE)
            {
                if (DeviceChanged != null) DeviceChanged();
                return IntPtr.Zero;
            }

            return NativeMethods.DefWindowProc(hWnd, msg, wParam, lParam);
        }
    }

    // ── CoreAudio Controller (IAudioEndpointVolume + IAudioMeterInformation) ──
    class CoreAudioController
    {
        public delegate void VolumeChangedHandler(float volume, bool muted, string deviceName);
        public event VolumeChangedHandler VolumeChanged;

        private NativeMethods.IAudioEndpointVolume _endpoint;
        private NativeMethods.IAudioMeterInformation _meter;
        private AudioEndpointVolumeCallback _callback;
        private string _deviceName = "Speakers";

        public CoreAudioController()
        {
            InitEndpoint();
        }

        private void InitEndpoint()
        {
            try
            {
                NativeMethods.MMDeviceEnumerator enumerator = new NativeMethods.MMDeviceEnumerator();
                NativeMethods.IMMDeviceEnumerator devEnum = (NativeMethods.IMMDeviceEnumerator)enumerator;

                NativeMethods.IMMDevice device;
                devEnum.GetDefaultAudioEndpoint(0 /* eRender */, 1 /* eMultimedia */, out device);

                if (device != null)
                {
                    Guid iid = typeof(NativeMethods.IAudioEndpointVolume).GUID;
                    object o;
                    device.Activate(ref iid, 23 /* CLSCTX_ALL */, IntPtr.Zero, out o);
                    _endpoint = (NativeMethods.IAudioEndpointVolume)o;

                    _callback = new AudioEndpointVolumeCallback(this);
                    GCHandle.Alloc(_callback);
                    _endpoint.RegisterControlChangeNotify(_callback);

                    try
                    {
                        Guid meterIid = typeof(NativeMethods.IAudioMeterInformation).GUID;
                        object mo;
                        device.Activate(ref meterIid, 23, IntPtr.Zero, out mo);
                        _meter = (NativeMethods.IAudioMeterInformation)mo;
                    }
                    catch {}
                }
            }
            catch {}
        }

        public float GetPeakLevel()
        {
            if (_meter == null) return 0f;
            try
            {
                float peak = 0f;
                _meter.GetPeakValue(out peak);
                return Math.Max(0f, Math.Min(1f, peak));
            }
            catch { return 0f; }
        }

        public void EmitCurrent()
        {
            if (_endpoint == null) return;
            try
            {
                float vol;
                _endpoint.GetMasterVolumeLevelScalar(out vol);
                bool muted;
                _endpoint.GetMute(out muted);
                if (VolumeChanged != null) VolumeChanged(vol, muted, _deviceName);
            }
            catch {}
        }

        public void SetVolume(float vol, bool? muted)
        {
            if (_endpoint == null) return;
            try
            {
                if (vol >= 0f)
                {
                    vol = Math.Max(0f, Math.Min(1f, vol));
                    _endpoint.SetMasterVolumeLevelScalar(vol, IntPtr.Zero);
                }
                if (muted.HasValue)
                {
                    _endpoint.SetMute(muted.Value, IntPtr.Zero);
                }
            }
            catch {}
        }

        public void OnNotify(float vol, bool muted)
        {
            if (VolumeChanged != null) VolumeChanged(vol, muted, _deviceName);
        }
    }

    class AudioEndpointVolumeCallback : NativeMethods.IAudioEndpointVolumeCallback
    {
        private CoreAudioController _parent;
        public AudioEndpointVolumeCallback(CoreAudioController parent) { _parent = parent; }

        public int OnNotify(IntPtr pNotify)
        {
            try
            {
                if (pNotify != IntPtr.Zero && _parent != null)
                {
                    bool muted = Marshal.ReadInt32(pNotify, 16) != 0;
                    byte[] floatBytes = new byte[4];
                    Marshal.Copy(new IntPtr(pNotify.ToInt64() + 20), floatBytes, 0, 4);
                    float vol = BitConverter.ToSingle(floatBytes, 0);
                    _parent.OnNotify(vol, muted);
                }
            }
            catch {}
            return 0;
        }
    }

    // ── WMI Brightness Controller ──
    class WmiBrightnessController
    {
        public delegate void BrightnessChangedHandler(int brightness);
        public event BrightnessChangedHandler BrightnessChanged;

        private int _cachedBrightness = 86;
        private ManagementEventWatcher _watcher;
        private System.Threading.Timer _pollTimer;

        public WmiBrightnessController()
        {
            ReadCurrent();
            StartWatcher();

            _pollTimer = new System.Threading.Timer(_ =>
            {
                try
                {
                    int prev = _cachedBrightness;
                    ReadCurrent();
                    if (_cachedBrightness != prev)
                    {
                        if (BrightnessChanged != null) BrightnessChanged(_cachedBrightness);
                    }
                }
                catch {}
            }, null, 400, 400);
        }

        private void ReadCurrent()
        {
            try
            {
                using (ManagementClass mc = new ManagementClass("root\\wmi", "WmiMonitorBrightness", null))
                {
                    foreach (ManagementObject mo in mc.GetInstances())
                    {
                        _cachedBrightness = Convert.ToInt32(mo["CurrentBrightness"]);
                        break;
                    }
                }
            }
            catch {}
        }

        private void StartWatcher()
        {
            try
            {
                WqlEventQuery query = new WqlEventQuery("WmiMonitorBrightnessEvent");
                _watcher = new ManagementEventWatcher(new ManagementScope("root\\wmi"), query);
                _watcher.EventArrived += (sender, e) =>
                {
                    try
                    {
                        int b = Convert.ToInt32(e.NewEvent.Properties["Brightness"].Value);
                        _cachedBrightness = b;
                        if (BrightnessChanged != null) BrightnessChanged(b);
                    }
                    catch {}
                };
                _watcher.Start();
            }
            catch {}
        }

        public void EmitCurrent()
        {
            if (BrightnessChanged != null) BrightnessChanged(_cachedBrightness);
        }

        public void SetBrightness(int val)
        {
            val = Math.Max(0, Math.Min(100, val));
            _cachedBrightness = val;
            try
            {
                using (ManagementClass mc = new ManagementClass("root\\wmi", "WmiMonitorBrightnessMethods", null))
                {
                    foreach (ManagementObject mo in mc.GetInstances())
                    {
                        mo.InvokeMethod("WmiSetBrightness", new object[] { 1, val });
                    }
                }
            }
            catch {}
            if (BrightnessChanged != null) BrightnessChanged(val);
        }
    }

    // ── Native Win32 / COM Definitions ──
    static class NativeMethods
    {
        public const uint CF_UNICODETEXT = 13;
        public const uint CF_HDROP = 15;
        public const uint CF_BITMAP = 2;

        public delegate IntPtr WndProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

        [StructLayout(LayoutKind.Sequential)]
        public struct WNDCLASSEX
        {
            public uint cbSize;
            public uint style;
            [MarshalAs(UnmanagedType.FunctionPtr)]
            public WndProc lpfnWndProc;
            public int cbClsExtra;
            public int cbWndExtra;
            public IntPtr hInstance;
            public IntPtr hIcon;
            public IntPtr hCursor;
            public IntPtr hbrBackground;
            public string lpszMenuName;
            public string lpszClassName;
            public IntPtr hIconSm;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct MSG
        {
            public IntPtr hwnd;
            public uint message;
            public IntPtr wParam;
            public IntPtr lParam;
            public uint time;
            public int pt_x;
            public int pt_y;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

        [StructLayout(LayoutKind.Sequential)]
        public struct MONITORINFO
        {
            public int cbSize;
            public RECT rcMonitor;
            public RECT rcWork;
            public uint dwFlags;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct MEMORYSTATUSEX
        {
            public uint dwLength;
            public uint dwMemoryLoad;
            public ulong ullTotalPhys;
            public ulong ullAvailPhys;
            public ulong ullTotalPageFile;
            public ulong ullAvailPageFile;
            public ulong ullTotalVirtual;
            public ulong ullAvailVirtual;
            public ulong ullAvailExtendedVirtual;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct SYSTEM_POWER_STATUS
        {
            public byte ACLineStatus;
            public byte BatteryFlag;
            public byte BatteryLifePercent;
            public byte Reserved1;
            public int BatteryLifeTime;
            public int BatteryFullLifeTime;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct LASTINPUTINFO
        {
            public uint cbSize;
            public uint dwTime;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct POINT { public int X; public int Y; }

        [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);
        [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
        [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll", CharSet = CharSet.Auto)] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
        [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
        [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint dwFlags);
        [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);
        [DllImport("user32.dll")] public static extern ushort RegisterClassEx(ref WNDCLASSEX lpwcx);
        [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr CreateWindowEx(uint dwExStyle, string lpClassName, string lpWindowName, uint dwStyle, int x, int y, int nWidth, int nHeight, IntPtr hWndParent, IntPtr hMenu, IntPtr hInstance, IntPtr lpParam);
        [DllImport("user32.dll")] public static extern bool AddClipboardFormatListener(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool RemoveClipboardFormatListener(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern sbyte GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);
        [DllImport("user32.dll")] public static extern bool TranslateMessage(ref MSG lpMsg);
        [DllImport("user32.dll")] public static extern IntPtr DispatchMessage(ref MSG lpMsg);
        [DllImport("user32.dll", SetLastError = true)] public static extern bool LockWorkStation();
        [DllImport("user32.dll")] public static extern IntPtr DefWindowProc(IntPtr hWnd, uint uMsg, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")] public static extern bool OpenClipboard(IntPtr hWndNewOwner);
        [DllImport("user32.dll")] public static extern bool CloseClipboard();
        [DllImport("user32.dll")] public static extern IntPtr GetClipboardData(uint uFormat);
        [DllImport("user32.dll")] public static extern bool IsClipboardFormatAvailable(uint format);
        [DllImport("user32.dll")] public static extern IntPtr GetClipboardOwner();
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
        [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
        [StructLayout(LayoutKind.Sequential)]
        public struct KEYBDINPUT
        {
            public ushort wVk;
            public ushort wScan;
            public uint dwFlags;
            public uint time;
            public UIntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Explicit)]
        public struct INPUT
        {
            [FieldOffset(0)] public uint type;
            [FieldOffset(4)] public KEYBDINPUT ki;
        }

        [DllImport("user32.dll", SetLastError = true)]
        public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

        public static void SendMediaKey(byte vk)
        {
            try
            {
                INPUT[] inputs = new INPUT[2];
                inputs[0].type = 1; // INPUT_KEYBOARD
                inputs[0].ki.wVk = vk;
                inputs[0].ki.dwFlags = 0;
                inputs[1].type = 1;
                inputs[1].ki.wVk = vk;
                inputs[1].ki.dwFlags = 2; // KEYEVENTF_KEYUP
                uint sent = SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
                if (sent == 0)
                {
                    keybd_event(vk, 0, 0, UIntPtr.Zero);
                    keybd_event(vk, 0, 2, UIntPtr.Zero);
                }
            }
            catch
            {
                try
                {
                    keybd_event(vk, 0, 0, UIntPtr.Zero);
                    keybd_event(vk, 0, 2, UIntPtr.Zero);
                }
                catch {}
            }
        }

        [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

        [DllImport("kernel32.dll")] public static extern IntPtr GlobalLock(IntPtr hMem);
        [DllImport("kernel32.dll")] public static extern bool GlobalUnlock(IntPtr hMem);
        [DllImport("kernel32.dll", SetLastError = true)] public static extern bool GetSystemTimes(out long lpIdleTime, out long lpKernelTime, out long lpUserTime);
        [DllImport("kernel32.dll", SetLastError = true)] public static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX lpBuffer);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Auto)] public static extern bool GetDiskFreeSpaceEx(string lpDirectoryName, out ulong lpFreeBytesAvailable, out ulong lpTotalNumberOfBytes, out ulong lpTotalNumberOfFreeBytes);
        [DllImport("kernel32.dll")] public static extern bool GetSystemPowerStatus(out SYSTEM_POWER_STATUS lpSystemPowerStatus);

        [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
        public class MMDeviceEnumerator {}

        [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface IMMDeviceEnumerator
        {
            int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
            int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
            int GetDevice(string id, out IMMDevice endpoint);
            int RegisterEndpointNotificationCallback(IntPtr client);
            int UnregisterEndpointNotificationCallback(IntPtr client);
        }

        [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface IMMDevice
        {
            int Activate(ref Guid id, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object interfacePointer);
            int OpenPropertyStore(int stgmAccess, out IntPtr properties);
            int GetId(out string id);
            int GetState(out int state);
        }

        [Guid("657804FA-D6AD-4496-8560-E5D522764693"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface IAudioEndpointVolumeCallback
        {
            [PreserveSig] int OnNotify(IntPtr pNotify);
        }

        [Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface IAudioEndpointVolume
        {
            [PreserveSig] int RegisterControlChangeNotify(IAudioEndpointVolumeCallback client);
            [PreserveSig] int UnregisterControlChangeNotify(IAudioEndpointVolumeCallback client);
            [PreserveSig] int GetChannelCount(out uint channelCount);
            [PreserveSig] int SetMasterVolumeLevel(float levelDB, IntPtr eventContext);
            [PreserveSig] int SetMasterVolumeLevelScalar(float level, IntPtr eventContext);
            [PreserveSig] int GetMasterVolumeLevel(out float levelDB);
            [PreserveSig] int GetMasterVolumeLevelScalar(out float level);
            [PreserveSig] int SetChannelVolumeLevel(uint channelNumber, float levelDB, IntPtr eventContext);
            [PreserveSig] int SetChannelVolumeLevelScalar(uint channelNumber, float level, IntPtr eventContext);
            [PreserveSig] int GetChannelVolumeLevel(uint channelNumber, out float levelDB);
            [PreserveSig] int GetChannelVolumeLevelScalar(uint channelNumber, out float level);
            [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool isMuted, IntPtr eventContext);
            [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool isMuted);
            [PreserveSig] int GetVolumeStepInfo(out uint step, out uint stepCount);
            [PreserveSig] int VolumeStepUp(IntPtr eventContext);
            [PreserveSig] int VolumeStepDown(IntPtr eventContext);
            [PreserveSig] int QueryHardwareSupport(out uint hardwareSupportMask);
            [PreserveSig] int GetVolumeRange(out float volumeMinDB, out float volumeMaxDB, out float volumeIncrementDB);
        }

        [Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface IAudioMeterInformation
        {
            [PreserveSig] int GetPeakValue(out float pfPeak);
            [PreserveSig] int GetMeteringChannelCount(out uint pnChannels);
            [PreserveSig] int GetChannelsPeakValues(uint u32ChannelCount, [Out, MarshalAs(UnmanagedType.LPArray)] float[] afPeakValues);
            [PreserveSig] int QueryHardwareSupport(out uint pdwHardwareSupportMask);
        }
    }
}
