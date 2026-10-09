import assert from 'node:assert/strict';
import { subscribeNowPlaying, nowPlaying, stopMediaMonitor } from '../server/src/remote/media.ts';
let close;
try {
  const observed = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Native media reader did not deliver a frame')), 15_000);
    close = subscribeNowPlaying(media => { clearTimeout(timeout); resolve(media); });
  });
  assert.equal(typeof observed.active, 'boolean');
  const start = performance.now(), cached = await nowPlaying();
  assert.equal(typeof cached.active, 'boolean');
  assert.ok(performance.now() - start < 100, 'A warm media request must reuse the resident reader');
  console.log(JSON.stringify({ active: observed.active, status: observed.status, warmReadMs: Math.round(performance.now() - start) }));
  console.log('PASS: native media subscription returns valid playback state; warm reads avoid a new PowerShell process');
} finally { close?.(); stopMediaMonitor(); }
