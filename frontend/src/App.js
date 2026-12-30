import React, { Suspense } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import Dashboard from './components/Dashboard';
import Search from './pages/Search';
import SavedItems from './pages/SavedItems';
import Watchlist from './pages/Watchlist';
import Alerts from './pages/Alerts';
import FrequentItems from './pages/FrequentItems';
import Collections from './pages/Collections';
import CollectionDetail from './pages/CollectionDetail';
import Methods from './pages/Methods';
import Guides from './pages/Guides';
import Screener from './pages/Screener';
import HighAlch from './pages/HighAlch';
import Calculators from './pages/Calculators';
import ShopDeals from './pages/ShopDeals';
import News from './pages/News';
import MyMethods from './pages/MyMethods';
import ShareImport from './pages/ShareImport';
import Trades from './pages/Trades';
import Settings from './pages/Settings';
import { useTheme } from './context/ThemeContext';
import './styles/App.css';

const Mockups = import.meta.env.DEV
  ? React.lazy(() => import('./mockups/Mockups'))
  : null;
const SharedComponents = import.meta.env.DEV
  ? React.lazy(() => import('./dev/Components'))
  : null;
const DataTableShowcase = import.meta.env.DEV
  ? React.lazy(() => import('./dev/DataTable'))
  : null;

function App() {
  const { theme } = useTheme();

  return (
    <div className={`app ${theme}`}>
      <Dashboard>
        <Routes>
          <Route path="/" element={<Navigate to="/search" replace />} />
          <Route path="/search" element={<Search />} />
          <Route path="/saved" element={<SavedItems />} />
          <Route path="/watchlist" element={<Watchlist />} />
          <Route path="/alerts" element={<Alerts />} />
          <Route path="/frequent" element={<FrequentItems />} />
          <Route path="/collections" element={<Collections />} />
          <Route path="/collections/:id" element={<CollectionDetail />} />
          <Route path="/methods" element={<Methods />} />
          <Route path="/guides" element={<Guides />} />
          <Route path="/screener" element={<Screener />} />
          <Route path="/alch" element={<HighAlch />} />
          <Route path="/calculators" element={<Calculators />} />
          <Route path="/shops" element={<ShopDeals />} />
          <Route path="/news" element={<News />} />
          <Route path="/my-methods" element={<MyMethods />} />
          <Route path="/share" element={<ShareImport />} />
          <Route path="/trades" element={<Trades />} />
          <Route path="/settings" element={<Settings />} />
          {import.meta.env.DEV && Mockups && (
            <>
              <Route path="/mockups" element={<Suspense fallback={<div className="loading">Loading mockups…</div>}><Mockups /></Suspense>} />
              <Route path="/mockups/:direction" element={<Suspense fallback={<div className="loading">Loading mockups…</div>}><Mockups /></Suspense>} />
              <Route path="/mockups/:direction/:screen" element={<Suspense fallback={<div className="loading">Loading mockups…</div>}><Mockups /></Suspense>} />
            </>
          )}
          {import.meta.env.DEV && SharedComponents && (
            <>
              <Route path="/components" element={<Suspense fallback={<div className="loading">Loading components…</div>}><SharedComponents /></Suspense>} />
              <Route path="/dev/components" element={<Suspense fallback={<div className="loading">Loading components…</div>}><SharedComponents /></Suspense>} />
              <Route path="/components/data-table" element={<Suspense fallback={<div className="loading">Loading data table…</div>}><DataTableShowcase /></Suspense>} />
            </>
          )}
          <Route path="*" element={<div className="not-found">Page not found</div>} />
        </Routes>
      </Dashboard>
    </div>
  );
}

export default App;