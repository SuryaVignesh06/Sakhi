// Loaded before test modules. No test may use the user's live database or vault.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sakhi-tests-'));
process.env.USERPROFILE = root;
process.env.LOCALAPPDATA = path.join(root, 'Local');
process.env.APPDATA = path.join(root, 'Roaming');
process.env.TEMP = path.join(root, 'Temp');
process.env.TMP = process.env.TEMP;
fs.mkdirSync(process.env.TEMP, { recursive: true });
process.env.DATABASE_URL = `file:${path.join(root, 'test.db').replaceAll('\\', '/')}`;
process.env.SAKHI_DATA_DIR = path.join(root, 'data');
process.env.SAKHI_SECURITY_DIR = path.join(root, 'security');
process.env.SAKHI_JOBS_FILE = path.join(root, 'jobs.json');
process.env.SAKHI_MEDIA_CONTROL = 'off';
for (const name of Object.keys(process.env)) {
  if (/(API_KEY|ACCESS_TOKEN|SECRET)$/.test(name)) delete process.env[name];
}
process.on('exit', () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });
