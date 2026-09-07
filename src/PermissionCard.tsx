import { memo, useState } from 'react';
import {
  Check, Clipboard, Code2, Eye, FolderOpen, Globe, HardDrive, Monitor,
  Search, Shield, Sparkles, TerminalSquare, Wrench, Zap,
} from 'lucide-react';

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
 */

const TOOL_ICON: Record<string, typeof Wrench> = {
  browser: Globe,
  desktop: Monitor,
  terminal: TerminalSquare,
  clipboard: Clipboard,
  files: FolderOpen,
  memory: HardDrive,
  coding: Code2,
  research: Search,
  vision: Eye,
  automation: Zap,
  planner: Sparkles,
};

export const iconFor = (name: string) => TOOL_ICON[name] ?? Wrench;

export const PermissionCard = memo(function PermissionCard({
  ask, onAnswer,
}: {
  ask: { id: string; permission: string; reason: string };
  onAnswer: (id: string, granted: boolean, remember: boolean) => void;
}) {
  const [remember, setRemember] = useState(false);
  const [sent, setSent] = useState<null | boolean>(null);
  const Icon = iconFor(ask.permission);

  return (
    <div className={`cv-perm ${sent === null ? '' : sent ? 'is-allowed' : 'is-denied'}`}>
      <span className="cv-perm-icon"><Icon size={16} /></span>
      <div className="cv-perm-body">
        <div className="cv-perm-title">
          <Shield size={13} />
          Allow <b>{ask.permission}</b> to run on your computer?
        </div>
        <div className="cv-perm-reason">{ask.reason}</div>
        {sent === null ? (
          <>
            <label className="cv-perm-remember">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              Don't ask again this session
            </label>
            <div className="cv-perm-actions">
              <button
                className="cv-btn cv-btn--ghost"
                onClick={() => { setSent(false); onAnswer(ask.id, false, false); }}
              >
                Deny
              </button>
              <button
                className="cv-btn cv-btn--primary"
                onClick={() => { setSent(true); onAnswer(ask.id, true, remember); }}
              >
                <Check size={13} /> Allow
              </button>
            </div>
          </>
        ) : (
          <div className="cv-perm-done">{sent ? 'Allowed — running now.' : 'Denied. Nothing was run.'}</div>
        )}
      </div>
    </div>
  );
});
