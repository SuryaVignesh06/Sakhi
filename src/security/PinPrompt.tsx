import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Lock, ShieldCheck, X } from 'lucide-react';
import { trustApi, TrustError } from './trustApi';
import '../components/chat-extras/extras.css';
import './security.css';

/**
 * The one place a PIN is typed.
 *
 * A dialog owned by the app, not a chat field: what is entered here goes to
 * the backend's verification route and nowhere else — it is never put into a
 * message, a prompt, the transcript, local storage or React state. The input
 * is uncontrolled and is cleared the moment it is submitted; what the caller
 * gets back is not the PIN but a proof, good once, for the purpose shown in
 * the dialog's own heading.
 *
 * Mounted once (`<PinHost />`). Anything that needs the owner calls
 * `askPin(...)` and awaits the proof, or null if they backed out.
 */

export interface PinRequest {
  /** What the backend will mint the proof for, e.g. `guest.start`. */
  purpose: string;
  title: string;
  /** One line on what happens next, written by the app. */
  detail?: string;
  /** Shown as a quote: the request that is waiting, if this releases one. */
  quote?: string;
  confirmLabel?: string;
  /**
   * Where the PIN is checked. The desktop's own route by default; the phone
   * passes its device-authenticated one. Either way the PIN goes to that one
   * call and comes back as a proof.
   */
  verify?: (pin: string, purpose: string) => Promise<{ proof: string }>;
}

type Waiting = PinRequest & { resolve: (proof: string | null) => void };
let present: ((w: Waiting) => void) | null = null;

/** Asks for the PIN and resolves a single-use proof for `purpose`, or null if cancelled. */
export function askPin(request: PinRequest): Promise<string | null> {
  return new Promise((resolve) => {
    if (!present) { resolve(null); return; }
    present({ ...request, resolve });
  });
}

export function PinHost() {
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [waitUntil, setWaitUntil] = useState(0);
  const [, tick] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    present = (w) => {
      /* A second request while one is open replaces it; the first is told no. */
      setWaiting((prev) => { prev?.resolve(null); return w; });
      setError(null);
    };
    return () => { present = null; };
  }, []);

  useEffect(() => { if (waiting) setTimeout(() => input.current?.focus(), 30); }, [waiting]);

  useEffect(() => {
    if (waitUntil <= Date.now()) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [waitUntil]);

  const close = useCallback((proof: string | null) => {
    if (input.current) input.current.value = '';
    waiting?.resolve(proof);
    setWaiting(null);
    setError(null);
    setBusy(false);
  }, [waiting]);

  const submit = useCallback(async () => {
    if (!waiting || busy) return;
    const pin = input.current?.value ?? '';
    if (input.current) input.current.value = '';      // gone from the page before the request is even sent
    if (!pin) return;
    setBusy(true);
    try {
      const { proof } = await (waiting.verify ?? trustApi.verify)(pin, waiting.purpose);
      close(proof);
    } catch (e) {
      const err = e as TrustError & { body?: { retryAfterMs?: number } };
      setError(err.message);
      const wait = err.retryAfterMs ?? err.body?.retryAfterMs;
      if (wait) setWaitUntil(Date.now() + wait);
      setBusy(false);
      setTimeout(() => input.current?.focus(), 30);
    }
  }, [waiting, busy, close]);

  if (!waiting) return null;
  const locked = Math.max(0, Math.ceil((waitUntil - Date.now()) / 1000));

  return createPortal(
    <div className="sec-scrim" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) close(null); }}>
      <form
        className="sec-pin sk-glass"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sec-pin-title"
        onSubmit={(e) => { e.preventDefault(); void submit(); }}
        onKeyDown={(e) => { if (e.key === 'Escape') close(null); }}
      >
        <button type="button" className="sec-pin-x" onClick={() => close(null)} aria-label="Cancel"><X size={15} /></button>
        <span className="sec-pin-badge" aria-hidden="true"><Lock size={18} /></span>
        <h3 id="sec-pin-title">{waiting.title}</h3>
        {waiting.detail && <p className="sec-pin-detail">{waiting.detail}</p>}
        {waiting.quote && <blockquote className="sec-pin-quote">“{waiting.quote}”</blockquote>}

        <input
          ref={input}
          className="sec-pin-input"
          type="password"
          inputMode="text"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={128}
          placeholder="PIN"
          aria-label="Your PIN"
          aria-describedby={error ? 'sec-pin-error' : undefined}
          disabled={busy || locked > 0}
          data-1p-ignore
          data-lpignore="true"
        />

        <div className="sec-pin-error" id="sec-pin-error" role="alert">
          {locked > 0 ? `Too many attempts. Try again in ${locked >= 120 ? `${Math.ceil(locked / 60)} min` : `${locked}s`}.` : error}
        </div>

        <div className="sec-pin-foot">
          <button type="button" className="sec-btn sec-btn--ghost" onClick={() => close(null)}>Cancel</button>
          <button type="submit" className="sec-btn sec-btn--primary" disabled={busy || locked > 0}>
            <ShieldCheck size={14} /> {busy ? 'Checking…' : waiting.confirmLabel ?? 'Verify'}
          </button>
        </div>
        <p className="sec-pin-note">Checked by Sakhi on your own computer. It is never sent to an AI model or saved in the chat.</p>
      </form>
    </div>,
    document.body
  );
}
