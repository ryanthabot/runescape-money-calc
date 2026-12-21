import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

export const LAYOUT_STORAGE_KEY = 'runescape-calc-layout';
export const DEFAULT_LAYOUT = 'cards';

// The three design directions the owner chose on 2026-12-17 (see the vision,
// Goal 4). Every layout arranges the same markup; none changes wording. The
// descriptions are the Settings page's, under each layout's preview (section
// 6.20): one line that says what a page looks like in it.
export const LAYOUTS = [
  { id: 'cards', label: 'Cards', description: 'A hero card and a card grid.' },
  { id: 'ledger', label: 'Ledger', description: 'Dense tables with every row on one line.' },
  { id: 'panels', label: 'Panels', description: 'A multi-column dashboard of panels.' },
];

export const LAYOUT_IDS = LAYOUTS.map((layout) => layout.id);

export function normaliseLayout(value) {
  return LAYOUT_IDS.includes(value) ? value : DEFAULT_LAYOUT;
}

// Vite finds the arrangement stylesheets at build time. The default layout is
// part of the initial bundle; the others are fetched the first time they are
// chosen. A later issue adds a file under styles/layouts/<layout>/ and no
// shared file needs editing.
import.meta.glob('../styles/layouts/cards/*.css', { eager: true });
const lazyLayoutStyles = import.meta.glob([
  '../styles/layouts/*/*.css',
  '!../styles/layouts/cards/*.css',
]);

const loadedLayouts = new Set([DEFAULT_LAYOUT]);

function loadLayoutStyles(layout) {
  if (loadedLayouts.has(layout)) return Promise.resolve();
  const loaders = Object.entries(lazyLayoutStyles)
    .filter(([path]) => path.includes(`/layouts/${layout}/`))
    .map(([, load]) => load());
  return Promise.all(loaders).then(() => {
    loadedLayouts.add(layout);
  });
}

const LayoutContext = createContext();

export function LayoutProvider({ children }) {
  const [layout, setLayoutState] = useState(() =>
    normaliseLayout(localStorage.getItem(LAYOUT_STORAGE_KEY))
  );
  // The layout the user asked for last: a slow stylesheet load must not apply
  // an older choice over a newer one.
  const requested = useRef(layout);

  useEffect(() => {
    requested.current = layout;
    let cancelled = false;
    const apply = () => {
      if (cancelled || requested.current !== layout) return;
      document.documentElement.setAttribute('data-layout', layout);
    };
    if (loadedLayouts.has(layout)) {
      apply();
    } else {
      loadLayoutStyles(layout).then(apply);
    }
    return () => {
      cancelled = true;
    };
  }, [layout]);

  const setLayout = useCallback((next) => {
    if (!LAYOUT_IDS.includes(next)) return;
    localStorage.setItem(LAYOUT_STORAGE_KEY, next);
    setLayoutState(next);
  }, []);

  return (
    <LayoutContext.Provider value={{ layout, setLayout, layouts: LAYOUTS }}>
      {children}
    </LayoutContext.Provider>
  );
}

export function useLayout() {
  const context = useContext(LayoutContext);
  if (context === undefined) {
    throw new Error('useLayout must be used within a LayoutProvider');
  }
  return context;
}

// The layout a shared part renders in (Section picks its container by it):
// the shell's, or the default where there is no shell — a part rendered on
// its own, as a component test does. Like useMarketStatus in DataStatus.js,
// which answers an idle status outside the shell.
export function useAppLayout() {
  return useContext(LayoutContext)?.layout ?? DEFAULT_LAYOUT;
}
