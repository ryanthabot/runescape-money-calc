'use strict';

// Issue #1490's structural safety rule for the audit and harvest tooling: a
// script run must never fall through to the default data directory
// (%APPDATA%\runescape-calc\data on Windows, else backend/data) - that
// folder holds the app's real database, and one command run without
// RS_CALC_DATA_DIR must not be able to open it. A run says where its data
// lives:
//
//   - RS_CALC_DATA_DIR set: the run targets that directory (the documented
//     audit workflow, README step 1's scratch directory).
//   - RS_CALC_DATA_DIR unset and RS_CALC_ALLOW_DEFAULT_DATA_DIR=1: the run
//     targets the default directory on purpose - the operator said so.
//   - neither: refuse. Nothing is opened, nothing is created, and the
//     refusal message names the rule and the variable to set.
//
// The app's own start path (backend/src/index.js under `npm start`, the
// Electron shell, the packaged app) never comes through this module:
// models/database.js keeps resolving the default directory for the app,
// unchanged. The scripts that wire this in are the ones that open a
// database: review-batch.js (whose resolveDataDir the sweep imports) stands
// in front of both.

const path = require('path');

// The default-directory chain, mirrored from models/database.js's
// resolveDataDir (that module is not exported and is protected, so the
// scripts read the same environment the app does instead of opening
// anything): %APPDATA%\runescape-calc\data on Windows, else the
// backend/data fallback. `env` and `platform` are injectable so tests can
// pin both branches without reaching into process.env.
function defaultDataDir({ env = process.env, platform = process.platform } = {}) {
  if (platform === 'win32' && env.APPDATA) {
    return path.join(env.APPDATA, 'runescape-calc', 'data');
  }
  return path.join(__dirname, '..', 'data');
}

class DataDirGuardError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DataDirGuardError';
  }
}

// The refusal text: the rule, the variable to set (with a scratch-directory
// example on both shells), and the deliberate override.
function refusalMessage(defaultDir) {
  return (
    `refusing to run: RS_CALC_DATA_DIR is not set, so this script would open ` +
    `the default data directory (${defaultDir}) - the app's real database, ` +
    `which no audit or harvest tooling may touch by accident (issue #1490). ` +
    `Set RS_CALC_DATA_DIR to a scratch directory first, e.g. PowerShell: ` +
    `$env:RS_CALC_DATA_DIR = "$env:TEMP\\rs-calc-scratch"; bash: ` +
    `export RS_CALC_DATA_DIR=/tmp/rs-calc-scratch - and run again. To run ` +
    `against the default directory deliberately, set ` +
    `RS_CALC_ALLOW_DEFAULT_DATA_DIR=1.`
  );
}

// Resolve the data directory for a tooling run under the rule above.
// Returns { dataDir, source } - source names the branch that answered,
// 'RS_CALC_DATA_DIR' or 'default' - and throws DataDirGuardError on the
// refuse branch, before the caller opens anything.
function requireSafeDataDir({ env = process.env, platform = process.platform } = {}) {
  if (env.RS_CALC_DATA_DIR) {
    return { dataDir: path.resolve(env.RS_CALC_DATA_DIR), source: 'RS_CALC_DATA_DIR' };
  }
  const defaultDir = defaultDataDir({ env, platform });
  if (env.RS_CALC_ALLOW_DEFAULT_DATA_DIR === '1') {
    return { dataDir: defaultDir, source: 'default' };
  }
  throw new DataDirGuardError(refusalMessage(defaultDir));
}

module.exports = { requireSafeDataDir, defaultDataDir, DataDirGuardError };
