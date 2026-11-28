interface NativeBridge {
  isNativePlatform?: () => boolean;
  PluginHeaders?: { name: string; methods?: { name: string }[] }[];
  nativePromise?: <T>(plugin: string, method: string, options: Record<string, unknown>) => Promise<T>;
}
export function nativeBridge(plugin: string) {
  const cap = (window as unknown as { Capacitor?: NativeBridge }).Capacitor;
  return cap?.isNativePlatform?.() && cap.nativePromise && (!cap.PluginHeaders || cap.PluginHeaders.some(h => h.name === plugin)) ? cap : null;
}
/** A method added to a plugin after some phones installed the app: absent there, and asking for it would throw. */
function nativeMethod(plugin: string, method: string) {
  const cap = nativeBridge(plugin);
  const header = cap?.PluginHeaders?.find(h => h.name === plugin);
  return cap && (!header?.methods || header.methods.some(m => m.name === method)) ? cap : null;
}
const KEYS = ['sakhi.desktop.host', 'sakhi.desktop.key', 'sakhi.device.token', 'sakhi.device.identity', 'sakhi.desktop.hosts'];
export async function restoreNativeSession() {
  const cap = nativeBridge('SakhiSession');
  if (!cap) return;
  const saved = await cap.nativePromise!<Record<string, string>>('SakhiSession', 'read', {});
  const migrate: Record<string, string> = {};
  for (const key of KEYS) {
    if (saved[key]) localStorage.setItem(key, saved[key]);
    else if (localStorage.getItem(key)) migrate[key] = localStorage.getItem(key)!;
  }
  if (Object.keys(migrate).length) await persistNativeSession(migrate);
}
export async function persistNativeSession(values: Record<string, string | null>) {
  const cap = nativeBridge('SakhiSession');
  if (cap) await cap.nativePromise!('SakhiSession', 'write', { values });
}
/** The sakhi://pair link the app was opened with (phone camera → browser → app), once. */
export async function takePairLink(): Promise<string | null> {
  const cap = nativeBridge('SakhiSession');
  if (!cap) return null;
  try { return (await cap.nativePromise!<{ link?: string }>('SakhiSession', 'takeLink', {}))?.link ?? null; }
  catch { return null; }
}

/** This phone's own addresses on the networks it is on — wifi, and its hotspot when that is switched on. */
export async function localAddresses(): Promise<{ address: string; prefix: number }[]> {
  const cap = nativeMethod('SakhiSession', 'addresses');
  if (!cap) return [];
  try { return (await cap.nativePromise!<{ addresses?: { address: string; prefix: number }[] }>('SakhiSession', 'addresses', {}))?.addresses ?? []; }
  catch { return []; }
}

/* ─── NOTIFICATIONS ───────────────────────────────────────────────────
   The phone's own notification shade, for the few things that should be seen
   with the app in the background: a question waiting for a yes, a wrong PIN
   on the laptop. In a browser, or an app installed before this existed, each
   of these quietly does nothing and the in-app banner is what shows. */

export const canNotify = () => nativeBridge('SakhiNotify') !== null;

/** Asks Android for permission to post notifications (once), and keeps the link to the laptop alive in the background. */
export async function armNotifications(keepAlive: boolean): Promise<boolean> {
  const cap = nativeBridge('SakhiNotify');
  if (!cap) return false;
  try { return (await cap.nativePromise!<{ allowed?: boolean }>('SakhiNotify', 'arm', { keepAlive }))?.allowed === true; }
  catch { return false; }
}

export async function postNotification(n: { id: string; title: string; text: string; urgent?: boolean }): Promise<void> {
  const cap = nativeBridge('SakhiNotify');
  if (!cap) return;
  try { await cap.nativePromise!('SakhiNotify', 'post', n); } catch { /* the banner in the app still shows it */ }
}

export async function clearNotification(id: string): Promise<void> {
  const cap = nativeBridge('SakhiNotify');
  if (!cap) return;
  try { await cap.nativePromise!('SakhiNotify', 'cancel', { id }); } catch { /* nothing was showing */ }
}
