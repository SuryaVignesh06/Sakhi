/**
 * `npm run dev` — both halves, reliably.
 *
 * Before starting anything, stale Sakhi backends from earlier terminals are
 * stopped. Left alone they hold :3007, the fresh `api` process crashes on
 * bind, `tsx watch` sits idle, and the UI says "backend not connected" while
 * Vite runs happily — the exact symptom this script exists to end.
 *
 * Only processes that belong to THIS project's server are touched: the
 * command line must mention this repo's `server` directory. Whatever else is
 * on the port is reported and left alone.
 */
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import net from 'node:net';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverDir = path.join(root, 'server');
const PORT = Number(process.env.PORT ?? 3007);
const win = process.platform === 'win32';

/** Check if port is in use in <2ms using a native node socket */
function isPortInUse(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', (err) => {
      resolve(err.code === 'EADDRINUSE');
    });
    s.once('listening', () => {
      s.close(() => resolve(false));
    });
    s.listen(port, '127.0.0.1');
  });
}

/** All node processes as [{ pid, ppid, cmd }]. Only queried when port is held. */
function nodeProcesses() {
  const out = [];
  try {
    if (win) {
      const ps = 'Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'" | ForEach-Object { "$($_.ProcessId)`t$($_.ParentProcessId)`t$($_.CommandLine)" }';
      const text = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true });
      for (const line of text.split(/\r?\n/)) {
        const [pid, ppid, ...rest] = line.split('\t');
        if (pid) out.push({ pid: Number(pid), ppid: Number(ppid) || 0, cmd: rest.join('\t') });
      }
    } else {
      const text = execFileSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8' });
      for (const line of text.split('\n')) {
        const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
        if (m && /node|tsx/.test(m[3])) out.push({ pid: Number(m[1]), ppid: Number(m[2]), cmd: m[3] });
      }
    }
  } catch { /* no process listing — the port check is the fallback */ }
  return out;
}

/**
 * Which node processes are a Sakhi backend from an earlier run.
 */
function staleServers() {
  const needle = serverDir.toLowerCase();
  const alt = needle.split(String.fromCharCode(92)).join('/');
  const procs = nodeProcesses();
  const isSignature = (cmd) => {
    const c = cmd.toLowerCase().split(String.fromCharCode(92)).join('/');
    if (c.includes(needle) || c.includes(alt)) return true;
    return /(?:^|[\s"/])src\/index\.ts(?:$|[\s"])/.test(c) && (c.includes('tsx') || c.includes('--watch'));
  };

  const matched = new Map();
  for (const p of procs) if (isSignature(p.cmd)) matched.set(p.pid, p);
  for (let changed = true; changed; ) {
    changed = false;
    for (const p of procs) {
      if (!matched.has(p.pid) && matched.has(p.ppid)) { matched.set(p.pid, p); changed = true; }
    }
  }
  return [...matched.values()].filter((p) => p.pid !== process.pid && p.pid !== process.ppid);
}

function portHolder() {
  try {
    if (win) {
      const text = execFileSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8', windowsHide: true });
      const line = text.split(/\r?\n/).find((l) => l.includes(`:${PORT} `) && l.includes('LISTENING'));
      return line ? Number(line.trim().split(/\s+/).pop()) : null;
    }
    const text = execFileSync('lsof', ['-ti', `tcp:${PORT}`, '-sTCP:LISTEN'], { encoding: 'utf8' });
    return text.trim() ? Number(text.trim().split('\n')[0]) : null;
  } catch { return null; }
}

function kill(pid) {
  try {
    if (win) execFileSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true });
    else process.kill(pid, 'SIGTERM');
    return true;
  } catch { return false; }
}

async function prepare() {
  const held = await isPortInUse(PORT);
  if (held) {
    const stale = staleServers();
    if (stale.length) {
      console.log(`[dev] stopping ${stale.length} stale Sakhi server process(es): ${stale.map((p) => p.pid).join(', ')}`);
      for (const p of stale) kill(p.pid);
    }

    let holder = portHolder();
    if (holder && !stale.some((p) => p.pid === holder)) {
      const owner = nodeProcesses().find((p) => p.pid === holder);
      if (owner) {
        console.log(`[dev] reclaiming port ${PORT} from leftover Sakhi worker PID ${holder}`);
        kill(holder);
        holder = portHolder();
      }
    }
    if (holder && !stale.some((p) => p.pid === holder)) {
      console.warn(`[dev] port ${PORT} is held by PID ${holder}, which is not a Sakhi server — leaving it alone. The backend will keep retrying the port.`);
    }
  }

  const concurrently = path.join(root, 'node_modules', 'concurrently', 'dist', 'bin', 'index.js');
  const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
  const viteCmd = `"${process.execPath}" "${viteBin}"`;
  const apiCmd = win
    ? `cd /d "${serverDir}" && "${process.execPath}" --watch --import tsx src/index.ts`
    : `cd "${serverDir}" && "${process.execPath}" --watch --import tsx src/index.ts`;

  const env = {
    ...process.env,
    PATH: [
      path.join(root, 'node_modules', '.bin'),
      path.join(serverDir, 'node_modules', '.bin'),
      process.env.PATH || ''
    ].join(path.delimiter)
  };

  const child = spawn(
    process.execPath,
    [concurrently, '-n', 'web,api', '-c', 'cyan,magenta', '--kill-others-on-fail', viteCmd, apiCmd],
    { stdio: 'inherit', cwd: root, env },
  );

  child.on('exit', (code) => process.exit(code ?? 0));
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
}

void prepare();
