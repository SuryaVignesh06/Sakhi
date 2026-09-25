import React, { useEffect, useRef, useState } from 'react';
import {
  Settings as SettingsIcon,
  Globe,
  HelpCircle,
  Download,
  Sun,
  Moon,
  ChevronRight,
  ChevronUp,
  PanelLeftClose,
  PanelLeftOpen,
  Smartphone,
  Search as SearchIcon,
  Bot,
} from 'lucide-react';
import { NewChatIcon } from './components/ui/NewChatIcon';
import {
  ProjectsIcon,
  CalendarIcon,
} from './components/ui/NavIcons';
import logoImg from './logo.png';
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
};

const IDENTITY_KEY = 'sakhi.user.email';

/**
 * The local workspace identity.
 *
 * There is no authentication anywhere in this app: this is a label the user
 * can set, not a session they signed into. The menu used to say "Log out",
 * which promised a session boundary that does not exist — it clears this
 * string and nothing else, so it now says exactly that.
 */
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
  theme,
  onToggleTheme,
  onOpenSettings,
  collapsed: controlledCollapsed,
  onToggleCollapse,
}: {
  tabs: NavTab[];
  activeTab: string;
  onTab: (id: string) => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  /** Opens Settings, optionally deep-linked to one category. */
  onOpenSettings?: (category?: string) => void;
  collapsed?: boolean;
  onToggleCollapse?: (collapsed: boolean) => void;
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
  const footRef = useRef<HTMLDivElement | null>(null);
  const [account] = useState(readAccountLabel);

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
    const onDown = (e: MouseEvent) => {
      if (footRef.current && !footRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  /**
   * The account menu, as one flat list.
   *
   * Everything the sidebar foot used to carry as its own icon — settings, the
   * theme switch, sign-out — lives here now, alongside the rest. Each entry
   * lands on the page that actually owns the feature rather than being decor.
   */
  const menuItems: {
    id: string;
    label: string;
    sub?: string;
    icon: React.ElementType;
    hint?: string;
    trailing?: 'chevron';
    run: () => void;
  }[] = [
    {
      id: 'settings',
      label: 'Settings',
      icon: SettingsIcon,
      hint: 'Ctrl ⇧ ,',
      run: () => onOpenSettings?.(),
    },
    {
      id: 'language',
      label: 'Language',
      icon: Globe,
      run: () => onOpenSettings?.('General'),
    },
    {
      id: 'help',
      label: 'Get help',
      icon: HelpCircle,
      run: () => onOpenSettings?.('About'),
    },
    {
      id: 'theme',
      label: theme === 'dark' ? 'Light mode' : 'Dark mode',
      icon: theme === 'dark' ? Sun : Moon,
      run: onToggleTheme,
    },
    {
      id: 'devices',
      label: 'Connect phone',
      sub: 'Use Sakhi from your phone',
      icon: Smartphone,
      run: () => onTab('Devices'),
    },
    {
      id: 'apps',
      label: 'Get apps and extensions',
      icon: Download,
      run: () => onTab('Integrations'),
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

      {/* Starting a conversation is the one action, not one destination among
          five, so it sits above the list as its own button. */}
      {tabs.filter((t) => t.id === 'Chat').map((tab) => {
        const isActive = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            className={`sknav-new ${isActive ? 'is-active' : ''}`}
            onClick={() => onTab(tab.id)}
            aria-current={isActive ? 'page' : undefined}
            data-tooltip={tab.label}
            title={collapsed ? tab.label : undefined}
          >
            <NewChatIcon size={17} strokeWidth={1.7} />
            <span className="sknav-item-label">{tab.label}</span>
          </button>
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

      {/* The foot is one control now: the account. Everything that used to sit
          here as a separate icon is an entry inside its menu. */}
      <div className="sknav-foot" ref={footRef}>
        {menuOpen && (
          <div className="sknav-menu" role="menu">
            <div className="sknav-menu-account" title={account}>
              {account}
            </div>
            {menuItems.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  className="sknav-menu-item jelly-item"
                  onClick={() => {
                    setMenuOpen(false);
                    item.run();
                  }}
                >
                  <Icon size={17} strokeWidth={1.6} />
                  <span className="sknav-menu-text">
                    <span className="sknav-menu-label">{item.label}</span>
                    {item.sub && <span className="sknav-menu-sub">{item.sub}</span>}
                  </span>
                  {item.hint && <span className="sknav-menu-hint">{item.hint}</span>}
                  {item.trailing === 'chevron' && (
                    <ChevronRight size={15} strokeWidth={1.6} className="sknav-menu-trailing" />
                  )}
                </button>
              );
            })}
          </div>
        )}

        <button
          type="button"
          className={`sknav-profile ${
            menuOpen ? 'is-open' : ''
          }`}
          onClick={() => setMenuOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          data-tooltip="Account"
          title={collapsed ? 'Account' : undefined}
        >
          <span className="sknav-avatar" aria-hidden="true">
            {account.charAt(0).toUpperCase()}
          </span>
          <span className="sknav-profile-text">{account}</span>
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
