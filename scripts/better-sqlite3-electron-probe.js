'use strict';

// Run by the installed Electron, never by Node: scripts/rebuild-native.js
// starts it as
//
//   electron scripts/better-sqlite3-electron-probe.js --user-data-dir=<dir> <module directory>
//
// (the scratch profile switch comes first; Electron keeps it in process.argv)
// It requires the backend's better-sqlite3 exactly as desktop/main.js will
// inside the packaged app and uses it. Exit code 0 when the module loads and
// answers SELECT 1; 1 with the error otherwise (a binary compiled for plain
// Node's ABI fails here with NODE_MODULE_VERSION).

const path = require('path');

// Electron keeps switches such as --user-data-dir in process.argv, so the
// module directory is the last argument, not a fixed position.
const moduleDir = process.argv[process.argv.length - 1];
if (!moduleDir || process.argv.length < 3) {
  console.error('usage: electron better-sqlite3-electron-probe.js [--user-data-dir=<dir>] <module directory>');
  process.exit(2);
}
const name = path.basename(moduleDir);

console.log(
  `Electron ${process.versions.electron}, Node ${process.versions.node}, ` +
    `NODE_MODULE_VERSION ${process.versions.modules}, Node-API ${process.versions.napi}`
);

let Database;
try {
  Database = require(moduleDir);
} catch (err) {
  console.log(`FAIL: ${name} did not load under Electron`);
  console.log(err && err.stack ? err.stack : String(err));
  process.exit(1);
}

try {
  const db = new Database(':memory:');
  const row = db.prepare('SELECT 1 AS one').get();
  db.close();
  // Required by file path, so the package's own exports map does not apply.
  const version = require(path.join(moduleDir, 'package.json')).version;
  console.log(`PASS: ${name}@${version} loaded under Electron and SELECT 1 answered ${JSON.stringify(row)}`);
  process.exit(0);
} catch (err) {
  console.log(`FAIL: ${name} loaded but SELECT 1 failed`);
  console.log(err && err.stack ? err.stack : String(err));
  process.exit(1);
}
