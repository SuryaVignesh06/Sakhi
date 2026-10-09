import { browserBridge } from '../browser/bridge.js';
import { clickMouse } from '../remote/agent.js';
import { youtubeAdState } from '../remote/vision.js';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// Automatic capture/actions are disabled until they carry trusted origin scopes.
export function afterYouTubeOpened(opts: { resolved: boolean; log?: (line: string) => void }): void {
  opts.log?.('Automatic YouTube follow-up is disabled; request a foreground action.');
}

export async function skipAdNow(signal?: AbortSignal): Promise<'skipped' | 'no_ad' | 'helper' | 'unavailable'> {
  if (browserBridge.connected()) return 'helper'; // the helper skips in the page already
  for (let i = 0; i < 7; i++) {
    if (signal?.aborted) break;
    const s = await youtubeAdState(signal).catch(() => null);
    if (!s) return 'unavailable';
    if (!s.ad) return 'no_ad';
    if (s.skip) { await clickMouse(s.skip.nx, s.skip.ny, 'left', 1); return 'skipped'; }
    await sleep(3000);
  }
  return 'no_ad';
}
