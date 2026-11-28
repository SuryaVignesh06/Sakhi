import GlassMaterials from './components/ui/GlassMaterials';
import AppGlassBackdrop from './components/ui/AppGlassBackdrop';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import MobileApp from './mobile/MobileApp';
import LockScreen from './security/LockScreen';
import DesktopWidget from './DesktopWidget';
import ScreenGlow from './ScreenGlow';
import './fonts.css';
import './index.css';
import './markdown.css';
/* Last, deliberately. Vite emits CSS in import order, so this is the sheet
   that wins ties — which is what lets it re-point the legacy tokens the older
   sheets read from, and undo the `!important` rules in ChatView.css that
   pinned answer text to white and broke light mode. */
import './design-system.css';
/* `.jelly-item` is used by the composer's + menu and the account menu,
   neither of which renders a JellyRadio, so the sheet cannot rely on the
   component being imported to pull it in. */
import './components/ui/JellyRadio.css';
/* The shape language — pills, rounded cards — sits above everything else. */
import './rounded.css';
/* Surfaces, sidebar and glass — the last word on colour. */
import './polish.css';
import './settings-clean.css';
/* Background-Adaptive Glass UI v2 tokens + Main App glass surfaces */
import './shared/glass.css';
import './glass.css';
import { enableGlassRefractIfChromium } from './shared/glass.js';
enableGlassRefractIfChromium();
import './titlebar.css';
import './mobile/mobile-v3.css';
import './experience.css';
import ProcessTraceDemo from './components/ProcessTraceDemo';
import { applySettings } from './settingsStore';
import { isPackaged } from './connect/host';
import { WorkspaceProvider } from './connect/WorkspaceContext';

/* Before the first paint: font scale, density and accent are read off the
   document element by the stylesheet, so they have to be on it by the time
   React renders or the app flashes at the default size. */
applySettings();

/**
 * One bundle, three entry points.
 *
 * The main process opens the floating widget with `?widget=1`, and a paired
 * phone opens the mobile client with `?m=1` — the URL the pairing QR encodes.
 * Each flag mounts one root and only one: the widget must not mount the whole
 * app shell, or it would run a second event stream, a second voice loop and a
 * second copy of every background poller, and the phone must not mount a
 * dashboard built for a mouse and a 27-inch screen.
 */
const params = new URLSearchParams(window.location.search);
const isWidget = params.has('widget');
/* The full-screen edge glow window (electron/main.cjs) — the lightest root of all. */
const isGlow = params.has('glow');
/* The lock screen the shell puts over every display while Sakhi is locked. */
const isLock = params.has('lock');
if (isGlow) document.documentElement.setAttribute('data-sakhi-glow', '');
if (isLock) document.documentElement.setAttribute('data-sakhi-lock', '');
if (isWidget) document.documentElement.setAttribute('data-sakhi-widget', '');
/* The packaged app in apps/mobile serves index.html from inside the bundle,
   so there is no query string to carry the flag — being the phone app IS the
   flag. Checked second so the desktop and widget paths are untouched. */
const isMobile = params.has('m') || isPackaged();
/* A look at the chat's work trace with sample steps (development only). */
const isTraceDemo = params.get('demo') === 'trace';

/* The phone is a fixed, full-height surface with its own scroll containers.
   Without this the document itself scrolls behind the tab bar and the address
   bar never settles. */
if (isMobile) document.documentElement.setAttribute('data-sakhi-mobile', '');

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {!isMobile && !isLock && !isTraceDemo && !isWidget && !isGlow && <GlassMaterials />}
    {!isMobile && !isLock && !isTraceDemo && !isWidget && !isGlow && <AppGlassBackdrop />}
    {isTraceDemo ? (
      <ProcessTraceDemo />
    ) : isLock ? (
      <LockScreen />
    ) : isGlow ? (
      <ScreenGlow />
    ) : isWidget ? (
      <DesktopWidget />
    ) : isMobile ? (
      <MobileApp />
    ) : (
      <WorkspaceProvider>
        <App />
      </WorkspaceProvider>
    )}
  </React.StrictMode>
);

import './liquid-theme.css';

import './components/ui/supplied-glass.css';
import './ui-rules.css';
