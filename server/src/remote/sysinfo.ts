import os from 'node:os';
import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/**
 * What this computer is doing, for the phone's dashboard.
 *
 * The rule throughout: a field that cannot be measured is `null`, never a
 * plausible-looking number. A battery percentage invented for a desktop with
 * no battery, or a GPU load copied from the CPU, would make the whole panel
 * untrustworthy — and the one thing a remote status display has to be is
 * trustworthy, because the user cannot walk over and check.
 *
 * No new dependency. `systeminformation` would give more, at the cost of a
 * large native-adjacent package for numbers that `os` and one platform command
 * already provide.
 */

export interface CpuInfo {
  model: string;
  cores: number;
  /** 0–100, or null where the platform will not say. */
  usage: number | null;
  /** 1-minute load average. Always null on Windows, which has no equivalent. */
  load1: number | null;
}

export interface MemoryInfo {
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  usedPercent: number;
}

export interface DiskInfo {
  mount: string;
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  usedPercent: number;
}

export interface BatteryInfo {
  percent: number;
  charging: boolean;
  /** Minutes remaining, where the OS estimates it. */
  minutesRemaining: number | null;
}

export interface SystemInfo {
  hostname: string;
  platform: NodeJS.Platform;
  osName: string;
  arch: string;
  uptimeSeconds: number;
  cpu: CpuInfo;
  memory: MemoryInfo;
  disks: DiskInfo[];
  /** null on a machine with no battery — a desktop, or a VM. */
  battery: BatteryInfo | null;
  gpus: string[];
  /** When this reading was taken. The phone shows the age, not just the value. */
  at: string;
}

/* ─── CPU ─────────────────────────────────────────────────────────── */

/**
 * CPU usage, measured rather than asked for.
 *
 * `os.cpus()` gives cumulative tick counters since boot, so a single reading
 * describes the whole uptime and is useless as "what is it doing now". Two
 * readings a moment apart give the interval, which is the number a person
 * means. 200ms is long enough to be stable and short enough that the phone's
 * request does not visibly wait on it.
 */
function cpuTicks(): { idle: number; total: number } {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    for (const value of Object.values(cpu.times)) total += value;
    idle += cpu.times.idle;
  }
  return { idle, total };
}

async function cpuUsage(sampleMs = 200): Promise<number | null> {
  const first = cpuTicks();
  await new Promise((r) => setTimeout(r, sampleMs));
  const second = cpuTicks();

  const totalDelta = second.total - first.total;
  const idleDelta = second.idle - first.idle;
  if (totalDelta <= 0) return null;

  return Math.max(0, Math.min(100, Math.round((1 - idleDelta / totalDelta) * 100)));
}

/* ─── DISKS ───────────────────────────────────────────────────────── */

async function disks(): Promise<DiskInfo[]> {
  try {
    return process.platform === 'win32' ? await windowsDisks() : await posixDisks();
  } catch {
    return [];
  }
}

async function windowsDisks(): Promise<DiskInfo[]> {
  /* DriveType 3 is a fixed local disk. Network drives and removable media are
     excluded deliberately: a disconnected mapped drive hangs the query, and a
     USB stick is not what "how much storage do I have" means. */
  const { stdout } = await run(
    'powershell.exe',
    [
      '-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | ' +
      'Select-Object DeviceID,Size,FreeSpace | ConvertTo-Json -Compress',
    ],
    { windowsHide: true, timeout: 10_000 }
  );

  const parsed = JSON.parse(stdout.trim() || 'null');
  const rows = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];

  return rows
    .map((r: { DeviceID: string; Size: number; FreeSpace: number }) => {
      const total = Number(r.Size) || 0;
      const free = Number(r.FreeSpace) || 0;
      return {
        mount: String(r.DeviceID ?? ''),
        totalBytes: total,
        freeBytes: free,
        usedBytes: total - free,
        usedPercent: total > 0 ? Math.round(((total - free) / total) * 100) : 0,
      };
    })
    .filter((d) => d.totalBytes > 0);
}

async function posixDisks(): Promise<DiskInfo[]> {
  /* -k for a unit that does not change with the shell's locale, -P for the
     POSIX single-line format — without it a long device name wraps and every
     column shifts. */
  const { stdout } = await run('df', ['-kP'], { timeout: 10_000 });
  const out: DiskInfo[] = [];

  for (const line of stdout.trim().split('\n').slice(1)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 6) continue;
    const [filesystem, totalKb, usedKb, freeKb] = parts;
    const mount = parts.slice(5).join(' ');

    /* Pseudo filesystems report sizes that are not storage. */
    if (!filesystem.startsWith('/dev/')) continue;

    const total = Number(totalKb) * 1024;
    const used = Number(usedKb) * 1024;
    const free = Number(freeKb) * 1024;
    if (!Number.isFinite(total) || total <= 0) continue;

    out.push({
      mount,
      totalBytes: total,
      usedBytes: used,
      freeBytes: free,
      usedPercent: Math.round((used / total) * 100),
    });
  }
  return out;
}

/* ─── BATTERY ─────────────────────────────────────────────────────── */

async function battery(): Promise<BatteryInfo | null> {
  try {
    if (process.platform === 'win32') return await windowsBattery();
    if (process.platform === 'darwin') return await macBattery();
    return await linuxBattery();
  } catch {
    return null;
  }
}

async function windowsBattery(): Promise<BatteryInfo | null> {
  const { stdout } = await run(
    'powershell.exe',
    [
      '-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Battery | ' +
      'Select-Object EstimatedChargeRemaining,BatteryStatus,EstimatedRunTime | ' +
      'ConvertTo-Json -Compress',
    ],
    { windowsHide: true, timeout: 10_000 }
  );

  const parsed = JSON.parse(stdout.trim() || 'null');
  const row = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!row) return null;

  const percent = Number(row.EstimatedChargeRemaining);
  if (!Number.isFinite(percent)) return null;

  /* BatteryStatus 2 is "AC power"; everything else means it is running on, or
     charging, the battery. Only 2 reliably means plugged in across drivers. */
  const charging = Number(row.BatteryStatus) === 2;

  /* 71582788 is the sentinel the WMI provider returns for "unknown", and it
     renders as 49 million hours if taken at face value. */
  const minutes = Number(row.EstimatedRunTime);
  const minutesRemaining =
    Number.isFinite(minutes) && minutes > 0 && minutes < 10_000 ? minutes : null;

  return { percent: Math.round(percent), charging, minutesRemaining };
}

async function macBattery(): Promise<BatteryInfo | null> {
  const { stdout } = await run('pmset', ['-g', 'batt'], { timeout: 8000 });
  const percent = /(\d+)%/.exec(stdout);
  if (!percent) return null;

  const time = /(\d+):(\d\d)\s+remaining/.exec(stdout);
  return {
    percent: Number(percent[1]),
    charging: /AC Power/i.test(stdout),
    minutesRemaining: time ? Number(time[1]) * 60 + Number(time[2]) : null,
  };
}

async function linuxBattery(): Promise<BatteryInfo | null> {
  const base = '/sys/class/power_supply';
  const entries = await fs.readdir(base).catch(() => [] as string[]);
  const name = entries.find((e) => /^BAT/i.test(e));
  if (!name) return null;

  const read = async (file: string) =>
    (await fs.readFile(`${base}/${name}/${file}`, 'utf8').catch(() => '')).trim();

  const capacity = Number(await read('capacity'));
  if (!Number.isFinite(capacity)) return null;

  return {
    percent: Math.round(capacity),
    charging: /charging|full/i.test(await read('status')),
    minutesRemaining: null,
  };
}

/* ─── GPU ─────────────────────────────────────────────────────────── */

/**
 * GPU names only.
 *
 * Utilisation is deliberately absent: reading it needs a vendor SDK (NVML for
 * NVIDIA, ADL for AMD) that is present on some machines and not others, and a
 * number that silently means different things per vendor is worse than no
 * number. Names are universally available and answer the question people
 * actually ask of a status panel.
 */
async function gpus(): Promise<string[]> {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await run(
        'powershell.exe',
        [
          '-NoProfile', '-NonInteractive', '-Command',
          'Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name',
        ],
        { windowsHide: true, timeout: 10_000 }
      );
      return stdout.split('\n').map((s) => s.trim()).filter(Boolean);
    }

    if (process.platform === 'darwin') {
      const { stdout } = await run('system_profiler', ['SPDisplaysDataType'], { timeout: 15_000 });
      return [...stdout.matchAll(/Chipset Model:\s*(.+)/g)].map((m) => m[1].trim());
    }

    const { stdout } = await run('lspci', [], { timeout: 10_000 });
    return stdout
      .split('\n')
      .filter((l) => /VGA compatible controller|3D controller/i.test(l))
      .map((l) => l.replace(/^.*(?:VGA compatible controller|3D controller):\s*/i, '').trim());
  } catch {
    return [];
  }
}

/* ─── OS NAME ─────────────────────────────────────────────────────── */

function osName(): string {
  switch (process.platform) {
    case 'win32':
      /* Windows 11 reports a 10.0 kernel; build 22000 is the dividing line and
         the only thing that distinguishes it from Windows 10 here. */
      return Number(os.release().split('.')[2] ?? 0) >= 22000 ? 'Windows 11' : 'Windows 10';
    case 'darwin':
      return `macOS ${os.release()}`;
    case 'linux':
      return `Linux ${os.release()}`;
    default:
      return `${process.platform} ${os.release()}`;
  }
}

/* ─── THE READING ─────────────────────────────────────────────────── */

/**
 * Cached briefly.
 *
 * The phone polls this while its dashboard is open, and several of these
 * readings shell out. Two seconds is short enough that the panel is live and
 * long enough that three widgets on one screen cost one measurement.
 */
let cached: { at: number; value: SystemInfo } | null = null;
const TTL_MS = 2000;

export async function systemInfo(): Promise<SystemInfo> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value;

  const total = os.totalmem();
  const free = os.freemem();
  const used = total - free;

  const [usage, disk, batt, gpu] = await Promise.all([cpuUsage(), disks(), battery(), gpus()]);

  const value: SystemInfo = {
    hostname: os.hostname(),
    platform: process.platform,
    osName: osName(),
    arch: os.arch(),
    uptimeSeconds: Math.round(os.uptime()),
    cpu: {
      model: os.cpus()[0]?.model?.trim() ?? 'Unknown',
      cores: os.cpus().length,
      usage,
      /* Windows has no load average; Node returns zeros there, which would
         read as an idle machine rather than as an absent measurement. */
      load1: process.platform === 'win32' ? null : os.loadavg()[0],
    },
    memory: {
      totalBytes: total,
      usedBytes: used,
      freeBytes: free,
      usedPercent: total > 0 ? Math.round((used / total) * 100) : 0,
    },
    disks: disk,
    battery: batt,
    gpus: gpu,
    at: new Date().toISOString(),
  };

  cached = { at: Date.now(), value };
  return value;
}
