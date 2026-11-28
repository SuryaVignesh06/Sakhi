import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';

fs.mkdirSync('/data', { recursive: true });
if (!fs.existsSync('/data/sakhi.db')) fs.copyFileSync('/app/empty.db', '/data/sakhi.db');
const backend = spawn(process.execPath, ['/app/server/dist/index.js'], {
  cwd: '/app/server', env: process.env, stdio: 'inherit',
});
backend.on('exit', code => process.exit(code ?? 1));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => backend.kill(signal));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff': 'font/woff', '.woff2': 'font/woff2' };
const web = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (/^\/(api(?:\/|$)|events(?:\?|$)|desktop-login(?:\?|$))/.test(req.url)) {
    const upstream = http.request({ host: '127.0.0.1', port: 3007, path: req.url, method: req.method, headers: req.headers }, response => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    upstream.on('error', () => { res.writeHead(503); res.end('Sakhi backend is starting.'); });
    req.on('aborted', () => upstream.destroy());
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
    return;
  }
  let file;
  try { file = path.resolve('/app/dist', `.${decodeURIComponent(pathname === '/' ? '/index.html' : pathname)}`); }
  catch { res.writeHead(400); res.end(); return; }
  if (!file.startsWith('/app/dist/') || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404); res.end(); return;
  }
  res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
});
web.on('upgrade', (req, socket, head) => {
  if (!req.url.startsWith('/events')) { socket.destroy(); return; }
  const upstream = net.connect(3007, '127.0.0.1', () => {
    upstream.write(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n${req.rawHeaders.reduce((lines, value, i, all) => i % 2 ? lines : `${lines}${value}: ${all[i + 1]}\r\n`, '')}\r\n`);
    if (head.length) upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
  socket.on('close', () => upstream.destroy());
});
web.listen(5173, '0.0.0.0', () => console.log('Sakhi web: http://localhost:5173 (sign in at /desktop-login)'));
