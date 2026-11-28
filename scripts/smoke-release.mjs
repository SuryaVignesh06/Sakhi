import { _electron } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const data = path.join(root, '.test-temp', 'release-smoke');
fs.mkdirSync(data, { recursive: true });
const env = { ...process.env, APPDATA: data, LOCALAPPDATA: data, PORT: '3107',
  SAKHI_SECURITY_DIR: path.join(data, 'security'), SAKHI_JOBS_FILE: path.join(data, 'jobs.json') };
delete env.ELECTRON_RUN_AS_NODE;
const app = await _electron.launch({ executablePath: path.join(root, 'release/win-unpacked/Sakhi.exe'),
  args: [`--user-data-dir=${path.join(data, 'chromium')}`], env, timeout: 60000 });
app.process().stdout.on('data', chunk => process.stdout.write(chunk));
app.process().stderr.on('data', chunk => process.stderr.write(chunk));
try {
  console.log('Runtime:', await app.evaluate(({ app }) => ({ packaged: app.isPackaged, userData: app.getPath('userData') })));
  const page = await app.firstWindow({ timeout: 60000 });
  await page.waitForLoadState('domcontentloaded');
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.screenshot({ path: path.join(data, 'desktop-1920x1080.png') });
  const deadline = Date.now() + 60000;
  let healthy = false;
  while (Date.now() < deadline) {
    try {
      const r = await fetch('http://127.0.0.1:3107/api/health');
      if (r.ok) { console.log('Backend:', await r.text()); healthy = true; break; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  if (!healthy) throw new Error('Packaged backend did not become healthy.');
  console.log('Packaged app smoke test passed.');
} finally { await app.close(); }
