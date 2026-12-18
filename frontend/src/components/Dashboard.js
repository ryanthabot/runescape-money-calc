import React, { useState, useEffect } from 'react';
import { NavLink } from 'react-router-dom';
import { useTheme } from '../context/ThemeContext';
import {
  CoinsIcon, SearchIcon, StarIcon, ClockIcon, FolderIcon, BookIcon,
  TrendIcon, SparkleIcon, EditIcon, MoonIcon, SunIcon, MenuIcon, XIcon, InboxIcon,
  SettingsIcon, CalculatorIcon
} from './icons';
import GlobalSearch from './GlobalSearch';
import '../styles/Dashboard.css';

const NAV_SECTIONS = [
  {
    label: null,
    items: [
      { to: '/search', text: 'Search', Icon: SearchIcon },
      { to: '/saved', text: 'Saved', Icon: StarIcon },
      { to: '/frequent', text: 'Frequent', Icon: ClockIcon },
      { to: '/collections', text: 'Collections', Icon: FolderIcon },
    ],
  },
  {
    label: 'Money Making',
    items: [
      { to: '/methods', text: 'Methods', Icon: CoinsIcon },
      { to: '/guides', text: 'Guides', Icon: BookIcon },
      { to: '/screener', text: 'Screener', Icon: TrendIcon },
      { to: '/alch', text: 'High Alch', Icon: SparkleIcon },
      { to: '/calculators', text: 'Calculators', Icon: CalculatorIcon },
      { to: '/shops', text: 'Shop Deals', Icon: InboxIcon },
      { to: '/my-methods', text: 'My Methods', Icon: EditIcon },
    ],
  },
];

if (import.meta.env.DEV) {
  NAV_SECTIONS.push({
    label: 'Dev',
    items: [
      { to: '/mockups', text: 'Mockups', Icon: SparkleIcon },
      { to: '/components', text: 'Components', Icon: SparkleIcon },
    ],
  });
}

function Dashboard({ children }) {
  const { theme, toggleTheme } = useTheme();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);

  // ESC closes the drawer; nav clicks close it too (see onClick below).
  useEffect(() => {
    if (!drawerOpen) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setDrawerOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen]);

  return (
    <div className={`dashboard${drawerOpen ? ' drawer-open' : ''}`}>
      {/* Mobile top bar — visible at narrow widths where the sidebar is a drawer */}
      <header className="mobile-topbar">
        <button
          type="button"
          className="menu-toggle"
          onClick={() => setDrawerOpen((open) => !open)}
          aria-expanded={drawerOpen}
          aria-controls="app-sidebar"
          aria-label={drawerOpen ? 'Close navigation menu' : 'Open navigation menu'}
        >
          {drawerOpen ? <XIcon size={20} /> : <MenuIcon size={20} />}
        </button>
        <span className="mobile-wordmark">
          <CoinsIcon size={18} className="wordmark-icon" />
          <span className="wordmark-text">
            RS <em>Calc</em>
          </span>
        </span>
      </header>

      {drawerOpen && (
        <div
          className="sidebar-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setDrawerOpen(false);
          }}
          aria-hidden="true"
        />
      )}

      <aside className="sidebar" id="app-sidebar">
        <div className="sidebar-header">
          <span className="wordmark">
            <CoinsIcon size={26} className="wordmark-icon" />
            <span className="wordmark-text">
              RS <em>Calc</em>
            </span>
          </span>
          <span className="wordmark-sub">RuneScape money tools</span>
        </div>

        <nav className="sidebar-nav" aria-label="Main navigation">
          <button
            type="button"
            className="nav-item global-search-trigger"
            onClick={() => setGlobalSearchOpen(true)}
            aria-label="Quick find"
            aria-keyshortcuts="Control+K"
          >
            <span className="nav-icon">
              <SearchIcon size={20} />
            </span>
            <span className="nav-text">Quick find</span>
            <kbd className="nav-shortcut" aria-hidden="true">Ctrl K</kbd>
          </button>
          {NAV_SECTIONS.map((section, sectionIndex) => (
            <React.Fragment key={sectionIndex}>
              {section.label && (
                <div className="nav-group-label" aria-hidden="true">
                  {section.label}
                </div>
              )}
              {section.items.map(({ to, text, Icon }) => (
                <NavLink
                  key={to}
                  to={to}
                  aria-label={text}
                  className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}
                  onClick={() => setDrawerOpen(false)}
                >
                  <span className="nav-icon">
                    <Icon size={20} />
                  </span>
                  <span className="nav-text">{text}</span>
                </NavLink>
              ))}
            </React.Fragment>
          ))}
        </nav>

        <div className="sidebar-footer">
          <NavLink
            to="/settings"
            className={({ isActive }) => `settings-link${isActive ? ' active' : ''}`}
            onClick={() => setDrawerOpen(false)}
          >
            <span className="settings-icon"><SettingsIcon size={18} /></span>
            <span className="settings-text">Settings</span>
          </NavLink>
          <button
            type="button"
            className="theme-toggle"
            onClick={toggleTheme}
            aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
          >
            <span className="theme-icon">{theme === 'light' ? <MoonIcon size={18} /> : <SunIcon size={18} />}</span>
            <span className="theme-text">{theme === 'light' ? 'Dark Mode' : 'Light Mode'}</span>
          </button>
        </div>
      </aside>

      <main className="main-content">{children}</main>

      <GlobalSearch open={globalSearchOpen} onOpenChange={setGlobalSearchOpen} />
    </div>
  );
}

export default Dashboard;
