import { restoreNativeSession } from './mobile/nativeSession';
/* First on purpose: this module keeps the platform's own `fetch` from the
   moment it loads, which has to be before anything below wraps it. */
import { installSecureFetch } from './connect/secure/channel';
import { isPackaged, storedPin } from './connect/host';
import { findDesktop } from './connect/rediscover';

// Restore the paired desktop before modules resolve their API address.
async function start() {
  try { await restoreNativeSession(); }
  catch (error) { console.warn('Could not restore native pairing:', error); }
  if (isPackaged()) {
    /* The phone app reaches the computer only through the encrypted channel,
       and the channel is the one thing that must not be decorated. The
       desktop wrapper below used to run here too: it marked every request to
       the computer's address — the channel's own records included — as
       credentialed, a WebView cannot accept the listener's reply to a
       credentialed request, and so every pairing ended in "the computer is
       not reachable" on a wifi that was working. The phone's token belongs
       inside the ciphertext, which is where the secure fetch puts it. */
    installSecureFetch(storedPin, () => localStorage.getItem('sakhi.device.token'));
    /* A paired phone opens straight onto its computer. The computer's
       address is read once, when the modules below load, so if it has moved
       — a new address from the same router — it is found here first, at the
       addresses it has been seen at, by the key pinned at pairing. Only
       those: a computer that is switched off must not hold the app on a
       blank screen, so a wider search of the network runs inside the app
       (MobileApp), with the app already showing. */
    if (storedPin() && localStorage.getItem('sakhi.device.token')) {
      const root = document.getElementById('root');
      const note = window.setTimeout(() => {
        if (root && !root.childElementCount) root.innerHTML = '<p style="margin:0;padding:45vh 24px 0;text-align:center;font:15px system-ui,sans-serif;color:#b4b4c0">Looking for your laptop…</p>';
      }, 700);
      try { await findDesktop({ scan: false }); }
      catch (error) { console.warn('Could not look for the paired desktop:', error); }
      window.clearTimeout(note);
    }
  } else {
    const { API_BASE } = await import('./api');
    const nativeFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.origin !== new URL(API_BASE).origin) return nativeFetch(input, init);
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      const deviceToken = localStorage.getItem('sakhi.device.token');
      if (deviceToken && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${deviceToken}`);
      return nativeFetch(input, { ...init, headers, credentials: 'include' });
    };
    const NativeEventSource = window.EventSource;
    window.EventSource = class extends NativeEventSource {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, { ...init, withCredentials: new URL(url, location.href).origin === new URL(API_BASE).origin });
      }
    };
  }
  await loadApp();
}

/**
 * Loads the app, and does not give up on the first failure.
 *
 * On a cold start the phone's WebView now and then fails to hand over one of
 * the bundle's own files, and the dynamic import rejects ("Unable to preload
 * CSS"). Left alone that is a blank screen until the app is killed by hand.
 * Retrying the import in place is not enough — the bundler counts the file
 * as loaded and would carry on without it, unstyled — so the page reloads,
 * up to twice, and then reports the failure.
 */
async function loadApp() {
  try {
    const params = new URLSearchParams(location.search);
    if (!params.has('lock') && (params.has('glow') || params.has('widget'))) await (await import('./overlayEntry')).ready;
    else await import('./appEntry');
  }
  catch (error) {
    let tries = 0;
    try { tries = Number(sessionStorage.getItem('sakhi.boot.retry') ?? 0); sessionStorage.setItem('sakhi.boot.retry', String(tries + 1)); } catch { tries = 2; }
    if (tries < 2) { console.warn('Could not load the app, reloading:', error); window.location.reload(); return; }
    throw error;
  }
  try { sessionStorage.removeItem('sakhi.boot.retry'); } catch { /* storage off */ }
}
void start();
