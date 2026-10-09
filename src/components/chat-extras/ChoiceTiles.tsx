import { useState } from 'react';
import { Bot, Folder } from 'lucide-react';
import type { ClarifyChoice } from '../../events';
import { API_BASE } from '../../api';
import './ChoiceTiles.css';

/**
 * The answers to a question Sakhi asked, side by side.
 *
 * Browser profiles are faces — the account picture the browser itself shows,
 * or the initials when there is none — with the name in small, faded text
 * underneath and a number, so "the third one" said out loud and the third
 * face on screen are plainly the same thing. Any other answers are numbered
 * pills in a row. Used by the chat's question card and by the island.
 */

const isProfile = (c: ClarifyChoice) => c.kind === 'profile' || /^(chrome|edge|brave):/.test(c.id) || c.id === 'sakhi';
/** Whether these answers show as faces (browser profiles) rather than pills. */
export const showsFaces = (choices: ClarifyChoice[]) => choices.some(isProfile);

/** A stable, pleasant colour per name, so a profile keeps its colour. */
function gradient(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = h % 360;
  return `linear-gradient(135deg, hsl(${hue} 72% 58%), hsl(${(hue + 40) % 360} 70% 46%))`;
}

function initials(label: string): string {
  const words = label.replace(/\(.*?\)/g, '').trim().split(/[\s@._-]+/).filter(Boolean);
  return ((words[0]?.[0] ?? '?') + (words[1]?.[0] ?? '')).toUpperCase();
}

const abs = (url: string) => (url.startsWith('/api/') ? `${API_BASE}${url}` : url);

function Face({ c, n, onChoose, disabled }: { c: ClarifyChoice; n: number; onChoose?: (label: string) => void; disabled?: boolean }) {
  const [broken, setBroken] = useState(false);
  const last = c.badge === 'Last used';
  return (
    <button
      type="button"
      className={`ct-face ${last ? 'is-last' : ''}`}
      disabled={disabled}
      onClick={() => onChoose?.(c.label)}
      title={c.detail ? `${c.label} — ${c.detail}` : c.label}
    >
      <span className="ct-pic">
        {c.id === 'sakhi' ? (
          <span className="ct-initials ct-sakhi"><Bot size={18} /></span>
        ) : c.image && !broken ? (
          <img src={abs(c.image)} alt="" draggable={false} onError={() => setBroken(true)} />
        ) : (
          <span className="ct-initials" style={{ background: gradient(c.detail || c.label) }}>{initials(c.label)}</span>
        )}
        <span className="ct-num" aria-hidden="true">{n}</span>
      </span>
      <span className="ct-name">{c.label.replace(/\s*\(.*\)$/, '')}</span>
    </button>
  );
}

export function ChoiceTiles({
  choices, onChoose, disabled = false, compact = false,
}: {
  choices: ClarifyChoice[];
  onChoose?: (label: string) => void;
  disabled?: boolean;
  /** Smaller faces, for the island. */
  compact?: boolean;
}) {
  if (showsFaces(choices)) {
    return (
      <div className={`ct-faces ${compact ? 'is-compact' : ''}`} role="list">
        {choices.map((c, i) => <Face key={c.id} c={c} n={i + 1} onChoose={onChoose} disabled={disabled} />)}
      </div>
    );
  }
  return (
    <div className={`ct-pills ${compact ? 'is-compact' : ''}`} role="list">
      {choices.map((c, i) => (
        <button
          key={c.id}
          type="button"
          className="ct-pill"
          disabled={disabled}
          onClick={() => onChoose?.(c.label)}
          title={c.detail ? `${c.label} — ${c.detail}` : c.label}
        >
          {c.kind === 'folder' ? <Folder size={14} className="ct-pill-icon" /> : <span className="ct-pill-num">{i + 1}</span>}
          <span className="ct-pill-label">{c.label}</span>
        </button>
      ))}
    </div>
  );
}

export default ChoiceTiles;
