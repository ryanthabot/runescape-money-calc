const os = require('os');
const path = require('path');

// The backend's throwaway database lives in its own per-run temp directory,
// never in %APPDATA%\runescape-calc. The path is derived from this process's
// pid so parallel runs (two checkouts, two agents) never share servers. The
// main Playwright process (config, global setup, teardown) derives the
// directory and pins it in E2E_DATA_DIR; workers load this module after that
// and resolve the same run's directory instead of deriving one from their
// own pid. An externally set E2E_DATA_DIR wins and is the setter's to clean
// up (isOwner is false, so nothing deletes it).
const dataDir = process.env.E2E_DATA_DIR || path.join(os.tmpdir(), `rscalc-e2e-${process.pid}`);
// True only where the directory was derived here: the process that owns it
// is the one that removes it when the runner exits.
const isOwner = !process.env.E2E_DATA_DIR;

module.exports = { dataDir, isOwner };
