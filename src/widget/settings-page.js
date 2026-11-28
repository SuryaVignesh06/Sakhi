// src/widget/settings-page.js — Two-pane Settings (760 x 500, r32)
import { icon } from '../shared/icons.js';
import { setUserVolume, setUserBrightness } from './sys-state.js';

const DEFAULT_KOKORO_VOICES = ['af_heart', 'af_bella', 'af_nicole', 'af_sarah', 'bf_emma', 'am_adam', 'bm_george'];
const VALID_KOKORO_VOICE_RE = /^[a-z]{2}_[a-z0-9_]+$/i;

function sanitizeKokoroVoice(v, list = DEFAULT_KOKORO_VOICES) {
  if (typeof v === 'string' && VALID_KOKORO_VOICE_RE.test(v.trim())) {
    const clean = v.trim();
    if (!list.length || list.includes(clean)) return clean;
    return clean;
  }
  return list[0] || 'af_heart';
}

function formatKokoroVoiceLabel(id) {
  const clean = sanitizeKokoroVoice(id);
  const short = clean.replace(/^[a-z]{2}_/i, '');
  const title = short.charAt(0).toUpperCase() + short.slice(1);
  return `Kokoro · ${title} (${clean})`;
}

function resolveApiBase() {
  if (typeof window !== 'undefined') {
    if (window.__SAKHI_API_BASE__) return String(window.__SAKHI_API_BASE__).replace(/\/$/, '');
    const host = window.location.hostname;
    if (host && host !== 'localhost' && host !== '127.0.0.1') return `http://${host}:3007`;
  }
  return 'http://localhost:3007';
}

const SECTIONS = [
  { id: 'general',     label: 'General',     icon: 'sliders' },
  { id: 'ai',          label: 'Sakhi AI',    icon: 'bot' },
  { id: 'voice',       label: 'Voice',       icon: 'mic' },
  { id: 'appearance',  label: 'Appearance',  icon: 'palette' },
  { id: 'privacy',     label: 'Privacy',     icon: 'shield' },
  { id: 'performance', label: 'Performance', icon: 'zap' }
];

let activeSection = 'general';
let cachedAiConfig = null;
let cachedLocalModels = null;
let scanningLocalModels = false;
let cachedAutoStart = false;
let cachedVoices = [...DEFAULT_KOKORO_VOICES];
let lastDiagResult = null;
let lastTestResult = null;

export function setSettingsSection(sec) {
  if (SECTIONS.some(s => s.id === sec)) activeSection = sec;
}

export function renderSettingsPage({ state, islandSettings, chatState }) {
  const currentMeta = SECTIONS.find(s => s.id === activeSection) || SECTIONS[0];

  return `
    <div class="settings-v7-pane" id="settings-v7-root" data-hit="true" role="dialog" aria-label="Settings">
      <canvas class="ambient-wash-canvas settings-ambient"></canvas>

      <div class="settings-v7-sidebar">
        <div class="settings-v7-nav" id="settings-sidebar-nav">
          <div class="settings-nav-thumb" id="settings-nav-thumb"></div>
          ${SECTIONS.map(sec => `
            <button class="settings-nav-item ${sec.id === activeSection ? 'active' : ''}" data-section="${sec.id}" aria-label="${sec.label}">
              ${icon(sec.icon, { size: 16 })}
              <span>${sec.label}</span>
            </button>
          `).join('')}
        </div>
      </div>

      <div class="settings-v7-main">
        <div class="settings-v7-header">
          <button class="glass-btn settings-circle-btn" id="settings-back-btn" aria-label="Back to Home">
            ${icon('chevron-left', { size: 16 })}
          </button>
          <span class="settings-v7-hdr-label">${currentMeta.label}</span>
          <button class="glass-btn settings-circle-btn" id="settings-close-btn" aria-label="Close Settings">
            ${icon('x', { size: 15 })}
          </button>
        </div>

        <div class="settings-v7-content scroll-clean" id="settings-v7-content">
          <h2 class="settings-v7-title">${currentMeta.label}</h2>
          <div class="settings-v7-groups" id="settings-section-body">
            ${renderSectionBody(activeSection, { state, islandSettings, chatState })}
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderSectionBody(sec, { state, islandSettings, chatState }) {
  if (sec === 'general') {
    const isOn = (state.sakhiMasterMode || 'ON') !== 'OFF';
    const isNotch = Boolean(islandSettings.notchAttached);
    const radius = Number(islandSettings.cornerRadius || 24);
    const autoCollapse = Boolean(islandSettings.autoCollapse);
    const showOrb = islandSettings.showOrb ?? true;

    return `
      <div class="settings-group glass-surface">
        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Sakhi Assistant</div>
            <div class="settings-item-desc">Keep the island active at the top of your screen</div>
          </div>
          <div class="segmented-control" id="set-master-pill">
            <div class="segmented-thumb"></div>
            <button class="segmented-opt ${isOn ? 'active' : ''}" data-val="ON">On</button>
            <button class="segmented-opt ${!isOn ? 'active' : ''}" data-val="OFF">Off</button>
          </div>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Placement</div>
            <div class="settings-item-desc">Attach flush to top notch or float below the edge</div>
          </div>
          <div class="segmented-control" id="set-notch-pill">
            <div class="segmented-thumb"></div>
            <button class="segmented-opt ${isNotch ? 'active' : ''}" data-val="notch">Notch</button>
            <button class="segmented-opt ${!isNotch ? 'active' : ''}" data-val="floating">Floating</button>
          </div>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Corner Radius</div>
            <div class="settings-item-desc">Curvature applied to compact island surfaces</div>
          </div>
          <div class="segmented-control" id="set-radius-pill">
            <div class="segmented-thumb"></div>
            <button class="segmented-opt ${radius === 18 ? 'active' : ''}" data-val="18">18</button>
            <button class="segmented-opt ${radius === 24 ? 'active' : ''}" data-val="24">24</button>
            <button class="segmented-opt ${radius === 30 ? 'active' : ''}" data-val="30">30</button>
          </div>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Auto-collapse on Outside Click</div>
            <div class="settings-item-desc">Return to resting pill when another app is focused</div>
          </div>
          <button class="toggle-switch ${autoCollapse ? 'active' : ''}" id="set-autocollapse-toggle" role="switch" aria-checked="${autoCollapse}" aria-label="Auto-collapse on outside click">
            <span class="toggle-thumb"></span>
          </button>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Start with Windows</div>
            <div class="settings-item-desc">Launch Sakhi automatically when you sign in</div>
          </div>
          <button class="toggle-switch ${cachedAutoStart ? 'active' : ''}" id="set-autostart-toggle" role="switch" aria-checked="${cachedAutoStart}" aria-label="Start with Windows">
            <span class="toggle-thumb"></span>
          </button>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Show Orb at Top-Right</div>
            <div class="settings-item-desc">Display compact sleeping orb when Sakhi is off</div>
          </div>
          <button class="toggle-switch ${showOrb ? 'active' : ''}" id="set-orb-toggle" role="switch" aria-checked="${showOrb}" aria-label="Show orb at top-right">
            <span class="toggle-thumb"></span>
          </button>
        </div>
      </div>
    `;
  }

  if (sec === 'ai') {
    const cfg = cachedAiConfig || { selectedProvider: 'anthropic', providers: {} };
    const sel = cfg.selectedProvider || 'anthropic';
    const pInfo = cfg.providers?.[sel] || { model: '', baseUrl: '', maskedKey: '', hasKey: false };
    const consent = Boolean(chatState?.consentGiven);
    const detachChat = Boolean(islandSettings.detachChat);
    const copyPopup = islandSettings.copyAskPopup ?? true;

    return `
      <div class="settings-group glass-surface">
        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Provider</div>
            <div class="settings-item-desc">Active model backend stored securely in main process</div>
          </div>
          <div class="segmented-control" id="set-ai-provider-pill">
            <div class="segmented-thumb"></div>
            <button class="segmented-opt ${sel === 'anthropic' ? 'active' : ''}" data-val="anthropic">Claude</button>
            <button class="segmented-opt ${sel === 'openai' ? 'active' : ''}" data-val="openai">OpenAI</button>
            <button class="segmented-opt ${sel === 'gemini' ? 'active' : ''}" data-val="gemini">Gemini</button>
            <button class="segmented-opt ${sel === 'ollama' ? 'active' : ''}" data-val="ollama">Ollama</button>
          </div>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Model</div>
            <div class="settings-item-desc">Model identifier for ${pInfo.label || sel}</div>
          </div>
          <input type="text" class="settings-glass-input" id="set-ai-model-input" value="${escapeAttr(pInfo.model || '')}" placeholder="Model ID" aria-label="Model identifier" />
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">API Key</div>
            <div class="settings-item-desc">${sel === 'ollama' ? 'Local server requires no key' : (pInfo.hasKey ? `Saved (${pInfo.maskedKey})` : 'Not configured')}</div>
          </div>
          <div class="settings-key-row">
            <input type="password" class="settings-glass-input" id="set-ai-key-input" placeholder="${sel === 'ollama' ? 'Optional' : (pInfo.hasKey ? pInfo.maskedKey : 'Paste API key…')}" aria-label="API Key" />
            <button class="glass-btn settings-pill-btn" id="set-ai-save-btn">Save</button>
            <button class="action-primary-white settings-pill-btn" id="set-ai-test-btn">Test</button>
          </div>
        </div>

        ${lastTestResult ? `
          <div class="settings-item settings-status-row">
            <span class="settings-test-badge ${lastTestResult.ok ? 'ok' : 'err'}">
              ${lastTestResult.ok ? `Connected · ${lastTestResult.latencyMs} ms` : escapeHtml(lastTestResult.message || 'Connection failed')}
            </span>
          </div>
        ` : ''}

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Custom Base URL</div>
            <div class="settings-item-desc">Optional OpenAI-compatible or local endpoint</div>
          </div>
          <input type="text" class="settings-glass-input wide" id="set-ai-baseurl-input" value="${escapeAttr(pInfo.baseUrl || '')}" placeholder="https://..." aria-label="Custom base URL" />
        </div>

        <div class="settings-item">
          <div class="settings-item-text" style="width:100%;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <div>
                <div class="settings-item-label">Local Models on Device</div>
                <div class="settings-item-desc">${scanningLocalModels ? 'Scanning Ollama, LM Studio & local GGUF…' : (cachedLocalModels?.models?.length ? `${cachedLocalModels.models.length} local model(s) detected` : 'Auto-detect Ollama, LM Studio, llama.cpp & GGUF models')}</div>
              </div>
              <button class="glass-btn settings-pill-btn" id="set-ai-detect-btn">${scanningLocalModels ? 'Scanning…' : 'Detect'}</button>
            </div>
            ${cachedLocalModels?.models?.length ? `
              <div class="settings-local-models-row" id="set-local-models-row">
                ${cachedLocalModels.models.slice(0, 8).map((m, idx) => {
                  const active = pInfo.model === m.name && cfg.selectedProvider === m.provider;
                  const meta = m.sizeGB ? ` · ${m.sizeGB} GB` : (m.paramSize ? ` · ${m.paramSize}` : '');
                  return `
                    <button class="settings-local-chip ${active ? 'active' : ''}" data-local-idx="${idx}" title="${escapeAttr(m.engine)} (${escapeAttr(m.baseUrl)})">
                      <span class="settings-local-dot ${m.live ? 'live' : ''}"></span>
                      <span>${escapeHtml(m.name)}${escapeHtml(meta)}</span>
                    </button>
                  `;
                }).join('')}
              </div>
            ` : ''}
          </div>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Screen-to-AI Consent</div>
            <div class="settings-item-desc">${consent ? 'Granted when Screen is toggled on' : 'Requires confirmation'}</div>
          </div>
          <button class="glass-btn settings-pill-btn" id="set-reset-consent-btn">${consent ? 'Reset' : 'Grant'}</button>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Detach Chat & Copy Popup</div>
            <div class="settings-item-desc">Float chat window or suggest Ask on copy</div>
          </div>
          <div class="settings-dual-toggles">
            <button class="toggle-switch ${detachChat ? 'active' : ''}" id="set-detach-toggle" role="switch" aria-checked="${detachChat}" aria-label="Detach chat by default"><span class="toggle-thumb"></span></button>
            <button class="toggle-switch ${copyPopup ? 'active' : ''}" id="set-copypopup-toggle" role="switch" aria-checked="${copyPopup}" aria-label="Ask-Sakhi popup on copy"><span class="toggle-thumb"></span></button>
          </div>
        </div>
      </div>
    `;
  }

  if (sec === 'voice') {
    const heySakhi = islandSettings.heySakhi ?? true;
    const sens = islandSettings.sensitivity ?? 65;
    const speakReplies = islandSettings.speakReplies ?? true;
    const porcupineKey = islandSettings.porcupineKey || '';
    const porcupineModelPath = islandSettings.porcupineModelPath || '';
    const sttEngine = islandSettings.sttEngine || 'fast';
    const whisperEndpoint = islandSettings.whisperEndpoint || '';
    const sttLanguage = islandSettings.sttLanguage || 'en-IN';
    const allVoices = Array.from(new Set(cachedVoices && cachedVoices.length ? cachedVoices : DEFAULT_KOKORO_VOICES)).filter(v => VALID_KOKORO_VOICE_RE.test(v));
    const curVoice = sanitizeKokoroVoice(islandSettings.ttsVoice, allVoices);
    const ttsSpeed = Number.isFinite(Number(islandSettings.ttsSpeed)) ? Number(islandSettings.ttsSpeed) : 1.16;

    return `
      <div class="settings-group-heading">Wake &amp; Recognition</div>
      <div class="settings-group glass-surface">
        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">"Hey Sakhi" Wake Word</div>
            <div class="settings-item-desc">Hands-free local offline voice activation</div>
          </div>
          <button class="toggle-switch ${heySakhi ? 'active' : ''}" id="set-wake-toggle" role="switch" aria-checked="${heySakhi}" aria-label="Hey Sakhi wake word">
            <span class="toggle-thumb"></span>
          </button>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Speech Recognition Engine</div>
            <div class="settings-item-desc">Fast live partials vs Accurate Whisper endpoint</div>
          </div>
          <div class="segmented-control" id="set-stt-engine-pill">
            <div class="segmented-thumb"></div>
            <button class="segmented-opt ${sttEngine !== 'accurate' ? 'active' : ''}" data-val="fast">Fast</button>
            <button class="segmented-opt ${sttEngine === 'accurate' ? 'active' : ''}" data-val="accurate">Accurate</button>
          </div>
        </div>

        ${sttEngine === 'accurate' ? `
          <div class="settings-item">
            <div class="settings-item-text">
              <div class="settings-item-label">Whisper Endpoint URL</div>
              <div class="settings-item-desc">Local whisper.cpp or OpenAI-compatible transcription URL</div>
            </div>
            <input type="text" class="settings-glass-input wide" id="set-stt-url-input" value="${escapeAttr(whisperEndpoint)}" placeholder="http://127.0.0.1:8080/inference" aria-label="Whisper Endpoint URL" />
          </div>
        ` : ''}

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Voice Language</div>
            <div class="settings-item-desc">Recognition &amp; accent model locale</div>
          </div>
          <div class="segmented-control" id="set-stt-lang-pill">
            <div class="segmented-thumb"></div>
            <button class="segmented-opt ${sttLanguage === 'en-IN' ? 'active' : ''}" data-val="en-IN">en-IN</button>
            <button class="segmented-opt ${sttLanguage === 'en-US' ? 'active' : ''}" data-val="en-US">en-US</button>
            <button class="segmented-opt ${sttLanguage === 'hi-IN' ? 'active' : ''}" data-val="hi-IN">hi-IN</button>
            <button class="segmented-opt ${sttLanguage === 'te-IN' ? 'active' : ''}" data-val="te-IN">te-IN</button>
          </div>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Mic Sensitivity</div>
            <div class="settings-item-desc">Adjust trigger threshold for ambient noise</div>
          </div>
          <div class="settings-slider-wrap">
            <div class="white-liquid-slider" id="set-sens-slider" data-val="${sens}" role="slider" aria-label="Mic Sensitivity" aria-valuenow="${sens}" tabindex="0">
              <div class="wl-fill" style="width:${sens}%;"></div>
              <div class="wl-bead" style="left:${sens}%;"></div>
            </div>
            <span class="settings-num-val" id="set-sens-val">${sens}%</span>
          </div>
        </div>
      </div>

      <div class="settings-group-heading">Voice Replies</div>
      <div class="settings-group glass-surface">
        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Speak Replies</div>
            <div class="settings-item-desc">Read Sakhi responses aloud using Kokoro voice</div>
          </div>
          <button class="toggle-switch ${speakReplies ? 'active' : ''}" id="set-speak-toggle" role="switch" aria-checked="${speakReplies}" aria-label="Speak replies">
            <span class="toggle-thumb"></span>
          </button>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Voice Picker</div>
            <div class="settings-item-desc">${escapeHtml(formatKokoroVoiceLabel(curVoice))}</div>
          </div>
          <button class="glass-btn settings-pill-btn" id="set-voice-cycle-btn">Switch Voice</button>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Speech Speed</div>
            <div class="settings-item-desc">Kokoro voice pace for faster replies</div>
          </div>
          <div class="segmented-control" id="set-tts-speed-pill">
            <div class="segmented-thumb"></div>
            <button class="segmented-opt ${Math.abs(ttsSpeed - 1.0) < 0.05 ? 'active' : ''}" data-val="1.0">1.0x</button>
            <button class="segmented-opt ${Math.abs(ttsSpeed - 1.16) < 0.05 ? 'active' : ''}" data-val="1.16">1.15x</button>
            <button class="segmented-opt ${Math.abs(ttsSpeed - 1.25) < 0.05 ? 'active' : ''}" data-val="1.25">1.25x</button>
            <button class="segmented-opt ${Math.abs(ttsSpeed - 1.35) < 0.05 ? 'active' : ''}" data-val="1.35">1.35x</button>
          </div>
        </div>
      </div>

      <div class="settings-group-heading">Custom Wake Engine (Optional)</div>
      <div class="settings-group glass-surface">
        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Porcupine AccessKey</div>
            <div class="settings-item-desc">${porcupineKey ? 'Custom Porcupine wake active' : 'Optional — uses local Sakhi STT wake by default'}</div>
          </div>
          <input type="password" class="settings-glass-input" id="set-porc-key-input" value="${escapeAttr(porcupineKey)}" placeholder="Picovoice AccessKey" aria-label="Porcupine AccessKey" />
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Keyword Model (.ppn)</div>
            <div class="settings-item-desc">Path or URL to "Hey Sakhi" keyword file</div>
          </div>
          <input type="text" class="settings-glass-input" id="set-porc-model-input" value="${escapeAttr(porcupineModelPath)}" placeholder="hey-sakhi_en.ppn" aria-label="Keyword model path" />
        </div>
      </div>
    `;
  }

  if (sec === 'appearance') {
    const notch = Boolean(islandSettings.notchAttached);
    const radius = Number(islandSettings.cornerRadius || 24);
    const gradColor = /^#[0-9a-f]{6}$/i.test(islandSettings.homeGradientColor || '') ? islandSettings.homeGradientColor : '#168b9d';
    const gradStrength = Number.isFinite(Number(islandSettings.homeGradientStrength)) ? Math.max(0, Math.min(100, Number(islandSettings.homeGradientStrength))) : 42;
    const chatGradColor = /^#[0-9a-f]{6}$/i.test(islandSettings.chatGradientColor || '') ? islandSettings.chatGradientColor : '#4f46e5';
    const chatGradStrength = Number.isFinite(Number(islandSettings.chatGradientStrength)) ? Math.max(0, Math.min(100, Number(islandSettings.chatGradientStrength))) : 52;
    const chatGradAnim = islandSettings.chatGradientAnimated ?? true;
    const swatches = [
      { label: 'Ocean', val: '#168b9d' },
      { label: 'Indigo', val: '#4f46e5' },
      { label: 'Emerald', val: '#16a34a' },
      { label: 'Rose', val: '#be3e52' },
      { label: 'Amber', val: '#b4692e' },
      { label: 'Black', val: '#000000' }
    ];
    const reduceMotion = Boolean(islandSettings.reduceMotion);
    const screenGlow = islandSettings.screenGlow ?? true;
    const glowIntensity = islandSettings.glowIntensity || 'normal';
    const vol = Math.round(state.volume ?? 72);
    const bright = Math.round(state.brightness ?? 86);

    const colorBadgeText = (hex) => {
      const m = swatches.find(s => s.val.toLowerCase() === String(hex || '').toLowerCase());
      if (m) return m.val === '#000000' ? 'Black · Off' : m.label;
      return String(hex || '').toUpperCase();
    };
    const isCustomHome = !swatches.some(s => s.val.toLowerCase() === gradColor.toLowerCase());
    const isCustomChat = !swatches.some(s => s.val.toLowerCase() === chatGradColor.toLowerCase());

    return `
      <div class="settings-group glass-surface">
        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Home Bottom-to-Top Gradient</div>
            <div class="settings-item-desc">Subtle bottom glow fading smoothly to pure black at top</div>
          </div>
          <div class="settings-color-cluster">
            <span class="settings-color-readout" id="set-home-grad-readout">
              <i class="color-readout-dot" style="background:${gradColor};"></i>
              <span>${colorBadgeText(gradColor)}</span>
            </span>
            <div class="settings-accent-row" id="set-home-grad-swatches">
              ${swatches.map(sw => `
                <button type="button" class="glass-sphere-swatch ${sw.val === '#000000' ? 'is-black-off' : ''} ${gradColor.toLowerCase() === sw.val ? 'active' : ''}" data-val="${sw.val}" style="--sw:${sw.val};" title="${sw.label}" aria-label="${sw.label} gradient"></button>
              `).join('')}
              <label class="custom-color-orb ${isCustomHome ? 'active' : ''}" id="set-home-custom-orb" title="Pick custom gradient color" style="--custom-sw:${gradColor};">
                <span class="custom-color-orb-core"></span>
                <input type="color" id="set-home-gradient-color" value="${gradColor}" aria-label="Custom gradient color" />
              </label>
            </div>
          </div>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Gradient Intensity</div>
            <div class="settings-item-desc">Adjust strength of the bottom-to-top fade</div>
          </div>
          <div class="settings-slider-wrap">
            <div class="white-liquid-slider" id="set-home-grad-slider" data-val="${gradStrength}" role="slider" aria-label="Gradient Intensity" aria-valuenow="${gradStrength}" tabindex="0">
              <div class="wl-fill" style="width:${gradStrength}%;"></div>
              <div class="wl-bead" style="left:${gradStrength}%;"></div>
            </div>
            <span class="settings-num-val" id="set-home-grad-val">${gradStrength}%</span>
          </div>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Chat Top Gradient</div>
            <div class="settings-item-desc">Animated top aurora glow inside Sakhi Chat</div>
          </div>
          <div class="settings-color-cluster">
            <span class="settings-color-readout" id="set-chat-grad-readout">
              <i class="color-readout-dot" style="background:${chatGradColor};"></i>
              <span>${colorBadgeText(chatGradColor)}</span>
            </span>
            <div class="settings-accent-row" id="set-chat-grad-swatches">
              ${swatches.map(sw => `
                <button type="button" class="glass-sphere-swatch ${sw.val === '#000000' ? 'is-black-off' : ''} ${chatGradColor.toLowerCase() === sw.val ? 'active' : ''}" data-val="${sw.val}" style="--sw:${sw.val};" title="${sw.label}" aria-label="${sw.label} chat gradient"></button>
              `).join('')}
              <label class="custom-color-orb ${isCustomChat ? 'active' : ''}" id="set-chat-custom-orb" title="Pick custom chat gradient color" style="--custom-sw:${chatGradColor};">
                <span class="custom-color-orb-core"></span>
                <input type="color" id="set-chat-gradient-color" value="${chatGradColor}" aria-label="Custom chat gradient color" />
              </label>
            </div>
          </div>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Chat Gradient Intensity &amp; Motion</div>
            <div class="settings-item-desc">Tune top gradient opacity &amp; smooth wave drift</div>
          </div>
          <div style="display:flex;align-items:center;gap:10px;">
            <div class="settings-slider-wrap">
              <div class="white-liquid-slider" id="set-chat-grad-slider" data-val="${chatGradStrength}" role="slider" aria-label="Chat Gradient Intensity" aria-valuenow="${chatGradStrength}" tabindex="0">
                <div class="wl-fill" style="width:${chatGradStrength}%;"></div>
                <div class="wl-bead" style="left:${chatGradStrength}%;"></div>
              </div>
              <span class="settings-num-val" id="set-chat-grad-val">${chatGradStrength}%</span>
            </div>
            <button class="toggle-switch ${chatGradAnim ? 'active' : ''}" id="set-chat-grad-anim-toggle" role="switch" aria-checked="${chatGradAnim}" aria-label="Animate chat top gradient">
              <span class="toggle-thumb"></span>
            </button>
          </div>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Island Placement</div>
            <div class="settings-item-desc">Attach flush to top notch or float cleanly as a rounded pill</div>
          </div>
          <div class="segmented-control" id="set-app-notch-pill">
            <div class="segmented-thumb"></div>
            <button class="segmented-opt ${notch ? 'active' : ''}" data-val="notch">Notch</button>
            <button class="segmented-opt ${!notch ? 'active' : ''}" data-val="floating">Floating</button>
          </div>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Corner Radius</div>
            <div class="settings-item-desc">Curvature applied to rounded &amp; compact island pills</div>
          </div>
          <div class="segmented-control" id="set-app-radius-pill">
            <div class="segmented-thumb"></div>
            <button class="segmented-opt ${radius === 18 ? 'active' : ''}" data-val="18">18</button>
            <button class="segmented-opt ${radius === 24 ? 'active' : ''}" data-val="24">24</button>
            <button class="segmented-opt ${radius === 30 ? 'active' : ''}" data-val="30">30</button>
          </div>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Screen-Read Edge Glow & Motion</div>
            <div class="settings-item-desc">4-edge display glow and spring animation preference</div>
          </div>
          <div class="settings-dual-segs">
            <button class="toggle-switch ${screenGlow ? 'active' : ''}" id="set-screenglow-toggle" role="switch" aria-checked="${screenGlow}" aria-label="Screen-read edge glow">
              <span class="toggle-thumb"></span>
            </button>
            <div class="segmented-control" id="set-glowint-pill">
              <div class="segmented-thumb"></div>
              <button class="segmented-opt ${glowIntensity === 'subtle' ? 'active' : ''}" data-val="subtle">Subtle</button>
              <button class="segmented-opt ${glowIntensity !== 'subtle' ? 'active' : ''}" data-val="normal">Normal</button>
            </div>
            <button class="toggle-switch ${reduceMotion ? 'active' : ''}" id="set-reducemotion-toggle" role="switch" aria-checked="${reduceMotion}" aria-label="Reduce motion">
              <span class="toggle-thumb"></span>
            </button>
          </div>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Master Volume</div>
            <div class="settings-item-desc">Apple white liquid-glass system output level</div>
          </div>
          <div class="settings-slider-wrap">
            <div class="white-liquid-slider" id="set-vol-slider" data-val="${vol}" role="slider" aria-label="Master Volume" aria-valuenow="${vol}" tabindex="0">
              <div class="wl-fill" style="width:${vol}%;"></div>
              <div class="wl-bead" style="left:${vol}%;"></div>
            </div>
            <span class="settings-num-val" id="settings-vol-val">${state.isMuted ? 'Muted' : `${vol}%`}</span>
          </div>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Display Brightness</div>
            <div class="settings-item-desc">Apple white liquid-glass screen backlight level</div>
          </div>
          <div class="settings-slider-wrap">
            <div class="white-liquid-slider" id="set-bright-slider" data-val="${bright}" role="slider" aria-label="Display Brightness" aria-valuenow="${bright}" tabindex="0">
              <div class="wl-fill" style="width:${bright}%;"></div>
              <div class="wl-bead" style="left:${bright}%;"></div>
            </div>
            <span class="settings-num-val" id="settings-bright-val">${bright}%</span>
          </div>
        </div>
      </div>
    `;
  }

  if (sec === 'privacy') {
    const hideCapture = islandSettings.hideFromCapture ?? true;
    const clipHistoryOn = islandSettings.clipHistoryOn ?? true;
    const hideFullscreen = islandSettings.hideInFullscreen ?? true;

    return `
      <div class="settings-group glass-surface">
        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Hide from Screenshots</div>
            <div class="settings-item-desc">Exclude Sakhi Island from screen captures and recordings</div>
          </div>
          <button class="toggle-switch ${hideCapture ? 'active' : ''}" id="set-hidecap-toggle" role="switch" aria-checked="${hideCapture}" aria-label="Hide from screenshots">
            <span class="toggle-thumb"></span>
          </button>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Clipboard History</div>
            <div class="settings-item-desc">Record copied snippets locally on your PC</div>
          </div>
          <button class="toggle-switch ${clipHistoryOn ? 'active' : ''}" id="set-clip-toggle" role="switch" aria-checked="${clipHistoryOn}" aria-label="Clipboard history">
            <span class="toggle-thumb"></span>
          </button>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Clear History</div>
            <div class="settings-item-desc">Remove all unpinned clipboard items immediately</div>
          </div>
          <button class="glass-btn settings-pill-btn" id="set-clear-clip-btn">Clear History</button>
        </div>

        <div class="settings-item">
          <div class="settings-item-text">
            <div class="settings-item-label">Hide When a Fullscreen App Is Active</div>
            <div class="settings-item-desc">Automatically conceal the island during games or video</div>
          </div>
          <button class="toggle-switch ${hideFullscreen ? 'active' : ''}" id="set-fullscreen-toggle" role="switch" aria-checked="${hideFullscreen}" aria-label="Hide when a fullscreen app is active">
            <span class="toggle-thumb"></span>
          </button>
        </div>
      </div>
    `;
  }

  // Performance & Diagnostics section (Section 1.4 & 1.5)
  const perfMode = Boolean(islandSettings.perfMode);
  const ramMB = state.systemStats?.sakhiRamMB ?? lastDiagResult?.memMB ?? 0;
  const cpuPct = lastDiagResult?.cpuPct ?? state.systemStats?.cpu ?? 0;
  const regCounts = window.__sakhiRegistry?.getCounts?.() || {};
  const subsystems = lastDiagResult?.subsystems || null;
  const recentErrors = Array.isArray(lastDiagResult?.recentErrors) ? lastDiagResult.recentErrors : [];

  return `
    <div class="settings-group glass-surface">
      <div class="settings-item">
        <div class="settings-item-text">
          <div class="settings-item-label">Performance Mode</div>
          <div class="settings-item-desc">Reduce canvas frame rate and disable blur layers</div>
        </div>
        <button class="toggle-switch ${perfMode ? 'active' : ''}" id="set-perf-toggle" role="switch" aria-checked="${perfMode}" aria-label="Performance mode">
          <span class="toggle-thumb"></span>
        </button>
      </div>

      <div class="settings-item">
        <div class="settings-item-text">
          <div class="settings-item-label">Sakhi Resource Usage</div>
          <div class="settings-item-desc" id="set-perf-usage">
            RAM ${ramMB} MB · CPU ${cpuPct}% · Timers ${regCounts.timers ?? 0} · rAFs ${regCounts.rafs ?? 0} · GL ${regCounts.glContexts ?? 0}
          </div>
        </div>
        <button class="action-primary-white settings-pill-btn" id="set-diag-btn">Run diagnostics</button>
      </div>

      ${subsystems ? `
        <div class="settings-item">
          <div class="settings-item-text" style="width:100%;">
            <div class="settings-item-label">Subsystem Status</div>
            <div class="settings-item-desc" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;">
              ${Object.entries(subsystems).map(([k, v]) => `
                <span style="padding:3px 9px;border-radius:999px;background:rgba(255,255,255,0.08);color:${v?.ok ? '#34C759' : '#FF453A'};font-size:11.5px;font-weight:600;">
                  ${k}: ${v?.ok ? 'OK' : 'Issue'}
                </span>
              `).join('')}
            </div>
          </div>
        </div>
      ` : ''}

      <div class="settings-item">
        <div class="settings-item-text" style="width:100%;">
          <div class="settings-item-label">Recent Errors (${recentErrors.length} / 50)</div>
          <div class="settings-item-desc" style="max-height:92px;overflow-y:auto;margin-top:4px;font-size:11.5px;">
            ${recentErrors.length
              ? recentErrors.slice(0, 10).map(e => `<div>[${e.subsystem}] ${String(e.message).replace(/</g, '&lt;')}</div>`).join('')
              : 'No logged errors in current session.'}
          </div>
        </div>
      </div>
    </div>
  `;
}

export function attachSettingsEvents({ state, islandSettings, chatState, saveIslandSettings, saveChatState, go, showToast, updateSegmentedThumbs, renderCurrentPage }) {
  const root = document.getElementById('settings-v7-root');
  if (!root) return;

  // Load real AI config, local models, Kokoro voices & autostart state when opening Settings
  fetch(`${resolveApiBase()}/api/speech/status`)
    .then(r => (r.ok ? r.json() : fetch(`${resolveApiBase()}/api/voices`).then(rv => (rv.ok ? rv.json() : null))))
    .then(data => {
      const list = Array.isArray(data?.tts?.voices) ? data.tts.voices
        : (Array.isArray(data?.voices) ? data.voices : (Array.isArray(data) ? data : null));
      if (list && list.length) {
        const kokoroOnly = list
          .map(v => typeof v === 'string' ? v : (v?.id || v?.name))
          .filter(v => typeof v === 'string' && VALID_KOKORO_VOICE_RE.test(v));
        if (kokoroOnly.length) {
          cachedVoices = kokoroOnly;
          if (islandSettings.ttsVoice && !VALID_KOKORO_VOICE_RE.test(islandSettings.ttsVoice)) {
            saveIslandSettings({ ttsVoice: kokoroOnly[0] || 'af_heart' });
            window.__sakhiSetTtsVoice?.(kokoroOnly[0] || 'af_heart');
          }
          if (activeSection === 'voice') refreshSection();
        }
      }
    })
    .catch(() => {});

  if (!cachedAiConfig && window.sakhi?.ai?.getConfig) {
    window.sakhi.ai.getConfig().then(cfg => {
      cachedAiConfig = cfg;
      if (activeSection === 'ai') refreshSection();
    }).catch(() => {});
  }
  if (!cachedLocalModels && !scanningLocalModels && window.sakhi?.ai?.detectLocal) {
    scanningLocalModels = true;
    window.sakhi.ai.detectLocal().then(res => {
      cachedLocalModels = res || { models: [] };
      scanningLocalModels = false;
      if (activeSection === 'ai') refreshSection();
    }).catch(() => { scanningLocalModels = false; });
  }
  if (window.sakhi?.sys?.getAutoStart) {
    window.sakhi.sys.getAutoStart().then(v => {
      cachedAutoStart = Boolean(v);
      const t = document.getElementById('set-autostart-toggle');
      if (t) t.classList.toggle('active', cachedAutoStart);
    }).catch(() => {});
  }

  const updateNavThumb = () => {
    const nav = document.getElementById('settings-sidebar-nav');
    const thumb = document.getElementById('settings-nav-thumb');
    const active = nav?.querySelector('.settings-nav-item.active');
    if (nav && thumb && active) {
      thumb.style.transform = `translate3d(0, ${active.offsetTop}px, 0)`;
      thumb.style.height = `${active.offsetHeight}px`;
    }
  };
  requestAnimationFrame(() => {
    updateNavThumb();
    updateSegmentedThumbs(root);
  });

  const refreshSection = () => {
    const body = document.getElementById('settings-section-body');
    const titleEl = root.querySelector('.settings-v7-title');
    const hdrEl = root.querySelector('.settings-v7-hdr-label');
    const meta = SECTIONS.find(s => s.id === activeSection) || SECTIONS[0];
    if (titleEl) titleEl.textContent = meta.label;
    if (hdrEl) hdrEl.textContent = meta.label;
    if (body) {
      body.innerHTML = renderSectionBody(activeSection, { state, islandSettings, chatState });
      body.animate(
        [{ opacity: 0, transform: 'translate3d(0, 8px, 0)' }, { opacity: 1, transform: 'translate3d(0, 0, 0)' }],
        { duration: 320, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      );
      bindSectionControls();
      requestAnimationFrame(() => updateSegmentedThumbs(body));
    }
  };

  // Sidebar switching
  root.querySelectorAll('.settings-nav-item').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const sec = btn.getAttribute('data-section');
      if (!sec || sec === activeSection) return;
      activeSection = sec;
      root.querySelectorAll('.settings-nav-item').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      updateNavThumb();
      refreshSection();
    });
  });

  document.getElementById('settings-back-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    go('home');
  });
  document.getElementById('settings-close-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    go('idle');
  });

  const wireSeg = (id, cb) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.querySelectorAll('.segmented-opt').forEach(opt => {
      opt.addEventListener('click', (e) => {
        e.stopPropagation();
        el.querySelectorAll('.segmented-opt').forEach(o => o.classList.remove('active'));
        opt.classList.add('active');
        updateSegmentedThumbs(el);
        cb(opt.getAttribute('data-val'));
      });
    });
  };

  const wireToggle = (id, getVal, onToggle) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const next = !getVal();
      el.classList.toggle('active', next);
      el.setAttribute('aria-checked', String(next));
      onToggle(next);
    });
  };

  const wireLiquidSlider = (id, onChange) => {
    const slider = document.getElementById(id);
    if (!slider) return;
    const fill = slider.querySelector('.wl-fill');
    const bead = slider.querySelector('.wl-bead');
    const applyPct = (clientX) => {
      const rect = slider.getBoundingClientRect();
      const pct = Math.max(0, Math.min(100, Math.round(((clientX - rect.left) / (rect.width || 1)) * 100)));
      slider.setAttribute('data-val', String(pct));
      slider.setAttribute('aria-valuenow', String(pct));
      if (fill) fill.style.width = `${pct}%`;
      if (bead) bead.style.left = `${pct}%`;
      onChange(pct);
    };
    let dragging = false;
    slider.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      dragging = true;
      try { slider.setPointerCapture(e.pointerId); } catch {}
      applyPct(e.clientX);
    });
    slider.addEventListener('pointermove', (e) => { if (dragging) applyPct(e.clientX); });
    const stop = () => { dragging = false; };
    slider.addEventListener('pointerup', stop);
    slider.addEventListener('pointercancel', stop);
  };

  function bindSectionControls() {
    // General
    wireSeg('set-master-pill', (val) => {
      state.sakhiMasterMode = val;
      window.sakhi?.mode?.set?.(val);
    });
    // Make sure Settings -> General controls mirror updates made in Appearance too
    wireSeg('set-notch-pill', (val) => {
      saveIslandSettings({ notchAttached: val === 'notch' });
    });
    wireSeg('set-radius-pill', (val) => saveIslandSettings({ cornerRadius: Number(val) }));
    wireToggle('set-autocollapse-toggle', () => Boolean(islandSettings.autoCollapse), (v) => saveIslandSettings({ autoCollapse: v }));
    wireToggle('set-autostart-toggle', () => cachedAutoStart, async (v) => {
      cachedAutoStart = await window.sakhi?.sys?.setAutoStart?.(v) ?? v;
    });
    wireToggle('set-orb-toggle', () => islandSettings.showOrb ?? true, (v) => saveIslandSettings({ showOrb: v }));

    // Sakhi AI
    wireSeg('set-ai-provider-pill', async (val) => {
      if (window.sakhi?.ai?.setConfig) {
        cachedAiConfig = await window.sakhi.ai.setConfig({ selectedProvider: val });
        lastTestResult = null;
        refreshSection();
      }
    });
    const saveAiBtn = document.getElementById('set-ai-save-btn');
    const testAiBtn = document.getElementById('set-ai-test-btn');
    const gatherAiPatch = () => {
      const sel = cachedAiConfig?.selectedProvider || 'anthropic';
      const model = document.getElementById('set-ai-model-input')?.value?.trim();
      const apiKey = document.getElementById('set-ai-key-input')?.value?.trim();
      const baseUrl = document.getElementById('set-ai-baseurl-input')?.value?.trim();
      return { provider: sel, model, ...(apiKey ? { apiKey } : {}), baseUrl, select: true };
    };
    if (saveAiBtn) {
      saveAiBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (window.sakhi?.ai?.setConfig) {
          cachedAiConfig = await window.sakhi.ai.setConfig(gatherAiPatch());
          showToast('Sakhi AI', 'Provider settings saved');
          refreshSection();
        }
      });
    }
    if (testAiBtn) {
      testAiBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        testAiBtn.textContent = 'Testing…';
        const patch = gatherAiPatch();
        if (window.sakhi?.ai?.setConfig) {
          cachedAiConfig = await window.sakhi.ai.setConfig(patch);
        }
        if (window.sakhi?.ai?.testConnection) {
          lastTestResult = await window.sakhi.ai.testConnection(patch);
        }
        refreshSection();
      });
    }
    document.getElementById('set-ai-detect-btn')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!window.sakhi?.ai?.detectLocal || scanningLocalModels) return;
      scanningLocalModels = true;
      refreshSection();
      try {
        cachedLocalModels = await window.sakhi.ai.detectLocal();
        const cnt = cachedLocalModels?.models?.length || 0;
        showToast('Local Models', cnt ? `Found ${cnt} local model(s)` : 'No local models detected on device');
      } catch {}
      scanningLocalModels = false;
      refreshSection();
    });
    document.querySelectorAll('.settings-local-chip[data-local-idx]').forEach(chip => {
      chip.addEventListener('click', async (e) => {
        e.stopPropagation();
        const idx = Number(chip.getAttribute('data-local-idx'));
        const item = cachedLocalModels?.models?.[idx];
        if (!item) return;
        const patch = {
          provider: item.provider || 'ollama',
          model: item.name,
          baseUrl: item.baseUrl,
          select: true
        };
        if (window.sakhi?.ai?.setConfig) {
          cachedAiConfig = await window.sakhi.ai.setConfig(patch);
        }
        showToast('Local Model Selected', `${item.name} (${item.engine})`);
        refreshSection();
      });
    });
    document.getElementById('set-reset-consent-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const next = !chatState.consentGiven;
      saveChatState({ consentGiven: next });
      refreshSection();
    });
    wireToggle('set-detach-toggle', () => Boolean(islandSettings.detachChat), (v) => saveIslandSettings({ detachChat: v }));
    wireToggle('set-copypopup-toggle', () => islandSettings.copyAskPopup ?? true, (v) => saveIslandSettings({ copyAskPopup: v }));

    // Voice
    wireToggle('set-wake-toggle', () => islandSettings.heySakhi ?? true, (v) => {
      saveIslandSettings({ heySakhi: v });
      window.__sakhiSetWakeEnabled?.(v);
    });
    document.getElementById('set-porc-key-input')?.addEventListener('change', (e) => {
      saveIslandSettings({ porcupineKey: e.target.value.trim() });
    });
    document.getElementById('set-porc-model-input')?.addEventListener('change', (e) => {
      saveIslandSettings({ porcupineModelPath: e.target.value.trim() });
    });
    wireSeg('set-stt-engine-pill', (val) => {
      saveIslandSettings({ sttEngine: val });
      window.__sakhiConfigureVoice?.({ engine: val });
      refreshSection();
    });
    document.getElementById('set-stt-url-input')?.addEventListener('change', (e) => {
      const url = e.target.value.trim();
      saveIslandSettings({ whisperEndpoint: url });
      window.__sakhiConfigureVoice?.({ whisperEndpoint: url });
    });
    wireSeg('set-stt-lang-pill', (val) => {
      saveIslandSettings({ sttLanguage: val });
      window.__sakhiConfigureVoice?.({ language: val });
    });
    wireLiquidSlider('set-sens-slider', (v) => {
      const lbl = document.getElementById('set-sens-val');
      if (lbl) lbl.textContent = `${v}%`;
      saveIslandSettings({ sensitivity: v });
      window.__sakhiSetWakeSensitivity?.(v);
      window.sakhi?.wake?.setSensitivity?.(v);
    });
    wireToggle('set-speak-toggle', () => islandSettings.speakReplies !== false, (v) => saveIslandSettings({ speakReplies: v }));
    document.getElementById('set-voice-cycle-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const allVoices = Array.from(new Set(cachedVoices && cachedVoices.length ? cachedVoices : DEFAULT_KOKORO_VOICES)).filter(v => VALID_KOKORO_VOICE_RE.test(v));
      if (!allVoices.length) return;
      const cur = sanitizeKokoroVoice(islandSettings.ttsVoice, allVoices);
      const idx = allVoices.indexOf(cur);
      const next = allVoices[(idx < 0 ? 0 : idx + 1) % allVoices.length];
      saveIslandSettings({ ttsVoice: next });
      window.__sakhiSetTtsVoice?.(next);
      if (islandSettings.speakReplies !== false) {
        window.__sakhiPreviewTtsVoice?.(`Voice set to ${next.replace(/^[a-z]{2}_/i, '')}.`);
      }
      showToast('Voice', `Selected ${formatKokoroVoiceLabel(next)}`);
      refreshSection();
    });
    wireSeg('set-tts-speed-pill', (val) => {
      const spd = Number(val) || 1.16;
      saveIslandSettings({ ttsSpeed: spd });
      window.__sakhiSetTtsSpeed?.(spd);
      if (islandSettings.speakReplies !== false) {
        window.__sakhiPreviewTtsVoice?.('Speed updated.');
      }
    });

    // Appearance
    const presetLabelMap = {
      '#168b9d': 'Ocean',
      '#4f46e5': 'Indigo',
      '#16a34a': 'Emerald',
      '#be3e52': 'Rose',
      '#b4692e': 'Amber',
      '#000000': 'Black · Off'
    };
    const updateColorReadout = (readoutId, hex) => {
      const el = document.getElementById(readoutId);
      if (!el) return;
      const dot = el.querySelector('.color-readout-dot');
      const txt = el.querySelector('span');
      if (dot) dot.style.background = hex;
      if (txt) txt.textContent = presetLabelMap[String(hex).toLowerCase()] || String(hex).toUpperCase();
    };
    document.querySelectorAll('#set-home-grad-swatches .glass-sphere-swatch').forEach(sw => {
      sw.addEventListener('click', (e) => {
        e.stopPropagation();
        const val = sw.getAttribute('data-val');
        if (!val) return;
        document.querySelectorAll('#set-home-grad-swatches .glass-sphere-swatch').forEach(b => b.classList.remove('active'));
        sw.classList.add('active');
        const orb = document.getElementById('set-home-custom-orb');
        orb?.classList.remove('active');
        orb?.style.setProperty('--custom-sw', val);
        const picker = document.getElementById('set-home-gradient-color');
        if (picker) picker.value = val;
        updateColorReadout('set-home-grad-readout', val);
        saveIslandSettings({ homeGradientColor: val });
      });
    });
    document.getElementById('set-home-gradient-color')?.addEventListener('input', (e) => {
      const val = e.target.value;
      document.querySelectorAll('#set-home-grad-swatches .glass-sphere-swatch').forEach(b => b.classList.remove('active'));
      const orb = document.getElementById('set-home-custom-orb');
      orb?.classList.add('active');
      orb?.style.setProperty('--custom-sw', val);
      updateColorReadout('set-home-grad-readout', val);
      saveIslandSettings({ homeGradientColor: val });
    });
    wireLiquidSlider('set-home-grad-slider', (v) => {
      const lbl = document.getElementById('set-home-grad-val');
      if (lbl) lbl.textContent = `${v}%`;
      saveIslandSettings({ homeGradientStrength: v });
    });
    document.querySelectorAll('#set-chat-grad-swatches .glass-sphere-swatch').forEach(sw => {
      sw.addEventListener('click', (e) => {
        e.stopPropagation();
        const val = sw.getAttribute('data-val');
        if (!val) return;
        document.querySelectorAll('#set-chat-grad-swatches .glass-sphere-swatch').forEach(b => b.classList.remove('active'));
        sw.classList.add('active');
        const orb = document.getElementById('set-chat-custom-orb');
        orb?.classList.remove('active');
        orb?.style.setProperty('--custom-sw', val);
        const picker = document.getElementById('set-chat-gradient-color');
        if (picker) picker.value = val;
        updateColorReadout('set-chat-grad-readout', val);
        saveIslandSettings({ chatGradientColor: val });
      });
    });
    document.getElementById('set-chat-gradient-color')?.addEventListener('input', (e) => {
      const val = e.target.value;
      document.querySelectorAll('#set-chat-grad-swatches .glass-sphere-swatch').forEach(b => b.classList.remove('active'));
      const orb = document.getElementById('set-chat-custom-orb');
      orb?.classList.add('active');
      orb?.style.setProperty('--custom-sw', val);
      updateColorReadout('set-chat-grad-readout', val);
      saveIslandSettings({ chatGradientColor: val });
    });
    wireLiquidSlider('set-chat-grad-slider', (v) => {
      const lbl = document.getElementById('set-chat-grad-val');
      if (lbl) lbl.textContent = `${v}%`;
      saveIslandSettings({ chatGradientStrength: v });
    });
    wireToggle('set-chat-grad-anim-toggle', () => islandSettings.chatGradientAnimated ?? true, (v) => {
      saveIslandSettings({ chatGradientAnimated: v });
    });
    wireSeg('set-app-notch-pill', (val) => {
      saveIslandSettings({ notchAttached: val === 'notch' });
    });
    wireSeg('set-app-radius-pill', (val) => {
      saveIslandSettings({ cornerRadius: Number(val) });
    });
    wireToggle('set-screenglow-toggle', () => islandSettings.screenGlow ?? true, (v) => saveIslandSettings({ screenGlow: v }));
    wireSeg('set-glowint-pill', (val) => saveIslandSettings({ glowIntensity: val }));
    wireToggle('set-reducemotion-toggle', () => Boolean(islandSettings.reduceMotion), (v) => {
      saveIslandSettings({ reduceMotion: v });
      document.documentElement.setAttribute('data-reduce-motion', v ? 'true' : 'false');
    });

    wireLiquidSlider('set-vol-slider', (v) => {
      state.volume = v;
      state.isMuted = v === 0;
      const lbl = document.getElementById('settings-vol-val');
      if (lbl) lbl.textContent = v === 0 ? 'Muted' : `${v}%`;
      setUserVolume(v, v === 0);
    });
    wireLiquidSlider('set-bright-slider', (v) => {
      state.brightness = v;
      const lbl = document.getElementById('settings-bright-val');
      if (lbl) lbl.textContent = `${v}%`;
      setUserBrightness(v);
    });

    // Privacy
    wireToggle('set-hidecap-toggle', () => islandSettings.hideFromCapture ?? true, (v) => {
      saveIslandSettings({ hideFromCapture: v });
      window.sakhi?.win?.setContentProtection?.(v);
    });
    wireToggle('set-clip-toggle', () => islandSettings.clipHistoryOn ?? true, (v) => {
      saveIslandSettings({ clipHistoryOn: v });
      window.sakhi?.clipboard?.setPaused?.(!v);
    });
    document.getElementById('set-clear-clip-btn')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      await window.sakhi?.clipboard?.clear?.();
      showToast('Clipboard', 'Unpinned clipboard history cleared');
    });
    wireToggle('set-fullscreen-toggle', () => islandSettings.hideInFullscreen ?? true, (v) => {
      saveIslandSettings({ hideInFullscreen: v });
      window.sakhi?.app?.setHiddenInFullscreen?.(v);
    });

    // Performance
    wireToggle('set-perf-toggle', () => Boolean(islandSettings.perfMode), (v) => {
      saveIslandSettings({ perfMode: v });
      document.documentElement.setAttribute('data-perf-mode', v ? 'true' : 'false');
    });
    document.getElementById('set-diag-btn')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (window.sakhi?.sys?.diagnostics) {
        lastDiagResult = await window.sakhi.sys.diagnostics();
        refreshSection();
      }
    });
  }

  bindSectionControls();
}

function escapeHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escapeAttr(s) {
  return String(s || '').replace(/"/g, '&quot;');
}
