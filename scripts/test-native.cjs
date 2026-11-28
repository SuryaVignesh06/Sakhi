const { spawn } = require('child_process');
const path = require('path');

const exe = path.join(__dirname, '..', 'native', 'sakhi-native.exe');
const proc = spawn(exe, [], {
  stdio: ['pipe', 'pipe', 'inherit'],
  windowsHide: true
});

proc.on('exit', (code, sig) => {
  console.log('Process exited with code:', code, sig);
});

proc.stdout.on('data', (d) => {
  console.log('[STDOUT]:', d.toString().trim());
});

setTimeout(() => {
  console.log('Sending set_vol 0.40...');
  proc.stdin.write(JSON.stringify({ cmd: 'set_vol', v: 0.40 }) + '\n');
}, 500);

setTimeout(() => {
  console.log('Sending set_vol 0.80...');
  proc.stdin.write(JSON.stringify({ cmd: 'set_vol', v: 0.80 }) + '\n');
}, 1500);

setTimeout(() => {
  console.log('Sending set_vol 0.20...');
  proc.stdin.write(JSON.stringify({ cmd: 'set_vol', v: 0.20 }) + '\n');
}, 2500);

setTimeout(() => {
  proc.kill();
  process.exit(0);
}, 3500);
