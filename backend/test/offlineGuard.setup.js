// Wired into every suite through setupFilesAfterEnv in backend/jest.config.js.
// Installs the offline guard (see ./offlineGuard.js) so an unstubbed outbound
// call fails the suite with a clear offline-guard error instead of reaching
// the network, and sweeps unhandled blocked attempts at teardown.
const offlineGuard = require('./offlineGuard');

offlineGuard.installOfflineGuard();
offlineGuard.sweepBlockedConnectionsOnTeardown();
