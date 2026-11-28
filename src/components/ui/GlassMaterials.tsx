import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import GlassSurface from './GlassSurface';
import './glass-materials.css';

// Keep existing panel layout, semantics and event handlers. Only the decorative
// material is portalled into each host; menus added later share the same renderer.
const surfaces = '.composer,.sknav,.settings-modal-card,.settings-card,.ms-pop,.plus-menu,.profile-menu,.sknav-menu,.action-card,.feature-glass-card,.retro-card,.metric-box,.prompt-card-v2,.pm-card,.pm-pop,.quick-actions-popover-v2,.qa-app-card,.rd,.ag-editor,.ag-empty-card,.aa-card,.pv-card,.pl-card,.user-message-bubble,.ctx-panel--sheet,.rsp-container,.liquid-glass,.sk-glass,.provider-pill,.topbar-mode-btn,.model-selector,.animated-theme-toggler-btn,.pl-quick,.btn-secondary,.liquid-white-btn,.lg-button';
type Surface = { host: HTMLElement; mount: HTMLElement; radius: number; key: number };
export default function GlassMaterials() {
  const [items, setItems] = useState<Surface[]>([]);
  const [visible, setVisible] = useState<Record<number, boolean>>({});
  const [reducedTransparency, setReducedTransparency] = useState(() => window.matchMedia('(prefers-reduced-transparency: reduce)').matches);
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-transparency: reduce)');
    const update = () => setReducedTransparency(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    const mounted = new Map<HTMLElement, Surface>();
    let sequence = 0, frame = 0;
    const visibility = new IntersectionObserver(entries => {
      setVisible(previous => {
        const next = { ...previous };
        let changed = false;
        for (const entry of entries) {
          const item = mounted.get(entry.target as HTMLElement);
          const eligible = entry.isIntersecting && Math.min(entry.boundingClientRect.width, entry.boundingClientRect.height) >= 40;
          if (item && next[item.key] !== eligible) { next[item.key] = eligible; changed = true; }
        }
        return changed ? next : previous;
      });
    });
    const sync = () => {
      frame = 0;
      let changed = false;
      const enabled = document.documentElement.dataset.theme === 'glass' || document.documentElement.hasAttribute('data-sakhi-widget');
      for (const [host, item] of mounted) if (!host.isConnected) {
        visibility.unobserve(host); item.mount.remove(); mounted.delete(host); changed = true;
      }
      if (!enabled) {
        for (const { host, mount } of mounted.values()) {
          visibility.unobserve(host); mount.remove(); host.classList.remove('rb-glass-host', 'rb-glass-relative');
        }
        mounted.clear(); setItems([]); return;
      }
      for (const host of document.querySelectorAll<HTMLElement>(surfaces)) {
        if (mounted.has(host) || host.closest('[data-glass-mount]') || host.closest('[data-sakhi-lock]')) continue;
        const style = getComputedStyle(host);
        const mount = document.createElement('span');
        mount.dataset.glassMount = ''; mount.setAttribute('aria-hidden', 'true');
        if (style.position === 'static') host.classList.add('rb-glass-relative');
        const item = { host, mount, radius: parseFloat(style.borderTopRightRadius) || 24, key: ++sequence };
        host.classList.add('rb-glass-host'); host.prepend(mount);
        mounted.set(host, item); visibility.observe(host); changed = true;
      }
      if (changed) {
        setItems([...mounted.values()]);
        setVisible(previous => Object.fromEntries([...mounted.values()].map(item => [item.key, previous[item.key] ?? false])));
      }
    };
    const observer = new MutationObserver(records => {
      // Clock ticks and streamed text do not change the set of material hosts.
      if (!records.some(r => !(r.target as Element).closest?.('[data-glass-mount]') &&
        [...r.addedNodes, ...r.removedNodes].some(node => node instanceof Element && !node.hasAttribute('data-glass-mount')))) return;
      if (!frame) frame = requestAnimationFrame(sync);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const themeObserver = new MutationObserver(() => { if (!frame) frame = requestAnimationFrame(sync); });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    sync();
    return () => {
      observer.disconnect(); themeObserver.disconnect(); visibility.disconnect(); cancelAnimationFrame(frame);
      for (const { host, mount } of mounted.values()) { mount.remove(); host.classList.remove('rb-glass-host', 'rb-glass-relative'); }
    };
  }, []);
  let largeSurfaces = 0;
  return <>{items.map(({ host, mount, radius, key }) => {
    const parent = host.parentElement?.closest('.rb-glass-host');
    const tooDeep = !!parent?.parentElement?.closest('.rb-glass-host');
    const chrome = host.matches('.sknav,.composer,.settings-modal-card,.ms-pop,.plus-menu,.profile-menu,.sknav-menu,.pm-pop,.quick-actions-popover-v2,.ctx-panel--sheet');
    const refractive = !reducedTransparency && visible[key] && chrome && !tooDeep && largeSurfaces++ < 8;
    return createPortal(
      <span
        className={refractive ? 'glass-material-layer' : 'glass-lite'}
        style={{ borderRadius: radius }}
      />,
      mount,
      String(key)
    );
  })}</>;
}

