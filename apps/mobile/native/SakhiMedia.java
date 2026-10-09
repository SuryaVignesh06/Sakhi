package com.sakhi.mobile;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.media.MediaMetadata;
import android.media.session.MediaController;
import android.media.session.MediaSessionManager;
import android.media.session.PlaybackState;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Base64;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.util.List;

@CapacitorPlugin(name = "SakhiMedia")
public class SakhiMedia extends Plugin {
  private boolean allowed() { return NotificationManagerCompat.getEnabledListenerPackages(getContext()).contains(getContext().getPackageName()); }
  private List<MediaController> sessions() {
    MediaSessionManager manager = (MediaSessionManager) getContext().getSystemService(Context.MEDIA_SESSION_SERVICE);
    return manager.getActiveSessions(new ComponentName(getContext(), SakhiNotificationListener.class));
  }
  private MediaController current(String app) {
    MediaController paused = null;
    for (MediaController controller : sessions()) {
      if (app != null && !app.equals(controller.getPackageName())) continue;
      PlaybackState state = controller.getPlaybackState();
      if (state == null) continue;
      if (state.getState() == PlaybackState.STATE_PLAYING) return controller;
      if (state.getState() == PlaybackState.STATE_PAUSED && paused == null) paused = controller;
    }
    return paused;
  }
  @PluginMethod public void requestAccess(PluginCall call) {
    // Only reached through the visible Enable phone music button.
    getActivity().runOnUiThread(() -> {
      try {
        getActivity().startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));
        call.resolve();
      } catch (Exception e) { call.reject("Could not open notification access settings.", e); }
    });
  }
  @PluginMethod public void snapshot(PluginCall call) {
    JSObject result = new JSObject(); result.put("allowed", allowed());
    JSObject media = new JSObject(); media.put("active", false);
    try {
      if (allowed()) {
        MediaController controller = current(null);
        if (controller != null) {
          MediaMetadata metadata = controller.getMetadata(); PlaybackState state = controller.getPlaybackState();
          media.put("active", true); media.put("app", controller.getPackageName());
          media.put("status", state.getState() == PlaybackState.STATE_PLAYING ? "Playing" : "Paused");
          long position = Math.max(0, state.getPosition());
          if (state.getState() == PlaybackState.STATE_PLAYING && state.getLastPositionUpdateTime() > 0) position += (long) ((SystemClock.elapsedRealtime() - state.getLastPositionUpdateTime()) * state.getPlaybackSpeed());
          media.put("position", position / 1000.0);
          media.put("canNext", (state.getActions() & PlaybackState.ACTION_SKIP_TO_NEXT) != 0);
          media.put("canPrev", (state.getActions() & PlaybackState.ACTION_SKIP_TO_PREVIOUS) != 0);
          if (metadata != null) {
            media.put("title", metadata.getString(MediaMetadata.METADATA_KEY_TITLE));
            media.put("artist", metadata.getString(MediaMetadata.METADATA_KEY_ARTIST));
            media.put("album", metadata.getString(MediaMetadata.METADATA_KEY_ALBUM));
            media.put("duration", metadata.getLong(MediaMetadata.METADATA_KEY_DURATION) / 1000.0);
            Bitmap art = metadata.getBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART);
            if (art == null) art = metadata.getBitmap(MediaMetadata.METADATA_KEY_ART);
            if (art == null) art = metadata.getBitmap(MediaMetadata.METADATA_KEY_DISPLAY_ICON);
            if (art != null) {
              float ratio = Math.min(1f, 256f / Math.max(art.getWidth(), art.getHeight()));
              Bitmap small = Bitmap.createScaledBitmap(art, Math.max(1, Math.round(art.getWidth()*ratio)), Math.max(1, Math.round(art.getHeight()*ratio)), true);
              ByteArrayOutputStream bytes = new ByteArrayOutputStream(); small.compress(Bitmap.CompressFormat.JPEG, 85, bytes);
              media.put("artwork", "data:image/jpeg;base64," + Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP));
              if (small != art) small.recycle();
            }
          }
        }
        result.put("notifications", SakhiNotificationListener.snapshot());
      }
      result.put("media", media); call.resolve(result);
    } catch (Exception e) { call.reject("Phone media access is unavailable. Re-enable notification access.", e); }
  }
  @PluginMethod public void control(PluginCall call) {
    if (!allowed()) { call.reject("Enable notification access first."); return; }
    try {
      MediaController controller = current(call.getString("app"));
      if (controller == null) { call.reject("No phone player is active."); return; }
      String op = call.getString("op", "");
      MediaController.TransportControls transport = controller.getTransportControls();
      switch (op) {
        case "playpause": if (controller.getPlaybackState().getState() == PlaybackState.STATE_PLAYING) transport.pause(); else transport.play(); break;
        case "next": transport.skipToNext(); break;
        case "previous": transport.skipToPrevious(); break;
        default: call.reject("Unknown playback control."); return;
      }
      call.resolve();
    } catch (Exception e) { call.reject("Phone player could not accept this control.", e); }
  }
}
