import { useEffect, useState } from 'react';
import type { NowPlaying } from '../connect/api';

type PhoneNotice = { id: string; title: string; text: string; app: string; at: number };
type Snapshot = { allowed: boolean; media: NowPlaying; notifications?: PhoneNotice[] };
interface NativeBridge { isNativePlatform?: () => boolean; PluginHeaders?: { name: string }[]; nativePromise?: <T>(plugin: string, method: string, options: Record<string, unknown>) => Promise<T> }
function bridge() {
  const cap = (window as unknown as { Capacitor?: NativeBridge }).Capacitor;
  return cap?.isNativePlatform?.() && cap.nativePromise && (!cap.PluginHeaders || cap.PluginHeaders.some(h => h.name === 'SakhiMedia')) ? cap : null;
}
export function usePhoneMedia() {
  const [snapshot, setSnapshot] = useState<Snapshot>({ allowed: false, media: { active: false }, notifications: [] });
  const [error, setError] = useState('');
  useEffect(() => {
    const cap = bridge(); if (!cap) return;
    let alive = true; let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try { const next = await cap.nativePromise!<Snapshot>('SakhiMedia', 'snapshot', {}); if (alive) { setSnapshot(next); setError(''); } }
      catch { if (alive) { setSnapshot({ allowed: false, media: { active: false }, notifications: [] }); setError('Phone media access is unavailable.'); } }
      if (alive) timer = setTimeout(poll, 1500);
    };
    void poll(); return () => { alive = false; clearTimeout(timer); };
  }, []);
  return { ...snapshot, supported: Boolean(bridge()), error,
    enable: async () => { const cap = bridge(); if (cap) await cap.nativePromise!('SakhiMedia', 'requestAccess', {}); },
    control: async (op: string) => { const cap = bridge(); if (!cap) throw new Error('Phone music unavailable'); await cap.nativePromise!('SakhiMedia', 'control', { op, app: snapshot.media.app }); },
  };
}
