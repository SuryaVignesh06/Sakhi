interface NativeBridge {
  isNativePlatform?: () => boolean;
  PluginHeaders?: { name: string }[];
  nativePromise?: <T>(plugin: string, method: string, options: Record<string, unknown>) => Promise<T>;
}
export function nativeBridge(plugin: string) {
  const cap = (window as unknown as { Capacitor?: NativeBridge }).Capacitor;
  return cap?.isNativePlatform?.() && cap.nativePromise && (!cap.PluginHeaders || cap.PluginHeaders.some(h => h.name === plugin)) ? cap : null;
}
const KEYS = ['sakhi.desktop.host', 'sakhi.desktop.key', 'sakhi.device.token', 'sakhi.device.identity'];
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
