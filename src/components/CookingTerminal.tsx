import React, { memo, useEffect, useMemo, useState } from 'react';
import { ArrowRight, CheckCircle2, Timer, XCircle } from 'lucide-react';
import { MorphingText } from '@/registry/magicui/morphing-text';
import { fmtSecs, stepTimings, type SessionState } from '../events';
import './CookingTerminal.css';

interface CookingTerminalProps {
  session: SessionState;
  startedAt?: number;
  onStop?: () => void;
  userPrompt?: string;
  model?: string;
}

interface ProcessStep {
  id: string;
  command: string;
  status: 'ok' | 'fail' | 'running';
}

/**
 * What the status line should say, read off the actual request.
 *
 * It used to cycle the same six words — "Cooking / Doing / Analyzing /
 * Reasoning / Searching / Synthesizing" — for every turn, so "Analyzing"
 * showed up while answering "hi" and "Searching" showed up when nothing had
 * been searched. The phrases are picked from what was asked and what the
 * session is actually doing, most specific signal first.
 */
const PHRASES: { test: RegExp; texts: string[] }[] = [
  {
    test: /\b(analy[sz]e|analy[sz]is|compare|evaluate|assess|audit|insights?|trends?|statistics?|correlat\w*|breakdown|break down|summari[sz]e|dataset|csv|spreadsheet|these numbers|this data)\b/i,
    texts: ["Processing...", "Analysing...", "Reading data...", "Drawing conclusions..."],
  },
  {
    test: /\b(code|debug|bug|stack ?trace|refactor|function|script|compile|typescript|python|implement)\b/i,
    texts: ["Processing...", "Reading code...", "Working it through...", "Writing code..."],
  },
  {
    test: /\b(write|draft|compose|rewrite|essay|email|blog|article|story|poem|caption)\b/i,
    texts: ["Processing...", "Drafting...", "Writing...", "Polishing..."],
  },
  {
    test: /\b(plan|schedule|organi[sz]e|itinerary|roadmap|agenda|steps|checklist|timeline)\b/i,
    texts: ["Processing...", "Planning...", "Sequencing...", "Working out order..."],
  },
  {
    test: /\b(search|look ?up|latest|news|headlines|who is|what is happening|tell me|who|what|where|when|why|how)\b/i,
    texts: ["Processing...", "Searching...", "Reading sources...", "Synthesising..."],
  },
  {
    test: /\b(translate|summar\w*|explain|teach|what does|meaning of|define)\b/i,
    texts: ["Processing...", "Reading it...", "Working it out...", "Putting it plainly..."],
  },
];

/** Anything short and conversational deserves a short verb, not a pipeline. */
const QUICK_TEXTS = ["Processing...", "Thinking..."];
const DEFAULT_TEXTS = ["Processing...", "Thinking...", "Working..."];

export function phrasesFor(prompt: string | undefined, session: SessionState): string[] {
  const searching = Boolean(session.crawl?.query) || Boolean(session.crawl?.sources?.length);
  if (searching) {
    return ["Processing...", "Reading sources...", "Cross-checking...", "Synthesising..."];
  }
  if (session.toolOrder?.length) {
    return ["Processing...", "Running tools...", "Working...", "Synthesising..."];
  }

  const text = (prompt ?? '').trim();
  if (!text) return DEFAULT_TEXTS;

  for (const { test, texts } of PHRASES) {
    if (test.test(text)) return texts;
  }

  /* A greeting or a one-liner does not need a four-stage story told about it. */
  if (text.length < 40 && text.split(/\s+/).length <= 6) return QUICK_TEXTS;

  return DEFAULT_TEXTS;
}

/** Wall time since the request was sent, ticking while the turn runs. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

export const CookingTerminal: React.FC<CookingTerminalProps> = memo(({
  session,
  userPrompt,
  startedAt,
}) => {
  const now = useNow(Boolean(startedAt));
  const timings = startedAt ? stepTimings(session.stages, startedAt, now, session.respondedAt) : [];
  // All things are inside the cooking trigger. When clicked, reveals background processes.
  const [isExpanded, setIsExpanded] = useState(false);

  const cookingTexts = useMemo(
    () => phrasesFor(userPrompt, session),
    [userPrompt, session.crawl?.query, session.crawl?.sources?.length, session.toolOrder?.length]
  );

  // Extract unique website logos being crawled
  const crawledSites = useMemo(() => {
    const map = new Map<string, { domain: string; url: string; faviconUrl: string }>();

    // 1. From session.crawl.sources
    (session.crawl?.sources || []).forEach((src) => {
      if (src.domain && !map.has(src.domain)) {
        map.set(src.domain, {
          domain: src.domain,
          url: src.url || '',
          faviconUrl: src.favicon_url || `https://www.google.com/s2/favicons?domain=${src.domain}&sz=32`,
        });
      }
    });

    // 2. From session.crawl.offlineSources
    (session.crawl?.offlineSources || []).forEach((u) => {
      try {
        const domain = new URL(u).hostname;
        if (domain && !map.has(domain)) {
          map.set(domain, {
            domain,
            url: u,
            faviconUrl: `https://www.google.com/s2/favicons?domain=${domain}&sz=32`,
          });
        }
      } catch {}
    });

    // 3. From session.tools (extract any domain mentions in research/browser tools)
    Object.values(session.tools || {}).forEach((t) => {
      const msg = `${t.title || ''} ${t.message || ''}`;
      const domainMatches = msg.match(/\b([a-zA-Z0-9-]+\.(?:com|org|io|net|edu|gov|co|ai|dev|app|in))\b/g);
      if (domainMatches) {
        domainMatches.forEach((d) => {
          if (!map.has(d)) {
            map.set(d, {
              domain: d,
              url: `https://${d}`,
              faviconUrl: `https://www.google.com/s2/favicons?domain=${d}&sz=32`,
            });
          }
        });
      }
    });

    return Array.from(map.values());
  }, [session.crawl?.sources, session.crawl?.offlineSources, session.tools]);

  // Derive steps from real session
  const steps: ProcessStep[] = useMemo(() => {
    const list: ProcessStep[] = [];

    /* Only steps that actually happened. "initializing agent runtime
       pipeline" and "checking workspace tools & memory store" used to head
       this list on every turn, whether or not anything of the kind ran. */

    if (userPrompt) {
      list.push({
        id: 'step-prompt',
        command: `parse_intent "${userPrompt.slice(0, 32)}${userPrompt.length > 32 ? '...' : ''}"`,
        status: 'ok',
      });
    }

    if (session.agent && session.agent !== 'planner') {
      list.push({
        id: 'step-agent',
        command: `assign_agent ${session.agent}`,
        status: 'ok',
      });
    }

    // Stages from session
    session.stages.forEach((st, idx) => {
      const isLast = idx === session.stages.length - 1 && !session.response;
      list.push({
        id: `stage-${idx}`,
        command: `stage:${st.stage.toLowerCase().replace(/\s+/g, '_')} ${st.description ? `(${st.description})` : ''}`,
        status: isLast ? 'running' : 'ok',
      });
    });

    // Crawl & Web Search steps
    if (session.crawl && session.crawl.mode) {
      if (session.crawl.query) {
        list.push({
          id: 'step-crawl-query',
          command: `search_web "${session.crawl.query}"`,
          status: session.crawl.phase === 'complete' ? 'ok' : 'running',
        });
      }
      session.crawl.sources?.forEach((src, sIdx) => {
        list.push({
          id: `step-source-${sIdx}`,
          command: `extract [${src.domain || 'source'}] ${src.url ? `(${src.url.slice(0, 36)}...)` : ''}`,
          status: src.success === false ? 'fail' : 'ok',
        });
      });
    }

    // Tools from session
    session.toolOrder.forEach((k, idx) => {
      const tool = session.tools[k];
      if (!tool) return;
      list.push({
        id: `tool-${k}-${idx}`,
        command: `exec tool:${tool.tool} [${tool.title || tool.tool}]`,
        status: tool.status === 'failed' ? 'fail' : tool.status === 'running' ? 'running' : 'ok',
      });
    });

    // Thoughts
    if (session.thinking.trim()) {
      list.push({
        id: 'step-thought',
        command: `thought: "${session.thinking.trim().slice(0, 48)}..."`,
        status: 'ok',
      });
    }

    // Response generation
    if (session.response) {
      list.push({
        id: 'step-stream',
        command: 'stream_tokens synthesizing response...',
        status: 'running',
      });
    }

    return list;
  }, [session.stages, session.crawl, session.tools, session.toolOrder, session.thinking, session.response, userPrompt]);

  return (
    <div className="cooking-terminal-raw">
      {/* ─── Clickable Cooking Row (Compact Pill, Morphing Text, Overlapping Logos, No Gap) ─── */}
      <button
        type="button"
        id="cooking-trigger-btn"
        className="cooking-trigger-btn"
        onClick={() => setIsExpanded((prev) => !prev)}
        title={isExpanded ? 'Click to collapse background processing' : 'Click to show background processing'}
      >
        {/* Compact 3D Rotating Rings Loader (Preserved untouched) */}
        <div className="cooking-loader-mini" aria-hidden="true">
          <div className="inner one" />
          <div className="inner two" />
          <div className="inner three" />
        </div>

        {/* Status line, phrased from the request itself */}
        <div className="cooking-morph-wrap">
          <MorphingText
            texts={cookingTexts}
            cooldownTime={12}
            morphTime={2.2}
            className="cooking-morph-text"
          />
        </div>

        {/* How long this has taken, right beside what it is doing. */}
        {startedAt ? <span className="cooking-elapsed">{fmtSecs(Math.max(0, now - startedAt))}</span> : null}

        {/* ── Overlapping Crawled Website Logos Side-by-Side ── */}
        {crawledSites.length > 0 && (
          <div
            className="cooking-crawled-logos-inline"
            title={`Crawling ${crawledSites.length} website${crawledSites.length === 1 ? '' : 's'}`}
          >
            {crawledSites.slice(0, 7).map((site, i) => (
              <span
                key={site.domain}
                className="crawled-logo-badge"
                title={site.domain}
                style={{
                  '--stagger': i,
                  zIndex: 20 - i,
                  marginLeft: i === 0 ? 0 : -6,
                  animationDelay: `${Math.min(i, 6) * 55}ms`,
                } as React.CSSProperties}
              >
                <img
                  src={site.faviconUrl}
                  alt={site.domain}
                  className="crawled-logo-img"
                  onError={(e) => {
                    const target = e.currentTarget;
                    if (!target.dataset.fallback) {
                      target.dataset.fallback = '1';
                      target.src = `https://icons.duckduckgo.com/ip3/${site.domain}.ico`;
                    } else {
                      target.style.display = 'none';
                    }
                  }}
                />
              </span>
            ))}
            {crawledSites.length > 7 && (
              <span
                className="crawled-logo-badge crawled-logo-more"
                style={{ zIndex: 10, marginLeft: -6 }}
              >
                +{crawledSites.length - 7}
              </span>
            )}
          </div>
        )}

        {/* Opens the background steps; turns to point down when they are open. */}
        <ArrowRight size={13} strokeWidth={2.2} className={`cooking-chevron-arrow ${isExpanded ? 'is-expanded' : ''}`} aria-hidden="true" />
      </button>

      {/* ─── Background Processes (Shown Only When Clicked, in Grey, No Card) ─── */}
      {isExpanded && (
        <div className="cooking-steps-expanded" id="cooking-steps-expanded">
          {timings.length > 0 && (
            <div className="cooking-step-row cooking-step-times">
              <Timer size={13} className="cooking-tick-icon" />
              <span className="cooking-step-cmd">
                {timings.map((t) => `${t.label} ${fmtSecs(t.ms)}`).join('  ·  ')}
              </span>
            </div>
          )}
          {steps.map((step) => (
            <div key={step.id} className="cooking-step-row">
              {step.status === 'ok' && (
                <CheckCircle2 size={13} className="cooking-tick-icon" />
              )}
              {step.status === 'fail' && (
                <XCircle size={13} className="cooking-fail-icon" />
              )}
              {step.status === 'running' && (
                <span className="cooking-step-dot" />
              )}
              <span className="cooking-step-cmd">{step.command}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});

CookingTerminal.displayName = 'CookingTerminal';
