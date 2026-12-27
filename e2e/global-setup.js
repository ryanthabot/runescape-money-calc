const fs = require('fs');
const { dataDir } = require('./data-dir');

// Creates the throwaway data directory. This does NOT run before the web
// servers: this Playwright version starts the config's top-level web servers
// — the backend among them — before global setup (see e2e/build-frontend.js,
// which the backend's webServer command runs ahead of e2e/server.js), so by
// the time this runs the backend has already opened its database here and
// created the directory itself (models/database.js mkdirSynces the data
// directory at startup). This stays so everything that runs after global
// setup finds the directory in place.
module.exports = () => {
  fs.mkdirSync(dataDir, { recursive: true });
};
