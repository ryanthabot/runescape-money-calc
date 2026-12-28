'use strict';

const os = require('os');

// Jest's configuration moved here from the "jest" key in package.json, with
// one addition: the offline guard. test/offlineGuard.setup.js runs before
// every test file and rejects any real outbound connection that is not
// loopback, so a suite that forgets its axios or whole-service stub fails
// loudly instead of calling a live RuneScape API. See test/offlineGuard.js.
module.exports = {
  testEnvironment: 'node',
  testMatch: ['**/test/**/*.test.js'],
  setupFilesAfterEnv: ['<rootDir>/test/offlineGuard.setup.js'],
  // Jest's default of one worker per core minus one (15 on the factory's
  // 16-core host) puts this suite at ~5 GB peak: every worker is a full Node
  // process with the app and SQLite loaded, and several agent sessions share
  // that machine, each admitted only when ~4 GB is free. Four workers hold
  // the peak at ~2.4 GB; the suite stays in its uncapped time envelope
  // (~34-48 s vs ~26-31 s uncapped; the host is noisy, so run-to-run
  // variance exceeds the difference). The Math.min leaves smaller machines
  // - CI's 4-vCPU runners, a developer laptop - at their own default of
  // cores - 1, so CI is unaffected. Three workers measured no faster at
  // 0.4 GB less, so four is the smallest value worth capping to here.
  maxWorkers: Math.min(4, Math.max(1, os.availableParallelism() - 1)),
};
