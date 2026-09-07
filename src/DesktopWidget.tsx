import { useEffect, useState, useRef } from 'react';
import VoiceOrb from './components/VoiceOrb';
import './DesktopWidget.css';

/**
 * The floating desktop presence.
 *
 * Rendered into the frameless, transparent, always-on-top window created by
 * the main process. It is deliberately only two things: the orb, and a strip
 * showing the last thing said on each side — so it can sit over a browser or
 * any other app without covering the work.
 *
 * State arrives over IPC from the main window, which owns the actual call.
 */

/**
 * Mirrors the call states in useVoiceCall.
 *
 * It used to list only five, so the states added when the call became a real
 * machine — processing, planning, executing — fell through to "Ready" and the
 * widget sat there claiming to be idle while a tool was running.
 */
export type WidgetCallState =
  | 'idle' | 'listening' | 'processing' | 'thinking' | 'planning'
  | 'executing' | 'waiting_permission' | 'speaking' | 'interrupted' | 'error';

export interface WidgetState {
  state: WidgetCallState;
  level: number;
  you: string;
  sakhi: string;
  isDark: boolean;
}

const EMPTY: WidgetState = {
  state: 'idle', level: 0, you: '', sakhi: '', isDark: true,
};

export default function DesktopWidget() {
  const [s, setS] = useState<WidgetState>(EMPTY);

  useEffect(() => {
    const api = (window as any).sakhi;
    if (!api?.onWidgetState) return;
    return api.onWidgetState((next: Partial<WidgetState>) =>
      setS((cur) => ({ ...cur, ...next }))
    );
  }, []);

  const LABEL: Record<WidgetCallState, string> = {
    idle: 'Ready',
    listening: 'Listening',
    processing: 'Getting that down',
    thinking: 'Working',
    planning: 'Working out how',
    executing: 'Doing it',
    waiting_permission: 'Needs you',
    speaking: 'Speaking',
    interrupted: 'Go ahead',
    error: 'Problem',
  };
  const label = LABEL[s.state] ?? 'Ready';

  /**
   * The transcript only exists while there is a conversation happening.
   *
   * Idle, this is just the orb sitting on the desktop — a strip repeating the
   * last exchange indefinitely is clutter over whatever the user is actually
   * working in.
   */
  const talking = s.state !== 'idle' && s.state !== 'error';
  const showStrip = talking && Boolean(s.you || s.sakhi);

  /* Idle fades the whole widget back rather than hiding it, so it stays
     glanceable without competing with the app underneath. */
  const dimmed = s.state === 'idle' || s.state === 'error';

  const youRef = useRef<HTMLDivElement>(null);
  const sakhiRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (youRef.current) youRef.current.scrollTop = youRef.current.scrollHeight;
  }, [s.you]);

  useEffect(() => {
    if (sakhiRef.current) sakhiRef.current.scrollTop = sakhiRef.current.scrollHeight;
  }, [s.sakhi]);

  return (
    <div
      className={[
        'dw-root',
        s.isDark ? 'dw-dark' : 'dw-light',
        dimmed ? 'is-dim' : 'is-awake',
      ].join(' ')}
    >
      {/* The orb is the drag handle — there is no title bar to grab — and now
          also the way back. It had no handler at all before, so clicking the
          one thing on screen did nothing and the widget read as broken. */}
      <button
        type="button"
        className="dw-orb"
        onClick={() => (window as any).sakhi?.restore?.()}
        title="Bring Sakhi back to the front"
        aria-label="Bring Sakhi back to the front"
      >
        <VoiceOrb level={s.level} isDark={s.isDark} />
      </button>

      <div className={`dw-strip ${showStrip ? 'is-shown' : ''}`}>
        <span className={`dw-state dw-state--${s.state}`}>{label}</span>
        {s.you && <div ref={youRef} className="dw-line dw-line--you"><b>You</b> {s.you.split('\n').map((line, i) => <div key={i}>{line}</div>)}</div>}
        {s.sakhi && <div ref={sakhiRef} className="dw-line dw-line--sakhi"><b>Sakhi</b> {s.sakhi.split('\n').map((line, i) => <div key={i}>{line}</div>)}</div>}
      </div>
    </div>
  );
}
