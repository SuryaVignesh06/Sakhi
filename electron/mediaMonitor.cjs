/**
 * electron/mediaMonitor.cjs
 *
 * Event-driven media session monitor backed by sakhi-native.exe WinRT SMTC controller.
 * Routes transport commands by stable sessionId, verifies PlaybackInfoChanged (700ms),
 * falls back to SendInput media keys and optional Spotify Web API, and NEVER fakes state.
 */
const logger = require('./logger.cjs');

let currentTrack = {
  active: false,
  sessionId: '',
  title: '',
  artist: '',
  album: '',
  app: '',
  source: '',
  playing: false,
  pos: 0,
  duration: 0,
  art: '',
  albumArt: '',
  controls: { play: true, pause: true, next: true, prev: true, seek: false }
};

let trackListeners = [];
let timelineListeners = [];
let audioLevelListeners = [];
let _nativeSupervisor = null;
let _boundSupervisor = false;
let _spotifyTokenProvider = null;

function setSpotifyTokenProvider(fn) {
  _spotifyTokenProvider = fn;
}

function notifyTrack(track) {
  for (const fn of trackListeners) {
    try { fn(track); } catch {}
  }
}

function notifyTimeline(tl) {
  for (const fn of timelineListeners) {
    try { fn(tl); } catch {}
  }
}

function notifyAudioLevel(lvl) {
  for (const fn of audioLevelListeners) {
    try { fn(lvl); } catch {}
  }
}

function setNativeSupervisor(supervisor) {
  _nativeSupervisor = supervisor;
  if (_nativeSupervisor && !_boundSupervisor) {
    _boundSupervisor = true;

    _nativeSupervisor.on('media', (data) => {
      if (!data || !data.active) {
        if (currentTrack.active || currentTrack.playing) {
          currentTrack = {
            active: false,
            sessionId: '',
            title: '',
            artist: '',
            album: '',
            app: '',
            source: '',
            playing: false,
            pos: 0,
            duration: 0,
            art: '',
            albumArt: '',
            controls: { play: false, pause: false, next: false, prev: false, seek: false }
          };
          notifyTrack(currentTrack);
        }
        return;
      }

      const art = data.art || (data.title === currentTrack.title ? currentTrack.art : '') || '';
      currentTrack = {
        active: true,
        sessionId: data.sessionId || currentTrack.sessionId || '',
        title: data.title || '',
        artist: data.artist || '',
        album: data.album || '',
        app: data.app || 'Media',
        source: data.app || 'Media',
        playing: Boolean(data.playing),
        pos: Number(data.pos || 0),
        duration: Number(data.duration || 0),
        art,
        albumArt: art,
        controls: data.controls || currentTrack.controls
      };

      notifyTrack(currentTrack);
      notifyTimeline({
        sessionId: currentTrack.sessionId,
        position: currentTrack.pos,
        duration: currentTrack.duration,
        playing: currentTrack.playing
      });
    });

    _nativeSupervisor.on('media_tl', (tl) => {
      if (!tl) return;
      if (tl.sessionId) currentTrack.sessionId = tl.sessionId;
      currentTrack.pos = Number(tl.pos ?? currentTrack.pos);
      if (typeof tl.dur === 'number' && tl.dur > 0) currentTrack.duration = tl.dur;
      if (typeof tl.playing === 'boolean') currentTrack.playing = tl.playing;
      notifyTimeline({
        sessionId: currentTrack.sessionId,
        position: currentTrack.pos,
        duration: currentTrack.duration,
        playing: currentTrack.playing
      });
    });

    _nativeSupervisor.on('audio_level', (lvl) => {
      notifyAudioLevel(Number(lvl) || 0);
    });
  }
}

function startMediaMonitor(onTrack, onTimeline, onAudioLevel) {
  if (onTrack) trackListeners.push(onTrack);
  if (onTimeline) timelineListeners.push(onTimeline);
  if (onAudioLevel) audioLevelListeners.push(onAudioLevel);

  if (_nativeSupervisor) {
    _nativeSupervisor.refreshMedia();
  }

  return () => {
    if (onTrack) trackListeners = trackListeners.filter(l => l !== onTrack);
    if (onTimeline) timelineListeners = timelineListeners.filter(l => l !== onTimeline);
    if (onAudioLevel) audioLevelListeners = audioLevelListeners.filter(l => l !== onAudioLevel);
  };
}

async function trySpotifyWebApi(action, posSec = -1) {
  try {
    const token = typeof _spotifyTokenProvider === 'function' ? await _spotifyTokenProvider() : '';
    if (!token) return { ok: false, error: 'Spotify token unavailable' };
    let method = 'PUT';
    let endpoint = '';
    if (action === 'pause') endpoint = 'https://api.spotify.com/v1/me/player/pause';
    else if (action === 'play') endpoint = 'https://api.spotify.com/v1/me/player/play';
    else if (action === 'playPause' || action === 'toggle') {
      endpoint = currentTrack.playing
        ? 'https://api.spotify.com/v1/me/player/pause'
        : 'https://api.spotify.com/v1/me/player/play';
    } else if (action === 'next') {
      method = 'POST';
      endpoint = 'https://api.spotify.com/v1/me/player/next';
    } else if (action === 'previous' || action === 'prev') {
      method = 'POST';
      endpoint = 'https://api.spotify.com/v1/me/player/previous';
    } else if (action === 'seek' && posSec >= 0) {
      endpoint = `https://api.spotify.com/v1/me/player/seek?position_ms=${Math.round(posSec * 1000)}`;
    }
    if (!endpoint) return { ok: false, error: 'Unsupported Spotify action' };
    const res = await fetch(endpoint, { method, headers: { Authorization: `Bearer ${token}` } });
    if (res.ok || res.status === 204) {
      return { ok: true, method: 'spotify-web-api', playing: action === 'pause' ? false : action === 'play' ? true : currentTrack.playing };
    }
    return { ok: false, error: `Spotify Web API HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, error: err?.message || 'Spotify Web API error' };
  }
}

async function controlMedia(cmd, seconds = -1, sessionId = '') {
  if (process.platform !== 'win32') {
    return { ok: false, state: currentTrack.playing ? 'playing' : 'paused', error: 'Not supported on this platform' };
  }
  const targetSession = sessionId || currentTrack.sessionId || '';
  if (!_nativeSupervisor || !_nativeSupervisor.proc || _nativeSupervisor.proc.killed) {
    return { ok: false, state: currentTrack.playing ? 'playing' : 'paused', error: 'Native helper unavailable' };
  }

  const ack = await _nativeSupervisor.mediaCmd({
    sessionId: targetSession,
    action: cmd,
    position: seconds
  });

  if (ack.ok) {
    if (typeof ack.playing === 'boolean') currentTrack.playing = ack.playing;
    if (cmd === 'seek' && seconds >= 0) currentTrack.pos = seconds;
    logger.recordInfo('media', `Transport "${cmd}" confirmed via ${ack.method}`, `session=${targetSession}`);
    return {
      ok: true,
      state: currentTrack.playing ? 'playing' : 'paused',
      playing: currentTrack.playing,
      method: ack.method,
      sessionId: ack.sessionId || targetSession
    };
  }

  // Fallback to Spotify Web API when active player is Spotify and token exists
  const isSpotify = (currentTrack.app || '').toLowerCase().includes('spotify');
  if (isSpotify) {
    const spRes = await trySpotifyWebApi(cmd, seconds);
    if (spRes.ok) {
      currentTrack.playing = Boolean(spRes.playing);
      logger.recordInfo('media', `Transport "${cmd}" confirmed via spotify-web-api`);
      notifyTrack(currentTrack);
      return {
        ok: true,
        state: currentTrack.playing ? 'playing' : 'paused',
        playing: currentTrack.playing,
        method: 'spotify-web-api',
        sessionId: targetSession
      };
    }
  }

  const errMsg = ack.error || `Couldn't control ${currentTrack.app || 'player'}`;
  logger.recordError('media', `Transport "${cmd}" failed`, errMsg);
  return {
    ok: false,
    state: currentTrack.playing ? 'playing' : 'paused',
    playing: currentTrack.playing,
    method: ack.method || 'none',
    error: errMsg
  };
}

function getCurrentTrack() {
  return currentTrack;
}

module.exports = {
  startMediaMonitor,
  controlMedia,
  getCurrentTrack,
  setNativeSupervisor,
  setSpotifyTokenProvider
};
