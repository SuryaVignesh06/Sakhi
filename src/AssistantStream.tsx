import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, Bot, Check, ChevronDown, Code2, Copy, Eye, Globe,
  HardDrive, Loader2, Monitor, Search, Shield, Sparkles, Square, Volume2, Wrench, X, Zap,
} from 'lucide-react';
import type { AgentName, SessionState, ToolCall } from './events';
import { ShimmeringText } from './components/ui/shimmering-text';
import { apiUrl } from './api';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import './AssistantStream.css';
import './response.css';

/* Icons per agent/tool. Unknown names fall back rather than render nothing —
   a backend can introduce a tool before the frontend knows its icon. */
const AGENT_ICON: Record<string, typeof Bot> = {
  planner: Sparkles,
  browser: Globe,
  desktop: Monitor,
  coding: Code2,
  memory: HardDrive,
  vision: Eye,
  research: Search,
  voice: Bot,
  automation: Zap,
};
const iconFor = (name: string) => AGENT_ICON[name] ?? Wrench;

/* ─── PLANNER TIMELINE ────────────────────────────────────────────── */

export const StageTimeline = memo(function StageTimeline({ s }: { s: SessionState }) {
  if (!s.stages.length) return null;
  const lastIdx = s.stages.length - 1;

  return (
    <div className="as-stages" role="list" aria-label="Execution stages">
      {s.stages.map((st, i) => {
        // The newest stage is "current" only while the turn is still running.
        const current = i === lastIdx && s.active && st.stage !== 'Completed';
        return (
          <div key={`${st.stage}-${st.at}-${i}`} className={`as-stage ${current ? 'is-current' : 'is-done'}`} role="listitem">
            <span className="as-stage-mark">
              {current ? <Loader2 size={12} className="as-spin" /> : <Check size={12} strokeWidth={3} />}
            </span>
            <span className="as-stage-text">
              <span className="as-stage-name">{st.stage}</span>
              {st.description && <span className="as-stage-desc">{st.description}</span>}
            </span>
          </div>
        );
      })}
    </div>
  );
});

/* ─── TOOL CARDS ──────────────────────────────────────────────────── */

function ToolCard({ t }: { t: ToolCall }) {
  const [open, setOpen] = useState(false);
  const Icon = iconFor(t.tool);
  const hasLog = Boolean(t.message || t.error);

  return (
    <div className={`as-tool as-tool--${t.status}`}>
      <button className="as-tool-head" onClick={() => hasLog && setOpen((o) => !o)} disabled={!hasLog}>
        <span className="as-tool-icon"><Icon size={14} /></span>
        <span className="as-tool-main">
          <span className="as-tool-title">{t.title || t.tool}</span>
          <span className="as-tool-sub">
            {t.status === 'running' && (t.message || 'Running…')}
            {t.status === 'completed' && `Completed${t.duration != null ? ` · ${t.duration}ms` : ''}`}
            {t.status === 'failed' && (t.error || 'Failed')}
          </span>
        </span>
        <span className="as-tool-right">
          {t.status === 'running' && <Loader2 size={13} className="as-spin" />}
          {t.status === 'completed' && <Check size={13} className="as-ok" strokeWidth={3} />}
          {t.status === 'failed' && <AlertTriangle size={13} className="as-bad" />}
          {hasLog && <ChevronDown size={12} className={`as-tool-chev ${open ? 'is-open' : ''}`} />}
        </span>
      </button>

      {/* Only rendered when the backend actually sent a progress number. */}
      {t.status === 'running' && typeof t.progress === 'number' && (
        <div className="as-tool-bar" role="progressbar" aria-valuenow={t.progress} aria-valuemin={0} aria-valuemax={100}>
          <span style={{ width: `${Math.max(0, Math.min(100, t.progress))}%` }} />
        </div>
      )}

      {open && hasLog && (
        <pre className="as-tool-log">{t.error ?? t.message}</pre>
      )}
    </div>
  );
}

export const ToolCards = memo(function ToolCards({ s }: { s: SessionState }) {
  if (!s.toolOrder.length) return null;
  return (
    <div className="as-tools">
      {s.toolOrder.map((k) => s.tools[k] && <ToolCard key={k} t={s.tools[k]} />)}
    </div>
  );
});

/* ─── CLAUDE-STYLE THINKING & BACKGROUND PROCESS ACCORDION ──────── */

export const BackgroundProcessAccordion = memo(function BackgroundProcessAccordion({
  s, logoSrc,
}: { s: SessionState; logoSrc: string }) {
  const hasContent = Boolean(s.thinking || s.stages.length || s.toolOrder.length || s.tasks);
  // Default open while actively running, collapse when finished or when response starts
  const [open, setOpen] = useState(() => s.active && !s.response);

  // Auto-expand when active turn starts, unless we already have a response
  useEffect(() => {
    if (s.active && !s.response) setOpen(true);
  }, [s.active, Boolean(s.response)]);

  // Auto-collapse as soon as the actual response starts streaming
  useEffect(() => {
    if (s.response && open) setOpen(false);
  }, [Boolean(s.response)]);

  if (!hasContent) return null;

  const activeStage = s.stages[s.stages.length - 1]?.stage || 'Processing';
  const toolCount = s.toolOrder.length;

  return (
    <div className="as-process-accordion">
      <button
        className={`as-process-head ${s.active ? 'is-active' : ''}`}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        {/* One line, one mark. The rotating logo used to live in its own row
            directly above this header, which put two spinning marks on screen
            for the same piece of work. The mark moved in here and the row
            above is gone. */}
        <div className="as-process-head-left">
          {s.active && <AssistantMark active src={logoSrc} size={15} />}
          <span className="as-process-title">
            {s.active
              ? <ShimmeringText text={`${activeStage}…`} />
              : 'Thinking & Background Processes'}
          </span>
          {toolCount > 0 && (
            <span className="as-process-badge">{toolCount} tool{toolCount > 1 ? 's' : ''}</span>
          )}
        </div>
        <ChevronDown size={14} className={`as-tool-chev ${open ? 'is-open' : ''}`} />
      </button>

      {open && (
        <div className="as-process-body">
          <StageTimeline s={s} />
          {s.thinking && (
            <div className="as-think-body">
              <div className="as-think-label">Reasoning & Strategy Trace:</div>
              {s.thinking}
            </div>
          )}
          <ToolCards s={s} />
          <TaskList s={s} />
        </div>
      )}
    </div>
  );
});

export const ThinkingBlock = BackgroundProcessAccordion;

/* ─── MARKDOWN ────────────────────────────────────────────────────── */

export function cleanChatText(text: string): string {
  if (!text) return '';
  return text
    .replace(/^\[(?:Online Stream|Offline Local|Gemini|Google Gemini|Gemini [^\]]+)\]\s*/gi, '')
    .replace(/^(?:Gemini|Google Gemini|Gemini [\w\.\-]+):\s*/gi, '')
    .replace(/\s*\([^)]*Gemini[^)]*\)\s*/gi, '')
    .replace(/\s*via Gemini[\w\.\-]*\b/gi, '')
    .replace(/\s*\[Offline Engine — Gemini[^\]]*\]/gi, '')
    .replace(/^\s*(?:\*\*)?(?:Answer|Bottom line):\s*(?:\*\*)?\s*/i, '')
    .replace(/^([ \t]*)(?:\*\*)?(?:Answer|Bottom line):\s*(?:\*\*)?\s*/gmi, '$1')
    .trim();
}

/**
 * Minimal, dependency-free markdown renderer.
 *
 * Presentation only — it never alters the text's meaning. Everything is built
 * with createElement-equivalent JSX and escaped by React, so model output
 * cannot inject markup.
 */
function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="as-code">
      <div className="as-code-head">
        <span>{lang || 'code'}</span>
        <button
          onClick={() => {
            navigator.clipboard?.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
          }}
          aria-label="Copy code"
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre><code>{highlight(code, lang)}</code></pre>
    </div>
  );
}

/* A light, dependency-free colouring for code: comments, strings, numbers,
   keywords. Enough to read code at a glance; never changes the text. */
const KEYWORDS = /^(?:const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|class|extends|new|import|from|export|default|async|await|try|catch|finally|throw|typeof|instanceof|in|of|def|lambda|elif|pass|yield|with|as|is|not|and|or|None|True|False|null|undefined|true|false|this|self|public|private|protected|static|void|int|float|double|string|bool|struct|enum|interface|type|fn|mut|pub|use|impl|match|package|func|go|defer|select|SELECT|FROM|WHERE|JOIN|ON|GROUP|BY|ORDER|INSERT|UPDATE|DELETE|INTO|VALUES|print|echo)$/;
function highlight(code: string, lang?: string): React.ReactNode[] {
  if (code.length > 20000 || /^(?:text|plain|txt|output)$/i.test(lang ?? '')) return [code];
  const re = /(\/\/[^\n]*|#(?!include)[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_]\w*\b)/g;
  const hashComments = /^(?:py|python|sh|bash|shell|zsh|ps1|powershell|yaml|yml|toml|r|rb|ruby)$/i.test(lang ?? '');
  const out: React.ReactNode[] = [];
  let last = 0, k = 0;
  for (const m of code.matchAll(re)) {
    const t = m[0], at = m.index ?? 0;
    if (at > last) out.push(code.slice(last, at));
    let cls = '';
    if (t.startsWith('//') || t.startsWith('/*') || (t.startsWith('#') && hashComments)) cls = 'tk-c';
    else if (/^["'`]/.test(t)) cls = 'tk-s';
    else if (/^\d/.test(t)) cls = 'tk-n';
    else if (KEYWORDS.test(t)) cls = 'tk-k';
    else if (code[at + t.length] === '(') cls = 'tk-f';
    out.push(cls ? <span key={k++} className={cls}>{t}</span> : t);
    last = at + t.length;
  }
  if (last < code.length) out.push(code.slice(last));
  return out;
}

/** TeX, rendered by KaTeX; the source itself if it does not parse. */
function Tex({ tex, block }: { tex: string; block?: boolean }) {
  const html = useMemo(() => {
    try { return katex.renderToString(tex, { displayMode: Boolean(block), throwOnError: false, output: 'html', strict: 'ignore' }); }
    catch { return null; }
  }, [tex, block]);
  if (!html) return <code className="as-icode">{tex}</code>;
  return block
    ? <div className="as-math" dangerouslySetInnerHTML={{ __html: html }} />
    : <span className="as-imath" dangerouslySetInnerHTML={{ __html: html }} />;
}

/**
 * While an answer streams, its last line is often cut mid-way through
 * `**bold`, a `code span or a $$ block. Closing those for display keeps the
 * half-written answer looking like the finished one instead of flashing raw
 * symbols. The text itself is never changed.
 */
export function closeOpenMarks(text: string): string {
  let t = text;
  const fences = (t.match(/^\s*```/gm) ?? []).length;
  if (fences % 2) t += '\n```';
  else {
    const tail = t.slice(t.lastIndexOf('\n') + 1);
    if (((tail.match(/\*\*/g) ?? []).length) % 2) t += '**';
    if (((tail.replace(/\*\*/g, '').match(/`/g) ?? []).length) % 2) t += '`';
    if (((t.match(/\$\$/g) ?? []).length) % 2) t += '\n$$';
  }
  return t;
}

/** Research sources by id, so `[S3]` in an answer becomes a link to S3. */
export type Citations = Record<string, { url: string; title: string; domain: string }>;

function inline(text: string, key: string, cites?: Citations) {
  // Split on code spans, bold, italic, links and [S#] citations, keeping the delimiters.
  const parts = text.split(/(`[^`]+`|\$[^$\n]+?\$(?!\d)|\\\([^)]*?\\\)|\*\*\*[^*]+\*\*\*|\*\*[^*]+\*\*|~~[^~]+~~|\*[^*\s][^*]*\*|\[[^\]]+\]\([^)]+\)|\[S\d+\])/g);
  return parts.filter(Boolean).map((p, i) => {
    const k = `${key}-${i}`;
    const cite = cites && p.match(/^\[(S\d+)\]$/);
    if (cite) {
      const src = cites[cite[1]];
      /* An id the research did not produce is dropped rather than shown as
         a reference to nothing. */
      if (!src) return null;
      return (
        <a key={k} className="as-cite" href={src.url} target="_blank" rel="noreferrer" title={`${src.title} — ${src.domain}`}>
          {cite[1].slice(1)}
        </a>
      );
    }
    if (p.startsWith('`') && p.endsWith('`')) return <code key={k} className="as-icode">{p.slice(1, -1)}</code>;
    if (p.length > 2 && p.startsWith('$') && p.endsWith('$') && !/^\$\d/.test(p)) return <Tex key={k} tex={p.slice(1, -1)} />;
    if (p.startsWith('\\(') && p.endsWith('\\)')) return <Tex key={k} tex={p.slice(2, -2)} />;
    if (p.startsWith('***') && p.endsWith('***')) return <strong key={k}><em>{p.slice(3, -3)}</em></strong>;
    if (p.startsWith('~~') && p.endsWith('~~')) return <del key={k}>{p.slice(2, -2)}</del>;
    if (p.startsWith('**') && p.endsWith('**')) return <strong key={k}>{p.slice(2, -2)}</strong>;
    if (p.startsWith('*') && p.endsWith('*')) return <em key={k}>{p.slice(1, -1)}</em>;
    const link = p.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (link) return <a key={k} href={link[2].startsWith('/api/') ? apiUrl(link[2]) : link[2]} target="_blank" rel="noreferrer">{link[1]}</a>;
    return <span key={k}>{p}</span>;
  });
}

export const Markdown = memo(function Markdown({ text, citations, streaming = false }: { text: string; citations?: Citations; streaming?: boolean }) {
  const inline_ = (t: string, k: string) => inline(t, k, citations);
  const cleaned = streaming ? closeOpenMarks(cleanChatText(text)) : cleanChatText(text);
  if (!cleaned) return null;
  const out: React.ReactNode[] = [];
  const lines = cleaned.split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code
    if (line.trimStart().startsWith('```')) {
      const lang = line.trim().slice(3).trim();
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) body.push(lines[i++]);
      i++; // closing fence
      out.push(<CodeBlock key={`c${i}`} code={body.join('\n')} lang={lang} />);
      continue;
    }

    // Display math: $$ … $$ (one line or several) and \[ … \].
    const mathOpen = line.trim().match(/^(\$\$|\\\[)(.*)$/);
    if (mathOpen) {
      const close = mathOpen[1] === '$$' ? '$$' : '\\]';
      let rest = mathOpen[2];
      const body: string[] = [];
      if (rest.trim().endsWith(close) && rest.trim().length > close.length - 1) {
        body.push(rest.trim().slice(0, -close.length));
        i++;
      } else {
        if (rest.trim()) body.push(rest);
        i++;
        while (i < lines.length && !lines[i].trim().endsWith(close)) body.push(lines[i++]);
        if (i < lines.length) { const endLine = lines[i].trim().slice(0, -close.length); if (endLine) body.push(endLine); i++; }
      }
      out.push(<Tex key={`m${i}`} tex={body.join('\n')} block />);
      continue;
    }

    // Heading.
    // The level carries a class as well as a tag: `#` used to render as an
    // <h3> and `####` as an <h6>, which browsers draw SMALLER than body text.
    // With the global reset zeroing margins there was no visible difference
    // between a heading and the paragraph under it at all.
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const lvl = Math.min(h[1].length, 4);
      const Tag = (['h2', 'h3', 'h4', 'h5'] as const)[lvl - 1];
      out.push(
        <Tag key={`h${i}`} className={`as-h as-h--${lvl}`}>{inline_(h[2], `h${i}`)}</Tag>
      );
      i++;
      continue;
    }

    // An image on its own line — generated images, or any the model links.
    const img = line.trim().match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
    if (img) {
      const src = img[2].startsWith('/api/') ? apiUrl(img[2]) : img[2];
      out.push(
        <figure key={`img${i}`} className="as-figure">
          <img src={src} alt={img[1]} loading="lazy" />
          {img[1] && <figcaption>{img[1]}</figcaption>}
        </figure>
      );
      i++;
      continue;
    }

    // Thematic break
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      out.push(<hr key={`r${i}`} className="as-hr" />);
      i++;
      continue;
    }

    // Table — header, separator, then rows.
    // The dash must come last in the class: `[\s:-|]` reads `:-|` as the range
    // 58–124, which excludes `-` (45) itself, so `|---|---|` never matched and
    // every table fell through to a paragraph.
    if (line.includes('|') && lines[i + 1]?.match(/^\s*\|?[\s:|-]+\|/)) {
      const cells = (r: string) => r.split('|').map((c) => c.trim()).filter((_, idx, a) => !(idx === 0 && !a[0]) && !(idx === a.length - 1 && !a[a.length - 1]));
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|')) rows.push(cells(lines[i++]));
      out.push(
        <div key={`t${i}`} className="as-tablewrap">
          <table className="as-table">
            <thead><tr>{head.map((c, x) => <th key={x}>{inline_(c, `th${x}`)}</th>)}</tr></thead>
            <tbody>{rows.map((r, y) => <tr key={y}>{r.map((c, x) => <td key={x}>{inline_(c, `td${y}${x}`)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
      continue;
    }

    // Lists
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*]\s+/, ''));
      out.push(<ul key={`u${i}`} className="as-ul">{items.map((it, x) => <li key={x}>{inline_(it, `li${x}`)}</li>)}</ul>);
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+\.\s+/, ''));
      out.push(<ol key={`o${i}`} className="as-ul">{items.map((it, x) => <li key={x}>{inline_(it, `oi${x}`)}</li>)}</ol>);
      continue;
    }

    // Blockquote / callout
    if (line.trimStart().startsWith('>')) {
      const body: string[] = [];
      while (i < lines.length && lines[i].trimStart().startsWith('>')) body.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push(<blockquote key={`q${i}`} className="as-quote">{inline_(body.join(' '), `q${i}`)}</blockquote>);
      continue;
    }

    if (!line.trim()) { i++; continue; }

    // Paragraph
    const para: string[] = [];
    para.push(lines[i++]);
    while (i < lines.length && lines[i].trim() && !/^\s*([-*]\s+|\d+\.\s+|#{1,6}\s|>|```|\||!\[|\$\$|\\\[)/.test(lines[i])) {
      para.push(lines[i++]);
    }
    out.push(<p key={`p${i}`} className="as-p">{inline_(para.join(' '), `p${i}`)}</p>);
  }

  if (out.length === 0 && text.trim()) {
    return <div className="as-md"><p className="as-p">{text}</p></div>;
  }

  return <div className="as-md">{out}</div>;
});

/* ─── NOTICES + PERMISSIONS ───────────────────────────────────────── */

export const Notices = memo(function Notices({
  s, onDismiss, onPermission,
}: {
  s: SessionState;
  onDismiss?: (id: string) => void;
  onPermission?: (id: string, granted: boolean) => void;
}) {
  if (!s.notices.length && !s.permissions.length) return null;
  return (
    <div className="as-notices">
      {s.permissions.map((p) => (
        <div key={p.id} className="as-perm">
          <Shield size={15} />
          <span className="as-perm-main">
            <b>Permission required: {p.permission}</b>
            <span>{p.reason}</span>
          </span>
          <span className="as-perm-btns">
            <button className="as-deny" onClick={() => onPermission?.(p.id, false)}>Deny</button>
            <button className="as-allow" onClick={() => onPermission?.(p.id, true)}>Allow</button>
          </span>
        </div>
      ))}
      {s.notices.map((nt) => (
        <div key={nt.id} className={`as-notice as-notice--${nt.level}`}>
          <span>{nt.message}</span>
          <button onClick={() => onDismiss?.(nt.id)} aria-label="Dismiss"><X size={12} /></button>
        </div>
      ))}
    </div>
  );
});

/* ─── TASKS ───────────────────────────────────────────────────────── */

export const TaskList = memo(function TaskList({ s }: { s: SessionState }) {
  if (!s.taskOrder.length) return null;
  return (
    <div className="as-tasks">
      {s.taskOrder.map((id) => {
        const t = s.tasks[id];
        if (!t) return null;
        return (
          <div key={id} className={`as-task as-task--${t.status}`}>
            <div className="as-task-top">
              <span className="as-task-title">{t.title}</span>
              <span className="as-task-pct">{t.status === 'failed' ? 'Failed' : `${t.progress}%`}</span>
            </div>
            <div className="as-task-bar"><span style={{ width: `${t.progress}%` }} /></div>
            {t.error && <div className="as-task-err">{t.error}</div>}
          </div>
        );
      })}
    </div>
  );
});

/* ─── ASSISTANT MARK ──────────────────────────────────────────────── */

/**
 * Rotates only while `active` — which is set by events, never by a timer.
 * When the backend stops, the mark stops.
 */
export function AssistantMark({ active, src, size = 20 }: { active: boolean; src: string; size?: number }) {
  return (
    <div className={`as-mark ${active ? 'is-active' : ''}`} style={{ width: size, height: size }} aria-hidden>
      <img src={src} alt="" />
    </div>
  );
}

/* ─── STREAMING RESPONSE ──────────────────────────────────────────── */

export const StreamedResponse = memo(function StreamedResponse({
  s, speaking = false, onSpeak,
}: { s: SessionState; speaking?: boolean; onSpeak?: () => void }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current?.parentElement;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
    if (!nearBottom) return;
    let rId = requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(rId);
  }, [s.response]);

  if (!s.response) return null;
  return (
    <div className="as-response" ref={ref}>
      <Markdown text={s.response} />
      {s.active && <span className="as-caret" aria-hidden />}
      {!s.active && (
        <div className="as-meta">
          {/* Reading aloud is on request. Auto-playing every answer read a
              long technical reply start to finish while you were already
              reading it. */}
          <button
            type="button"
            className={`as-speak ${speaking ? 'is-speaking' : ''}`}
            onClick={onSpeak}
            title={speaking ? 'Stop reading' : 'Read this answer aloud'}
            aria-label={speaking ? 'Stop reading' : 'Read this answer aloud'}
          >
            {speaking ? <Square size={12} /> : <Volume2 size={13} />}
            <span>{speaking ? 'Stop' : 'Speak'}</span>
          </button>
          {s.tokens != null && <span>{s.tokens} tokens</span>}
          {s.duration != null && <span>{s.duration}s</span>}
        </div>
      )}
    </div>
  );
});

/* ─── COMPOSITE ───────────────────────────────────────────────────── */

export default function AssistantStream({
  s, logoSrc, onDismissNotice, onPermission, speaking, onSpeak,
}: {
  s: SessionState;
  logoSrc: string;
  onDismissNotice?: (id: string) => void;
  onPermission?: (id: string, granted: boolean) => void;
  /** True while this answer is being read aloud. */
  speaking?: boolean;
  onSpeak?: () => void;
}) {
  const idle =
    !s.active && !s.stages.length && !s.toolOrder.length && !s.response && !s.taskOrder.length && !s.thinking;
  if (idle) return null;

  return (
    <div className="as-root">
      <Notices s={s} onDismiss={onDismissNotice} onPermission={onPermission} />
      <BackgroundProcessAccordion s={s} logoSrc={logoSrc} />
      <StreamedResponse s={s} speaking={speaking} onSpeak={onSpeak} />
    </div>
  );
}
