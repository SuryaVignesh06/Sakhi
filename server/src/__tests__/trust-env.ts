import { TMP, DIRS } from './gateway-env.js';
import path from 'node:path';
import { setTrustProtector } from '../trust/vault.js';

/**
 * The throwaway world for the trust, learning and autonomy tests.
 *
 * Builds on gateway-env (temp security folder, synthetic files) and adds the
 * things this layer reads: a jobs file of its own, an empty models folder so
 * the real voice model is never loaded, and a seal that does not start
 * PowerShell. Imported FIRST by every test file that uses it.
 *
 * The test PIN below is a fixture. It is never printed: assertions that
 * mention it say "the PIN", and the tests that look for it in logs fail with
 * a message that does not contain it.
 */

process.env.SAKHI_JOBS_FILE = path.join(TMP, 'jobs.json');
process.env.SAKHI_MODELS_DIR = path.join(TMP, 'models');
process.env.SAKHI_NO_TOAST = '1';

/* Reversible, and not plaintext on disk — enough to prove what is and is not
   written. The real DPAPI path has its own test in trust-pin.test.ts. */
export const fakeSeal = (data: Buffer) => Buffer.from(data.map((b) => b ^ 0x5a));
setTrustProtector(fakeSeal);

export const PIN = '48 20 71'.replace(/ /g, '');
export const OTHER_PIN = '90 31 56'.replace(/ /g, '');

export { TMP, DIRS };
