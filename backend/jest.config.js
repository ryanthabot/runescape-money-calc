'use strict';

// Jest's configuration moved here from the "jest" key in package.json, with
// one addition: the offline guard. test/offlineGuard.setup.js runs before
// every test file and rejects any real outbound connection that is not
// loopback, so a suite that forgets its axios or whole-service stub fails
// loudly instead of calling a live RuneScape API. See test/offlineGuard.js.
module.exports = {
  testEnvironment: 'node',
  testMatch: ['**/test/**/*.test.js'],
  setupFilesAfterEnv: ['<rootDir>/test/offlineGuard.setup.js']
};
