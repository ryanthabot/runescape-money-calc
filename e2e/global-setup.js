const fs = require('fs');
const { dataDir } = require('./data-dir');

// Runs before the web servers start: create the empty data directory the
// backend will open its database in. (The run's frontend build is NOT here:
// this Playwright version starts the config's top-level web servers, the
// backend among them, before global setup — see e2e/build-frontend.js, which
// the test:e2e script runs before Playwright starts.)
module.exports = () => {
  fs.mkdirSync(dataDir, { recursive: true });
};
