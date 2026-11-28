// src/widget/glass-bubble.js — Prompt v8 Section 3 Redesigned White Liquid-Glass Capsules (56x112, r28)
import { icon } from '../shared/icons.js';

function clampPct(v) {
  return Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
}

function resolveIcon(type, pct, isMuted) {
  if (type === 'volume') {
    if (isMuted || pct === 0) return 'volume-mute';
    if (pct < 34) return 'vol-1';
    if (pct < 67) return 'vol-2';
    return 'vol-3';
  }
  return pct >= 60 ? 'sun' : 'sun-dim';
}

function buildContentLayer(variantClass, color, type, pct, isMuted) {
  const iconName = resolveIcon(type, pct, isMuted);
  return `
    <div class="gb-content-layer ${variantClass}" aria-hidden="${variantClass === 'is-filled'}">
      <span class="gb-top-value">${pct}%</span>
      <span class="gb-bottom-icon">${icon(iconName, { size: 17, color, strokeWidth: 2 })}</span>
    </div>
  `;
}

/**
 * Render a dark glass capsule with a separate clipped fill.
 */
export function renderGlassBubble({ id, type, value = 50, isMuted = false, extraClass = '' } = {}) {
  const pct = clampPct(value);
  const ariaLabel = type === 'volume' ? `Volume ${pct}%` : `Display brightness ${pct}%`;
  const bloomAlpha = isMuted ? 0.04 : +(0.08 + 0.28 * (pct / 100)).toFixed(3);
  const clipTop = 100 - pct;

  return `
    <div class="glass-bubble-capsule ${type} ${isMuted ? 'is-muted' : ''} ${extraClass}"
         id="${id}"
         role="slider"
         tabindex="0"
         aria-label="${ariaLabel}"
         aria-valuemin="0"
         aria-valuemax="100"
         aria-valuenow="${pct}"
         data-type="${type}"
         style="--pct: ${pct}; --clip-top: ${clipTop}%; --bloom-a: ${bloomAlpha};">

      <!-- Subtle pre-rendered radial bloom behind glass body -->
      <div class="gb-outer-bloom" aria-hidden="true"></div>

      <!-- True Apple Liquid Glass Body (56x112, r28, overflow:hidden clips ALL fill corners to r28) -->
      <div class="gb-glass-body">
        <!-- Static White Label Copy visible wherever capsule is unfilled liquid glass -->
        ${buildContentLayer('is-light', '#ffffff', type, pct, isMuted)}

        <!-- Level fill and its high contrast label -->
        <div class="gb-liquid-clip" style="clip-path: inset(${clipTop}% 0 0 0);">
          <div class="gb-liquid-fill"></div>
          ${buildContentLayer('is-filled', '#0b0c0e', type, pct, isMuted)}
        </div>

        <!-- Curved 5px Specular Left Edge Streak + Top Refraction Highlight -->
        <div class="gb-glass-specular" aria-hidden="true"></div>
        <div class="gb-glass-rim" aria-hidden="true"></div>
      </div>
    </div>
  `;
}

export function syncGlassBubbleDOM(capsuleEl, value, isMuted) {
  if (!capsuleEl) return;
  const pct = clampPct(value);
  const clipTop = 100 - pct;
  const type = capsuleEl.dataset.type || (capsuleEl.classList.contains('brightness') ? 'brightness' : 'volume');
  const iconName = resolveIcon(type, pct, isMuted);

  capsuleEl.setAttribute('aria-valuenow', String(pct));
  capsuleEl.style.setProperty('--pct', String(pct));
  capsuleEl.style.setProperty('--clip-top', `${clipTop}%`);
  capsuleEl.style.setProperty('--bloom-a', isMuted ? '0.04' : (0.08 + 0.28 * (pct / 100)).toFixed(3));
  capsuleEl.classList.toggle('is-muted', Boolean(isMuted));

  const clip = capsuleEl.querySelector('.gb-liquid-clip');
  if (clip) clip.style.clipPath = `inset(${clipTop}% 0 0 0)`;

  const men = capsuleEl.querySelector('.gb-meniscus-track');
  if (men) men.style.top = `calc(${clipTop}% - 5px)`;

  capsuleEl.querySelectorAll('.gb-top-value').forEach(el => { el.textContent = `${pct}%`; });
  const lightIcon = capsuleEl.querySelector('.gb-content-layer.is-light .gb-bottom-icon');
  const filledIcon = capsuleEl.querySelector('.gb-content-layer.is-filled .gb-bottom-icon');
  if (lightIcon) lightIcon.innerHTML = icon(iconName, { size: 17, color: '#ffffff', strokeWidth: 2 });
  if (filledIcon) filledIcon.innerHTML = icon(iconName, { size: 17, color: '#0b0c0e', strokeWidth: 2 });
}

export function attachGlassBubbleEvents(capsuleEl, { onChange, onToggleMute } = {}) {
  if (!capsuleEl) return;

  let dragging = false;
  let moved = false;
  let startY = 0;
  let lastY = 0;
  let decayTimer = null;

  const pulseWave = (velocity = 0) => {
    capsuleEl.classList.add('is-active-wave');
    const tilt = Math.max(-3, Math.min(3, velocity * 0.25));
    const men = capsuleEl.querySelector('.gb-meniscus-track');
    if (men) men.style.transform = `rotate(${tilt.toFixed(2)}deg) scaleY(${1 + Math.min(1.4, Math.abs(velocity) * 0.08)})`;
    clearTimeout(decayTimer);
    decayTimer = setTimeout(() => {
      capsuleEl.classList.remove('is-active-wave');
      if (men) men.style.transform = 'rotate(0deg) scaleY(1)';
    }, 400);
  };

  const pctFromPointer = (ev) => {
    const body = capsuleEl.querySelector('.gb-glass-body') || capsuleEl;
    const rect = body.getBoundingClientRect();
    const raw = (rect.bottom - ev.clientY) / Math.max(1, rect.height);
    return clampPct(raw * 100);
  };

  capsuleEl.addEventListener('pointerdown', ev => {
    ev.stopPropagation();
    dragging = true;
    moved = false;
    startY = ev.clientY;
    lastY = ev.clientY;
    capsuleEl.classList.add('is-dragging');
    try { capsuleEl.setPointerCapture(ev.pointerId); } catch {}
    const v = pctFromPointer(ev);
    const isBottomIcon = ev.target.closest('.gb-bottom-icon');
    if (!isBottomIcon) {
      syncGlassBubbleDOM(capsuleEl, v, capsuleEl.classList.contains('is-muted'));
      pulseWave(0);
      onChange?.(v);
    }
  });

  capsuleEl.addEventListener('pointermove', ev => {
    if (!dragging) return;
    if (Math.abs(ev.clientY - startY) > 3) moved = true;
    const vel = lastY - ev.clientY;
    lastY = ev.clientY;
    const v = pctFromPointer(ev);
    syncGlassBubbleDOM(capsuleEl, v, v === 0 && capsuleEl.dataset.type === 'volume');
    pulseWave(vel);
    onChange?.(v);
  });

  const endDrag = ev => {
    if (!dragging) return;
    dragging = false;
    capsuleEl.classList.remove('is-dragging');
    try { capsuleEl.releasePointerCapture(ev.pointerId); } catch {}
    if (!moved && ev.target.closest('.gb-bottom-icon')) {
      onToggleMute?.();
    }
  };

  capsuleEl.addEventListener('pointerup', endDrag);
  capsuleEl.addEventListener('pointercancel', endDrag);

  capsuleEl.addEventListener('wheel', ev => {
    ev.preventDefault();
    ev.stopPropagation();
    const step = ev.shiftKey ? 1 : 2;
    const cur = clampPct(capsuleEl.getAttribute('aria-valuenow'));
    const next = clampPct(cur + (ev.deltaY < 0 ? step : -step));
    syncGlassBubbleDOM(capsuleEl, next, next === 0 && capsuleEl.dataset.type === 'volume');
    pulseWave(ev.deltaY < 0 ? 4 : -4);
    onChange?.(next);
  }, { passive: false });

  capsuleEl.addEventListener('keydown', ev => {
    const cur = clampPct(capsuleEl.getAttribute('aria-valuenow'));
    let delta = 0;
    if (ev.key === 'ArrowUp' || ev.key === 'ArrowRight') delta = 2;
    else if (ev.key === 'ArrowDown' || ev.key === 'ArrowLeft') delta = -2;
    else if (ev.key === 'PageUp') delta = 10;
    else if (ev.key === 'PageDown') delta = -10;
    if (!delta) return;
    ev.preventDefault();
    const next = clampPct(cur + delta);
    syncGlassBubbleDOM(capsuleEl, next, next === 0 && capsuleEl.dataset.type === 'volume');
    pulseWave(delta);
    onChange?.(next);
  });
}
