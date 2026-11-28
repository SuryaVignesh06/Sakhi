import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Electron handles repeat launches through its single-instance lock.

const args = process.argv.slice(2);
if (!args.length) {
  args.push('.', '--dev');
}

const electronCli = path.join(root, 'node_modules', 'electron', 'cli.js');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(process.execPath, [electronCli, ...args], {
  cwd: root,
  stdio: 'inherit',
  env,
});

child.on('exit', (code) => process.exit(code ?? 0));
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    try { child.kill(sig); } catch {}
  });
}

