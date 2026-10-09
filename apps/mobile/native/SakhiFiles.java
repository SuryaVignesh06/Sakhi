package com.sakhi.mobile;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;
import android.util.Base64;
import android.webkit.MimeTypeMap;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.util.Arrays;
import java.util.Comparator;

/**
 * The phone's own storage, for the laptop to browse (see src/mobile/phoneFiles.ts).
 *
 * Read-only: list a folder, read a file. Paths are confined to the shared
 * storage root (/storage/emulated/0) — "../" cannot climb out of it.
 * Android 11+ needs "All files access", which only the person can grant in
 * system settings; requestAccess() opens that screen.
 */
@CapacitorPlugin(name = "SakhiFiles")
public class SakhiFiles extends Plugin {
  private static final long MAX_READ = 25L * 1024 * 1024;

  private File root() { return Environment.getExternalStorageDirectory(); }

  private boolean granted() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) return Environment.isExternalStorageManager();
    return getContext().checkSelfPermission(android.Manifest.permission.READ_EXTERNAL_STORAGE)
      == android.content.pm.PackageManager.PERMISSION_GRANTED;
  }

  /** Resolves a path under the storage root, or null if it would escape it. */
  private File resolve(String path) throws Exception {
    File base = root().getCanonicalFile();
    File f = (path == null || path.isEmpty()) ? base : new File(path).getCanonicalFile();
    if (!f.getPath().startsWith(base.getPath())) return null;
    return f;
  }

  @PluginMethod
  public void hasAccess(PluginCall call) {
    JSObject r = new JSObject();
    r.put("granted", granted());
    call.resolve(r);
  }

  @PluginMethod
  public void requestAccess(PluginCall call) {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        Intent i = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
        i.setData(Uri.parse("package:" + getContext().getPackageName()));
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
      } else if (getActivity() != null) {
        getActivity().requestPermissions(new String[] { android.Manifest.permission.READ_EXTERNAL_STORAGE }, 4711);
      }
      call.resolve();
    } catch (Exception e) {
      call.reject("Could not open the storage permission screen: " + e.getMessage());
    }
  }

  @PluginMethod
  public void list(PluginCall call) {
    try {
      File dir = resolve(call.getString("path", ""));
      if (dir == null || !dir.isDirectory()) { call.reject("That folder is not on this phone."); return; }
      File[] kids = dir.listFiles();
      if (kids == null) kids = new File[0];
      Arrays.sort(kids, new Comparator<File>() {
        @Override public int compare(File a, File b) {
          if (a.isDirectory() != b.isDirectory()) return a.isDirectory() ? -1 : 1;
          return a.getName().compareToIgnoreCase(b.getName());
        }
      });
      JSArray entries = new JSArray();
      for (File k : kids) {
        JSObject e = new JSObject();
        e.put("name", k.getName());
        e.put("path", k.getAbsolutePath());
        e.put("kind", k.isDirectory() ? "directory" : "file");
        e.put("size", k.isDirectory() ? 0 : k.length());
        e.put("modifiedAt", new java.util.Date(k.lastModified()).toInstant().toString());
        e.put("hidden", k.getName().startsWith("."));
        String n = k.getName();
        int dot = n.lastIndexOf('.');
        e.put("ext", dot > 0 && !k.isDirectory() ? n.substring(dot + 1).toLowerCase() : "");
        entries.put(e);
      }
      File base = root().getCanonicalFile();
      JSObject r = new JSObject();
      r.put("path", dir.getAbsolutePath());
      r.put("parent", dir.equals(base) ? null : dir.getParentFile().getAbsolutePath());
      r.put("entries", entries);
      call.resolve(r);
    } catch (Exception e) {
      call.reject("Could not list that folder: " + e.getMessage());
    }
  }

  @PluginMethod
  public void read(PluginCall call) {
    try {
      File f = resolve(call.getString("path", ""));
      if (f == null || !f.isFile()) { call.reject("That file is not on this phone."); return; }
      if (f.length() > MAX_READ) { call.reject("That file is over 25 MB — too big to send this way."); return; }
      byte[] buf = new byte[(int) f.length()];
      try (FileInputStream in = new FileInputStream(f)) {
        int off = 0;
        while (off < buf.length) { int n = in.read(buf, off, buf.length - off); if (n < 0) break; off += n; }
      }
      String ext = MimeTypeMap.getFileExtensionFromUrl(Uri.fromFile(f).toString());
      String mime = ext == null ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase());
      JSObject r = new JSObject();
      r.put("name", f.getName());
      r.put("mime", mime == null ? "application/octet-stream" : mime);
      r.put("size", f.length());
      r.put("base64", Base64.encodeToString(buf, Base64.NO_WRAP));
      call.resolve(r);
    } catch (Exception e) {
      call.reject("Could not read that file: " + e.getMessage());
    }
  }
}
