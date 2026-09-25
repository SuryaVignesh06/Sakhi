/**
 * Sakhi — YouTube helper.
 *
 * Runs on YouTube pages in the user's own Chrome profile, where Sakhi opens
 * the videos she is asked to play. Two jobs:
 *
 *   1. Ads. A "Skip" button is pressed the moment it appears. An ad that
 *      cannot be skipped is muted and run through at 16x speed, then the
 *      volume is put back — the video, not the ad, is what was asked for.
 *
 *   2. Playback. If a watch page comes up paused (Chrome's autoplay rules
 *      sometimes hold it), it is started — once, when the page opens. A video
 *      the user pauses by hand afterwards stays paused.
 *
 * No network requests, no storage, no permissions beyond these pages.
 */
(() => {
  const SKIP_SELECTORS = [
    '.ytp-skip-ad-button',
    '.ytp-ad-skip-button',
    '.ytp-ad-skip-button-modern',
    '.ytp-ad-skip-button-slot button',
    'button[id^="skip-button"]',
  ].join(',');

  let mutedByUs = false;
  let rateBefore = 1;
  let startedFor = '';

  const player = () => document.querySelector('#movie_player');
  const video = () => document.querySelector('#movie_player video, video.html5-main-video');

  function handleAds() {
    const p = player();
    const v = video();
    if (!p || !v) return;

    const skip = document.querySelector(SKIP_SELECTORS);
    if (skip instanceof HTMLElement && skip.offsetParent !== null) {
      skip.click();
      return;
    }

    const adShowing = p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting');
    if (adShowing) {
      if (!mutedByUs) {
        mutedByUs = !v.muted;
        rateBefore = v.playbackRate || 1;
      }
      v.muted = true;
      try { v.playbackRate = 16; } catch { /* some ads refuse; muting still helps */ }
      if (Number.isFinite(v.duration) && v.duration > 0 && v.currentTime < v.duration - 0.3) {
        try { v.currentTime = v.duration - 0.1; } catch { /* not seekable */ }
      }
    } else if (mutedByUs) {
      v.muted = false;
      try { v.playbackRate = rateBefore; } catch { /* ignore */ }
      mutedByUs = false;
    }
  }

  function ensurePlaying() {
    if (!location.pathname.startsWith('/watch')) return;
    const id = new URLSearchParams(location.search).get('v') || '';
    if (!id || startedFor === id) return;
    const p = player();
    const v = video();
    if (!p || !v || p.classList.contains('ad-showing')) return;
    // Give YouTube's own autoplay a moment first.
    if (v.readyState >= 2 && v.paused) {
      v.play().catch(() => {
        document.querySelector('.ytp-play-button')?.click();
      });
    }
    if (v.readyState >= 2) startedFor = id;
  }

  const tick = () => { handleAds(); ensurePlaying(); };
  setInterval(tick, 400);
  new MutationObserver(tick).observe(document.documentElement, {
    subtree: true,
    attributes: true,
    attributeFilter: ['class'],
  });
})();
