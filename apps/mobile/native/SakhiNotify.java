package com.sakhi.mobile;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The phone's own notifications, for what the laptop needs seen with the app
 * in the background: a question waiting for a yes, a wrong PIN, a ring.
 * The page decides what to say; this only shows it. Nothing here carries a
 * credential, and tapping a notification just opens the app.
 */
@CapacitorPlugin(name = "SakhiNotify")
public class SakhiNotify extends Plugin {
  static final String CHANNEL = "sakhi-alerts";
  private static final String PERMISSION = "android.permission.POST_NOTIFICATIONS";

  private boolean allowed() {
    if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(getContext(), PERMISSION) != PackageManager.PERMISSION_GRANTED) return false;
    return NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
  }

  static void ensureChannel(Context context) {
    if (Build.VERSION.SDK_INT < 26) return;
    NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
    NotificationChannel channel = new NotificationChannel(CHANNEL, "Approvals and alerts", NotificationManager.IMPORTANCE_HIGH);
    channel.setDescription("Questions your laptop is waiting on, and security alerts from it");
    manager.createNotificationChannel(channel);
  }

  /** Asks for the notification permission once, and keeps the link to the laptop alive in the background if asked to. */
  @PluginMethod public void arm(PluginCall call) {
    ensureChannel(getContext());
    if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(getContext(), PERMISSION) != PackageManager.PERMISSION_GRANTED) {
      boolean asked = getContext().getSharedPreferences("sakhi.notify", Context.MODE_PRIVATE).getBoolean("asked", false);
      if (!asked) {
        getContext().getSharedPreferences("sakhi.notify", Context.MODE_PRIVATE).edit().putBoolean("asked", true).apply();
        try { ActivityCompat.requestPermissions(getActivity(), new String[] { PERMISSION }, 4407); } catch (Exception ignored) { /* asked again from Settings */ }
      }
    }
    if (Boolean.TRUE.equals(call.getBoolean("keepAlive", false))) {
      try {
        Intent intent = new Intent(getContext(), SakhiLinkService.class);
        if (Build.VERSION.SDK_INT >= 26) getContext().startForegroundService(intent); else getContext().startService(intent);
      } catch (Exception ignored) { /* the app still works; it only hears from the laptop while it is open */ }
    } else {
      getContext().stopService(new Intent(getContext(), SakhiLinkService.class));
    }
    JSObject result = new JSObject();
    result.put("allowed", allowed());
    call.resolve(result);
  }

  @PluginMethod public void post(PluginCall call) {
    String id = call.getString("id", "sakhi");
    if (!allowed()) { call.resolve(); return; }
    ensureChannel(getContext());
    Intent open = new Intent(getContext(), MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
    PendingIntent tap = PendingIntent.getActivity(getContext(), id.hashCode(), open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    String text = call.getString("text", "");
    NotificationCompat.Builder builder = new NotificationCompat.Builder(getContext(), CHANNEL)
      .setSmallIcon(R.drawable.sakhi_notification)
      .setContentTitle(call.getString("title", "Sakhi"))
      .setContentText(text)
      .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
      .setContentIntent(tap)
      .setAutoCancel(true)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setPriority(Boolean.TRUE.equals(call.getBoolean("urgent", false)) ? NotificationCompat.PRIORITY_HIGH : NotificationCompat.PRIORITY_DEFAULT);
    try { NotificationManagerCompat.from(getContext()).notify(id, 7, builder.build()); } catch (SecurityException ignored) { /* permission taken away meanwhile */ }
    call.resolve();
  }

  @PluginMethod public void cancel(PluginCall call) {
    NotificationManagerCompat.from(getContext()).cancel(call.getString("id", "sakhi"), 7);
    call.resolve();
  }
}
