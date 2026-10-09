import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Sakhi Mobile — the packaged phone client.
 *
 * The web bundle is reused rather than rebuilt. `src/mobile` is already the
 * phone client; the desktop serves it over the LAN today, and this project
 * puts the same bundle inside an APK so it can be installed, kept on a home
 * screen, and — the part that matters — run in a secure context, which is what
 * unlocks the microphone that plain `http://` over a LAN will not allow.
 *
 * `webDir` therefore points at the root Vite build. There is deliberately no
 * second copy of the UI in here to drift out of step with the first.
 */
const config: CapacitorConfig = {
  appId: 'com.sakhi.mobile',
  appName: 'Sakhi',
  webDir: '../../dist',

  android: {
    /**
     * The desktop is a machine on the user's own wifi with a self-signed
     * nothing — it speaks plain HTTP on a private address. Android blocks that
     * by default, and without this the app installs, opens, and fails every
     * request with an error the user cannot act on.
     *
     * What travels over that plain HTTP is no longer readable: every request,
     * stream and socket to the desktop goes through the Sakhi Secure Channel
     * (src/connect/secure), which authenticates the desktop against the key
     * pinned at pairing and encrypts everything after. The app's fetch is
     * replaced so that nothing else can be sent to a machine on the network.
     * Cleartext stays allowed here only because the channel's own ciphertext
     * rides on HTTP framing.
     */
    allowMixedContent: true,
  },

  server: {
    androidScheme: 'http',
    cleartext: true,
  },
};

export default config;
