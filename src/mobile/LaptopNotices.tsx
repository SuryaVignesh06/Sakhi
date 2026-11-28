import { useCallback, useEffect, useState } from 'react';
import { Lock, ShieldQuestion } from 'lucide-react';
import { connect } from '../connect/api';
import { askPin } from '../security/PinPrompt';
import { approveAsOwner } from './ownerApproval';

/**
 * Two things the laptop needs the person holding the phone to know, on
 * whichever tab they are: something is waiting for a yes, and Sakhi is locked.
 *
 * Neither is a switch that turns a check off. Saying yes from here takes the
 * owner's PIN — typed into Sakhi's own dialog, checked on the laptop — and
 * only on a phone the laptop has allowed to manage security. On any other
 * phone the card says where the answer has to be given instead of offering a
 * button that cannot work.
 */

const verify = (pin: string, purpose: string) => connect.security.verify(pin, purpose);
const ENABLE = 'To do it from this phone, turn on “Security controls” for it on the laptop (Phone Connection → Manage).';

export interface WaitingApproval {
  id: string;
  title: string;
  message: string;
  canApprove: boolean;
  /** Set when what is waiting is a queued action rather than an approval card. */
  actionId?: string;
}

export function ApprovalNotice({ approval, onDone }: { approval: WaitingApproval; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const answer = async (granted: boolean) => {
    setBusy(true); setNote(null);
    try {
      if (approval.actionId) {
        if (!granted) await connect.confirmAction(approval.actionId, false);
        else {
          const r = await approveAsOwner({ id: approval.actionId, title: approval.message });
          if (!r.ok) { setNote(r.message); return; }
        }
      } else if (!granted) {
        await connect.security.answerApproval(approval.id, false);
      } else {
        const proof = await askPin({
          purpose: `approval:${approval.id}`, title: 'Approve as the owner', confirmLabel: 'Approve',
          detail: 'This approves this one action, once.', quote: approval.message, verify,
        });
        if (!proof) return;
        await connect.security.answerApproval(approval.id, true, proof);
      }
      onDone();
    } catch (e) { setNote((e as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <div className="mb-access" role="alert">
      <span className="mb-access-icon" aria-hidden="true"><ShieldQuestion size={17} /></span>
      <div className="mb-access-body">
        <b>{approval.title}</b>
        <p>{approval.message}</p>
        <small>{approval.canApprove ? 'Approving asks for your Sakhi PIN. Nothing runs until you answer.' : `Answer it at the laptop. ${ENABLE}`}</small>
        {note ? <p className="mb-access-note">{note}</p> : null}
        <div className="mb-access-actions">
          {approval.canApprove ? (
            <>
              <button type="button" className="is-yes" disabled={busy} onClick={() => void answer(true)}>Approve</button>
              <button type="button" disabled={busy} onClick={() => void answer(false)}>Deny</button>
            </>
          ) : (
            <button type="button" onClick={onDone}>OK</button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Sakhi's own lock on the laptop. While it is on, the laptop refuses every
 * request from every phone — so it is said once, here, with the way to open
 * it, instead of each screen failing for a reason it does not give.
 * Locking the laptop and putting it to sleep still work: see the Laptop tab.
 */
export function SakhiLockNotice({ enabled }: { enabled: boolean }) {
  const [state, setState] = useState<{ locked: boolean; canUnlock: boolean } | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (document.visibilityState !== 'visible') return;
    try {
      const s = await connect.lockState();
      setState((prev) => { if (prev?.locked !== s.locked) setHidden(false); return s; });
    } catch { /* the laptop is away, or older than this card; the last answer stands */ }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void load();
    const t = setInterval(() => void load(), 8000);
    const now = () => void load();
    document.addEventListener('visibilitychange', now);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', now); };
  }, [enabled, load]);

  const unlock = async () => {
    setBusy(true); setNote(null);
    try {
      const proof = await askPin({ purpose: 'unlock', title: 'Unlock Sakhi', detail: 'Sakhi on your laptop will take requests again.', confirmLabel: 'Unlock', verify });
      if (!proof) return;
      await connect.security.unlock(proof);
      await load();
    } catch (e) { setNote((e as Error).message); }
    finally { setBusy(false); }
  };

  if (!enabled || !state?.locked || hidden) return null;

  return (
    <div className="mb-access" role="status">
      <span className="mb-access-icon" aria-hidden="true"><Lock size={16} /></span>
      <div className="mb-access-body">
        <b>Sakhi is locked on your laptop</b>
        <p>It will not take requests from this phone until it is unlocked. Lock and Sleep still work from the Laptop tab.</p>
        <small>{state.canUnlock ? 'Unlock it here with your Sakhi PIN.' : `Unlock it at the laptop with your PIN. ${ENABLE}`}</small>
        {note ? <p className="mb-access-note">{note}</p> : null}
        <div className="mb-access-actions">
          {state.canUnlock ? <button type="button" className="is-yes" disabled={busy} onClick={() => void unlock()}>Unlock with PIN</button> : null}
          <button type="button" onClick={() => setHidden(true)}>Hide</button>
        </div>
      </div>
    </div>
  );
}
