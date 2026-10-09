import React, { memo, useEffect, useRef, useState } from 'react';
import { Check, ChevronsUpDown } from 'lucide-react';
import { Orb } from './ui/orb';
import type { AgentName } from '../events';
import { ROSTER as SHARED, colorsFor } from '../agentRoster';
import { colorOf, useAgentColors } from '../agentColors';
import './AgentAssign.css';

/**
 * Which specialist took the turn — shown the way ElevenLabs' VoicePicker
 * shows a chosen voice.
 *
 * On assignment a picker card opens with the roster, each agent its own orb.
 * The highlight glides to the one chosen, a check lands on it, and the card
 * folds into the picker's trigger: that agent's orb, breathing while it
 * works, and its name. A plan that hands the work on to a second specialist
 * slides the chip to the new agent and keeps the earlier ones as a trail.
 *
 * Driven only by `agent.selected` events. The generalist answering "hi" is
 * not an assignment and gets nothing.
 */

interface AgentInfo {
  name: AgentName;
  title: string;
  meta: string[];
  colors: [string, string];
}

/* The same names, colours and order as the Agents page (agentRoster.ts), so
   the chip here and the card there always agree about who did the work. */
const ROSTER: AgentInfo[] = SHARED.map((a) => ({ name: a.name, title: a.title, meta: a.meta, colors: a.colors }));
const BY_NAME = new Map(ROSTER.map((a) => [a.name, a]));

/** Sakhi's orb colours, blue into pink. */
const SAKHI_ORB: [string, string] = ['#A9D8FF', '#F3B8DA'];
const SHOW_ROSTER = false;

/* The user's own agents arrive as "custom-<slug>". They have no fixed entry in
   the roster, so their title is read back from the id and their orb colour is
   picked from it — enough for the chip, which is all they need. */
function infoFor(name: string): AgentInfo | undefined {
  const known = BY_NAME.get(name as AgentName);
  if (known) return known;
  if (!name.startsWith('custom-')) return undefined;
  const title = name.slice(7).split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  return { name: name as AgentName, title, meta: ['your agent'], colors: colorsFor(title) };
}

export function resolveAgent(agent?: AgentName, prompt?: string, crawlSourcesCount = 0): AgentName {
  if (agent && BY_NAME.has(agent)) return agent;
  if (crawlSourcesCount > 0) return 'research';
  if (!prompt) return 'planner';

  const p = prompt.toLowerCase();
  if (/\b(code|coding|python|typescript|javascript|react|css|html|bug|fix|function|terminal|git|script|compile|debug|class|algorithm|sql|query|database|repo)\b/.test(p)) {
    return 'coding';
  }
  if (/\b(open|youtube|play|browse|website|page|url|video|watch|stream|reddit|twitter|github|visit|link)\b/.test(p)) {
    return 'browser';
  }
  if (/\b(desktop|app|window|click|keyboard|mouse|screen|volume|brightness|display|folder|file explorer|minimize|maximize|close)\b/.test(p)) {
    return 'desktop';
  }
  if (/\b(remember|note|memory|recall|remind|save this|keep in mind|my name|who am i)\b/.test(p)) {
    return 'memory';
  }
  if (/\b(schedule|automate|workflow|task|cron|routine|steps|pipeline|planner|plan)\b/.test(p)) {
    return 'automation';
  }
  /* Nothing points anywhere in particular: the generalist takes it, and the
     chip says so rather than claiming a research job that is not happening. */
  if (/\b(research|latest|news|sources?|compare|find out|look up)\b/.test(p)) return 'research';
  return 'planner';
}

/** "hi", "thanks", "ok" — conversation, not a job for any agent. */
const SMALL_TALK =
  /^(?:hi+|hello+|hey+|yo|hola|namaste|good (?:morning|afternoon|evening|night)|thanks?|thank you|thx|ok(?:ay)?|cool|nice|great|bye|how are you|how r u|what'?s up|sup)(?:\s+sakhi)?[\s!.?,]*$/i;

const ROW_H = 48;
/** Card open → highlight arrives → check lands → card folds. */
const T_GLIDE = 260;
const T_CHECK = 620;
const T_FOLD = 1050;

type Phase = 'picking' | 'checked' | 'assigned';

export const AgentAssign: React.FC<{
  agent?: AgentName;
  working: boolean;
  prompt?: string;
  crawlSourcesCount?: number;
}> = memo(({ agent, working, prompt, crawlSourcesCount = 0 }) => {
  const effectiveAgent = resolveAgent(agent, prompt, crawlSourcesCount);
  const overrides = useAgentColors();
  const paint = (a: { name: string; colors: [string, string] }) => overrides[a.name] ?? a.colors;
  const [trail, setTrail] = useState<AgentName[]>([effectiveAgent]);
  const [phase, setPhase] = useState<Phase>('picking');
  const [glideTo, setGlideTo] = useState(0);
  const timers = useRef<number[]>([]);
  const lastPromptRef = useRef<string | undefined>(prompt);

  // When a new prompt is asked, reset trail and trigger the assignment sequence
  useEffect(() => {
    if (prompt !== lastPromptRef.current) {
      lastPromptRef.current = prompt;
      const targetAgent = resolveAgent(agent, prompt, crawlSourcesCount);
      setTrail([targetAgent]);
      setPhase('picking');
      setGlideTo(0);
      const target = ROSTER.findIndex((a) => a.name === targetAgent);
      timers.current.forEach(clearTimeout);
      timers.current = [
        window.setTimeout(() => setGlideTo(target >= 0 ? target : 0), T_GLIDE),
        window.setTimeout(() => setPhase('checked'), T_CHECK),
        window.setTimeout(() => setPhase('assigned'), T_FOLD),
      ];
    }
  }, [prompt, agent, crawlSourcesCount]);

  /* The backend's choice replaces the guess made from the prompt: the chip
     must name the agent that actually ran. A later hand-off (several agents
     in one plan) is kept as a trail. */
  const confirmed = useRef(false);
  useEffect(() => { confirmed.current = false; }, [prompt]);
  useEffect(() => {
    if (!agent || !infoFor(agent)) return;
    setTrail((t) => {
      if (!confirmed.current) {
        confirmed.current = true;
        return [agent];
      }
      return t[t.length - 1] === agent ? t : [...t, agent];
    });
  }, [agent]);

  const current = trail[trail.length - 1] || effectiveAgent;
  const first = trail.length <= 1;

  // Run picker on initial mount
  useEffect(() => {
    if (!current) return;
    if (first && phase === 'picking') {
      const target = ROSTER.findIndex((a) => a.name === current);
      timers.current.forEach(clearTimeout);
      timers.current = [
        window.setTimeout(() => setGlideTo(target >= 0 ? target : 0), T_GLIDE),
        window.setTimeout(() => setPhase('checked'), T_CHECK),
        window.setTimeout(() => setPhase('assigned'), T_FOLD),
      ];
      return () => timers.current.forEach(clearTimeout);
    }
    if (!first) {
      setPhase('assigned');
    }
  }, [current, first]);

  if (!current) return null;
  if (prompt && SMALL_TALK.test(prompt.trim())) return null;
  const info = infoFor(current) || ROSTER[0];
  const folded = phase === 'assigned';

  return (
    <div className={`aa-root ${folded ? 'is-folded' : ''}`} aria-live="polite">
      {/* The trigger: what the card folds into. */}
      <div className="aa-trigger" role="status" aria-label={`${info.title} agent assigned`}>
        {trail.length > 1 && (
          <span className="aa-trail" aria-hidden="true">
            {trail.slice(0, -1).map((n) => (
              <span key={n} className="aa-trail-item">{infoFor(n)?.title}</span>
            ))}
          </span>
        )}
        <span className="aa-orb aa-orb--sm" key={current}>
          {/* Always Sakhi's own orb: one assistant, not a different coloured
              creature per specialist (the desktop agent's mint read as a
              glowing green ball while it worked). */}
          <Orb agentState={working ? 'thinking' : null} colors={SAKHI_ORB} className="aa-orb-canvas" />
        </span>
        <span className="aa-trigger-name">{info.title} agent</span>
        <ChevronsUpDown size={14} className="aa-trigger-chev" aria-hidden="true" />
      </div>

      {/* The picker: open for the first assignment of a turn, then folded. */}
      {/* The roster that scrolled through every agent while "deciding" is
          kept off: for one request it was ceremony, not information. */}
      {SHOW_ROSTER && first && !String(current).startsWith('custom-') && (
        <div className="aa-card" aria-hidden="true">
          <div className="aa-list" style={{ ['--aa-row' as any]: `${ROW_H}px` }}>
            <span className="aa-highlight" style={{ transform: `translateY(${glideTo * ROW_H}px)` }} />
            {ROSTER.map((a, i) => {
              const chosen = a.name === current;
              return (
                <div key={a.name} className={`aa-row ${chosen && phase !== 'picking' ? 'is-chosen' : ''}`}>
                  <span className="aa-orb">
                    {!folded && (
                      <Orb
                        agentState={chosen && i === glideTo ? 'talking' : null}
                        colors={paint(a)}
                        className="aa-orb-canvas"
                      />
                    )}
                  </span>
                  <span className="aa-row-text">
                    <span className="aa-row-name">{a.title} agent</span>
                  </span>
                  <Check size={15} className={`aa-check ${chosen && phase !== 'picking' ? 'is-on' : ''}`} />
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
});

AgentAssign.displayName = 'AgentAssign';
