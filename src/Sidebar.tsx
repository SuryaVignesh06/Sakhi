import { LiquidGlassButton } from './components/ui/LiquidGlassButton';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AppliedTheme } from './theme';
import { createPortal } from 'react-dom';
import {
  Settings as SettingsIcon,
  ChevronUp,
  PanelLeftClose,
  PanelLeftOpen,
  Smartphone,
  Search as SearchIcon,
  Bot,
  User,
  ScrollText,
  Sun, Moon,
} from 'lucide-react';
import { NewChatIcon } from './components/ui/NewChatIcon';
import {
  ProjectsIcon,
  CalendarIcon,
} from './components/ui/NavIcons';
import logoImg from './logo.png';
import type { UserProfile } from './components/ProfileModal';
import './Sidebar.css';

export interface NavTab {
  id: string;
  label: string;
}

/** One unique icon per destination id, data-driven. */
const ICONS: Record<string, React.ComponentType<any>> = {
  Chat: NewChatIcon,
  Projects: ProjectsIcon,
  Calendar: CalendarIcon,
  /* The Books page became the Search page; the icon follows the page. */
  Books: SearchIcon,
  Agents: Bot,
  Remote: Smartphone,
  Settings: SettingsIcon,
};

const IDENTITY_KEY = 'sakhi.user.email';

/** A local display label, independent of security and phone credentials. */
function readAccountLabel(): string {
  try {
    return localStorage.getItem(IDENTITY_KEY) || 'Local workspace';
  } catch {
    return 'Local workspace';
  }
}

export function SideNav({
  tabs,
  activeTab,
  onTab,
  onOpenSettings,
  collapsed: controlledCollapsed,
  onToggleCollapse,
  profile,
  onOpenProfile,
  profileOpen = false,
  theme,
  onToggleTheme,
}: {
  tabs: NavTab[];
  activeTab: string;
  onTab: (id: string) => void;
  theme: AppliedTheme;
  onToggleTheme: () => void;
  /** Opens Settings, optionally deep-linked to one category. */
  onOpenSettings?: (category?: string) => void;
  collapsed?: boolean;
  onToggleCollapse?: (collapsed: boolean) => void;
  profile?: UserProfile;
  onOpenProfile?: () => void;
  profileOpen?: boolean;
}) {
  const [internalCollapsed, setInternalCollapsed] = useState(() => {
    try {
      return localStorage.getItem('sakhi.sidebar.collapsed') === 'true';
    } catch {
      return false;
    }
  });

  const isControlled = controlledCollapsed !== undefined;
  const collapsed = isControlled ? controlledCollapsed : internalCollapsed;

  const [menuOpen, setMenuOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const skipFocusOpen = useRef(false);
  const clickOpen = useRef(false);
  const touchWasOpen = useRef(false);
  const pointerType = useRef('mouse');
  const focusItem = useRef<number | null>(null);
  const [menuPosition, setMenuPosition] = useState<React.CSSProperties>({});
  const hoverTimer = useRef<number | undefined>(undefined);
  const hoverOpen = () => { window.clearTimeout(hoverTimer.current); setMenuOpen(true); };
  const closeMenu = () => {
    window.clearTimeout(hoverTimer.current);
    clickOpen.current = false;
    setMenuOpen(false);
  };
  const hoverClose = () => {
    window.clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(closeMenu, 220);
  };
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);
  const footRef = useRef<HTMLDivElement | null>(null);
  const [account] = useState(readAccountLabel);

  const containsTarget = (target: EventTarget | null) => target instanceof Node &&
    Boolean(footRef.current?.contains(target) || menuRef.current?.contains(target));
  const returnFocus = () => {
    skipFocusOpen.current = true;
    triggerRef.current?.focus();
    skipFocusOpen.current = false;
  };
  const openWithFocus = (index: number) => {
    window.clearTimeout(hoverTimer.current);
    if (menuOpen) menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[index]?.focus();
    else { focusItem.current = index; setMenuOpen(true); }
  };

  // A portal avoids clipping by the shell; measured placement also handles
  // collapsed rails, the narrow bottom bar, and short Electron windows.
  useLayoutEffect(() => {
    if (!menuOpen) return;
    const place = () => {
      const trigger = triggerRef.current;
      const menu = menuRef.current;
      if (!trigger || !menu) return;
      const r = trigger.getBoundingClientRect();
      const margin = 8;
      const width = Math.min(224, window.innerWidth - margin * 2);
      const height = Math.min(menu.scrollHeight + 2, window.innerHeight - margin * 2);
      const beside = window.innerWidth > 640 && (collapsed || window.innerWidth <= 860);
      const left = beside ? r.right + margin : window.innerWidth <= 640 ? r.right - width : r.left;
      const top = beside ? r.bottom - height : r.top - height - margin;
      setMenuPosition({
        left: Math.max(margin, Math.min(left, window.innerWidth - width - margin)),
        top: Math.max(margin, Math.min(top, window.innerHeight - height - margin)),
        width, maxHeight: window.innerHeight - margin * 2,
      });
    };
    place();
    if (focusItem.current !== null) {
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[focusItem.current]?.focus();
      focusItem.current = null;
    }
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    const observer = new ResizeObserver(place);
    if (triggerRef.current) observer.observe(triggerRef.current);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [menuOpen, collapsed]);

  const toggleCollapsed = () => {
    const next = !collapsed;
    if (!isControlled) {
      setInternalCollapsed(next);
      try {
        localStorage.setItem('sakhi.sidebar.collapsed', String(next));
      } catch {}
    }
    onToggleCollapse?.(next);
  };

  /* A menu that outlives the click that opened it is a menu you cannot
     dismiss, so both the outside click and Escape close it. */
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: Event) => { if (!containsTarget(e.target)) closeMenu(); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); returnFocus(); }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('focusin', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('focusin', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [menuOpen]);

  const menuItems: {
    id: string;
    label: string;
    icon: React.ElementType;
    active: boolean;
    run: () => void;
  }[] = [
    { id: 'logs', label: 'Logs', icon: ScrollText, active: !profileOpen && activeTab === 'Logs', run: () => onTab('Logs') },
    {
      id: 'settings',
      label: 'Settings',
      icon: SettingsIcon,
      active: !profileOpen && activeTab === 'Settings',
      run: () => onOpenSettings ? onOpenSettings() : onTab('Settings'),
    },
    { id: 'profile', label: 'Profile', icon: User, active: profileOpen, run: () => onOpenProfile?.() },
    {
      id: 'devices',
      label: 'Phone Connection',
      icon: Smartphone,
      active: !profileOpen && activeTab === 'Devices',
      run: () => onTab('Devices'),
    },
  ];

  return (
    <nav className={`sknav ${collapsed ? 'is-collapsed' : ''}`} aria-label="Main">
      <div className={`sknav-brand-wrap ${collapsed ? 'is-collapsed' : ''}`}>
        {!collapsed ? (
          <>
            <button
              type="button"
              className="sknav-brand-btn"
              onClick={() => onTab('Home')}
              title="Sakhi Workspace"
              aria-label="Sakhi Workspace"
            >
              <img src={logoImg} alt="Sakhi" className="sknav-brand-logo" />
              <span className="sknav-brand-text">Sakhi</span>
            </button>
            <button
              type="button"
              className="sknav-toggle-btn"
              onClick={toggleCollapsed}
              title="Close sidebar"
              aria-label="Close sidebar"
            >
              <PanelLeftClose size={17} strokeWidth={1.8} />
            </button>
          </>
        ) : (
          <button
            type="button"
            className="sknav-brand-btn sknav-rail-toggle-btn"
            onClick={toggleCollapsed}
            data-tooltip="Open sidebar"
            title="Open sidebar"
            aria-label="Open sidebar"
          >
            <div className="sknav-brand-logo-box">
              <img src={logoImg} alt="Sakhi" className="sknav-brand-logo" />
              <div className="sknav-rail-hover-indicator" aria-hidden="true">
                <PanelLeftOpen size={16} strokeWidth={2} />
              </div>
            </div>
          </button>
        )}
      </div>

      {/* Chat retains its existing new-conversation behavior. */}
      {tabs.filter((t) => t.id === 'Chat').map((tab) => {
        const isActive = activeTab === tab.id;
        return (
          <LiquidGlassButton
            key={tab.id}
            type="button"
            className={`sknav-new ${isActive ? 'is-active' : ''}`}
            onClick={() => onTab(tab.id)}
            aria-current={isActive ? 'page' : undefined}
            aria-label={tab.label}
            data-tooltip={tab.label}
            title={collapsed ? tab.label : undefined}
          >
            <NewChatIcon size={17} strokeWidth={1.7} />
            <span className="sknav-item-label">{tab.label}</span>
          </LiquidGlassButton>
        );
      })}

      {!collapsed && <div className="sknav-section">Workspace</div>}

      <ul className="sknav-list">
        {tabs.filter((t) => t.id !== 'Chat').map((tab) => {
          const Icon = ICONS[tab.id] ?? NewChatIcon;
          const isActive = activeTab === tab.id;
          return (
            <li key={tab.id}>
              <button
                type="button"
                className={`sknav-item ${
                  isActive ? 'is-active' : ''
                }`}
                onClick={() => onTab(tab.id)}
                aria-current={isActive ? 'page' : undefined}
                aria-label={tab.label}
                data-tooltip={tab.label}
                title={collapsed ? tab.label : undefined}
              >
                <Icon size={18} strokeWidth={1.5} />
                <span className="sknav-item-label">{tab.label}</span>
              </button>

            </li>
          );
        })}
      </ul>

      <button type="button" className="sknav-item sknav-theme" onClick={onToggleTheme}
        aria-label={`Switch to ${theme === 'dark' ? 'light' : theme === 'light' ? 'glass' : 'dark'} theme`}
        title={`Switch to ${theme === 'dark' ? 'light' : theme === 'light' ? 'glass' : 'dark'} theme`}>
        {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
        <span className="sknav-item-label">{theme === 'dark' ? 'Light appearance' : theme === 'light' ? 'Glass appearance' : 'Dark appearance'}</span>
      </button>

      {/* The foot is one control now: the account. Everything that used to sit
          here as a separate icon is an entry inside its menu. */}
      <div className="sknav-foot" ref={footRef}
        onPointerEnter={e => { if (e.pointerType === 'mouse') hoverOpen(); }}
        onPointerLeave={e => { if (e.pointerType === 'mouse') hoverClose(); }}>
        {menuOpen && createPortal(
          <div className="sknav-menu" id="sakhi-account-menu" role="menu" aria-label="Account and utilities"
            ref={menuRef} style={menuPosition}
            onPointerEnter={e => { if (e.pointerType === 'mouse') hoverOpen(); }}
            onPointerLeave={e => { if (e.pointerType === 'mouse') hoverClose(); }}
            onFocus={() => window.clearTimeout(hoverTimer.current)}
            onKeyDown={e => {
              const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
              const index = items.indexOf(document.activeElement as HTMLButtonElement);
              let next: number | undefined;
              if (e.key === 'ArrowDown') next = (index + 1) % items.length;
              if (e.key === 'ArrowUp') next = (index + items.length - 1) % items.length;
              if (e.key === 'Home') next = 0;
              if (e.key === 'End') next = items.length - 1;
              if (e.key === 'Tab') {
                const target = index + (e.shiftKey ? -1 : 1);
                if (target >= 0 && target < items.length) next = target;
                else { closeMenu(); returnFocus(); if (e.shiftKey) e.preventDefault(); }
              }
              if (next !== undefined) { e.preventDefault(); items[next]?.focus(); }
            }}>
            {menuItems.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  className={`sknav-menu-item ${item.active ? 'is-active' : ''}`}
                  aria-current={item.active ? 'page' : undefined}
                  onClick={() => {
                    closeMenu();
                    returnFocus();
                    item.run();
                  }}
                >
                  <Icon size={17} strokeWidth={1.6} />
                  <span className="sknav-menu-label">{item.label}</span>
                </button>
              );
            })}
          </div>, document.body
        )}

        <button
          type="button"
          ref={triggerRef}
          className={`sknav-profile ${
            menuOpen ? 'is-open' : ''
          }`}
          onPointerDown={e => {
            pointerType.current = e.pointerType;
            touchWasOpen.current = menuOpen;
            if (e.pointerType === 'touch') e.preventDefault();
          }}
          onPointerUp={e => {
            if (e.pointerType !== 'touch') return;
            if (touchWasOpen.current) closeMenu();
            else hoverOpen();
          }}
          onFocus={() => { if (!skipFocusOpen.current) hoverOpen(); }}
          onKeyDown={e => {
            if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
              e.preventDefault(); openWithFocus(e.key === 'ArrowUp' ? menuItems.length - 1 : 0);
            }
          }}
          onClick={e => {
            if (e.detail === 0) { openWithFocus(0); return; }
            if (pointerType.current === 'touch') return;
            if (clickOpen.current) closeMenu();
            else { hoverOpen(); clickOpen.current = true; }
          }}
          aria-label="Account and utilities"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? 'sakhi-account-menu' : undefined}
          data-tooltip="Account & Profile"
          title={collapsed ? (profile?.nickname || profile?.name || 'Account') : undefined}
        >
          {profile?.photo ? (
            <img src={profile.photo} alt={profile.nickname || profile.name} className="sknav-avatar sknav-avatar--img" />
          ) : (
            <span className="sknav-avatar" aria-hidden="true">
              {(profile?.nickname || profile?.name || account).charAt(0).toUpperCase()}
            </span>
          )}
          <span className="sknav-profile-text">
            <span style={{ fontWeight: 600, color: 'var(--text-1)' }}>{profile?.nickname || profile?.name || account}</span>
            {profile?.nickname && profile?.name && (
              <span style={{ fontSize: '11px', color: 'var(--text-3)', opacity: 0.8 }}>{profile.name}</span>
            )}
          </span>
          <ChevronUp size={15} strokeWidth={1.8} className="sknav-profile-chev" aria-hidden="true" />
        </button>
      </div>
    </nav>
  );
}

export default SideNav;

/* The shell used to mount a rail and a header separately. Both now resolve to
   the single column above, so existing call sites keep working. */
export const LeftRail = SideNav;
export const AppHeader = SideNav;
export const TopBar = SideNav;
