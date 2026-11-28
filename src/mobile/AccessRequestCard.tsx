import { useCallback, useEffect, useState } from 'react';
import { DoorOpen } from 'lucide-react';
import { connect } from '../connect/api';

/**
 * The laptop's lock screen asking this phone to open it.
 *
 * On every tab, for as long as a request is waiting: someone at the computer
 * pressed "Request access" — usually the owner, having forgotten the PIN — and
 * this is where it is answered. Declining is always one tap. Approving opens
 * Sakhi for a while without the PIN, and only when the owner switched that on
 * at the computer; when it is off, the card says where the switch is rather
 * than offering a button that cannot work.
 */

type Waiting = { requests: { id: string; reason: string; createdAt: number; expiresAt: number }[]; canApprove: boolean; minutes: number };

export default function AccessRequestCard() {
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setWaiting(await connect.accessRequests()); } catch { /* the laptop is away; the last answer stands */ }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 5000);
    const now = () => void load();
    window.addEventListener('sakhi:access-request', now);
    document.addEventListener('visibilitychange', now);
    return () => { clearInterval(t); window.removeEventListener('sakhi:access-request', now); document.removeEventListener('visibilitychange', now); };
  }, [load]);

  const answer = async (id: string, granted: boolean) => {
    setBusy(true); setNote(null);
    try {
      await connect.answerAccessRequest(id, granted);
      setNote(granted ? `Unlocked. Sakhi locks again in ${waiting?.minutes ?? 30} minutes.` : 'Declined. The laptop stays locked.');
      setTimeout(() => setNote(null), 6000);
    } catch (e) { setNote((e as Error).message); }
    finally { setBusy(false); void load(); }
  };

  const r = waiting?.requests[0];
  if (!r && !note) return null;

  return (
    <div className="mb-access" role="alert">
      <span className="mb-access-icon" aria-hidden="true"><DoorOpen size={17} /></span>
      <div className="mb-access-body">
        {r ? (
          <>
            <b>Your laptop is asking to be unlocked</b>
            <p>“{r.reason || 'No reason given'}”</p>
            <small>
              Sent from the lock screen at {new Date(r.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.
              {waiting!.canApprove
                ? ` Approving opens Sakhi for ${waiting!.minutes} minutes without the PIN.`
                : ' This phone cannot unlock it yet: on the laptop turn on Settings → Privacy & Security → “Let a paired phone open Sakhi”.'}
            </small>
            <div className="mb-access-actions">
              <button type="button" className="is-yes" disabled={busy || !waiting!.canApprove} onClick={() => void answer(r.id, true)}>Approve</button>
              <button type="button" disabled={busy} onClick={() => void answer(r.id, false)}>Decline</button>
            </div>
          </>
        ) : null}
        {note ? <p className="mb-access-note">{note}</p> : null}
      </div>
    </div>
  );
}
