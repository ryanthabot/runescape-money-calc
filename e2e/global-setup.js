const fs = require('fs');
const { dataDir } = require('./data-dir');

// Runs before the web servers start: create the empty data directory the
// backend will open its database in.
module.exports = () => {
  fs.mkdirSync(dataDir, { recursive: true });
};
