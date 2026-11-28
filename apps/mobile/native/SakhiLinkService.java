package com.sakhi.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import androidx.core.app.NotificationCompat;

/**
 * Keeps the app's connection to the laptop running while the app is not on
 * screen.
 *
 * Android stops a backgrounded app's network within minutes, and with it the
 * stream the laptop uses to say "something is waiting for your approval". A
 * foreground service is the platform's way of saying this app is doing
 * something the person asked for; while it runs, the page keeps its stream
 * and can post the notification itself. It does no work of its own, holds no
 * credential, and stops with the app.
 */
public class SakhiLinkService extends Service {
  @Override public IBinder onBind(Intent intent) { return null; }

  @Override public void onCreate() {
    super.onCreate();
    NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
    if (Build.VERSION.SDK_INT >= 26) {
      NotificationChannel channel = new NotificationChannel("sakhi-link", "Connection to your laptop", NotificationManager.IMPORTANCE_MIN);
      channel.setShowBadge(false);
      manager.createNotificationChannel(channel);
    }
    PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    Notification notification = new NotificationCompat.Builder(this, "sakhi-link")
      .setSmallIcon(R.drawable.sakhi_notification)
      .setContentTitle("Sakhi is connected to your laptop")
      .setContentText("Approvals and alerts from it arrive here")
      .setContentIntent(open).setOngoing(true).setShowWhen(false)
      .setPriority(NotificationCompat.PRIORITY_MIN).build();
    try {
      if (Build.VERSION.SDK_INT >= 34) startForeground(43, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
      else startForeground(43, notification);
    } catch (RuntimeException e) { stopSelf(); }
  }

  /* Not restarted without the app: on its own it would be a notification that does nothing. */
  @Override public int onStartCommand(Intent intent, int flags, int startId) { return START_NOT_STICKY; }

  @Override public void onTaskRemoved(Intent rootIntent) { stopSelf(); super.onTaskRemoved(rootIntent); }
}
