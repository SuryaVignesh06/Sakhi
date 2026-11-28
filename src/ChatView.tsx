import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useOutline } from './settingsStore';
import { ComputerUseDebugger } from './components/ComputerUseDebugger';
import {
  AlertTriangle, AudioLines, Check, ChevronDown, ChevronRight, Clipboard, Code2, Copy, Eye, FolderOpen,
  Globe, HardDrive, Loader2, Mic, Monitor, RotateCcw, Search, Send, Share2, Shield,
  Sparkles, Square, TerminalSquare, ThumbsDown, ThumbsUp, Volume2, VolumeX, Wrench, X, Zap,
} from 'lucide-react';
import { Message, MessageAvatar, MessageContent } from './components/ui/message';
import { ProcessingStatus, TraceRecord } from './components/ProcessingStatus';
import { useDictation } from './useDictation';
import { useMicLevel } from './useMicLevel';
import { Response } from './components/ui/response';
import { TextAnimate } from './components/ui/text-animate';
import { Notice as NoticeType, ToolCall, SessionState, emptySession, reduce, CrawlState, PlannerStage } from './events';
import type { ArtifactInfo, ClarifyChoice, ResearchPackage, StepTiming } from './events';
import { QuestionCard } from './components/chat-extras/QuestionCard';
import { ArtifactCards } from './components/chat-extras/ArtifactCards';
import { ResearchChip } from './components/chat-extras/ResearchDossier';
import type { Project } from './api';

import { SearchTrace } from './components/search-trace/SearchTrace';
import { LocalMemoryIndicator } from './components/search-trace/LocalMemoryIndicator';
import { Markdown, cleanChatText, type Citations } from './AssistantStream';
import { speak as speakNow, stopSpeaking } from './speech';
import { ShimmeringText } from './components/ui/shimmering-text';
import PlusMenu, { type Attachment, type ImageMode } from './PlusMenu';
import AttachmentChips from './components/AttachmentChips';
import { LiveWaveform } from './components/ui/LiveWaveform';
import VoicePill from './components/reactbits/VoicePill';
import ShineBorder from '@/registry/magicui/shine-border';
import { ProcessTrace, traceFromSession, type TraceData } from './components/ProcessTrace';
import { useSmoothStream } from './useSmoothStream';
import './ChatView.css';
import LiveActivity from './components/LiveActivity';

/**
 * The chat surface.
 *
 * Everything below the composer is a projection of backend events. There is no
 * timer that advances a fake stage, no scripted "Analyzing…" sequence, and no
 * placeholder text: if the backend says nothing, this renders nothing. The one
 * clock on this page is the elapsed counter, which measures real wall time
 * since the request was sent.
 */

export interface ChatMessageItem {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  timestamp: string;
  /** Filled in when the turn actually ran tools, so the receipt is truthful. */
  steps?: { tool: string; title: string; status: ToolCall['status']; duration?: number }[];
  meta?: { model?: string; provider?: string; duration?: number; tokens?: number };
  error?: boolean;
  /** One-tap answers to a question this message asked. Each label IS the reply. */
  choices?: ClarifyChoice[];
  /** The question those choices answer, shown as the card's heading. */
  question?: string;
  /** The research package this answer was written from. */
  research?: ResearchPackage;
  /** Files and images made during the turn. */
  artifacts?: ArtifactInfo[];
  /** How long each step of the turn took. */
  timings?: StepTiming[];
  /** The work behind this reply — model, agent, steps, tools — for the trace above it. */
  trace?: TraceData;
}

/* ─── ICONS ───────────────────────────────────────────────────────── */

/* The tool-icon map lives with the permission prompt that first needed it. */
import { iconFor, PermissionCard } from './PermissionCard';

/* ─── ACTIVITY LABEL ──────────────────────────────────────────────── */

/**
 * What the assistant is doing right now, in the user's words.
 *
 * Every label is derived from an event that already arrived. The mapping is
 * presentational only — it renames a stage, it never invents one.
 */
const STAGE_LABEL: Record<PlannerStage, string> = {
  'Understanding Request': 'Thinking',
  'Analyzing Context': 'Analyzing',
  'Planning': 'Planning',
  'Selecting Model': 'Determining',
  'Selecting Agent': 'Routing',
  'Preparing Tools': 'Preparing',
  'Executing': 'Automating',
  'Generating Response': 'Writing',
  'Completed': 'Finishing',
  'Planning research': 'Planning research',
  'Searching': 'Searching',
  'Reading sources': 'Reading sources',
  'Cross-checking': 'Cross-checking',
  'Writing report': 'Writing report',
};

export function activityOf(s: SessionState): { label: string; detail?: string; progress?: number } {
  // A running tool is the most specific truth available, so it wins.
  const running = s.toolOrder.map((k) => s.tools[k]).find((t) => t?.status === 'running');
  if (running) {
    return {
      label: 'Automating',
      detail: [running.title || running.tool, running.message].filter(Boolean).join(' · '),
      progress: running.progress,
    };
  }

  if (s.permissions.length) {
    return { label: 'Waiting for you', detail: `${s.permissions[0].permission} needs permission` };
  }

  const last = s.stages[s.stages.length - 1];
  if (!last) return { label: 'Connecting' };

  // Text already flowing means the stage label is behind reality.
  if (s.response && last.stage === 'Generating Response') return { label: 'Writing', detail: undefined };
  if (!s.response && s.thinking && last.stage === 'Generating Response') return { label: 'Reasoning' };

  return { label: STAGE_LABEL[last.stage] ?? last.stage, detail: last.description };
}

/* ─── LOGO MARK ───────────────────────────────────────────────────── */

/**
 * The animated mark. `active` comes from the event stream, so the animation
 * starts and stops with real backend work rather than on a timeout.
 */
export function AgentMark({ src, active, size = 18 }: { src: string; active: boolean; size?: number }) {
  return (
    <span className={`cv-mark ${active ? 'is-active' : ''}`} style={{ width: size, height: size }} aria-hidden>
      <img src={src} alt="" />
    </span>
  );
}

/* ─── ELAPSED ─────────────────────────────────────────────────────── */

/** Wall time since the request was sent. Honest: it measures, it does not fake. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [since]);
  const s = Math.max(0, (now - since) / 1000);
  return <span className="cv-elapsed">{s < 10 ? s.toFixed(1) : Math.round(s)}s</span>;
}

/* ─── LIVE ACTIVITY ───────────────────────────────────────────────── */

/* The live indicator now lives in components/ProcessingStatus.tsx.
   It used to render its own copy of the logo mark, which — once the message
   avatar became the logo too — put two of the same spinning mark on one row. */

/* ─── PERMISSION ──────────────────────────────────────────────────── */

/* PermissionCard moved to ./PermissionCard so the contextual panel can render
   the same prompt without importing this module — see that file for why. It is
   re-exported here because callers already import it from ChatView. */
export { PermissionCard };

/* ─── URL FAVICONS HELPER ─────────────────────────────────────────── */

const renderWithFavicons = (text: string) => {
  const urlRegex = /(https?:\/\/[^\s]+)/g;
  return text.split(urlRegex).map((part, i) => {
    if (part.match(urlRegex)) {
      try {
        const url = new URL(part);
        return (
          <a key={i} href={part} target="_blank" rel="noreferrer" title={url.hostname} className="inline-flex items-center justify-center mx-1 p-1 rounded-md bg-[rgba(var(--ink),0.05)] hover:bg-[rgba(var(--ink),0.1)] transition-colors border border-[rgba(var(--ink),0.1)] align-middle" style={{ width: '22px', height: '22px' }}>
            <img src={`https://www.google.com/s2/favicons?domain=${url.hostname}&sz=32`} alt={url.hostname} style={{ width: '14px', height: '14px', borderRadius: '2px' }} />
          </a>
        );
      } catch {
        return <span key={i}>{part}</span>;
      }
    }
    return <span key={i}>{part}</span>;
  });
};

/* ─── TOOL CARD ───────────────────────────────────────────────────── */

const ToolRow = memo(function ToolRow({ t }: { t: ToolCall }) {
  const [open, setOpen] = useState(false);
  const Icon = iconFor(t.tool);
  const detail = t.error ?? t.message;

  return (
    <div className={`cv-tool cv-tool--${t.status}`}>
      <button className="cv-tool-head" onClick={() => detail && setOpen((o) => !o)} disabled={!detail}>
        <span className="cv-tool-icon"><Icon size={13} /></span>
        <span className="cv-tool-name">{t.title || t.tool}</span>
        <span className="cv-tool-status">
          {t.status === 'running' && (t.message || 'Running')}
          {t.status === 'completed' && `Done${t.duration != null ? ` · ${t.duration}ms` : ''}`}
          {t.status === 'failed' && (t.error || 'Failed')}
        </span>
        {t.status === 'running' && <Loader2 size={12} className="cv-spin" />}
        {t.status === 'completed' && <Check size={12} className="cv-ok" strokeWidth={3} />}
        {t.status === 'failed' && <AlertTriangle size={12} className="cv-bad" />}
        {detail && <ChevronRight size={12} className={`cv-chev ${open ? 'is-open' : ''} transition-transform duration-200 ${open ? 'rotate-90' : ''}`} />}
      </button>
      {t.status === 'running' && typeof t.progress === 'number' && (
        <div className="cv-tool-bar"><span style={{ width: `${Math.min(100, Math.max(0, t.progress))}%` }} /></div>
      )}
      {open && detail && <pre className="cv-tool-log whitespace-pre-wrap">{renderWithFavicons(detail)}</pre>}
    </div>
  );
});

/* ─── THINKING ────────────────────────────────────────────────────── */

const ThinkingPanel = memo(function ThinkingPanel({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  if (!text.trim()) return null;
  return (
    <div className="cv-think">
      <button className="cv-think-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <ChevronRight size={14} className={`cv-chev ${open ? 'is-open' : ''} transition-transform duration-200 ${open ? 'rotate-90' : ''}`} />
        <span className="font-medium text-[var(--text-muted)]">Thought Process</span>
      </button>
      {open && <div className="cv-think-body whitespace-pre-wrap">{renderWithFavicons(text)}</div>}
    </div>
  );
});

/** [S#] → source, for turning citations into links. Cached per package. */
const citeCache = new WeakMap<ResearchPackage, Citations>();
function citationsOf(pkg?: ResearchPackage): Citations | undefined {
  if (!pkg) return undefined;
  let c = citeCache.get(pkg);
  if (!c) {
    c = Object.fromEntries(
      pkg.sources.filter((s) => s.retrieval !== 'failed').map((s) => [s.id, { url: s.url, title: s.title, domain: s.domain }])
    );
    citeCache.set(pkg, c);
  }
  return c;
}

/* ─── INLINE READING ALOUD TEXT ───────────────────────────────────── */

const SpeakingAnimatedText = memo(function SpeakingAnimatedText({
  text,
  activeWordIndex,
}: {
  text: string;
  activeWordIndex: number;
}) {
  const paragraphs = useMemo(() => {
    return text.split(/\n+/).filter(Boolean);
  }, [text]);

  let wordCounter = 0;

  return (
    <div className="as-md cv-speaking-body" aria-live="polite">
      {paragraphs.map((para, pIdx) => {
        const words = para.split(/\s+/).filter(Boolean);
        return (
          <p key={pIdx} className="as-p cv-speaking-p">
            {words.map((w, wIdx) => {
              const currentIdx = wordCounter++;
              const isSpoken = currentIdx < activeWordIndex;
              const isCurrent = currentIdx === activeWordIndex;

              return (
                <span
                  key={wIdx}
                  className={`cv-reading-word ${
                    isCurrent ? 'is-current' : isSpoken ? 'is-spoken' : 'is-unspoken'
                  }`}
                >
                  {w}{' '}
                </span>
              );
            })}
          </p>
        );
      })}
    </div>
  );
});

/* ─── FINISHED MESSAGE ────────────────────────────────────────────── */

const AssistantMessage = memo(function AssistantMessage({
  m, logoSrc, promptText, onRegenerate, onChoose, onOpenResearchDetail,
}: {
  m: ChatMessageItem;
  logoSrc: string;
  promptText?: string;
  onRegenerate?: (text: string) => void;
  /** Present only on the latest message: an old question is no longer open. */
  onChoose?: (label: string) => void;
  onOpenResearchDetail?: (detail: any) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [shared, setShared] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [activeWordIdx, setActiveWordIdx] = useState(0);
  const [vote, setVote] = useState<'up' | 'down' | null>(() => {
    try {
      return (localStorage.getItem(`sakhi_fb_${m.id}`) as 'up' | 'down') || null;
    } catch {
      return null;
    }
  });

  const handleCopy = () => {
    navigator.clipboard?.writeText(cleanChatText(m.text));
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleShare = () => {
    const formatted = promptText
      ? `User: ${promptText}\n\nSakhi: ${cleanChatText(m.text)}`
      : cleanChatText(m.text);
    navigator.clipboard?.writeText(formatted);
    setShared(true);
    setTimeout(() => setShared(false), 1800);
  };

  const handleSpeak = () => {
    if (speaking) {
      stopSpeaking();
      setSpeaking(false);
      setActiveWordIdx(0);
    } else {
      setSpeaking(true);
      setActiveWordIdx(0);
      speakNow(cleanChatText(m.text), {
        onProgress: ({ wordIndex }) => {
          setActiveWordIdx(wordIndex);
        },
      })
        .catch(() => {})
        .finally(() => {
          setSpeaking(false);
          setActiveWordIdx(0);
        });
    }
  };

  const shownText = m.text;

  const handleVote = (type: 'up' | 'down') => {
    const next = vote === type ? null : type;
    setVote(next);
    try {
      if (next) {
        localStorage.setItem(`sakhi_fb_${m.id}`, next);
      } else {
        localStorage.removeItem(`sakhi_fb_${m.id}`);
      }
    } catch {}
  };

  return (
    /* The id a text selection is resolved against. Selecting inside a reply
       has to answer "which reply?", and walking up to this attribute is the
       only link between a DOM Range and a message in state. */
    <div
      className={`message-demo-lists cv-msg w-full flex-shrink-0 ${m.error ? 'is-error' : ''}`}
      key={m.id}
      data-assistant-message-id={m.id}
    >
      <Message from="assistant">
        <MessageAvatar src={logoSrc} fallback="SK" />
        <MessageContent variant="flat" from="assistant">
          {m.trace ? <ProcessTrace data={m.trace} /> : m.steps && m.steps.length > 0 && (
            <TraceRecord
              steps={m.steps}
              onOpenDetail={(step) => {
                onOpenResearchDetail?.({
                  title: step.title || step.tool,
                  query: promptText || m.text?.slice(0, 100),
                  duration: step.duration,
                  messageId: m.id,
                  research: m.research,
                });
              }}
            />
          )}

          {shownText && (
            <Response>
              {speaking ? (
                <SpeakingAnimatedText text={cleanChatText(shownText)} activeWordIndex={activeWordIdx} />
              ) : (
                <TextAnimate animation="blurInUp" by="character" once>
                  <Markdown text={shownText} citations={citationsOf(m.research)} />
                </TextAnimate>
              )}
            </Response>
          )}

          {m.artifacts && m.artifacts.length > 0 && <ArtifactCards items={m.artifacts} />}

          {/* Active questions are asked above the chat bar with chat bar width in liquid glass effect */}

          {m.research && (
            <ResearchChip pkg={m.research} onOpen={() => onOpenResearchDetail?.({ research: m.research, messageId: m.id })} />
          )}

          <div className="cv-msg-actions">
            <button
              className={speaking ? 'is-on' : ''}
              onClick={handleSpeak}
              title={speaking ? 'Stop speaking' : 'Read out loud'}
            >
              {speaking ? <VolumeX size={13} /> : <Volume2 size={13} />}
            </button>
            <button
              className={vote === 'up' ? 'is-on' : ''}
              onClick={() => handleVote('up')}
              title="Good response (Helpful)"
            >
              <ThumbsUp size={13} />
            </button>
            <button
              className={vote === 'down' ? 'is-on' : ''}
              onClick={() => handleVote('down')}
              title="Bad response (Needs improvement)"
            >
              <ThumbsDown size={13} />
            </button>
            <button
              className={shared ? 'is-on' : ''}
              onClick={handleShare}
              title={shared ? 'Copied Q&A to clipboard!' : 'Share conversation pair'}
            >
              {shared ? <Check size={13} /> : <Share2 size={13} />}
            </button>
            <button className={copied ? 'is-on' : ''} onClick={handleCopy} title="Copy response text">
              {copied ? <Check size={13} /> : <Copy size={13} />}
            </button>
            {onRegenerate && (
              <button onClick={() => onRegenerate(m.text)} title="Regenerate">
                <RotateCcw size={13} />
              </button>
            )}
            {m.meta && (m.meta.duration || m.meta.model) && (
              <span className="cv-msg-meta">
                {m.meta.model && <span>{m.meta.model}</span>}
                {m.meta.duration != null && <span>{m.meta.duration}s</span>}
                {m.meta.tokens != null && <span>{m.meta.tokens} tok</span>}
              </span>
            )}
          </div>
        </MessageContent>
      </Message>
    </div>
  );
});

/**
 * Looping white shining line border animation for the dark chat composer.
 * Uses an SVG pathLength normalized rect for a precise 1.8px white stroke with
 * rounded caps, coupled with an offset-path neon specular head that travels
 * around the perimeter continuously.
 */
export function ComposerShiningLine() {
  return (
    <div className="composer-shine-wrap" aria-hidden="true">
      <svg className="composer-shine-svg">
        <rect className="composer-shine-track" rx="26" ry="26" />
        <rect className="composer-shine-beam" rx="26" ry="26" pathLength="100" />
      </svg>
      <div className="composer-shine-head" />
    </div>
  );
}

function Composer({
  value, onChange, onSend, onStop, busy, focused, setFocused, textareaRef,
  onAttach, webSearch, onToggleWebSearch, voiceActive, onToggleVoice, onOpenSettings,
  offlineMode, attachments = [], onRemoveAttachment, onOpenIntegrations, getTranscript,
  imageMode, onImageMode,
}: {
  imageMode?: ImageMode | null;
  onImageMode?: (m: ImageMode | null) => void;
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  onStop?: () => void;
  busy: boolean;
  focused: boolean;
  setFocused: (b: boolean) => void;
  textareaRef?: React.RefObject<HTMLTextAreaElement>;
  onAttach: (a: Attachment[]) => void;
  webSearch: boolean;
  onToggleWebSearch: (b: boolean) => void;
  voiceActive: boolean;
  onToggleVoice: () => void;
  onOpenSettings?: () => void;
  /** Offline keeps recognition on the local Moonshine model. */
  offlineMode: boolean;
  attachments?: Attachment[];
  onRemoveAttachment?: (id: string) => void;
  onOpenIntegrations?: () => void;
  getTranscript?: () => string;
}) {
  /* The outline colours chosen in Settings → Appearance. */
  const outline = useOutline();
  const localRef = useRef<HTMLTextAreaElement>(null);
  const ta = textareaRef ?? localRef;

  /**
   * Dictated text lands at the caret, not at the end.
   *
   * That is what lets someone type and speak into the same buffer without one
   * clobbering the other (spec §7): the caret is wherever the user last put
   * it, so a spoken phrase inserts there and the caret moves past it.
   */
  const appendFinal = (text: string) => {
    /* A slide-to-cancel still lets the last phrase finish transcribing; its
       words must not land in the box the user just threw away. */
    if (discardDictation.current) return;
    const el = ta.current;
    const at = el && el.selectionStart != null ? el.selectionStart : value.length;
    const before = value.slice(0, at);
    const after = value.slice(at);
    const pad = before && !/\s$/.test(before) ? ' ' : '';
    const next = `${before}${pad}${text}${after}`;
    onChange(next);

    // Put the caret back after the words we just inserted, once React has
    // written the new value to the DOM.
    const caret = before.length + pad.length + text.length;
    requestAnimationFrame(() => {
      if (!el) return;
      el.selectionStart = el.selectionEnd = caret;
      el.scrollTop = el.scrollHeight;
    });
  };

  /* The phrase being spoken right now, shown faded after the settled text. */
  const [interim, setInterim] = useState('');
  const dictation = useDictation({ onFinal: appendFinal, onInterim: setInterim, offline: offlineMode });
  const { level } = useMicLevel(dictation.recording);
  const discardDictation = useRef(false);
  const valueAtDictation = useRef('');
  /* The pill keeps its own listening state; when dictation dies underneath it
     (mic refused, engine down) it is remounted, which closes the capsule. */
  const [pillKey, setPillKey] = useState(0);
  useEffect(() => {
    if (dictation.error) setPillKey((k) => k + 1);
  }, [dictation.error]);
  /* The canvas cannot read CSS variables, so the ink is resolved once here. */
  const pillInk = useMemo(() => {
    try {
      const v = getComputedStyle(document.documentElement).getPropertyValue('--text-primary').trim();
      return v || '#f5f5f5';
    } catch { return '#f5f5f5'; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pillKey]);

  /* Grow with the text up to 200px, then let it scroll. Measured from
     scrollHeight on every change rather than counting lines, which cannot
     know about wrapping. */
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [value, dictation.recording, ta]);

  const ready = value.trim().length > 0 || attachments.length > 0 || voiceActive;

  return (
    <div
      className={`composer cv-composer ${focused || voiceActive ? 'composer--focused' : ''} ${
        dictation.recording ? 'composer--recording' : ''
      }`}
    >
      {/* The travelling border.

          This was a WebGL shader (PulsatingBorder) until the glow came off
          it. Once softness, bloom and smoke were all zero the shader was
          drawing a plain hairline — a full GPU canvas, a ResizeObserver and
          a scroll listener, for something two masked gradients do. ShineBorder
          is that, in CSS, and it runs on the same three hues.

          `glow` is off for the same reason the shader's bloom was: this
          surface wants a line and nothing else. */}
      <ShineBorder
        className="composer-shine"
        shineColor={outline ?? ["#F9A8D4", "#FFFFFF", "#7DD3FC"]}
        style={outline ? undefined : { display: 'none' }}
        borderRadius={32}
        borderWidth={1}
        duration={9}
        glow={false}
      />
      {/* Dictation transcript above the input/footer */}
      {dictation.recording && !voiceActive && (
        <div className="cv-dictation-top" style={{ padding: '8px 12px 0 12px', color: 'var(--text-2, #a1a1aa)', fontSize: '14px', lineHeight: '1.5', whiteSpace: 'pre-wrap', wordBreak: 'break-word', transition: 'color 0.3s ease' }}>
          {value || interim ? (
            <span>
              {value}
              {interim && <span className="cv-interim">{value ? ' ' : ''}{interim}</span>}
            </span>
          ) : (
            <span style={{ opacity: 0.5, fontStyle: 'italic' }}>Listening...</span>
          )}
        </div>
      )}

      {voiceActive ? (
        <div className="composer-input flex flex-col justify-center min-h-[44px] py-2 px-3">
          <LiveWaveform active={!busy} processing={busy} level={level} height={26} barColor="var(--waveform-color, #FFF)" historySize={64} />
          {value && <div className="text-xs text-center text-muted-foreground mt-1 truncate">{value}</div>}
        </div>
      ) : (
        <div className="cv-input-stack">
          <AttachmentChips items={attachments} onRemove={(id) => onRemoveAttachment?.(id)} />
          {!dictation.recording && (
            <textarea
              ref={ta}
              className="composer-input"
              placeholder="Ask Sakhi anything, or type a follow-up..."
              rows={1}
              value={value}
              onChange={(e) => onChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  if (ready && !busy) onSend();
                }
              }}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              aria-label="Message Sakhi"
            />
          )}
        </div>
      )}

      {/* Throttled by the browser's own coalescing of live regions; the text
          only changes on a settled phrase, not on every interim word. */}
      <span className="sr-only" aria-live="polite">
        {dictation.recording ? value : ''}
      </span>

      {dictation.error && <div className="cv-voice-note is-warn">{dictation.error.message}</div>}

      <div className="composer-footer" style={{ alignItems: 'center' }}>
        <PlusMenu
          onAttach={onAttach}
          webSearch={webSearch}
          onToggleWebSearch={onToggleWebSearch}
          onOpenSettings={onOpenSettings}
          onOpenIntegrations={onOpenIntegrations}
          getTranscript={getTranscript}
          imageMode={imageMode}
          onImageMode={onImageMode}
        />

        {/* While dictating, the chat box itself becomes the waveform: the
            ElevenLabs live waveform in its static mode — mirrored frequency
            bars from the real microphone, fading at both edges — across the
            whole row. It turns into the gentle "processing" wave while a
            finished phrase is with the transcriber. */}
        {dictation.recording && (
          <div className="cv-live-wave" aria-hidden="true">
            <LiveWaveform
              active={dictation.recording && !dictation.transcribing}
              processing={dictation.transcribing}
              mode="static"
              height={40}
              barWidth={3}
              barGap={2}
              barRadius={1.5}
              fadeEdges
              fadeWidth={48}
              sensitivity={1.6}
              smoothingTimeConstant={0.85}
              historySize={120}
              barColor="var(--waveform-color, currentColor)"
            />
          </div>
        )}

        <div className="cv-composer-right">
          {/* Tap to dictate, or press and hold and let go to finish. While held,
              sliding left cancels and throws the words away. The pill itself
              is only the control — timer and stop — the waveform is drawn
              across the box beside it. */}
          <VoicePill
            key={pillKey}
            className="cv-voice-pill"
            reactive="simulated"
            waveform={false}
            mode="auto"
            size={38}
            shape="pill"
            openDuration={240}
            accentColor={pillInk}
            iconColor="var(--text-secondary, #a1a1aa)"
            background="transparent"
            ariaLabel={dictation.recording ? 'Stop dictating' : 'Dictate a message'}
            onStart={() => {
              discardDictation.current = false;
              valueAtDictation.current = value;
              if (!dictation.recording) void dictation.start();
            }}
            onStop={({ reason }) => {
              if (reason === 'cancel' || reason === 'escape') {
                discardDictation.current = true;
                onChange(valueAtDictation.current);
              }
              dictation.stop();
            }}
          />

          {!dictation.recording && (
            <>
              <button
                className={`btn-mic btn-voice-call ${voiceActive ? 'active' : ''}`}
                type="button"
                onClick={onToggleVoice}
                title="Hands-free voice mode"
                aria-label="Hands-free voice mode"
              >
                <AudioLines size={18} strokeWidth={1.75} />
              </button>
              {ready ? (
                <button
                  className="btn-send is-ready"
                  type="button"
                  onClick={onSend}
                  title="Send message"
                  aria-label="Send message"
                >
                  <Send size={17} strokeWidth={1.9} />
                </button>
              ) : busy && onStop ? (
                <button className="btn-send is-ready cv-send-stop" type="button" onClick={onStop} title="Stop" aria-label="Stop">
                  <Square size={14} fill="currentColor" />
                </button>
              ) : (
                <button
                  className="btn-send is-hidden"
                  type="button"
                  disabled
                  tabIndex={-1}
                  aria-hidden="true"
                  title="Send"
                  aria-label="Send message"
                >
                  <Send size={17} strokeWidth={1.9} />
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/* ─── VIEW ────────────────────────────────────────────────────────── */

const SUGGESTIONS = [
  { label: 'Open my browser', prompt: 'Open my web browser.' },
  { label: "What's my disk usage?", prompt: 'Check the disk usage on this computer.' },
  { label: 'Save a note', prompt: 'Save a file called notes.md in my workspace with a short checklist for today.' },
  { label: 'Copy something for me', prompt: 'Copy the text "Sakhi is running" to my clipboard.' },
];

import { LiquidGlassCard } from './components/ui/liquid-glass';
import { SelectionAssistant } from './selection/SelectionAssistant';
import VideoRail from './components/VideoRail';

export default function ChatView({
  messages, session, busy, startedAt, connected,
  chatInput, setChatInput, onSend, onStop, onPermission, onDismissNotice,
  logoSrc, textareaRef, composerFocused, setComposerFocused,
  voiceActive, onToggleVoice, onAttach, webSearch, onToggleWebSearch, onOpenSettings,
  offlineMode = false,
  attachments, onRemoveAttachment, onOpenIntegrations, getTranscript,
  imageMode, onImageMode,
  activeProject,
  bare,
  conversationId,
  model,
  provider,
  onOpenResearchDetail,
}: {
  imageMode?: ImageMode | null;
  onImageMode?: (m: ImageMode | null) => void;
  offlineMode?: boolean;
  messages: ChatMessageItem[];
  session: SessionState;
  busy: boolean;
  startedAt: number;
  connected: boolean;
  chatInput: string;
  setChatInput: (v: string) => void;
  onSend: (text?: string) => void;
  onStop: () => void;
  onPermission: (id: string, granted: boolean, remember: boolean) => void;
  onDismissNotice: (id: string) => void;
  logoSrc: string;
  textareaRef?: React.RefObject<HTMLTextAreaElement>;
  composerFocused: boolean;
  setComposerFocused: (b: boolean) => void;
  voiceActive: boolean;
  onToggleVoice: () => void;
  onAttach: (a: Attachment[]) => void;
  webSearch: boolean;
  onToggleWebSearch: (b: boolean) => void;
  onOpenSettings?: () => void;
  attachments?: Attachment[];
  onRemoveAttachment?: (id: string) => void;
  onOpenIntegrations?: () => void;
  getTranscript?: () => string;
  activeProject?: Project | null;
  /** Rendered inside a project workspace, which draws its own header and panel. */
  bare?: boolean;
  /** Which conversation a text selection belongs to. */
  conversationId?: string;
  /** Passed through so a contextual turn runs on the model the user picked. */
  model?: string;
  /** The backend provider id for that model. Without it the server falls back
      to its default, which is rarely the model the user is looking at. */
  provider?: string;
  onOpenResearchDetail?: (detail: any) => void;
}) {
  /* Whether the "Ask Sakhi" panel is docked. The chat column gives up width
     rather than being covered, so this has to be known out here. */
  const [ctxOpen, setCtxOpen] = useState(false);

  /* Whether the video rail found anything. Same bargain as the panel above:
     the thread gives up width rather than being covered, so the column has to
     be known out here where the layout is decided. */
  const [videoOpen, setVideoOpen] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(true);

  /* Follow the tail only while the user is already there — scrolling up to read
     during a long tool run must not be yanked back. */
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      setPinned(el.scrollHeight - el.scrollTop - el.clientHeight < 140);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (!pinned || !scrollRef.current) return;
    const el = scrollRef.current;
    let rId = requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(rId);
  }, [messages.length, session.response, session.toolOrder.length, session.permissions.length, busy, pinned]);

  const liveTools = useMemo(
    () => session.toolOrder.map((k) => session.tools[k]).filter(Boolean),
    [session.toolOrder, session.tools]
  );

  const [dismissedQuestion, setDismissedQuestion] = useState<string | null>(null);

  /* Reset dismissed question when a new turn starts or messages change */
  useEffect(() => {
    setDismissedQuestion(null);
  }, [messages.length]);

  /** Active question/clarification waiting for user input, shown above the chat bar in liquid glass */
  const activeClarify = useMemo(() => {
    if (busy) return null;
    const lastMsg = messages[messages.length - 1];
    if (lastMsg && lastMsg.sender === 'assistant' && lastMsg.choices && lastMsg.choices.length > 0) {
      if (dismissedQuestion && (dismissedQuestion === lastMsg.id || dismissedQuestion === (lastMsg.question ?? '__active__'))) {
        return null;
      }
      return { question: lastMsg.question, choices: lastMsg.choices, id: lastMsg.id };
    }
    if (session.clarify && session.clarify.choices?.length > 0) {
      if (dismissedQuestion && dismissedQuestion === (session.clarify.question ?? '__active__')) {
        return null;
      }
      return { question: session.clarify.question, choices: session.clarify.choices, id: '__session__' };
    }
    return null;
  }, [busy, messages, session.clarify, dismissedQuestion]);

  const empty = messages.length === 0;

  /**
   * The question the rail is about: the last thing the user said.
   *
   * Read off the thread rather than off the composer, so it changes once, when
   * the message is actually sent, instead of on every keystroke. The rail is
   * suppressed inside a project — a project thread is about the user's own
   * work, and a stranger's tutorial beside it is noise, not help.
   */
  const lastQuestion = useMemo(() => {
    if (activeProject) return '';
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].sender === 'user') return messages[i].text;
    }
    return '';
  }, [messages, activeProject]);

  /**
   * The user turns before it, oldest first.
   *
   * A follow-up like "i want them in order" names nothing searchable; the
   * backend resolves it against these. Capped at four — beyond that an older
   * subject is more likely to contaminate the query than to explain it.
   */
  const priorQuestions = useMemo(() => {
    if (activeProject) return [];
    const all = messages.filter((m) => m.sender === 'user').map((m) => m.text);
    return all.slice(0, -1).slice(-4);
  }, [messages, activeProject]);

  /* Stable across renders, so the rail's effect does not re-run on every
     streamed chunk of the answer next to it. */
  const onHasVideos = useCallback((has: boolean) => setVideoOpen(has), []);

  /* The live answer is drawn from a cursor that walks the received text at a
     steady rate, so provider chunking does not show as stutter. */
  const streamedResponse = useSmoothStream(session.response);

  const chatContent = (
    <>
      <div
        className="cv-scroll"
        ref={scrollRef}
        style={activeClarify ? ({ '--cv-composer-space': '280px' } as React.CSSProperties) : undefined}
      >
        <div className="cv-thread">
          {/* An empty thread was rendering literally nothing — a full frame of
              blank page above the composer. `SUGGESTIONS` and the `.cv-empty`
              styles were both already here and both unreferenced, so the
              opening state existed in the codebase but never on screen. Each
              chip sends a real prompt through the same path as typing it. */}
          {/* Messages render in the thread */}


          {messages.map((m, i) => {
            const prevUserMessage = i > 0 && messages[i - 1]?.sender === 'user' ? messages[i - 1].text : undefined;
            return m.sender === 'user' ? (
              <Message from="user" key={m.id}>
                <MessageContent from="user" variant="contained">
                  <Response variant="user">{m.text}</Response>
                </MessageContent>
              </Message>
            ) : (
              <AssistantMessage
                key={m.id}
                m={m}
                logoSrc={logoSrc}
                promptText={prevUserMessage}
                onRegenerate={(t) => onSend(t)}
                onOpenResearchDetail={onOpenResearchDetail}
              />
            );
          })}

          {/* ── the live turn ── */}
          {busy && (
            <div className="message-demo-lists w-full flex-shrink-0">
              <LiveActivity key={startedAt} session={session} startedAt={startedAt} activity={activityOf(session)} userPrompt={lastQuestion} />

              {/* The card only appears once there is something to put in it —
                  no empty bubble sitting under the status line. */}
              {(session.response || session.permissions.length > 0) && (
                <Message from="assistant">
                  <MessageAvatar src={logoSrc} fallback="SK" />
                  <MessageContent variant="flat" from="assistant">
                    {session.permissions.map((p) => (
                      <PermissionCard key={p.id} ask={p} onAnswer={onPermission} />
                    ))}

                    {session.response ? (
                      <>
                        <Response>
                          <Markdown text={streamedResponse} citations={citationsOf(session.research)} streaming />
                          <span className="cv-caret" aria-hidden />
                        </Response>
                        {session.crawl.mode === 'offline' && session.crawl.totalSources > 0 && (
                          <LocalMemoryIndicator totalSources={session.crawl.totalSources} offlineSources={session.crawl.offlineSources} />
                        )}
                      </>
                    ) : null}
                  </MessageContent>
                </Message>
              )}
            </div>
          )}

          <ComputerUseDebugger session={session} />
          {session.notices.length > 0 && (
            <div className="cv-notices">
              {session.notices.map((n) => (
                <div key={n.id} className={`cv-notice cv-notice--${n.level}`}>
                  <span>{n.message}</span>
                  <button onClick={() => onDismissNotice(n.id)} aria-label="Dismiss"><X size={12} /></button>
                </div>
              ))}
            </div>
          )}

          <div ref={bottomRef} />
        </div>
      </div>

      {/* The bar floats over the thread, so anything meant to sit above it has
          to travel with it. The offline notice was a static sibling of an
          absolutely-positioned bar: on a short thread the two resolved to the
          same few pixels and the pill landed across the bar's lit top edge.
          One dock holds both, and the stacking is ordinary flow again. */}
      <div className={`cv-composer-dock ${empty && !busy ? 'is-centered' : ''}`}>
        {empty && !busy && (
          <div className="cv-dock-hero-logo">
            <div className="cv-hero-logo-wrap">
              <img src={logoSrc} alt="Sakhi" className="cv-hero-logo" />
            </div>
          </div>
        )}
        {!connected && (
          <div className="cv-offline" role="status">
            <AlertTriangle size={13} />
            Sakhi can’t connect right now. Try reopening the app.
          </div>
        )}

        {/* Liquid Glass Question Card placed above the chat bar spanning chat bar width */}
        {activeClarify && (
          <QuestionCard
            question={activeClarify.question}
            choices={activeClarify.choices}
            onChoose={(label) => onSend(label)}
            onDismiss={() => setDismissedQuestion(activeClarify.id ?? activeClarify.question ?? '__active__')}
            docked={true}
          />
        )}

        <Composer
          value={chatInput}
          onChange={setChatInput}
          onSend={() => onSend()}
          onStop={onStop}
          busy={busy}
          focused={composerFocused}
          setFocused={setComposerFocused}
          textareaRef={textareaRef}
          onAttach={onAttach}
          webSearch={webSearch}
          onToggleWebSearch={onToggleWebSearch}
          voiceActive={voiceActive}
          onToggleVoice={onToggleVoice}
          onOpenSettings={onOpenSettings}
          offlineMode={offlineMode}
          attachments={attachments}
          onRemoveAttachment={onRemoveAttachment}
          onOpenIntegrations={onOpenIntegrations}
          getTranscript={getTranscript}
          imageMode={imageMode}
          onImageMode={onImageMode}
        />
      </div>
    </>
  );

  /**
   * The thread and the contextual panel, side by side.
   *
   * The thread keeps its own column even when the panel is closed, so opening
   * one changes only the column's width — not what kind of box the composer
   * and the scroll region live in. Making `.cv-root` itself the flex row would
   * have turned the composer into a third column.
   */
  const body = (
    <>
      <div className="cv-chat-col">{chatContent}</div>
      {/* Hidden while the selection panel is docked: two rails either side of
          a 400px thread leaves no thread. */}
      {!ctxOpen && (
        <VideoRail question={lastQuestion} prior={priorQuestions} onHasVideos={onHasVideos} />
      )}
      <SelectionAssistant
        conversationId={conversationId ?? 'local'}
        projectId={activeProject?.id ?? null}
        model={model}
        provider={provider}
        onPermission={onPermission}
        onOpenChange={setCtxOpen}
      />
    </>
  );

  if (activeProject && !bare) {
    return (
      <div className="cv-project-root">
        <div className="cv-project-header">
          <h2>{activeProject.name}</h2>
          {activeProject.description && <span>{activeProject.description}</span>}
        </div>
        <div className="cv-project-body">
          <div
            className={`cv-root ${ctxOpen ? 'cv-root--ctx-open' : ''} ${videoOpen ? 'cv-root--video-open' : ''}`}
            style={{ flex: 1 }}
          >
            {body}
          </div>
          <div className="cv-project-sidebar">
            <h3>Project Details</h3>
            <p><strong>Path:</strong> {activeProject.rootPath || 'None'}</p>
            {activeProject.instructions && (
              <div className="cv-project-instructions">
                <h4>Instructions</h4>
                <p>{activeProject.instructions}</p>
              </div>
            )}
            <div className="cv-project-rag">
              <HardDrive size={14} /> Memory Isolated
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`cv-root ${ctxOpen ? 'cv-root--ctx-open' : ''} ${videoOpen ? 'cv-root--video-open' : ''}`}>
      {body}
    </div>
  );
}
