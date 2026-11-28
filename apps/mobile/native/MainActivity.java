package com.sakhi.mobile;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
  /** A sakhi://pair link the app was opened with, until the page takes it (SakhiSession.takeLink). */
  public static volatile String pendingLink = null;

  private void capture(Intent intent) {
    Uri data = intent == null ? null : intent.getData();
    if (data != null && "sakhi".equals(data.getScheme()) && "pair".equals(data.getHost())) pendingLink = data.toString();
  }

  @Override
  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    capture(intent);
    try { if (pendingLink != null && getBridge() != null) getBridge().triggerWindowJSEvent("sakhiPairLink"); } catch (Exception ignored) { /* read on the next start */ }
  }

  @Override
  public void onCreate(Bundle savedInstanceState) {
    capture(getIntent());
    // Local plugins are registered before the bridge starts, or the web side
    // never sees them in PluginHeaders.
    registerPlugin(SakhiBiometric.class);
    registerPlugin(SakhiFiles.class);
    registerPlugin(SakhiMedia.class);
    registerPlugin(SakhiSession.class);
    registerPlugin(SakhiIsland.class);
    registerPlugin(SakhiNotify.class);
    super.onCreate(savedInstanceState);
  }
}
