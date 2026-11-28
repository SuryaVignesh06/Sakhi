import { entriesSince, type AuditEntry } from './audit.js';

/**
 * The security log, told the way a person would tell it.
 *
 * The audit file is written for checking: one record per decision, approval
 * and result, with reason codes and fingerprints. Read raw it is mostly noise
 * to anyone else — on the owner's machine 1,131 of 1,606 lines were the
 * now-playing poll, and the rest said things like "Application event:
 * planner.stage". This turns it into a short list of sentences: what Sakhi
 * did, for whom, and how it ended, with background chatter left out and
 * repeats folded together. Nothing new is recorded; the detailed view still
 * shows every record.
 */

export type PlainTone = 'done' | 'blocked' | 'waiting' | 'failed' | 'info';
export type PlainIcon = 'app' | 'screen' | 'file' | 'web' | 'lock' | 'phone' | 'shield' | 'music' | 'keyboard' | 'gear' | 'chat' | 'alert';

export interface PlainItem {
  id: string;
  at: string;
  tone: PlainTone;
  icon: PlainIcon;
  /** What happened, in a few words: "Opened Spotify". */
  title: string;
  /** Why it ended the way it did, when that is worth saying. */
  detail?: string;
  /** Who it was for: "You", "Your phone (Android)", "A scheduled task". */
  who: string;
  /** The same thing repeated close together is one line with a count. */
  count: number;
  /** For the detailed view: which raw request this came from. */
  requestId: string;
}

export interface PlainSummary { done: number; blocked: number; waiting: number; failed: number; since: string }

/* ── Background chatter: never shown in the plain list ─────────────── */
const SILENT_OPS = new Set(['media.read', 'session.start', 'connect.identity', 'files.listRoots.poll']);
function silent(e: AuditEntry): boolean {
  if (e.tool === 'activity') return true;                         // app lifecycle diagnostics
  if (SILENT_OPS.has(e.operation)) return true;
  if (/^GET \/media\//.test(e.operation)) return true;            // the now-playing poll
  if (e.surface === 'remote-control' && e.operation.startsWith('GET ') && e.principal.kind !== 'device') return true;
  /* Locking says it already: the session ending with it, and the correct PIN
     that an unlock line right next to it reports, are the same event twice. */
  if (e.operation === 'session.end' && e.args?.reason === 'locked') return true;
  if (e.operation === 'auth.verify' && e.decision !== 'DENY' && e.args?.for === 'unlock') return true;
  return false;
}

/* ── Small helpers for wording ─────────────────────────────────────── */
const REDACTED = /^\[\d+ chars · [0-9a-f]+\]$/;
const arg = (e: AuditEntry, k: string): string | undefined => {
  const v = e.args?.[k];
  return typeof v === 'string' && v && !REDACTED.test(v) ? v : undefined;
};
const baseName = (p?: string) => p ? p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p : undefined;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const appName = (s?: string) => s ? s.replace(/\b\w/g, (c) => c.toUpperCase()) : 'an app';
const short = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const quote = (s?: string) => (s ? `“${short(s)}”` : '');
const host = (u?: string) => { try { return u ? new URL(u).hostname.replace(/^www\./, '') : undefined; } catch { return undefined; } };
const human = (op: string) => op.replace(/^[A-Z]+ \//, '').replace(/[._/:-]+/g, ' ').trim();

function where(e: AuditEntry): string | undefined {
  const p = arg(e, 'path') ?? e.resources?.[0];
  if (!p) return undefined;
  const clean = p.replace(/^~[\\/]?/, '');
  return clean ? baseName(clean) : 'your home folder';
}

/** What happened, as a short phrase, and which picture goes with it. */
function describe(e: AuditEntry): { title: string; icon: PlainIcon } {
  const a = (k: string) => arg(e, k);
  const op = e.operation;
  switch (e.tool) {
    case 'desktop': {
      const action = a('action') ?? op;
      switch (action) {
        case 'launch_app': return { title: `Opened ${appName(a('app_name'))}`, icon: 'app' };
        case 'close_window': return { title: `Closed ${appName(a('app_name'))}`, icon: 'app' };
        case 'focus_window': return { title: `Switched to ${appName(a('app_name'))}`, icon: 'app' };
        case 'control_app': return { title: `Used ${appName(a('app_name'))}${a('query') ? ` — ${quote(a('query'))}` : ''}`, icon: /spotify|music/i.test(a('app_name') ?? '') ? 'music' : 'app' };
        case 'open_url': case 'open_in_profile': return { title: `Opened ${host(a('url') ?? e.resources?.[0]) ?? 'a web page'}`, icon: 'web' };
        case 'open_file': return { title: `Opened ${where(e) ?? 'a file'}`, icon: 'file' };
        case 'read_screen': return { title: 'Read your screen', icon: 'screen' };
        case 'point_screen': return { title: 'Pointed something out on your screen', icon: 'screen' };
        case 'inspect_screen': case 'list_windows': return { title: 'Checked which apps are open', icon: 'screen' };
        case 'screen_task': return { title: 'Filled in a form on your screen', icon: 'screen' };
        case 'screen_do': return { title: 'Did a task on your screen', icon: 'screen' };
        case 'screen_click': case 'click_element': case 'click': return { title: `Clicked ${quote(a('target')) || 'on your screen'}`, icon: 'screen' };
        case 'screen_type': case 'type_into': case 'type_text': return { title: `Typed into ${appName(a('app_name') ?? a('target') ?? 'an app')}`, icon: 'keyboard' };
        case 'press_key': return { title: `Pressed ${a('key') ?? 'a key'}`, icon: 'keyboard' };
        case 'shortcut': return { title: `Pressed ${a('shortcut') ?? 'a shortcut'}`, icon: 'keyboard' };
        case 'laptop_status': return { title: "Checked your laptop's health", icon: 'gear' };
        case 'troubleshoot_laptop': return { title: 'Looked into a laptop problem', icon: 'gear' };
        case 'execute_laptop_fix': return { title: 'Applied a laptop fix', icon: 'gear' };
        case 'set_brightness': return { title: `Set brightness${a('level') ? ` to ${a('level')}%` : ''}`, icon: 'gear' };
        case 'open_settings': return { title: `Opened Windows Settings${a('setting') ? ` (${a('setting')})` : ''}`, icon: 'gear' };
        case 'clean_storage': return { title: 'Cleaned up temporary files', icon: 'gear' };
        case 'network_repair': return { title: 'Repaired the internet connection', icon: 'gear' };
        case 'write_document': return { title: 'Wrote into a Word document', icon: 'file' };
        case 'page': return { title: 'Used the web page in your browser', icon: 'web' };
        default: return { title: cap(human(action)), icon: 'screen' };
      }
    }
    case 'filesystem': case 'files': {
      const action = a('action') ?? op;
      const name = where(e);
      switch (action) {
        case 'list': return { title: `Looked inside ${name ?? 'a folder'}`, icon: 'file' };
        case 'read': return { title: `Read ${name ?? 'a file'}`, icon: 'file' };
        case 'find': case 'search': return { title: `Searched your files${a('name') && a('name') !== '.' ? ` for ${quote(a('name'))}` : ''}`, icon: 'file' };
        case 'delete': return { title: `Moved ${name ?? 'a file'} to the Recycle Bin`, icon: 'file' };
        case 'write': case 'create': case 'save': return { title: `Saved ${name ?? 'a file'}`, icon: 'file' };
        case 'move': case 'rename': return { title: `Moved ${name ?? 'a file'}`, icon: 'file' };
        case 'copy': return { title: `Copied ${name ?? 'a file'}`, icon: 'file' };
        default: return { title: `${cap(human(action))} ${name ?? ''}`.trim(), icon: 'file' };
      }
    }
    case 'research': return { title: `Searched the web${a('query') ? ` for ${quote(a('query'))}` : ''}`, icon: 'web' };
    case 'browser': return { title: `Used the browser${host(a('url')) ? ` on ${host(a('url'))}` : ''}`, icon: 'web' };
    case 'apps': {
      const action = a('action') ?? op;
      return { title: action === 'open' ? `Opened ${where(e) ?? 'a project'} in ${appName(a('app'))}` : `Ran ${appName(a('app'))}${a('command') ? ` ${a('command')}` : ''}`, icon: 'app' };
    }
    case 'media': return { title: 'Controlled what is playing', icon: 'music' };
    case 'clipboard': return { title: 'Used the clipboard', icon: 'keyboard' };
    case 'memory': return { title: 'Remembered something you said', icon: 'chat' };
    case 'create_file': return { title: 'Made a document', icon: 'file' };
    case 'image': return { title: 'Made a picture', icon: 'file' };
    case 'terminal': return { title: 'Ran a command', icon: 'gear' };
    case 'remote': {
      const phone = e.principal.kind === 'device' ? 'Your phone' : 'A phone';
      if (op === 'screen.control') return { title: `${phone} controlled the laptop screen`, icon: 'phone' };
      if (op.startsWith('files.')) return { title: `${phone} browsed the laptop’s files`, icon: 'phone' };
      if (op.startsWith('power.')) return { title: `${phone} ${op === 'power.lock' ? 'locked' : op === 'power.sleep' ? 'put to sleep' : 'used the power controls of'} the laptop`, icon: 'phone' };
      return { title: `${phone}: ${human(op)}`, icon: 'phone' };
    }
    case 'device-api': return { title: `Your phone asked to ${phoneWant(op)}`, icon: 'phone' };
    case 'trust': case 'autonomy': case 'security-settings': return trustWords(e);
    default: return { title: cap(`${human(e.tool)} — ${human(op)}`), icon: 'shield' };
  }
}

function phoneWant(op: string): string {
  if (/files/.test(op)) return 'see the laptop’s files';
  if (/screen/.test(op)) return 'see the laptop screen';
  if (/status|system/.test(op)) return 'see how the laptop is doing';
  if (/DELETE \/devices/.test(op)) return 'be unpaired';
  return human(op);
}

function trustWords(e: AuditEntry): { title: string; icon: PlainIcon } {
  const ok = e.decision !== 'DENY';
  switch (e.operation) {
    case 'lock': return { title: 'Sakhi was locked', icon: 'lock' };
    case 'unlock': return { title: 'Sakhi was unlocked with your PIN', icon: 'lock' };
    case 'auth.verify': return ok ? { title: 'You confirmed it was you with your PIN', icon: 'lock' } : { title: 'A wrong PIN was entered', icon: 'alert' };
    case 'session.end': return { title: e.args?.reason === 'expired' ? 'Sakhi asked for the PIN again after a while' : 'Your PIN session ended', icon: 'lock' };
    case 'access.requested': return { title: 'Someone at the locked laptop asked for access', icon: 'alert' };
    case 'pin.set': return { title: 'A PIN was set', icon: 'lock' };
    case 'pin.change': return { title: 'The PIN was changed', icon: 'lock' };
    case 'device.revoke': return { title: `A phone was unpaired${e.args?.device ? ` (${e.args.device})` : ''}`, icon: 'phone' };
    case 'protection.changed': return { title: 'Protection settings were changed', icon: 'shield' };
    case 'policy.update': return { title: 'Security settings were changed', icon: 'shield' };
    case 'rule-choice.set': return { title: 'Scheduled-task rules were changed', icon: 'shield' };
    case 'away.start': return { title: 'Away mode turned on', icon: 'gear' };
    case 'away.stop': return { title: 'Away mode turned off', icon: 'gear' };
    case 'away.resumed': return { title: 'Away mode carried on after a restart', icon: 'gear' };
    case 'away.restored': return { title: 'Away-mode settings were put back', icon: 'gear' };
    default:
      if (e.operation.startsWith('admin.alert.')) {
        const what = e.operation.endsWith('wrong-pin') ? 'a wrong PIN' : e.operation.endsWith('access-request') ? 'an access request' : 'a security event';
        return { title: ok ? `You were alerted about ${what}` : `Couldn't text you about ${what}`, icon: 'alert' };
      }
      return { title: cap(human(e.operation)), icon: 'shield' };
  }
}

/** A question nobody answered for this long is not still waiting; it lapsed. */
const STALE_WAIT_MS = 15 * 60_000;

function toneOf(e: AuditEntry): PlainTone {
  if (e.state === 'AWAITING_APPROVAL') return Date.now() - Date.parse(e.lastAt) > STALE_WAIT_MS ? 'blocked' : 'waiting';
  if (e.state === 'FAILED' || e.result === 'EXECUTION_FAILED') return 'failed';
  if (e.state === 'DENIED' || e.state === 'EXPIRED' || (e.state === 'CANCELLED' && e.decision !== 'ALLOW')) {
    /* A notice that could not be sent is not something being blocked. */
    return e.operation.startsWith('admin.alert.') ? 'info' : 'blocked';
  }
  /* Locking, unlocking and settings changes are things that happened, not
     work done for the owner: shown, but not counted as "done". */
  if (e.tool === 'trust' || e.tool === 'autonomy' || e.tool === 'security-settings') return 'info';
  return 'done';
}

/** Why it ended that way, in plain words. Empty when "done" says it all. */
function why(e: AuditEntry, tone: PlainTone): string | undefined {
  const rc = e.reasonCode ?? '';
  if (tone === 'waiting') return 'Waiting for you to say yes or no.';
  if (tone === 'info') {
    if (e.operation.startsWith('away.')) return e.message;
    return /unconfigured|No SMS/i.test(e.message) ? 'No text-message service is set up, so no alert was sent.' : undefined;
  }
  if (tone === 'failed') return 'It was allowed but did not work. Try again, or ask Sakhi what went wrong.';
  if (tone === 'blocked') {
    if (e.operation === 'auth.verify') return 'Sakhi stayed locked.';
    if (e.state === 'AWAITING_APPROVAL') return 'Nobody answered, so it did not run.';
    if (/LOCKED/.test(rc) || /is locked/i.test(e.message)) return 'Sakhi was locked, so nothing ran.';
    if (e.decidedBy === 'USER_DENIED' || /APPROVAL_DENIED|USER_DENIED/.test(rc)) return 'You said no, so it did not run.';
    if (e.decidedBy === 'EXPIRED' || /EXPIRED/.test(rc)) return 'Nobody answered in time, so it did not run.';
    if (/DEVICE_SCOPE_MISSING/.test(rc)) return 'This phone is not allowed to do that yet. You can allow it under Phone Connection.';
    if (/OUTSIDE_APPROVED_SCOPE/.test(rc)) return 'That folder is outside the places Sakhi may use. You can add it in Settings → Privacy & Security.';
    if (/UNKNOWN_TOOL|UNKNOWN_OPERATION/.test(rc)) return 'The AI model asked for something Sakhi does not have, so it was refused.';
    if (/GUEST/.test(rc)) return 'Guest mode does not allow this.';
    return 'Your security settings did not allow it.';
  }
  if (e.decidedBy === 'USER_APPROVED') return 'You approved it.';
  if (e.decidedBy === 'ALLOWED_BY_RULE') return 'Allowed by a rule you set up.';
  return undefined;
}

function whoOf(e: AuditEntry): string {
  switch (e.principal.kind) {
    case 'device': return `Your phone (${e.principal.label})`;
    case 'scheduled-job': return 'A scheduled task';
    case 'unauthenticated': return 'Someone unknown';
    default: return 'You';
  }
}

/** The plain list, newest first, plus counts for the period it covers. */
export function plainActivity(opts: { limit?: number; since?: string; deviceId?: string } = {}): { items: PlainItem[]; summary: PlainSummary } {
  const limit = Math.min(300, Math.max(1, opts.limit ?? 120));
  const since = opts.since ?? new Date(Date.now() - 7 * 86_400_000).toISOString();
  const entries = entriesSince(since);
  const items: PlainItem[] = [];
  const summary: PlainSummary = { done: 0, blocked: 0, waiting: 0, failed: 0, since };
  for (const e of entries) {
    if (silent(e)) continue;
    if (opts.deviceId && e.principal.id !== opts.deviceId) continue;
    const tone = toneOf(e);
    const { title, icon } = describe(e);
    const who = whoOf(e);
    if (tone !== 'info') summary[tone]++;
    /* Newest first: a repeat folds into the line above it when it is the same
       thing, for the same person, ending the same way, within ten minutes. */
    const prev = items[items.length - 1];
    if (prev && prev.title === title && prev.who === who && prev.tone === tone
      && Date.parse(prev.at) - Date.parse(e.at) < 10 * 60_000 * prev.count) {
      prev.count++;
      continue;
    }
    if (items.length >= limit) continue;
    items.push({ id: e.requestId, requestId: e.requestId, at: e.lastAt, tone, icon, title, detail: why(e, tone), who, count: 1 });
  }
  return { items, summary };
}
