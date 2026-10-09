package com.sakhi.mobile;

import android.app.Notification;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.util.LinkedHashMap;
import java.util.ArrayList;
import java.util.Map;

/** Notification data stays in this process; it is never sent to the desktop. */
public class SakhiNotificationListener extends NotificationListenerService {
  private static final Map<String, JSObject> items = new LinkedHashMap<>();
  @Override public void onListenerConnected() {
    for (StatusBarNotification notification : getActiveNotifications()) onNotificationPosted(notification);
  }
  @Override public void onNotificationPosted(StatusBarNotification sbn) {
    if (getPackageName().equals(sbn.getPackageName()) || sbn.isOngoing()) return;
    Bundle extras = sbn.getNotification().extras;
    CharSequence title = extras.getCharSequence(Notification.EXTRA_TITLE);
    CharSequence text = extras.getCharSequence(Notification.EXTRA_TEXT);
    if (title == null && text == null) return;
    JSObject item = new JSObject();
    item.put("id", sbn.getKey()); item.put("app", sbn.getPackageName());
    item.put("title", title == null ? "Notification" : title.toString());
    item.put("text", text == null ? "" : text.toString()); item.put("at", sbn.getPostTime());
    synchronized (items) {
      items.remove(sbn.getKey()); items.put(sbn.getKey(), item);
      while (items.size() > 5) items.remove(items.keySet().iterator().next());
    }
  }
  @Override public void onNotificationRemoved(StatusBarNotification sbn) { synchronized (items) { items.remove(sbn.getKey()); } }
  @Override public void onListenerDisconnected() { synchronized (items) { items.clear(); } }
  public static JSArray snapshot() { synchronized (items) { return new JSArray(new ArrayList<>(items.values())); } }
}
