import React, { memo, useEffect, useRef, useState } from 'react';
import { ArrowRight, ArrowUp, Bot, Folder, HelpCircle } from 'lucide-react';
import type { ClarifyChoice } from '../../events';
import './extras.css';

/**
 * A question back, as a card of one-tap answers.
 *
 * Modelled on how Claude asks: the question at the top, each answer a full
 * row with its number (press 1–9 to pick), and a free-text row at the bottom
 * for anything the options missed. Browser profiles get an avatar and the
 * signed-in email instead of a number, because that is how people recognise
 * their own profiles.
 *
 * The label of the chosen option IS the reply that gets sent, exactly as the
 * old chips did, so the backend's answer matching is unchanged.
 */

/** A stable, pleasant colour per name, so a profile keeps its avatar colour. */
function avatarGradient(name: string): string {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const hue = h % 360;
  return `linear-gradient(135deg, hsl(${hue} 72% 58%), hsl(${(hue + 40) % 360} 70% 46%))`;
}

function initials(label: string): string {
  const words = label.replace(/\(.*?\)/g, '').trim().split(/[\s@._-]+/).filter(Boolean);
  return ((words[0]?.[0] ?? '?') + (words[1]?.[0] ?? '')).toUpperCase();
}

export const QuestionCard = memo(function QuestionCard({
  question, choices, onChoose,
}: {
  question?: string;
  choices: ClarifyChoice[];
  /** Absent once the question has been answered or superseded. */
  onChoose?: (label: string) => void;
}) {
  const [other, setOther] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const open = Boolean(onChoose);

  const isProfile = (c: ClarifyChoice) => c.kind === 'profile' || /^(chrome|edge|brave):/.test(c.id) || c.id === 'sakhi';
  const isFolder = (c: ClarifyChoice) => c.kind === 'folder';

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
    <div ref={rootRef} className={`qc sk-glass ${open ? '' : 'is-closed'}`} role="group" aria-label={question ?? 'Choose an answer'}>
      {question && (
        <div className="qc-head">
          <span className="qc-head-icon" aria-hidden><HelpCircle size={14} /></span>
          <div>
            <p className="qc-question">{question}</p>
            {open && <div className="qc-sub">Choose an option{choices.length <= 9 ? ' or press its number' : ''}</div>}
          </div>
        </div>
      )}

      <div className="qc-options">
        {choices.map((c, i) => (
          <button
            key={c.id}
            type="button"
            className="qc-opt"
            disabled={!open}
            onClick={() => onChoose?.(c.label)}
            title={c.detail ? `${c.label} — ${c.detail}` : c.label}
          >
            {c.id === 'sakhi' ? (
              <span className="qc-avatar" style={{ background: 'linear-gradient(135deg,#3a3a44,#15151b)' }} aria-hidden><Bot size={15} /></span>
            ) : isProfile(c) ? (
              <span className="qc-avatar" style={{ background: avatarGradient(c.detail || c.label) }} aria-hidden>{initials(c.label)}</span>
            ) : isFolder(c) ? (
              <span className="qc-avatar" style={{ background: 'linear-gradient(135deg,#5ac8fa,#007aff)' }} aria-hidden><Folder size={15} /></span>
            ) : (
              <span className="qc-key" aria-hidden>{i + 1}</span>
            )}
            <span className="qc-text">
              <span className="qc-label">{c.label}</span>
              {c.detail && <span className="qc-detail">{c.detail}</span>}
            </span>
            {c.badge && <span className="qc-badge">{c.badge}</span>}
            <ArrowRight size={15} className="qc-arrow" aria-hidden />
          </button>
        ))}
      </div>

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
