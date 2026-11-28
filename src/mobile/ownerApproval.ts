import { connect, ApiError } from '../connect/api';
import { askPin } from '../security/PinPrompt';

/**
 * Saying yes, from the phone, to an action that is waiting on the computer.
 *
 * Asking for something is not authority to approve it, so the computer does
 * not take this phone's word: the yes has to be the owner's. If this phone is
 * allowed to manage security it asks for the owner's PIN — entered into
 * Sakhi's own dialog, checked on the computer, good for this one action. If
 * it is not, the answer is to approve at the computer, and that is said.
 */
export async function approveAsOwner(action: { id: string; title: string }): Promise<{ ok: true } | { ok: false; message: string; cancelled?: boolean }> {
  try {
    await connect.confirmAction(action.id, true);
    return { ok: true };
  } catch (e) {
    const body = e instanceof ApiError ? (e.body as { code?: string; needsPin?: boolean } | undefined) : undefined;
    if (body?.code !== 'OWNER_AUTH_REQUIRED' || !body.needsPin) return { ok: false, message: (e as Error).message };
  }
  const proof = await askPin({
    purpose: `action:${action.id}`, title: 'Approve as the owner', confirmLabel: 'Approve',
    detail: 'This approves this one action, once.', quote: action.title,
    verify: (pin: string, purpose: string) => connect.security.verify(pin, purpose),
  });
  if (!proof) return { ok: false, cancelled: true, message: 'Not approved. It is still waiting — approve it here with the PIN, or at the computer.' };
  try {
    await connect.confirmAction(action.id, true, proof);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}
