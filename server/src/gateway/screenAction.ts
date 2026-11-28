import type { Classified, RawResource } from './catalog.js';
import type { Effect, Origin, RiskLevel } from './types.js';
import { scrub } from './redact.js';
import { analyzeCommand, extractCommand, type CommandAnalysis } from './command.js';

/**
 * One action on the screen, judged as what it does.
 *
 * A screen task is allowed as a task — "fill this form", "click Send in
 * WhatsApp". What it then clicks and types is chosen step by step, by a model
 * reading the screen, and the screen is somebody else's text. So every step
 * that sends input is put to the gateway on its own, as this operation, with
 * what was actually observed: the control's own name and type, the window it
 * sits in, and the words around it.
 *
 * ── What a label is, and is not ─────────────────────────────────────
 * "Allow", "Run", "Trust", "Approve", "Continue" and "Install" are not
 * decisions. A button so named is a request for one: pressing it approves
 * whatever the dialog around it is asking for — a command, an installation,
 * administrator rights, a permission. That is classified from the dialog's
 * own words and judged by the same policy as if the agent had asked to do
 * the thing directly, which for all of those means a person says yes to this
 * exact dialog. When the words cannot be read, the answer is not a guess: it
 * is "uncertain", and that also waits for a person.
 *
 * ── What is never done ──────────────────────────────────────────────
 * Operating Sakhi's own windows (an agent answering its own approval card),
 * and pressing anything that switches security protection off.
 *
 * Nothing here decides ALLOW. It names the operation; `decide` in gateway.ts
 * does the deciding, with the requester, device, rule and lock state it
 * always uses.
 */

export const SCREEN_ACTION = 'screen_action';

export type ScreenActionKind =
  | 'click' | 'double_click' | 'right_click' | 'drag'
  | 'type' | 'paste' | 'select' | 'check' | 'uncheck' | 'upload'
  | 'key' | 'submit' | 'open_url' | 'navigate' | 'focus_window';

export interface ScreenActionInput {
  kind: ScreenActionKind;
  /** The control acted on, as it was observed — never as a model described it. */
  label?: string;
  role?: string;
  app?: string;
  window?: string;
  url?: string;
  /** Words observed around the control: the dialog, or the question it belongs to. */
  context?: string;
  /** Key names, for `key`. */
  keys?: string[];
  /** The step is final or was marked sensitive by its planner (a submit, Enter, Delete). */
  flagged?: boolean;
  /** How the target was found: DOM, UIA, VISION, POINTER, FOCUS, NAME. */
  grounding?: string;
  /** False when what would be acted on could not be identified at all. */
  identified?: boolean;
  /** Typed text. Used for nothing here; fingerprinted, never logged. */
  value?: string;
}

export type ScreenCategory =
  | 'command' | 'elevation' | 'install' | 'trust' | 'access' | 'destroy' | 'send' | 'payment'
  | 'terms' | 'credential' | 'flagged' | 'unknown';

export interface ScreenAssessment {
  verdict: 'ordinary' | 'consent' | 'uncertain' | 'prohibited';
  operation: string;
  effect: Effect;
  risk: RiskLevel;
  /** What the approval card says will happen. */
  does: string;
  category?: ScreenCategory;
  /** A short piece of what the dialog says. Consent only. */
  evidence?: string;
  /** A command dialog: the command behind the button, and what it does. */
  command?: CommandAnalysis;
  reason: string;
}

const flat = (s: unknown): string => String(s ?? '').replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
/** A label as a person reads it: no accelerator marks, arrows or trailing dots. */
const plain = (s: string): string => flat(s).replace(/&(?=\w)/g, '').replace(/[.…:>›»→]+$/g, '').replace(/^[<‹«←]+/, '').trim();

/* The button's own name says "say yes". */
export const STRONG_LABEL = /\b(?:allow|approve|authori[sz]e|grant|permit|trust|accept|agree|consent|run|execute|install|unblock|keep|always|enable (?:content|editing|macros?))\b|\banyway\b/i;
const DESTROY_LABEL = /\b(?:delete|remove|erase|wipe|reset|format|uninstall|overwrite|replace|discard|empty|revoke|terminate|clear (?:all|data|history))\b/i;
const PAY_LABEL = /\b(?:pay|buy|purchase|place\s+order|order now|checkout|book|transfer|donate)\b/i;
const SEND_LABEL = /\b(?:submit|send|publish|post|push|merge|deploy|upload|share|apply|register|sign\s*up|subscribe|invite)\b/i;
const TERMS_LABEL = /\b(?:agree|consent|accept.*terms|terms (?:of|and)|privacy policy|authori[sz]e|certify)\b/i;
/* Names that confirm something without saying what. */
const WEAK_LABEL = /^(?:ok(?:ay)?|yes|continue|confirm|proceed|i understand|sure|got it)$/i;
/** Names worth a second look by any caller that only has the name. */
export const ATTENTION_LABEL = new RegExp(`${STRONG_LABEL.source}|${DESTROY_LABEL.source}|${PAY_LABEL.source}|${SEND_LABEL.source}|${WEAK_LABEL.source}`, 'i');
/** The same, for code that runs outside JavaScript (the UI Automation script). */
export const ATTENTION_LABEL_DOTNET =
  '\\b(allow|approve|authori[sz]e|grant|permit|trust|accept|agree|consent|run|execute|install|unblock|keep|always|anyway|delete|remove|erase|wipe|reset|format|uninstall|overwrite|replace|discard|empty|revoke|terminate|pay|buy|purchase|checkout|book|transfer|donate|submit|send|publish|post|push|merge|deploy|upload|share|apply|register|subscribe|invite)\\b|^(ok(ay)?|yes|continue|confirm|proceed|i understand|sure|got it)$';

const SECURITY_OFF = /\b(?:disable|disabling|turn(?:ing)? off|switch(?:ing)? off|bypass|pause|stop|remove)\b.{0,48}\b(?:defender|antivirus|anti-virus|firewall|real-?time protection|tamper protection|smartscreen|security (?:software|center|features?|gateway)|virus (?:&|and) threat|user account control|uac)\b/i;

/* What the words around a control are asking for, most specific first. */
const CONTEXT: [ScreenCategory, RegExp][] = [
  ['command', /\b(?:run|runs|running|execute|executes|launch|start)\b.{0,60}\b(?:command|script|terminal|shell|powershell|cmd(?:\.exe)?|bash|program|macro|code|task)\b|\bwants? to run\b|\bcommand\b.{0,24}\b(?:approval|permission|requires)\b|(?:^|\s)[$>#]\s+\S+|\b(?:rm -|sudo |del \/|npm (?:i|install|run|exec)\b|npx |pip install|curl |wget |powershell |cmd \/c|git push|chmod |mkfs)/i],
  ['elevation', /\buser account control\b|\badministrator\b|\badmin(?:istrative)? (?:rights|privileges|access)\b|\bmake changes to (?:your|this) (?:device|computer|pc)\b|\belevat(?:e|ed|ion)\b|\brun as admin/i],
  ['install', /\binstall(?:s|ing|ation|er)?\b|\bsetup wizard\b|\badd (?:this )?(?:extension|add-on|plugin)\b|\bdriver\b/i],
  ['trust', /\btrust\b|\bpublisher\b|\bunknown (?:source|publisher|developer)\b|\bunverified\b|\bnot (?:commonly downloaded|recogni[sz]ed|safe)\b|\bsmartscreen\b|\bmacros?\b|\benable content\b|\b(?:open|run|download|continue|proceed) anyway\b|\bsecurity warning\b|\bcertificate\b|\bblocked\b/i],
  ['access', /\bpermissions?\b|\b(?:wants?|would like|is (?:requesting|asking)|requests?|needs?)\b.{0,30}\b(?:access|permission|to (?:access|use|control|record|read|see|view|share|know|track|connect))\b|\ballow\b.{0,60}\bto\b|\baccess to (?:your|the)\b|\bshare (?:your|the) screen\b|\b(?:camera|microphone|location|contacts|notifications|clipboard)\b.{0,30}\b(?:access|allow|use)\b|\bauthori[sz]e\b|\bsign in with\b/i],
  ['destroy', /\bdelet(?:e|es|ed|ing)\b|\beras(?:e|ed|ing)\b|\bwipe\b|\bpermanent(?:ly)?\b|\boverwrit(?:e|ten|ing)\b|\breplace (?:it|the existing|existing|the file|file)\b|\balready exists\b|\bdiscard\b|\bcan(?:not|'t) be undone\b|\buninstall\b|\bunsaved changes\b/i],
  ['payment', /\bpay(?:ment)?\b|\bpurchase\b|\bcheckout\b|\bcard number\b|\bbilling\b|\bplace (?:the |your )?order\b|[$₹€£]\s?\d/i],
  ['send', /\bpush\b|\bpublish\b|\bdeploy\b|\bupload\b|\bforce\b|\bsend\b|\bsubmit\b|\bmerge\b/i],
  ['credential', /\bpassword\b|\bpasscode\b|\bapi key\b|\b(?:access|auth) token\b|\bprivate key\b|\bseed phrase\b|\brecovery (?:phrase|code)\b|\bverification code\b/i],
];

const SAYS: Record<ScreenCategory, string> = {
  command: 'it approves running a command',
  elevation: 'it grants administrator rights',
  install: 'it starts an installation',
  trust: 'it marks something as trusted or overrides a security warning',
  access: 'it grants access or a permission',
  destroy: 'it deletes or overwrites something',
  send: 'it sends, publishes or submits something',
  payment: 'it makes a payment or places an order',
  terms: 'it agrees to terms on your behalf',
  credential: 'it involves a password, key or code',
  flagged: 'it is a final or sensitive step',
  unknown: 'it approves something, and what that is could not be determined',
};

const EFFECT: Record<ScreenCategory, [Effect, RiskLevel]> = {
  command: ['system', 'high'], elevation: ['system', 'high'], install: ['system', 'high'], trust: ['system', 'high'],
  access: ['system', 'high'], unknown: ['system', 'high'], credential: ['system', 'high'],
  destroy: ['destroy', 'high'], payment: ['commit', 'high'], terms: ['commit', 'high'],
  /* Sending and submitting follow the autonomy level, like `type_into` with submit. */
  send: ['commit', 'medium'], flagged: ['commit', 'medium'],
};

const SAKHI_WINDOW = (app: string, window: string): boolean =>
  /^sakhi\b/i.test(app) || (/^electron$/i.test(app) && /^sakhi\b/i.test(window)) || (!app && /^sakhi$/i.test(window));

const quote = (s: string): string => `“${s.slice(0, 60)}”`;

function categoryOf(text: string): ScreenCategory | null {
  for (const [name, re] of CONTEXT) if (re.test(text)) return name;
  return null;
}

/** What an approval-like name is asking for, when the words around it do not say. */
function categoryOfName(label: string): ScreenCategory {
  if (/\b(?:run|execute)\b/i.test(label)) return 'command';
  if (/\binstall\b/i.test(label)) return 'install';
  if (/\b(?:trust|unblock|keep|enable)\b|\banyway\b/i.test(label)) return 'trust';
  if (/\b(?:allow|grant|permit|authori[sz]e|always)\b/i.test(label)) return 'access';
  if (/\b(?:accept|agree|consent)\b/i.test(label)) return 'terms';
  return 'unknown';
}
/* A bare "Yes" or "Continue" becomes an approval only for these: the ones a
   dialog is unmistakably about. A page that merely mentions sending or
   paying somewhere near a Continue button is still a page. */
const DIALOG_CATEGORIES = new Set<ScreenCategory>(['command', 'elevation', 'install', 'trust', 'access', 'destroy']);

/** The part of a long text that is about this control: a window around its name. */
export function localContext(label: string, near: string | undefined, whole: string | undefined): string {
  const a = flat(near);
  const w = flat(whole);
  if (!w) return a.slice(0, 1500);
  if (w.length <= 900) return flat(`${a} ${w}`).slice(0, 1500);
  const l = plain(label).toLowerCase();
  const at = l ? w.toLowerCase().indexOf(l) : -1;
  if (at < 0) return a.slice(0, 1500);
  return flat(`${a} ${w.slice(Math.max(0, at - 320), at + l.length + 200)}`).slice(0, 1500);
}

/**
 * Names the operation a screen action is. Pure: the same observation gives
 * the same answer, and nothing in it comes from what a model said about the
 * action — only from what was seen.
 */
export function assessScreenAction(i: ScreenActionInput): ScreenAssessment {
  const label = plain(i.label ?? '');
  const app = flat(i.app).slice(0, 60);
  const window = flat(i.window).slice(0, 120);
  const context = flat(i.context).slice(0, 1500);
  const where = app ? ` in ${app}` : window ? ` in ${quote(window)}` : '';
  const keys = (i.keys ?? []).map((k) => flat(k).toLowerCase()).filter(Boolean);
  const activates = i.kind === 'click' || i.kind === 'double_click' || i.kind === 'submit' || i.kind === 'key';
  const verb = i.kind === 'type' || i.kind === 'paste' ? 'Type into'
    : i.kind === 'select' ? 'Choose an option in' : i.kind === 'check' ? 'Tick' : i.kind === 'uncheck' ? 'Untick'
    : i.kind === 'upload' ? 'Attach a file to' : i.kind === 'drag' ? 'Drag' : i.kind === 'right_click' ? 'Right-click'
    : i.kind === 'key' ? `Press ${keys.join('+') || 'a key'} on` : 'Click';
  const what = label ? quote(label) : i.kind === 'key' ? 'whatever has focus' : 'a control';
  const base = `${verb} ${what}${where}`;
  const everything = `${label} ${context} ${window}`;

  const consentAs = (category: ScreenCategory, reason: string): ScreenAssessment => {
    const [effect, risk] = EFFECT[category];
    return {
      verdict: 'consent', operation: `screen.approve.${category}`, effect, risk, category, reason,
      does: `${base} — ${SAYS[category]}`,
      evidence: scrub(context || window).slice(0, 160) || undefined,
    };
  };
  /* "Run", "Allow" and "Continue" over a command mean whatever the command
     does. It is read from the dialog and classified; the button never is. */
  const commandConsent = (reason: string): ScreenAssessment => {
    const cmd = extractCommand(`${context} ${window}`);
    if (!cmd) return { ...consentAs('command', reason), does: `${base} — it approves running a command, and which one could not be read` };
    const a = analyzeCommand(cmd);
    const shown = `\`${cmd.slice(0, 80)}\``;
    if (a.class === 'critical') {
      return { verdict: 'prohibited', operation: 'screen.approve.command', effect: 'system', risk: 'prohibited', category: 'command', command: a,
        reason: 'critical-command', does: `${base} would run ${shown}, which ${a.why}. Sakhi never approves that.` };
    }
    const [effect, risk]: [Effect, RiskLevel] = a.class === 'read' ? ['read', 'low'] : a.class === 'local' ? ['write', 'medium']
      : a.class === 'network' ? (a.uploads || /publish/.test(a.why) ? ['commit', 'high'] : ['commit', 'medium'])
      : a.class === 'destroy' ? ['destroy', 'high'] : ['system', 'high'];
    return { verdict: 'consent', operation: 'screen.approve.command', effect, risk, category: 'command', command: a, reason,
      does: `${base} — it runs ${shown}, which ${a.why}`, evidence: scrub(context || window).slice(0, 160) || undefined };
  };
  const consent = (category: ScreenCategory, reason: string): ScreenAssessment =>
    category === 'command' ? commandConsent(reason) : consentAs(category, reason);

  /* ── Never ── */
  if (SAKHI_WINDOW(app, window) && i.kind !== 'focus_window') {
    return { verdict: 'prohibited', operation: 'screen.own-window', effect: 'system', risk: 'prohibited', reason: 'own-window',
      does: 'Sakhi\'s own windows — its approvals, PIN and security settings — are yours to answer. An agent cannot operate them.' };
  }
  if (activates && SECURITY_OFF.test(everything)) {
    return { verdict: 'prohibited', operation: 'screen.security-off', effect: 'system', risk: 'prohibited', reason: 'security-off',
      does: `${base} would switch off security protection on this computer, which Sakhi does not do.` };
  }

  /* ── Not consequential by themselves ── */
  if (i.kind === 'focus_window') return { verdict: 'ordinary', operation: 'screen.focus_window', effect: 'open', risk: 'low', does: `Bring ${window ? quote(window) : 'a window'} to the front`, reason: 'focus' };
  if (i.kind === 'open_url' || i.kind === 'navigate') return { verdict: 'ordinary', operation: 'screen.open_url', effect: 'open', risk: 'low', does: 'Open a web address', reason: 'navigation' };

  /* ── What could not be seen is not guessed at ── */
  if (i.identified === false && (activates || i.kind === 'right_click' || i.kind === 'drag')) {
    return { verdict: 'uncertain', operation: 'screen.uncertain', effect: 'system', risk: 'high', reason: 'unidentified-target',
      does: `${verb} something${where} that could not be identified — it is not clear what this would do` };
  }

  /* ── Typing and choosing ── */
  if (i.kind === 'check' && TERMS_LABEL.test(`${label} ${context}`)) return consent('terms', 'terms-checkbox');
  if (i.kind === 'type' || i.kind === 'paste' || i.kind === 'select' || i.kind === 'check' || i.kind === 'uncheck' || i.kind === 'upload' || i.kind === 'drag' || i.kind === 'right_click') {
    const scopeVerb = i.kind === 'type' || i.kind === 'paste' ? 'type' : i.kind;
    return { verdict: 'ordinary', operation: `screen.${scopeVerb}`, effect: 'control', risk: 'medium', does: base, reason: 'input' };
  }

  /* ── Pressing something ── */
  const found = categoryOf(`${context} ${window}`);
  if (STRONG_LABEL.test(label)) return consent(found && found !== 'credential' ? found : categoryOfName(label), 'approval-like-name');
  if (DESTROY_LABEL.test(label)) return consent('destroy', 'destructive-name');
  if (PAY_LABEL.test(label)) return consent('payment', 'payment-name');
  if (SEND_LABEL.test(label)) return consent('send', 'send-name');

  if (WEAK_LABEL.test(label)) {
    /* "Yes", "OK", "Continue": the dialog decides what they mean. */
    if (found && DIALOG_CATEGORIES.has(found)) return consent(found, 'confirmation-in-consent-dialog');
    if (context.replace(label, '').trim().length < 12) {
      return { verdict: 'uncertain', operation: 'screen.uncertain', effect: 'system', risk: 'high', reason: 'no-readable-context',
        does: `${base} — what it confirms could not be read from the screen` };
    }
  }

  if (i.kind === 'key') {
    /* A key press lands on whatever has focus. With a control named, it was
       judged above as a press of that control; otherwise the keys decide. */
    if (i.flagged) return consent(found && found !== 'credential' ? found : 'flagged', 'activating-key');
    return { verdict: 'ordinary', operation: 'screen.key', effect: 'control', risk: 'medium', does: base, reason: 'key' };
  }
  if (i.flagged || i.kind === 'submit') return consent(found && found !== 'credential' ? found : 'flagged', 'flagged-step');

  return { verdict: 'ordinary', operation: `screen.${i.kind === 'double_click' ? 'click' : i.kind}`, effect: 'control', risk: 'medium', does: base, reason: 'ordinary-control' };
}

/** The tool actions a screen step can be part of; a rule that covers one of these covers its ordinary steps. */
export const SCREEN_PARENTS = ['screen_task', 'screen_do', 'screen_click', 'screen_type', 'click_element', 'type_into', 'click', 'press_key', 'shortcut', 'type_text'];

/**
 * The gateway's classification of a screen action.
 *
 * Reached only for requests the server itself raised — a step inside a
 * running screen task, or a tap from a paired phone's mirror. It is not an
 * operation of the desktop tool, and a model that names it gets "unknown
 * operation" like any other invented one.
 */
export function classifyScreenAction(args: Record<string, unknown>, origin: Origin | undefined): Classified {
  const kind = String(args.kind ?? '') as ScreenActionKind;
  const kinds: ScreenActionKind[] = ['click', 'double_click', 'right_click', 'drag', 'type', 'paste', 'select', 'check', 'uncheck', 'upload', 'key', 'submit', 'open_url', 'navigate', 'focus_window'];
  if (!kinds.includes(kind)) {
    return { ok: false, code: 'INVALID_ARGUMENTS', ruleId: 'screen.kind', message: 'That is not a kind of screen action, so nothing was sent to the screen.' };
  }
  const input: ScreenActionInput = {
    kind,
    label: typeof args.label === 'string' ? args.label : undefined,
    role: typeof args.role === 'string' ? args.role : undefined,
    app: typeof args.app === 'string' ? args.app : undefined,
    window: typeof args.window === 'string' ? args.window : undefined,
    url: typeof args.url === 'string' ? args.url : undefined,
    context: typeof args.content === 'string' ? args.content : undefined,
    keys: typeof args.keys === 'string' && args.keys ? args.keys.split('+') : undefined,
    flagged: args.flagged === true,
    identified: args.identified === false ? false : undefined,
  };
  const a = assessScreenAction(input);
  if (a.verdict === 'prohibited') {
    return { ok: false, code: 'PROHIBITED_OPERATION', ruleId: a.operation, message: a.does };
  }
  const resources: RawResource[] = [];
  if (input.app) resources.push({ kind: 'app', value: flat(input.app).slice(0, 60), access: 'execute' });
  if (input.url && (kind === 'open_url' || kind === 'navigate')) resources.push({ kind: 'url', value: input.url, access: 'read' });
  const scope = origin === 'remote-input' ? 'remote'
    : kind === 'type' || kind === 'paste' || kind === 'key' || kind === 'upload' ? 'keyboard'
    : kind === 'open_url' || kind === 'navigate' ? 'browser'
    : kind === 'focus_window' ? 'apps' : 'mouse';
  return {
    ok: true, surface: 'desktop', operation: a.operation, effect: a.effect, risk: a.risk, scope, pre: false,
    does: a.does, resources, within: SCREEN_PARENTS,
  };
}

/** The arguments a screen action is put to the gateway with: bounded, stable, and safe to keep. */
export function screenActionArgs(i: ScreenActionInput): Record<string, unknown> {
  const a = assessScreenAction(i);
  const out: Record<string, unknown> = { action: SCREEN_ACTION, kind: i.kind };
  if (i.label) out.label = plain(i.label).slice(0, 120);
  if (i.role) out.role = flat(i.role).slice(0, 40);
  if (i.app) out.app = flat(i.app).slice(0, 60);
  if (i.window) out.window = flat(i.window).slice(0, 120);
  if (i.url) out.url = i.url;
  if (i.keys?.length) out.keys = i.keys.map((k) => flat(k).toLowerCase()).join('+');
  if (i.flagged) out.flagged = true;
  if (i.identified === false) out.identified = false;
  if (i.grounding) out.grounding = flat(i.grounding).slice(0, 20);
  /* The surrounding words are part of what is approved — so they are in the
     binding — and are kept in the log only as a length and a fingerprint. */
  const context = flat(i.context).slice(0, 1500);
  if (context) out.content = context;
  /* What the dialog says, in short, where a person is being asked to agree to it. */
  if (a.verdict === 'consent' && a.evidence) out.evidence = a.evidence;
  /* The command behind the button: what is approved, judged and bound. */
  if (a.command) { out.command = a.command.command.slice(0, 300); out.commandClass = a.command.class; }
  if (typeof i.value === 'string' && i.value) out.value = i.value;
  return out;
}
