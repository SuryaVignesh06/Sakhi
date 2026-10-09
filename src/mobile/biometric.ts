/**
 * The phone's fingerprint, standing in for the laptop's.
 *
 * The laptop's own reader cannot be driven from anywhere but the laptop — it
 * needs a finger on it. What the phone CAN do is keep the PIN or password in
 * its own hardware-backed store, release it only after the phone's biometric
 * check passes, and hand it to the desktop's unlock helper, which types it.
 * From the user's side that is "touch the phone's sensor, the laptop opens".
 *
 * The secret lives in the Android Keystore behind a key that requires a
 * biometric for every use (see SakhiBiometric.java). It is never in
 * localStorage, never on the server, and this module never sees it in the
 * clear except for the moment it is handed to `connect.unlock`.
 *
 * Only the packaged app has this. In a plain browser there is no plugin, and
 * `available()` says so; the UI then offers PIN and password only.
 */

import type { UnlockMethod } from '../connect/api';

interface CapacitorBridge {
  isNativePlatform?: () => boolean;
  PluginHeaders?: { name: string }[];
  nativePromise?: <T>(plugin: string, method: string, options?: Record<string, unknown>) => Promise<T>;
}

const PLUGIN = 'SakhiBiometric';

function bridge(): CapacitorBridge | null {
  const cap = (window as unknown as { Capacitor?: CapacitorBridge }).Capacitor;
  if (!cap?.isNativePlatform?.() || typeof cap.nativePromise !== 'function') return null;
  if (cap.PluginHeaders && !cap.PluginHeaders.some((h) => h.name === PLUGIN)) return null;
  return cap;
}

function call<T>(method: string, options: Record<string, unknown> = {}): Promise<T> {
  const cap = bridge();
  if (!cap) return Promise.reject(new Error('Fingerprint unlock needs the Sakhi app.'));
  return cap.nativePromise!<T>(PLUGIN, method, options);
}

export interface StoredCredential { method: UnlockMethod; secret: string }

/** One saved credential per desktop, so two paired computers do not share a PIN. */
const keyFor = (desktopId: string) => `unlock:${desktopId}`;

export const biometric = {
  /** Is there a strong biometric (fingerprint/face) the user can use right now? */
  async available(): Promise<{ available: boolean; reason?: string }> {
    if (!bridge()) return { available: false, reason: 'Face and fingerprint unlock are only in the Sakhi app.' };
    try {
      return await call<{ available: boolean; reason?: string }>('available');
    } catch (e) {
      return { available: false, reason: (e as Error).message };
    }
  },

  /** Is a PIN/password saved for this desktop? Does not prompt. */
  async has(desktopId: string): Promise<boolean> {
    try {
      const r = await call<{ present: boolean }>('has', { key: keyFor(desktopId) });
      return Boolean(r.present);
    } catch {
      return false;
    }
  },

  /** Prompts for the fingerprint, then stores the credential behind it. */
  async save(desktopId: string, cred: StoredCredential): Promise<void> {
    await call('store', {
      key: keyFor(desktopId),
      value: JSON.stringify(cred),
      title: 'Save for face / fingerprint unlock',
      subtitle: `Your ${cred.method === 'pin' ? 'PIN' : 'password'} stays on this phone, behind your face or fingerprint.`,
    });
  },

  /** Prompts for the fingerprint, then releases the credential. */
  async load(desktopId: string, desktopName: string): Promise<StoredCredential | null> {
    const r = await call<{ value: string | null }>('load', {
      key: keyFor(desktopId),
      title: `Unlock ${desktopName}`,
      subtitle: 'Confirm it’s you to sign in on your computer.',
    });
    if (!r.value) return null;
    try {
      const parsed = JSON.parse(r.value) as Partial<StoredCredential>;
      if ((parsed.method === 'pin' || parsed.method === 'password') && typeof parsed.secret === 'string') {
        return { method: parsed.method, secret: parsed.secret };
      }
    } catch { /* corrupt — treat as absent */ }
    return null;
  },

  async forget(desktopId: string): Promise<void> {
    try { await call('clear', { key: keyFor(desktopId) }); } catch { /* nothing to forget */ }
  },
};
