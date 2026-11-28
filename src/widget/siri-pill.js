// src/widget/siri-pill.js — Siri-Style Glass Pill Controller with 3D Liquid Mercury Orb & Mascot
// Exact reference match to media_1795540591146_11bda28d.png
import { LiquidMercuryOrb } from './liquid-orb.js';
import { renderPixelFace } from '../shared/pixel-face.js';

let activeOrb = null;
let currentPhase = 'listening';
let currentCaption = '';
let currentResponse = '';
let expandCallback = null;
let autoDismissTimer = null;

const PHASE_TITLES = {
  listening: 'Listening...',
  thinking: 'Thinking...',
  planning: 'Planning...',
  searching: 'Searching...',
  reading: 'Reading Screen...',
  responding: 'Sakhi',
  done: 'Sakhi',
  error: 'Error'
};

export function renderSiriPill(phase = 'listening', caption = '', response = '') {
  currentPhase = phase;
  currentCaption = caption;
  currentResponse = response;

  const shellEl = typeof document !== 'undefined' ? document.getElementById('island-shell') : null;
  const isNotch = Boolean(window.__sakhiSettings?.notchAttached ?? shellEl?.classList.contains('notch-attached') ?? true);

  const title = PHASE_TITLES[phase] || 'Sakhi';
  
  let displayBody = response || caption;
  if (!displayBody) {
    if (phase === 'listening') {
      displayBody = 'Listening...';
    } else if (phase === 'reading') {
      displayBody = 'Reading screen...';
    } else if (phase === 'thinking') {
      displayBody = 'Thinking...';
    } else {
      displayBody = 'Ready.';
    }
  }

  const mascotMood = phase === 'thinking' ? 'thinking' : (phase === 'listening' ? 'listening' : 'idle');

  return `
    <div class="siri-pill-pane ${isNotch ? 'notch-mode' : 'floating-mode'}"
         id="siri-pill"
         data-hit="true"
         data-state="${phase}"
         role="status"
         aria-live="polite"
         aria-label="Sakhi voice pill: ${title}">
      
      <!-- Left Corner: 3D Liquid Mercury / Obsidian Chrome Orb -->
      <div class="siri-orb-wrapper" id="siri-orb-stage" title="Sakhi Voice Orb">
        <canvas class="siri-orb-canvas" id="siri-mercury-canvas" width="120" height="120"></canvas>
      </div>

      <!-- Right Area: Header & Live Transcription Section -->
      <div class="siri-text-stage">
        <div class="siri-header-line">
          <span class="siri-status-title" id="siri-status-title">${title}</span>

          <!-- Right: Interactive Mascot with Thinking Question Mark Animation -->
          <div class="siri-mascot-wrap ${phase === 'thinking' ? 'is-thinking' : ''}" 
               id="siri-mascot-btn" 
               role="button" 
               tabindex="0" 
               title="Sakhi Mascot (Click to dismiss)" 
               aria-label="Sakhi Mascot">
            ${renderPixelFace(24, mascotMood, 'pf-siri')}
          </div>
        </div>

        <!-- Live Transcription Body -->
        <div class="siri-transcription-line" id="siri-transcription-line">
          ${caption && response ? `<span class="siri-user-echo">You: "${caption}"</span> ` : ''}
          <span class="siri-active-text" id="siri-active-text">${displayBody}</span>
        </div>
      </div>
    </div>
  `;
}

export function initSiriPill(containerEl, { onExpand, onDismiss } = {}) {
  expandCallback = onExpand;
  const canvas = containerEl.querySelector('#siri-mercury-canvas');

  if (activeOrb) {
    activeOrb.destroy();
    activeOrb = null;
  }

  if (canvas) {
    try {
      activeOrb = new LiquidMercuryOrb(canvas);
      if (currentPhase === 'listening') {
        activeOrb.setListening(true);
        if (!currentCaption && !currentResponse) {
          activeOrb.setSpeaking(true, 0.45);
        }
      } else if (currentPhase === 'responding' || currentPhase === 'done') {
        activeOrb.setSpeaking(true, 0.55);
      } else if (currentPhase === 'thinking' || currentPhase === 'reading') {
        activeOrb.setSpeaking(true, 0.7);
      }
    } catch (err) {
      console.warn('[LiquidMercuryOrb] Failed to init canvas:', err);
    }
  }

  // Mascot dismiss action
  const mascotBtn = containerEl.querySelector('#siri-mascot-btn');
  if (mascotBtn) {
    mascotBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      resetAutoDismiss();
      if (onDismiss) onDismiss();
      else if (window.__sakhiGo) window.__sakhiGo('idle');
    });
  }

  // Reset auto-dismiss timer on any click
  const pillEl = containerEl.querySelector('#siri-pill');
  if (pillEl) {
    pillEl.addEventListener('click', (e) => {
      if (e.target.closest('#siri-mascot-btn')) return;
      resetAutoDismiss();
    });
  }

  scheduleAutoDismiss(onDismiss);
}

function speakGreeting(text) {
  try {
    if (typeof window !== 'undefined' && window.__sakhiSpeakText) {
      window.__sakhiSpeakText(text, { force: true });
      return;
    }
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 1.05;
      u.pitch = 1.0;
      u.volume = 0.85;
      u.onend = () => {
        if (activeOrb && currentPhase === 'listening') activeOrb.setListening(true);
      };
      window.speechSynthesis.speak(u);
    }
  } catch {}
}

function scheduleAutoDismiss(onDismiss) {
  clearTimeout(autoDismissTimer);
  autoDismissTimer = setTimeout(() => {
    if (window.__sakhiGo) {
      window.__sakhiGo('idle');
    } else if (onDismiss) {
      onDismiss();
    }
  }, 5500);
}

function resetAutoDismiss() {
  clearTimeout(autoDismissTimer);
  scheduleAutoDismiss();
}

export function setSiriPhase(phase, caption = '', response = '') {
  currentPhase = phase;
  if (caption) currentCaption = caption;
  if (response) currentResponse = response;

  resetAutoDismiss();

  const pillEl = document.getElementById('siri-pill');
  if (!pillEl) return;

  pillEl.setAttribute('data-state', phase);

  const title = PHASE_TITLES[phase] || 'Sakhi';
  const titleEl = document.getElementById('siri-status-title');
  if (titleEl) titleEl.textContent = title;

  const mascotWrap = pillEl.querySelector('#siri-mascot-btn');
  if (mascotWrap) {
    const mood = phase === 'thinking' ? 'thinking' : (phase === 'listening' ? 'listening' : 'idle');
    mascotWrap.innerHTML = renderPixelFace(24, mood, 'pf-siri');
    mascotWrap.classList.toggle('is-thinking', phase === 'thinking');
  }

  const activeTextEl = document.getElementById('siri-active-text');
  if (activeTextEl) {
    let body = response || caption;
    if (!body) {
      if (phase === 'listening') body = 'Listening...';
      else if (phase === 'reading') body = 'Reading screen...';
      else if (phase === 'thinking') body = 'Thinking...';
      else body = 'Ready.';
    }
    activeTextEl.textContent = body;
  }

  if (activeOrb) {
    if (phase === 'listening') {
      activeOrb.setListening(true);
    } else if (phase === 'responding' || phase === 'done') {
      activeOrb.setSpeaking(true, 0.55);
      if (response) speakGreeting(response);
    } else if (phase === 'reading' || phase === 'thinking') {
      activeOrb.setSpeaking(true, 0.7);
    } else {
      activeOrb.setListening(false);
      activeOrb.setSpeaking(false);
    }
  }
}

export function setSiriLevel(level) {
  resetAutoDismiss();
  if (activeOrb) {
    activeOrb.setLevel(level);
  }
}

export function destroySiriPill() {
  clearTimeout(autoDismissTimer);
  if (activeOrb) {
    activeOrb.destroy();
    activeOrb = null;
  }
}
