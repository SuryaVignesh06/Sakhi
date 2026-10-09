param([string]$Title)
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Runtime.InteropServices;
public class QaBrowserWindow {
 public delegate bool Callback(IntPtr h, IntPtr l);
 [DllImport("user32.dll")] static extern bool EnumWindows(Callback c, IntPtr l);
 [DllImport("user32.dll")] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
 [DllImport("user32.dll")] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 public static string Find(string title) {
  string found = "";
  EnumWindows((h,l) => { var s=new StringBuilder(1024); GetWindowText(h,s,1024);var cls=new StringBuilder(256);GetClassName(h,cls,256);
   if(IsWindowVisible(h) && cls.ToString()=="Chrome_WidgetWin_1" && s.ToString().StartsWith(title+" - ")) { found=h.ToInt64().ToString(); return false; } return true;
  }, IntPtr.Zero); return found;
 }
}
'@
[Console]::WriteLine([QaBrowserWindow]::Find($Title))
