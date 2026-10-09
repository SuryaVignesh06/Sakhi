import { memo, useEffect, useState } from 'react';
import {
  Check, Clipboard, Code2, Eye, FolderOpen, Globe, HardDrive, Lock, Monitor,
  Search, Shield, ShieldAlert, Sparkles, TerminalSquare, Wrench, Zap,
} from 'lucide-react';
import type { PermissionAsk } from './events';

/**
 * The consent prompt shown before a tool touches the machine.
 *
 * Lives in its own module because two places render it: the main thread and
 * the contextual "Ask Sakhi" panel. Importing it from ChatView made the cycle
 * ChatView → SelectionAssistant → ContextPanel → ChatView, which works only by
 * accident of evaluation order — one reordered import away from a
 * `PermissionCard is not defined` at first paint.
 *
 * There must be exactly one of these. A contextual turn can run a tool, and a
 * second copy of the prompt would eventually drift from this one in what it
 * says it is asking permission for.
 *
 * Everything shown comes from the security gateway — which agent asked, the
 * real operation, what it touches, why it is asking — not from the model's
 * description of what it wants to do. Clicking Allow approves that exact
 * action once; the backend checks it again before running it.
 */

const TOOL_ICON: Record<string, typeof Wrench> = {
  browser: Globe,
  desktop: Monitor,
  terminal: TerminalSquare,
  clipboard: Clipboard,
  files: FolderOpen,
  filesystem: FolderOpen,
  memory: HardDrive,
  coding: Code2,
  research: Search,
  vision: Eye,
  automation: Zap,
  planner: Sparkles,
};

export const iconFor = (name: string) => TOOL_ICON[name] ?? Wrench;

const RISK_LABEL: Record<string, string> = { low: 'Low risk', medium: 'Medium risk', high: 'High risk' };

/** Seconds left on the card. An unanswered card is a no, so the clock is shown. */
function useCountdown(expiresAt?: number): number | null {
  const [left, setLeft] = useState<number | null>(() =>
    expiresAt ? Math.max(0, Math.round((expiresAt - Date.now()) / 1000)) : null);
  useEffect(() => {
    if (!expiresAt) return;
    const t = setInterval(() => setLeft(Math.max(0, Math.round((expiresAt - Date.now()) / 1000))), 1000);
    return () => clearInterval(t);
  }, [expiresAt]);
  return left;
}

export const PermissionCard = memo(function PermissionCard({
  ask, onAnswer,
}: {
  ask: PermissionAsk;
  /**
   * Resolves false when the answer was not taken — the PIN prompt was
   * cancelled, or the backend wants the owner — so the card can go back to
   * waiting instead of claiming it was allowed.
   */
  onAnswer: (id: string, granted: boolean, remember: boolean) => void | boolean | Promise<void | boolean>;
}) {
  const [remember, setRemember] = useState(false);
  const [sent, setSent] = useState<null | boolean>(null);
  const answer = async (granted: boolean) => {
    setSent(granted);
    const taken = await onAnswer(ask.id, granted, granted && !ask.ownerAuth ? remember : false);
    if (taken === false) setSent(null);
  };
  const Icon = iconFor(ask.permission);
  const left = useCountdown(sent === null ? ask.expiresAt : undefined);
  const high = ask.risk === 'high';
  const detailed = Boolean(ask.effect);

  return (
    <div className={`cv-perm ${high ? 'is-high' : ''} ${sent === null ? '' : sent ? 'is-allowed' : 'is-denied'}`}>
      <span className="cv-perm-icon"><Icon size={16} /></span>
      <div className="cv-perm-body">
        <div className="cv-perm-title">
          {high ? <ShieldAlert size={13} /> : <Shield size={13} />}
          {detailed
            ? <>{ask.agent ? <><b>{ask.agent}</b> wants to</> : 'Sakhi wants to'} {lowerFirst(ask.effect!)}</>
            : <>Allow <b>{ask.permission}</b> to run on your computer?</>}
        </div>

        {detailed ? (
          <dl className="cv-perm-facts">
            <div><dt>Action</dt><dd>{ask.tool ?? ask.permission}{ask.operation ? ` · ${ask.operation}` : ''}</dd></div>
            {ask.resources?.length ? (
              <div><dt>Touches</dt><dd>{ask.resources.map((r) => <code key={r}>{r}</code>)}</dd></div>
            ) : null}
            {ask.why ? <div><dt>Why ask</dt><dd>{ask.why}</dd></div> : null}
            {ask.ownerAuth ? <div><dt>Needs</dt><dd><span className="cv-perm-owner"><Lock size={11} /> Your PIN — only the owner can approve this</span></dd></div> : null}
            {ask.risk ? <div><dt>Risk</dt><dd><span className={`cv-perm-risk is-${ask.risk}`}>{RISK_LABEL[ask.risk] ?? ask.risk}</span></dd></div> : null}
          </dl>
        ) : (
          <div className="cv-perm-reason">{ask.reason}</div>
        )}

        {sent === null ? (
          <>
            {ask.rememberable !== false && !high && !ask.ownerAuth && (
              <label className="cv-perm-remember">
                <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                Don't ask again for this action this session
              </label>
            )}
            <div className="cv-perm-actions">
              <button
                className="cv-btn cv-btn--ghost"
                onClick={() => { void answer(false); }}
              >
                Deny
              </button>
              <button
                className="cv-btn cv-btn--primary"
                onClick={() => { void answer(true); }}
              >
                {ask.ownerAuth ? <><Lock size={13} /> Approve with PIN</> : <><Check size={13} /> Allow once</>}
              </button>
              {left !== null && (
                <span className="cv-perm-clock" title="If nobody answers, this is not run.">
                  {left > 0 ? `Expires in ${left >= 60 ? `${Math.ceil(left / 60)} min` : `${left}s`}` : 'Expired'}
                </span>
              )}
            </div>
          </>
        ) : (
          <div className="cv-perm-done">{sent ? 'Allowed — checking and running now.' : 'Denied. Nothing was run.'}</div>
        )}
      </div>
    </div>
  );
});

const lowerFirst = (s: string) => (s ? s[0].toLowerCase() + s.slice(1) : s);
