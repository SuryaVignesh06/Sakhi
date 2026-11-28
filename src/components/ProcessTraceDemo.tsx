import { useEffect, useRef, useState } from 'react';
import { ProcessTrace, type TraceData } from './ProcessTrace';
import { Markdown } from '../AssistantStream';
import { TranscriptWords, timeWords } from './ui/TranscriptViewer';

/**
 * `?demo=trace`: the chat's work trace, a streaming answer and the read-aloud
 * word highlight, with sample content — for checking their look without a
 * running backend. Nothing here talks to Sakhi.
 */
const TOKENS = ['### Welcome', '\n\n', 'This', ' is', ' a', ' **rich', ' markdown', '**', ' showcase', ' with', ' multiple', ' features.', '\n\n', '---', '\n\n',
  '## Data Table', '\n\n', '| Name', ' | Role', ' | Status', ' |', '\n', '|------|------|--------|', '\n', '| Alice', ' | Engineer', ' | Active', ' |', '\n',
  '| Bob', ' | Designer', ' | Active', ' |', '\n', '| Carol', ' | PM', ' | Active', ' |', '\n\n', '## Inspiration', '\n\n', '> *Simplicity', ' is', ' the',
  ' ultimate', ' sophistication.*', '\n', '> —', ' Leonardo', ' da', ' Vinci', '\n\n', '## Inline', ' and', ' Block', ' Code', '\n\n', 'Use', ' `let', ' total',
  ' =', ' items.length`', ' to', ' count', ' elements.', '\n\n', '```', 'python', '\n', 'def', ' greet(name):', '\n', '    return', ' f"Hello, {name}!"', '\n',
  'print(greet("World"))', '\n', '```', '\n\n', '## Math', '\n\n', 'Inline', ' math:', ' $a^2', ' +', ' b^2', ' =', ' c^2$', '.', '\n\n', 'Displayed', ' equation:',
  '\n\n', '$$', '\n', '\\int_0^1', ' x^2', ' dx', ' =', ' \\frac{1}{3}', '\n', '$$', '\n\n'];

export default function ProcessTraceDemo() {
  const t0 = useRef(Date.now() - 1500).current;
  const full: TraceData = {
    startedAt: t0,
    modelSwitch: { from: { provider: 'ollama', model: 'qwen:4b' }, to: { provider: 'gemini', model: 'gemini-2.5-flash' }, need: 'vision', reason: '', at: t0 + 200 },
    agents: [{ agent: 'desktop', at: t0 + 400 }],
    stages: [{ stage: 'Executing', description: 'Reading the screen', at: t0 + 600 }],
    tools: [
      { tool: 'desktop', title: 'Looking at the screen', status: 'completed', duration: 1840, startedAt: t0 + 700, detail: 'Captured 2880×1800, read 142 lines of text on-device.' },
      { tool: 'desktop', title: 'Clicking “Save”', status: 'running', startedAt: t0 + 900 },
    ],
  };
  const [step, setStep] = useState(0);
  const [n, setN] = useState(0);
  useEffect(() => {
    const a = window.setInterval(() => setStep((s) => Math.min(4, s + 1)), 1600);
    const b = window.setInterval(() => setN((x) => Math.min(TOKENS.length, x + 1)), 60);
    return () => { window.clearInterval(a); window.clearInterval(b); };
  }, []);
  const live: TraceData = {
    ...full,
    modelSwitch: step >= 1 ? full.modelSwitch : undefined,
    agents: step >= 2 ? full.agents : [],
    stages: step >= 3 ? full.stages : [],
    tools: step >= 4 ? full.tools : [],
  };
  const done: TraceData = { ...full, endedAt: t0 + 12400, tools: full.tools.map((t) => ({ ...t, status: 'completed', duration: t.duration ?? 2100 })) };
  const said = 'Here is your summary: three meetings today, the first at ten.';
  return (
    <div style={{ padding: 32, background: 'var(--bg-base, #000)', minHeight: '100vh', display: 'grid', gap: 28, alignContent: 'start', maxWidth: 760 }}>
      <ProcessTrace data={live} live />
      <ProcessTrace data={done} />
      <Markdown text={TOKENS.slice(0, n).join('')} streaming={n < TOKENS.length} />
      <div style={{ background: '#000', padding: '10px 16px', borderRadius: 999, maxWidth: 420 }}>
        <TranscriptWords words={timeWords(said)} progress={0.45} className="is-island" />
      </div>
    </div>
  );
}
