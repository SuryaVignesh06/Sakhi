// src/widget/music-widget.js — WebGL2 Song-Key Aurora Music Card, Coverflow Deck & Live Lyrics
import { icon } from '../shared/icons.js';
import { fetchLyrics, findActiveLyricIndex } from '../shared/lyrics.js';
import { mountAurora } from '../shared/aurora-gl.ts';

let activeLyricsRequestKey = '';
let activeLyricsData = { found: false, synced: false, lines: [], loading: false, query: '' };
let lastLyricIdx = -1;
let lastTimelineStamp = Date.now();
let lastTimelineTrackKey = '';

export function noteMusicTimelineSync(track) {
  const key = track?.title ? `${track.title}::${track.artist || ''}::${Math.round(track.pos ?? track.position ?? 0)}` : '';
  if (key !== lastTimelineTrackKey) {
    lastTimelineTrackKey = key;
    lastTimelineStamp = Date.now();
  }
}

function getEffectivePos(state) {
  const track = state?.currentTrack || {};
  const basePos = Number(track.pos ?? track.position ?? 0);
  const isPlaying = Boolean(state?.mediaPlaying && track.playing !== false);
  if (!isPlaying || !track.title) return basePos;
  const elapsed = Math.max(0, Math.min(2.2, (Date.now() - lastTimelineStamp) / 1000));
  const dur = Number(track.duration || 0);
  return dur > 0 ? Math.min(dur, basePos + elapsed) : basePos + elapsed;
}

const auroraRegistry = new Map();
const auroraBaseOpts = new Map();

let rawAudioLevel = 0;
let lastRealAudioAt = 0;
let beatFast = 0;
let beatSlow = 0.08;
let beatEnergy = 0;
let beatRafId = 0;

function sweepDetachedAuroras() {
  for (const [host, ctrl] of auroraRegistry.entries()) {
    if (!host.isConnected) {
      ctrl.destroy();
      auroraRegistry.delete(host);
      auroraBaseOpts.delete(host);
    }
  }
}

function applyBeatModulatedOpts(ctrl, base, energy) {
  if (!ctrl || !base) return;
  if (base.paused) {
    ctrl.update(base);
    return;
  }
  const e = Math.max(0, Math.min(1, energy));
  ctrl.update({
    ...base,
    amplitude: base.amplitude * (0.85 + e * 1.45),
    height: Math.min(0.95, base.height + e * 0.18),
    speed: base.speed * (0.78 + e * 2.05),
    glow: base.glow + e * 0.44,
    brightness: Math.min(1.48, base.brightness + e * 0.46)
  });
}

function tickMusicBeatLoop() {
  beatRafId = 0;
  sweepDetachedAuroras();
  if (!auroraRegistry.size) return;

  let anyPlaying = false;
  for (const [host, base] of auroraBaseOpts.entries()) {
    if (host.isConnected && !base.paused) {
      anyPlaying = true;
      break;
    }
  }
  if (!anyPlaying) {
    beatFast *= 0.85;
    beatEnergy *= 0.85;
    return;
  }

  const now = performance.now();
  const hasRecentRealAudio = Date.now() - lastRealAudioAt < 1200;
  let targetEnergy = 0;

  if (hasRecentRealAudio) {
    beatSlow = beatSlow * 0.94 + rawAudioLevel * 0.06;
    const kick = Math.max(0, Math.min(1, (rawAudioLevel - beatSlow) * 3.4));
    targetEnergy = Math.min(1, Math.max(rawAudioLevel * 1.25, kick));
  } else {
    // Organic rhythmic breath only when active playback lacks hardware peak telemetry
    const phase = now * 0.0056;
    targetEnergy = 0.24 + 0.22 * Math.sin(phase) + 0.14 * Math.max(0, Math.sin(phase * 2.0 + 0.6));
  }

  const coeff = targetEnergy > beatFast ? 0.36 : 0.11;
  beatFast += (targetEnergy - beatFast) * coeff;
  beatEnergy = Math.max(0, Math.min(1, beatFast));

  for (const [host, ctrl] of auroraRegistry.entries()) {
    const base = auroraBaseOpts.get(host);
    if (host.isConnected && base) {
      applyBeatModulatedOpts(ctrl, base, beatEnergy);
    }
  }

  beatRafId = requestAnimationFrame(tickMusicBeatLoop);
}

function ensureBeatLoopRunning() {
  if (!beatRafId) beatRafId = requestAnimationFrame(tickMusicBeatLoop);
}

export function renderSongWaveHtml() {
  return `
    <div class="music-wave-fade" aria-hidden="true">
      <div class="aurora-container music-aurora-host">
        <canvas class="aurora-canvas"></canvas>
      </div>
    </div>
  `;
}

function syncMusicAurora(targetEl, pal, isPlaying = false) {
  sweepDetachedAuroras();
  const host = targetEl?.querySelector?.('.music-aurora-host');
  const canvas = host?.querySelector?.('.aurora-canvas');
  if (!host || !canvas || !host.isConnected) return;

  const isPill = targetEl.id === 'now-playing-pill' || targetEl.classList?.contains('now-playing-pill');
  const isWide = targetEl.id === 'wide-music-trigger' || targetEl.classList?.contains('wide-music-zone');
  const stops = pal?.auroraStops || [pal?.key || '#5227FF', pal?.key2 || '#7c4dff', pal?.key || '#5227FF'];
  const baseOpts = {
    colorStops: stops,
    amplitude: isPill ? 0.95 : isWide ? 0.92 : 0.88,
    blend: isPill ? 0.62 : isWide ? 0.58 : 0.46,
    height: isPill ? 0.58 : isWide ? 0.44 : 0.25,
    speed: isPill ? 1.1 : isWide ? 1.0 : 1.05,
    scale: isPill ? 1.0 : isWide ? 1.05 : 1.05,
    glow: isPill ? 0.62 : isWide ? 0.54 : 0.38,
    brightness: isPill ? 0.92 : isWide ? 0.94 : 0.96,
    layers: isPill ? 1 : isWide ? 2 : 1,
    direction: 'bottom',
    mouseInteraction: !isPill,
    intro: false,
    opacity: isPlaying ? 0.94 : (isWide ? 0.72 : 0.55),
    paused: !isPlaying,
    dpr: 1.5
  };
  auroraBaseOpts.set(host, baseOpts);

  let ctrl = auroraRegistry.get(host);
  if (ctrl) {
    applyBeatModulatedOpts(ctrl, baseOpts, isPlaying ? beatEnergy : 0);
  } else {
    ctrl = mountAurora(host, canvas, baseOpts);
    if (ctrl) {
      auroraRegistry.set(host, ctrl);
      applyBeatModulatedOpts(ctrl, baseOpts, isPlaying ? beatEnergy : 0);
    }
  }
  if (isPlaying) ensureBeatLoopRunning();
}

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

function fmtTime(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function setMusicAudioLevel(level = 0) {
  const v = Math.max(0, Math.min(1, Number(level) || 0));
  rawAudioLevel = v;
  if (v > 0.005) {
    lastRealAudioAt = Date.now();
  }
  ensureBeatLoopRunning();
}

/**
 * Send real session-routed SMTC transport command + subtle pending ring + revert on failure
 */
export async function dispatchMediaCommand(action, triggerBtn = null, state = null, position = -1) {
  const sessionId = state?.currentTrack?.sessionId || '';
  const wasPlaying = Boolean(state?.mediaPlaying);
  if (triggerBtn) triggerBtn.classList.add('is-pending');

  const clearTimer = setTimeout(() => {
    triggerBtn?.classList.remove('is-pending');
  }, 700);

  try {
    let res = null;
    if (window.sakhi?.media?.cmd) {
      res = await window.sakhi.media.cmd({ sessionId, action, position });
    } else if (action === 'playPause') {
      window.sakhi?.mediaToggle?.();
      res = { ok: true };
    } else if (action === 'next') {
      window.sakhi?.mediaNext?.();
      res = { ok: true };
    } else if (action === 'previous' || action === 'prev') {
      window.sakhi?.mediaPrev?.();
      res = { ok: true };
    } else if (action === 'seek') {
      window.sakhi?.mediaSeek?.(position);
      res = { ok: true };
    }

    clearTimeout(clearTimer);
    triggerBtn?.classList.remove('is-pending');

    if (res && res.ok === false) {
      if (state) {
        state.mediaPlaying = wasPlaying;
        if (state.currentTrack) state.currentTrack.playing = wasPlaying;
      }
      const appName = state?.currentTrack?.app || state?.currentTrack?.source || 'player';
      window.sakhiShowToast?.(`Couldn't control ${appName}`, res.error || 'Command was not confirmed');
    } else if (res && typeof res.playing === 'boolean' && state) {
      state.mediaPlaying = res.playing;
      if (state.currentTrack) state.currentTrack.playing = res.playing;
    }
  } catch (err) {
    clearTimeout(clearTimer);
    triggerBtn?.classList.remove('is-pending');
    window.sakhiShowToast?.('Media control failed', err?.message || 'Unexpected error');
  }
}

/**
 * Compact Coverflow-Matching Now-Playing Pill (316 x 44):
 * [Logo] [Title (or Synced Lyrics when toggled)] [Lyrics Button] [Play/Pause Orb]
 */
export function renderNowPlayingPill(state) {
  const track = state.currentTrack || {};
  const isPlaying = Boolean(state.mediaPlaying && track.playing !== false);
  const hasTrack = Boolean(track.title);
  const title = hasTrack ? track.title : 'Nothing playing';
  const artist = hasTrack ? (track.artist || track.source || 'Media') : 'Play audio to sync';
  const artUrl = track.art || track.thumbnail || track.albumArt || '';
  const showLyrics = Boolean(state.pillShowLyrics);
  const liveLyric = getLiveLyricLineOnly(state);
  const centerText = showLyrics ? (liveLyric || title) : title;

  return `
    <div class="now-playing-pill ${isPlaying ? 'playing is-playing' : 'paused'} ${showLyrics ? 'showing-lyrics' : ''}"
         id="now-playing-pill"
         data-hit="true"
         role="region"
         aria-label="${escHtml(title)} by ${escHtml(artist)}"
         title="${escHtml(title)} — ${escHtml(artist)}">
      ${renderSongWaveHtml()}

      <button class="np-art-trigger" id="np-art-btn" data-vt="art" data-hit="true"
              aria-label="Open music player for ${escHtml(title)}">
        <span class="np-art-frame">
          ${artUrl
            ? `<img class="np-art-img" id="np-art-img" src="${escHtml(artUrl)}" alt="" />`
            : `<span class="np-art-fallback">${icon('music', { size: 13, color: '#ffffff' })}</span>`}
        </span>
      </button>

      <button class="np-title-trigger" id="np-title-btn" data-hit="true"
              aria-label="Open music player for ${escHtml(title)}">
        <span class="np-lyric-text" id="np-lyric-text">${escHtml(centerText)}</span>
      </button>

      ${hasTrack ? `
        <button class="np-lyrics-btn np-lyrics-mic-btn ${showLyrics ? 'is-active' : ''}" id="np-lyrics-btn" data-hit="true"
                aria-label="${showLyrics ? 'Show song name' : 'Show lyrics'}"
                aria-pressed="${showLyrics}"
                title="${showLyrics ? 'Show song title' : 'Show live lyrics'}">
          ${icon('mic', { size: 12 })}
        </button>
      ` : ''}

      <button class="np-play-orb-btn" id="np-play-btn" data-vt="play" data-hit="true"
              aria-label="${isPlaying ? 'Pause' : 'Play'}" title="${isPlaying ? 'Pause' : 'Play'}">
        ${isPlaying ? icon('pause', { size: 13, fill: '#ffffff' }) : icon('play', { size: 13, fill: '#ffffff' })}
      </button>
    </div>
  `;
}

export function attachNowPlayingEvents(pillEl, state, { onOpenCoverflow } = {}) {
  if (!pillEl) return;
  const isPlaying = Boolean(state?.mediaPlaying && state?.currentTrack?.playing !== false);
  applyTrackGradientTheme(pillEl, state?.currentTrack, isPlaying);
  loadRealLyricsForTrack(pillEl, state);

  pillEl.querySelector('#np-art-btn')?.addEventListener('click', e => {
    e.stopPropagation();
    onOpenCoverflow?.();
  });
  pillEl.querySelector('#np-title-btn')?.addEventListener('click', e => {
    e.stopPropagation();
    onOpenCoverflow?.();
  });

  pillEl.querySelector('#np-lyrics-btn')?.addEventListener('click', e => {
    e.stopPropagation();
    state.pillShowLyrics = !state.pillShowLyrics;
    const btn = e.currentTarget;
    btn.classList.toggle('is-active', state.pillShowLyrics);
    btn.setAttribute('aria-pressed', state.pillShowLyrics ? 'true' : 'false');
    btn.setAttribute('aria-label', state.pillShowLyrics ? 'Show song name' : 'Show lyrics');
    btn.title = state.pillShowLyrics ? 'Show song title' : 'Show live lyrics';
    pillEl.classList.toggle('showing-lyrics', state.pillShowLyrics);
    syncLyricFocus(pillEl, state);
  });

  pillEl.querySelector('#np-play-btn')?.addEventListener('click', e => {
    e.stopPropagation();
    dispatchMediaCommand('playPause', e.currentTarget, state);
  });
}

function getHistoryQueue(state) {
  const hist = Array.isArray(state.playbackHistory) ? state.playbackHistory.filter(t => t && t.title) : [];
  const extQueue = Array.isArray(state.mediaQueue) ? state.mediaQueue.filter(t => t && t.title) : [];
  const merged = [...extQueue, ...hist];
  const seen = new Set();
  const realOthers = [];
  const curKey = state.currentTrack?.title
    ? `${state.currentTrack.title}::${state.currentTrack.artist || ''}`.toLowerCase()
    : '';
  if (curKey) seen.add(curKey);

  for (const t of merged) {
    const k = `${t.title}::${t.artist || ''}`.toLowerCase();
    const hasArt = Boolean(t.art || t.thumbnail || t.albumArt);
    if (!seen.has(k) && hasArt) {
      seen.add(k);
      realOthers.push(t);
    }
    if (realOthers.length >= 4) break;
  }

  const out = [];
  if (state.currentTrack?.title) out.push(state.currentTrack);
  else out.push({ title: 'Nothing playing', artist: 'Spotify · YouTube · Local', art: '' });

  const curArt = state.currentTrack?.art || state.currentTrack?.thumbnail || state.currentTrack?.albumArt || '';
  for (let i = 0; i < 4; i++) {
    if (realOthers[i]) {
      out.push(realOthers[i]);
    } else if (curArt) {
      // Reuse real active album photo cleanly behind frosted glass cards (never fake letter tiles)
      out.push({ title: '', artist: '', art: curArt, isEchoArt: true });
    } else {
      out.push(null);
    }
  }
  return out;
}

export function getLiveLyricLineOnly(state) {
  const track = state.currentTrack || {};
  if (activeLyricsData.found && activeLyricsData.lines.length) {
    const pos = getEffectivePos(state);
    const idx = activeLyricsData.synced
      ? findActiveLyricIndex(activeLyricsData.lines, pos)
      : Math.min(activeLyricsData.lines.length - 1, Math.floor((pos / Math.max(1, track.duration || 180)) * activeLyricsData.lines.length));
    const line = activeLyricsData.lines[Math.max(0, idx)]?.s || '';
    if (line.trim()) return line.trim();
  }
  return '';
}

function getCurrentLyricLineText(state) {
  const track = state.currentTrack || {};
  if (activeLyricsData.loading) return 'Syncing lyrics…';
  const line = getLiveLyricLineOnly(state);
  if (line) return line;
  if (!track.title) return 'Play audio to see live synced lyrics';
  return `${track.title}${track.artist ? ` — ${track.artist}` : ''}`;
}

export function getLyricsContextWindow(state) {
  const track = state.currentTrack || {};
  if (activeLyricsData.loading) {
    return { prev: '', curr: 'Syncing lyrics…', next: '', next2: '' };
  }
  if (activeLyricsData.found && activeLyricsData.lines.length) {
    const pos = getEffectivePos(state);
    const idx = activeLyricsData.synced
      ? findActiveLyricIndex(activeLyricsData.lines, pos)
      : Math.min(activeLyricsData.lines.length - 1, Math.floor((pos / Math.max(1, track.duration || 180)) * activeLyricsData.lines.length));
    const safeIdx = Math.max(0, idx);
    return {
      prev: safeIdx > 0 ? (activeLyricsData.lines[safeIdx - 1]?.s || '') : '',
      curr: activeLyricsData.lines[safeIdx]?.s || '♪',
      next: activeLyricsData.lines[safeIdx + 1]?.s || '',
      next2: activeLyricsData.lines[safeIdx + 2]?.s || ''
    };
  }
  if (!track.title) {
    return { prev: '', curr: 'Play audio to see live synced lyrics', next: '', next2: '' };
  }
  return {
    prev: '',
    curr: track.title,
    next: track.artist || 'Synced audio ready',
    next2: ''
  };
}

/**
 * Compact Apple Liquid Glass Split Music Player (460 x 296, r28):
 * Left: Big rounded glass album card + title/artist | Right: Shadowed synced English lyrics | Bottom: Frosted bar + Bottom-only Aurora
 */
export function renderCoverflowMusic(state) {
  const track = state.currentTrack || {};
  const hasTrack = Boolean(track.title);
  const title = hasTrack ? track.title : 'Nothing playing';
  const artist = hasTrack ? (track.artist || track.source || '') : 'Spotify · YouTube · Local';
  const artUrl = track.art || track.thumbnail || track.albumArt || '';
  const isPlaying = Boolean(state.mediaPlaying && track.playing !== false);
  const pos = Number(track.pos ?? track.position ?? 0);
  const dur = Math.max(0, Number(track.duration || 0));
  const pct = dur > 0 ? Math.min(100, Math.max(0, (pos / dur) * 100)) : 0;
  const lyrWin = getLyricsContextWindow(state);

  return `
    <div class="coverflow-widget ${isPlaying ? 'is-playing' : ''}" id="coverflow-widget" data-hit="true" role="region" aria-label="Music Player">
      <div class="cf-cool-backdrop" aria-hidden="true"></div>
      ${renderSongWaveHtml()}

      <header class="cf-header">
        <button class="cf-header-btn glass-btn" id="cf-back-home-btn" aria-label="Back to Home" title="Home">
          ${icon('chevron-left', { size: 15 })}
        </button>
        <button class="cf-header-btn glass-btn" id="cf-close-btn" aria-label="Collapse music player" title="Collapse">
          ${icon('x', { size: 14 })}
        </button>
      </header>

      <!-- Big Left Artwork Card + Right Synced Lyrics Panel (zero background side cards) -->
      <div class="cf-split-stage" id="cf-stage">
        <div class="cf-hero-card glass-surface" data-vt="art">
          <div class="cf-hero-art-box">
            ${artUrl
              ? `<img class="cf-hero-art-img" src="${escHtml(artUrl)}" alt="" />`
              : `<div class="cf-art-placeholder">${icon('music', { size: 34, color: 'rgba(255,255,255,0.65)' })}</div>`}
          </div>
          <div class="cf-hero-meta">
            <div class="cf-hero-title">${escHtml(title)}</div>
            <div class="cf-hero-artist">${escHtml(artist)}</div>
          </div>
        </div>

        <div class="cf-lyrics-panel" id="cf-lyrics-panel">
          <div class="cf-lyrics-prev" id="cf-lyr-prev">${escHtml(lyrWin.prev)}</div>
          <div class="cf-live-lyric-line cf-lyrics-curr" id="cf-live-lyric-line">${escHtml(lyrWin.curr)}</div>
          <div class="cf-lyrics-next" id="cf-lyr-next">${escHtml(lyrWin.next)}</div>
          <div class="cf-lyrics-next2" id="cf-lyr-next2">${escHtml(lyrWin.next2)}</div>
        </div>
      </div>

      <!-- Unified Translucent Frosted Control Bar -->
      <footer class="cf-control-bar">
        <div class="cf-ctrl-left">
          <button class="cf-bare-btn" id="cf-prev-btn" aria-label="Previous track" title="Previous">
            ${icon('prev', { size: 15, fill: '#ffffff' })}
          </button>
          <button class="cf-bare-btn cf-play-inline" id="cf-play-btn" data-vt="play"
                  aria-label="${isPlaying ? 'Pause' : 'Play'}" title="${isPlaying ? 'Pause' : 'Play'}">
            ${isPlaying ? icon('pause', { size: 17, fill: '#ffffff' }) : icon('play', { size: 17, fill: '#ffffff' })}
          </button>
          <button class="cf-bare-btn" id="cf-next-btn" aria-label="Next track" title="Next">
            ${icon('next', { size: 15, fill: '#ffffff' })}
          </button>
        </div>

        <div class="cf-track-strip" id="cf-track-strip">
          ${artUrl
            ? `<img class="cf-cap-art" src="${escHtml(artUrl)}" alt="" />`
            : `<span class="cf-cap-art cf-cap-art-empty">${icon('music', { size: 13 })}</span>`}
          <div class="cf-cap-meta">
            <div class="cf-cap-title-row">
              <span class="cf-cap-title" data-vt="title">${escHtml(title)}</span>
              <span class="cf-cap-times" id="cf-cap-times">${dur > 0 ? `${fmtTime(pos)}/${fmtTime(dur)}` : ''}</span>
            </div>
            <div class="cf-cap-artist">${escHtml(artist)}</div>
            <div class="cf-cap-progress-track" id="cf-progress-track" role="slider" aria-label="Seek track"
                 aria-valuemin="0" aria-valuemax="${Math.round(dur)}" aria-valuenow="${Math.round(pos)}">
              <div class="cf-cap-progress-fill" id="cf-progress-fill" style="width:${pct.toFixed(2)}%"></div>
            </div>
          </div>
        </div>

        <button class="cf-tool-btn" id="cf-vol-btn" aria-label="Adjust volume" title="Volume">
          ${icon('volume-2', { size: 16, strokeWidth: 1.9 })}
        </button>
      </footer>
    </div>
  `;
}

export function loadRealLyricsForTrack(containerEl, state) {
  const track = state.currentTrack;
  if (!track?.title) {
    activeLyricsData = { found: false, synced: false, lines: [], loading: false, query: '' };
    syncLyricFocus(containerEl, state);
    return;
  }

  const reqKey = `${track.title}::${track.artist || ''}::${Math.round(track.duration || 0)}`;
  if (activeLyricsRequestKey === reqKey && !activeLyricsData.loading) {
    syncLyricFocus(containerEl, state);
    return;
  }

  activeLyricsRequestKey = reqKey;
  lastLyricIdx = -1;
  activeLyricsData = { found: false, synced: false, lines: [], loading: true, query: `${track.title} ${track.artist || ''}`.trim() };
  syncLyricFocus(containerEl, state);

  fetchLyrics({
    title: track.title,
    artist: track.artist || '',
    album: track.album || '',
    duration: track.duration || 0
  }).then(res => {
    if (activeLyricsRequestKey !== reqKey) return;
    activeLyricsData = {
      found: Boolean(res?.found),
      synced: Boolean(res?.synced),
      lines: Array.isArray(res?.lines) ? res.lines : [],
      loading: false,
      query: `${track.title} ${track.artist || ''}`.trim()
    };
    syncLyricFocus(document, state);
  }).catch(() => {
    if (activeLyricsRequestKey !== reqKey) return;
    activeLyricsData = { found: false, synced: false, lines: [], loading: false, query: '' };
    syncLyricFocus(document, state);
  });
}

function swapLyricWithFade(el, nextText) {
  if (!el || el.textContent === nextText) return;
  if (el._lyricSwapTimer) clearTimeout(el._lyricSwapTimer);
  el.classList.add('is-swapping');
  el._lyricSwapTimer = setTimeout(() => {
    el.textContent = nextText;
    el.classList.remove('is-swapping');
  }, 150);
}

export function syncLyricFocus(containerEl, state) {
  noteMusicTimelineSync(state?.currentTrack);
  const root = containerEl || document;
  const lineEl = root.querySelector?.('#cf-live-lyric-line') || document.getElementById('cf-live-lyric-line');
  if (lineEl) {
    const lyrWin = getLyricsContextWindow(state);
    swapLyricWithFade(lineEl, lyrWin.curr);
    const pEl = document.getElementById('cf-lyr-prev');
    const nEl = document.getElementById('cf-lyr-next');
    const n2El = document.getElementById('cf-lyr-next2');
    if (pEl) pEl.textContent = lyrWin.prev;
    if (nEl) nEl.textContent = lyrWin.next;
    if (n2El) n2El.textContent = lyrWin.next2;
  }
  const npLyric = document.getElementById('np-lyric-text');
  if (npLyric) {
    const pillText = state?.pillShowLyrics
      ? (getLiveLyricLineOnly(state) || state.currentTrack?.title || 'Nothing playing')
      : (state.currentTrack?.title || 'Nothing playing');
    swapLyricWithFade(npLyric, pillText);
  }
  const wideLyric = document.getElementById('wide-music-lyric-text');
  if (wideLyric) {
    swapLyricWithFade(wideLyric, getLiveLyricLineOnly(state) || (state.currentTrack?.title ? '♪ Synced audio' : 'Play music to sync'));
  }
}

function updateScrubberDOM(containerEl, state) {
  const pos = Number(state.currentTrack?.pos ?? state.currentTrack?.position ?? 0);
  const dur = Math.max(0, Number(state.currentTrack?.duration || 0));
  const pct = dur > 0 ? Math.min(100, Math.max(0, (pos / dur) * 100)) : 0;
  const fill = containerEl.querySelector('#cf-progress-fill');
  if (fill) fill.style.width = `${pct.toFixed(2)}%`;
  const times = containerEl.querySelector('#cf-cap-times');
  if (times) times.textContent = dur > 0 ? `${fmtTime(pos)}/${fmtTime(dur)}` : '';
}

const songPaletteCache = new Map();

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return [h * 360, s, l];
}

function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360 / 360;
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [
    Math.round(hue2rgb(h + 1 / 3) * 255),
    Math.round(hue2rgb(h) * 255),
    Math.round(hue2rgb(h - 1 / 3) * 255)
  ];
}

function mutedColorsFromRgb(r, g, b) {
  // Preserve authentic song key hue (e.g. Purple on Dude) while keeping dark obsidian depth
  const [h, s] = rgbToHsl(r, g, b);
  const keySat = Math.max(0.38, Math.min(0.76, s * 1.2));
  const [ar0, ag0, ab0] = hslToRgb((h - 18 + 360) % 360, keySat * 0.9, 0.36);
  const [kr, kg, kb] = hslToRgb(h, keySat, 0.54);
  const [kr2, kg2, kb2] = hslToRgb((h + 26) % 360, keySat * 0.95, 0.62);
  const [dr, dg, db] = hslToRgb(h, keySat * 0.72, 0.16);
  return {
    key: `rgb(${kr}, ${kg}, ${kb})`,
    key2: `rgb(${kr2}, ${kg2}, ${kb2})`,
    auroraStops: [
      `rgb(${ar0}, ${ag0}, ${ab0})`,
      `rgb(${kr}, ${kg}, ${kb})`,
      `rgb(${kr2}, ${kg2}, ${kb2})`
    ],
    c1: `rgba(${kr}, ${kg}, ${kb}, 0.44)`,
    c2: `rgba(${kr2}, ${kg2}, ${kb2}, 0.22)`,
    cardBg: `rgba(${dr}, ${dg}, ${db}, 0.88)`,
    top: `rgb(${Math.round(dr * 1.9)}, ${Math.round(dg * 1.9)}, ${Math.round(db * 2.0)})`,
    mid: `rgb(${Math.round(dr * 1.2)}, ${Math.round(dg * 1.2)}, ${Math.round(db * 1.3)})`,
    bot: `rgb(${Math.round(dr * 0.5)}, ${Math.round(dg * 0.5)}, ${Math.round(db * 0.6)})`,
    glow: `rgba(${kr}, ${kg}, ${kb}, 0.40)`,
    cardTop: `rgb(${Math.round(kr * 0.58 + 30)}, ${Math.round(kg * 0.58 + 30)}, ${Math.round(kb * 0.58 + 36)})`,
    cardMid: `rgb(${Math.round(kr * 0.44 + 22)}, ${Math.round(kg * 0.44 + 22)}, ${Math.round(kb * 0.44 + 28)})`,
    cardBot: `rgb(${Math.round(kr * 0.30 + 14)}, ${Math.round(kg * 0.30 + 14)}, ${Math.round(kb * 0.30 + 20)})`
  };
}

function paletteFromSeed(seedStr) {
  let h = 2166136261;
  const s = String(seedStr || 'Sakhi');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const hue = (h >>> 0) % 360;
  const [r, g, b] = hslToRgb(hue, 0.52, 0.48);
  return mutedColorsFromRgb(r, g, b);
}

function applyPaletteVars(containerEl, pal) {
  const host = containerEl?.querySelector?.('#coverflow-widget') || containerEl;
  if (!host || !pal) return;
  if (pal.key) host.style.setProperty('--mc-key', pal.key);
  if (pal.key2) host.style.setProperty('--mc-key-2', pal.key2);
  host.style.setProperty('--mc-c1', pal.c1);
  host.style.setProperty('--mc-c2', pal.c2);
  host.style.setProperty('--mc-card-bg', pal.cardBg);
  host.style.setProperty('--cf-pale-top', pal.top);
  host.style.setProperty('--cf-pale-mid', pal.mid);
  host.style.setProperty('--cf-pale-bot', pal.bot);
  host.style.setProperty('--cf-pale-glow', pal.glow);
  host.style.setProperty('--cf-card-top', pal.cardTop);
  host.style.setProperty('--cf-card-mid', pal.cardMid);
  host.style.setProperty('--cf-card-bot', pal.cardBot);
}

export function applyTrackGradientTheme(targetEl, track, isPlaying = false) {
  if (!targetEl) return;
  targetEl.classList.toggle('is-playing', Boolean(isPlaying && track?.title));
  if (targetEl.id === 'now-playing-pill') {
    targetEl.classList.toggle('playing', Boolean(isPlaying && track?.title));
  }
  const title = track?.title || '';
  if (!title) {
    const emptyPal = {
      key: '#4b5563', key2: '#6b7280',
      auroraStops: ['#282e42', '#5227FF', '#282e42'],
      c1: 'rgba(140, 152, 178, 0.14)',
      c2: 'rgba(110, 120, 145, 0.08)',
      cardBg: 'rgba(16, 16, 20, 0.86)',
      top: '#323646', mid: '#202430', bot: '#101218',
      glow: 'rgba(114, 122, 168, 0.24)',
      cardTop: '#515872', cardMid: '#434962', cardBot: '#353a50'
    };
    applyPaletteVars(targetEl, emptyPal);
    syncMusicAurora(targetEl, emptyPal, false);
    return;
  }
  const artUrl = track?.art || track?.thumbnail || track?.albumArt || '';
  const fallbackKey = `${title}::${track?.artist || ''}`;
  const seeded = songPaletteCache.get(artUrl || fallbackKey) || paletteFromSeed(fallbackKey);
  applyPaletteVars(targetEl, seeded);
  syncMusicAurora(targetEl, seeded, isPlaying);
  if (!artUrl || songPaletteCache.has(artUrl)) return;

  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    try {
      const cv = document.createElement('canvas');
      cv.width = 16; cv.height = 16;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, 16, 16);
      const d = ctx.getImageData(0, 0, 16, 16).data;
      // Chroma-weighted dominant key hue extraction so vivid purple/teal/amber backdrops win over dark/grey pixels
      let rw = 0, gw = 0, bw = 0, totalW = 0;
      for (let i = 0; i < d.length; i += 4) {
        const pr = d[i], pg = d[i + 1], pb = d[i + 2];
        const [, sat, lum] = rgbToHsl(pr, pg, pb);
        const lumWeight = lum > 0.08 && lum < 0.92 ? 1 : 0.12;
        const w = (0.15 + Math.pow(sat, 1.5) * 6.5) * lumWeight;
        rw += pr * w; gw += pg * w; bw += pb * w; totalW += w;
      }
      const pal = mutedColorsFromRgb(Math.round(rw / totalW), Math.round(gw / totalW), Math.round(bw / totalW));
      if (songPaletteCache.size > 32) songPaletteCache.clear();
      songPaletteCache.set(artUrl, pal);
      if (targetEl.isConnected) {
        applyPaletteVars(targetEl, pal);
        syncMusicAurora(targetEl, pal, isPlaying);
      }
    } catch {}
  };
  img.src = artUrl;
}

function applySongPalePalette(containerEl, state) {
  if (!containerEl) return;
  const host = containerEl.querySelector('#coverflow-widget') || containerEl;
  const playing = Boolean(state.mediaPlaying && state.currentTrack?.playing !== false);
  applyTrackGradientTheme(host, state.currentTrack, playing);
}

export function updateMusicLiveDOM(containerEl, state) {
  if (!containerEl) return;
  applySongPalePalette(containerEl, state);
  updateScrubberDOM(containerEl, state);
  syncLyricFocus(containerEl, state);
  const playing = Boolean(state.mediaPlaying && state.currentTrack?.playing !== false);

  const playBtn = containerEl.querySelector('#cf-play-btn') || containerEl.querySelector('#np-play-btn');
  if (playBtn) {
    const isPill = playBtn.id === 'np-play-btn';
    playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    playBtn.innerHTML = playing
      ? icon('pause', { size: isPill ? 13 : 17, fill: '#ffffff' })
      : icon('play', { size: isPill ? 13 : 17, fill: '#ffffff' });
  }
}

export function attachCoverflowEvents(containerEl, state, {
  onBackHome,
  onClose,
  onOpenVolumeHud
} = {}) {
  if (!containerEl) return;

  applySongPalePalette(containerEl, state);
  loadRealLyricsForTrack(containerEl, state);

  containerEl.querySelector('#cf-back-home-btn')?.addEventListener('click', e => { e.stopPropagation(); onBackHome?.(); });
  containerEl.querySelector('#cf-close-btn')?.addEventListener('click', e => { e.stopPropagation(); onClose?.(); });

  containerEl.querySelectorAll('.cf-cover-card.cf-side-l').forEach(card => {
    card.style.cursor = 'pointer';
    card.addEventListener('click', e => {
      e.stopPropagation();
      dispatchMediaCommand('previous', null, state);
    });
  });
  containerEl.querySelectorAll('.cf-cover-card.cf-side-r').forEach(card => {
    card.style.cursor = 'pointer';
    card.addEventListener('click', e => {
      e.stopPropagation();
      dispatchMediaCommand('next', null, state);
    });
  });

  containerEl.querySelector('#cf-back-home-btn')?.addEventListener('click', e => { e.stopPropagation(); onBackHome?.(); });
  containerEl.querySelector('#cf-close-btn')?.addEventListener('click', e => { e.stopPropagation(); onClose?.(); });

  containerEl.querySelector('#cf-prev-btn')?.addEventListener('click', e => {
    e.stopPropagation();
    dispatchMediaCommand('previous', e.currentTarget, state);
  });
  containerEl.querySelector('#cf-play-btn')?.addEventListener('click', e => {
    e.stopPropagation();
    dispatchMediaCommand('playPause', e.currentTarget, state);
  });
  containerEl.querySelector('#cf-next-btn')?.addEventListener('click', e => {
    e.stopPropagation();
    dispatchMediaCommand('next', e.currentTarget, state);
  });
  containerEl.querySelector('#cf-vol-btn')?.addEventListener('click', e => {
    e.stopPropagation();
    onOpenVolumeHud?.();
  });

  // Scrubbing calls real SMTC seek
  const trackEl = containerEl.querySelector('#cf-progress-track');
  if (trackEl) {
    let dragging = false;
    const seekPointer = (ev, commit = false) => {
      const dur = Math.max(0, Number(state.currentTrack?.duration || 0));
      if (!dur) return;
      const rect = trackEl.getBoundingClientRect();
      const pct = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
      const newPos = Math.round(pct * dur);
      if (state.currentTrack) state.currentTrack.pos = newPos;
      updateScrubberDOM(containerEl, state);
      syncLyricFocus(containerEl, state);
      if (commit) dispatchMediaCommand('seek', null, state, newPos);
    };
    trackEl.addEventListener('pointerdown', ev => {
      ev.stopPropagation();
      dragging = true;
      try { trackEl.setPointerCapture(ev.pointerId); } catch {}
      seekPointer(ev, true);
    });
    trackEl.addEventListener('pointermove', ev => { if (dragging) seekPointer(ev, false); });
    trackEl.addEventListener('pointerup', ev => { if (dragging) { seekPointer(ev, true); dragging = false; } });
    trackEl.addEventListener('pointercancel', () => { dragging = false; });
  }
}
