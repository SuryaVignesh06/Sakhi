package com.sakhi.mobile;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
  @Override
  public void onCreate(Bundle savedInstanceState) {
    // Local plugins are registered before the bridge starts, or the web side
    // never sees them in PluginHeaders.
    registerPlugin(SakhiBiometric.class);
    registerPlugin(SakhiFiles.class);
    registerPlugin(SakhiMedia.class);
    registerPlugin(SakhiSession.class);
    registerPlugin(SakhiIsland.class);
    super.onCreate(savedInstanceState);
  }
}
