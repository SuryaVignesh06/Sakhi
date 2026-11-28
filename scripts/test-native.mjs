// scripts/test-native.mjs
import { spawn } from 'child_process';
import path from 'path';

const exe = path.join(process.cwd(), 'native', 'sakhi-native.exe');
console.log('Spawning:', exe);
const proc = spawn(exe, [], { stdio: ['pipe', 'pipe', 'inherit'] });

proc.stdout.on('data', (buf) => {
  const lines = buf.toString().split('\n').map(l => l.trim()).filter(Boolean);
  for (const line of lines) {
    console.log('[sakhi-native]', line);
  }
});

setTimeout(() => {
  console.log('Sending ping...');
  proc.stdin.write(JSON.stringify({ cmd: 'ping' }) + '\n');
}, 100);

setTimeout(() => {
  console.log('Subscribing to stats...');
  proc.stdin.write(JSON.stringify({ cmd: 'stats_sub' }) + '\n');
}, 300);

setTimeout(() => {
  console.log('Shutting down helper...');
  proc.kill();
  process.exit(0);
}, 1500);
