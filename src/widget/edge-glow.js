// src/widget/edge-glow.js — Transient Gemini 4-Edge Screen-Reading Glow Overlay (Prompt v8 Section 7)

export function mountGeminiEdgeGlow() {
  document.documentElement.setAttribute('data-sakhi-edge-glow', 'true');
  const params = new URLSearchParams(window.location.search);
  const intensity = params.get('intensity') || 'normal';

  document.body.innerHTML = `
    <div class="eg-root intensity-${intensity}" id="eg-root" aria-hidden="true">
      <div class="eg-glow-blur"></div>
      <div class="eg-ring-crisp"></div>
      <div class="eg-grain"></div>
    </div>
  `;

  const root = document.getElementById('eg-root');
  requestAnimationFrame(() => root?.classList.add('is-on'));

  window.sakhi?.onGlowState?.((s) => {
    if (!root) return;
    if (!s || s.mode === 'idle') {
      root.classList.remove('is-on');
      root.classList.add('is-out');
    } else {
      root.classList.remove('is-out');
      root.classList.add('is-on');
    }
  });
}
