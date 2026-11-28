import { useEffect, useId, useMemo, useState } from 'react';
import { ArrowRight, ChevronDown, ChevronRight, ExternalLink, Globe } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { SessionState } from '../events';
import { ROSTER } from '../agentRoster';
import { colorOf, useAgentColors } from '../agentColors';
import PixelFace from './ui/PixelFace';
import { ShimmeringText } from './ui/shimmering-text';
import './LiveActivity.css';

interface DisplaySource {
  id: string;
  url: string;
  domain: string;
  favicon?: string;
  title?: string;
  success?: boolean;
}

function SourceFavicon({ src }: { src: DisplaySource }) {
  const [failed, setFailed] = useState(false);
  const iconUrl =
    !failed &&
    (src.favicon || (src.domain ? `https://www.google.com/s2/favicons?domain=${src.domain}&sz=64` : undefined));

  return (
    <span className="la-avatar-icon" aria-hidden="true">
      {iconUrl ? (
        <img
          src={iconUrl}
          alt={src.domain}
          loading="lazy"
          onError={() => setFailed(true)}
        />
      ) : (
        <Globe size={13} />
      )}
    </span>
  );
}

interface ClaudeStep {
  id: string;
  prefix: string; // e.g. "Adding a task", "Running tool", "Crawling source", "Reasoning"
  title: string;
  detail?: string;
  sources?: DisplaySource[];
}

export default function LiveActivity({
  session,
  startedAt,
  activity,
  userPrompt,
}: {
  session: SessionState;
  startedAt: number;
  activity: { label: string; detail?: string; progress?: number };
  userPrompt?: string;
}) {
  const [open, setOpen] = useState(false);
  const [expandedStepId, setExpandedStepId] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const panelId = useId();
  const agentOverrides = useAgentColors();

  // Wall-clock elapsed duration timer
  useEffect(() => {
    const start = session.startedAt ?? startedAt ?? Date.now();
    const update = () => setElapsed(Math.max(0, Math.round((Date.now() - start) / 1000)));
    update();
    const interval = window.setInterval(update, 1000);
    return () => window.clearInterval(interval);
  }, [session.startedAt, startedAt]);

  // Extract crawled web sources from crawl state or research package
  const crawledSources = useMemo<DisplaySource[]>(() => {
    const map = new Map<string, DisplaySource>();

    // Sources from live crawler
    if (session.crawl?.sources?.length) {
      for (const s of session.crawl.sources) {
        if (!s.domain) continue;
        const domain = s.domain.toLowerCase();
        map.set(domain, {
          id: s.id || domain,
          url: s.url || `https://${domain}`,
          domain,
          favicon: s.favicon_url,
          title: domain,
          success: s.success,
        });
      }
    }

    // Sources from completed research package
    if (session.research?.sources?.length) {
      for (const r of session.research.sources) {
        if (!r.domain) continue;
        const domain = r.domain.toLowerCase();
        if (!map.has(domain)) {
          map.set(domain, {
            id: r.id || domain,
            url: r.url || `https://${domain}`,
            domain,
            favicon: r.favicon,
            title: r.title || domain,
            success: r.retrieval !== 'failed',
          });
        }
      }
    }

    return Array.from(map.values());
  }, [session.crawl, session.research]);

  // Auto-detect whether the prompt/session represents a research task
  const isResearchIntent = useMemo(() => {
    if (session.agent === 'research' || session.crawl.mode === 'online' || (session.crawl?.sources && session.crawl.sources.length > 0)) {
      return true;
    }
    if (session.toolOrder.some((k) => /research|search|crawl|fetch|browser|web/i.test(session.tools[k]?.tool || ''))) {
      return true;
    }
    if (/research|search|sources|cross-check|crawling|crawl|fetching|web/i.test(activity.label || '') ||
        /research|search|sources|cross-check|crawling|crawl|fetching|web/i.test(activity.detail || '')) {
      return true;
    }
    if (userPrompt && /\b(who|what|where|when|why|how|list|latest|recent|news|movies?|film|release|watch|paper|find|search|crawl|research|check|compare|history|summary|recommend|explain|phase)\b/i.test(userPrompt)) {
      return true;
    }
    return false;
  }, [session.agent, session.crawl.mode, session.crawl.sources, session.toolOrder, session.tools, activity.label, activity.detail, userPrompt]);

  const agents = session.agentTrail?.length
    ? session.agentTrail.map((a) => a.agent)
    : session.agent
    ? [session.agent]
    : isResearchIntent
    ? ['planner' as const]
    : ['planner' as const];

  const label = session.permissions.length
    ? 'Waiting for your permission'
    : session.crawl.phase === 'searching'
    ? 'Searching the web'
    : session.crawl.phase === 'fetching'
    ? 'Reading web pages'
    : activity.label === 'Connecting'
    ? 'Getting ready'
    : activity.label === 'Automating'
    ? 'Working on your request'
    : activity.label === 'Determining'
    ? 'Choosing a model'
    : activity.label === 'Routing'
    ? 'Choosing an agent'
    : activity.label === 'Reasoning'
    ? 'Thinking through your request'
    : activity.label === 'Analyzing'
    ? 'Checking the details'
    : activity.label === 'Writing'
    ? 'Writing your reply'
    : activity.label || 'Working on your request';

  const mood = session.permissions.length
    ? 'waiting'
    : /reading|cross-check/i.test(label)
    ? 'reading'
    : isResearchIntent
    ? 'researching'
    : /working|automating|writing/i.test(label)
    ? 'working'
    : 'thinking';

  const readCount = crawledSources.filter((s) => s.success === true).length;
  const agentName = (name: string) => {
    const found = ROSTER.find((r) => r.name === name);
    if (found) return found.name === 'planner' ? 'General agent' : `${found.title} agent`;
    return `${String(name).replace(/^custom-/, '').replace(/-/g, ' ')} agent`;
  };

  // Header action text matching Image 2 ("Updating tasks", "Searching web", etc.)
  const activeActionText =
    session.crawl.phase === 'searching'
      ? 'Searching web'
      : session.crawl.phase === 'fetching'
      ? 'Reading web pages'
      : activity.label === 'Reasoning'
      ? 'Reasoning'
      : activity.label === 'Writing'
      ? 'Writing response'
      : 'Updating tasks';

  // Build the list of discrete tasks/steps for Claude drawer (Image 2 style)
  const claudeSteps = useMemo<ClaudeStep[]>(() => {
    const list: ClaudeStep[] = [];

    // 1. Backend stages
    if (session.stages?.length) {
      for (const st of session.stages) {
        if (/Completed|Selecting Model/i.test(st.stage)) continue;
        list.push({
          id: `stage-${st.stage}-${st.at}`,
          prefix: /research|plan|search/i.test(st.stage) ? 'Adding a task' : 'Executing task',
          title: st.description && st.description !== 'On it' ? st.description : st.stage,
        });
      }
    }

    // 2. Tool invocations
    if (session.toolOrder?.length) {
      for (const k of session.toolOrder) {
        const t = session.tools[k];
        if (!t) continue;
        const isCrawl = /research|search|browser|crawl|fetch/i.test(t.tool);
        list.push({
          id: `tool-${k}`,
          prefix: isCrawl ? 'Crawling source' : 'Running tool',
          title: t.title || t.tool,
          detail: t.message || t.error || (t.status === 'running' ? 'Active execution in progress...' : undefined),
        });
      }
    }

    // 3. Crawled sources
    if (crawledSources.length > 0) {
      list.push({
        id: 'sources-crawled',
        prefix: 'Crawled sources',
        title: `Crawl source pages for ${userPrompt ? `"${userPrompt.slice(0, 48)}"` : 'query'} (${crawledSources.length} sources)`,
        sources: crawledSources,
      });
    }

    // 4. Reasoning
    if (session.thinking) {
      list.push({
        id: 'thinking-trace',
        prefix: 'Reasoning',
        title: 'Structuring response and synthesizing details',
        detail: session.thinking,
      });
    }

    // 5. Default initial task matching Image 2 ("Adding a task Crawl source pages...")
    if (list.length === 0) {
      const taskGoal = userPrompt
        ? userPrompt.length > 60
          ? `${userPrompt.slice(0, 58)}...`
          : userPrompt
        : 'the top sources and honorable mentions';
      list.push({
        id: 'initial-task',
        prefix: 'Adding a task',
        title: isResearchIntent
          ? `Crawl source pages for ${taskGoal}`
          : `Execute plan for ${taskGoal}`,
        detail: isResearchIntent
          ? 'Discovering and extracting primary web sources, timelines, and phase records.'
          : 'Processing instructions and preparing execution pipeline.',
      });
    }

    return list;
  }, [session.stages, session.toolOrder, session.tools, crawledSources, session.thinking, userPrompt, isResearchIntent]);

  return (
    <section className={`live-activity ${open ? 'is-open' : ''}`} aria-label="Sakhi's current activity">
      {/* Animated character avatar on the left: static outer shell, expressive gestures in visor */}
      <div className="la-avatar-col">
        {/* Animated two-dots + question-mark floating above loading animation with 5s delay cycle */}
        <div className="la-thinking-bubble" aria-hidden="true">
          <span className="la-bubble-dot dot-1" />
          <span className="la-bubble-dot dot-2" />
          <span className="la-bubble-qmark">?</span>
        </div>
        <PixelFace mood={mood} size={44} />
      </div>

      <div className="la-body-col">
        {/* TOP ROW: Processing/thinking pill with arrow on right side + Overlapping logos stack beside it */}
        <div className="la-primary-row">
          <button
            type="button"
            className="la-action-toggle la-processing-pill"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((v) => !v)}
            title={open ? 'Hide background process' : 'View background process'}
          >
            <AnimatePresence mode="wait">
              <motion.span
                key={label}
                className="la-shimmer-holder"
                initial={{ opacity: 0, y: 5 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -5 }}
                transition={{ duration: 0.24 }}
              >
                <ShimmeringText text={`${label}...`} duration={2.2} className="la-shimmer-text" />
              </motion.span>
            </AnimatePresence>

            <span className={`la-chevron-box is-right ${open ? 'is-open' : ''}`}>
              <ChevronRight size={14} className="la-chevron-icon" aria-hidden="true" />
            </span>
          </button>

          {/* OVERLAPPING CRAWLED LOGOS STACK: Only logos shown side-by-side, half-overlapping */}
          {crawledSources.length > 0 && (
            <div className="la-logo-stack-row" aria-label="Web sources visited">
              <div className="la-logo-stack">
                {crawledSources.slice(0, 6).map((src, index) => (
                  <a
                    key={src.id || src.domain}
                    href={src.url}
                    target="_blank"
                    rel="noreferrer"
                    className={`la-logo-avatar ${src.success === true ? 'is-read' : src.success === false ? 'is-failed' : 'is-reading'}`}
                    style={{
                      zIndex: 10 - index,
                      animationDelay: `${index * 50}ms`,
                    }}
                    title={`${src.domain}${src.success === true ? ' · Read' : src.success === false ? ' · Unavailable' : ' · Crawling...'}`}
                    aria-label={`Open ${src.domain}`}
                  >
                    <SourceFavicon src={src} />
                  </a>
                ))}
                {crawledSources.length > 6 && (
                  <span
                    className="la-logo-overflow"
                    style={{ zIndex: 3 }}
                    title={`${crawledSources.length} total sources`}
                  >
                    +{crawledSources.length - 6}
                  </span>
                )}
              </div>
              <span className="la-crawl-count-pill">
                {readCount > 0 ? `${readCount}/${crawledSources.length} read` : `${crawledSources.length} read`}
              </span>
            </div>
          )}
        </div>

        {/* BELOW WORKING ON REQUEST: Agent allocation shown cleanly WITHOUT bot icon */}
        <div className="la-allocation-row" aria-label="Agent allocation">
          <span className="la-alloc-prefix">Assigned to</span>
          <div className="la-agent-trail">
            {agents.map((agent, index) => {
              const colors = colorOf(agent, agentOverrides);
              return (
                <span key={`${agent}-${index}`} className="la-agent-pill">
                  {index > 0 && <ArrowRight size={10} className="la-trail-arrow" aria-hidden="true" />}
                  <span className="la-agent-dot" style={{ backgroundColor: colors[1] || '#8b5cf6' }} />
                  <b className="la-agent-title">{agentName(agent)}</b>
                </span>
              );
            })}
          </div>
        </div>

        {/* CLAUDE BACKGROUND PROCESS DRAWER: Matching Image 2 */}
        {open && (
          <div id={panelId} className="claude-task-drawer">
            {/* Header pill matching Image 2: "••• Updating tasks 8s v" */}
            <div
              className="claude-drawer-header"
              role="button"
              tabIndex={0}
              onClick={() => setOpen((v) => !v)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setOpen((v) => !v);
                }
              }}
              aria-label="Toggle task drawer"
            >
              <div className="claude-header-left">
                <span className="claude-header-dots" aria-hidden="true">
                  <span className="claude-dot" />
                  <span className="claude-dot" />
                  <span className="claude-dot" />
                </span>
                <span className="claude-header-action">{activeActionText}</span>
              </div>
              <div className="claude-header-right">
                <span className="claude-header-time">{elapsed}s</span>
                <ChevronDown size={14} className="claude-header-chevron" aria-hidden="true" />
              </div>
            </div>

            {/* List of clean step cards matching Image 2 */}
            <div className="claude-steps-list">
              {claudeSteps.map((step) => {
                const isExpanded = expandedStepId === step.id;
                const hasDetail = Boolean(step.detail || step.sources?.length);

                return (
                  <div key={step.id} className={`claude-step-card ${isExpanded ? 'is-expanded' : ''}`}>
                    <div
                      className="claude-step-main"
                      role={hasDetail ? 'button' : undefined}
                      tabIndex={hasDetail ? 0 : undefined}
                      onClick={() => hasDetail && setExpandedStepId(isExpanded ? null : step.id)}
                      onKeyDown={(e) => {
                        if (hasDetail && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          setExpandedStepId(isExpanded ? null : step.id);
                        }
                      }}
                    >
                      <div className="claude-step-left">
                        <span className="claude-step-prefix">{step.prefix}</span>
                        <span className="claude-step-title">{step.title}</span>
                      </div>
                      <div className="claude-step-right">
                        {hasDetail && (
                          <ChevronRight
                            size={13}
                            className={`claude-step-chevron ${isExpanded ? 'is-open' : ''}`}
                            aria-hidden="true"
                          />
                        )}
                      </div>
                    </div>

                    {/* Expandable step detail */}
                    {isExpanded && step.detail && (
                      <div className="claude-step-detail">
                        <pre className="claude-step-pre">{step.detail}</pre>
                      </div>
                    )}

                    {/* Expandable crawled sources links */}
                    {isExpanded && step.sources && step.sources.length > 0 && (
                      <div className="claude-step-sources">
                        {step.sources.map((src) => (
                          <a
                            key={src.id || src.domain}
                            href={src.url}
                            target="_blank"
                            rel="noreferrer"
                            className="claude-step-source-item"
                          >
                            <SourceFavicon src={src} />
                            <span className="claude-source-domain">{src.domain.replace(/^www\./, '')}</span>
                            <ExternalLink size={10} className="claude-source-ext" />
                          </a>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
