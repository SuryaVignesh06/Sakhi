import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { promisify } from 'node:util';
import { securityDir } from '../gateway/context.js';
import { logTrust } from '../trust/vault.js';
import { getProtection, updateProtection } from '../trust/protection.js';
import { admitDesktop } from '../trust/supervisor.js';
import type { RequestContext } from '../trust/context.js';
import { considerDialog, hasApprovePrompt } from '../remote/autopilot.js';
import { listElements, type UiElement } from '../tools/uiAutomation.js';
import { focusApp } from '../tools/desktopControl.js';
import { keepFullSpeed } from './fullSpeed.js';

const exec = promisify(execFile);

/**
 * Away mode — the eye on the island.
 *
 * "Keep working while I'm gone": for a time the owner picks, the laptop does
 * not sleep (not even with the lid closed, if they ask), and in the apps they
 * pick — an AI coding agent in Antigravity, say — routine "Run / Allow"
 * prompts are answered so the work does not stall waiting for them.
 *
 * Nothing here gets round the gateway. Answering a prompt is the existing
 * autopilot (remote/autopilot.ts): every press is judged by the gateway like
 * any other action, a risky one waits for the owner (and is pushed to their
 * phone), "Always allow"-style buttons are never pressed. Letting the
 * autopilot act and stopping the idle lock are widening changes, so they take
 * the owner's PIN; everything is put back exactly as it was when away mode
 * ends — on the timer, on Stop, or at the next start after a crash.
 */

export interface AwayApp { process: string; app: string }
export interface AwayStatus {
  active: boolean;
  startedAt: string | null;
  /** null: until stopped. */
  until: string | null;
  lid: boolean;
  approve: boolean;
  apps: AwayApp[];
  /** Prompts answered so far, and the last thing that happened, in words. */
  answered: number;
  last: string | null;
  /** Seconds since the last keyboard or mouse input, while active. */
  idleSeconds: number | null;
}

interface Saved {
  lid: { ac: number; dc: number } | null;
  protection: { autopilot: boolean; idle: boolean } | null;
  until: string | null;
  /** What was asked for, so a backend restart can carry on rather than drop it. */
  run?: { approve: boolean; apps: AwayApp[]; lid: boolean };
}

/* ─── The machine, behind one seam so tests never touch it ───────────── */
const KEEP_AWAKE = String.raw`
param([int]$Owner)
Add-Type -Namespace SakhiAway -Name Native -MemberDefinition @"
[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);
[StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
[DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
"@
while ($true) {
  # Sakhi gone (crash, quit): stop holding the machine awake.
  if ($Owner -and -not (Get-Process -Id $Owner -ErrorAction SilentlyContinue)) { exit }
  # ES_CONTINUOUS | ES_SYSTEM_REQUIRED: the system stays awake while this runs.
  [SakhiAway.Native]::SetThreadExecutionState([uint32]2147483649) | Out-Null
  $i = New-Object SakhiAway.Native+LASTINPUTINFO; $i.cbSize = 8
  [SakhiAway.Native]::GetLastInputInfo([ref]$i) | Out-Null
  [Console]::WriteLine('IDLE ' + [int](([Environment]::TickCount - $i.dwTime) / 1000))
  Start-Sleep -Seconds 5
}
`;

const SUB_BUTTONS = 'SUB_BUTTONS', LIDACTION = 'LIDACTION';

export const awaySystem = {
  async readLid(): Promise<{ ac: number; dc: number } | null> {
    if (process.platform !== 'win32') return null;
    const { stdout } = await exec('powercfg', ['/qh', 'SCHEME_CURRENT', SUB_BUTTONS, LIDACTION], { windowsHide: true, timeout: 8000 });
    const ac = stdout.match(/Current AC Power Setting Index:\s*0x([0-9a-f]+)/i);
    const dc = stdout.match(/Current DC Power Setting Index:\s*0x([0-9a-f]+)/i);
    return ac && dc ? { ac: parseInt(ac[1], 16), dc: parseInt(dc[1], 16) } : null;
  },
  async writeLid(v: { ac: number; dc: number }): Promise<void> {
    if (process.platform !== 'win32') return;
    const run = (args: string[]) => exec('powercfg', args, { windowsHide: true, timeout: 8000 });
    await run(['/setacvalueindex', 'SCHEME_CURRENT', SUB_BUTTONS, LIDACTION, String(v.ac)]);
    await run(['/setdcvalueindex', 'SCHEME_CURRENT', SUB_BUTTONS, LIDACTION, String(v.dc)]);
    await run(['/setactive', 'SCHEME_CURRENT']);
  },
  keepAwake(onIdle: (seconds: number) => void): { stop(): void } {
    if (process.platform !== 'win32') return { stop() { /* nothing to undo */ } };
    const script = path.join(os.tmpdir(), 'sakhi-keep-awake.ps1');
    fs.writeFileSync(script, KEEP_AWAKE, 'utf8');
    const child: ChildProcessWithoutNullStreams = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Owner', String(process.pid)], { windowsHide: true, stdio: 'pipe' });
    if (child.pid) keepFullSpeed(child.pid);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d: string) => { const m = d.match(/IDLE (\d+)/g); if (m) onIdle(Number(m[m.length - 1].slice(5))); });
    child.on('error', () => { /* reported as not awake by the status */ });
    return { stop() { try { child.kill(); } catch { /* gone */ } } };
  },
  elements: (process: string, signal: AbortSignal) => listElements(process, { focus: false, signal, includeText: true }),
  focus: (process: string) => focusApp(process),
  async foreground(): Promise<{ pid: number; title: string } | null> {
    if (process.platform !== 'win32') return null;
    const script = `Add-Type -Namespace SakhiAway -Name Fg -MemberDefinition '[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint p);'
$h = [SakhiAway.Fg]::GetForegroundWindow(); $p = 0; [SakhiAway.Fg]::GetWindowThreadProcessId($h, [ref]$p) | Out-Null
$t = (Get-Process -Id $p -ErrorAction SilentlyContinue).MainWindowTitle
@{ pid = [int]$p; title = [string]$t } | ConvertTo-Json -Compress`;
    const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 8000 });
    const j = JSON.parse(stdout.trim());
    return j.pid ? { pid: j.pid, title: j.title ?? '' } : null;
  },
  async apps(): Promise<{ process: string; app: string; title: string; pid: number; path: string | null }[]> {
    if (process.platform !== 'win32') return [];
    const script = "Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | Sort-Object ProcessName -Unique | " +
      "Select-Object Id, ProcessName, MainWindowTitle, Path, @{n='Desc';e={ try { $_.MainModule.FileVersionInfo.FileDescription } catch { '' } }} | ConvertTo-Json -Compress";
    const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 12_000, maxBuffer: 2 * 1024 * 1024 });
    const raw = stdout.trim();
    if (!raw) return [];
    const list = ([] as any[]).concat(JSON.parse(raw));
    return list.map((p) => ({ process: String(p.ProcessName), app: String(p.Desc || p.ProcessName), title: String(p.MainWindowTitle ?? ''), pid: Number(p.Id), path: p.Path ? String(p.Path) : null }))
      .filter((p) => !/^(sakhi|electron|ApplicationFrameHost|TextInputHost|SystemSettings)$/i.test(p.process));
  },
};

/* ─── State ──────────────────────────────────────────────────────────── */
const savedFile = () => path.join(securityDir(), 'away.json');
let status: AwayStatus = { active: false, startedAt: null, until: null, lid: false, approve: false, apps: [], answered: 0, last: null, idleSeconds: null };
let awake: { stop(): void } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let watcher: ReturnType<typeof setTimeout> | undefined;
let context: RequestContext | null = null;
let generation = 0;

function readSaved(): Saved | null {
  try { return JSON.parse(fs.readFileSync(savedFile(), 'utf8')) as Saved; } catch { return null; }
}
function writeSaved(s: Saved | null) {
  try {
    if (!s) fs.rmSync(savedFile(), { force: true });
    else { fs.mkdirSync(path.dirname(savedFile()), { recursive: true }); fs.writeFileSync(savedFile(), JSON.stringify(s)); }
  } catch { /* the restore at next start is best effort */ }
}

export const awayStatus = (): AwayStatus => ({ ...status, apps: [...status.apps] });

/** What turning away mode on with approvals would widen, so the caller knows whether to ask for the PIN. */
export function awayNeedsOwner(approve: boolean): boolean {
  if (!approve) return false;
  const p = getProtection();
  return !p.autopilot.enabled || p.idle.enabled;
}

export interface AwayStart { minutes: number | null; lid: boolean; approve: boolean; apps: AwayApp[] }

export async function startAway(opts: AwayStart, ownerVerified: boolean): Promise<AwayStatus> {
  if (status.active) await stopAway('restarted');
  const minutes = opts.minutes === null ? null : Math.max(5, Math.min(24 * 60, Math.round(Number(opts.minutes) || 60)));
  const apps = (opts.apps ?? []).filter((a) => a && typeof a.process === 'string' && /^[\w .-]{1,80}$/.test(a.process)).slice(0, 8);
  const approve = opts.approve === true && apps.length > 0;

  const saved: Saved = { lid: null, protection: null, until: minutes === null ? null : new Date(Date.now() + minutes * 60_000).toISOString(),
    run: { approve, apps, lid: Boolean(opts.lid) } };

  /* Widening first, so a missing PIN stops everything before anything changed. */
  if (approve) {
    const p = getProtection();
    saved.protection = { autopilot: p.autopilot.enabled, idle: p.idle.enabled };
    /* Throws ProtectionRejected('owner') without the PIN, and nothing changes. */
    updateProtection({ autopilot: { enabled: true }, idle: { enabled: false } }, ownerVerified);
  }
  if (opts.lid) {
    try {
      saved.lid = await awaySystem.readLid();
      if (saved.lid) await awaySystem.writeLid({ ac: 0, dc: 0 });
    } catch {
      saved.lid = null;
    }
  }
  writeSaved(saved);
  run(saved, apps, approve);
  logTrust({
    operation: 'away.start', risk: approve ? 'high' : 'medium',
    args: { minutes: minutes === null ? 'until stopped' : String(minutes), lid: String(Boolean(status.lid)), apps: apps.map((a) => a.app).join(', ').slice(0, 120) },
    message: `Away mode started${minutes === null ? '' : ` for ${minutes} minutes`}${status.lid ? ', running with the lid closed' : ''}${approve ? `, answering prompts in ${apps.map((a) => a.app).join(', ')}` : ''}.`,
  });
  return awayStatus();
}

/** Starts the running parts from what was saved (a fresh start, or carrying on after a restart). */
function run(saved: Saved, apps: AwayApp[], approve: boolean) {
  const gen = ++generation;
  awake = awaySystem.keepAwake((s) => { if (gen === generation) status.idleSeconds = s; });
  status = {
    active: true, startedAt: new Date().toISOString(), until: saved.until, lid: Boolean(saved.lid), approve, apps,
    answered: 0, last: null, idleSeconds: null,
  };
  if (saved.until) {
    const left = Math.max(1000, Date.parse(saved.until) - Date.now());
    timer = setTimeout(() => void stopAway('time-up'), Math.min(left, 2 ** 31 - 1));
    timer.unref?.();
  }
  if (approve) {
    const admitted = admitDesktop({ via: 'keyboard', message: 'Away mode: answer approval prompts in chosen apps', panel: true, channel: 'away-mode' });
    context = admitted.outcome === 'route' ? admitted.context : null;
    if (context) scheduleWatch(gen, 3000);
  }
}

export async function stopAway(reason: 'stopped' | 'time-up' | 'restarted' | 'shutdown' = 'stopped'): Promise<AwayStatus> {
  generation++;
  clearTimeout(timer); clearTimeout(watcher);
  awake?.stop(); awake = null;
  context = null;
  const wasActive = status.active;
  await restore(readSaved());
  status = { ...status, active: false, idleSeconds: null };
  if (wasActive) {
    logTrust({ operation: 'away.stop', args: { reason, answered: String(status.answered) },
      message: reason === 'time-up' ? `Away mode ended on its timer after answering ${status.answered} prompt(s).` : `Away mode was stopped after answering ${status.answered} prompt(s).` });
  }
  return awayStatus();
}

/** Puts back what away mode changed. Narrowing only, so it never needs the PIN. */
async function restore(saved: Saved | null) {
  if (!saved) return;
  if (saved.lid) { try { await awaySystem.writeLid(saved.lid); } catch { /* left for the next start */ return; } }
  if (saved.protection) {
    try { updateProtection({ autopilot: { enabled: saved.protection.autopilot }, idle: { enabled: saved.protection.idle } }, false); }
    catch { /* a later change by the owner wins */ }
  }
  writeSaved(null);
}

/**
 * At start-up: away mode that was running when the backend stopped carries on
 * until its time is up (the PIN was given when it started); one whose time
 * has passed is undone.
 */
export async function recoverAway(): Promise<void> {
  const saved = readSaved();
  if (!saved) return;
  if (saved.run && (saved.until === null || Date.parse(saved.until) > Date.now() + 60_000)) {
    run(saved, saved.run.apps, saved.run.approve);
    logTrust({ operation: 'away.resumed', message: 'Away mode carried on after Sakhi restarted.' });
    return;
  }
  await restore(saved);
  logTrust({ operation: 'away.restored', message: 'Settings changed by away mode were put back after Sakhi restarted.' });
}

/* ─── Watching the chosen apps ───────────────────────────────────────── */
const WATCH_MS = 8000;
/** The owner is at the keyboard: do not pull windows to the front under them. */
const PRESENT_S = 45;

function scheduleWatch(gen: number, delay = WATCH_MS) {
  watcher = setTimeout(() => void watchOnce(gen).finally(() => { if (gen === generation && status.active) scheduleWatch(gen); }), delay);
  watcher.unref?.();
}

export async function watchOnce(gen = generation): Promise<void> {
  if (!status.active || !status.approve || !context || gen !== generation) return;
  if (status.idleSeconds !== null && status.idleSeconds < PRESENT_S) return;
  for (const app of status.apps) {
    if (gen !== generation) return;
    const signal = AbortSignal.timeout(20_000);
    const seen = await awaySystem.elements(app.process, signal).catch(() => null);
    if (!seen?.ok || !seen.elements?.length || !hasApprovePrompt(seen.elements)) continue;
    /* The press is made in the window in front, so that window is brought forward first. */
    const focused = await awaySystem.focus(app.process).catch(() => null);
    if (!focused?.success) { status.last = `Couldn't bring ${app.app} forward to answer its prompt.`; continue; }
    await new Promise((r) => setTimeout(r, 400));
    const fg = await awaySystem.foreground().catch(() => null);
    if (!fg) continue;
    const fresh = await awaySystem.elements(app.process, AbortSignal.timeout(20_000)).catch(() => null);
    const elements: UiElement[] = fresh?.ok && fresh.elements ? fresh.elements : seen.elements;
    const r = await considerDialog({ app: app.process, pid: fg.pid, title: fg.title, elements }, context).catch(() => 'failed' as const);
    if (r === 'verified' || r === 'unverified') { status.answered++; status.last = `Answered a prompt in ${app.app}.`; }
    else if (r === 'refused') status.last = `A prompt in ${app.app} needs you — it was sent to your phone and the island.`;
    else if (r === 'ambiguous') status.last = `${app.app} is asking something with more than one possible answer — it needs you.`;
  }
}

/** For tests. */
export function _resetAway() { generation++; clearTimeout(timer); clearTimeout(watcher); awake?.stop(); awake = null; context = null;
  status = { active: false, startedAt: null, until: null, lid: false, approve: false, apps: [], answered: 0, last: null, idleSeconds: null }; }
export function _setAwayContext(c: RequestContext | null) { context = c; }
