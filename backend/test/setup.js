const fs = require('fs');
const os = require('os');
const path = require('path');

// Point the database at a throwaway temp dir. Must run BEFORE the app is
// required (each jest test file gets its own module registry, so every file
// lands on a fresh empty database).
//
// The repo's other test-level safety rail is automatic: jest.config.js runs
// test/offlineGuard.setup.js before every file, which rejects any real
// outbound connection that is not loopback, so an unstubbed upstream call
// fails loudly instead of reaching the network (see test/offlineGuard.js).
// Suites still opt into this file themselves for the throwaway data dir.
function useThrowawayDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rscalc-test-'));
  process.env.RS_CALC_DATA_DIR = dir;
  return dir;
}

module.exports = { useThrowawayDataDir };
