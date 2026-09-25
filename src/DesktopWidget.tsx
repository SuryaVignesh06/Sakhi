import { useEffect, useRef, useState, type FormEvent, type PointerEvent } from 'react';
import { ArrowUp, X } from 'lucide-react';
import { Orb, type AgentState } from './components/ui/orb';
import './DesktopWidget.css';

/**
 * Sakhi on the desktop — the floating presence, like a desktop pet.
 *
 * Rendered into the frameless, transparent, always-on-top window the main
 * process creates. Two things, bottom-right by default:
 *
 *   ┌──────────────────────────────┐
 *   │ live transcript, as you talk │   rounded card, only while there are words
 *   └──────────────────────────────┘
 *   ( ◉  Ask Sakhi…             ✕ )    the agent's orb, a chat box, close
 *
 * Drag it by the orb to put it anywhere; the main process remembers where.
 * Tap the orb to bring the app forward. Everything it shows arrives over IPC
 * from the main window, which owns the conversation — typing here sends the
 * message there.
 */

export type WidgetCallState =
  | 'idle' | 'listening' | 'processing' | 'thinking' | 'planning'
  | 'executing' | 'waiting_permission' | 'speaking' | 'interrupted' | 'error';

export interface WidgetState {
  state: WidgetCallState;
  level: number;
  /** What is being said right now, re-transcribed as it grows. */
  partial: string;
  /** The last thing the user finished saying. */
  you: string;
  /** Sakhi's reply, as it streams. */
  sakhi: string;
  /** The specialist working on it, when one is. */
  agent?: string;
  isDark: boolean;
}

const EMPTY: WidgetState = {
  state: 'idle', level: 0, partial: '', you: '', sakhi: '', isDark: true,
};

const LABEL: Record<WidgetCallState, string> = {
  idle: 'Listening for “Sakhi”',
  listening: 'Listening',
  processing: 'Getting that down',
  thinking: 'Thinking',
  planning: 'Working out how',
  executing: 'Doing it',
  waiting_permission: 'Needs your OK',
  speaking: 'Speaking',
  interrupted: 'Go ahead',
  error: 'Something went wrong',
};

/** The orb's mood, from the call state. */
function orbState(s: WidgetCallState): AgentState {
  if (s === 'listening' || s === 'interrupted') return 'listening';
  if (s === 'speaking') return 'talking';
  if (s === 'processing' || s === 'thinking' || s === 'planning' || s === 'executing') return 'thinking';
  return null;
}

const AGENT_TITLE: Record<string, string> = {
  browser: 'Browser agent', desktop: 'Desktop agent', research: 'Research agent',
  coding: 'Coding agent', memory: 'Memory agent', automation: 'Automation agent',
};

export default function DesktopWidget() {
  const [s, setS] = useState<WidgetState>(EMPTY);
  const [draft, setDraft] = useState('');
  const api = (window as any).sakhi;

  useEffect(() => {
    if (!api?.onWidgetState) return;
    return api.onWidgetState((next: Partial<WidgetState>) => setS((cur) => ({ ...cur, ...next })));
  }, [api]);

  /* The window is click-through except over the card and the bar, so the
     transparent part around them never eats a click meant for the app
     underneath. */
  const interactive = (on: boolean) => api?.setWidgetInteractive?.(on);

  /* Drag by the orb. Pointer deltas in SCREEN coordinates, because the window
     moves under the pointer and client coordinates would chase themselves. */
  const drag = useRef<{ x: number; y: number; moved: number } | null>(null);
  const onGripDown = (e: PointerEvent<HTMLButtonElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.screenX, y: e.screenY, moved: 0 };
  };
  const onGripMove = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.screenX - d.x;
    const dy = e.screenY - d.y;
    if (!dx && !dy) return;
    d.x = e.screenX;
    d.y = e.screenY;
    d.moved += Math.abs(dx) + Math.abs(dy);
    api?.dragWidget?.(dx, dy);
  };
  const onGripUp = () => {
    const d = drag.current;
    drag.current = null;
    /* A press that barely moved is a tap: bring the app forward. */
    if (d && d.moved < 4) api?.restore?.();
  };

  const send = (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    api?.widgetChat?.(text);
    setDraft('');
  };

  /* Newest words at the bottom of the card, always in view. */
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (cardRef.current) cardRef.current.scrollTop = cardRef.current.scrollHeight;
  }, [s.partial, s.you, s.sakhi]);

  const live = s.partial.trim();
  const said = live || s.you.trim();
  const reply = s.sakhi.trim();
  const showCard = Boolean(said || reply);
  const agent = s.agent ? AGENT_TITLE[s.agent] : undefined;

  return (
    <div className={`dw-root ${s.isDark ? 'dw-dark' : 'dw-light'}`}>
      <div
        ref={cardRef}
        className={`dw-card ${showCard ? 'is-shown' : ''}`}
        onMouseEnter={() => interactive(true)}
        onMouseLeave={() => interactive(false)}
        aria-live="polite"
      >
        {said && (
          <p className={`dw-you ${live ? 'is-live' : ''}`}>
            {said}
            {live && <span className="dw-caret" aria-hidden="true" />}
          </p>
        )}
        {reply && !live && <p className="dw-sakhi">{reply}</p>}
      </div>

      <div
        className="dw-bar"
        onMouseEnter={() => interactive(true)}
        onMouseLeave={() => interactive(false)}
      >
        <button
          type="button"
          className="dw-grip"
          onPointerDown={onGripDown}
          onPointerMove={onGripMove}
          onPointerUp={onGripUp}
          onPointerCancel={() => { drag.current = null; }}
          title="Drag to move · tap to open Sakhi"
          aria-label="Move Sakhi, or tap to open the app"
        >
          <Orb agentState={orbState(s.state)} className="dw-orb-canvas" />
        </button>

        <form className="dw-form" onSubmit={send}>
          <span className="dw-status">
            {agent ? `${agent} · ` : ''}{LABEL[s.state] ?? 'Ready'}
          </span>
          <input
            className="dw-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Ask Sakhi…"
            aria-label="Message Sakhi"
          />
        </form>

        {draft.trim() ? (
          <button type="button" className="dw-icon dw-send" onClick={send} aria-label="Send">
            <ArrowUp size={16} strokeWidth={2.2} />
          </button>
        ) : (
          <button type="button" className="dw-icon" onClick={() => api?.dismissWidget?.()} aria-label="Close">
            <X size={15} strokeWidth={2} />
          </button>
        )}
      </div>
    </div>
  );
}
