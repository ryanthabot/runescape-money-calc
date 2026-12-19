const fs = require('fs');
const { defineConfig, devices } = require('@playwright/test');
const { dataDir, isOwner } = require('./e2e/data-dir');
const { resolvePorts } = require('./e2e/ports');

// Pin the run's throwaway data directory for every child of this process
// (workers included), the way resolvePorts pins the probed ports: the config
// is loaded again in each worker, and without the pin a worker would resolve
// a different pid-derived directory from the one the backend was started
// with. Specs that open the database directly (seeding rows through the
// app's own models) read E2E_DATA_DIR so they land in the right file.
if (!process.env.E2E_DATA_DIR) process.env.E2E_DATA_DIR = dataDir;

// Every run gets its own free ports so concurrent suites (another checkout,
// another agent) never share servers; E2E_BACKEND_PORT/E2E_FRONTEND_PORT pin
// them when needed. The Vite origin is not in the backend's default CORS
// allow-list, so it is passed through RS_CALC_ALLOWED_ORIGIN.
const { backendPort: BACKEND_PORT, frontendPort: FRONTEND_PORT, backendUrl: BACKEND_URL, frontendUrl: FRONTEND_URL } =
  resolvePorts();

// The process that derived the directory removes it as the runner exits,
// once Playwright has stopped the web servers that hold the SQLite files.
// A worker (or an externally set E2E_DATA_DIR) is never the owner.
if (isOwner) {
  process.on('exit', () => {
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch (error) {
      console.warn(`Could not remove the E2E data directory ${dataDir}:`, error.message);
    }
  });
}

module.exports = defineConfig({
  testDir: './e2e',
  // One shared throwaway backend and database: the flows run in order.
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  globalSetup: require.resolve('./e2e/global-setup'),
  use: {
    baseURL: FRONTEND_URL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      // e2e/server.js starts the real backend with every upstream request
      // intercepted from fixtures.
      command: 'node e2e/server.js',
      url: `${BACKEND_URL}/api/health`,
      timeout: 60_000,
      reuseExistingServer: false,
      env: {
        PORT: String(BACKEND_PORT),
        RS_CALC_HOST: '127.0.0.1',
        RS_CALC_DATA_DIR: dataDir,
        RS_CALC_ALLOWED_ORIGIN: FRONTEND_URL,
      },
    },
    {
      // The same Vite dev server a developer runs, pointed at the test backend.
      command: `npm run dev --prefix frontend -- --port ${FRONTEND_PORT} --strictPort`,
      url: FRONTEND_URL,
      timeout: 60_000,
      reuseExistingServer: false,
      env: {
        VITE_API_URL: BACKEND_URL,
      },
    },
  ],
});
