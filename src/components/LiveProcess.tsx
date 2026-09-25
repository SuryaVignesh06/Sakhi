import React, { memo } from 'react';
import CallChip, { type CallChipIcon, type CallChipStatus } from './reactbits/CallChip';
import { CookingTerminal } from './CookingTerminal';
import { AgentAssign } from './AgentAssign';
import type { SessionState, ToolCall } from '../events';
import './LiveProcess.css';

/**
 * What Sakhi is doing while a turn runs.
 *
 * The agent that took the job (the picker that folds into a chip), then the
 * loader with its morphing "Thinking… / Processing…" status and the › arrow
 * that opens the background steps, then one chip per tool call, which fills
 * while the tool runs, washes green when it lands and shakes red when it
 * fails.
 *
 * Every word comes from an event the backend actually sent. The old view
 * printed "initializing agent runtime pipeline" on every turn whether or not
 * anything like that happened; this one prints nothing it cannot point at.
 */

const TOOL_ICON: Record<string, CallChipIcon> = {
  terminal: 'terminal',
  apps: 'terminal',
  filesystem: 'file',
  files: 'file',
  clipboard: 'file',
  memory: 'file',
  browser: 'search',
  research: 'search',
  media: 'edit',
  desktop: 'edit',
};

/** Roughly how long each tool takes, so the fill runs at a believable pace. */
const TOOL_EXPECTED: Record<string, number> = {
  browser: 6000,
  research: 9000,
  filesystem: 2500,
  desktop: 2500,
  terminal: 4000,
};

const chipStatus = (t: ToolCall): CallChipStatus =>
  t.status === 'failed' ? 'error' : t.status === 'completed' ? 'done' : 'running';


export const LiveProcess: React.FC<{ session: SessionState; userPrompt?: string; startedAt?: number }> = memo(({ session, userPrompt, startedAt }) => {
  const tools = session.toolOrder.map((k) => session.tools[k]).filter(Boolean);

  return (
    <div className="lp-root" aria-live="polite">
      <AgentAssign
        agent={session.agent}
        working={!session.response}
        prompt={userPrompt}
        crawlSourcesCount={session.crawl?.sources?.length}
      />
      {/* The loader, the status that morphs between "Thinking…" and
          "Processing…", what is happening this instant, and the › arrow that
          opens the background steps. */}
      <CookingTerminal session={session} userPrompt={userPrompt} startedAt={startedAt} />

      {tools.length > 0 && (
        <div className="lp-chips">
          {tools.map((t) => (
            <CallChip
              key={t.tool + t.startedAt}
              icon={TOOL_ICON[t.tool] ?? 'terminal'}
              name={t.title || t.tool}
              argument={(t.error || t.message || '').slice(0, 48)}
              status={chipStatus(t)}
              expectedMs={TOOL_EXPECTED[t.tool] ?? 3000}
              size={30}
              radius={15}
              color="var(--text-primary, #f5f5f5)"
              surfaceColor="var(--bg-elevated, #1c1c1f)"
              progressColor="var(--text-primary, #f5f5f5)"
              progressOpacity={0.08}
              doneColor="#22c55e"
              errorColor="#ef4444"
              washOpacity={0.14}
              shake={6}
              showTimer
            />
          ))}
        </div>
      )}
    </div>
  );
});

LiveProcess.displayName = 'LiveProcess';
