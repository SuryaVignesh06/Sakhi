import { db } from '../../db/client.js';
import { authenticate, onDeviceChanged } from '../../devices/registry.js';
import { setPairingIdentity } from '../../devices/pairing.js';
import { deviceBus } from '../../remote/bus.js';
import { WORKSPACE_ID } from '../../workspace/identity.js';
import { desktopIdentity, dropDeviceTunnels, startLan, type LanListener } from './lan.js';

/**
 * When the network listener runs.
 *
 * Sakhi does not listen on the network unless there is a phone to listen
 * for. The secure listener starts when the desktop opens a pairing window,
 * or at startup if a paired phone already exists (or SAKHI_ALLOW_LAN=true
 * asks for it outright). With no phones and no pairing in progress, nothing
 * of Sakhi's is reachable from another machine at all.
 */

export const CONNECT_PORT = Number(process.env.SAKHI_CONNECT_PORT ?? 3008);
const apiPort = () => Number(process.env.PORT ?? 3007);

let lan: Promise<LanListener> | null = null;

export function ensureLan(): Promise<LanListener> {
  lan ??= (async () => {
    const listener = await startLan({ port: CONNECT_PORT, targetPort: apiPort(), authenticate });
    const me = await desktopIdentity();
    setPairingIdentity({ port: listener.port, key: me.key, fingerprint: me.fingerprint });
    console.log(`  phones  encrypted channel on :${listener.port} (key ${me.fingerprint})`);
    return listener;
  })();
  lan.catch((e) => { lan = null; console.warn('[connect] the phone channel could not start:', (e as Error).message); });
  return lan;
}

/** Called once at startup. */
export async function startLanIfPaired(): Promise<void> {
  let paired = false;
  try { paired = (await db.raw.device.count({ where: { workspaceId: WORKSPACE_ID, revokedAt: null, kind: { not: 'desktop' } } })) > 0; }
  catch { /* no database: no phones to serve */ }
  if (paired || process.env.SAKHI_ALLOW_LAN === 'true') await ensureLan().catch(() => {});
}

export const lanRunning = (): boolean => lan !== null;

/* A phone that is revoked, or has a permission taken away, loses the streams
   and sockets it already holds — through the tunnel and on the device bus. It
   may reconnect, and is then judged afresh. */
onDeviceChanged((deviceId) => {
  dropDeviceTunnels(deviceId);
  deviceBus.disconnect(deviceId);
});
