// src/widget/voice-bar.js — Pitch-Black Notch-Adapted Mercury Voice Bar (248x40 standby, 380x74..136 active)
import { icon } from '../shared/icons.js';
import { MercuryOrb, renderMercuryOrbHtml } from '../shared/mercury-orb.js';
import { registry } from '../shared/registry.js';

let activeOrb = null;
let collapseTimer = null;
let typingTimer = null;

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

export function renderVoiceBar(vs = {}) {
  const active = Boolean(vs.active || (vs.phase && vs.phase !== 'ready'));
  const phase = vs.phase || 'ready';
  const confirmed = vs.confirmedText || vs.userPrompt || '';
  const interim = vs.interimText || '';
  const response = vs.responseText || '';
  const localChip = vs.localConfirmChip || '';

  const phaseLabel =
    phase === 'listening' ? 'Listening…'
    : phase === 'reading' ? 'Reading screen…'
    : phase === 'searching' ? 'Searching…'
    : phase === 'thinking' ? 'Thinking…'
    : phase === 'error' ? 'Error'
    : '';

  if (!active) {
    const livePreview = confirmed || interim;
    return `
      <div class="voice-bar voice-bar-ready" id="voice-bar" data-hit="true" role="button" tabindex="0" aria-label="Voice Transcription — Click or say Hey Sakhi">
        ${renderMercuryOrbHtml(32, 'ready', 'voice-bar-orb')}
        <div class="vb-standby-transcript" id="vb-standby-transcript">
          ${livePreview
            ? `<span class="vb-confirmed">${escHtml(livePreview)}</span>`
            : `<span class="vb-placeholder">Speak to transcribe…</span>`}
        </div>
      </div>
    `;
  }

  const orbState =
    phase === 'reading' || phase === 'searching' || phase === 'thinking' ? 'thinking'
    : phase === 'responding' ? 'speaking'
    : phase === 'error' ? 'error'
    : phase === 'done' ? 'done'
    : 'listening';

  return `
    <div class="voice-bar voice-bar-active" id="voice-bar" data-hit="true" data-phase="${phase}" role="dialog" aria-label="Voice Assistant">
      <div class="vb-orb-col" id="vb-orb-col">
        ${renderMercuryOrbHtml(42, orbState, 'voice-bar-orb')}
      </div>

      <div class="vb-stream-stack">
        <div class="vb-transcript-row" id="vb-you-scroll">
          ${confirmed ? `<span class="vb-confirmed">${escHtml(confirmed)}</span>` : ''}
          ${interim ? `<span class="vb-interim">${confirmed ? ' ' : ''}${escHtml(interim)}</span>` : ''}
          ${(!confirmed && !interim) ? `<span class="vb-interim">Listening…</span>` : ''}
          ${phase === 'listening' ? `<span class="vb-caret"></span>` : ''}
        </div>
        ${(response || phaseLabel || localChip) ? `
          <div class="vb-reply-row scroll-masked" id="vb-sakhi-scroll">
            ${localChip ? `<span class="vb-confirm-chip">${icon('check', { size: 11 })} ${escHtml(localChip)}</span>` : ''}
            ${phaseLabel && !response && phase !== 'listening' ? `<span class="vb-phase-text" id="vb-phase-text">${phaseLabel}</span>` : ''}
            <span class="vb-reply-body" id="vb-reply-body">${escHtml(response)}</span>
          </div>
        ` : ''}
      </div>

      <div class="vb-actions-col">
        <button type="button" class="vb-circle-btn glass-btn" id="vb-continue-chat-btn" aria-label="Open chat" title="Open chat">
          ${icon('chevron-right', { size: 14 })}
        </button>
        <button type="button" class="vb-circle-btn glass-btn" id="vb-close-btn" aria-label="Close voice bar" title="Close">
          ${icon('x', { size: 13 })}
        </button>
      </div>
    </div>
  `;
}

export function setVoiceBarOrbState(nextState, audioLevelOrMetrics = null) {
  activeOrb?.setState(nextState);
  if (audioLevelOrMetrics && typeof audioLevelOrMetrics === 'object') {
    activeOrb?.setAudioMetrics(audioLevelOrMetrics);
  } else if (typeof audioLevelOrMetrics === 'number') {
    activeOrb?.setAudioLevel(audioLevelOrMetrics);
  }
}

export function stopVoiceBarTyping() {
  if (typingTimer) {
    registry.clearInterval(typingTimer);
    typingTimer = null;
  }
}

export function appendVoiceBarToken(delta) {
  const el = document.getElementById('vb-reply-body');
  const phaseEl = document.getElementById('vb-phase-text');
  if (phaseEl) phaseEl.style.display = 'none';
  if (!el) return;
  const span = document.createElement('span');
  span.className = 'vb-token';
  span.textContent = delta || '';
  el.appendChild(span);
  const scroller = document.getElementById('vb-sakhi-scroll');
  if (scroller) scroller.scrollTop = scroller.scrollHeight;
}

export function typeTextIntoVoiceBar(text, stepMs = 36) {
  stopVoiceBarTyping();
  const el = document.getElementById('vb-reply-body');
  const phaseEl = document.getElementById('vb-phase-text');
  if (phaseEl) phaseEl.style.display = 'none';
  if (!el) return;
  const words = String(text || '').trim().split(/(\s+)/).filter(Boolean);
  if (!words.length) return;
  el.textContent = '';
  let idx = 0;
  const pushNext = () => {
    if (!el.isConnected || idx >= words.length) {
      stopVoiceBarTyping();
      return;
    }
    const span = document.createElement('span');
    span.className = 'vb-token';
    span.textContent = words[idx++];
    el.appendChild(span);
    const scroller = document.getElementById('vb-sakhi-scroll');
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  };
  pushNext();
  if (words.length > 1) {
    typingTimer = registry.setInterval(pushNext, stepMs);
  }
}

export function destroyVoiceBarOrb() {
  stopVoiceBarTyping();
  if (collapseTimer) {
    registry.clearTimeout(collapseTimer);
    collapseTimer = null;
  }
  if (activeOrb) {
    activeOrb.destroy();
    activeOrb = null;
  }
}

export function attachVoiceBarEvents(containerEl, vs = {}, { onActivate, onReListen, onContinueChat, onClose, onHeightNeed } = {}) {
  if (!containerEl) return;
  const bar = containerEl.querySelector('#voice-bar');
  if (!bar) return;

  destroyVoiceBarOrb();

  const orbCanvas = bar.querySelector('#voice-bar-orb');
  if (orbCanvas) {
    const forceFallback = document.documentElement.getAttribute('data-perf-mode') === 'true';
    activeOrb = new MercuryOrb(orbCanvas, { forceFallback });
    const phase = vs.phase || 'ready';
    const orbState =
      !vs.active ? 'ready'
      : phase === 'reading' || phase === 'searching' || phase === 'thinking' ? 'thinking'
      : phase === 'responding' ? 'speaking'
      : phase === 'error' ? 'error'
      : phase === 'done' ? 'done'
      : 'listening';
    activeOrb.setState(orbState);
    if (vs.audioMetrics && typeof vs.audioMetrics === 'object') {
      activeOrb.setAudioMetrics(vs.audioMetrics);
    } else if (typeof vs.audioLevel === 'number') {
      activeOrb.setAudioLevel(vs.audioLevel);
    }
    activeOrb.start();

    // Water-mercury interactive pointer repulsion
    bar.addEventListener('pointermove', (ev) => {
      const r = orbCanvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const cx = r.left + r.width * 0.5;
      const cy = r.top + r.height * 0.5;
      const nx = (ev.clientX - cx) / (r.width * 0.5);
      const ny = -(ev.clientY - cy) / (r.height * 0.5); // GL Y-up
      activeOrb?.setPointerOffset(nx, ny, true);
    });
    bar.addEventListener('pointerleave', () => {
      activeOrb?.setPointerOffset(0, 0, false);
    });
  }

  if (bar.classList.contains('voice-bar-ready')) {
    bar.addEventListener('click', (e) => {
      e.stopPropagation();
      onActivate?.();
    });
    return;
  }

  bar.querySelector('#vb-orb-col')?.addEventListener('click', (e) => {
    e.stopPropagation();
    onReListen?.();
  });

  bar.querySelector('#vb-continue-chat-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    destroyVoiceBarOrb();
    onContinueChat?.();
  });

  bar.querySelector('#vb-close-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    destroyVoiceBarOrb();
    onClose?.();
  });

  const scheduleAutoCollapse = () => {
    registry.clearTimeout(collapseTimer);
    if (vs.phase === 'done' || vs.phase === 'error') {
      collapseTimer = registry.setTimeout(() => {
        if (bar.matches(':hover')) {
          scheduleAutoCollapse();
          return;
        }
        destroyVoiceBarOrb();
        onClose?.();
      }, 6000);
    }
  };
  scheduleAutoCollapse();

  bar.addEventListener('mouseenter', () => registry.clearTimeout(collapseTimer));
  bar.addEventListener('mouseleave', () => {
    if (vs.phase === 'done' || vs.phase === 'error') scheduleAutoCollapse();
  });

  if (onHeightNeed) {
    const stack = bar.querySelector('.vb-stream-stack');
    const contentH = Math.max(42, stack ? stack.scrollHeight : 42);
    const needed = Math.max(58, Math.min(136, contentH + 16));
    if (Math.abs(needed - (vs.height || 60)) > 4 || Math.abs(needed - bar.clientHeight) > 4) {
      onHeightNeed(needed);
    }
  }
}
