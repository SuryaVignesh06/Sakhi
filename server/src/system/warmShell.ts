import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { keepFullSpeed } from './fullSpeed.js';

/**
 * A PowerShell that is already running when it is needed.
 *
 * Every look at a window and every click Sakhi makes through Windows UI
 * Automation runs a PowerShell script, and starting PowerShell with the
 * automation libraries costs about 0.7 s on this hardware (measured: 640–870
 * ms) — paid three or four times for a single "click Save". A spare process is
 * started in the background after each use, with the libraries loaded, so the
 * next script starts immediately.
 *
 * Each process still runs exactly one script and then exits — nothing is
 * shared between two runs, the same as starting a fresh one. The spare goes
 * away after a couple of idle minutes so it does not sit in memory.
 */

const IS_WIN = process.platform === 'win32';
const IDLE_MS = 120_000;
const PRELOAD = 'Add-Type -AssemblyName WindowsBase, UIAutomationClient, UIAutomationTypes; Add-Type -AssemblyName System.Runtime.WindowsRuntime';

let spare: ChildProcessWithoutNullStreams | null = null;
let idle: NodeJS.Timeout | undefined;

function launch(): ChildProcessWithoutNullStreams {
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'],
    { windowsHide: true, stdio: 'pipe' });
  if (child.pid) keepFullSpeed(child.pid);
  child.on('error', () => { if (spare === child) spare = null; });
  child.on('exit', () => { if (spare === child) spare = null; });
  child.stdin.on('error', () => { /* the process went away; the run reports it */ });
  child.stdin.write(`${PRELOAD}\n`);
  return child;
}

function refill() {
  if (!IS_WIN || spare) return;
  spare = launch();
  clearTimeout(idle);
  idle = setTimeout(() => { const s = spare; spare = null; s?.kill(); }, IDLE_MS);
  idle.unref?.();
}

const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;

export interface WarmError extends Error { code?: string | number; killed?: boolean; stderr?: string }

/**
 * Runs one script with arguments and resolves with its output, like
 * `execFile('powershell.exe', ['-File', script, ...args])`. Errors carry the
 * same `code` / `killed` / `stderr` fields callers already read.
 */
export function runWarmScript(script: string, args: string[], opts: { signal?: AbortSignal; timeout: number; maxBuffer: number }): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) { const e = new Error('The operation was aborted') as WarmError; e.name = 'AbortError'; reject(e); return; }
    const child = spare ?? launch();
    spare = null;
    let stdout = '', stderr = '', settled = false;
    const done = (error: WarmError | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      if (error) { try { child.kill(); } catch { /* gone */ } reject(error); } else resolve({ stdout, stderr });
      /* The next one is started now, while nobody is waiting on it. */
      setImmediate(refill);
    };
    const fail = (message: string, extra: Partial<WarmError>) => Object.assign(new Error(message), extra) as WarmError;
    const onAbort = () => { const e = fail('The operation was aborted', {}); e.name = 'AbortError'; done(e); };
    const timer = setTimeout(() => done(fail('PowerShell timed out', { killed: true, code: 'ETIMEDOUT', stderr })), opts.timeout);
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      stdout += d;
      if (stdout.length > opts.maxBuffer) done(fail('stdout maxBuffer length exceeded', { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }));
    });
    child.stderr.on('data', (d: string) => { if (stderr.length < 64_000) stderr += d; });
    child.on('error', (e) => done(fail(e.message, { code: (e as NodeJS.ErrnoException).code, stderr })));
    child.on('exit', (code) => {
      if (code === 0) done(null);
      else done(fail(`PowerShell exited with code ${code}`, { code: code ?? 'EXIT', stderr }));
    });
    /* `exit` inside the script ends only the script; the host then exits with
       the script's success or failure, as a fresh process would have. */
    child.stdin.write(`try { & ${quote(script)} ${args.map(quote).join(' ')} } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }; exit 0\n`);
  });
}
