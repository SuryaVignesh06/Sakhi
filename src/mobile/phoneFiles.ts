import { connect } from '../connect/api';

/**
 * Answering the laptop when it browses this phone's files.
 *
 * The laptop asks over the device stream (`files.request`); the phone reads
 * its own storage through the SakhiFiles plugin in the packaged app and posts
 * the answer back. A browser tab cannot see a phone's storage at all, so there
 * the answer is a plain "open the Sakhi app".
 *
 * The person holding the phone allows it once (stored here); until then every
 * request is answered "waiting for the phone" and a banner asks.
 */

interface CapBridge {
  isNativePlatform?: () => boolean;
  PluginHeaders?: { name: string }[];
  nativePromise?: <T>(plugin: string, method: string, options?: Record<string, unknown>) => Promise<T>;
}

const ALLOW_KEY = 'sakhi.phoneFiles.allowed';

function plugin(): CapBridge | null {
  const cap = (window as unknown as { Capacitor?: CapBridge }).Capacitor;
  if (!cap?.isNativePlatform?.() || typeof cap.nativePromise !== 'function') return null;
  if (cap.PluginHeaders && !cap.PluginHeaders.some((h) => h.name === 'SakhiFiles')) return null;
  return cap;
}

export function allowPhoneFiles() {
  try { localStorage.setItem(ALLOW_KEY, '1'); } catch { /* session only */ }
  /* Android asks for "All files access" in its own settings screen. */
  void plugin()?.nativePromise!('SakhiFiles', 'requestAccess').catch(() => {});
}

const allowed = () => { try { return localStorage.getItem(ALLOW_KEY) === '1'; } catch { return false; } };

export async function answerFilesRequest(
  payload: { requestId?: string; op?: string; path?: string } | undefined,
  askUser: () => void,
): Promise<void> {
  const requestId = payload?.requestId;
  if (!requestId) return;
  const reply = (body: { ok: boolean; data?: unknown; error?: string; code?: string }) =>
    connect.phoneFilesRespond(requestId, body).catch(() => {});

  const cap = plugin();
  if (!cap) {
    return void reply({ ok: false, code: 'no_app', error: 'This phone is using Sakhi in a browser, which cannot see its files. Open the installed Sakhi app on the phone.' });
  }
  if (!allowed()) {
    askUser();
    return void reply({ ok: false, code: 'needs_consent', error: 'Tap “Allow” on the phone, then try again.' });
  }
  try {
    const access = await cap.nativePromise!<{ granted: boolean }>('SakhiFiles', 'hasAccess');
    if (!access.granted) {
      askUser();
      return void reply({ ok: false, code: 'needs_access', error: 'Give Sakhi “All files access” on the phone (it opens when you tap Allow), then try again.' });
    }
    if (payload?.op === 'read') {
      const r = await cap.nativePromise!<{ name: string; mime: string; size: number; base64: string }>('SakhiFiles', 'read', { path: payload.path ?? '' });
      return void reply({ ok: true, data: r });
    }
    const r = await cap.nativePromise!<{ path: string; parent: string | null; entries: unknown[] }>('SakhiFiles', 'list', { path: payload?.path ?? '' });
    return void reply({ ok: true, data: r });
  } catch (e) {
    return void reply({ ok: false, error: (e as Error).message || 'The phone could not read that.' });
  }
}
