package com.sakhi.mobile;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.drawable.GradientDrawable;
import android.media.MediaMetadata;
import android.media.session.*;
import android.media.session.MediaController;
import android.os.*;
import android.provider.Settings;
import android.view.*;
import android.widget.*;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import java.net.*;
import java.io.*;
import java.util.concurrent.*;
import org.json.*;

/** A small native window and foreground service; survives WebView suspension. */
public class SakhiIslandService extends Service {
  private final Handler ui = new Handler(Looper.getMainLooper());
  private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
  private WindowManager windows;
  private WindowManager.LayoutParams position;
  private LinearLayout island, header, details;
  private TextView left, right, info;
  private MediaController player;
  private boolean expanded, connected, stopped;
  private String activity = "", desktop = "Desktop", track = "";
  private long activityAt;
  private int anchorX, anchorY, compactWidth = 240, compactHeight = 36, cameraGap = 34;
  private boolean hasCutout;
  private int dp(float value) { return Math.round(value * getResources().getDisplayMetrics().density); }
  @Override public IBinder onBind(Intent intent) { return null; }
  @Override public void onCreate() {
    super.onCreate();
    if (Build.VERSION.SDK_INT < 23 || !Settings.canDrawOverlays(this)) { stopSelf(); return; }
    NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
    if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(new NotificationChannel("sakhi-island", "Sakhi system island", NotificationManager.IMPORTANCE_LOW));
    PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    Intent stop = new Intent(this, SakhiIslandService.class).setAction("stop");
    PendingIntent hide = PendingIntent.getService(this, 1, stop, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    Notification notification = new NotificationCompat.Builder(this, "sakhi-island")
      .setSmallIcon(R.drawable.sakhi_notification).setContentTitle("Sakhi island is on")
      .setContentText("Desktop connection and phone music above your apps")
      .setContentIntent(open).addAction(0, "Turn off", hide).setOngoing(true).build();
    if (Build.VERSION.SDK_INT >= 34) startForeground(41, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE); else startForeground(41, notification);
    windows = (WindowManager) getSystemService(WINDOW_SERVICE);
    buildWindow();
    worker.scheduleWithFixedDelay(this::poll, 0, 4, TimeUnit.SECONDS);
  }
  private TextView text(String value, int size) {
    TextView view = new TextView(this); view.setText(value); view.setTextColor(Color.WHITE);
    view.setTextSize(size); view.setGravity(Gravity.CENTER); view.setMaxLines(1);
    view.setEllipsize(android.text.TextUtils.TruncateAt.END); return view;
  }
  private void buildWindow() {
    island = new LinearLayout(this); island.setOrientation(LinearLayout.VERTICAL);
    GradientDrawable shape = new GradientDrawable(); shape.setColor(Color.BLACK); shape.setCornerRadius(dp(28));
    island.setBackground(shape); island.setPadding(dp(8), 0, dp(8), 0);
    header = new LinearLayout(this); header.setGravity(Gravity.CENTER_VERTICAL);
    left = text("●", 15); right = text("Sakhi", 11);
    View gap = new View(this);
    header.addView(left, new LinearLayout.LayoutParams(0, dp(compactHeight), 1));
    header.addView(gap, new LinearLayout.LayoutParams(dp(cameraGap), 1));
    header.addView(right, new LinearLayout.LayoutParams(0, dp(compactHeight), 1));
    island.addView(header);
    details = new LinearLayout(this); details.setOrientation(LinearLayout.VERTICAL); details.setPadding(dp(6), dp(8), dp(6), dp(10));
    info = text("Desktop reconnecting", 13); info.setMaxLines(3); details.addView(info);
    LinearLayout controls = new LinearLayout(this);
    addControl(controls, "‹", () -> media("previous")); addControl(controls, "▶ / Ⅱ", () -> media("playpause")); addControl(controls, "›", () -> media("next"));
    details.addView(controls);
    LinearLayout actions = new LinearLayout(this);
    addControl(actions, "Open Sakhi", () -> startActivity(new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)));
    addControl(actions, "Turn off", this::disable); details.addView(actions);
    details.setVisibility(View.GONE); island.addView(details);
    left.setOnClickListener(v -> toggle()); right.setOnClickListener(v -> toggle());
    position = new WindowManager.LayoutParams(dp(compactWidth), WindowManager.LayoutParams.WRAP_CONTENT,
      Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE,
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT);
    position.gravity = Gravity.TOP | Gravity.LEFT;
    if (Build.VERSION.SDK_INT >= 30) position.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
    else if (Build.VERSION.SDK_INT >= 28) position.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
    anchorX = getResources().getDisplayMetrics().widthPixels / 2; anchorY = dp(5);
    position.x = anchorX - dp(compactWidth) / 2; position.y = anchorY;
    island.setOnApplyWindowInsetsListener((v, insets) -> {
      if (Build.VERSION.SDK_INT >= 28 && insets.getDisplayCutout() != null) {
        for (Rect cutout : insets.getDisplayCutout().getBoundingRects()) {
          if (cutout.top > dp(40)) continue;
          int width = getResources().getDisplayMetrics().widthPixels;
          cameraGap = Math.max(34, Math.round(cutout.width() / getResources().getDisplayMetrics().density) + 16);
          compactWidth = Math.max(240, cameraGap + 160);
          anchorX = Math.max(dp(compactWidth) / 2, Math.min(width - dp(compactWidth) / 2, cutout.centerX()));
          // Keep the spacer over the real camera, including cameras on the left.
          anchorX = cutout.centerX(); hasCutout = true;
          anchorY = Math.max(0, cutout.top - dp(4));
          compactHeight = Math.max(36, Math.round(cutout.height() / getResources().getDisplayMetrics().density) + 8);
          header.getChildAt(1).getLayoutParams().width = dp(cameraGap);
          left.getLayoutParams().height = right.getLayoutParams().height = dp(compactHeight);
          resize(); break;
        }
      }
      return insets;
    });
    try { windows.addView(island, position); island.setAlpha(0); island.animate().alpha(1).setDuration(400).start(); }
    catch (RuntimeException e) { stopSelf(); }
  }
  private void toggle() { expanded = !expanded; details.setVisibility(expanded ? View.VISIBLE : View.GONE); resize(); island.animate().scaleX(1.03f).setDuration(100).withEndAction(() -> island.animate().scaleX(1).setDuration(180).start()).start(); }
  private void resize() {
    int width = getResources().getDisplayMetrics().widthPixels;
    position.width = Math.min(width - dp(16), dp(expanded ? Math.max(320, compactWidth) : compactWidth));
    position.x = Math.max(dp(8), Math.min(width - position.width - dp(8), anchorX - position.width / 2)); position.y = anchorY;
    if (hasCutout) {
      LinearLayout.LayoutParams leftArea = (LinearLayout.LayoutParams) left.getLayoutParams();
      leftArea.weight = 0; leftArea.width = Math.max(0, anchorX - position.x - dp(8) - dp(cameraGap) / 2);
      left.setLayoutParams(leftArea);
    }
    if (island.isAttachedToWindow()) windows.updateViewLayout(island, position);
  }
  @Override public int onStartCommand(Intent intent, int flags, int startId) {
    if (Build.VERSION.SDK_INT < 23 || !Settings.canDrawOverlays(this)) { stopSelf(); return START_NOT_STICKY; }
    if (intent != null && "stop".equals(intent.getAction())) { disable(); return START_NOT_STICKY; }
    if (intent != null && intent.hasExtra("activity")) { activity = intent.getStringExtra("activity"); activityAt = System.currentTimeMillis(); render(); }
    return START_STICKY;
  }
  private void disable() { getSharedPreferences("sakhi.island", MODE_PRIVATE).edit().putBoolean("enabled", false).apply(); stopSelf(); }
  private void poll() {
    if (stopped) return;
    boolean online = false; String name = "Desktop";
    SharedPreferences session = getSharedPreferences("sakhi.session", MODE_PRIVATE);
    String host = session.getString("sakhi.desktop.host", ""), pinned = session.getString("sakhi.desktop.key", "");
    if (!host.isEmpty() && !pinned.isEmpty()) {
      HttpURLConnection connection = null;
      try {
        /* The public key only: nothing of this phone's is sent, and the answer counts only if it is the pinned key. */
        connection = (HttpURLConnection) new URL(host + "/sc/key").openConnection();
        connection.setConnectTimeout(2500); connection.setReadTimeout(2500);
        if (connection.getResponseCode() == 200) {
          try (BufferedReader reader = new BufferedReader(new InputStreamReader(connection.getInputStream(), "UTF-8"))) {
            StringBuilder body = new StringBuilder(); String line; while ((line = reader.readLine()) != null) body.append(line);
            JSONObject answer = new JSONObject(body.toString());
            if (pinned.equals(answer.optString("key"))) { name = answer.optString("name", "Desktop"); online = true; }
          }
        }
      } catch (Exception ignored) {} finally { if (connection != null) connection.disconnect(); }
    }
    final boolean nextOnline = online; final String nextName = name;
    ui.post(() -> { if (stopped) return; connected = nextOnline; desktop = nextName; readPlayer(); render(); });
  }
  private void readPlayer() {
    player = null; track = "";
    if (!NotificationManagerCompat.getEnabledListenerPackages(this).contains(getPackageName())) return;
    try {
      MediaSessionManager manager = (MediaSessionManager) getSystemService(MEDIA_SESSION_SERVICE);
      for (MediaController candidate : manager.getActiveSessions(new ComponentName(this, SakhiNotificationListener.class))) {
        PlaybackState state = candidate.getPlaybackState(); if (state == null) continue;
        if (state.getState() == PlaybackState.STATE_PLAYING) { player = candidate; break; }
        if (state.getState() == PlaybackState.STATE_PAUSED && player == null) player = candidate;
      }
      if (player != null && player.getMetadata() != null) { String title = player.getMetadata().getString(MediaMetadata.METADATA_KEY_TITLE); track = title == null ? "Phone music" : title; }
    } catch (Exception ignored) {}
  }
  private void render() {
    if (stopped || left == null) return;
    String work = System.currentTimeMillis() - activityAt < 15000 ? activity : "";
    left.setText(player == null ? "●" : "♫"); left.setTextColor(connected ? Color.rgb(110, 231, 183) : Color.LTGRAY);
    String label = !work.isEmpty() ? work : !track.isEmpty() ? track : connected ? "Connected" : "Reconnecting";
    right.setText(label); right.setContentDescription(label + ". Expand Sakhi island");
    String notice = ""; JSONArray notices = SakhiNotificationListener.snapshot();
    if (notices.length() > 0) { JSONObject item = notices.optJSONObject(notices.length()-1); if (item != null) notice = "\n" + item.optString("title") + ": " + item.optString("text"); }
    info.setText(desktop + (connected ? " connected" : " offline") + (!track.isEmpty() ? "\n" + track : "") + notice);
  }
  private void addControl(LinearLayout row, String label, Runnable action) { TextView button = text(label, 12); button.setPadding(dp(4), dp(12), dp(4), dp(12)); button.setContentDescription(label); button.setOnClickListener(v -> action.run()); row.addView(button, new LinearLayout.LayoutParams(0, WindowManager.LayoutParams.WRAP_CONTENT, 1)); }
  private void media(String op) {
    if (player == null) return;
    try { MediaController.TransportControls controls = player.getTransportControls(); if ("next".equals(op)) controls.skipToNext(); else if ("previous".equals(op)) controls.skipToPrevious(); else if (player.getPlaybackState().getState() == PlaybackState.STATE_PLAYING) controls.pause(); else controls.play(); } catch (Exception ignored) {}
    ui.postDelayed(() -> { readPlayer(); render(); }, 400);
  }
  @Override public void onConfigurationChanged(android.content.res.Configuration config) { super.onConfigurationChanged(config); if (island != null) { anchorX = getResources().getDisplayMetrics().widthPixels / 2; resize(); island.requestApplyInsets(); } }
  @Override public void onDestroy() { stopped = true; worker.shutdownNow(); ui.removeCallbacksAndMessages(null); if (island != null && island.isAttachedToWindow()) windows.removeView(island); stopForeground(true); super.onDestroy(); }
}
