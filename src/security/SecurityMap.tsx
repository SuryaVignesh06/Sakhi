import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ShieldCheck, UserRound } from 'lucide-react';
import { AgentOrb } from '../components/ui/AgentOrb';
import { security, type SecurityStatus } from '../api';
import { STATE_COPY, type TrustStatus } from './trustApi';
import '../components/chat-extras/extras.css';
import './security.css';

/**
 * The Security agent, drawn the way it is wired.
 *
 * Every request passes through the Security Supervisor before any agent sees
 * it, and every tool call an agent makes passes through the Secure Tool
 * Gateway before anything runs. So the picture is exactly that: Security at
 * the top with a line down to every agent, and a line from every agent down
 * to the gateway.
 *
 * The lines are computed, not decorated: nodes and paths are laid out from
 * the same coordinates, measured from the container, so each line starts and
 * ends on the thing it connects at any window size and for any number of
 * agents. A second row sits in the gaps of the first, so no line crosses a
 * node on its way past.
 *
 * Each agent is drawn as its profile: a small sphere in the agent's own two
 * colours, the same pair its orb uses on its card. Drawn in CSS, not WebGL —
 * a page of agents would otherwise open a GL context per node, and the
 * browser stops giving them out long before a roster runs out. An agent the
 * person made joins the map as soon as it exists (AgentsView re-reads them).
 */

export interface MapAgent {
  key: string;
  title: string;
  colors: [string, string];
  paused?: boolean;
  /** Made by the person, not built in. */
  custom?: boolean;
  onPick?: (rect: DOMRect) => void;
}

const HUB_TOP = 22;
const HUB_ORB = 84;
const HUB_BOTTOM = HUB_TOP + HUB_ORB + 62;      // orb, name, state chip
const NODE = 44;
const NODE_BLOCK = NODE + 24;                   // dot + its label
const ROW_GAP = 58;
const BUS = 30;                                 // where lines turn, below the hub and above the gate
const R = 12;                                   // corner radius of a turn

interface Placed { agent: MapAgent | null; more?: number; x: number; y: number }

function layout(width: number, agents: MapAgent[]) {
  const usable = Math.max(240, width - 40);
  const perRow = Math.max(3, Math.min(9, Math.floor(usable / 104)));
  /* Two rows at most. A third could not sit in the gaps of both rows above
     it, so past that the rest are counted on one last node. */
  const capacity = perRow + Math.max(1, perRow - 1);
  let shown = agents;
  let more = 0;
  if (agents.length > capacity) { shown = agents.slice(0, capacity - 1); more = agents.length - shown.length; }
  const total = shown.length + (more ? 1 : 0);

  const first = total <= perRow ? total : Math.ceil((total + 1) / 2);
  const second = total - first;                       // always fewer than `first`: it sits in the gaps
  /* Centred rows of n and n-1 interleave by themselves. Rows whose sizes
     differ by an even number would line up column for column, so the lower
     one is slid half a step to put it back in the gaps. */
  const slide = second > 0 && (first - second) % 2 === 0;
  const step = Math.min(132, usable / Math.max(first, 1));
  const cx = width / 2;
  const rowY = (r: number) => HUB_BOTTOM + BUS * 2 + r * (NODE_BLOCK + ROW_GAP);

  const placed: Placed[] = [];
  const all: (MapAgent | null)[] = [...shown, ...(more ? [null] : [])];
  all.forEach((agent, i) => {
    const inFirst = i < first;
    const count = inFirst ? first : second;
    const index = inFirst ? i : i - first;
    placed.push({
      agent, more: agent ? undefined : more,
      x: cx + (index - (count - 1) / 2) * step + (!inFirst && slide ? step / 2 : 0),
      y: rowY(inFirst ? 0 : 1),
    });
  });

  const rows = second > 0 ? 2 : 1;
  const lastBottom = rowY(rows - 1) + NODE_BLOCK;
  const gateTop = lastBottom + BUS * 2;
  return { placed, cx, step, rows, gateTop, height: gateTop + 40 + 22, rowY };
}

/** Down from (x1,y1), across at `busY`, down to (x2,y2) — with rounded turns. */
function route(x1: number, y1: number, x2: number, y2: number, busY: number): string {
  if (Math.abs(x1 - x2) < 0.5) return `M${x1},${y1} V${y2}`;
  const dir = x2 > x1 ? 1 : -1;
  const r = Math.min(R, Math.abs(x2 - x1) / 2, (busY - y1), (y2 - busY));
  return [
    `M${x1},${y1}`, `V${busY - r}`, `Q${x1},${busY} ${x1 + dir * r},${busY}`,
    `H${x2 - dir * r}`, `Q${x2},${busY} ${x2},${busY + r}`, `V${y2}`,
  ].join(' ');
}

export function SecurityMap({
  agents, trust, onOpen, onOpenLogs, selectedKey,
}: {
  agents: MapAgent[];
  trust: TrustStatus | null;
  onOpen: () => void;
  onOpenLogs?: () => void;
  selectedKey?: string | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [status, setStatus] = useState<SecurityStatus | null>(null);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let alive = true;
    const read = () => security.status().then((s) => { if (alive) setStatus(s); }).catch(() => {});
    read();
    const t = setInterval(() => { if (!document.hidden) read(); }, 8000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  const g = useMemo(() => (width ? layout(width, agents) : null), [width, agents]);
  const copy = STATE_COPY[trust?.state ?? 'UNPROTECTED'];
  const locked = trust?.state === 'LOCKED';
  const off = !trust || trust.state === 'UNPROTECTED';
  const counts = status?.counts;

  return (
    <section
      className={`sec-map sk-glass ${locked ? 'is-locked' : ''} ${off ? 'is-off' : ''}`}
      aria-label="How Security connects to every agent"
    >
      <div ref={box} className="sec-map-stage" style={{ height: g?.height ?? 420 }}>
        {g && (
          <>
            <svg className="sec-map-lines" width={width} height={g.height} viewBox={`0 0 ${width} ${g.height}`} aria-hidden="true">
              <defs>
                {/* In page units: a gradient measured against each path's own box
                    would vanish on the perfectly vertical and horizontal runs. */}
                <linearGradient id="sec-grad" gradientUnits="userSpaceOnUse" x1={0} y1={0} x2={width} y2={g.height}>
                  <stop offset="0" stopColor="#7dd3fc" />
                  <stop offset="1" stopColor="#f9a8d4" />
                </linearGradient>
              </defs>
              {g.placed.map((p, i) => {
                const top = p.y - 4;
                const bottom = p.y + NODE_BLOCK + 2;
                const inSecond = p.y > g.rowY(0);
                /* Lines to the lower row turn on a bus of their own, a little
                   further down, so the two rows' horizontals never overlap. */
                const down = route(g.cx, HUB_BOTTOM, p.x, top, HUB_BOTTOM + (inSecond ? BUS + 10 : BUS));
                const out = route(p.x, bottom, g.cx, g.gateTop, g.gateTop - (inSecond ? BUS : BUS + 10));
                return (
                  <g key={p.agent?.key ?? `more-${i}`}>
                    <path className="sec-line" d={down} />
                    <path className="sec-flow" d={down} style={{ animationDelay: `${-(i * 0.17)}s` }} />
                    <path className="sec-line" d={out} />
                    <path className="sec-flow sec-flow--out" d={out} style={{ animationDelay: `${-(i * 0.23)}s` }} />
                    <circle className="sec-joint" cx={p.x} cy={top} r={3} />
                    <circle className="sec-joint" cx={p.x} cy={bottom} r={3} />
                  </g>
                );
              })}
              <circle className="sec-joint" cx={g.cx} cy={HUB_BOTTOM} r={4} />
              <circle className="sec-joint" cx={g.cx} cy={g.gateTop} r={4} />
            </svg>

            <span className="sec-map-caption" style={{ top: HUB_BOTTOM + 6, left: g.cx + 14, right: 'auto' }}>every request</span>
            <span className="sec-map-caption" style={{ top: g.gateTop - 20, left: g.cx + 14, right: 'auto' }}>every tool call</span>

            <button type="button" className="sec-hub" style={{ left: g.cx, top: HUB_TOP }} onClick={onOpen} aria-label={`Security — ${copy.label}. Open the Security panel.`}>
              <span className="sec-hub-orb">
                <AgentOrb fill agentState={locked ? null : 'thinking'} colors={['#7dd3fc', '#f9a8d4']} />
                <span className="sec-hub-shield"><ShieldCheck size={30} strokeWidth={2.1} /></span>
              </span>
              <span className="sec-hub-name">Security</span>
              <span className={`sec-chip is-${copy.tone}`}><i />{copy.label}</span>
            </button>

            {g.placed.map((p, i) => p.agent ? (
              <button
                key={p.agent.key}
                type="button"
                className={`sec-node ${p.agent.paused ? 'is-paused' : ''} ${selectedKey === p.agent.key ? 'is-on' : ''}`}
                style={{ left: p.x, top: p.y, width: Math.max(56, g.step - 26) }}
                onClick={(e) => p.agent!.onPick?.(e.currentTarget.getBoundingClientRect())}
                title={`${p.agent.title}${p.agent.custom ? ' (yours)' : ''}${p.agent.paused ? ', paused' : ''} — checked by Security before it starts, and by the gateway before each tool runs`}
              >
                <span className="sec-node-dot" style={{ '--c0': p.agent.colors[0], '--c1': p.agent.colors[1], animationDelay: `${-(i * 1.3)}s` } as CSSProperties}>
                  {p.agent.custom ? <span className="sec-node-mine" aria-hidden="true"><UserRound size={9} strokeWidth={2.6} /></span> : null}
                </span>
                <span className="sec-node-name" style={{ maxWidth: Math.max(56, g.step - 26) }}>{p.agent.title}</span>
              </button>
            ) : (
              <span key={`more-${i}`} className="sec-node sec-node--more" style={{ left: p.x, top: p.y, width: Math.max(56, g.step - 26), cursor: 'default' }}>
                <span className="sec-node-dot">+{p.more}</span>
                <span className="sec-node-name">more agents</span>
              </span>
            ))}

            <button type="button" className="sec-gate" style={{ left: g.cx, top: g.gateTop }} onClick={onOpenLogs ?? onOpen} aria-label="Secure Tool Gateway — open the security log">
              <b>Secure Tool Gateway</b>
              {counts ? (
                <>
                  <span>{counts.allowed} allowed</span>
                  <span>{counts.approval + (status?.pendingApprovals ?? 0)} asked</span>
                  <span>{counts.denied} refused</span>
                </>
              ) : <span>checks every action</span>}
            </button>
          </>
        )}
      </div>
    </section>
  );
}
