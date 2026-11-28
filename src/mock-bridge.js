// mock-bridge.js — Browser-safe mock implementing the complete window.sakhi IPC contract (SPEC B7 + v5 extensions)

if (typeof window !== 'undefined' && !window.sakhi) {
  let clipHistory = [
    { id: 'c1', text: 'https://github.com/sakhi-ai/sakhi-desktop', pinned: true, timestamp: Date.now() - 3600000 },
    { id: 'c2', text: 'npm run dev:web', pinned: false, timestamp: Date.now() - 1800000 },
    { id: 'c3', text: 'export function spring({ stiffness = 180, damping = 24 })', pinned: false, timestamp: Date.now() - 900000 },
    { id: 'c4', text: 'linear-gradient(160deg, #0b0b0d 0%, color-mix(in srgb, var(--hue) 55%, #000) 100%)', pinned: false, timestamp: Date.now() - 300000 }
  ];
  let clipListeners = [];
  let clipPaused = false;

  const mockPlaylist = [
    {
      title: 'Syndrom',
      artist: 'Viktor Sheen',
      album: 'Planeta Opic',
      duration: 152,
      pos: 48,
      playing: true,
      art: ''
    },
    {
      title: 'Midnight City',
      artist: 'M83',
      album: 'Hurry Up, We\'re Dreaming',
      duration: 243,
      pos: 62,
      playing: true,
      art: ''
    },
    {
      title: 'Blinding Lights',
      artist: 'The Weeknd',
      album: 'After Hours',
      duration: 200,
      pos: 84,
      playing: true,
      art: ''
    }
  ];
  let mockTrackIdx = 0;
  let currentTrack = { ...mockPlaylist[0] };
  let trackListeners = [];
  let timelineListeners = [];

  let currentVolume = 72;
  let currentBrightness = 86;
  const volumeListeners = [];
  const brightnessListeners = [];

  const deviceListeners = {
    connect: [],
    disconnect: [],
    battery: []
  };

  const voiceListeners = {
    transcript: [],
    responseToken: [],
    done: []
  };

  let awayMode = false;
  let securityMode = true;

  window.sakhi = {
    win: {
      resize(w, h) {
        // Mock window resize
      },
      setInteractive(bool) {
        // Mock hit-test response
      },
      async getDisplay() {
        return {
          width: window.innerWidth || 1920,
          height: window.innerHeight || 1080,
          scaleFactor: window.devicePixelRatio || 1
        };
      },
      setContentProtection(bool) {
        console.log('[sakhi.win.setContentProtection]', bool);
      }
    },

    screen: {
      async capture(opts = {}) {
        return {
          png: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
          ocrText: 'Sakhi Desktop Assistant — OCR text extracted locally from screen buffer.'
        };
      }
    },

    actions: {
      async run(id) {
        console.log('[sakhi.actions.run]', id);
        if (window.__sakhiRunAction) return window.__sakhiRunAction(id);
        return { ok: true, action: id };
      }
    },

    wake: {
      wakeListeners: [],
      start() { console.log('[sakhi.wake.start]'); },
      stop() { console.log('[sakhi.wake.stop]'); },
      onWake(cb) {
        this.wakeListeners.push(cb);
        return () => { this.wakeListeners = this.wakeListeners.filter(l => l !== cb); };
      },
      setSensitivity(n) { console.log('[sakhi.wake.setSensitivity]', n); }
    },

    ai: {
      ask({ text, image, ocrText, history }) {
        const listeners = { phase: [], token: [], done: [], error: [] };
        const emitter = {
          onPhase: (cb) => { listeners.phase.push(cb); return emitter; },
          onToken: (cb) => { listeners.token.push(cb); return emitter; },
          onDone: (cb) => { listeners.done.push(cb); return emitter; },
          onError: (cb) => { listeners.error.push(cb); return emitter; }
        };
        setTimeout(async () => {
          try {
            listeners.phase.forEach(cb => cb('reading'));
            await new Promise(r => setTimeout(r, 400));
            listeners.phase.forEach(cb => cb('thinking'));
            await new Promise(r => setTimeout(r, 600));
            listeners.phase.forEach(cb => cb('responding'));
            const reply = `I checked your screen. ${ocrText ? `Identified: "${ocrText.slice(0, 60)}..."` : 'Active application looks clean and responsive.'}\n\nLet me know if you want me to summarize, explain, or perform any action.`;
            for (const word of reply.split(' ')) {
              listeners.token.forEach(cb => cb(word + ' '));
              await new Promise(r => setTimeout(r, 30));
            }
            listeners.phase.forEach(cb => cb('done'));
            listeners.done.forEach(cb => cb(reply));
          } catch (e) {
            listeners.phase.forEach(cb => cb('error'));
            listeners.error.forEach(cb => cb(e));
          }
        }, 50);
        return emitter;
      }
    },

    capture: {
      async screen(opts = {}) {
        console.log('[sakhi.capture.screen]', opts);
        return {
          png: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
          width: 1920,
          height: 1080
        };
      }
    },

    ocr: {
      async image(png, langs = 'eng') {
        console.log('[sakhi.ocr.image]', langs);
        return {
          text: 'Sakhi Desktop Assistant — Extracted Text Preview.\nHigh accuracy OCR completed locally without cloud models.',
          lines: [
            { text: 'Sakhi Desktop Assistant', box: [100, 100, 400, 140] },
            { text: 'High accuracy OCR completed locally', box: [100, 150, 600, 190] }
          ],
          confidence: 96.5
        };
      }
    },

    file: {
      pathFor(file) {
        return file.name || 'mock-file.pdf';
      },
      async info(path) {
        const isPdf = path.endsWith('.pdf');
        const isImg = /\.(png|jpe?g|webp|gif)$/i.test(path);
        return {
          name: path.split(/[\\/]/).pop() || path,
          size: 1258291,
          kind: isPdf ? 'pdf' : isImg ? 'image' : 'docx',
          pages: isPdf ? 12 : undefined,
          mtime: Date.now() - 60000,
          thumb: undefined
        };
      },
      async extract(path, onProgress) {
        if (onProgress) onProgress(50);
        return {
          kind: 'pdf',
          text: 'Executive Summary: This document outlines the technical architecture for Sakhi Island v5. The system operates locally with zero cloud dependencies for text reading, OCR, and TTS.',
          truncated: false
        };
      },
      startDrag(path) {
        console.log('[sakhi.file.startDrag]', path);
      }
    },

    clipboard: {
      async list() {
        return [...clipHistory];
      },
      copy(id) {
        const item = clipHistory.find(i => i.id === id);
        if (item && navigator.clipboard) {
          navigator.clipboard.writeText(item.text);
        }
      },
      pin(id, on) {
        const item = clipHistory.find(i => i.id === id);
        if (item) item.pinned = on;
        clipListeners.forEach(cb => cb(clipHistory));
      },
      remove(id) {
        clipHistory = clipHistory.filter(i => i.id !== id);
        clipListeners.forEach(cb => cb(clipHistory));
      },
      clear() {
        clipHistory = [];
        clipListeners.forEach(cb => cb(clipHistory));
      },
      setPaused(on) {
        clipPaused = on;
      },
      onChange(cb) {
        clipListeners.push(cb);
        return () => { clipListeners = clipListeners.filter(l => l !== cb); };
      }
    },

    sys: {
      async health() {
        return {
          battery: { percent: 92, charging: false, healthPct: 98 },
          cpu: 8,
          ram: 76,
          ramUsedGB: 11.8,
          ramTotalGB: 16.0,
          disk: 34,
          diskUsedGB: 164.2,
          diskTotalGB: 475.0,
          tempC: 41,
          net: { down: 4200, up: 1800 }
        };
      },
      showDesktop() {
        console.log('[sakhi.sys.showDesktop]');
      },
      lock() {
        console.log('[sakhi.sys.lock]');
      },
      playPause() {
        currentTrack.playing = !currentTrack.playing;
        trackListeners.forEach(cb => cb(currentTrack));
      },
      async getBrightness() {
        return currentBrightness;
      },
      async setBrightness(val) {
        currentBrightness = Math.max(0, Math.min(100, Math.round(val)));
        brightnessListeners.forEach(cb => cb(currentBrightness));
        return currentBrightness;
      },
      async getVolume() {
        return currentVolume;
      },
      async setVolume(val) {
        currentVolume = Math.max(0, Math.min(100, Math.round(val)));
        volumeListeners.forEach(cb => cb(currentVolume));
        return currentVolume;
      },
      volume: {
        async get() { return currentVolume; },
        async set(val) {
          currentVolume = Math.max(0, Math.min(100, Math.round(val)));
          volumeListeners.forEach(cb => cb(currentVolume));
          return currentVolume;
        },
        onChange(cb) {
          volumeListeners.push(cb);
          return () => {
            const idx = volumeListeners.indexOf(cb);
            if (idx >= 0) volumeListeners.splice(idx, 1);
          };
        }
      },
      brightness: {
        async get() { return currentBrightness; },
        async set(val) {
          currentBrightness = Math.max(0, Math.min(100, Math.round(val)));
          brightnessListeners.forEach(cb => cb(currentBrightness));
          return currentBrightness;
        },
        onChange(cb) {
          brightnessListeners.push(cb);
          return () => {
            const idx = brightnessListeners.indexOf(cb);
            if (idx >= 0) brightnessListeners.splice(idx, 1);
          };
        }
      }
    },

    devices: {
      async list() {
        return [
          { id: 'dev-airpods', name: "Surya's AirPods", connected: true, type: 'audio', battery: { l: 81, r: 43, case: 67 } }
        ];
      },
      onConnect(cb) {
        deviceListeners.connect.push(cb);
        return () => {
          const idx = deviceListeners.connect.indexOf(cb);
          if (idx >= 0) deviceListeners.connect.splice(idx, 1);
        };
      },
      onDisconnect(cb) {
        deviceListeners.disconnect.push(cb);
        return () => {
          const idx = deviceListeners.disconnect.indexOf(cb);
          if (idx >= 0) deviceListeners.disconnect.splice(idx, 1);
        };
      },
      onBattery(cb) {
        deviceListeners.battery.push(cb);
        return () => {
          const idx = deviceListeners.battery.indexOf(cb);
          if (idx >= 0) deviceListeners.battery.splice(idx, 1);
        };
      }
    },

    voice: {
      async start(opts = {}) {
        console.log('[sakhi.voice.start]', opts);
      },
      async stop() {
        console.log('[sakhi.voice.stop]');
      },
      onTranscript(cb) {
        voiceListeners.transcript.push(cb);
        return () => {
          const idx = voiceListeners.transcript.indexOf(cb);
          if (idx >= 0) voiceListeners.transcript.splice(idx, 1);
        };
      },
      onResponseToken(cb) {
        voiceListeners.responseToken.push(cb);
        return () => {
          const idx = voiceListeners.responseToken.indexOf(cb);
          if (idx >= 0) voiceListeners.responseToken.splice(idx, 1);
        };
      },
      onDone(cb) {
        voiceListeners.done.push(cb);
        return () => {
          const idx = voiceListeners.done.indexOf(cb);
          if (idx >= 0) voiceListeners.done.splice(idx, 1);
        };
      }
    },

    record: {
      async start(opts = { mic: false }) {
        console.log('[sakhi.record.start]', opts);
      },
      async stop() {
        return { path: 'C:\\Users\\User\\Videos\\Sakhi\\recording-20261114.mp4' };
      }
    },

    watch: {
      start(rule) {
        console.log('[sakhi.watch.start]', rule);
      },
      stop() {
        console.log('[sakhi.watch.stop]');
      },
      onEvent(cb) {
        console.log('[sakhi.watch.onEvent registered]');
      }
    },

    mode: {
      get() { return Promise.resolve('ON'); },
      set(m) { console.log('[sakhi.mode.set]', m); },
      away(on) {
        awayMode = on;
        console.log('[sakhi.mode.away]', on);
      },
      security(on) {
        securityMode = on;
        console.log('[sakhi.mode.security]', on);
      }
    },

    app: {
      openMain() {
        console.log('[sakhi.app.openMain]');
      },
      collapseIsland() {
        if (window.__sakhiGo) window.__sakhiGo('idle');
      }
    },

    media: {
      setMockTrack(t) {
        Object.assign(currentTrack, t);
        trackListeners.forEach(cb => cb(currentTrack));
      },
      onTrack(cb) {
        trackListeners.push(cb);
        mockPlaylist.slice(1).forEach(t => cb({ ...t, playing: false }));
        cb(currentTrack);
        return () => { trackListeners = trackListeners.filter(l => l !== cb); };
      },
      onTimeline(cb) {
        timelineListeners.push(cb);
        cb({ position: 14, duration: 195 });
        return () => { timelineListeners = timelineListeners.filter(l => l !== cb); };
      },
      control(cmd) {
        console.log('[sakhi.media.control]', cmd);
        if (cmd === 'playPause') {
          currentTrack.playing = !currentTrack.playing;
          trackListeners.forEach(cb => cb(currentTrack));
        } else if (cmd === 'next' || cmd === 'previous') {
          mockTrackIdx = (mockTrackIdx + (cmd === 'next' ? 1 : -1) + mockPlaylist.length) % mockPlaylist.length;
          currentTrack = { ...mockPlaylist[mockTrackIdx], playing: true };
          trackListeners.forEach(cb => cb(currentTrack));
        }
      }
    },

    theme: {
      onUpdate(cb) {
        console.log('[sakhi.theme.onUpdate registered]');
      },
      set(tokens) {
        console.log('[sakhi.theme.set]', tokens);
      }
    },

    window: {
      setShape(rects) {
        console.log('[sakhi.window.setShape]', rects);
      },
      setFocusable(on) {
        console.log('[sakhi.window.setFocusable]', on);
      }
    },

    setWidgetInteractive(on) {
      console.log('[sakhi.setWidgetInteractive]', on);
    },

    widgetStateListeners: [],
    updateWidget(st) {
      this.widgetStateListeners.forEach(cb => cb(st));
    },
    onWidgetState(cb) {
      this.widgetStateListeners.push(cb);
      return () => { this.widgetStateListeners = this.widgetStateListeners.filter(l => l !== cb); };
    },
    mediaToggle() {
      currentTrack.playing = !currentTrack.playing;
      trackListeners.forEach(cb => cb(currentTrack));
    },
    mediaNext() {
      console.log('[sakhi.mediaNext]');
    },
    mediaPrev() {
      console.log('[sakhi.mediaPrev]');
    },
    mediaSeek(pos) {
      console.log('[sakhi.mediaSeek]', pos);
    },
    toggleMute() {
      console.log('[sakhi.toggleMute]');
    }
  };

  // Keyboard shortcut listener for browser development testing
  window.addEventListener('keydown', (e) => {
    // Arrow keys for volume & brightness HUD
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const delta = e.key === 'ArrowUp' ? 5 : -5;
      if (e.shiftKey) {
        // Brightness HUD
        e.preventDefault();
        const next = Math.max(0, Math.min(100, currentBrightness + delta));
        window.sakhi.sys.brightness.set(next);
        if (window.__sakhiShowHUD) window.__sakhiShowHUD('brightness', next);
      } else if (!e.altKey && !e.ctrlKey && !['input', 'textarea'].includes(document.activeElement?.tagName?.toLowerCase())) {
        // Volume HUD
        e.preventDefault();
        const next = Math.max(0, Math.min(100, currentVolume + delta));
        window.sakhi.sys.volume.set(next);
        if (window.__sakhiShowHUD) window.__sakhiShowHUD('volume', next);
      }
    }
  });

  // Global Test Suite exposed as requested in Section 5 requirement 6
  window.__sakhiTest = {
    showVolumeHUD(val = 72) {
      window.sakhi.sys.volume.set(val);
      if (window.__sakhiShowHUD) window.__sakhiShowHUD('volume', val);
    },
    showBrightnessHUD(val = 86) {
      window.sakhi.sys.brightness.set(val);
      if (window.__sakhiShowHUD) window.__sakhiShowHUD('brightness', val);
    },
    connectAirPods(battery = { l: 81, r: 43, case: 67 }) {
      if (window.__sakhiTriggerDeviceConnect) {
        window.__sakhiTriggerDeviceConnect({
          name: "Surya's AirPods",
          battery,
          charging: { l: false, r: true, case: false }
        });
      }
    },
    disconnectAirPods() {
      if (window.__sakhiTriggerDeviceDisconnect) {
        window.__sakhiTriggerDeviceDisconnect("Surya's AirPods");
      }
    },
    startVoice(prompt = "Okay, so you just have to walk straight and turn left...") {
      if (window.__sakhiStartVoice) {
        window.__sakhiStartVoice(prompt);
      }
    },
    simulateVoiceResponse(prompt = "How is my battery and system health?", response = "Your MacBook battery is at 92% health. CPU usage is low at 8% with 41°C core temperature.") {
      if (window.__sakhiSimulateVoice) {
        window.__sakhiSimulateVoice(prompt, response);
      }
    },
    setLightBackground(on = true) {
      document.body.style.backgroundColor = on ? '#e6e7eb' : 'transparent';
      document.documentElement.setAttribute('data-light-bg', on ? 'true' : 'false');
      const shell = document.querySelector('.shell');
      if (shell) {
        if (on) shell.classList.add('nested-capsule-mode');
        else shell.classList.remove('nested-capsule-mode');
      }
    },
    setPage(pageName = 'idle') {
      if (window.__sakhiGo) window.__sakhiGo(pageName);
    },
    wake() {
      if (window.__sakhiTriggerWake) window.__sakhiTriggerWake();
      else if (window.sakhi?.wake?.wakeListeners) window.sakhi.wake.wakeListeners.forEach(cb => cb({ text: 'hey sakhi' }));
    },
    phase(name) {
      if (window.__sakhiSetSiriPhase) window.__sakhiSetSiriPhase(name);
    },
    say(text) {
      if (window.__sakhiSay) window.__sakhiSay(text);
    },
    level(val) {
      if (window.__sakhiSetAudioLevel) window.__sakhiSetAudioLevel(val);
    },
    connectDevice(name = "Surya's AirPods", battery = { l: 85, r: 80, case: 90 }) {
      if (window.__sakhiTriggerDeviceConnect) window.__sakhiTriggerDeviceConnect({ name, battery });
    },
    sys: {
      setVolume(val, muted = false) {
        currentVolume = Math.max(0, Math.min(100, Math.round(val)));
        volumeListeners.forEach(cb => cb({ value: currentVolume, muted: Boolean(muted) }));
      },
      setBrightness(val) {
        currentBrightness = Math.max(0, Math.min(100, Math.round(val)));
        brightnessListeners.forEach(cb => cb(currentBrightness));
      },
      fireKey(key) {
        if (key === 'VolumeUp') {
          currentVolume = Math.min(100, currentVolume + 6);
          volumeListeners.forEach(cb => cb({ value: currentVolume, muted: false }));
        } else if (key === 'VolumeDown') {
          currentVolume = Math.max(0, currentVolume - 6);
          volumeListeners.forEach(cb => cb({ value: currentVolume, muted: false }));
        } else if (key === 'VolumeMute') {
          volumeListeners.forEach(cb => cb({ value: currentVolume, muted: true }));
        }
      },
      switchDevice(name = "External Display") {
        console.log('[mock-bridge] switchDevice:', name);
      }
    }
  };
}
