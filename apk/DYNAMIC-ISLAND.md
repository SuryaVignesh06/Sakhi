# Sakhi system island

Install `sakhi-debug.apk` over the existing app, then open Sakhi. Expand the in-app island using either side button and tap **Enable system island**. Android opens **Display over other apps**; allow Sakhi and return to the app. The native black island stays visible when you switch to other apps. Tap either side to expand it for phone music controls, desktop status, and the latest notification preview. **Turn off** is available both in the expanded island and its foreground-service notification.

The native window reads Android's camera cutout bounds, reserves a gap for the camera, and positions itself around it. On phones without a reported cutout it uses the top center. Exact placement, background survival, and playback still need testing on a physical phone; vendor Android builds can restrict overlays. No Android device was attached during this build.

For phone music and notification previews, also tap **Enable phone music and notifications** and grant Android notification access. Those previews stay on the phone. The in-app island can additionally show desktop music.

Pairing details are saved in Android's private app storage and restored before the app connects. Reopening or updating the APK keeps the pairing. Uninstalling, clearing app data, or revoking the phone from the desktop requires pairing again. The desktop backend must be running and reachable on the same network.

This APK permits LAN HTTP only to the desktop addresses detected during its build (currently `192.168.10.18`), plus localhost. Other cleartext destinations are blocked. If the desktop address changes, rebuild the APK for the new address and install over the existing app to preserve its pairing.

The desktop widget animates when a phone becomes connected. The QR remains fixed during polling and expiration requires an explicit new-code action. Multi-app launch requests create independent actions so one app's failure does not skip the others. Full assistant tasks wait for an open response stream, display permission prompts on the phone, and report connection failures explicitly.

Validation: web and server builds, Android APK compilation, focused routing/task/pairing tests, and browser checks for QR stability, pairing restoration, and response-stream ordering. The launcher uses the Sakhi flower in black on white.
