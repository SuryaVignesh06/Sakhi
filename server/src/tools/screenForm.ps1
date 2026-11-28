param([string]$Payload)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
Add-Type -AssemblyName WindowsBase, UIAutomationClient, UIAutomationTypes
$nativeSource = @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class SakhiFormWindow {
 [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x, y; }
 [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr extra; }
 [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
 [StructLayout(LayoutKind.Explicit)] struct INPUTDATA { [FieldOffset(0)] public MOUSEINPUT mouse; [FieldOffset(0)] public KEYBDINPUT key; }
 [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTDATA data; }
 [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
 [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
 [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT point);
 [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr window, uint flags);
 [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
 public static void EnableDpi() { try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch {} }
 static void Send(INPUT[] inputs) {
  if (SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))) != inputs.Length) throw new InvalidOperationException("Windows blocked mouse or keyboard input to this application.");
 }
 static INPUT Key(ushort vk, bool up) { return new INPUT { type=1, data=new INPUTDATA { key=new KEYBDINPUT { vk=vk, flags=up ? 2u : 0u } } }; }
 public static void PasteText() {
  Send(new INPUT[] { Key(17,false), Key(65,false), Key(65,true), Key(17,true), Key(17,false), Key(86,false), Key(86,true), Key(17,true) });
 }
 public static void Click(int x, int y) {
  if (!SetCursorPos(x, y)) throw new InvalidOperationException("Windows could not position the pointer.");
  Send(new INPUT[] { new INPUT { data=new INPUTDATA { mouse=new MOUSEINPUT { dwFlags=2 } } }, new INPUT { data=new INPUTDATA { mouse=new MOUSEINPUT { dwFlags=4 } } } });
 }
 public static void Pointer(int x, int y, bool right, int count) {
  if (!SetCursorPos(x,y)) throw new InvalidOperationException("Windows could not position the pointer.");
  for (int i=0; i<count; i++) {
   Send(new INPUT[] { new INPUT { data=new INPUTDATA { mouse=new MOUSEINPUT { dwFlags=right ? 8u : 2u } } }, new INPUT { data=new INPUTDATA { mouse=new MOUSEINPUT { dwFlags=right ? 16u : 4u } } } });
   if (count>1) System.Threading.Thread.Sleep(70);
  }
 }
 public static void Drag(int x, int y, int endX, int endY) {
  if (!SetCursorPos(x,y)) throw new InvalidOperationException("Windows could not position the pointer.");
  Send(new INPUT[] { new INPUT { data=new INPUTDATA { mouse=new MOUSEINPUT { dwFlags=2 } } } });
  try { for(int i=1;i<=12;i++) { SetCursorPos(x+(endX-x)*i/12,y+(endY-y)*i/12); System.Threading.Thread.Sleep(12); } }
  finally { Send(new INPUT[] { new INPUT { data=new INPUTDATA { mouse=new MOUSEINPUT { dwFlags=4 } } } }); }
 }
 public static void Keys(int[] codes) {
  foreach(int code in codes) Send(new INPUT[] { Key((ushort)code,false) });
  for(int i=codes.Length-1;i>=0;i--) Send(new INPUT[] { Key((ushort)codes[i],true) });
 }
 public static void Wheel(int x, int y, int delta) {
  if (!SetCursorPos(x,y)) throw new InvalidOperationException("Windows could not position the pointer.");
  Send(new INPUT[] { new INPUT { data=new INPUTDATA { mouse=new MOUSEINPUT { mouseData=unchecked((uint)delta), dwFlags=0x800 } } } });
 }
 public static void ReplaceText(string text) {
  Send(new INPUT[] { Key(17,false), Key(65,false), Key(65,true), Key(17,true) });
  foreach (char ch in text) {
   if (ch=='\r') continue;
   // Literal Unicode input does not press Enter (which can submit a form).
   Send(new INPUT[] { new INPUT { type=1, data=new INPUTDATA { key=new KEYBDINPUT { scan=ch, flags=4 } } }, new INPUT { type=1, data=new INPUTDATA { key=new KEYBDINPUT { scan=ch, flags=6 } } } });
  }
 }
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint command);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
 [StructLayout(LayoutKind.Sequential)] public struct RECT { public int left, top, right, bottom; }
 [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT rect);
 [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attribute, out RECT rect, int size);
 public static RECT Bounds(IntPtr h) {
  RECT rect;
  try { if (DwmGetWindowAttribute(h,9,out rect,Marshal.SizeOf(typeof(RECT)))==0 && rect.right>rect.left && rect.bottom>rect.top) return rect; } catch {}
  if(!GetWindowRect(h,out rect)) throw new InvalidOperationException("The target window has no screen bounds.");
  return rect;
 }
 [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
 [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int command);
 [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
 [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
 [DllImport("user32.dll")] static extern bool AttachThreadInput(uint source, uint target, bool attach);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
 public static void Activate(IntPtr h) {
  if (IsIconic(h)) ShowWindow(h,9);
  if (IsTargetForeground(h)) return;
  uint unused; uint foreground=GetWindowThreadProcessId(GetForegroundWindow(),out unused), own=GetCurrentThreadId();
  bool attached=foreground!=own && foreground!=0 && AttachThreadInput(own,foreground,true);
  try { if (!IsWindowVisible(h)) ShowWindow(h,9); BringWindowToTop(h); SetForegroundWindow(h); }
  finally { if(attached) AttachThreadInput(own,foreground,false); }
 }
 public static bool IsTargetForeground(IntPtr h) { var foreground=GetForegroundWindow(); return foreground==h || GetAncestor(foreground,3)==h; }
 public static bool IsTargetPoint(POINT p, IntPtr h) { var window=WindowFromPoint(p); return GetAncestor(window,2)==h || GetAncestor(window,3)==h; }
 public static IntPtr[] Popups(IntPtr owner) {
  var result=new System.Collections.Generic.List<IntPtr>();
  var window=GetWindow(owner,0);
  for(int i=0;window!=IntPtr.Zero && i<200;i++,window=GetWindow(window,2)) {
   if(window!=owner && IsWindowVisible(window) && GetAncestor(window,3)==owner) result.Add(window);
  }
  return result.ToArray();
 }
 public delegate bool EnumProc(IntPtr h, IntPtr l);
 [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr h, EnumProc fn, IntPtr l);
 [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
 [DllImport("user32.dll")] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint t, out IntPtr r);
 public static void Wake(IntPtr h) {
  IntPtr ignored;
  SendMessageTimeout(h, 0x003D, IntPtr.Zero, new IntPtr(-25), 2, 500, out ignored);
  EnumChildWindows(h, (child, unused) => {
   var name = new StringBuilder(256); GetClassName(child, name, 256);
   if (name.ToString().StartsWith("Chrome_RenderWidgetHostHWND")) {
    // Chromium's custom accessibility alert identifies object 1. Requesting
    // it detects a screen-reader client and turns on the renderer tree.
    IntPtr result; SendMessageTimeout(child, 0x003D, IntPtr.Zero, new IntPtr(1), 2, 500, out result);
    SendMessageTimeout(child, 0x003D, IntPtr.Zero, new IntPtr(-4), 2, 500, out result);
    SendMessageTimeout(child, 0x003D, IntPtr.Zero, new IntPtr(-25), 2, 500, out result);
   }
   return true;
  }, IntPtr.Zero);
 }
 public static IntPtr Target(string assistantExe) {
  var h = GetForegroundWindow();
  var owner = GetAncestor(h,3); if(owner!=IntPtr.Zero && IsWindowVisible(owner)) h=owner;
  for (int i = 0; h != IntPtr.Zero && i < 200; i++, h = GetWindow(h, 2)) {
   var s = new StringBuilder(512); GetWindowText(h, s, 512);
   if (!IsWindowVisible(h) || s.Length == 0) continue;
   uint pid; GetWindowThreadProcessId(h, out pid);
   try {
    var process = System.Diagnostics.Process.GetProcessById((int)pid);
    var name = process.ProcessName;
    // Assistant windows can sit between the widget and the user's form.
    // Never interpret their chat inputs as fields in that form.
    if (name.Equals("Codex", StringComparison.OrdinalIgnoreCase) || name.Equals("ChatGPT", StringComparison.OrdinalIgnoreCase)) continue;
    if (name.Equals("electron", StringComparison.OrdinalIgnoreCase) && process.MainModule.FileName.Equals(assistantExe, StringComparison.OrdinalIgnoreCase)) continue;
   } catch { continue; }
   return h;
  }
  return IntPtr.Zero;
 }
 public class WindowInfo { public string id, title, app; }
 public static WindowInfo[] Windows(string assistantExe) {
  var list = new System.Collections.Generic.List<WindowInfo>();
  var h = GetWindow(GetForegroundWindow(),0);
  for(int i=0;h!=IntPtr.Zero && i<200 && list.Count<40;i++,h=GetWindow(h,2)) {
   var text=new StringBuilder(512);GetWindowText(h,text,512);
   if(!IsWindowVisible(h) || text.Length==0) continue;
   uint pid;GetWindowThreadProcessId(h,out pid);
   try {
    var process=System.Diagnostics.Process.GetProcessById((int)pid);
    if(process.ProcessName.Equals("Codex",StringComparison.OrdinalIgnoreCase) || process.ProcessName.Equals("ChatGPT",StringComparison.OrdinalIgnoreCase)) continue;
    if(process.ProcessName.Equals("electron",StringComparison.OrdinalIgnoreCase) && process.MainModule.FileName.Equals(assistantExe,StringComparison.OrdinalIgnoreCase)) continue;
    list.Add(new WindowInfo {id=h.ToInt64().ToString(),title=text.ToString(),app=process.ProcessName});
   } catch {}
  }
  return list.ToArray();
 }
}
"@
# Reuse this exact controller build across actions instead of recompiling C#
# for every field. The hash changes whenever the controller source changes.
$nativeHash = [Security.Cryptography.SHA256]::Create()
try { $nativeKey = ([BitConverter]::ToString($nativeHash.ComputeHash([Text.Encoding]::UTF8.GetBytes($nativeSource)))).Replace('-', '').ToLowerInvariant() } finally { $nativeHash.Dispose() }
$nativeCache = Join-Path ([IO.Path]::GetTempPath()) 'sakhi-form-controller'
[void][IO.Directory]::CreateDirectory($nativeCache)
$nativeAssembly = Join-Path $nativeCache ($nativeKey + '.dll')
if (-not [IO.File]::Exists($nativeAssembly)) {
 $nativeBuild = Join-Path $nativeCache ($nativeKey + '.' + [Guid]::NewGuid().ToString('N') + '.dll')
 Add-Type -TypeDefinition $nativeSource -OutputAssembly $nativeBuild
 try { [IO.File]::Move($nativeBuild, $nativeAssembly) } catch { if (-not [IO.File]::Exists($nativeAssembly)) { throw } }
}
if (-not ('SakhiFormWindow' -as [type])) { Add-Type -Path $nativeAssembly }
[SakhiFormWindow]::EnableDpi()
$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Payload)) | ConvertFrom-Json
function Send-Result($r) {
 $json = $r | ConvertTo-Json -Depth 12 -Compress
 [Console]::WriteLine('SAKHI_FORM_RESULT:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json)))
 exit
}
$snapshotMode = $false
$parents = @{}
$clips = @{}
$contextNames = @{}
$browser = $false
function Element-Info($e) {
 if ($snapshotMode) { return $e.Cached }
 return $e.Current
}
function Element-Parent($e) {
 if (-not $snapshotMode) { return [Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($e) }
 $key = $e.GetRuntimeId() -join '.'
 if (-not $parents.ContainsKey($key)) { $parents[$key] = [Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($e, $cache) }
 return $parents[$key]
}
function Element-Pattern($e, $kind) {
 $pattern = $null
 $found = if ($snapshotMode) { $e.TryGetCachedPattern($kind, [ref]$pattern) } else { $e.TryGetCurrentPattern($kind, [ref]$pattern) }
 if ($found) { return $pattern }
 return $null
}
function Pattern-Info($pattern) {
 if ($snapshotMode) { return $pattern.Cached }
 return $pattern.Current
}
function Valid-Rect($r) {
 return (-not [double]::IsInfinity($r.X) -and -not [double]::IsInfinity($r.Y) -and -not [double]::IsInfinity($r.Width) -and -not [double]::IsInfinity($r.Height) -and -not [double]::IsNaN($r.X) -and -not [double]::IsNaN($r.Y) -and $r.Width -gt 0 -and $r.Height -gt 0)
}
function Control-Key($e) {
 $info = Element-Info $e
 # Chromium runtime IDs identify controls across snapshots and scrolling.
 # WPF uses the existing semantic/geometry key because its peers can be rebuilt.
 if ($browser) { return 'uia:rid:' + ($e.GetRuntimeId() -join '.') }
 $aid = $info.AutomationId
 if ($aid) { return "uia:$aid" }
 # Some WPF peers have runtime IDs that are regenerated when the previous
 # automation client disconnects. Anchor anonymous controls to their label,
 # parent context and measured bounds; changed layout is rejected as stale.
 $r = $info.BoundingRectangle
 $parent = Element-Parent $e
 $context = if ($parent) { (Element-Info $parent).Name } else { '' }
 $geometry = if (Valid-Rect $r) { "$([Math]::Round($r.X)),$([Math]::Round($r.Y)),$([Math]::Round($r.Width)),$([Math]::Round($r.Height))" } else { 'empty' }
 return "uia:$($info.ControlType.ProgrammaticName):$($info.Name):${context}:$geometry"
}
function Control-Context($e) {
 $names = New-Object Collections.ArrayList
 $cur = Element-Info $e
 try {
  if ($cur.LabeledBy) {
   $lbl = (Element-Info $cur.LabeledBy).Name
   if ($lbl) { [void]$names.Add($lbl) }
  }
 } catch {}
 try {
  $prev = [Windows.Automation.TreeWalker]::ControlViewWalker.GetPreviousSibling($e)
  if ($prev) {
   $prevInfo = Element-Info $prev
   if ($prevInfo.ControlType -eq [Windows.Automation.ControlType]::Text -and $prevInfo.Name) {
    [void]$names.Add($prevInfo.Name)
   }
  }
 } catch {}
 $parent = Element-Parent $e
 for ($depth = 0; $parent -and $depth -lt 5; $depth++) {
  $info = Element-Info $parent
  if ($info.Name -and $info.Name -ne (Element-Info $root).Name) { [void]$names.Add($info.Name) }
  if ($browser -and $info.ControlType -in @([Windows.Automation.ControlType]::Group, [Windows.Automation.ControlType]::List, [Windows.Automation.ControlType]::ListItem, [Windows.Automation.ControlType]::Pane, [Windows.Automation.ControlType]::DataItem)) {
   $parentKey = $parent.GetRuntimeId() -join '.'
   if (-not $contextNames.ContainsKey($parentKey)) {
    $textCondition = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::ControlTypeProperty), ([Windows.Automation.ControlType]::Text)
    $children = $parent.FindAll([Windows.Automation.TreeScope]::Children, $textCondition)
    $contextNames[$parentKey] = @($children | ForEach-Object { (Element-Info $_).Name } | Where-Object { $_ })
   }
   foreach ($name in $contextNames[$parentKey]) { [void]$names.Add($name) }
  }
  if (($parent.GetRuntimeId() -join '.') -eq ($root.GetRuntimeId() -join '.')) { break }
  $parent = Element-Parent $parent
 }
 return (($names | Select-Object -Unique) -join ' ').Substring(0, [Math]::Min(1600, (($names | Select-Object -Unique) -join ' ').Length))
}
function Click-Control($e, $allowPopup = $false) {
 $rect = $e.Current.BoundingRectangle
 if (-not (Valid-Rect $rect) -or $e.Current.IsOffscreen) { throw 'control_offscreen' }
 if (-not $allowPopup) { $rect.Intersect((Element-Clip $e)) }
 if ($rect.IsEmpty -or $rect.Width -lt 2 -or $rect.Height -lt 2) { throw 'control_offscreen' }
 # Browser accessibility often gives a checkbox the bounds of its entire
 # answer row. Prefer its reported clickable point and the left icon area;
 # every candidate must still hit this control or its explicit UIA label.
 $candidates = New-Object 'System.Collections.Generic.List[Windows.Point]'
 $preferred = [Windows.Point]::new(0, 0)
 try { if ($e.TryGetClickablePoint([ref]$preferred)) { $candidates.Add($preferred) } } catch {}
 $midY = $rect.Y + $rect.Height / 2
 $midX = $rect.X + $rect.Width / 2
 $candidates.Add([Windows.Point]::new($rect.X + [Math]::Min($rect.Height / 4, $rect.Width / 2), $midY))
 $candidates.Add([Windows.Point]::new($rect.X + [Math]::Min($rect.Height / 2, $rect.Width / 2), $midY))
 $candidates.Add([Windows.Point]::new($midX, $midY))
 $candidates.Add([Windows.Point]::new($rect.Right - [Math]::Min(4, $rect.Width / 4), $midY))
 $candidates.Add([Windows.Point]::new($midX, $rect.Y + [Math]::Min(4, $rect.Height / 4)))
 $candidates.Add([Windows.Point]::new($midX, $rect.Bottom - [Math]::Min(4, $rect.Height / 4)))
 $targetKey = $e.GetRuntimeId() -join '.'
 $rootKey = $root.GetRuntimeId() -join '.'
 $labelKey = ''
 try { if ($e.Current.LabeledBy) { $labelKey = $e.Current.LabeledBy.GetRuntimeId() -join '.' } } catch {}
 $visited = @{}
 foreach ($candidate in $candidates) {
  $point = New-Object SakhiFormWindow+POINT
  $point.x = [int][Math]::Floor($candidate.X); $point.y = [int][Math]::Floor($candidate.Y)
  $pixel = [Windows.Point]::new($point.x, $point.y)
  $pixelKey = "$($point.x),$($point.y)"
  if (-not $rect.Contains($pixel) -or $visited.ContainsKey($pixelKey)) { continue }
  $visited[$pixelKey] = $true
  $hitWindow = [SakhiFormWindow]::GetAncestor([SakhiFormWindow]::WindowFromPoint($point), 2)
  if ($hitWindow -ne $h -and [SakhiFormWindow]::GetAncestor($hitWindow, 3) -ne $h) {
   [uint32]$hitPid = 0
   [void][SakhiFormWindow]::GetWindowThreadProcessId($hitWindow, [ref]$hitPid)
   if (-not $allowPopup -or $hitPid -ne $windowRoot.Current.ProcessId) { continue }
  }
  $hit = [Windows.Automation.AutomationElement]::FromPoint($pixel)
  $ownsPoint = $false
  for ($depth = 0; $hit -and $depth -lt 16; $depth++) {
   $hitKey = $hit.GetRuntimeId() -join '.'
   if ($hitKey -eq $targetKey -or ($labelKey -and $hitKey -eq $labelKey)) { $ownsPoint = $true; break }
   if ($hitKey -eq $rootKey) { break }
   $hit = [Windows.Automation.TreeWalker]::RawViewWalker.GetParent($hit)
  }
  if (-not $ownsPoint) { continue }
  [SakhiFormWindow]::Click($point.x, $point.y)
  $script:inputMethod = 'pointer'
  return
 }
 throw 'control_covered'
}
function Element-Clip($e, $depth = 0) {
 $key = $e.GetRuntimeId() -join '.'
 if ($clips.ContainsKey($key)) { return $clips[$key] }
 $clip = (Element-Info $root).BoundingRectangle
 if ($depth -lt 30 -and $key -ne ($root.GetRuntimeId() -join '.')) {
  $parent = Element-Parent $e
  if ($parent) {
   $parentClip = Element-Clip $parent ($depth + 1)
   $clip = if ($parentClip.IsEmpty) { [Windows.Rect]::Empty } else { [Windows.Rect]::new($parentClip.X, $parentClip.Y, $parentClip.Width, $parentClip.Height) }
   $pattern = Element-Pattern $parent ([Windows.Automation.ScrollPattern]::Pattern)
   $box = (Element-Info $parent).BoundingRectangle
   if ($pattern -and (Valid-Rect $box)) { $clip.Intersect($box) }
  }
 }
 $clips[$key] = $clip
 return $clip
}
function Visible-Element($e) {
 $info = Element-Info $e
 if ($info.IsOffscreen) { return $false }
 $rect = $info.BoundingRectangle
 if (-not (Valid-Rect $rect)) { return $false }
 $clip = Element-Clip $e
 $left = [Math]::Max($rect.Left, $clip.Left); $right = [Math]::Min($rect.Right, $clip.Right)
 $top = [Math]::Max($rect.Top, $clip.Top); $bottom = [Math]::Min($rect.Bottom, $clip.Bottom)
 return ($right - $left -gt 1 -and $bottom - $top -gt 1)
}
function Control-Data($e) {
 $info = Element-Info $e
 $kind = ($info.ControlType.ProgrammaticName -replace 'ControlType.', '').ToLowerInvariant()
 $value = $null; $checked = $null; $selected = $false; $expanded = $null; $pattern = $null
 $readOnly = $false
 $password = $info.IsPassword
 $pattern = Element-Pattern $e ([Windows.Automation.ValuePattern]::Pattern)
 if (-not $password -and $pattern) { $value = (Pattern-Info $pattern).Value; $readOnly = (Pattern-Info $pattern).IsReadOnly }
 if (-not $password -and $kind -eq 'edit' -and $null -eq $value) {
  $textPattern = $null
  if ($e.TryGetCurrentPattern([Windows.Automation.TextPattern]::Pattern, [ref]$textPattern)) { $value = $textPattern.DocumentRange.GetText(-1) }
 }
 if ($kind -eq 'document') { $readOnly = $true }
 $pattern = Element-Pattern $e ([Windows.Automation.RangeValuePattern]::Pattern)
 if ($pattern -and -not $password) {
  $rangeInfo = Pattern-Info $pattern
  $value = $rangeInfo.Value.ToString([Globalization.CultureInfo]::InvariantCulture)
  $readOnly = $rangeInfo.IsReadOnly
 }
 $pattern = Element-Pattern $e ([Windows.Automation.TogglePattern]::Pattern)
 if ($pattern) { $checked = (Pattern-Info $pattern).ToggleState -eq [Windows.Automation.ToggleState]::On }
 $pattern = Element-Pattern $e ([Windows.Automation.SelectionItemPattern]::Pattern)
 if ($pattern) { $selected = (Pattern-Info $pattern).IsSelected; if ($kind -eq 'radiobutton') { $checked = $selected } }
 $pattern = Element-Pattern $e ([Windows.Automation.ExpandCollapsePattern]::Pattern)
 if ($pattern) { $expanded = (Pattern-Info $pattern).ExpandCollapseState.ToString() }
 $options = @(); $optionIds = @(); $selectionSupported = $null; $multiple = $false; $checkboxOptions = 0; $radioOptions = 0; $nestedLists = 0
 if ($kind -in @('combobox','list')) {
  $selectionPattern = Element-Pattern $e ([Windows.Automation.SelectionPattern]::Pattern)
  $selectionSupported = $null -ne $selectionPattern
  if ($selectionPattern) {
   $multiple = (Pattern-Info $selectionPattern).CanSelectMultiple
   $selection = @($selectionPattern.Current.GetSelection())
   if ($kind -eq 'combobox' -and $selection.Count -eq 1) { $value = $selection[0].Current.Name }
  }
  $optionCondition = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::ControlTypeProperty), ([Windows.Automation.ControlType]::ListItem)
  if ($kind -eq 'list') {
   $optionCondition = [Windows.Automation.OrCondition]::new([Windows.Automation.Condition[]]@(
    $optionCondition,
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::List),
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::CheckBox),
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::RadioButton)
   ))
  }
  $children = if ($snapshotMode -or ($p.action -eq 'select' -and $kind -eq 'list')) { $e.FindAll([Windows.Automation.TreeScope]::Descendants, $optionCondition) } else { @() }
  foreach ($child in $children) {
   $childInfo = Element-Info $child
   if ($childInfo.ControlType -eq [Windows.Automation.ControlType]::List) { $nestedLists++; continue }
   if ($childInfo.ControlType -in @([Windows.Automation.ControlType]::ListItem, [Windows.Automation.ControlType]::CheckBox, [Windows.Automation.ControlType]::RadioButton)) {
    if ($kind -eq 'list' -and $childInfo.ControlType -ne [Windows.Automation.ControlType]::ListItem) {
     # The document may have an outer list wrapping several question lists.
     # Only the nearest list owns a choice; never flatten unrelated questions.
     $owner = Element-Parent $child; $belongs = $false
     for ($depth = 0; $owner -and $depth -lt 16; $depth++) {
      if ((Element-Info $owner).ControlType -eq [Windows.Automation.ControlType]::List) {
       $belongs = (Control-Key $owner) -ceq (Control-Key $e); break
      }
      $owner = Element-Parent $owner
     }
     if (-not $belongs) { continue }
    }
    $selectedPattern = Element-Pattern $child ([Windows.Automation.SelectionItemPattern]::Pattern); $optionSelected = $false
    if ($selectedPattern) { $optionSelected = (Pattern-Info $selectedPattern).IsSelected }
    $togglePattern = Element-Pattern $child ([Windows.Automation.TogglePattern]::Pattern)
    if ($togglePattern) { $optionSelected = (Pattern-Info $togglePattern).ToggleState -eq [Windows.Automation.ToggleState]::On }
    if ($childInfo.ControlType -ne [Windows.Automation.ControlType]::ListItem) { $optionIds += (Control-Key $child) }
    if ($childInfo.ControlType -eq [Windows.Automation.ControlType]::CheckBox) { $checkboxOptions++ }
    if ($childInfo.ControlType -eq [Windows.Automation.ControlType]::RadioButton) { $radioOptions++ }
    $options += @{ controlId = (Control-Key $child); label = $childInfo.Name; value = $childInfo.Name; selected = $optionSelected; disabled = -not $childInfo.IsEnabled }
   }
  }
  if ($optionIds.Count -gt 0) { $options = @($options | Where-Object { $optionIds -contains $_.controlId }); $multiple = $checkboxOptions -gt 0 -and $radioOptions -eq 0 }
  # A structural outer list is grouping readable questions, not another blank
  # question to fill. Preserve its text, but expose only its child inputs.
  if ($kind -eq 'list' -and -not $selectionSupported -and -not $optionIds.Count -and $nestedLists -gt 0) { $readOnly = $true }
 }
 if ($kind -eq 'combobox' -and -not $value) {
  $selectedOptions = @($options | Where-Object { $_.selected })
  if ($selectedOptions.Count -eq 1) { $value = $selectedOptions[0].label }
 }
 $parent = Element-Parent $e
 $name = $info.Name
 $id = Control-Key $e
 $rect = $info.BoundingRectangle
 @{ id = $id; type = $kind; label = $name; context = $(if ($snapshotMode) { Control-Context $e } else { '' }); value = $value; checked = $checked; selected = $selected; expanded = $expanded; options = $options; optionIds = $optionIds; choiceGroup = ($kind -eq 'list' -and $optionIds.Count -gt 0); selectionSupported = $selectionSupported; multiple = $multiple; parentId = $(if ($parent) { Control-Key $parent } else { $null }); disabled = -not $info.IsEnabled; readOnly = $readOnly; password = $password; visible = (Visible-Element $e); bounds = $(if (Valid-Rect $rect) { @{ x = $rect.X; y = $rect.Y; w = $rect.Width; h = $rect.Height } } else { $null }); coordinateSpace = 'desktop-physical' }
}
function Write-Text([string]$value) {
 if (-not $value.Contains("`n")) { [SakhiFormWindow]::ReplaceText($value); return }
 Add-Type -AssemblyName System.Windows.Forms
 $savedClipboard = [Windows.Forms.Clipboard]::GetDataObject()
 try {
  [Windows.Forms.Clipboard]::SetText($value)
  [SakhiFormWindow]::PasteText()
  Start-Sleep -Milliseconds 300
 } finally {
  if ([Windows.Forms.Clipboard]::ContainsText() -and [Windows.Forms.Clipboard]::GetText() -ceq $value) {
   # Restoration must not turn successful input into a failed/replayed action.
   # The caller independently verifies the actual field after this returns.
   try {
    if ($savedClipboard) { [Windows.Forms.Clipboard]::SetDataObject($savedClipboard, $true, 5, 50) } else { [Windows.Forms.Clipboard]::Clear() }
   } catch { [Console]::Error.WriteLine('Clipboard restoration was unavailable after paste; verifying the field before continuing.') }
  }
 }
}
function Window-Rect {
 $frame = [SakhiFormWindow]::Bounds($h)
 return [Windows.Rect]::new($frame.left, $frame.top, ($frame.right - $frame.left), ($frame.bottom - $frame.top))
}
function Capture-Window {
 Add-Type -AssemblyName System.Drawing
 [SakhiFormWindow]::Activate($h)
 Start-Sleep -Milliseconds 80
 if (-not [SakhiFormWindow]::IsTargetForeground($h)) { throw 'The target application must be in front to capture its form.' }
 $rect = Window-Rect
 for ($retry = 0; -not (Valid-Rect $rect) -and $retry -lt 5; $retry++) {
  Start-Sleep -Milliseconds 100
  $rect = Window-Rect
 }
 if (-not (Valid-Rect $rect)) { throw 'The form has no visible screen bounds.' }
 $bitmap = New-Object Drawing.Bitmap ([int]$rect.Width), ([int]$rect.Height)
 $graphics = [Drawing.Graphics]::FromImage($bitmap)
 $output = $null; $stream = New-Object IO.MemoryStream
 try {
  $graphics.CopyFromScreen([int]$rect.X, [int]$rect.Y, 0, 0, $bitmap.Size)
  # Keep enough pixels for question text while reducing vision preprocessing.
  $scale = [Math]::Min(1, 1440 / [Math]::Max($bitmap.Width, $bitmap.Height))
  $output = New-Object Drawing.Bitmap $bitmap, ([Drawing.Size]::new([Math]::Max(1, [int]($bitmap.Width * $scale)), [Math]::Max(1, [int]($bitmap.Height * $scale))))
  $output.Save($stream, [Drawing.Imaging.ImageFormat]::Jpeg)
  return @{ mimeType = 'image/jpeg'; data = [Convert]::ToBase64String($stream.ToArray()); width = $output.Width; height = $output.Height;
   bounds = @{ x = $rect.X; y = $rect.Y; w = $rect.Width; h = $rect.Height }; coordinateSpace = 'desktop-physical' }
 } finally { $graphics.Dispose(); $bitmap.Dispose(); if ($output) { $output.Dispose() }; $stream.Dispose() }
}
function Invoke-VisualAction {
  # Captures include the whole window, even when UIA exposes a smaller document.
  $viewport = Window-Rect
  if (-not (Valid-Rect $viewport) -or -not $p.viewport -or
    [Math]::Abs($viewport.X - $p.viewport.x) -gt 2 -or [Math]::Abs($viewport.Y - $p.viewport.y) -gt 2 -or
    [Math]::Abs($viewport.Width - $p.viewport.w) -gt 2 -or [Math]::Abs($viewport.Height - $p.viewport.h) -gt 2) { Send-Result @{ ok = $false; error = 'The form window moved. Inspect it again before sending input.' } }
  $b = $p.bounds
  if (-not $b -or $b.w -lt 2 -or $b.h -lt 2 -or $b.x -lt $viewport.Left -or $b.y -lt $viewport.Top -or
    $b.x + $b.w -gt $viewport.Right + 1 -or $b.y + $b.h -gt $viewport.Bottom + 1) { Send-Result @{ ok = $false; error = 'The visual target is outside the observed form.' } }
  [SakhiFormWindow]::Activate($h)
  if (-not [SakhiFormWindow]::IsTargetForeground($h)) { Send-Result @{ ok = $false; error = 'The target application is not in front. No input was sent.' } }
  $point = New-Object SakhiFormWindow+POINT
  $point.x = [int]($b.x + $b.w / 2); $point.y = [int]($b.y + $b.h / 2)
  if (-not [SakhiFormWindow]::IsTargetPoint($point, $h)) { Send-Result @{ ok = $false; error = 'The visual target is covered by another window.' } }
  if ($p.action -eq 'scroll') {
   $delta = if ($p.direction -eq 'top') { 12000 } elseif ($p.direction -eq 'up') { 600 } else { -600 }
   [SakhiFormWindow]::Wheel($point.x, $point.y, $delta)
  } elseif ($p.action -in @('fill','check','click')) {
   [SakhiFormWindow]::Click($point.x, $point.y)
   if ($p.action -eq 'fill') {
    Start-Sleep -Milliseconds 80
    $focused = [Windows.Automation.AutomationElement]::FocusedElement
    if ($focused -and $focused.Current.IsPassword) { Send-Result @{ ok = $false; error = 'Password inputs require the user.' } }
    Write-Text ([string]$p.value)
   }
  } else { Send-Result @{ ok = $false; error = 'Reveal the dropdown options, then select an observed option.' } }
  Start-Sleep -Milliseconds 250
  Send-Result @{ ok = $true; verified = $false; inputMethod = 'visual-pointer' }
}
try {
 $assistantExe = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\node_modules\electron\dist\electron.exe'))
 $h = if ($p.window) { [IntPtr][long]$p.window } else { [SakhiFormWindow]::Target($assistantExe) }
 if ($h -eq [IntPtr]::Zero -or -not [SakhiFormWindow]::IsWindowVisible($h)) { Send-Result @{ ok = $false; error = 'No visible application to control.' } }
 if ($p.op -in @('act','scroll','visual_act','computer_act') -and [SakhiFormWindow]::Target($assistantExe) -ne $h) {
  Send-Result @{ ok = $false; error = 'The active application changed while deciding. No input was sent.' }
 }
 if ($p.op -eq 'focus_window') {
  $title = New-Object Text.StringBuilder 512; [void][SakhiFormWindow]::GetWindowText($h,$title,512)
  if ($title.ToString() -cne $p.expectedTitle) { Send-Result @{ ok = $false; error = 'The selected window changed before focus.' } }
  [SakhiFormWindow]::Activate($h)
  Send-Result @{ ok = ([SakhiFormWindow]::IsTargetForeground($h)); verified = $false }
 }
 if ($p.op -eq 'target') {
  [uint32]$targetPid = 0
  [void][SakhiFormWindow]::GetWindowThreadProcessId($h, [ref]$targetPid)
  $targetName = [Diagnostics.Process]::GetProcessById($targetPid).ProcessName
  Send-Result @{ ok = $true; window = $h.ToInt64().ToString(); browser = $targetName -in @('chrome','msedge','brave','opera','firefox') }
 }
 if ($p.capture -or $p.op -in @('act','scroll','visual_act','computer_act')) { [SakhiFormWindow]::Activate($h) }
 if ($p.op -eq 'snapshot' -and $p.visualOnly) {
  # A hung UIA provider cannot block the fallback screenshot as well.
  [uint32]$visualPid = 0; [void][SakhiFormWindow]::GetWindowThreadProcessId($h, [ref]$visualPid)
  $visualName = [Diagnostics.Process]::GetProcessById($visualPid).ProcessName
  $visualTitle = New-Object Text.StringBuilder 512; [void][SakhiFormWindow]::GetWindowText($h, $visualTitle, 512)
  $image = Capture-Window
  Send-Result @{ ok = $true; browser = $visualName -in @('chrome','msedge','brave','opera','firefox'); image = $image;
   viewport = $image.bounds; windows = [SakhiFormWindow]::Windows($assistantExe); window = $h.ToInt64().ToString(); title = $visualTitle.ToString();
   controls = @(); allControls = @(); scrollTargets = @(); text = $visualTitle.ToString(); via = 'windows-visual' }
 }
 if ($p.op -eq 'visual_act' -and $p.visualOnly) { Invoke-VisualAction }
 $root = [Windows.Automation.AutomationElement]::FromHandle($h)
 $windowRoot = $root
 $targetProcess = [Diagnostics.Process]::GetProcessById($root.Current.ProcessId).ProcessName
 $browser = $targetProcess -in @('chrome','msedge','brave','opera','firefox')
 if (-not $p.visualOnly) { [SakhiFormWindow]::Wake($h) }
 Start-Sleep -Milliseconds 150
 $pageUrl = $null; $documentId = $null
 if ($browser -and -not $p.visualOnly) {
  $documentCondition = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::ControlTypeProperty), ([Windows.Automation.ControlType]::Document)
  $onScreenCondition = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::IsOffscreenProperty), $false
  $visibleDocumentCondition = New-Object Windows.Automation.AndCondition $documentCondition, $onScreenCondition
  $document = $null
  for ($retry = 0; -not $document -and $retry -lt 3; $retry++) {
   $windowRoot = [Windows.Automation.AutomationElement]::FromHandle($h)
   $document = $windowRoot.FindFirst([Windows.Automation.TreeScope]::Descendants, $visibleDocumentCondition)
   if ($document -and -not (Valid-Rect $document.Current.BoundingRectangle)) { $document = $null }
   if (-not $document) { Start-Sleep -Milliseconds 150 }
  }
  if (-not $document -and -not $p.capture -and $p.op -notin @('visual_act','computer_act')) { Send-Result @{ ok = $false; browser = $true; window = $h.ToInt64().ToString(); title = $windowRoot.Current.Name; controls = @(); text = $windowRoot.Current.Name; error = 'No accessible page controls. Image support in the selected model is needed for this screen.' } }
  if ($document) { $root = $document; $documentId = $root.GetRuntimeId() -join '.' }
  $urlPattern = $null
  if ($root.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern, [ref]$urlPattern)) { $pageUrl = $urlPattern.Current.Value }
  if ($p.anchor -and ($p.anchor.url -ne $pageUrl -or $p.anchor.documentId -ne $documentId)) { Send-Result @{ ok = $false; error = 'The active page changed. No control was changed.' } }
 }
 if ($p.op -eq 'snapshot' -and $browser -and -not $document -and $p.capture) {
  $image = Capture-Window
  Send-Result @{ ok = $true; browser = $true; image = $image; window = $h.ToInt64().ToString(); title = $windowRoot.Current.Name;
   controls = @(); allControls = @(); scrollTargets = @(); text = $windowRoot.Current.Name; via = 'windows-visual' }
 }
 if ($p.op -eq 'computer_act') {
  if (-not [SakhiFormWindow]::IsTargetForeground($h)) { Send-Result @{ ok = $false; error = 'The active window changed. No input was sent.' } }
  $viewport = Window-Rect
  if ($p.viewport -and ([Math]::Abs($viewport.X - $p.viewport.x) -gt 2 -or [Math]::Abs($viewport.Y - $p.viewport.y) -gt 2 -or [Math]::Abs($viewport.Width - $p.viewport.w) -gt 2 -or [Math]::Abs($viewport.Height - $p.viewport.h) -gt 2)) { Send-Result @{ ok = $false; error = 'The window moved. Inspect it again.' } }
  if ($p.type -in @('BACK','FORWARD','OPEN_URL')) {
   if (-not $browser) { Send-Result @{ ok = $false; error = 'Web navigation requires a browser window.' } }
   if ($p.type -eq 'OPEN_URL') {
    $url = $null
    if (-not [Uri]::TryCreate([string]$p.value, [UriKind]::Absolute, [ref]$url) -or $url.Scheme -notin @('http','https') -or $url.UserInfo) { Send-Result @{ ok = $false; error = 'Invalid web address.' } }
    [SakhiFormWindow]::Keys([int[]]@(17,76)); Start-Sleep -Milliseconds 100
    $focused = [Windows.Automation.AutomationElement]::FocusedElement
    if (-not $focused -or $focused.Current.IsPassword -or $focused.Current.ProcessId -ne $windowRoot.Current.ProcessId -or ($focused.Current.Name + ' ' + $focused.Current.AutomationId) -notmatch 'address|search|url|location') { Send-Result @{ ok = $false; error = 'The browser address field could not be verified. No URL was typed.' } }
    [SakhiFormWindow]::ReplaceText($url.AbsoluteUri); [SakhiFormWindow]::Keys([int[]]@(13))
   } else { [SakhiFormWindow]::Keys([int[]]@(18,$(if ($p.type -eq 'BACK') { 37 } else { 39 }))) }
  } elseif ($p.type -in @('KEY_PRESS','HOTKEY')) {
   $focused = [Windows.Automation.AutomationElement]::FocusedElement
   if (-not $focused -or $focused.Current.IsPassword -or $focused.Current.ProcessId -ne $windowRoot.Current.ProcessId) { Send-Result @{ ok = $false; error = 'The keyboard focus is unavailable or sensitive. No keys were sent.' } }
   if (-not $p.expectedFocus -or (Control-Key $focused) -cne $p.expectedFocus.id -or $focused.Current.Name -cne $p.expectedFocus.label) { Send-Result @{ ok = $false; error = 'The keyboard focus changed. No keys were sent.' } }
   if (-not $p.keys -or @($p.keys | Where-Object { $_ -lt 1 -or $_ -gt 255 }).Count) { Send-Result @{ ok = $false; error = 'Invalid key codes.' } }
   [SakhiFormWindow]::Keys([int[]]$p.keys)
  } elseif ($p.type -in @('CLICK','DOUBLE_CLICK','RIGHT_CLICK','MOVE_MOUSE','DRAG')) {
   if ($p.expected) {
    $matches = @($root.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition) | Where-Object { try { (Control-Key $_) -ceq $p.expected.id } catch { $false } })
    if ($matches.Count -ne 1) { Send-Result @{ ok = $false; error = 'stale_control' } }
    $current = Control-Data $matches[0]
    if ($current.password -or $current.disabled -or $current.type -cne $p.expected.type -or $current.label -cne $p.expected.label -or [Math]::Abs($current.bounds.x + $current.bounds.w / 2 - $p.target.x) -gt 3 -or [Math]::Abs($current.bounds.y + $current.bounds.h / 2 - $p.target.y) -gt 3) { Send-Result @{ ok = $false; error = 'control_changed' } }
   }
   $point = New-Object SakhiFormWindow+POINT
   $point.x = [int]$p.target.x; $point.y = [int]$p.target.y
   if (-not $p.target -or $point.x -lt $viewport.Left -or $point.y -lt $viewport.Top -or $point.x -ge $viewport.Right -or $point.y -ge $viewport.Bottom -or -not [SakhiFormWindow]::IsTargetPoint($point, $h)) { Send-Result @{ ok = $false; error = 'The target is outside the current window or covered.' } }
   if ($p.type -eq 'DRAG') {
    $end = New-Object SakhiFormWindow+POINT; $end.x = [int]$p.destination.x; $end.y = [int]$p.destination.y
    if (-not $p.destination -or $end.x -lt $viewport.Left -or $end.y -lt $viewport.Top -or $end.x -ge $viewport.Right -or $end.y -ge $viewport.Bottom -or -not [SakhiFormWindow]::IsTargetPoint($end, $h)) { Send-Result @{ ok = $false; error = 'The drag destination is outside the window or covered.' } }
    [SakhiFormWindow]::Drag($point.x,$point.y,$end.x,$end.y)
   } elseif ($p.type -eq 'MOVE_MOUSE') { [void][SakhiFormWindow]::SetCursorPos($point.x,$point.y) }
   else { [SakhiFormWindow]::Pointer($point.x,$point.y,($p.type -eq 'RIGHT_CLICK'),$(if ($p.type -eq 'DOUBLE_CLICK') { 2 } else { 1 })) }
  } else { Send-Result @{ ok = $false; error = 'Unsupported computer gesture in this application.' } }
  Start-Sleep -Milliseconds 100
  Send-Result @{ ok = $true; verified = $false }
 }
 if ($p.op -eq 'visual_act') { Invoke-VisualAction }
 if ($p.op -eq 'snapshot') {
  $image = if ($p.capture) { Capture-Window } else { $null }
  $cache = New-Object Windows.Automation.CacheRequest
  foreach ($property in @([Windows.Automation.AutomationElement]::NameProperty, [Windows.Automation.AutomationElement]::AutomationIdProperty, [Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.AutomationElement]::BoundingRectangleProperty, [Windows.Automation.AutomationElement]::IsOffscreenProperty, [Windows.Automation.AutomationElement]::IsEnabledProperty, [Windows.Automation.AutomationElement]::IsPasswordProperty,
    [Windows.Automation.ValuePattern]::ValueProperty, [Windows.Automation.ValuePattern]::IsReadOnlyProperty, [Windows.Automation.TogglePattern]::ToggleStateProperty, [Windows.Automation.SelectionItemPattern]::IsSelectedProperty, [Windows.Automation.ExpandCollapsePattern]::ExpandCollapseStateProperty, [Windows.Automation.ScrollPattern]::VerticallyScrollableProperty, [Windows.Automation.ScrollPattern]::VerticalScrollPercentProperty)) { $cache.Add($property) }
  foreach ($pattern in @([Windows.Automation.ValuePattern]::Pattern, [Windows.Automation.TogglePattern]::Pattern, [Windows.Automation.SelectionItemPattern]::Pattern, [Windows.Automation.ExpandCollapsePattern]::Pattern, [Windows.Automation.ScrollPattern]::Pattern)) { $cache.Add($pattern) }
  $cache.Add([Windows.Automation.RangeValuePattern]::Pattern)
  $cache.Add([Windows.Automation.SelectionPattern]::Pattern)
  $cache.Add([Windows.Automation.SelectionPattern]::CanSelectMultipleProperty)
  $cache.Add([Windows.Automation.RangeValuePattern]::ValueProperty)
  $cache.Add([Windows.Automation.RangeValuePattern]::IsReadOnlyProperty)
  $cacheScope = $cache.Activate()
  $root = $root.GetUpdatedCache($cache)
  $snapshotMode = $true
 }
 $condition = [Windows.Automation.Condition]::TrueCondition
 if ($p.op -ne 'snapshot' -and $p.id -and -not $browser -and -not ([string]$p.id).StartsWith('uia:ControlType.')) {
  $condition = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::AutomationIdProperty), ([string]$p.id).Substring(4)
 } elseif ($p.op -eq 'scroll') {
  $condition = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::IsScrollPatternAvailableProperty), $true
 } elseif ($p.expected.type) {
  $controlType = switch ([string]$p.expected.type) {
   'edit' { [Windows.Automation.ControlType]::Edit }; 'document' { [Windows.Automation.ControlType]::Document }
   'checkbox' { [Windows.Automation.ControlType]::CheckBox }; 'radiobutton' { [Windows.Automation.ControlType]::RadioButton }
   'combobox' { [Windows.Automation.ControlType]::ComboBox }; 'button' { [Windows.Automation.ControlType]::Button }
   'hyperlink' { [Windows.Automation.ControlType]::Hyperlink }; 'listitem' { [Windows.Automation.ControlType]::ListItem }
   'list' { [Windows.Automation.ControlType]::List }; 'slider' { [Windows.Automation.ControlType]::Slider }; 'spinner' { [Windows.Automation.ControlType]::Spinner }
  }
  if ($controlType) { $condition = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::ControlTypeProperty), $controlType }
 }
 $all = $root.FindAll([Windows.Automation.TreeScope]::Descendants, $condition)
 foreach ($popupWindow in [SakhiFormWindow]::Popups($h)) {
  try {
   $popupRoot = [Windows.Automation.AutomationElement]::FromHandle($popupWindow)
   if ($snapshotMode) { $popupRoot = $popupRoot.GetUpdatedCache($cache) }
   $all = @($all) + @($popupRoot) + @($popupRoot.FindAll([Windows.Automation.TreeScope]::Descendants, $condition))
  } catch {}
 }
 if ($p.op -eq 'snapshot') {
  $items = New-Object Collections.ArrayList; $states = New-Object Collections.ArrayList; $scrollItems = New-Object Collections.ArrayList; $text = New-Object Collections.ArrayList; $readErrors = New-Object Collections.ArrayList
  foreach ($e in (@($root) + @($all))) {
   try {
    $info = Element-Info $e
    $visible = Visible-Element $e
    if ($p.lightweight -and -not $visible) { continue }
    $scrollPattern = Element-Pattern $e ([Windows.Automation.ScrollPattern]::Pattern)
    if ($visible -and $scrollPattern -and (Pattern-Info $scrollPattern).VerticallyScrollable) {
     $scrollInfo = Pattern-Info $scrollPattern
     [void]$scrollItems.Add(@{ id = (Control-Key $e); label = $info.Name; height = $info.BoundingRectangle.Height; top = $scrollInfo.VerticalScrollPercent; canScrollUp = $scrollInfo.VerticalScrollPercent -gt 0; canScrollDown = $scrollInfo.VerticalScrollPercent -lt 100 })
    }
    if ($visible -and $info.Name) { [void]$text.Add($info.Name) }
    $kind = $info.ControlType.ProgrammaticName -replace 'ControlType.', ''
    if (@('Edit','Document','CheckBox','RadioButton','ComboBox','List','ListItem','Button','Hyperlink','Slider','Spinner','TabItem','MenuItem','TreeItem','DataItem','SplitButton') -contains $kind) {
     $data = Control-Data $e
     [void]$states.Add($data)
     if ($visible) { [void]$items.Add($data) }
    }
    if ($states.Count -ge 2000 -or $text.Count -ge 1000) { break }
   } catch { [void]$readErrors.Add($_.Exception.Message) }
  }
  $windowBounds = Window-Rect
  if ($browser -and $document -and $scrollItems.Count -eq 0) {
   # UIA sometimes omits ScrollPattern on a browser document. Offer a
   # measured wheel probe; the caller must observe actual movement.
   $pageBounds = $root.Cached.BoundingRectangle
   $pageBounds.Intersect($windowBounds)
   if (Valid-Rect $pageBounds) { [void]$scrollItems.Add(@{ id = 'uia:page-scroll'; label = 'Form page'; probe = $true;
    canScrollUp = $false; canScrollDown = $true; height = $pageBounds.Height;
    bounds = @{ x = $pageBounds.X; y = $pageBounds.Y; w = $pageBounds.Width; h = $pageBounds.Height } }) }
  }
  $snapshotMode = $false
  $focusedData = try { Control-Data ([Windows.Automation.AutomationElement]::FocusedElement) } catch { $null }
  Send-Result @{ ok = ($items.Count -gt 0 -or $scrollItems.Count -gt 0); image = $image; windows = [SakhiFormWindow]::Windows($assistantExe); focusedControl = $focusedData; viewport = @{ x = $windowBounds.X; y = $windowBounds.Y; w = $windowBounds.Width; h = $windowBounds.Height }; browser = $browser; url = $pageUrl; documentId = $documentId; via = 'windows-accessibility'; error = $(if ($items.Count -eq 0 -and $readErrors.Count -gt 0) { [string]$readErrors[0] } else { $null }); window = $h.ToInt64().ToString(); title = $root.Current.Name; controls = @($items.ToArray()); allControls = @($states.ToArray()); scrollTargets = @($scrollItems.ToArray()); text = (($text -join ' ') | Select-Object -First 1) }
 }
 $hit = @((@($root) + @($all)) | Where-Object { try { (Control-Key $_) -ceq $p.id } catch { $false } })
 $hit = @($hit | Group-Object { $_.GetRuntimeId() -join '.' } | ForEach-Object { $_.Group[0] })
 if ($hit.Count -ne 1) { Send-Result @{ ok = $false; error = 'stale_control'; matches = $hit.Count } }
 $el = $hit[0]; $before = Control-Data $el
 if ($p.op -eq 'scroll') {
  $pattern = $null
  if (-not $el.TryGetCurrentPattern([Windows.Automation.ScrollPattern]::Pattern, [ref]$pattern) -or -not $pattern.Current.VerticallyScrollable) { Send-Result @{ ok = $false; error = 'not_scrollable' } }
  $beforePercent = $pattern.Current.VerticalScrollPercent
  if ($p.direction -eq 'top') { $pattern.SetScrollPercent([Windows.Automation.ScrollPattern]::NoScroll, 0) }
  elseif ($p.direction -in @('up','down')) {
   $view = $pattern.Current.VerticalViewSize
   if ($view -gt 0 -and $view -lt 100) {
    $fraction = if ($p.amount) { [Math]::Max(0.25, [Math]::Min(1, [double]$p.amount)) } else { 0.75 }
    $delta = 100 * $view / (100 - $view) * $fraction
    if ($p.direction -eq 'up') { $delta = -$delta }
    $pattern.SetScrollPercent([Windows.Automation.ScrollPattern]::NoScroll, [Math]::Max(0, [Math]::Min(100, $beforePercent + $delta)))
   } else {
    $amount = if ($p.direction -eq 'up') { [Windows.Automation.ScrollAmount]::LargeDecrement } else { [Windows.Automation.ScrollAmount]::LargeIncrement }
    $pattern.Scroll([Windows.Automation.ScrollAmount]::NoAmount, $amount)
   }
  } else { Send-Result @{ ok = $false; error = 'invalid_direction' } }
  $afterPercent = $beforePercent
  for ($retry = 0; $retry -lt 8 -and [Math]::Abs($afterPercent - $beforePercent) -lt 0.01; $retry++) {
   Start-Sleep -Milliseconds 200
   $freshRoot = [Windows.Automation.AutomationElement]::FromHandle($h)
   $scrollCondition = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::IsScrollPatternAvailableProperty), $true
   $freshElements = $freshRoot.FindAll([Windows.Automation.TreeScope]::Descendants, $scrollCondition)
   foreach ($freshElement in $freshElements) {
    if ((Control-Key $freshElement) -ceq $p.id) {
     $freshPattern = $null
     if ($freshElement.TryGetCurrentPattern([Windows.Automation.ScrollPattern]::Pattern, [ref]$freshPattern)) { $afterPercent = $freshPattern.Current.VerticalScrollPercent }
     break
    }
   }
  }
  Send-Result @{ ok = $true; verified = [Math]::Abs($afterPercent - $beforePercent) -gt 0.01; before = $beforePercent; after = $afterPercent }
 }
 if ($before.disabled -or $before.password) { Send-Result @{ ok = $false; error = 'control_unavailable' } }
 if ($p.expected -and ($before.type -ne $p.expected.type -or $before.label -ne $p.expected.label)) { Send-Result @{ ok = $false; error = 'control_changed' } }
 [SakhiFormWindow]::Activate($h)
 if (-not [SakhiFormWindow]::IsTargetForeground($h)) { Send-Result @{ ok = $false; error = 'The target application could not be brought in front. No input was sent.' } }
 $scrollItem = $null
 if (-not (Visible-Element $el) -and $el.TryGetCurrentPattern([Windows.Automation.ScrollItemPattern]::Pattern, [ref]$scrollItem)) { $scrollItem.ScrollIntoView(); Start-Sleep -Milliseconds 100 }
 if (-not (Visible-Element $el)) { Send-Result @{ ok = $false; error = 'control_offscreen' } }
 $inputMethod = 'accessibility'
 $pointerInput = $browser -or $p.inputMode -eq 'pointer'
 $pattern = $null
 if ($p.action -eq 'fill') {
  if ($before.type -in @('slider','spinner') -and $el.TryGetCurrentPattern([Windows.Automation.RangeValuePattern]::Pattern, [ref]$pattern)) {
   $number = 0.0
   if (-not [double]::TryParse([string]$p.value, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$number) -or [double]::IsNaN($number) -or [double]::IsInfinity($number) -or $number -lt $pattern.Current.Minimum -or $number -gt $pattern.Current.Maximum -or $pattern.Current.IsReadOnly) { Send-Result @{ ok = $false; error = 'The requested number is outside this input range.' } }
   try { $pattern.SetValue($number) } catch {
    if (-not $pointerInput) { throw }
    Click-Control $el
    if (-not $el.Current.HasKeyboardFocus -or -not [SakhiFormWindow]::IsTargetForeground($h)) { Send-Result @{ ok = $false; error = 'field_not_focused' } }
    Write-Text ([string]$p.value)
   }
  } else {
  $hasValue = $el.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)
  if ($before.readOnly -or ($hasValue -and $pattern.Current.IsReadOnly) -or $before.type -notin @('edit','spinner')) { Send-Result @{ ok = $false; error = 'not_editable' } }
  if ($before.type -eq 'spinner') {
   $number = 0.0
   if (-not [double]::TryParse([string]$p.value, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$number)) { Send-Result @{ ok = $false; error = 'The date/time segment requires a number.' } }
  }
  if ($pointerInput -or -not $hasValue) {
   Click-Control $el
   $focused = $null
   $ownsFocus = $false
   for ($retry = 0; $retry -lt 10; $retry++) {
    Start-Sleep -Milliseconds 50
    $focused = [Windows.Automation.AutomationElement]::FocusedElement
    $ownsFocus = $el.Current.HasKeyboardFocus -or ($focused -and ($focused.GetRuntimeId() -join '.') -eq ($el.GetRuntimeId() -join '.'))
    if ($ownsFocus) { break }
   }
   if (-not $ownsFocus -or $el.Current.IsPassword -or ($focused -and $focused.Current.IsPassword)) { Send-Result @{ ok = $false; error = 'field_not_focused' } }
   if (-not [SakhiFormWindow]::IsTargetForeground($h)) { Send-Result @{ ok = $false; error = 'The foreground application changed. No text was sent.' } }
   Write-Text ([string]$p.value)
  } else { $pattern.SetValue([string]$p.value) }
  }
 } elseif ($p.action -eq 'check') {
  if ($pointerInput -and $null -ne $before.checked) {
   if ([bool]$before.checked -ne [bool]$p.checked) { Click-Control $el }
  } elseif ($el.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) {
   for ($i = 0; $i -lt 3 -and (($pattern.Current.ToggleState -eq [Windows.Automation.ToggleState]::On) -ne [bool]$p.checked); $i++) { $pattern.Toggle() }
  } elseif ($p.checked -and $el.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) { $pattern.Select() }
  else { Send-Result @{ ok = $false; error = 'not_checkable' } }
 } elseif ($p.action -eq 'select') {
  if ($before.type -eq 'list') {
   if ($before.choiceGroup) { Send-Result @{ ok = $false; error = 'not_selectable'; message = 'Answer the child checkbox or radio controls, not this question container.' } }
   $selection = $null
   if (-not $el.TryGetCurrentPattern([Windows.Automation.SelectionPattern]::Pattern, [ref]$selection)) { Send-Result @{ ok = $false; error = 'not_selectable' } }
   $wanted = @($p.value)
   if ($wanted.Count -gt 1 -and -not $selection.Current.CanSelectMultiple) { Send-Result @{ ok = $false; error = 'This list accepts only one option.' } }
   $choices = $el.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
   $resolved = @()
   foreach ($name in $wanted) {
    $matches = @($choices | Where-Object { $_.Current.Name -ceq [string]$name -and $_.Current.ControlType -eq [Windows.Automation.ControlType]::ListItem -and $_.Current.IsEnabled })
    if ($matches.Count -ne 1) { Send-Result @{ ok = $false; error = 'ambiguous_or_missing_option' } }
    $resolved += $matches[0]
   }
   foreach ($selectedItem in $selection.Current.GetSelection()) {
    $selectionItem = $selectedItem.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern)
    if ($wanted -notcontains $selectedItem.Current.Name) { $selectionItem.RemoveFromSelection() }
   }
   foreach ($option in $resolved) {
    $selectionItem = $option.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern)
    if ($selection.Current.CanSelectMultiple) { $selectionItem.AddToSelection() } else { $selectionItem.Select() }
   }
  } else {
  if ($p.value -is [Array]) { Send-Result @{ ok = $false; error = 'This dropdown accepts only one option.' } }
  if ($pointerInput -and $before.expanded -ne 'Expanded') { Click-Control $el; Start-Sleep -Milliseconds 150 }
  elseif ($el.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) { $pattern.Expand(); Start-Sleep -Milliseconds 100 }
  $matches = @()
  for ($retry = 0; $retry -lt 8 -and $matches.Count -eq 0; $retry++) {
   $choices = $el.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
   $matches = @($choices | Where-Object { $_.Current.Name -ceq [string]$p.value -and -not $_.Current.IsOffscreen -and $_.Current.ControlType -eq [Windows.Automation.ControlType]::ListItem })
   if ($matches.Count -eq 0) {
    # Chrome menus can live in its browser process while page controls are
    # in a renderer. WPF also puts combos in separate popup windows.
    $pageProcess = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ProcessIdProperty, $root.Current.ProcessId)
    $windowProcess = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ProcessIdProperty, $windowRoot.Current.ProcessId)
    $byProcess = New-Object Windows.Automation.OrCondition($pageProcess, $windowProcess)
    $byName = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty, [string]$p.value)
    $condition = New-Object Windows.Automation.AndCondition($byProcess, $byName)
    $popupItems = @($windowRoot.FindAll([Windows.Automation.TreeScope]::Descendants, $condition))
    foreach ($popupWindow in [SakhiFormWindow]::Popups($h)) {
     $popupRoot = [Windows.Automation.AutomationElement]::FromHandle($popupWindow)
     $popupItems += @($popupRoot.FindAll([Windows.Automation.TreeScope]::Descendants, $condition))
    }
    $matches = @($popupItems | Where-Object { -not $_.Current.IsOffscreen -and $_.Current.ControlType -eq [Windows.Automation.ControlType]::ListItem })
   }
   if ($matches.Count -eq 0) { Start-Sleep -Milliseconds 100 }
  }
  $matches = @($matches | Group-Object { $_.GetRuntimeId() -join '.' } | ForEach-Object { $_.Group[0] })
  if ($matches.Count -ne 1) { Send-Result @{ ok = $false; error = 'ambiguous_or_missing_option'; matches = @($matches | ForEach-Object { @{ id = ($_.GetRuntimeId() -join '.'); label = $_.Current.Name; parent = ([Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($_)).Current.Name } }) } }
  $pattern = $null
  if ($matches[0].TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) { $pattern.Select(); $inputMethod = 'accessibility-selection' }
  else { Click-Control $matches[0] $true }
  }
 } elseif ($p.action -eq 'click') {
  if ($before.type -notin @('button','hyperlink','list','listitem','combobox','edit','document','tabitem','menuitem','treeitem','dataitem','splitbutton')) { Send-Result @{ ok = $false; error = 'not_clickable' } }
  if ($pointerInput) { Click-Control $el }
  elseif ($el.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) { $pattern.Invoke() }
  elseif ($el.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) { $pattern.Select() }
  elseif ($el.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) { $pattern.Expand() }
  else { Click-Control $el }
 } else { Send-Result @{ ok = $false; error = 'unsupported_action' } }
 Start-Sleep -Milliseconds 100
 $after = try { Control-Data $el } catch { $null }
 $verified = $false
 if ($p.action -eq 'fill') {
  if ($before.type -in @('slider','spinner')) { $verified = $after -and [double]::Parse($after.value, [Globalization.CultureInfo]::InvariantCulture) -eq $number }
  else { $verified = $after -and $after.value -ceq [string]$p.value }
 }
 if ($p.action -eq 'check') { $verified = $after -and $after.checked -eq [bool]$p.checked }
 if ($p.action -eq 'select') {
  if ($before.type -eq 'list') {
   $actual = @($after.options | Where-Object { $_.selected } | ForEach-Object { $_.label })
   $wanted = @($p.value)
   $verified = $actual.Count -eq $wanted.Count -and @($wanted | Where-Object { $actual -cnotcontains $_ }).Count -eq 0
  } else { $verified = $after -and ($after.value -ceq [string]$p.value -or $after.label -ceq [string]$p.value) }
 }
 $bounds = if ($after) { $after.bounds } else { $before.bounds }
 Send-Result @{ ok = ($p.action -eq 'click' -or $verified); verified = [bool]$verified; inputMethod = $inputMethod; before = $before; after = $after; point = @{ x = $bounds.x + $bounds.w / 2; y = $bounds.y + $bounds.h / 2 }; bounds = $bounds }
} catch { Send-Result @{ ok = $false; error = $_.Exception.Message } }
