import React from 'react';
import ReactDOM from 'react-dom/client';
import { applySettings } from './settingsStore';
import './fonts.css';
import './index.css';

// Desktop feedback does not need the full chat, settings and editor bundle.
async function mountOverlay() {
  const glow = new URLSearchParams(location.search).has('glow');
  document.documentElement.setAttribute(glow ? 'data-sakhi-glow' : 'data-sakhi-widget', '');
  applySettings();
  const { default: Component } = glow ? await import('./ScreenGlow') : await import('./DesktopWidget');
  ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><Component /></React.StrictMode>);
}
export const ready = mountOverlay();

import './liquid-theme.css';

import './components/ui/supplied-glass.css';
import './ui-rules.css';
