import { useState, useEffect, useRef } from 'react';
import { NavLink } from 'react-router-dom';
import { useTheme } from '../context/ThemeContext';
import {
  CoinsIcon, SearchIcon, StarIcon, ClockIcon, FolderIcon, BookIcon, EyeIcon,
  BellIcon, TrendIcon, SparkleIcon, EditIcon, MoonIcon, SunIcon, MenuIcon, XIcon, InboxIcon,
  SettingsIcon, CalculatorIcon, SwapIcon, NewsIcon
} from './icons';
import GlobalSearch from './GlobalSearch';
import DataStatus, {
  DataStatusSkeleton,
  MarketStatusProvider,
  archiveCaptureState,
  describeArchiveCoverage,
  statusUpdatedAt,
  useMarketStatus
} from './DataStatus';
import '../styles/Dashboard.css';

// The navigation, grouped by the question a player brings with them — the
// vision's three: what is it worth, how do I make money, how am I doing. Each
// group is one line of work; the label is small, so the items carry the width.
// A layout never reorders or renames these (docs/design/direction.md).
const NAV_SECTIONS = [
  {
    label: 'Market',
    items: [
      { to: '/search', text: 'Search', Icon: SearchIcon },
      { to: '/screener', text: 'Screener', Icon: TrendIcon },
      { to: '/alch', text: 'High Alch', Icon: SparkleIcon },
      { to: '/shops', text: 'Shop Deals', Icon: InboxIcon },
      { to: '/news', text: 'News & updates', Icon: NewsIcon },
    ],
  },
  {
    label: 'Money making',
    items: [
      { to: '/methods', text: 'Methods', Icon: CoinsIcon },
      { to: '/guides', text: 'Guides', Icon: BookIcon },
      { to: '/calculators', text: 'Calculators', Icon: CalculatorIcon },
      { to: '/my-methods', text: 'My Methods', Icon: EditIcon },
    ],
  },
  {
    label: 'Yours',
    items: [
      { to: '/saved', text: 'Saved', Icon: StarIcon },
      { to: '/watchlist', text: 'Watchlist', Icon: EyeIcon },
      { to: '/alerts', text: 'Alerts', Icon: BellIcon },
      { to: '/frequent', text: 'Frequent', Icon: ClockIcon },
      { to: '/collections', text: 'Collections', Icon: FolderIcon },
      { to: '/trades', text: 'Trades', Icon: SwapIcon },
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

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

// True while a modal dialog — the shared Modal (ConfirmModal included) or the
// Quick find palette, both carrying aria-modal — is open somewhere above the
// page. While one is up it owns the keyboard: the drawer's window listeners
// must not also act on the same Escape or Tab, or dismissing the dialog would
// dismiss the drawer behind it too (issue #1172). The drawer itself is never
// aria-modal, so it never matches its own gate.
function modalAboveOpen() {
  return document.querySelector('[aria-modal="true"]') != null;
}

// Below 1025px the sidebar is the off-canvas drawer (Dashboard.css); above it
// the navigation is permanent, so it must stay focusable and never trap the
// focus. jsdom has no matchMedia, and its tests exercise the drawer, so there
// it counts as one.
const DRAWER_QUERY = '(max-width: 1024px)';

function useDrawerMode() {
  const [drawerMode, setDrawerMode] = useState(
    () => typeof window.matchMedia !== 'function' || window.matchMedia(DRAWER_QUERY).matches
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia(DRAWER_QUERY);
    const onChange = (e) => setDrawerMode(e.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return drawerMode;
}

function Dashboard({ children }) {
  const { theme, toggleTheme } = useTheme();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const drawerMode = useDrawerMode();
  const sidebarRef = useRef(null);
  const menuToggleRef = useRef(null);
  const mainRef = useRef(null);
  const drawerWasOpen = useRef(false);
  const drawerCloseReason = useRef(null);

  // A navigation close (a nav link clicked) hands the focus to the page; any
  // other close is a dismiss, back to the toggle that opened it.
  const closeDrawer = (reason) => {
    drawerCloseReason.current = reason;
    setDrawerOpen(false);
  };

  // Opening the drawer takes the focus into it; closing hands it back to the
  // toggle that opened it, never to an element the drawer hid (issue #1132) —
  // unless a nav link closed it: that was a navigation, so the focus follows
  // the user into the page (issue #1172).
  useEffect(() => {
    const reason = drawerCloseReason.current;
    drawerCloseReason.current = null;
    if (drawerOpen) {
      sidebarRef.current?.querySelector(FOCUSABLE)?.focus();
    } else if (drawerWasOpen.current) {
      if (reason === 'navigate') {
        mainRef.current?.focus();
      } else {
        menuToggleRef.current?.focus();
      }
    }
    drawerWasOpen.current = drawerOpen;
  }, [drawerOpen]);

  // ESC closes the drawer; nav clicks close it too (see onClick below). While
  // it is open Tab and Shift+Tab cycle inside it, so the page behind the
  // drawer is never reached from the keyboard. None of this runs while a
  // modal dialog or the palette is open above the drawer: that surface owns
  // the key, and the drawer behind it keeps still (issue #1172). The listener
  // sits in the capture phase on purpose: the gate must read the DOM before
  // anything closes a dialog — React commits a modal's close during this very
  // event's dispatch (its Escape handler rides the portal container), so by
  // the time a bubble listener on window runs, the dialog can already be
  // gone. Capture on window is the first look at the key, before React's
  // handler and before the palette's own listener, whatever their order.
  useEffect(() => {
    if (!drawerOpen) return undefined;
    const onKey = (e) => {
      if (modalAboveOpen()) return;
      if (e.key === 'Escape') {
        setDrawerOpen(false);
        return;
      }
      if (e.key !== 'Tab' || !drawerMode) return;
      const sidebar = sidebarRef.current;
      if (!sidebar) return;
      const focusables = Array.from(sidebar.querySelectorAll(FOCUSABLE));
      if (focusables.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey) {
        if (document.activeElement === first || document.activeElement === sidebar) {
          e.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [drawerOpen, drawerMode]);

  // The dark theme is on, so the button offers the light one, and the reverse.
  const nextThemeLabel = theme === 'light' ? 'Dark Mode' : 'Light Mode';

  return (
    <MarketStatusProvider>
      <div className={`dashboard${drawerOpen ? ' drawer-open' : ''}`}>
        {/* Keyboard users jump past the navigation in one stop. */}
        <a className="skip-link" href="#main-content">
          Skip to content
        </a>

        {/* Mobile top bar — visible at narrow widths where the sidebar is a drawer */}
        <header className="mobile-topbar">
          <button
            ref={menuToggleRef}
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
            <span className="wordmark-mark" aria-hidden="true">
              <CoinsIcon size={16} />
            </span>
            <span className="wordmark-text">
              RS <em>Calc</em>
            </span>
          </span>
        </header>

        {drawerOpen && (
          <div
            className="sidebar-backdrop"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) {
                // The default mousedown would move focus to <body> and blur
                // the toggle the close effect just focused — a dismiss close
                // hands focus back to the toggle (#1132), so it is cancelled.
                e.preventDefault();
                setDrawerOpen(false);
              }
            }}
            aria-hidden="true"
          />
        )}

        {/* In drawer mode a closed sidebar is inert: off-screen means out of
            the tab order and the accessibility tree (issue #1132). At desktop
            width it is the permanent navigation and always available. */}
        <aside
          className="sidebar"
          id="app-sidebar"
          ref={sidebarRef}
          inert={drawerMode && !drawerOpen ? '' : undefined}
        >
          <div className="sidebar-header">
            <span className="wordmark">
              <span className="wordmark-mark" aria-hidden="true">
                <CoinsIcon size={18} />
              </span>
              <span className="wordmark-text">
                RS <em>Calc</em>
              </span>
            </span>
            <span className="wordmark-sub">RuneScape money tools</span>
          </div>

          <div className="sidebar-quick-find">
            <button
              type="button"
              className="quick-find"
              onClick={() => setGlobalSearchOpen(true)}
              title="Search items, methods and guides"
              aria-keyshortcuts="Control+K"
            >
              <SearchIcon size={16} className="quick-find-icon" />
              <span className="quick-find-text">Quick find</span>
              <kbd className="nav-shortcut" aria-hidden="true">Ctrl K</kbd>
            </button>
          </div>

          <nav className="sidebar-nav" aria-label="Main navigation">
            {NAV_SECTIONS.map((section) => (
              <div className="nav-group" key={section.label}>
                <div className="nav-group-label">{section.label}</div>
                {section.items.map(({ to, text, Icon }) => (
                  <NavLink
                    key={to}
                    to={to}
                    className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}
                    onClick={() => closeDrawer('navigate')}
                  >
                    <span className="nav-icon">
                      <Icon size={18} />
                    </span>
                    <span className="nav-text">{text}</span>
                  </NavLink>
                ))}
              </div>
            ))}
          </nav>

          <div className="sidebar-footer">
            {/* The app's data status, once for every page: it sits above
                Settings, so the footer reads "how fresh, where to change it". */}
            <div className="sidebar-status">
              <ShellDataStatus />
            </div>
            <NavLink
              to="/settings"
              className={({ isActive }) => `nav-item nav-item--footer${isActive ? ' active' : ''}`}
              onClick={() => closeDrawer('navigate')}
            >
              <span className="nav-icon">
                <SettingsIcon size={18} />
              </span>
              <span className="nav-text">Settings</span>
            </NavLink>
            <button
              type="button"
              className="nav-item nav-item--footer theme-toggle"
              onClick={toggleTheme}
              aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
            >
              <span className="nav-icon">
                {theme === 'light' ? <MoonIcon size={18} /> : <SunIcon size={18} />}
              </span>
              <span className="nav-text">{nextThemeLabel}</span>
            </button>
          </div>
        </aside>

        <main ref={mainRef} className="main-content" id="main-content" tabIndex={-1}>
          {children}
        </main>

        <GlobalSearch open={globalSearchOpen} onOpenChange={setGlobalSearchOpen} />
      </div>
    </MarketStatusProvider>
  );
}

// The shell's chips: the age of the app's prices as a whole, from the status
// the provider reads, and beside it the app's own archive capture, aged by its
// own last success so a history that has gone quiet shows even when nothing
// else failed. The archive chip carries its coverage in words as its tooltip
// (issue #1475) — how far back it reaches and how much it holds — so Goal 9's
// "a month of use" can be read off the chip; no coverage object (an older
// backend), no tooltip. It says so — never a made-up age — when the status
// itself could not be read.
function ShellDataStatus() {
  const { state, status } = useMarketStatus();
  if (state === 'loading') return <DataStatusSkeleton />;
  const archive = archiveCaptureState(status);
  return (
    <>
      <DataStatus
        unavailable={state !== 'ready' || status == null}
        updatedAt={statusUpdatedAt(status)}
        failed={Boolean(status?.last_refresh_failed)}
      />
      {archive != null && (
        <DataStatus
          label="Archive"
          updatedAt={archive.updatedAt}
          failed={archive.failed}
          title={describeArchiveCoverage(status?.archive) || undefined}
        />
      )}
    </>
  );
}

export default Dashboard;
