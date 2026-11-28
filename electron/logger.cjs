// electron/logger.cjs — Rotating diagnostic logger in userData/logs + last 50 errors ring buffer
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 1024 * 1024; // 1 MB per file
const MAX_FILES = 3;
const MAX_RECENT_ERRORS = 50;

let logDir = null;
const recentErrors = []; // newest first
const subsystemStatus = {
  helper: { ok: false, detail: 'Initializing' },
  ai: { ok: false, detail: 'Not checked' },
  wake: { ok: false, detail: 'Not started' },
  stt: { ok: true, detail: 'Idle' },
  media: { ok: true, detail: 'Idle' },
  clipboard: { ok: true, detail: 'Active' },
  audio: { ok: false, detail: 'Initializing' },
  brightness: { ok: false, detail: 'Initializing' }
};

function initLogger(userDataPath) {
  if (!userDataPath) return;
  logDir = path.join(userDataPath, 'logs');
  try {
    fs.mkdirSync(logDir, { recursive: true });
  } catch {}
}

function rotateIfNeeded(logFile) {
  try {
    if (!fs.existsSync(logFile)) return;
    const st = fs.statSync(logFile);
    if (st.size < MAX_BYTES) return;
    for (let i = MAX_FILES - 1; i >= 1; i--) {
      const src = i === 1 ? logFile : `${logFile}.${i - 1}`;
      const dst = `${logFile}.${i}`;
      if (fs.existsSync(src)) {
        try { fs.renameSync(src, dst); } catch {}
      }
    }
  } catch {}
}

function writeLine(level, subsystem, message, detail = '') {
  const ts = new Date().toISOString();
  const line = `[${ts}] [${level}] [${subsystem}] ${message}${detail ? ' | ' + detail : ''}\n`;
  if (logDir) {
    try {
      const logFile = path.join(logDir, 'sakhi.log');
      rotateIfNeeded(logFile);
      fs.appendFileSync(logFile, line, 'utf8');
    } catch {}
  }
}

function setSubsystemStatus(name, ok, detail = '') {
  if (!name) return;
  subsystemStatus[name] = { ok: Boolean(ok), detail: String(detail || ''), ts: Date.now() };
}

let lastErrKey = '';
let lastErrAt = 0;

function recordError(subsystem, errOrMsg, detail = '') {
  const message = errOrMsg instanceof Error ? (errOrMsg.stack || errOrMsg.message) : String(errOrMsg || 'Unknown error');
  const shortMsg = errOrMsg instanceof Error ? errOrMsg.message : String(errOrMsg || 'Unknown error');
  const key = `${subsystem}::${shortMsg}::${String(detail || '').slice(0, 80)}`;
  const now = Date.now();
  if (key === lastErrKey && now - lastErrAt < 5000) return;
  lastErrKey = key;
  lastErrAt = now;
  recentErrors.unshift({
    ts: now,
    iso: new Date().toISOString(),
    subsystem: String(subsystem || 'app'),
    message: shortMsg.slice(0, 400),
    detail: String(detail || '').slice(0, 400)
  });
  if (recentErrors.length > MAX_RECENT_ERRORS) recentErrors.length = MAX_RECENT_ERRORS;
  writeLine('ERROR', subsystem || 'app', message, detail);
}

function recordInfo(subsystem, msg, detail = '') {
  writeLine('INFO', subsystem || 'app', msg, detail);
}

function getDiagnosticsSnapshot() {
  return {
    logDir,
    recentErrors: recentErrors.slice(),
    subsystems: { ...subsystemStatus }
  };
}

module.exports = {
  initLogger,
  setSubsystemStatus,
  recordError,
  recordInfo,
  getDiagnosticsSnapshot
};
