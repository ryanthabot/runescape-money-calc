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
  // 16-core host) puts this suite at ~4.7-4.9 GB peak: every worker is a
  // full Node process with the app and SQLite loaded, and several agent
  // sessions share that machine, each admitted only when ~4 GB is free.
  // Measured there, three runs each, peak = the summed working set of the
  // run's own node processes: 15 workers 34.4-35.8 s at 4,730-4,921 MB;
  // four workers 47.1-50.1 s at 2,335-2,566 MB - half the peak for about
  // +40% suite time; three workers 55.5-59.3 s at 2,066-2,245 MB - ~10 s
  // slower than four for only ~0.1-0.4 GB less, which is the real reason
  // four is the smallest value worth capping to. The Math.min leaves
  // smaller machines - CI's 4-vCPU runners, a developer laptop - at their
  // own default of cores - 1, so CI is unaffected.
  maxWorkers: Math.min(4, Math.max(1, os.availableParallelism() - 1)),
};
