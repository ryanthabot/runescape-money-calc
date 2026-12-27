// Builds frontend/dist. Runs at the start of the backend's webServer command
// (playwright.config.js: `node e2e/build-frontend.js && node e2e/server.js`),
// so EVERY entry path — the test:e2e script, a bare `npx playwright test`, CI —
// builds before the backend mounts the folder: e2e/server.js serves its
// static frontend only when frontend/dist exists at its startup. The build
// cannot live in global setup: this Playwright version starts the config's
// top-level web servers as plugins BEFORE global setup (runner: plugins are
// set up in createPluginSetupTasks, ahead of the globalSetup task), so a build
// there lands too late on a fresh checkout — the backend boots without dist,
// never serves it, and the built-bundle spec fails against JSON 404s (found on
// CI, run 52137357300). Nor in the test:e2e script alone: that covers only the
// runs started through npm, and a bare `npx playwright test` against a dist
// left by an earlier run (another branch, yesterday) would browse that stale
// bundle silently while the suite stays green (#1257). Rebuilt every run: a
// stale bundle would test yesterday's code. The build is the run's one Vite
// build (~15s), paid once instead of per test — web servers start once per run.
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
