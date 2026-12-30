const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

// Import routes
const searchRoutes = require('./routes/search');
const pricesRoutes = require('./routes/prices');
const savedItemsRoutes = require('./routes/savedItems');
const itemNicknamesRoutes = require('./routes/itemNicknames');
const tradesRoutes = require('./routes/trades');
const frequentItemsRoutes = require('./routes/frequentItems');
const collectionsRoutes = require('./routes/collections');
const methodsRoutes = require('./routes/methods');
const guidesRoutes = require('./routes/guides');
const marketRoutes = require('./routes/market');
const offerHintRoutes = require('./routes/offerHint');
const marketArchiveRoutes = require('./routes/marketArchive');
const marketSeasonalRoutes = require('./routes/marketSeasonal');
const shopsRoutes = require('./routes/shops');
const dropsRoutes = require('./routes/drops');
const archaeologyRoutes = require('./routes/archaeology');
const disassemblyRoutes = require('./routes/disassembly');
const bonusesRoutes = require('./routes/bonuses');
const newsRoutes = require('./routes/news');
const farmingSeedsRoutes = require('./routes/farmingSeeds');
const cookingRoutes = require('./routes/cooking');
const itemSourcesRoutes = require('./routes/itemSources');
const calculatorsRoutes = require('./routes/calculators');
const buyPlanRoutes = require('./routes/buyPlan');
const watchlistRoutes = require('./routes/watchlist');
const priceAlertsRoutes = require('./routes/priceAlerts');
const profileRoutes = require('./routes/profile');
const portfolioRoutes = require('./routes/portfolio');
const storageRoutes = require('./routes/storage');
const { startPoller } = require('./services/poller');
const { startBackfill } = require('./services/backfill');
const { startWikiRefresh } = require('./services/wikiRefresh');
const { startLiveRefresh } = require('./services/livePrices');
const { warmStatsMap } = require('./services/marketStore');

// Import database initialization
const { initializeDatabase, getDbPath } = require('./models/database');
// Idempotent wiki-identity column step (SQLite has no ADD COLUMN IF NOT
// EXISTS). Wrap getDatabase so every caller — including routes opened before
// any harvest/seeding — sees the columns and unique index.
const { ensureMethodColumns } = require('./services/methodsSeed');
const { ensureReviewColumns } = require('./services/reviewLedger');
const __origGetDatabase = require('./models/database').getDatabase;
require('./models/database').getDatabase = function patchedGetDatabase() {
  const db = __origGetDatabase();
  try { ensureMethodColumns(db); } catch { /* best effort */ }
  try { ensureReviewColumns(db); } catch { /* best effort */ }
  return db;
};

// Serve the built frontend (production/desktop mode) when it exists. In dev
// the Vite dev server (port 5173) handles the UI instead.
const FRONTEND_DIST = path.join(__dirname, '../../frontend/dist');

const app = express();
const PORT = process.env.PORT || 3003;
// Bind loopback only by default — this is a single-user local app, no auth
const HOST = process.env.RS_CALC_HOST || '127.0.0.1';

// CORS allow-list: local dev servers plus any extras from RS_CALC_ALLOWED_ORIGIN
const allowedOrigins = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:3000',
  'http://127.0.0.1:3003',
  ...(process.env.RS_CALC_ALLOWED_ORIGIN
    ? process.env.RS_CALC_ALLOWED_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean)
    : [])
];

// Local API guard: this is a single-user loopback app, so it only answers
// requests addressed to itself and refuses cross-site writes before any route
// or body parser runs. Browsers send no preflight for a plain form post, so
// checking Origin here is what stops a web page in the player's browser from
// driving the API.
const ALLOWED_HOST = /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/i;

function localApiGuard(req, res, next) {
  const host = req.headers.host;
  if (typeof host !== 'string' || !ALLOWED_HOST.test(host)) {
    return res.status(403).json({
      error: { message: 'Forbidden: unexpected Host header', status: 403 }
    });
  }

  // Reads never mutate user data; every other method must come from the app
  // itself (its own origin) or an allow-listed development origin. A missing
  // Origin (tests, command-line tools) is not a browser request and passes.
  const method = req.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    const origin = req.headers.origin;
    if (origin !== undefined) {
      const ownOrigin = `http://${host.toLowerCase()}`;
      if (origin !== ownOrigin && !allowedOrigins.includes(origin)) {
        return res.status(403).json({
          error: { message: 'Forbidden: cross-site request', status: 403 }
        });
      }
    }
  }

  next();
}

// Middleware
app.use(localApiGuard);
app.use(cors({ origin: allowedOrigins }));
app.use(express.json());

// Routes
app.use('/api/search', searchRoutes);
app.use('/api/prices', pricesRoutes);
app.use('/api/saved_items', savedItemsRoutes);
app.use('/api/item_nicknames', itemNicknamesRoutes);
app.use('/api/trades', tradesRoutes);
app.use('/api/trade_log', tradesRoutes);
app.use('/api/tradelog', tradesRoutes);
app.use('/api/frequent_items', frequentItemsRoutes);
app.use('/api/collections', collectionsRoutes);
app.use('/api/methods', methodsRoutes);
app.use('/api/guides', guidesRoutes);
app.use('/api/shops', shopsRoutes);
app.use('/api/drops', dropsRoutes);
app.use('/api/archaeology', archaeologyRoutes);
app.use('/api/disassembly', disassemblyRoutes);
app.use('/api/bonuses', bonusesRoutes);
app.use('/api/news', newsRoutes);
app.use('/api/farming', farmingSeedsRoutes);
app.use('/api/cooking', cookingRoutes);
app.use('/api/items', itemSourcesRoutes);
app.use('/api/market/offer_hint', offerHintRoutes);
app.use('/api/market', marketRoutes);
// Live-price archive reads (schema 013) in their own router, so market.js
// stays exactly the daily-history surface it is on master.
app.use('/api/market/archive', marketArchiveRoutes);
// Seasonal patterns: the shipped event calendar and, per item, its track
// record from the archive above. Read-only, no migration.
app.use('/api/market/seasonal', marketSeasonalRoutes);
app.use('/api/calculators', calculatorsRoutes);
app.use('/api/buy_plan', buyPlanRoutes);
app.use('/api/watchlist', watchlistRoutes);
// Price alerts (Goal 6): the player's own alert rules, evaluated by the
// poller after each hourly snapshot (services/priceAlerts.js).
app.use('/api/price_alerts', priceAlertsRoutes);
app.use('/api/profile', profileRoutes);
app.use('/api/portfolio', portfolioRoutes);
// Where the app keeps the player's own data (the Settings page's backup
// note): one read-only route, no upstream call.
app.use('/api/storage', storageRoutes);

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'Runescape Calc API is running' });
});

// Static frontend + SPA fallback (production/desktop mode only)
if (fs.existsSync(FRONTEND_DIST)) {
  app.use(express.static(FRONTEND_DIST));
  app.get(/^\/(?!api\/).*/, (req, res) => {
    res.sendFile(path.join(FRONTEND_DIST, 'index.html'));
  });
}

// Unknown routes get JSON 404s
app.use((req, res) => {
  res.status(404).json({
    error: {
      message: 'Not found',
      status: 404
    }
  });
});

// Error handling middleware: log the full error server-side; classify
// upstream failures (ECONNABORTED -> 504, request-without-response -> 502);
// never leak internal error messages for 500s.
// eslint-disable-next-line no-unused-vars -- Express only treats a four-argument handler as an error handler.
app.use((err, req, res, next) => {
  console.error('Error:', err);

  let status = err.status;
  let message;
  if (status) {
    message = err.message;
    // A path param whose percent-escapes are invalid (a raw "%" in the URL)
    // is rejected by Express's router before any route runs, carrying its own
    // URIError ("Failed to decode param '...'") with status 400. The answer
    // stays 400 — the request path is malformed — but in the app's own
    // words, never the framework's.
    if (status === 400 && err instanceof URIError) {
      message = 'Malformed URL encoding in the request path';
    }
  } else if (err.code === 'ECONNABORTED') {
    status = 504;
    message = 'Upstream request timed out';
  } else if (err.request || err.response) {
    status = 502;
    message = 'Upstream service unavailable';
  } else {
    status = 500;
    message = 'Internal server error';
  }

  res.status(status).json({
    error: {
      message,
      status
    }
  });
});

// Initialize database and start server. Accepts overrides so the Electron
// main process can pick its own port and await readiness; returns the
// http.Server. Only CLI invocation exits the process on failure.
function startServer(options = {}) {
  const port = options.port ?? PORT;
  const host = options.host || HOST;
  initializeDatabase();
  try { ensureMethodColumns(require('./models/database').getDatabase()); } catch { /* best effort */ }
  try { ensureReviewColumns(require('./models/database').getDatabase()); } catch { /* best effort */ }
  // The market stats map is request-independent: build it off the request
  // path now, so the first Screener/High Alch/summary view after a restart
  // serves it (or joins it) instead of paying the whole cold scan itself.
  warmStatsMap(require('./models/database').getDatabase());
  startPoller(); // background market snapshots (hourly, unref'd timers)
  startBackfill(); // bootstrap 90-day history after the first snapshot (unref'd)
  startWikiRefresh(); // re-harvest / re-sync stale wiki content in the background
  startLiveRefresh(); // the reported-trade feed's idle 15-minute refresh (unref'd; reads refresh it faster in use)
  const dbPath = getDbPath();
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, () => {
      console.log(`Runescape Calc API server running on http://${host}:${server.address().port}`);
      console.log(`Database: ${dbPath}`);
      resolve(server);
    });
    server.on('error', reject);
  });
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error('Failed to start server:', error);
    process.exit(1);
  });
}

module.exports = app;
module.exports.startServer = startServer;



