import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * A throwaway world for the gateway tests.
 *
 * Imported FIRST by every gateway test file, so the environment is set before
 * any module that reads it is evaluated. Everything the tests read, write or
 * delete lives under one temp folder made of synthetic files; nothing here
 * goes near the user's real folders, the real policy or the real audit log.
 */

export const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sakhi-gw-')));

process.env.SAKHI_SECURITY_DIR = path.join(TMP, 'security');
process.env.FF_FILES_ROOT = path.join(TMP, 'workspace');
process.env.SAKHI_AUTONOMY = 'assisted';
delete process.env.AUTO_APPROVE_TOOLS;

export const DIRS = {
  /** Approved: stands in for the user's Documents and Downloads. */
  docs: path.join(TMP, 'Documents'),
  downloads: path.join(TMP, 'Downloads'),
  workspace: path.join(TMP, 'workspace'),
  /** Neither approved nor restricted. */
  outside: path.join(TMP, 'outside'),
  /** Fenced off through the policy, the way a user would in Settings. */
  vault: path.join(TMP, 'vault'),
};

for (const d of Object.values(DIRS)) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(DIRS.docs, 'notes.txt'), 'synthetic notes\n');
fs.writeFileSync(path.join(DIRS.docs, 'report.md'), 'synthetic report\n');
fs.writeFileSync(path.join(DIRS.outside, 'other.txt'), 'synthetic, outside every approved folder\n');
fs.writeFileSync(path.join(DIRS.vault, 'secret.txt'), 'SYNTHETIC-SECRET (fixture)\n');

process.on('exit', () => {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* best effort */ }
});
