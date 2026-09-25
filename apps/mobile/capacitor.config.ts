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
     * This is a real reduction in transport security and it is accepted
     * knowingly: the alternative is a certificate authority for a LAN, and the
     * traffic never leaves the user's own network. It is the same trade the
     * browser client already makes. When the transport moves to WebRTC — see
     * the audit — this comes back out.
     */
    allowMixedContent: true,
  },

  server: {
    androidScheme: 'http',
    cleartext: true,
  },
};

export default config;
