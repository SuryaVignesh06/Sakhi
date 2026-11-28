import { useEffect, useState } from 'react';
import { Lock, Users } from 'lucide-react';
import { askPin } from './PinPrompt';
import { trustApi, type TrustStatus } from './trustApi';
import './security.css';

/**
 * The always-visible sign that Sakhi is not in its ordinary state: someone
 * else may be talking to it, or it is locked. One pill at the top of the
 * window, with the way out on it — end the guest session in one click (taking
 * access away needs no PIN), unlock with the PIN.
 */
export function TrustBanner({ status, refresh }: { status: TrustStatus | null; refresh: () => void }) {
  const [, tick] = useState(0);
  const guest = status?.guest ?? null;
  const locked = status?.locked ?? false;

  useEffect(() => {
    if (!guest) return;
    const t = setInterval(() => tick((n) => n + 1), 15_000);
    return () => clearInterval(t);
  }, [guest]);

  if (!guest && !locked) return null;
  const minutes = guest ? Math.max(1, Math.round((guest.expiresAt - Date.now()) / 60_000)) : 0;

  return (
    <div className="sec-banner" role="status">
      {locked ? (
        <>
          <Lock size={13} /> <b>Sakhi is locked</b>
          <span>Enter your PIN to chat</span>
          <button type="button" onClick={async () => {
            const proof = await askPin({ purpose: 'unlock', title: 'Unlock Sakhi', detail: 'Sakhi locks after five idle minutes. Enter your PIN to chat again.', confirmLabel: 'Unlock' });
            if (proof) await trustApi.unlock(proof).catch(() => {});
            refresh();
          }}>Unlock</button>
        </>
      ) : (
        <>
          <Users size={13} /> <b>Guest Voice Mode</b>
          <span>{minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`} left</span>
          <button type="button" onClick={async () => { await trustApi.endGuest().catch(() => {}); refresh(); }}>End now</button>
        </>
      )}
    </div>
  );
}
