const fs = require('fs');
const os = require('os');
const path = require('path');

// Point the database at a throwaway temp dir. Must run BEFORE the app is
// required (each jest test file gets its own module registry, so every file
// lands on a fresh empty database).
function useThrowawayDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rscalc-test-'));
  process.env.RS_CALC_DATA_DIR = dir;
  return dir;
}

module.exports = { useThrowawayDataDir };
