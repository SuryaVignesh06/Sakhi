import React, { memo, useEffect, useRef, useState } from 'react';
import { ArrowUp, HelpCircle, X } from 'lucide-react';
import type { ClarifyChoice } from '../../events';
import './extras.css';
import { ChoiceTiles } from './ChoiceTiles';

/**
 * A question back, as a card of one-tap answers in liquid glass style.
 *
 * Placed directly above the chat bar spanning its full width, with the
 * options side by side (faces for browser profiles). Press 1–9 to pick, say
 * "the third one", or type a different answer in the input below.
 */

export const QuestionCard = memo(function QuestionCard({
  question, choices, onChoose, onDismiss, docked = true,
}: {
  question?: string;
  choices: ClarifyChoice[];
  /** Absent once the question has been answered or superseded. */
  onChoose?: (label: string) => void;
  onDismiss?: () => void;
  docked?: boolean;
}) {
  const [other, setOther] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const open = Boolean(onChoose);

  /* 1–9 picks an option while the card is the open question — but never
     while the user is typing somewhere, where a digit is just a digit. */
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      const n = Number(e.key);
      if (Number.isInteger(n) && n >= 1 && n <= Math.min(9, choices.length)) {
        e.preventDefault();
        onChoose?.(choices[n - 1].label);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, choices, onChoose]);

  const sendOther = () => {
    const v = other.trim();
    if (!v || !onChoose) return;
    setOther('');
    onChoose(v);
  };

  return (
    <div
      ref={rootRef}
      className={`qc ${docked ? 'qc-docked' : ''} sk-glass ${open ? '' : 'is-closed'}`}
      role="group"
      aria-label={question ?? 'Choose an answer'}
    >
      {question && (
        <div className="qc-head">
          <div className="qc-head-left">
            <span className="qc-head-icon" aria-hidden><HelpCircle size={14} /></span>
            <div>
              <p className="qc-question">{question}</p>
              {open && <div className="qc-sub">Tap one, press its number, or say “the first one”</div>}
            </div>
          </div>
          {onDismiss && (
            <button
              type="button"
              className="qc-dismiss-btn"
              onClick={onDismiss}
              aria-label="Dismiss question"
              title="Dismiss"
            >
              <X size={15} />
            </button>
          )}
        </div>
      )}

      {/* Side by side: faces for profiles, numbered pills for anything else. */}
      <ChoiceTiles choices={choices} onChoose={onChoose} disabled={!open} />

      {open && (
        <div className="qc-other">
          <input
            value={other}
            onChange={(e) => setOther(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); sendOther(); }
            }}
            placeholder="Something else… type or say it"
            aria-label="Type a different answer"
          />
          <button type="button" className="qc-send" onClick={sendOther} disabled={!other.trim()} aria-label="Send answer">
            <ArrowUp size={15} />
          </button>
        </div>
      )}
    </div>
  );
});
