// src/widget/widget-entry.js — Entry point for widget.html
// Conditionally loads mock-bridge ONLY when SAKHI_MOCK=1 at build/dev time.
import '../shared/mercury-orb.css';
import './voice-bar.css';
import './edge-glow.css';

async function boot() {
  const isMock = typeof __SAKHI_MOCK__ !== 'undefined' && __SAKHI_MOCK__ === true;
  if (isMock) {
    await import('../mock-bridge.js');
    document.documentElement.setAttribute('data-sakhi-mock', 'true');
  }

  const params = new URLSearchParams(window.location.search);
  if (params.get('edgeGlow') === '1') {
    const { mountGeminiEdgeGlow } = await import('./edge-glow.js');
    mountGeminiEdgeGlow();
    return;
  }

  const [{ initWidget }, { initFloatWindow }] = await Promise.all([
    import('./widget.js'),
    import('./float-window.js')
  ]);

  const appEl = document.getElementById('app');
  const isFloat = params.get('mode') === 'float';
  if (isFloat) {
    initFloatWindow(appEl);
  } else {
    initWidget(appEl);
  }
}

boot();
