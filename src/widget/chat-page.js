// src/widget/chat-page.js — Real AI Mini Chat (420 x auto 200-480, r32) (Prompt v8 Section 9)
import { icon } from '../shared/icons.js';
import { FractalGlassRenderer } from '../shared/fractal-glass.js';
import { attachRubberBand } from '../shared/motion.js';
import { setSettingsSection } from './settings-page.js';

let activeFractalRenderer = null;
export function destroyChatFractalGlass() {
  if (activeFractalRenderer) {
    activeFractalRenderer.destroy();
    activeFractalRenderer = null;
  }
}

export function appendChatExchange({ userText = '', assistantText = '' } = {}) {
  const u = String(userText || '').trim();
  const a = String(assistantText || '').trim();
  if (u) messages.push({ role: 'user', text: u, usedScreen: false });
  if (a) messages.push({ role: 'assistant', text: a, streaming: false });
}

const CHAT_POS_KEY = 'sakhi_island_chat_pos';

function loadChatState() {
  try {
    const raw = localStorage.getItem(CHAT_POS_KEY);
    if (raw) return JSON.parse(raw);
  } catch {}
  return {
    x: 0,
    y: 0,
    docked: true,
    pinned: false,
    consentGiven: false,
    attachScreen: false
  };
}

export const chatState = loadChatState();

export function saveChatState(patch = {}) {
  Object.assign(chatState, patch);
  try {
    localStorage.setItem(CHAT_POS_KEY, JSON.stringify(chatState));
  } catch {}
}

let messages = [];
let activeStream = null;
let currentPhase = 'idle'; // 'idle' | 'reading' | 'thinking' | 'responding'
let pendingTextAfterConnect = '';
let aiConfigSnapshot = null;
let userScrolledUp = false;
let modelMenuOpen = false;
let selectedChatModel = null; // null = default/auto; set only when user selects via header model button

export function renderSakhiChat({ bgPreset = 'sunset' } = {}) {
  const isDocked = Boolean(chatState.docked);
  const attachScreen = Boolean(chatState.attachScreen);
  const isGenerating = currentPhase === 'reading' || currentPhase === 'thinking' || currentPhase === 'responding';
  const showConnectCard = aiConfigSnapshot && !aiConfigSnapshot.hasAnyProvider && messages.length === 0;
  const preset = bgPreset || 'sunset';
  const hasVisibleAssistantText = messages.some((m, i) => i === messages.length - 1 && m.role === 'assistant' && m.streaming && Boolean(m.text));

  return `
    <div class="sakhi-chat-panel ${isDocked ? 'is-docked' : 'is-detached'} preset-${preset}"
         id="sakhi-chat-panel"
         data-hit="true"
         role="dialog"
         aria-label="Sakhi Chat">
      <div class="chat-top-aura" aria-hidden="true">
        <div class="chat-top-aura-glow"></div>
      </div>
      <div class="chat-fractal-fallback preset-${preset}" aria-hidden="true"></div>
      <canvas class="chat-fractal-canvas" id="chat-fractal-canvas" width="120" height="136" aria-hidden="true"></canvas>
      <div class="chat-fractal-scrim" aria-hidden="true"></div>

      <!-- Header (44px) -->
      <div class="chat-hdr" id="chat-drag-handle">
        <div class="chat-hdr-left">
          <button class="glass-btn chat-hdr-btn" id="chat-dock-toggle-btn" title="${isDocked ? 'Undock' : 'Dock to Island'}" aria-label="${isDocked ? 'Undock' : 'Dock'}">
            ${isDocked ? icon('arrow-up-to-line', { size: 15 }) : icon('pin', { size: 15 })}
          </button>
        </div>

        <div class="chat-hdr-center" style="position:relative;display:flex;align-items:center;gap:4px;">
          <div class="chat-hdr-title" data-vt="mascot">
            <span class="chat-hdr-clover">${icon('sakhi', { size: 18, color: '#ffffff', fill: 'currentColor' })}</span>
            <span>Sakhi</span>
          </div>
          <button type="button"
                  class="chat-model-trigger-btn ${modelMenuOpen ? 'open' : ''}"
                  id="chat-model-toggle-btn"
                  title="${selectedChatModel ? `Model: ${escapeAttr(selectedChatModel.model)}` : 'Select chat model'}"
                  aria-label="Select chat model"
                  aria-expanded="${modelMenuOpen}">
            ${icon('chevron-down', { size: 12 })}
          </button>
          ${modelMenuOpen ? renderChatModelPopover() : ''}
        </div>

        <div class="chat-hdr-right">
          <button class="glass-btn chat-hdr-btn" id="chat-minimize-btn" title="Minimize" aria-label="Minimize">
            ${icon('minus', { size: 15 })}
          </button>
          <button class="glass-btn chat-hdr-btn" id="chat-close-btn" title="Close" aria-label="Close">
            ${icon('x', { size: 15 })}
          </button>
        </div>
      </div>

      <!-- Thread (padding 16, invisible scrollbar, zero mask backdrop-root trap) -->
      <div class="chat-thread-container scroll-clean" id="chat-thread">
        ${showConnectCard ? renderConnectCard() : (messages.length === 0 ? renderGreeting() : messages.map((m, idx) => renderMessage(m, idx)).join(''))}
        ${(isGenerating && !hasVisibleAssistantText) ? renderThinkingPill(currentPhase) : ''}
      </div>

      <button class="glass-btn chat-jump-btn ${userScrolledUp ? 'visible' : ''}" id="chat-jump-btn" aria-label="Jump to latest">
        Jump to latest
      </button>

      <!-- Ask Bar (48px glass pill, no outline) -->
      <div class="chat-ask-container">
        <div class="chat-ask-pill glass-surface" id="chat-ask-pill">
          <button class="glass-btn chat-eye-btn ${attachScreen ? 'active' : ''}"
                  id="chip-screen-toggle"
                  title="Include my screen"
                  aria-label="Include my screen"
                  aria-pressed="${attachScreen}">
            ${icon('eye', { size: 16 })}
          </button>
          <input type="text"
                 class="chat-ask-input"
                 id="chat-ask-input"
                 placeholder="Ask Sakhi anything…"
                 autocomplete="off" />
          <button class="glass-btn chat-mic-btn" id="chat-mic-btn" title="Voice input" aria-label="Voice input">
            ${icon('mic', { size: 15 })}
          </button>
          <button class="action-primary-white chat-send-btn ${isGenerating ? 'is-stop' : ''}"
                  id="chat-send-btn"
                  aria-label="${isGenerating ? 'Stop generating' : 'Send message'}">
            ${isGenerating ? icon('square', { size: 13 }) : icon('arrow-up', { size: 16 })}
          </button>
        </div>
      </div>
    </div>
  `;
}

function renderGreeting() {
  return `
    <div class="chat-greeting-wrap">
      <div class="msg-row assistant">
        <div class="msg-assistant-head">
          <span class="msg-avatar">${icon('sakhi', { size: 16, color: '#ffffff', fill: 'currentColor' })}</span>
        </div>
        <div class="msg-text-assistant">Hi — I'm Sakhi. Ask me anything, or toggle the eye button to share your screen.</div>
      </div>
      <div class="chat-suggestion-chips">
        <button class="glass-btn chat-chip-btn prompt-suggestion" data-prompt="Explain this">Explain this</button>
        <button class="glass-btn chat-chip-btn prompt-suggestion" data-prompt="Summarize">Summarize</button>
        <button class="glass-btn chat-chip-btn prompt-suggestion" data-prompt="Fix this error">Fix this error</button>
      </div>
    </div>
  `;
}

function renderConnectCard() {
  return `
    <div class="chat-connect-card glass-surface" id="chat-connect-card">
      <div class="connect-title">Connect an AI to start Sakhi</div>
      <div class="connect-providers" id="connect-provider-chips">
        <button class="glass-btn connect-chip active" data-prov="anthropic">Claude</button>
        <button class="glass-btn connect-chip" data-prov="openai">OpenAI</button>
        <button class="glass-btn connect-chip" data-prov="gemini">Gemini</button>
        <button class="glass-btn connect-chip" data-prov="ollama">Ollama</button>
      </div>
      <input type="password" class="connect-key-input" id="connect-key-input" placeholder="Paste API key…" aria-label="API Key" />
      <div class="connect-status" id="connect-status"></div>
      <div class="connect-actions">
        <button class="action-primary-white connect-save-btn" id="connect-test-save-btn">Test &amp; save</button>
      </div>
    </div>
  `;
}

function renderChatModelPopover() {
  const providers = aiConfigSnapshot?.providers || {};
  const opts = [];
  for (const [provId, pInfo] of Object.entries(providers)) {
    if (!pInfo?.hasKey && provId !== 'ollama') continue;
    const list = Array.isArray(pInfo.models) && pInfo.models.length ? pInfo.models : [pInfo.model].filter(Boolean);
    for (const m of list.slice(0, 5)) {
      opts.push({ provider: provId, label: pInfo.label || provId, model: m });
    }
  }
  return `
    <div class="chat-model-popover glass-surface" id="chat-model-popover" role="menu" aria-label="Chat AI Model">
      <button type="button" class="chat-model-opt ${!selectedChatModel ? 'active' : ''}" data-prov="" data-model="">
        <span>Auto (Default)</span>
        ${!selectedChatModel ? icon('check', { size: 12 }) : ''}
      </button>
      ${opts.map(o => {
        const active = selectedChatModel && selectedChatModel.provider === o.provider && selectedChatModel.model === o.model;
        return `
          <button type="button" class="chat-model-opt ${active ? 'active' : ''}" data-prov="${escapeAttr(o.provider)}" data-model="${escapeAttr(o.model)}">
            <span>${escapeHtml(o.label)} · ${escapeHtml(o.model)}</span>
            ${active ? icon('check', { size: 12 }) : ''}
          </button>
        `;
      }).join('')}
      ${opts.length === 0 ? `<div class="chat-model-empty">Using configured provider default</div>` : ''}
    </div>
  `;
}

function normalizeThinkingStage(phase) {
  if (phase === 'reading') return 'reading';
  if (phase === 'analyzing' || phase === 'searching') return 'analyzing';
  if (phase === 'debugging' || phase === 'executing') return 'debugging';
  return 'thinking';
}

function renderThinkingPill(phase) {
  const stage = normalizeThinkingStage(phase);
  const labels = {
    thinking: 'Thinking',
    reading: 'Reading Docs',
    analyzing: 'Analysing',
    debugging: 'Debugging'
  };
  const label = labels[stage] || 'Thinking';

  let matrixHtml = '';
  if (stage === 'reading') {
    const dimCells = Array.from({ length: 25 }, (_, i) => `<i class="mx-cell" style="--i:${i};"></i>`).join('');
    matrixHtml = `
      <span class="think-matrix-box is-reading" aria-hidden="true">
        <span class="mx-grid">${dimCells}</span>
        <svg class="mx-tri-svg" viewBox="0 0 24 24" fill="none">
          <polygon class="mx-tri-line" points="14,4 5,15 17,19" stroke="#ff3b30" stroke-width="1.6" stroke-linejoin="round" />
          <circle class="mx-tri-node n1" cx="14" cy="4" r="2.1" fill="#ff5449" />
          <circle class="mx-tri-node n2" cx="5" cy="15" r="2.1" fill="#ff5449" />
          <circle class="mx-tri-node n3" cx="17" cy="19" r="2.1" fill="#ff5449" />
        </svg>
      </span>
    `;
  } else {
    // 5x5 LED pixel indices with phase-specific geometric masks
    // Thinking (green outer ring + center pulse), Analysing (ice-blue perimeter ring), Debugging (full cascading wave)
    const ringOrder = new Map([
      [1, 0], [2, 1], [3, 2],
      [9, 3], [14, 4], [19, 5],
      [23, 6], [22, 7], [21, 8],
      [15, 9], [10, 10], [5, 11],
      [6, 1.5], [8, 4.5], [18, 7.5], [16, 10.5]
    ]);
    const thinkActive = new Set([1, 2, 3, 5, 6, 8, 9, 10, 14, 15, 16, 18, 19, 21, 22, 23]);
    const analyzeActive = new Set([1, 2, 3, 5, 9, 10, 14, 15, 19, 21, 22, 23]);
    const cells = Array.from({ length: 25 }, (_, i) => {
      const r = Math.floor(i / 5);
      const c = i % 5;
      if (stage === 'thinking') {
        const on = thinkActive.has(i);
        const seq = ringOrder.get(i) ?? (r + c);
        return `<i class="mx-cell ${on ? 'is-on' : 'is-dim'}" style="--d:${(seq * 0.08).toFixed(2)}s;"></i>`;
      }
      if (stage === 'analyzing') {
        const on = analyzeActive.has(i);
        const seq = ringOrder.get(i) ?? 0;
        return `<i class="mx-cell ${on ? 'is-on' : 'is-dim'}" style="--d:${(seq * 0.085).toFixed(2)}s;"></i>`;
      }
      // debugging: crisp 5x5 cascading LED wave (offset diagonal skew)
      const waveDelay = (r * 0.09 + c * 0.11).toFixed(2);
      return `<i class="mx-cell is-on" style="--d:${waveDelay}s;"></i>`;
    }).join('');
    matrixHtml = `<span class="think-matrix-box is-${stage}" aria-hidden="true"><span class="mx-grid">${cells}</span></span>`;
  }

  return `
    <div class="chat-thinking-pill glass-surface is-${stage}" id="chat-thinking-pill" data-stage="${stage}">
      ${matrixHtml}
      <span class="shimmer-text think-stage-label">${label}</span>
    </div>
  `;
}

function renderMessage(msg, idx) {
  if (msg.role === 'user') {
    return `
      <div class="msg-row user" data-msg-idx="${idx}">
        ${msg.usedScreen ? `
          <div class="screen-used-chip">
            ${icon('eye', { size: 11 })}
            <span>Using your screen</span>
            <button class="chip-remove-btn" data-remove-screen="${idx}" aria-label="Remove screen attachment">${icon('x', { size: 10 })}</button>
          </div>
        ` : ''}
        <div class="msg-bubble-user">${escapeHtml(msg.text)}</div>
      </div>
    `;
  }

  if (msg.error) {
    return `
      <div class="msg-row assistant" data-msg-idx="${idx}">
        <div class="msg-assistant-head">
          <span class="msg-avatar">${icon('sakhi', { size: 16, color: '#ffffff', fill: 'currentColor' })}</span>
        </div>
        <div class="chat-error-card glass-surface">
          <div class="chat-error-msg">${icon('alert-circle', { size: 14, color: '#FF453A' })} <span>${escapeHtml(msg.error.message)}</span></div>
          <div class="chat-error-actions">
            <button class="glass-btn chat-err-btn" data-retry-idx="${idx}">Retry</button>
            <button class="glass-btn chat-err-btn" data-open-settings="ai">Open settings</button>
          </div>
        </div>
      </div>
    `;
  }

  const isStreaming = Boolean(msg.streaming);
  // Suppress empty assistant placeholder with just "|" while waiting for first token
  if (isStreaming && !String(msg.text || '').trim()) {
    return '';
  }
  const showAvatar = idx === 0 || messages[idx - 1]?.role !== 'assistant';

  return `
    <div class="msg-row assistant ${isStreaming ? 'is-streaming' : ''}" data-msg-idx="${idx}">
      ${showAvatar ? `<div class="msg-assistant-head"><span class="msg-avatar">${icon('sakhi', { size: 16, color: '#ffffff', fill: 'currentColor' })}</span></div>` : ''}
      <div class="msg-text-assistant">${formatMarkdown(msg.text)}${isStreaming ? '<span class="stream-caret"></span>' : ''}</div>
      ${!isStreaming && msg.text ? `
        <div class="msg-actions-row">
          <button class="msg-action-btn copy-msg" data-text="${escapeAttr(msg.text)}">${icon('copy', { size: 11 })} Copy</button>
          <button class="msg-action-btn speak-msg" data-text="${escapeAttr(msg.text)}">${icon('volume-2', { size: 11 })} Speak</button>
          <button class="msg-action-btn retry-msg" data-retry-idx="${idx}">${icon('refresh-cw', { size: 11 })} Retry</button>
        </div>
      ` : ''}
    </div>
  `;
}

export function attachSakhiChatEvents(containerEl, { onClose, onMinimize, onOpenSettings, onOpenVoice, bgPreset = 'sunset', lite = false, reveal = false } = {}) {
  const panel = containerEl.querySelector('#sakhi-chat-panel');
  const header = containerEl.querySelector('#chat-drag-handle');
  const inputEl = containerEl.querySelector('#chat-ask-input');
  const threadEl = containerEl.querySelector('#chat-thread');

  if (!panel || !header) return;

  destroyChatFractalGlass();
  const canvasEl = panel.querySelector('#chat-fractal-canvas');
  const isDarkTheme = document.documentElement.getAttribute('data-glass-theme') === 'dark';
  const isPerf = isDarkTheme || lite || document.documentElement.getAttribute('data-perf-mode') === 'true' || document.documentElement.getAttribute('data-reduce-motion') === 'true';
  if (canvasEl && !isPerf && bgPreset !== 'solid') {
    activeFractalRenderer = new FractalGlassRenderer(canvasEl, {
      preset: bgPreset || 'sunset',
      lite: false,
      reveal: Boolean(reveal)
    });
    canvasEl.style.display = 'block';
    activeFractalRenderer.start();
  } else if (canvasEl) {
    canvasEl.style.display = 'none';
  }

  if (threadEl) {
    attachRubberBand(threadEl);
    threadEl.addEventListener('scroll', () => {
      const nearBottom = threadEl.scrollHeight - threadEl.scrollTop - threadEl.clientHeight < 28;
      userScrolledUp = !nearBottom;
      const jumpBtn = containerEl.querySelector('#chat-jump-btn');
      if (jumpBtn) jumpBtn.classList.toggle('visible', userScrolledUp);
    });
  }

  containerEl.querySelector('#chat-jump-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    userScrolledUp = false;
    if (threadEl) threadEl.scrollTop = threadEl.scrollHeight;
    e.currentTarget.classList.remove('visible');
  });

  // Fetch AI provider status
  if (window.sakhi?.ai?.getConfig) {
    window.sakhi.ai.getConfig().then(cfg => {
      aiConfigSnapshot = cfg;
      if (!cfg?.hasAnyProvider && messages.length === 0) {
        updateThreadDOM();
      }
    }).catch(() => {});
  }

  // Header Model Selector Button beside Sakhi (hidden label by default; opens glass model menu on click)
  const syncModelHeaderDOM = () => {
    const hdrCenter = panel.querySelector('.chat-hdr-center');
    if (!hdrCenter) return;
    const oldPop = hdrCenter.querySelector('#chat-model-popover');
    if (oldPop) oldPop.remove();
    const btn = hdrCenter.querySelector('#chat-model-toggle-btn');
    if (btn) {
      btn.classList.toggle('open', modelMenuOpen);
      btn.setAttribute('aria-expanded', String(modelMenuOpen));
      btn.title = selectedChatModel ? `Model: ${selectedChatModel.model}` : 'Select chat model';
    }
    if (modelMenuOpen) {
      hdrCenter.insertAdjacentHTML('beforeend', renderChatModelPopover());
      hdrCenter.querySelectorAll('.chat-model-opt').forEach(opt => {
        opt.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const prov = opt.getAttribute('data-prov') || '';
          const mod = opt.getAttribute('data-model') || '';
          selectedChatModel = (prov && mod) ? { provider: prov, model: mod } : null;
          modelMenuOpen = false;
          syncModelHeaderDOM();
        });
      });
    }
  };
  panel.querySelector('#chat-model-toggle-btn')?.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!aiConfigSnapshot && window.sakhi?.ai?.getConfig) {
      aiConfigSnapshot = await window.sakhi.ai.getConfig().catch(() => null);
    }
    modelMenuOpen = !modelMenuOpen;
    syncModelHeaderDOM();
  });
  panel.addEventListener('click', (e) => {
    if (modelMenuOpen && !e.target.closest('.chat-hdr-center')) {
      modelMenuOpen = false;
      syncModelHeaderDOM();
    }
  });

  // Auto-height ResizeObserver (660 wide landscape, 230-310 tall)
  const syncHeight = () => {
    if (!panel.isConnected || !chatState.docked) return;
    const shell = document.getElementById('island-shell');
    if (shell?.dataset.morphing === '1') return;
    panel.style.height = '100%';
    const threadH = threadEl ? threadEl.scrollHeight : 96;
    const targetH = Math.max(230, Math.min(310, 44 + 60 + threadH));
    if (shell && Math.abs(shell.offsetHeight - targetH) > 8) {
      shell.style.height = `${targetH}px`;
      shell.style.setProperty('--H', `${targetH}px`);
      window.sakhi?.win?.resize?.(660, targetH);
      window.__sakhiPlaceIsland?.();
    }
  };
  if (typeof ResizeObserver !== 'undefined' && threadEl) {
    const ro = new ResizeObserver(syncHeight);
    ro.observe(threadEl);
  }
  requestAnimationFrame(syncHeight);

  // Header controls
  containerEl.querySelector('#chat-dock-toggle-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    saveChatState({ docked: !chatState.docked });
    panel.classList.toggle('is-docked', chatState.docked);
    panel.classList.toggle('is-detached', !chatState.docked);
  });

  containerEl.querySelector('#chat-minimize-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (onMinimize) onMinimize();
  });

  containerEl.querySelector('#chat-close-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (onClose) onClose();
  });

  containerEl.querySelector('#chat-mic-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (onOpenVoice) onOpenVoice();
  });

  // Eye screen toggle (off by default)
  const eyeBtn = containerEl.querySelector('#chip-screen-toggle');
  if (eyeBtn) {
    eyeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      chatState.attachScreen = !chatState.attachScreen;
      saveChatState({ attachScreen: chatState.attachScreen });
      eyeBtn.classList.toggle('active', chatState.attachScreen);
      eyeBtn.setAttribute('aria-pressed', String(chatState.attachScreen));
    });
  }

  function updateSendButtonState(generating) {
    const btn = containerEl.querySelector('#chat-send-btn');
    if (!btn) return;
    btn.classList.toggle('is-stop', generating);
    btn.setAttribute('aria-label', generating ? 'Stop generating' : 'Send message');
    btn.innerHTML = generating ? icon('square', { size: 13 }) : icon('arrow-up', { size: 16 });
  }

  function updateThreadDOM() {
    if (!threadEl) return;
    const isGenerating = currentPhase === 'reading' || currentPhase === 'thinking' || currentPhase === 'responding';
    const hasVisibleAssistantText = messages.some((m, i) => i === messages.length - 1 && m.role === 'assistant' && m.streaming && Boolean(String(m.text || '').trim()));
    const showConnectCard = aiConfigSnapshot && !aiConfigSnapshot.hasAnyProvider && messages.length === 0;
    threadEl.innerHTML = showConnectCard
      ? renderConnectCard()
      : (messages.length === 0 ? renderGreeting() : messages.map((m, i) => renderMessage(m, i)).join('')) +
        (isGenerating && !hasVisibleAssistantText ? renderThinkingPill(currentPhase) : '');

    bindThreadInteractions();
    if (!userScrolledUp) {
      threadEl.scrollTop = threadEl.scrollHeight;
    }
    syncHeight();
  }

  function bindThreadInteractions() {
    threadEl?.querySelectorAll('.prompt-suggestion').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const prompt = btn.getAttribute('data-prompt');
        if (prompt) sendMessage(prompt);
      });
    });

    threadEl?.querySelectorAll('.copy-msg').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const t = btn.getAttribute('data-text') || '';
        navigator.clipboard?.writeText?.(t);
        btn.innerHTML = `${icon('check', { size: 11 })} Copied`;
      });
    });

    threadEl?.querySelectorAll('.speak-msg').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const t = btn.getAttribute('data-text') || '';
        if (!t) return;
        if (window.__sakhiSpeakText) {
          window.__sakhiSpeakText(t, { force: true });
        } else if (typeof speechSynthesis !== 'undefined') {
          speechSynthesis.cancel();
          speechSynthesis.speak(new SpeechSynthesisUtterance(t));
        }
      });
    });

    threadEl?.querySelectorAll('[data-retry-idx]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = Number(btn.getAttribute('data-retry-idx'));
        // Find preceding user message
        for (let i = idx - 1; i >= 0; i--) {
          if (messages[i]?.role === 'user') {
            const retryText = messages[i].text;
            messages = messages.slice(0, i);
            sendMessage(retryText);
            return;
          }
        }
      });
    });

    threadEl?.querySelectorAll('[data-open-settings]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        setSettingsSection('ai');
        if (onOpenSettings) onOpenSettings();
      });
    });

    threadEl?.querySelectorAll('.code-copy-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const code = btn.closest('.code-block-wrap')?.querySelector('code')?.textContent || '';
        navigator.clipboard?.writeText?.(code);
        btn.textContent = 'Copied';
      });
    });

    // Connect card interactions
    let selectedConnectProv = 'anthropic';
    threadEl?.querySelectorAll('.connect-chip').forEach(chip => {
      chip.addEventListener('click', (e) => {
        e.stopPropagation();
        selectedConnectProv = chip.getAttribute('data-prov') || 'anthropic';
        threadEl.querySelectorAll('.connect-chip').forEach(c => c.classList.remove('active'));
        chip.classList.add('active');
        const keyInput = threadEl.querySelector('#connect-key-input');
        if (keyInput) {
          keyInput.style.display = selectedConnectProv === 'ollama' ? 'none' : 'block';
        }
      });
    });

    threadEl?.querySelector('#connect-test-save-btn')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      const keyInput = threadEl.querySelector('#connect-key-input');
      const statusEl = threadEl.querySelector('#connect-status');
      const apiKey = keyInput?.value?.trim() || '';
      if (selectedConnectProv !== 'ollama' && !apiKey) {
        if (statusEl) statusEl.textContent = 'Please enter an API key.';
        return;
      }
      if (statusEl) statusEl.textContent = 'Testing connection…';
      try {
        const res = await window.sakhi?.ai?.testConnection?.({ provider: selectedConnectProv, apiKey });
        if (res?.ok) {
          aiConfigSnapshot = await window.sakhi.ai.setConfig({ provider: selectedConnectProv, apiKey, select: true });
          if (pendingTextAfterConnect) {
            const q = pendingTextAfterConnect;
            pendingTextAfterConnect = '';
            sendMessage(q);
          } else {
            updateThreadDOM();
          }
        } else {
          if (statusEl) statusEl.textContent = res?.message || 'Connection failed.';
        }
      } catch (err) {
        if (statusEl) statusEl.textContent = err?.message || 'Connection failed.';
      }
    });
  }

  async function sendMessage(explicitText) {
    const q = (explicitText ?? inputEl?.value ?? '').trim();
    if (!q) return;
    if (inputEl && !explicitText) inputEl.value = '';

    // Check if no AI configured yet (unless local intent)
    if (aiConfigSnapshot && !aiConfigSnapshot.hasAnyProvider) {
      const isLocal = /^(take a screenshot|show clipboard|volume\s+\d+|brightness\s+\d+|away mode\s+(on|off)|pause|play|resume)$/i.test(q);
      if (!isLocal) {
        pendingTextAfterConnect = q;
        updateThreadDOM();
        return;
      }
    }

    const explicitScreenRef = /\b(my screen|on screen|on my screen|this error|what's on|what is on|look at this|explain this|fix this|summarize this)\b/i.test(q);
    const shouldAttachScreen = Boolean(chatState.attachScreen || explicitScreenRef);

    messages.push({ role: 'user', text: q, usedScreen: shouldAttachScreen });
    const assistantMsg = { role: 'assistant', text: '', streaming: true };
    messages.push(assistantMsg);

    currentPhase = shouldAttachScreen ? 'reading' : 'thinking';
    userScrolledUp = false;
    updateSendButtonState(true);
    updateThreadDOM();

    const history = messages
      .slice(0, -2)
      .filter(m => !m.error && m.text)
      .slice(-10)
      .map(m => ({ role: m.role, content: m.text }));

    if (!window.sakhi?.ai?.ask) {
      assistantMsg.streaming = false;
      assistantMsg.error = { code: 'NO_BRIDGE', message: 'AI bridge is unavailable in this environment.' };
      currentPhase = 'idle';
      updateSendButtonState(false);
      updateThreadDOM();
      return;
    }

    activeStream = window.sakhi.ai.ask({
      text: q,
      history,
      context: { attachScreen: shouldAttachScreen },
      ...(selectedChatModel ? { provider: selectedChatModel.provider, model: selectedChatModel.model } : {})
    });

    activeStream
      .onPhase((phase) => {
        if (phase === 'reading' || phase === 'searching' || phase === 'analyzing' || phase === 'debugging' || phase === 'executing' || phase === 'thinking' || phase === 'responding') {
          currentPhase = phase;
          updateThreadDOM();
        }
      })
      .onToken((token) => {
        currentPhase = 'responding';
        assistantMsg.text += token;
        const lastEl = threadEl?.querySelector('.msg-row.assistant:last-of-type .msg-text-assistant');
        const pillEl = threadEl?.querySelector('#chat-thinking-pill');
        if (pillEl) pillEl.remove();
        if (lastEl) {
          lastEl.innerHTML = formatMarkdown(assistantMsg.text) + '<span class="stream-caret"></span>';
          if (!userScrolledUp && threadEl) threadEl.scrollTop = threadEl.scrollHeight;
        } else {
          updateThreadDOM();
        }
      })
      .onDone((finalText) => {
        if (!assistantMsg.streaming) return;
        assistantMsg.text = finalText || assistantMsg.text;
        assistantMsg.streaming = false;
        currentPhase = 'idle';
        activeStream = null;
        updateSendButtonState(false);
        updateThreadDOM();
      })
      .onError((err) => {
        if (!assistantMsg.streaming) return;
        if (err?.code === 'NO_KEY') {
          // Remove empty placeholder and show Connect card
          messages = messages.slice(0, -2);
          pendingTextAfterConnect = q;
          aiConfigSnapshot = { ...(aiConfigSnapshot || {}), hasAnyProvider: false };
        } else if (err?.code !== 'CANCELLED') {
          assistantMsg.streaming = false;
          assistantMsg.error = err || { code: 'PROVIDER_ERROR', message: 'Failed to respond.' };
        } else {
          assistantMsg.streaming = false;
        }
        currentPhase = 'idle';
        activeStream = null;
        updateSendButtonState(false);
        updateThreadDOM();
      });
  }

  containerEl.querySelector('#chat-send-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (activeStream) {
      const s = activeStream;
      activeStream = null;
      currentPhase = 'idle';
      const last = messages[messages.length - 1];
      if (last && last.role === 'assistant') last.streaming = false;
      updateSendButtonState(false);
      updateThreadDOM();
      s.cancel();
      return;
    }
    sendMessage();
  });

  if (inputEl) {
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (!activeStream) sendMessage();
      }
    });
  }

  bindThreadInteractions();
}

function escapeHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escapeAttr(str) {
  return String(str || '').replace(/"/g, '&quot;');
}

function formatMarkdown(str) {
  const parts = String(str || '').split(/```([\s\S]*?)```/g);
  return parts.map((part, idx) => {
    if (idx % 2 === 1) {
      const lines = part.split('\n');
      const code = (lines[0]?.match(/^[a-z0-9_-]+$/i) ? lines.slice(1).join('\n') : part).trim();
      return `<div class="code-block-wrap"><button class="glass-btn code-copy-btn">Copy</button><pre><code>${escapeHtml(code)}</code></pre></div>`;
    }
    let out = escapeHtml(part);
    out = out.replace(/\*\*(.*?)\*\*/g, '<b>$1</b>');
    out = out.replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>');
    out = out.replace(/\n\n+/g, '</p><p>').replace(/\n/g, '<br/>');
    return out;
  }).join('');
}
