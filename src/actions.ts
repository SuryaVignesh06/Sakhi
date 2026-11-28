import type { ComponentType } from 'react';
import { readScreenOcrText } from './api';
import {
  ScanText,
  Video,
  Camera,
  CircleDot,
  Clipboard,
  Activity,
  Monitor,
  Play,
  Lock,
  Moon,
  ShieldAlert,
  Sparkles
} from 'lucide-react';

export interface SakhiAction {
  id: string;
  name: string;
  group: 'A' | 'B' | 'C' | 'D' | 'E';
  icon: ComponentType<any>;
  isToggle?: boolean;
  warn?: boolean;
  run: (ctx: ActionContext) => Promise<boolean | void> | boolean | void;
}

export interface ActionContext {
  mediaPlaying?: boolean;
  toggleMedia?: () => void;
  recording?: boolean;
  toggleRecording?: () => void;
  monitorEnabled?: boolean;
  toggleMonitor?: () => void;
  awayActive?: boolean;
  toggleAway?: () => void;
  sendChat?: (text: string) => void;
  api?: any;
}

export const SAKHI_ACTIONS: SakhiAction[] = [
  // Group A (see)
  {
    id: 'read-screen',
    name: 'Read screen',
    group: 'A',
    icon: ScanText,
    run: async ({ sendChat }) => {
      try {
        const ocr = await readScreenOcrText();
        if (ocr.ok && ocr.text.trim()) {
          sendChat?.(`[On-Device Screen OCR Text]\n"""\n${ocr.text.trim()}\n"""\n\nPlease summarize and explain what is on my screen based on this text.`);
          return true;
        }
      } catch (err) {
        console.warn('Local on-device OCR error:', err);
      }
      sendChat?.("Please read and summarize what is currently on my screen.");
      return true;
    }
  },
  {
    id: 'watch-screen',
    name: 'Watch the screen',
    group: 'A',
    icon: Video,
    isToggle: true,
    run: ({ toggleMonitor, monitorEnabled }) => {
      toggleMonitor?.();
      return !monitorEnabled;
    }
  },

  // Group B (capture)
  {
    id: 'screenshot',
    name: 'Screenshot',
    group: 'B',
    icon: Camera,
    run: async ({ api }) => {
      try {
        if (api?.screenshot) {
          const r = await api.screenshot();
          return r?.ok !== false;
        }
      } catch (err) {
        console.error('Screenshot failed:', err);
      }
      return false;
    }
  },
  {
    id: 'record-screen',
    name: 'Record screen',
    group: 'B',
    icon: CircleDot,
    isToggle: true,
    run: async ({ api, toggleRecording, recording }) => {
      if (toggleRecording) {
        toggleRecording();
        return !recording;
      }
      if (api?.toggleRecording) {
        const r = await api.toggleRecording();
        return Boolean(r?.recording);
      }
      return false;
    }
  },
  {
    id: 'clipboard',
    name: 'Clipboard',
    group: 'B',
    icon: Clipboard,
    run: async ({ sendChat }) => {
      try {
        const text = await navigator.clipboard.readText();
        if (text && text.trim()) {
          sendChat?.(`Here is my clipboard content: "${text.trim().slice(0, 500)}"`);
          return true;
        }
      } catch (err) {
        console.warn('Clipboard read error:', err);
      }
      sendChat?.("Check my clipboard content");
      return true;
    }
  },

  // Group C (system)
  {
    id: 'laptop-health',
    name: 'Laptop health',
    group: 'C',
    icon: Activity,
    run: ({ sendChat }) => {
      sendChat?.("Check system health: battery, CPU, RAM, and thermals.");
      return true;
    }
  },
  {
    id: 'show-desktop',
    name: 'Show desktop',
    group: 'C',
    icon: Monitor,
    run: ({ api }) => {
      if (api?.standDown) {
        api.standDown();
        return true;
      }
      if (api?.windowControl) {
        api.windowControl('minimize');
        return true;
      }
      return false;
    }
  },
  {
    id: 'play-pause',
    name: 'Play / pause',
    group: 'C',
    icon: Play,
    isToggle: true,
    run: ({ toggleMedia, mediaPlaying }) => {
      toggleMedia?.();
      return !mediaPlaying;
    }
  },
  {
    id: 'lock-pc',
    name: 'Lock PC',
    group: 'C',
    icon: Lock,
    run: ({ api, sendChat }) => {
      if (api?.lockBackground) {
        api.lockBackground();
        return true;
      }
      sendChat?.("Lock my computer screen now.");
      return true;
    }
  },

  // Group D (modes)
  {
    id: 'away-mode',
    name: 'Away mode',
    group: 'D',
    icon: Moon,
    isToggle: true,
    run: ({ toggleAway, awayActive }) => {
      toggleAway?.();
      return !awayActive;
    }
  },
  {
    id: 'security-off',
    name: 'Security off',
    group: 'D',
    icon: ShieldAlert,
    warn: true,
    isToggle: true,
    run: ({ toggleMonitor, monitorEnabled }) => {
      if (monitorEnabled && toggleMonitor) {
        toggleMonitor();
        return false;
      }
      return true;
    }
  },

  // Group E (app)
  {
    id: 'open-sakhi',
    name: 'Open Sakhi',
    group: 'E',
    icon: Sparkles,
    run: ({ api }) => {
      if (api?.restore) {
        api.restore();
        return true;
      }
      if (api?.toggleApp) {
        api.toggleApp();
        return true;
      }
      return false;
    }
  }
];
