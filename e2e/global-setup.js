const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { dataDir } = require('./data-dir');

// Builds frontend/dist once per run, before the web servers start: the
// backend (e2e/server.js) mounts its static frontend only when the folder
// exists at its startup, so the built-bundle spec (built-bundle-interop.spec.js)
// browses the real production bundle served by the real backend — the packaged
// app's own shape. Every other spec keeps browsing the Vite dev server the
// config launches and never sees this.
//
// Rebuilt every run: a stale bundle would test yesterday's code. The build is
// the run's one Vite build (~15s), paid once instead of per test.
function buildFrontendBundle() {
  const viteBin = path.join(__dirname, '..', 'frontend', 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(viteBin)) {
    throw new Error(
      `frontend/node_modules is missing (${viteBin}) — the e2e suite builds the frontend; run npm install --prefix frontend first`
    );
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
    throw new Error(`The e2e frontend build failed: ${error.message}`);
  }
  console.log(`[e2e] built frontend/dist in ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

// Runs before the web servers start: create the empty data directory the
// backend will open its database in, then build the frontend the run serves.
module.exports = () => {
  fs.mkdirSync(dataDir, { recursive: true });
  buildFrontendBundle();
};
