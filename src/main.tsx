import { restoreNativeSession } from './mobile/nativeSession';

// Restore the paired desktop before modules resolve their API address.
async function start() {
  try { await restoreNativeSession(); }
  catch (error) { console.warn('Could not restore native pairing:', error); }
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
  await import('./appEntry');
}
void start();
