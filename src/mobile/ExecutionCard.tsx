import React, { useState } from 'react';
import { Check, X, AlertCircle } from 'lucide-react';
import { connect, type RemoteAction } from '../connect/api';
import { approveAsOwner } from './ownerApproval';

/**
 * What the desktop is doing, right now.
 *
 * Every line on this card is a step the executor actually reported. There is
 * no fake progress: a bar that fills on a timer while nothing happens is worse
 * than no bar at all, because it tells the user the machine is fine at exactly
 * the moment it has stopped.
 */

const TERMINAL = new Set(['completed', 'failed', 'cancelled']);

export function ExecutionCard({ action, onDismiss }: { action: RemoteAction; onDismiss?: (id: string) => void }) {
  const done = TERMINAL.has(action.state);
  const failed = action.state === 'failed';
  const cancelled = action.state === 'cancelled';
  const asking = action.state === 'waiting_for_permission';
  /* The executor stopped on a question — which Chrome profile, say — and the
     answer must be one of the choices it offered. */
  const question = action.state === 'waiting_for_input' ? action.prompt : null;

  const image = typeof action.result?.image === 'string' ? (action.result.image as string) : null;
  /* Why a yes was not taken: this phone may not approve, or the PIN was not entered. */
  const [note, setNote] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const approve = async () => {
    setApproving(true); setNote(null);
    const r = await approveAsOwner(action);
    if (!r.ok) setNote(r.message);
    setApproving(false);
  };

  return (
    <div className={`mb-exec ${done ? 'is-done' : ''} ${failed ? 'is-failed' : ''}`}>
      <div className="mb-exec-head">
        <span className="mb-exec-label">
          {asking ? 'Needs the owner\u2019s go-ahead' : question ? 'Quick question'
            : done ? (failed ? 'That did not work' : cancelled ? 'Cancelled' : 'Done')
            : 'Sakhi is working'}
        </span>
        {done && onDismiss ? (
          <button type="button" className="mb-exec-x" onClick={() => onDismiss(action.id)} aria-label="Dismiss">
            <X size={14} strokeWidth={1.5} />
          </button>
        ) : null}
      </div>

      {/* A failure's status text is "That did not work" — the label above
          already says so; name what was being tried instead. */}
      <p className="mb-exec-title">{failed ? action.title : action.statusText ?? action.title}</p>

      {!done && !asking && !question ? <div className="mb-exec-bar" aria-hidden="true"><span /></div> : null}

      {question ? (
        <div className="mb-exec-choices" role="group" aria-label={question.question}>
          {question.choices.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`mb-exec-choice ${c.id === 'sakhi' ? 'is-muted' : ''}`}
              onClick={() => connect.answerAction(action.id, c.id)}
            >
              <span className="mb-exec-choice-label">{c.label}</span>
              {c.detail ? <span className="mb-exec-choice-detail">{c.detail}</span> : null}
            </button>
          ))}
        </div>
      ) : null}

      {action.steps.length ? (
        <ul className="mb-exec-steps">
          {action.steps.slice(-5).map((s, i, arr) => (
            <li key={`${s.at}-${i}`} className={i === arr.length - 1 && !done ? 'is-current' : ''}>
              <span className="mb-exec-dot" aria-hidden="true" />
              {s.text}
            </li>
          ))}
        </ul>
      ) : null}

      {image ? <img className="mb-exec-shot" src={image} alt="Screenshot of the desktop" /> : null}

      {failed && action.error ? (
        <p className="mb-exec-error"><AlertCircle size={13} strokeWidth={1.5} /> {action.error}</p>
      ) : null}
      {asking && note ? (
        <p className="mb-exec-error" role="alert"><AlertCircle size={13} strokeWidth={1.5} /> {note}</p>
      ) : null}

      <div className="mb-exec-foot">
        <span className="mb-exec-src">
          <span className={`mb-exec-pip ${done && !failed ? 'is-ok' : ''}`} aria-hidden="true" />
          Desktop · {done ? (failed ? 'failed' : cancelled ? 'stopped' : 'complete') : 'active'}
        </span>

        {asking ? (
          <span className="mb-exec-actions">
            <button type="button" className="mb-exec-btn" onClick={() => connect.confirmAction(action.id, false)}>
              No
            </button>
            <button
              type="button"
              className="mb-exec-btn mb-exec-btn--primary"
              disabled={approving}
              onClick={() => void approve()}
            >
              <Check size={13} strokeWidth={2} /> Approve
            </button>
          </span>
        ) : !done ? (
          <button type="button" className="mb-exec-btn" onClick={() => connect.cancelAction(action.id)}>
            Stop
          </button>
        ) : null}
      </div>
    </div>
  );
}

export default ExecutionCard;
