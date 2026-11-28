import type { Effect, RiskLevel } from './types.js';

/**
 * What a request would expose, and how risky it is on a 0–100 scale.
 *
 * Deterministic: read from the request's own arguments and resolved targets
 * at the moment the gateway judges it — never from what a model said about
 * the request. The score organises decisions and explains them; explicit
 * prohibitions, scope and approvals are decided in gateway.ts and always win.
 *
 *   0–29   LOW       routine, bounded, understood
 *   30–59  MEDIUM    limited, understood changes
 *   60–89  HIGH      substantial, privileged, unfamiliar or hard to undo
 *   90–100 CRITICAL  prohibited, or protected data leaving this computer
 */

export type ExposureLevel = 'none' | 'local' | 'external';
export interface Exposure {
  level: ExposureLevel;
  /** A credential, key or token is in what would be used or sent. */
  secrets: boolean;
  /** Personal details (email, phone, card number) are in what would be sent. */
  personal: boolean;
  /** Where it would go, when it leaves this computer: a host or an app. */
  destination?: string;
  notes: string[];
}
export type ScoreLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/, /\bAIza[0-9A-Za-z_-]{20,}/, /\bgh[pousr]_[A-Za-z0-9]{20,}/, /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/,
  /\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|bearer)\s*[:=]\s*['"]?[^\s'"]{6,}/i,
];
/** Files whose contents are credentials, wherever they are named. */
export const SECRET_FILE = /(?:^|[\s'"=@/\\:(])(?:\.env(?:\.[\w-]+)?|id_rsa|id_ed25519|id_ecdsa|[\w.-]+\.pem|[\w.-]+\.p12|[\w.-]+\.pfx|\.npmrc|\.pypirc|\.git-credentials|\.netrc|credentials(?:\.json)?|\.aws[/\\]credentials|\.ssh[/\\][\w.-]*|owner-auth\.vault|keys\.vault|\.seed)(?=$|[\s'"/\\)|;&])/i;
/** Reading the environment, which is where most credentials live. */
export const SECRET_ENV = /\$env:\w+|\$\{?(?:[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASS|CREDENTIALS?))\}?|%[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)%|\bprintenv\b|\benv\b\s*(?:\||$)|\bGet-ChildItem\s+env:/;
const PERSONAL: RegExp[] = [
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i,
  /\b(?:\d[ -]?){13,16}\b/,
  /(?:^|\s)\+?\d[\d -]{9,}\d\b/,
];

export const hasSecret = (text: string): boolean => SECRET_PATTERNS.some((re) => re.test(text)) || SECRET_FILE.test(text) || SECRET_ENV.test(text);
export const hasPersonal = (text: string): boolean => PERSONAL.some((re) => re.test(text));

/** Every string in the arguments, flattened: what would be used or sent. */
export function argText(args: Record<string, unknown>): string {
  const out: string[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 4 || out.length > 200) return;
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach((x) => walk(x, depth + 1));
    else if (v && typeof v === 'object') Object.values(v).forEach((x) => walk(x, depth + 1));
  };
  walk(args, 0);
  return out.join('\n').slice(0, 20_000);
}

const PRIVATE_HOST = /^(?:localhost|.*\.localhost|.*\.local|.*\.internal|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|\[?::1\]?)\.?$/i;

export interface ExposureInput {
  effect: Effect;
  surface: string;
  args: Record<string, unknown>;
  resources: { kind: string; resolved: string }[];
  /** For a screen action that approves a command: what the command does. */
  command?: { external: boolean; destination?: string; readsSecrets: boolean; uploads: boolean } | null;
}

/** What a request would expose, read from its arguments and resolved targets. */
export function assessExposure(i: ExposureInput): Exposure {
  const text = argText(i.args);
  const notes: string[] = [];
  let destination: string | undefined;
  let external = false;

  for (const r of i.resources) {
    if (r.kind === 'url') {
      let host = '';
      try { host = new URL(r.resolved).hostname; } catch { /* not a URL */ }
      if (host && !PRIVATE_HOST.test(host)) { external = true; destination ??= host; }
    }
    if (r.kind === 'connector') { external = true; destination ??= `connected app ${r.resolved}`; }
  }
  if (i.surface === 'custom-tool' && i.effect === 'commit') { external = true; destination ??= 'a saved web request'; }
  if (i.command?.external) { external = true; destination ??= i.command.destination ?? 'the network'; }
  /* Sending, submitting or publishing from a screen leaves this computer by definition. */
  if (i.effect === 'commit' && !external && (i.surface === 'desktop' || i.surface === 'browser')) { external = true; destination ??= 'whatever the app sends it to'; }

  const secrets = hasSecret(text) || i.resources.some((r) => r.kind === 'path' && SECRET_FILE.test(` ${r.resolved}`)) || i.command?.readsSecrets === true;
  const personal = external && hasPersonal(text);
  if (secrets) notes.push(external ? 'credentials would leave this computer' : 'credentials are involved, locally');
  if (personal) notes.push('personal details would be sent');
  if (i.command?.uploads) notes.push('a file would be uploaded');
  return { level: external ? 'external' : secrets || personal ? 'local' : 'none', secrets, personal, destination, notes };
}

const BASE: Record<RiskLevel, number> = { low: 15, medium: 45, high: 72, prohibited: 100 };
const BUMP: Partial<Record<Effect, number>> = { system: 8, destroy: 10, commit: 5, write: 3 };

export interface ScoreInput {
  risk: RiskLevel;
  effect: Effect;
  exposure: Exposure;
  outsideScope?: boolean;
  overwrites?: boolean;
  /** The operation could not be fully understood from what was observed. */
  uncertain?: boolean;
}

/** 0–100. Only ever raises, never lowers, what the catalogue says. */
export function riskScore(s: ScoreInput): number {
  if (s.risk === 'prohibited') return 100;
  if (s.exposure.level === 'external' && s.exposure.secrets) return 100;
  let n = BASE[s.risk] + (BUMP[s.effect] ?? 0);
  if (s.exposure.level === 'external') n += 8;
  if (s.exposure.personal) n += 15;
  if (s.exposure.level === 'local' && s.exposure.secrets) n += 5;
  if (s.outsideScope) n += 8;
  if (s.overwrites) n += 8;
  if (s.uncertain) n += 10;
  const cap = s.risk === 'low' ? 59 : s.risk === 'medium' ? 89 : 99;     // a bump moves a band at most one step
  return Math.max(0, Math.min(cap, Math.round(n)));
}

export const levelOf = (score: number): ScoreLevel => (score >= 90 ? 'CRITICAL' : score >= 60 ? 'HIGH' : score >= 30 ? 'MEDIUM' : 'LOW');
export const exposureLabel = (e: Exposure): string =>
  e.level === 'none' ? 'none' : `${e.level}${e.secrets ? '+secrets' : ''}${e.personal ? '+personal' : ''}${e.destination && e.level === 'external' ? ` → ${e.destination}` : ''}`;
