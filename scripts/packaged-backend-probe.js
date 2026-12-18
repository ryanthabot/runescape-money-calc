'use strict';

// Run by the installed Electron, never by Node. scripts/smoke-packaged.js
// starts it when the packaged app did not answer /api/health, to name the
// cause:
//
//   electron scripts/packaged-backend-probe.js <app.asar> <data directory>
//
// It does what desktop/main.js does to start the backend — require
// backend/src/index.js from the packaged app and call startServer() — against
// the smoke test's scratch data folder, and prints the error. The shell
// itself reports a backend that cannot start in a dialog, which nobody may be
// watching. Exit code 0 when the backend starts on its own, 1 with the error.

const path = require('path');

const [appAsar, dataDir] = process.argv.slice(2);
if (!appAsar || !dataDir) {
  console.error('usage: electron packaged-backend-probe.js <app.asar> <data directory>');
  process.exit(2);
}
// The scratch folder the smoke test gave the app; never %APPDATA%.
process.env.RS_CALC_DATA_DIR = dataDir;

// The stack carries the message and, for a missing module, the require stack.
const printError = (err) => console.log(err && err.stack ? err.stack : String(err));

(async () => {
  let backend;
  try {
    backend = require(path.join(appAsar, 'backend', 'src', 'index.js'));
  } catch (err) {
    console.log('The packaged backend cannot be loaded:');
    printError(err);
    process.exit(1);
  }

  try {
    // Port 0 is any free port: this is a diagnosis, not the app.
    const server = await backend.startServer({ port: 0, host: '127.0.0.1' });
    console.log(
      `The packaged backend loads and starts on its own (port ${server.address().port}): ` +
        "the app's failure lies elsewhere, in its window, tray or shell."
    );
    process.exit(0);
  } catch (err) {
    console.log('The packaged backend cannot start:');
    printError(err);
    process.exit(1);
  }
})();
