package com.sakhi.mobile;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "SakhiIsland")
public class SakhiIsland extends Plugin {
  private boolean allowed() { return Build.VERSION.SDK_INT >= 23 && Settings.canDrawOverlays(getContext()); }
  private boolean enabled() { return getContext().getSharedPreferences("sakhi.island", Context.MODE_PRIVATE).getBoolean("enabled", false); }
  @PluginMethod public void status(PluginCall call) {
    JSObject result = new JSObject(); result.put("allowed", allowed()); result.put("enabled", enabled()); call.resolve(result);
  }
  @PluginMethod public void enable(PluginCall call) {
    getContext().getSharedPreferences("sakhi.island", Context.MODE_PRIVATE).edit().putBoolean("enabled", true).apply();
    getActivity().runOnUiThread(() -> {
      try {
        if (!allowed()) getActivity().startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getContext().getPackageName())));
        else start();
        call.resolve();
      } catch (Exception e) { call.reject("Could not enable the system island.", e); }
    });
  }
  @PluginMethod public void disable(PluginCall call) {
    getContext().getSharedPreferences("sakhi.island", Context.MODE_PRIVATE).edit().putBoolean("enabled", false).apply();
    getContext().stopService(new Intent(getContext(), SakhiIslandService.class)); call.resolve();
  }
  @PluginMethod public void update(PluginCall call) {
    if (!allowed() || !enabled()) { call.resolve(); return; }
    try {
      Intent intent = new Intent(getContext(), SakhiIslandService.class);
      intent.putExtra("activity", call.getString("activity", ""));
      if (Build.VERSION.SDK_INT >= 26) getContext().startForegroundService(intent); else getContext().startService(intent);
      call.resolve();
    } catch (Exception e) { call.reject("Could not start the system island.", e); }
  }
  private void start() {
    Intent intent = new Intent(getContext(), SakhiIslandService.class);
    if (Build.VERSION.SDK_INT >= 26) getContext().startForegroundService(intent); else getContext().startService(intent);
  }
  @Override protected void handleOnResume() { if (allowed() && enabled()) { try { start(); } catch (Exception ignored) {} } }
}
