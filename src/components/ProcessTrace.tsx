import { memo, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, ArrowRight, Check, ChevronRight, Code2, Cpu, Eye, FileText, Globe, HardDrive, Monitor, Search,
  Sparkles, Terminal, Wrench, Zap,
} from 'lucide-react';
import type { AgentName, SessionState, ToolCall } from '../events';
import { ROSTER } from '../agentRoster';
import { ShimmeringText } from './ui/shimmering-text';
import { AnimatePresence, motion } from 'motion/react';
import { AgentPicker } from './AgentPicker';
import './ProcessTrace.css';

/**
 * What Sakhi did behind a reply, laid out the way Claude shows its work.
 *
 * One line while it runs — the current step, shimmering — that opens into a
 * timeline: the model chosen for the job (and why, when Sakhi switched), the
 * agent the work was handed to (the roster, the highlight gliding to the one
 * picked), each step it took and each tool it used, with how long each
 * took. When the reply is done it folds to "Worked for 12 s · 4 steps", and
 * the same trace stays on the message to open later.
 *
 * Everything here is an event the backend sent. Nothing is invented to
 * look busy.
 */

export interface TraceTool { tool: string; title: string; status: ToolCall['status']; duration?: number; startedAt: number; detail?: string }
export interface TraceData {
  startedAt: number;
  endedAt?: number;
  modelSwitch?: SessionState['modelSwitch'];
  model?: string;
  agents: { agent: AgentName; at: number }[];
  stages: { stage: string; description?: string; at: number }[];
  tools: TraceTool[];
  thinking?: string;
}

/** A finished or running turn, as a trace. Small enough to keep on the message. */
export function traceFromSession(s: SessionState, endedAt?: number): TraceData {
  return {
    startedAt: s.startedAt ?? s.stages[0]?.at ?? Date.now(),
    endedAt,
    modelSwitch: s.modelSwitch,
    model: s.model,
    agents: s.agentTrail ?? (s.agent ? [{ agent: s.agent, at: s.stages[0]?.at ?? 0 }] : []),
    stages: s.stages.map((x) => ({ stage: x.stage, description: x.description, at: x.at })),
    tools: s.toolOrder.map((k) => s.tools[k]).filter(Boolean).map((t) => ({
      tool: t.tool, title: t.title || t.tool, status: t.status, duration: t.duration, startedAt: t.startedAt,
      detail: (t.error || t.message || '').slice(0, 600) || undefined,
    })),
    thinking: s.thinking ? s.thinking.slice(0, 6000) : undefined,
  };
}

const TOOL_ICON: Record<string, typeof Wrench> = {
  desktop: Monitor, browser: Globe, research: Search, filesystem: FileText, files: FileText, terminal: Terminal,
  apps: Terminal, memory: HardDrive, media: Zap, clipboard: FileText, image: Sparkles, create_file: FileText, vision: Eye,
};
const AGENT_ICON: Partial<Record<AgentName, typeof Wrench>> = {
  planner: Sparkles, browser: Globe, desktop: Monitor, coding: Code2, memory: HardDrive, vision: Eye, research: Search, automation: Zap,
};

/** Stages that are machinery rather than progress. */
const QUIET = new Set(['Understanding Request', 'Analyzing Context', 'Selecting Model', 'Completed']);

type Step =
  | { kind: 'model'; at: number }
  | { kind: 'agent'; at: number; agent: AgentName; index: number }
  | { kind: 'stage'; at: number; text: string }
  | { kind: 'tool'; at: number; tool: TraceTool };

function stepsOf(d: TraceData): Step[] {
  const out: Step[] = [];
  if (d.modelSwitch) out.push({ kind: 'model', at: d.modelSwitch.at });
  if (d.agents.length) out.push({ kind: 'agent', at: d.agents[0].at, agent: d.agents[d.agents.length - 1].agent, index: 0 });
  let last = '';
  for (const st of d.stages) {
    if (QUIET.has(st.stage)) continue;
    const text = st.description && st.description !== 'On it' ? st.description : st.stage === 'Executing' ? '' : st.stage;
    if (!text || text === last || /agent — /.test(text)) continue;
    last = text;
    out.push({ kind: 'stage', at: st.at, text });
  }
  for (const t of d.tools) out.push({ kind: 'tool', at: t.startedAt, tool: t });
  return out.sort((a, b) => a.at - b.at);
}

const secs = (ms: number) => {
  const s = Math.max(0, ms) / 1000;
  return s < 10 ? `${s.toFixed(1)} s` : s < 60 ? `${Math.round(s)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
};

const agentTitle = (a: AgentName) => {
  const r = ROSTER.find((x) => x.name === a);
  if (r) return r.name === 'planner' ? 'General agent' : `${r.title} agent`;
  return `${String(a).replace(/^custom-/, '').replace(/-/g, ' ')} agent`;
};

function StepRow({ step, d, live, current, done }: { step: Step; d: TraceData; live: boolean; current: boolean; done: boolean }) {
  const [open, setOpen] = useState(false);
  if (step.kind === 'model' && d.modelSwitch) {
    const m = d.modelSwitch;
    return (
      <li className="pt-step is-done pt-step--model">
        <span className="pt-dot"><Cpu size={12} strokeWidth={2} /></span>
        <div className="pt-body">
          <span className="pt-title">
            Switched model <span className="pt-from">{m.from.model}</span><ArrowRight size={12} className="pt-arrow" /><span className="pt-to">{m.to.model}</span>
          </span>
          <span className="pt-sub">{m.need === 'vision' ? 'This needs a model that can see the screen and pictures.'
            : m.need === 'tools' ? 'This needs a model that can use tools on your computer.'
            : 'A stronger model reasons better for a task like this.'}</span>
        </div>
      </li>
    );
  }
  if (step.kind === 'agent') {
    const Icon = AGENT_ICON[step.agent] ?? Wrench;
    return (
      <li className={`pt-step ${current && live ? 'is-current' : 'is-done'} pt-step--agent`}>
        <span className="pt-dot"><Icon size={12} strokeWidth={2} /></span>
        <div className="pt-body">
          <span className="pt-title">{d.agents.length > 1 ? 'Handed through' : 'Assigned to the right agent'}</span>
          <AgentPicker trail={d.agents.map((a) => a.agent)} live={live} />
        </div>
      </li>
    );
  }
  if (step.kind === 'stage') {
    return (
      <li className={`pt-step ${current && live ? 'is-current' : 'is-done'}`}>
        <span className="pt-dot">{current && live ? <span className="pt-pulse" /> : <Check size={11} strokeWidth={3} />}</span>
        <div className="pt-body">
          <span className="pt-title">{current && live ? <ShimmeringText text={step.text} /> : step.text}</span>
        </div>
      </li>
    );
  }
  if (step.kind !== 'tool') return null;
  const t = step.tool;
  const Icon = TOOL_ICON[t.tool] ?? Wrench;
  const running = t.status === 'running' && !done;
  return (
    <li className={`pt-step ${running ? 'is-current' : t.status === 'failed' ? 'is-failed' : 'is-done'} pt-step--tool`}>
      <span className="pt-dot">{t.status === 'failed' ? <AlertTriangle size={11} strokeWidth={2.4} /> : <Icon size={12} strokeWidth={2} />}</span>
      <div className="pt-body">
        <button type="button" className="pt-tool-head" onClick={() => t.detail && setOpen((o) => !o)} disabled={!t.detail} aria-expanded={open}>
          <span className="pt-title">{running ? <ShimmeringText text={t.title} /> : t.title}</span>
          <span className="pt-meta">
            {running ? 'running' : t.status === 'failed' ? 'failed' : t.duration != null ? secs(t.duration) : 'done'}
            {t.detail ? <ChevronRight size={12} className={`pt-chev ${open ? 'is-open' : ''}`} /> : null}
          </span>
        </button>
        {open && t.detail ? <pre className="pt-detail">{t.detail}</pre> : null}
      </div>
    </li>
  );
}

export const ProcessTrace = memo(function ProcessTrace({ data, live = false, answering = false, embedded = false, hideAgents = false }: {
  data: TraceData;
  /** The turn is still running. */
  live?: boolean;
  /** The reply has started streaming: the trace folds away. */
  answering?: boolean;
  embedded?: boolean;
  hideAgents?: boolean;
}) {
  const steps = useMemo(() => stepsOf(data).filter(step => !hideAgents || step.kind !== 'agent'), [data, hideAgents]);
  const [open, setOpen] = useState(live);
  const [, tick] = useState(0);
  /* Open while working, fold once the answer arrives — the way Claude does. */
  useEffect(() => { if (live && !answering) setOpen(true); }, [live, answering]);
  useEffect(() => { if (answering) setOpen(false); }, [answering]);
  useEffect(() => {
    if (!live) return;
    const t = window.setInterval(() => tick((n) => n + 1), 500);
    return () => window.clearInterval(t);
  }, [live]);

  if (!steps.length && !live) return null;
  const elapsed = (data.endedAt ?? Date.now()) - data.startedAt;
  const toolCount = data.tools.length;
  const last = steps[steps.length - 1];
  const nowText = !last ? 'Thinking'
    : last.kind === 'tool' ? last.tool.title
    : last.kind === 'agent' ? `${agentTitle(last.agent)} is on it`
    : last.kind === 'model' ? `Using ${data.modelSwitch?.to.model}`
    : last.text;
  const done = !live;
  const failed = data.tools.some((t) => t.status === 'failed');
  const headline = live && !answering ? `${steps.length ? nowText : 'Waiting for a progress update'}…` : null;

  return (
    <div className={`pt ${live ? 'is-live' : 'is-done'} ${open || embedded ? 'is-open' : ''} ${embedded ? 'is-embedded' : ''}`}>
      {!embedded && <button type="button" className="pt-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className={`pt-mark ${live ? 'is-spinning' : ''}`} aria-hidden="true"><Sparkles size={14} strokeWidth={2} /></span>
        <span className="pt-head-text">
          {headline ? (
            <AnimatePresence mode="wait" initial={false}>
              <motion.span key={headline} className="pt-head-phrase"
                initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.3 }}>
                <ShimmeringText text={headline} />
              </motion.span>
            </AnimatePresence>
          )
            : <>{toolCount ? 'Worked' : 'Thought'} for {secs(elapsed)}{steps.length ? <span className="pt-head-sub"> · {steps.length} step{steps.length === 1 ? '' : 's'}{failed ? ' · one failed' : ''}</span> : null}</>}
        </span>
        <ChevronRight size={14} className={`pt-chev ${open ? 'is-open' : ''}`} />
      </button>}
      <div className="pt-panel" aria-hidden={!open && !embedded}>
        <div className="pt-panel-in">
          <ol className="pt-steps">
            {steps.map((st, i) => (
              <StepRow key={st.kind === 'tool' ? `tool:${st.tool.tool}:${st.tool.title}:${i}` : st.kind === 'stage' ? `stage:${st.text}` : st.kind} step={st} d={data} live={live} current={i === steps.length - 1} done={done} />
            ))}
            {live && !steps.length ? (
              <li className="pt-step is-current"><span className="pt-dot"><span className="pt-pulse" /></span><div className="pt-body"><span className="pt-title">Waiting for a progress update</span></div></li>
            ) : null}
          </ol>
          {data.thinking ? <Thinking text={data.thinking} /> : null}
        </div>
      </div>
    </div>
  );
});

function Thinking({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="pt-think">
      <button type="button" className="pt-think-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <ChevronRight size={12} className={`pt-chev ${open ? 'is-open' : ''}`} /> Reasoning
      </button>
      {open ? <div className="pt-think-body">{text}</div> : null}
    </div>
  );
}

