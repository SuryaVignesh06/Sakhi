const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Active AI stream listeners keyed by requestId
const activeAiStreams = new Map();

ipcRenderer.on('sakhi:ai:event', (_e, payload) => {
  if (!payload || !payload.requestId) return;
  const entry = activeAiStreams.get(payload.requestId);
  if (!entry) return;
  const { listeners } = entry;
  if (payload.type === 'phase') {
    listeners.phase.forEach(cb => cb(payload.phase));
  } else if (payload.type === 'token') {
    listeners.token.forEach(cb => cb(payload.token));
  } else if (payload.type === 'done') {
    listeners.phase.forEach(cb => cb('done'));
    listeners.done.forEach(cb => cb(payload.text, payload.meta || {}));
    activeAiStreams.delete(payload.requestId);
  } else if (payload.type === 'error') {
    listeners.phase.forEach(cb => cb('error'));
    listeners.error.forEach(cb => cb(payload.error));
    activeAiStreams.delete(payload.requestId);
  }
});

const sakhiBridge = {
  capture: {
    screen: (opts) => ipcRenderer.invoke('sakhi:capture:screen', opts),
  },
  ocr: {
    image: (png, langs) => ipcRenderer.invoke('sakhi:ocr:image', png, langs),
  },
  file: {
    pathFor: (file) => {
      try { return webUtils?.getPathForFile?.(file) || file?.path || ''; } catch { return ''; }
    },
    info: (filePath) => ipcRenderer.invoke('sakhi:file:info', filePath),
    extract: (filePath) => ipcRenderer.invoke('sakhi:file:extract', filePath),
    startDrag: (filePath) => ipcRenderer.send('sakhi:file:startDrag', filePath),
  },
  clipboard: {
    list: () => ipcRenderer.invoke('sakhi:clipboard:list'),
    copy: (id) => ipcRenderer.invoke('sakhi:clipboard:copy', id),
    pin: (id, on) => ipcRenderer.invoke('sakhi:clipboard:pin', id, on),
    remove: (id) => ipcRenderer.invoke('sakhi:clipboard:remove', id),
    clear: () => ipcRenderer.invoke('sakhi:clipboard:clear'),
    setPaused: (on) => ipcRenderer.invoke('sakhi:clipboard:setPaused', on),
    onChange: (fn) => {
      const h = (_e, items) => fn(items);
      ipcRenderer.on('sakhi:clipboard:change', h);
      return () => ipcRenderer.removeListener('sakhi:clipboard:change', h);
    }
  },
  sys: {
    health: () => ipcRenderer.invoke('sakhi:sys:health'),
    showDesktop: () => ipcRenderer.invoke('sakhi:sys:showDesktop'),
    lock: () => ipcRenderer.invoke('sakhi:sys:lock'),
    playPause: () => ipcRenderer.invoke('sakhi:sys:playPause'),
    getBrightness: () => ipcRenderer.invoke('sakhi:sys:getBrightness'),
    setBrightness: (val) => ipcRenderer.invoke('sakhi:sys:setBrightness', Number(val)),
    getVolume: () => ipcRenderer.invoke('sakhi:sys:getVolume'),
    setVolume: (val) => ipcRenderer.invoke('sakhi:sys:setVolume', Number(val)),
    setAutoStart: (on) => ipcRenderer.invoke('sakhi:sys:setAutoStart', Boolean(on)),
    getAutoStart: () => ipcRenderer.invoke('sakhi:sys:getAutoStart'),
    diagnostics: () => ipcRenderer.invoke('sakhi:sys:diagnostics'),
    logError: (subsystem, message, detail) => ipcRenderer.send('sakhi:sys:logError', { subsystem, message, detail }),
    toggleMute: () => ipcRenderer.invoke('sakhi:sys:toggleMute'),
    openExternal: (url) => ipcRenderer.invoke('sakhi:sys:openExternal', String(url || '')),
    onVolumeChange: (fn) => {
      const h = (_e, val) => fn(val);
      ipcRenderer.on('sakhi:sys:volumeChange', h);
      return () => ipcRenderer.removeListener('sakhi:sys:volumeChange', h);
    },
    onBrightnessChange: (fn) => {
      const h = (_e, val) => fn(val);
      ipcRenderer.on('sakhi:sys:brightnessChange', h);
      return () => ipcRenderer.removeListener('sakhi:sys:brightnessChange', h);
    },
    volume: {
      get: () => ipcRenderer.invoke('sakhi:sys:getVolume'),
      set: (val) => ipcRenderer.invoke('sakhi:sys:setVolume', Number(val)),
      onChange: (fn) => {
        const h = (_e, val) => fn(val);
        ipcRenderer.on('sakhi:sys:volumeChange', h);
        return () => ipcRenderer.removeListener('sakhi:sys:volumeChange', h);
      }
    },
    brightness: {
      get: () => ipcRenderer.invoke('sakhi:sys:getBrightness'),
      set: (val) => ipcRenderer.invoke('sakhi:sys:setBrightness', Number(val)),
      onChange: (fn) => {
        const h = (_e, val) => fn(val);
        ipcRenderer.on('sakhi:sys:brightnessChange', h);
        return () => ipcRenderer.removeListener('sakhi:sys:brightnessChange', h);
      }
    }
  },
  devices: {
    list: () => ipcRenderer.invoke('sakhi:devices:list'),
    onConnect: (fn) => {
      const h = (_e, dev) => fn(dev);
      ipcRenderer.on('sakhi:devices:connect', h);
      return () => ipcRenderer.removeListener('sakhi:devices:connect', h);
    },
    onDisconnect: (fn) => {
      const h = (_e, dev) => fn(dev);
      ipcRenderer.on('sakhi:devices:disconnect', h);
      return () => ipcRenderer.removeListener('sakhi:devices:disconnect', h);
    },
    onBattery: (fn) => {
      const h = (_e, data) => fn(data);
      ipcRenderer.on('sakhi:devices:battery', h);
      return () => ipcRenderer.removeListener('sakhi:devices:battery', h);
    }
  },
  win: {
    resize: (w, h, opts = {}) => ipcRenderer.send('sakhi:win:resize', { w, h, ...(opts && typeof opts === 'object' ? opts : {}) }),
    setInteractive: (bool) => ipcRenderer.send('sakhi:win:setInteractive', Boolean(bool)),
    getDisplay: () => ipcRenderer.invoke('sakhi:win:getDisplay'),
    setContentProtection: (bool) => ipcRenderer.send('sakhi:win:setContentProtection', Boolean(bool))
  },
  screen: {
    capture: (opts) => ipcRenderer.invoke('sakhi:screen:capture', opts),
    onDrag: (fn) => {
      const h = (_e, data) => fn(data);
      ipcRenderer.on('sakhi:screen:drag', h);
      return () => ipcRenderer.removeListener('sakhi:screen:drag', h);
    }
  },
  actions: {
    run: (id) => ipcRenderer.invoke('sakhi:actions:run', id)
  },
  wake: {
    start: () => ipcRenderer.invoke('sakhi:wake:start'),
    stop: () => ipcRenderer.invoke('sakhi:wake:stop'),
    onWake: (fn) => {
      const h = (_e, data) => fn(data);
      ipcRenderer.on('sakhi:wake:event', h);
      return () => ipcRenderer.removeListener('sakhi:wake:event', h);
    },
    setSensitivity: (n) => ipcRenderer.send('sakhi:wake:sensitivity', n)
  },
  ai: {
    ask: ({ text, history = [], context = {}, provider, model, mode, conversationId } = {}) => {
      const requestId = 'req_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
      const listeners = { phase: [], token: [], done: [], error: [] };
      activeAiStreams.set(requestId, { listeners });

      const emitter = {
        requestId,
        onPhase: (cb) => { listeners.phase.push(cb); return emitter; },
        onToken: (cb) => { listeners.token.push(cb); return emitter; },
        onDone: (cb) => { listeners.done.push(cb); return emitter; },
        onError: (cb) => { listeners.error.push(cb); return emitter; },
        cancel: () => { ipcRenderer.send('sakhi:ai:cancel', requestId); }
      };

      ipcRenderer.send('sakhi:ai:ask', { requestId, text, history, context, provider, model, mode, conversationId });
      return emitter;
    },
    cancel: (requestId) => ipcRenderer.send('sakhi:ai:cancel', requestId),
    getConfig: () => ipcRenderer.invoke('sakhi:ai:getConfig'),
    setConfig: (patch) => ipcRenderer.invoke('sakhi:ai:setConfig', patch),
    testConnection: (opts) => ipcRenderer.invoke('sakhi:ai:testConnection', opts),
    detectLocal: () => ipcRenderer.invoke('sakhi:ai:detectLocal')
  },
  voice: {
    start: (opts) => ipcRenderer.invoke('sakhi:voice:start', opts),
    stop: () => ipcRenderer.invoke('sakhi:voice:stop'),
    onLevel: (fn) => {
      const h = (_e, lvl) => fn(lvl);
      ipcRenderer.on('sakhi:voice:level', h);
      return () => ipcRenderer.removeListener('sakhi:voice:level', h);
    },
    onTranscript: (fn) => {
      const h = (_e, data) => fn(data);
      ipcRenderer.on('sakhi:voice:transcript', h);
      return () => ipcRenderer.removeListener('sakhi:voice:transcript', h);
    },
    onResponseToken: (fn) => {
      const h = (_e, token) => fn(token);
      ipcRenderer.on('sakhi:voice:responseToken', h);
      return () => ipcRenderer.removeListener('sakhi:voice:responseToken', h);
    },
    onDone: (fn) => {
      const h = () => fn();
      ipcRenderer.on('sakhi:voice:done', h);
      return () => ipcRenderer.removeListener('sakhi:voice:done', h);
    }
  },
  record: {
    start: (opts) => ipcRenderer.invoke('sakhi:record:start', opts),
    stop: () => ipcRenderer.invoke('sakhi:record:stop'),
  },
  watch: {
    start: (rule) => ipcRenderer.invoke('sakhi:watch:start', rule),
    stop: () => ipcRenderer.invoke('sakhi:watch:stop'),
    onEvent: (fn) => {
      const h = (_e, ev) => fn(ev);
      ipcRenderer.on('sakhi:watch:event', h);
      return () => ipcRenderer.removeListener('sakhi:watch:event', h);
    }
  },
  mode: {
    get: () => ipcRenderer.invoke('sakhi:mode:get'),
    set: (m) => ipcRenderer.send('sakhi:mode:set', m),
    away: (on) => ipcRenderer.send('sakhi:mode:away', Boolean(on)),
    security: (on) => ipcRenderer.send('sakhi:mode:security', Boolean(on)),
  },
  app: {
    openMain: () => ipcRenderer.invoke('sakhi:app:openMain'),
    onUsage: (fn) => {
      const listener = (_event, data) => fn(data);
      ipcRenderer.on('sakhi:usage', listener);
      return () => ipcRenderer.removeListener('sakhi:usage', listener);
    },
    onOpenHome: (fn) => {
      const listener = () => fn();
      ipcRenderer.on('sakhi:app:openHome', listener);
      return () => ipcRenderer.removeListener('sakhi:app:openHome', listener);
    },
    collapseIsland: () => ipcRenderer.send('sakhi:app:collapseIsland'),
    onCollapse: (fn) => {
      const h = () => fn();
      ipcRenderer.on('sakhi:app:collapseIsland', h);
      return () => ipcRenderer.removeListener('sakhi:app:collapseIsland', h);
    },
    onNavGo: (fn) => {
      const h = (_e, page) => fn(page);
      ipcRenderer.on('sakhi:nav:go', h);
      return () => ipcRenderer.removeListener('sakhi:nav:go', h);
    },
    onWake: (fn) => {
      const h = () => fn();
      ipcRenderer.on('sakhi:app:wake', h);
      return () => ipcRenderer.removeListener('sakhi:app:wake', h);
    },
    onFullscreen: (fn) => {
      const h = (_e, fs) => fn(Boolean(fs));
      ipcRenderer.on('sakhi:app:fullscreen', h);
      return () => ipcRenderer.removeListener('sakhi:app:fullscreen', h);
    },
    setHiddenInFullscreen: (on) => ipcRenderer.send('sakhi:app:setHiddenInFullscreen', Boolean(on)),
    setNotchAttached: (on) => ipcRenderer.send('sakhi:app:setNotchAttached', Boolean(on))
  },
  media: {
    getCurrent: () => ipcRenderer.invoke('sakhi:media:current'),
    cmd: (opts = {}) => ipcRenderer.invoke('sakhi:media:cmd', opts),
    playPause: (sessionId = '') => ipcRenderer.invoke('sakhi:media:cmd', { sessionId, action: 'playPause' }),
    play: (sessionId = '') => ipcRenderer.invoke('sakhi:media:cmd', { sessionId, action: 'play' }),
    pause: (sessionId = '') => ipcRenderer.invoke('sakhi:media:cmd', { sessionId, action: 'pause' }),
    next: (sessionId = '') => ipcRenderer.invoke('sakhi:media:cmd', { sessionId, action: 'next' }),
    prev: (sessionId = '') => ipcRenderer.invoke('sakhi:media:cmd', { sessionId, action: 'previous' }),
    onTrack: (fn) => {
      const h = (_e, track) => fn(track);
      ipcRenderer.on('sakhi:media:track', h);
      return () => ipcRenderer.removeListener('sakhi:media:track', h);
    },
    onTimeline: (fn) => {
      const h = (_e, tl) => fn(tl);
      ipcRenderer.on('sakhi:media:timeline', h);
      return () => ipcRenderer.removeListener('sakhi:media:timeline', h);
    },
    onAudioLevel: (fn) => {
      const h = (_e, lvl) => fn(lvl);
      ipcRenderer.on('sakhi:media:audioLevel', h);
      return () => ipcRenderer.removeListener('sakhi:media:audioLevel', h);
    },
    onAck: (fn) => {
      const h = (_e, ack) => fn(ack);
      ipcRenderer.on('sakhi:media:ack', h);
      return () => ipcRenderer.removeListener('sakhi:media:ack', h);
    },
    control: (cmd) => ipcRenderer.send('sakhi:media:control', cmd),
    seek: (pos, sessionId = '') => ipcRenderer.invoke('sakhi:media:cmd', { sessionId, action: 'seek', position: Number(pos) || 0 })
  },
  glow: {
    set: (opts = {}) => ipcRenderer.invoke('sakhi:glow:set', opts)
  },
  theme: {
    onUpdate: (fn) => {
      const h = (_e, tokens) => fn(tokens);
      ipcRenderer.on('sakhi:theme:update', h);
      return () => ipcRenderer.removeListener('sakhi:theme:update', h);
    },
    set: (tokens) => ipcRenderer.send('sakhi:theme:set', tokens)
  },
  window: {
    setShape: (rects) => ipcRenderer.send('sakhi:window:setShape', rects),
    setFocusable: (on) => ipcRenderer.send('sakhi:window:setFocusable', Boolean(on))
  },

  // Backward-compatible properties
  windowsAppearance: (request) => ipcRenderer.invoke('windows:appearance', request),
  refreshWindowBackdrop: () => ipcRenderer.send('window:refreshBackdrop'),
  onWindowBackdrop: (fn) => {
    const h = (_e, b) => fn(b);
    ipcRenderer.on('window:backdrop', h);
    return () => ipcRenderer.removeListener('window:backdrop', h);
  },
  openAppearanceSettings: (target) => ipcRenderer.invoke('windows:appearanceSettings', target),
  lockBackground: () => ipcRenderer.invoke('lock:background'),
  lockCheck: () => ipcRenderer.invoke('lock:check'),
  showWidget: () => ipcRenderer.invoke('widget:show'),
  hideWidget: () => ipcRenderer.invoke('widget:hide'),
  updateWidget: (state) => ipcRenderer.send('widget:update', state),
  onWidgetState: (fn) => {
    const h = (_e, s) => fn(s);
    ipcRenderer.on('widget:state', h);
    return () => ipcRenderer.removeListener('widget:state', h);
  },
  isWidget: () => ipcRenderer.invoke('widget:is'),
  setWidgetInteractive: (on) => ipcRenderer.send('widget:interactive', Boolean(on)),
  setWidgetFocusable: (on) => ipcRenderer.send('widget:focusable', Boolean(on)),
  captureInteractive: (on) => ipcRenderer.send('widget:interactive', Boolean(on)),
  focusable: (on) => ipcRenderer.send('widget:focusable', Boolean(on)),
  dragWidget: (dx, dy) => ipcRenderer.send('widget:drag', Number(dx) || 0, Number(dy) || 0),
  dragWidgetEnd: (rect) => ipcRenderer.send('widget:dragEnd', rect),
  onWidgetSide: (fn) => {
    const h = (_e, side) => fn(side);
    ipcRenderer.on('widget:side', h);
    return () => ipcRenderer.removeListener('widget:side', h);
  },
  widgetChat: (text, files) => ipcRenderer.send('widget:chat', String(text ?? ''), files),
  openBrowserHelperSetup: () => ipcRenderer.invoke('browser:helperSetup'),
  dismissWidget: () => ipcRenderer.send('widget:dismiss'),
  setWindowTheme: (theme) => ipcRenderer.invoke('window:theme', theme),
  refreshWidgetBackdrop: () => ipcRenderer.send('widget:refreshBackdrop'),
  onWidgetBackdrop: (fn) => {
    const h = (_e, b) => fn(b);
    ipcRenderer.on('widget:backdrop', h);
    return () => ipcRenderer.removeListener('widget:backdrop', h);
  },
  widgetTyping: () => ipcRenderer.send('widget:typing'),
  onWidgetTyping: (fn) => {
    const h = () => fn();
    ipcRenderer.on('widget:typing', h);
    return () => ipcRenderer.removeListener('widget:typing', h);
  },
  widgetFinish: () => ipcRenderer.send('widget:finish'),
  onWidgetFinish: (fn) => {
    const h = () => fn();
    ipcRenderer.on('widget:finish', h);
    return () => ipcRenderer.removeListener('widget:finish', h);
  },
  widgetStop: () => ipcRenderer.send('widget:stop'),
  onWidgetStop: (fn) => {
    const h = () => fn();
    ipcRenderer.on('widget:stop', h);
    return () => ipcRenderer.removeListener('widget:stop', h);
  },
  widgetVoice: () => ipcRenderer.send('widget:voice'),
  onWidgetVoice: (fn) => {
    const h = () => fn();
    ipcRenderer.on('widget:voice', h);
    return () => ipcRenderer.removeListener('widget:voice', h);
  },
  onWidgetChat: (fn) => {
    const h = (_e, text, files) => fn(text, files);
    ipcRenderer.on('widget:chat', h);
    return () => ipcRenderer.removeListener('widget:chat', h);
  },
  onWidgetDismiss: (fn) => {
    const h = () => fn();
    ipcRenderer.on('widget:dismiss', h);
    return () => ipcRenderer.removeListener('widget:dismiss', h);
  },
  onToggleVoice: (fn) => {
    const h = () => fn();
    ipcRenderer.on('shortcut:toggle-voice', h);
    return () => ipcRenderer.removeListener('shortcut:toggle-voice', h);
  },
  standDown: () => ipcRenderer.invoke('window:standDown'),
  restore: () => ipcRenderer.invoke('window:restore'),
  toggleApp: () => ipcRenderer.invoke('window:toggle'),
  setTitleBar: (colors) => ipcRenderer.send('window:titlebar', colors),
  windowControl: (action) => ipcRenderer.send('window:control', action),
  windowState: () => ipcRenderer.invoke('window:state'),
  onWindowState: (callback) => {
    const listener = (_event, maximized) => callback(maximized);
    ipcRenderer.on('window:state', listener);
    return () => ipcRenderer.removeListener('window:state', listener);
  },
  appIcon: (exePath) => ipcRenderer.invoke('app:icon', String(exePath ?? '')),
  screenshot: () => ipcRenderer.invoke('screen:shot'),
  readScreenOcr: () => ipcRenderer.invoke('screen:readOcr'),
  toggleRecording: () => ipcRenderer.invoke('record:toggle'),
  recordingState: () => ipcRenderer.invoke('record:state'),
  onRecordingState: (fn) => { const h = (_e, s) => fn(s); ipcRenderer.on('record:state', h); return () => ipcRenderer.removeListener('record:state', h); },
  onRecordStart: (fn) => { const h = (_e, s) => fn(s); ipcRenderer.on('record:start', h); return () => ipcRenderer.removeListener('record:start', h); },
  onRecordStop: (fn) => { const h = () => fn(); ipcRenderer.on('record:stop', h); return () => ipcRenderer.removeListener('record:stop', h); },
  saveRecording: (bytes) => ipcRenderer.invoke('record:save', bytes),
  recordingFailed: (message) => ipcRenderer.send('record:failed', String(message ?? '')),
  onGlowState: (fn) => {
    let received = false;
    let active = true;
    const h = (_e, s) => { received = true; if (active) fn(s); };
    ipcRenderer.on('glow:state', h);
    ipcRenderer.invoke('glow:getState').then(s => { if (active && !received) fn(s); }).catch(() => {});
    return () => { active = false; ipcRenderer.removeListener('glow:state', h); };
  },
  pathForFile: (file) => {
    try { return webUtils?.getPathForFile?.(file) || file?.path || ''; } catch { return ''; }
  },
  toggleMute: () => ipcRenderer.invoke('sakhi:sys:toggleMute'),
  openExternal: (url) => ipcRenderer.invoke('sakhi:sys:openExternal', String(url || '')),
  mediaToggle: () => ipcRenderer.send('sakhi:media:control', 'playPause'),
  mediaNext: () => ipcRenderer.send('sakhi:media:control', 'next'),
  mediaPrev: () => ipcRenderer.send('sakhi:media:control', 'previous'),
  mediaSeek: (pos) => ipcRenderer.send('sakhi:media:seek', Number(pos) || 0)
};

contextBridge.exposeInMainWorld('sakhi', sakhiBridge);
