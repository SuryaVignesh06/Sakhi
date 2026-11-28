import { useEffect, useRef, useState } from 'react';
import { Check, ChevronsUpDown } from 'lucide-react';
import type { AgentName } from '../events';
import { ROSTER } from '../agentRoster';
import { colorOf, useAgentColors } from '../agentColors';
import { AgentOrb } from './ui/AgentOrb';
import './AgentPicker.css';

/**
 * Which agent took the work — shown the way ElevenLabs' VoicePicker shows a
 * chosen voice.
 *
 * When the turn is handed out, the picker opens with the whole roster, each
 * agent in its orb with what it is for. The highlight glides to the one Sakhi
 * picked, the check lands, and the card folds into the picker's trigger: that
 * agent's orb and name. A hand-off to a second agent slides the trigger to it
 * and keeps the earlier one as a trail. The trigger opens the roster again to
 * see who was chosen. Nothing here is chosen by the UI — the agent is the one
 * the backend's `agent.selected` named.
 */

const ROW = 50;
const T_GLIDE = 280, T_CHECK = 760, T_FOLD = 1350;
type Phase = 'open' | 'checked' | 'folded';

const roster = ROSTER.filter((r) => r.name !== 'voice');
const titleOf = (a: AgentName) => {
  const r = roster.find((x) => x.name === a);
  return r ? (r.name === 'planner' ? 'General' : r.title) : String(a).replace(/^custom-/, '').replace(/-/g, ' ');
};

export function AgentPicker({ trail, live }: { trail: AgentName[]; live: boolean }) {
  const overrides = useAgentColors();
  const current = trail[trail.length - 1];
  const index = Math.max(0, roster.findIndex((r) => r.name === current));
  const known = roster.some((r) => r.name === current);
  const [phase, setPhase] = useState<Phase>(live && known && trail.length === 1 ? 'open' : 'folded');
  const [glide, setGlide] = useState(live ? 0 : index);
  const [browse, setBrowse] = useState(false);
  const timers = useRef<number[]>([]);

  useEffect(() => {
    if (!(live && known && trail.length === 1)) { setPhase('folded'); setGlide(index); return; }
    setPhase('open'); setGlide(0);
    timers.current.forEach(clearTimeout);
    timers.current = [
      window.setTimeout(() => setGlide(index), T_GLIDE),
      window.setTimeout(() => setPhase('checked'), T_CHECK),
      window.setTimeout(() => setPhase('folded'), T_FOLD),
    ];
    return () => timers.current.forEach(clearTimeout);
  }, [current, live, known, index, trail.length]);

  const colors = (name: string) => colorOf(name, overrides) as [string, string];
  const showList = (phase !== 'folded' || browse) && known;
  /* Live WebGL orbs only while the picker is animating; still ones otherwise. */
  const animating = live && phase !== 'folded';

  return (
    <div className={`ap ${showList ? 'is-open' : ''}`}>
      <button type="button" className="ap-trigger" onClick={() => setBrowse((b) => !b)} aria-expanded={showList}
        aria-label={`${titleOf(current)} agent — show all agents`}>
        {trail.length > 1 ? (
          <span className="ap-trail">{trail.slice(0, -1).map((a, i) => <span key={`${a}-${i}`}>{titleOf(a)}</span>)}</span>
        ) : null}
        <AgentOrb size={26} colors={colors(current)} agentState={live ? 'thinking' : null} still={!live || phase !== 'folded'} key={current} />
        <span className="ap-name">{titleOf(current)} agent</span>
        <ChevronsUpDown size={14} className="ap-chev" aria-hidden="true" />
      </button>
      <div className="ap-card" aria-hidden={!showList}>
        <div className="ap-card-in">
          <div className="ap-list" role="listbox" aria-label="Agents" style={{ ['--ap-row' as string]: `${ROW}px` }}>
            <span className="ap-highlight" style={{ transform: `translateY(${glide * ROW}px)` }} />
            {roster.map((r, i) => {
              const chosen = r.name === current;
              return (
                <div key={r.name} role="option" aria-selected={chosen} className={`ap-row ${chosen && phase !== 'open' ? 'is-chosen' : ''}`}>
                  <AgentOrb size={30} colors={colors(r.name)} agentState={chosen && i === glide ? 'talking' : null} still={!animating} />
                  <span className="ap-row-text">
                    <span className="ap-row-name">{titleOf(r.name)} agent</span>
                    <span className="ap-row-meta">{r.meta.map((m) => <i key={m}>{m}</i>)}</span>
                  </span>
                  <Check size={15} className={`ap-check ${chosen && (phase !== 'open' || browse) ? 'is-on' : ''}`} />
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
