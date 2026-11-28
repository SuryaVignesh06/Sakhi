const path = require('node:path');
const { execFile } = require('node:child_process');

function validateAppearance(request) {
  if (!request || !['status', 'apply', 'restore', 'taskbar'].includes(request.action)) throw new Error('Unknown appearance action');
  if (request.action === 'apply' && (!['dark', 'light'].includes(request.mode) || typeof request.transparency !== 'boolean')) throw new Error('Invalid Windows appearance');
  return request;
}
function windowsAppearance(request, userData) {
  validateAppearance(request);
  if (process.platform !== 'win32') return Promise.resolve({ supported: false });
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'windowsAppearance.ps1'), '-Action', request.action, '-Mode', request.mode || 'dark', '-Transparency', request.transparency === false ? 'off' : 'on', '-BackupPath', path.join(userData, 'windows-appearance-backup.json')], { windowsHide: true, timeout: 30000, maxBuffer: 512 * 1024 }, (error, stdout, stderr) => {
      if (error) return reject(new Error(stderr.trim() || error.message));
      try { resolve(JSON.parse(stdout.replace(/^\uFEFF/, '').trim())); } catch { reject(new Error('Windows returned an unreadable appearance status')); }
    });
  });
}
module.exports = { windowsAppearance, validateAppearance };
