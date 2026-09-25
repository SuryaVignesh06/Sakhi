import { useEffect, useState } from 'react';
import { ROSTER_BY_NAME, colorsFor } from './agentRoster';

/**
 * Colours the user picked for agents.
 *
 * Kept on this machine (localStorage): it is a look, not data, and it must
 * reach two places — the Agents page and the chip in the chat that names the
 * agent working — which both read it through `useAgentColors`.
 *
 * Keys are the agent ids the backend uses: a built-in name ("research") or
 * "custom-<slug>" for your own agents.
 */

export type OrbColors = [string, string];

const KEY = 'sakhi.agentColors.v1';
const EVENT = 'sakhi:agent-colors';

export const PRESETS: { name: string; colors: OrbColors }[] = [
  { name: 'Blue', colors: ['#CADCFC', '#8BA6E0'] },
  { name: 'Sky', colors: ['#BAE6FD', '#38BDF8'] },
  { name: 'Teal', colors: ['#CCFBF1', '#2DD4BF'] },
  { name: 'Mint', colors: ['#D7F5E6', '#6FBF95'] },
  { name: 'Lemon', colors: ['#FFF3C4', '#E0C35A'] },
  { name: 'Peach', colors: ['#FFE4CC', '#F0A868'] },
  { name: 'Rose', colors: ['#FECDD3', '#F43F5E'] },
  { name: 'Pink', colors: ['#FCE1EC', '#E48AB0'] },
  { name: 'Violet', colors: ['#E6DCFB', '#A78BFA'] },
  { name: 'Slate', colors: ['#E8E8EE', '#9A9AAE'] },
];

/** Same slug rule as the server's customAgentId(). */
export function customAgentKey(name: string): string {
  const slug = String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'agent';
  return `custom-${slug}`;
}

function read(): Record<string, OrbColors> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

export function setAgentColor(key: string, colors: OrbColors | null) {
  const all = read();
  if (colors) all[key] = colors;
  else delete all[key];
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* private mode: lasts this session only */ }
  window.dispatchEvent(new Event(EVENT));
}

/** The colour an agent should be drawn in: the user's choice, else its default. */
export function colorOf(key: string, overrides: Record<string, OrbColors>, fallbackName?: string): OrbColors {
  return overrides[key] ?? ROSTER_BY_NAME.get(key)?.colors ?? colorsFor(fallbackName ?? key);
}

/** A light tint and the picked colour itself, for the orb's two stops. */
export function pairFromHex(hex: string): OrbColors {
  const n = parseInt(hex.replace('#', ''), 16);
  const mix = (c: number) => Math.round(c + (255 - c) * 0.55);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const light = `#${[mix(r), mix(g), mix(b)].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
  return [light, hex];
}

/** Live overrides; re-renders when a colour is changed anywhere in the app. */
export function useAgentColors(): Record<string, OrbColors> {
  const [colors, setColors] = useState(read);
  useEffect(() => {
    const on = () => setColors(read());
    window.addEventListener(EVENT, on);
    window.addEventListener('storage', on);
    return () => {
      window.removeEventListener(EVENT, on);
      window.removeEventListener('storage', on);
    };
  }, []);
  return colors;
}
