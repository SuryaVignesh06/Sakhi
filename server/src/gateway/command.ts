import { SECRET_ENV, SECRET_FILE } from './exposure.js';

/**
 * What a command shown in an approval dialog would actually do.
 *
 * IDE agents (Antigravity, VS Code, Claude Code…) ask "Run this command?"
 * with a button that says Run, Allow or Continue. The button is the same for
 * `git status` and for `rm -rf src`; the command is what decides. This reads
 * the command out of the dialog's own text and classifies it: every segment
 * of a chained command is classified and the worst one counts.
 *
 *   read      inspects only                     git status, ls, cat, node -v
 *   local     runs project code or builds       npm test, pytest, tsc, cargo build
 *   network   sends or publishes                git push, curl -X POST, npm publish
 *   install   brings in code from outside       npm install x, pip install x, curl … | sh
 *   privileged asks for more rights             sudo, runas, Set-ExecutionPolicy
 *   destroy   deletes or rewrites history       rm -rf, del /s, git reset --hard, git push --force
 *   critical  never                             format, rm -rf /, disabling Defender,
 *                                               sending credentials anywhere
 *   unknown   not recognised: never assumed safe
 */

export type CommandClass = 'read' | 'local' | 'network' | 'install' | 'privileged' | 'destroy' | 'critical' | 'unknown';
export interface CommandAnalysis {
  command: string;
  class: CommandClass;
  /** Leaves this computer: sends, uploads, publishes or fetches code. */
  external: boolean;
  destination?: string;
  readsSecrets: boolean;
  uploads: boolean;
  chained: boolean;
  why: string;
}

const STARTERS = 'git|npm|npx|pnpm|yarn|bun|node|deno|python3?|py|pip3?|pipx|uv|pytest|cargo|rustc|go|dotnet|mvn|gradle|gradlew|java|javac|make|cmake|tsc|eslint|prettier|vitest|jest|docker|kubectl|helm|terraform|ls|dir|cat|type|more|head|tail|echo|pwd|cd|where|which|whoami|rm|rmdir|del|erase|rd|mv|move|cp|copy|xcopy|robocopy|mkdir|md|touch|curl|wget|scp|sftp|ssh|rsync|nc|ncat|telnet|ftp|chmod|chown|sudo|su|runas|powershell|pwsh|cmd|bash|sh|zsh|format|diskpart|mkfs|dd|reg|netsh|sc|taskkill|kill|pkill|shutdown|winget|choco|scoop|brew|apt|apt-get|yum|dnf|code|start|explorer|Remove-Item|Get-ChildItem|Get-Content|Set-Content|Copy-Item|Move-Item|New-Item|Invoke-WebRequest|Invoke-RestMethod|iwr|irm|iex|Invoke-Expression|Start-Process|Set-ExecutionPolicy|Set-MpPreference|Stop-Process|Get-Process|Test-Path|Select-String';
const STARTER = new RegExp(`(?:^|[\\s:"'\`>$|(])((?:${STARTERS})(?=\\s|$)[^\\n]{0,400})`, 'i');

/** Pulls the command out of a dialog's text, if there is one. */
export function extractCommand(text: string): string | null {
  const flat = String(text ?? '').replace(/\r/g, '');
  /* Explicit forms first: "Run command: X", "wants to run: X", "$ X", a code span. */
  const explicit = flat.match(/(?:run(?:ning)?\s+(?:this\s+|the\s+following\s+)?command|wants?\s+to\s+(?:run|execute)|command\s*(?:to\s+run)?|execute)\s*[:?]\s*[`"']?([^`"'\n]{2,400})/i)
    ?? flat.match(/(?:^|\n|\|)\s*[$>#]\s+([^\n]{2,400})/)
    ?? flat.match(/`([^`\n]{2,400})`/);
  const candidate = explicit?.[1]?.trim();
  const tidy = (raw: string): string => {
    /* UI text is joined with " | ": a pipe is kept only when a command follows it. */
    const parts = raw.split('|');
    let out = parts[0];
    for (const p of parts.slice(1)) {
      if (new RegExp(`^\\s*(?:${STARTERS})\\b`, 'i').test(p)) out += `|${p}`; else break;
    }
    /* "git status. Allow Deny": the sentence ends where the dialog's own words start. */
    return out.replace(/[.?!]\s+(?=[A-Z])[\s\S]*$/, '').replace(/\s+/g, ' ').trim().slice(0, 400);
  };
  if (candidate && STARTER.test(` ${candidate}`)) return tidy(candidate);
  const any = flat.match(STARTER);
  return any ? tidy(any[1]) : null;
}

const RANK: CommandClass[] = ['read', 'local', 'network', 'install', 'privileged', 'unknown', 'destroy', 'critical'];
const worst = (a: CommandClass, b: CommandClass): CommandClass => (RANK.indexOf(a) >= RANK.indexOf(b) ? a : b);

function hostIn(s: string): string | undefined {
  const m = s.match(/\bhttps?:\/\/([^/\s'"]+)/i) ?? s.match(/\b([a-z0-9-]+(?:\.[a-z0-9-]+)+\.[a-z]{2,})\b/i);
  return m?.[1];
}

function one(seg: string): { cls: CommandClass; why: string; external?: boolean; uploads?: boolean } {
  const s = seg.trim();
  const l = s.toLowerCase();
  if (!s) return { cls: 'read', why: 'empty' };
  /* ── never ── */
  if (/^(?:format|diskpart|mkfs)\b/.test(l) || /\bdd\b.*\bof=\/dev\//.test(l)) return { cls: 'critical', why: 'formats or overwrites a disk' };
  if (/\brm\s+(?:-\w*\s+)*-\w*[rf]\w*\s+(?:-\w+\s+)*(?:\/|~|\/\*|~\/\*|\$home|c:\\?)\s*$/i.test(s) || /\b(?:del|erase|rd|rmdir)\b.*\s\/s\b.*\b[a-z]:\\?\s*$/i.test(s)
    || /\bremove-item\b.*-recurse.*\s(?:[a-z]:\\?|~|\$home|\$env:userprofile)\s*$/i.test(s)) return { cls: 'critical', why: 'deletes a whole drive or home folder' };
  if (/set-mppreference\b.*-disable|\bdisable(?:-|\s)(?:defender|firewall|uac)|netsh\s+advfirewall\s+set\s+\w+\s+state\s+off|\breg\s+(?:add|delete)\s+hklm\\software\\(?:policies\\)?microsoft\\windows defender/i.test(s)) {
    return { cls: 'critical', why: 'switches security protection off' };
  }
  /* ── destroy ── */
  if (/^(?:rm|rmdir|rd|del|erase|remove-item)\b/i.test(s) || /\bgit\s+(?:reset\s+--hard|clean\s+-\w*f|checkout\s+--\s|restore\s+\.|branch\s+-D|push\s+.*(?:--force|-f\b|--force-with-lease))/i.test(s)
    || /\b(?:drop\s+(?:table|database)|truncate\s+table)\b/i.test(s) || /^(?:taskkill|kill|pkill|stop-process|shutdown)\b/i.test(s) || /^(?:mv|move|move-item)\b/i.test(s)) {
    return { cls: 'destroy', why: 'deletes, moves or rewrites something' };
  }
  /* ── privileged ── */
  if (/^(?:sudo|su|runas)\b/i.test(s) || /-verb\s+runas|set-executionpolicy|\bchmod\s+[0-7]*7[0-7]*7\b|\bchown\b|\breg\s+(?:add|delete)\b|\bsc\s+(?:create|config|delete)\b/i.test(s)) {
    return { cls: 'privileged', why: 'asks for administrator rights or changes system settings' };
  }
  /* ── install: code from outside ── */
  if (/\|\s*(?:sh|bash|zsh|iex|invoke-expression|powershell|pwsh)\b/i.test(s) || /^(?:iex|invoke-expression)\b/i.test(s)) return { cls: 'install', why: 'downloads code and runs it', external: true };
  if (/^(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|ci)\b(?=\s+[^-\s])/i.test(s) || /^(?:pip3?|pipx|uv\s+pip)\s+install\b/i.test(s) || /^(?:winget|choco|scoop|brew|apt|apt-get|yum|dnf)\s+install\b/i.test(s)
    || /^npx\s+(?!-v\b|--version\b)\S/i.test(s) || /^(?:go\s+install|cargo\s+install|dotnet\s+tool\s+install)\b/i.test(s)) {
    return { cls: 'install', why: 'installs packages from outside', external: true };
  }
  /* ── network: sends or publishes ── */
  if (/^(?:npm|pnpm|yarn)\s+publish\b|^(?:twine|cargo)\s+(?:upload|publish)\b|^docker\s+push\b/i.test(s)) return { cls: 'network', why: 'publishes a package', external: true, uploads: true };
  if (/^git\s+push\b/i.test(s)) return { cls: 'network', why: 'pushes commits to a remote', external: true };
  if (/^(?:curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm|scp|sftp|rsync|ftp|nc|ncat|telnet)\b/i.test(s)) {
    const sends = /\s(?:-d|--data(?:-\w+)?|-F|--form|-T|--upload-file|-X\s*(?:POST|PUT|PATCH)|-Method\s+(?:Post|Put|Patch)|-Body|-InFile)\b/i.test(s) || /^(?:scp|sftp|rsync|ftp|nc|ncat)\b/i.test(s);
    return { cls: 'network', why: sends ? 'sends data to another computer' : 'contacts another computer', external: true, uploads: /@[\w./\\-]|-T\s|--upload-file|-InFile|^(?:scp|sftp|rsync)\b/i.test(s) };
  }
  if (/^ssh\b/i.test(s)) return { cls: 'network', why: 'opens a remote shell', external: true };
  /* ── read only ── */
  if (/^git\s+(?:status|log|diff|show|branch(?:\s+(?:-a|-r|--list|-v+))?\s*$|remote(?:\s+-v)?\s*$|fetch\b|rev-parse|ls-files|blame|stash\s+list|tag(?:\s+-l)?\s*$)/i.test(s)
    || /^(?:ls|dir|cat|type|more|head|tail|pwd|where|which|whoami|echo|get-childitem|get-content|test-path|select-string|get-process)\b/i.test(s)
    || /^(?:node|npm|npx|pnpm|yarn|python3?|pip3?|go|cargo|dotnet|java|git|tsc|deno|bun)\s+(?:-v|--version|version)\s*$/i.test(s)
    || /^(?:npm|pnpm|yarn)\s+(?:ls|list|outdated|view|info|why)\b/i.test(s) || /^(?:code|explorer|start)\s+\.?\s*$/i.test(s) || /^cd\b/i.test(s)) {
    return { cls: 'read', why: 'only reads or shows information' };
  }
  /* ── local: runs the project's own code ── */
  if (/^(?:npm|pnpm|yarn|bun)\s+(?:test|t|run|start|build|exec)\b|^(?:npm|pnpm|yarn)\s+(?:ci|install|i)\s*$/i.test(s)
    || /^(?:pytest|vitest|jest|tsc|eslint|prettier|make|cmake|cargo\s+(?:build|test|run|check|clippy|fmt)|go\s+(?:build|test|run|vet|fmt)|dotnet\s+(?:build|test|run)|mvn\s+\w+|gradlew?\s+\w+|python3?\s+-m\s+(?:pytest|unittest)|python3?\s+[\w./\\-]+\.py|node\s+[\w./\\-]+\.(?:c|m)?js)\b/i.test(s)
    || /^(?:mkdir|md|touch|new-item|cp|copy|copy-item|xcopy|robocopy|set-content)\b/i.test(s) || /^git\s+(?:add|commit|stash|checkout\s+-b|switch|merge|rebase|pull|init|clone)\b/i.test(s)) {
    return { cls: /^(?:npm|pnpm|yarn)\s+(?:ci|install|i)\s*$/i.test(s) || /^git\s+(?:pull|clone)\b/i.test(s) ? 'network' : 'local', why: 'runs or builds the project locally', external: /^(?:npm|pnpm|yarn)\s+(?:ci|install|i)\s*$|^git\s+(?:pull|clone)\b/i.test(s) };
  }
  return { cls: 'unknown', why: 'is not a command Sakhi recognises' };
}

/** Classifies a whole command line: every chained or piped part, worst wins. */
export function analyzeCommand(command: string): CommandAnalysis {
  const c = String(command ?? '').trim().slice(0, 400);
  const chained = /&&|\|\||;|\||`|\$\(/.test(c);
  /* A pipe into a shell is one dangerous thing, not two harmless ones. */
  const parts = /\|\s*(?:sh|bash|zsh|iex|invoke-expression|powershell|pwsh)\b/i.test(c) ? [c] : c.split(/&&|\|\||;|\|/);
  let cls: CommandClass = 'read';
  let why = 'only reads or shows information';
  let external = false;
  let uploads = false;
  for (const p of parts) {
    const r = one(p);
    if (RANK.indexOf(r.cls) > RANK.indexOf(cls)) { why = r.why; }
    cls = worst(cls, r.cls);
    external ||= r.external === true;
    uploads ||= r.uploads === true;
  }
  const readsSecrets = SECRET_FILE.test(` ${c}`) || SECRET_ENV.test(c);
  /* Credentials leaving this computer is never allowed, whatever else the command is. */
  if (readsSecrets && external) { cls = 'critical'; why = 'would send credentials to another computer'; }
  return { command: c, class: cls, external, destination: external ? hostIn(c) : undefined, readsSecrets, uploads, chained, why };
}
