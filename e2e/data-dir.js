const os = require('os');
const path = require('path');

// The backend's throwaway database lives in its own per-run temp directory,
// never in %APPDATA%\runescape-calc. The path is derived from this process's
// pid so the config (which passes it to the backend webServer), the global
// setup (which creates it) and the global teardown (which deletes it) agree
// without any shared state. Parallel runs get different pids.
const dataDir = path.join(os.tmpdir(), `rscalc-e2e-${process.pid}`);

module.exports = { dataDir };
