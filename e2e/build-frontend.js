// Builds frontend/dist once per run, before Playwright starts at all: the
// backend (e2e/server.js) mounts its static frontend only when the folder
// exists at its startup, and this Playwright version starts the config's
// top-level web servers as plugins BEFORE global setup (runner: plugins are
// set up in createPluginSetupTasks, ahead of the globalSetup task). A build
// in global-setup therefore lands too late on a fresh checkout: the backend
// boots without dist, never serves it, and the built-bundle spec fails
// against JSON 404s (found on CI, run 52137357300). Living here — the
// test:e2e script runs this before `playwright test` — every web server
// sees the folder. Rebuilt every run: a stale bundle would test yesterday's
// code. The build is the run's one Vite build (~15s), paid once instead of
// per test.
//
// A bare `npx playwright test ...` skips this step and uses the last build;
// the built-bundle spec's beforeAll names a missing or unserved bundle
// instead of failing with confusing page timeouts.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const viteBin = path.join(__dirname, '..', 'frontend', 'node_modules', 'vite', 'bin', 'vite.js');
if (!fs.existsSync(viteBin)) {
  console.error(
    `frontend/node_modules is missing (${viteBin}) — the e2e suite builds the frontend; run npm install --prefix frontend first`
  );
  process.exit(1);
}

const started = Date.now();
try {
  execFileSync(process.execPath, [viteBin, 'build'], {
    cwd: path.join(__dirname, '..', 'frontend'),
    stdio: 'inherit',
    // An inherited VITE_API_URL (a developer's shell export) would bake an
    // absolute API address into the bundle; empty keeps the built app on the
    // relative base, so its calls land on the origin serving the page —
    // here the backend itself, as in the packaged app.
    env: { ...process.env, VITE_API_URL: '' },
    windowsHide: true,
  });
} catch (error) {
  console.error(`The e2e frontend build failed: ${error.message}`);
  process.exit(error.status ?? 1);
}
console.log(`[e2e] built frontend/dist in ${((Date.now() - started) / 1000).toFixed(1)}s`);
