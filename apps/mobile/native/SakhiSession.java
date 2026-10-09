package com.sakhi.mobile;

import android.content.Context;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "SakhiSession")
public class SakhiSession extends Plugin {
  private static final String[] KEYS = { "sakhi.desktop.host", "sakhi.desktop.key", "sakhi.device.token", "sakhi.device.identity" };
  @PluginMethod public void read(PluginCall call) {
    JSObject result = new JSObject();
    for (String key : KEYS) {
      String value = getContext().getSharedPreferences("sakhi.session", Context.MODE_PRIVATE).getString(key, null);
      if (value != null) result.put(key, value);
    }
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
