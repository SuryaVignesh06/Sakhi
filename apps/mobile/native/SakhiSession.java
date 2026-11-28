package com.sakhi.mobile;

import android.content.Context;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "SakhiSession")
public class SakhiSession extends Plugin {
  private static final String[] KEYS = { "sakhi.desktop.host", "sakhi.desktop.key", "sakhi.device.token", "sakhi.device.identity", "sakhi.desktop.hosts" };
  @PluginMethod public void read(PluginCall call) {
    JSObject result = new JSObject();
    for (String key : KEYS) {
      String value = getContext().getSharedPreferences("sakhi.session", Context.MODE_PRIVATE).getString(key, null);
      if (value != null) result.put(key, value);
    }
    call.resolve(result);
  }
  /**
   * This phone's own IPv4 addresses — its wifi, and its hotspot when that is on.
   * The page uses them to look for the paired computer on the network the phone
   * is actually on, after the computer's address has changed.
   */
  @PluginMethod public void addresses(PluginCall call) {
    com.getcapacitor.JSArray list = new com.getcapacitor.JSArray();
    try {
      java.util.Enumeration<java.net.NetworkInterface> all = java.net.NetworkInterface.getNetworkInterfaces();
      while (all != null && all.hasMoreElements()) {
        java.net.NetworkInterface nic = all.nextElement();
        if (!nic.isUp() || nic.isLoopback()) continue;
        for (java.net.InterfaceAddress entry : nic.getInterfaceAddresses()) {
          if (!(entry.getAddress() instanceof java.net.Inet4Address)) continue;
          JSObject item = new JSObject();
          item.put("address", entry.getAddress().getHostAddress());
          item.put("prefix", (int) entry.getNetworkPrefixLength());
          item.put("name", nic.getName());
          list.put(item);
        }
      }
    } catch (Exception ignored) { /* an empty list: the page falls back to the addresses it remembers */ }
    JSObject result = new JSObject();
    result.put("addresses", list);
    call.resolve(result);
  }
  /** The pairing link the app was opened with, once. */
  @PluginMethod public void takeLink(PluginCall call) {
    JSObject result = new JSObject();
    String link = MainActivity.pendingLink;
    MainActivity.pendingLink = null;
    if (link != null) result.put("link", link);
    call.resolve(result);
  }
  @PluginMethod public void write(PluginCall call) {
    android.content.SharedPreferences.Editor editor = getContext().getSharedPreferences("sakhi.session", Context.MODE_PRIVATE).edit();
    JSObject values = call.getObject("values", new JSObject());
    for (String key : KEYS) {
      if (!values.has(key)) continue;
      if (values.isNull(key)) editor.remove(key); else editor.putString(key, values.optString(key));
    }
    if (editor.commit()) call.resolve(); else call.reject("Could not save this pairing on the phone.");
  }
}
