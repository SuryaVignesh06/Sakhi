import { useEffect, useState } from 'react';
import { nativeBridge } from './nativeSession';

export function useSystemIsland(activity: string | null) {
  const cap = nativeBridge('SakhiIsland');
  const [status, setStatus] = useState({ allowed: false, enabled: false });
  const [error, setError] = useState('');
  useEffect(() => {
    if (!cap) return;
    let alive = true;
    const refresh = () => { void cap.nativePromise!<{ allowed: boolean; enabled: boolean }>('SakhiIsland', 'status', {}).then(next => { if (alive) setStatus(next); }).catch(() => { if (alive) setError('System island is unavailable.'); }); };
    refresh();
    const visible = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', visible);
    return () => { alive = false; document.removeEventListener('visibilitychange', visible); };
  }, [Boolean(cap)]);
  useEffect(() => {
    if (!cap || !status.allowed || !status.enabled) return;
    void cap.nativePromise!('SakhiIsland', 'update', { activity: activity || '' }).catch(e => setError(String(e.message || e)));
  }, [activity, status.allowed, status.enabled]);
  return { ...status, supported: Boolean(cap), error,
    toggle: async () => {
      if (!cap) return;
      try {
        await cap.nativePromise!('SakhiIsland', status.enabled && status.allowed ? 'disable' : 'enable', {});
        const next = await cap.nativePromise!<{ allowed: boolean; enabled: boolean }>('SakhiIsland', 'status', {});
        setStatus(next); setError('');
      } catch (e) { setError((e as Error).message); }
    },
  };
}
