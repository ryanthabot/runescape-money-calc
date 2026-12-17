// electron-builder beforePack hook: fails the build if backend
// devDependencies are still present in backend/node_modules. They would be
// packed verbatim (the files patterns copy backend/node_modules/** as-is)
// and bloat the installer by tens of MB. `npm run build:backend`
// (npm ci --omit=dev) is what prunes them; this hook just verifies.
const fs = require('fs');
const path = require('path');

const FORBIDDEN = ['jest', 'nodemon', 'supertest'];

module.exports = function verifyBackendDepsPruned() {
  // The hook ships at <repo>/desktop/before-pack.js; the beforePack context
  // in electron-builder 26 has no project-dir field, so derive the repo root
  // from this file's location.
  const backendModules = path.resolve(__dirname, '..', 'backend', 'node_modules');
  const offenders = FORBIDDEN.filter((name) =>
    fs.existsSync(path.join(backendModules, name))
  );
  if (offenders.length > 0) {
    throw new Error(
      `backend/node_modules still contains dev packages: ${offenders.join(', ')}. ` +
        'Run "npm run build:backend" before packaging.'
    );
  }
  console.log('[before-pack] backend dev dependencies are pruned (no jest/nodemon/supertest)');
};
