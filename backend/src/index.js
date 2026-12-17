const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

// Import routes
const searchRoutes = require('./routes/search');
const pricesRoutes = require('./routes/prices');
const savedItemsRoutes = require('./routes/savedItems');
const frequentItemsRoutes = require('./routes/frequentItems');
const collectionsRoutes = require('./routes/collections');
const methodsRoutes = require('./routes/methods');
const guidesRoutes = require('./routes/guides');
const marketRoutes = require('./routes/market');
const shopsRoutes = require('./routes/shops');
const { startPoller } = require('./services/poller');
const { startBackfill } = require('./services/backfill');

// Import database initialization
const { initializeDatabase, getDbPath } = require('./models/database');
// Idempotent wiki-identity column step (SQLite has no ADD COLUMN IF NOT
// EXISTS). Wrap getDatabase so every caller — including routes opened before
// any harvest/seeding — sees the columns and unique index.
const { ensureMethodColumns } = require('./services/methodsSeed');
const __origGetDatabase = require('./models/database').getDatabase;
require('./models/database').getDatabase = function patchedGetDatabase() {
  const db = __origGetDatabase();
  try { ensureMethodColumns(db); } catch (e) { /* best effort */ }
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

// Middleware
app.use(cors({ origin: allowedOrigins }));
app.use(express.json());

// Routes
app.use('/api/search', searchRoutes);
app.use('/api/prices', pricesRoutes);
app.use('/api/saved_items', savedItemsRoutes);
app.use('/api/frequent_items', frequentItemsRoutes);
app.use('/api/collections', collectionsRoutes);
app.use('/api/methods', methodsRoutes);
app.use('/api/guides', guidesRoutes);
app.use('/api/shops', shopsRoutes);
app.use('/api/market', marketRoutes);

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
app.use((err, req, res, next) => {
  console.error('Error:', err);

  let status = err.status;
  let message;
  if (status) {
    message = err.message;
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
  try { ensureMethodColumns(require('./models/database').getDatabase()); } catch (e) { /* best effort */ }
  startPoller(); // background market snapshots (hourly, unref'd timers)
  startBackfill(); // bootstrap 90-day history after the first snapshot (unref'd)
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
