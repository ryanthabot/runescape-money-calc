// The offline guard: Jest-level enforcement of the repo rule that backend
// tests never call live APIs. backend/jest.config.js wires it through
// setupFilesAfterEnv, so every suite runs with it and no suite has to opt
// in. A suite that mocks whole services never reaches HTTP, and a suite that
// jest.mock('axios') answers through its own stub; only an unstubbed call
// reaches the socket layer, and that is what this guard rejects.
//
// It patches the two Node entry points every real outbound TCP connection
// goes through: net.connect/net.createConnection (the path http requests
// take through http.Agent) and net.Socket.prototype.connect (the path
// https/tls requests take). Verified on the installed Node: axios in both
// schemes reaches one of the two, and a thrown error propagates to the
// awaited caller with its code intact. Any connect whose target is not
// loopback throws immediately, so a leaked call fails loudly with a clear
// offline-guard error instead of spending the app's network privilege.
//
// What stays allowed:
// - Loopback (localhost, 127.0.0.0/8, ::1, IPv4-mapped loopback, IPC pipes):
//   supertest answers the app's own HTTP in-process over 127.0.0.1, and a
//   test may serve a stub from a local port it started.
// - nock-style local interception is unaffected: it replaces http.request
//   before any socket exists, so no connect call ever reaches the guard.
//
// Known blind spot: undici's global fetch creates its sockets below both
// patched entry points, so fetch is not intercepted. The app's only outbound
// transport is axios over the core http/https modules (services/weirdgloop.js,
// services/wiki.js, services/wikiBucket.js, services/livePrices.js); keep
// tests on those clients too.
//
// A blocked attempt is counted as well as thrown, because production code
// may swallow the error (getLatestPrices in services/weirdgloop.js catches
// everything): the per-file teardown sweep
// (offlineGuard.sweepBlockedConnectionsOnTeardown) fails the file if any
// attempt was blocked during it, handled or not.

const GUARD_CODE = 'ERS_CALC_OFFLINE_GUARD';

function isLoopbackHost(host) {
  if (host === undefined || host === null) return true; // net.connect defaults to localhost
  const h = String(host).trim().toLowerCase();
  if (h === '' || h === 'localhost' || h === '::1') return true;
  if (h.startsWith('127.')) return true; // loopback is the whole 127.0.0.0/8
  if (h.startsWith('::ffff:')) {
    const mapped = h.slice('::ffff:'.length);
    return mapped.includes('.') && mapped.startsWith('127.');
  }
  return false;
}

// The connect signatures: (options[, connectListener]),
// (port[, host][, connectListener]) and (path[, connectListener]). The app's
// clients always arrive as an options object; the rest are handled for
// completeness. Unrecognised shapes pass through untouched rather than
// guessing.
function targetFromConnectArgs(args) {
  const [first, second] = args;
  if (typeof first === 'number') {
    return { host: typeof second === 'string' ? second : undefined, port: first };
  }
  if (typeof first === 'string') {
    return { path: first }; // IPC pipe, never a network connection
  }
  if (first && typeof first === 'object') {
    return { host: first.host, port: first.port, path: first.path };
  }
  return null;
}

function isAllowedConnectTarget(target) {
  if (!target) return true;
  if (target.path && target.host === undefined) return true; // IPC pipe
  return isLoopbackHost(target.host);
}

function describeTarget(target) {
  if (target && target.path && target.host === undefined) return `path ${target.path}`;
  const host = target && target.host !== undefined ? target.host : 'localhost';
  const port = target && target.port !== undefined ? target.port : '?';
  return `${host}:${port}`;
}

function offlineGuardError(target) {
  const err = new Error(
    `Offline guard: backend tests never call live APIs - an outbound connection to ` +
    `${describeTarget(target)} was blocked. Answer the call from your suite's own stub ` +
    `instead (jest.mock('axios', ...) as other suites do, or mock the whole service), or ` +
    `serve the request from a loopback port started in the test. ` +
    `See backend/test/offlineGuard.js for the rule and what stays allowed.`
  );
  err.code = GUARD_CODE;
  return err;
}

// Violations are recorded as well as thrown, so a rejection swallowed by
// production code still fails the file at teardown.
let violations = [];

function blockedConnectionsCount() {
  return violations.length;
}

function resetOfflineGuardViolations() {
  violations = [];
}

// The Error the teardown sweep should fail with, or null when the file made
// no blocked attempts. Separated from the hook so suites can assert on it.
function offlineSweepResult() {
  if (violations.length === 0) return null;
  const seen = [...new Set(violations)];
  return new Error(
    `Offline guard blocked ${violations.length} outbound connection attempt(s) in this suite ` +
    `(${seen.join(', ')}). Backend tests never call live APIs: stub the call ` +
    `(jest.mock('axios', ...) or mock the whole service) so it never reaches the socket layer.`
  );
}

const installed = { value: false };

// Idempotent: jest workers run many files in one process, so the patch is
// applied once per process; the per-file reset and sweep are separate.
function installOfflineGuard() {
  if (installed.value) return;
  installed.value = true;

  const net = require('net');
  const originalCreateConnection = net.createConnection;
  const originalConnect = net.Socket.prototype.connect;

  function guardedCreateConnection(...args) {
    const target = targetFromConnectArgs(args);
    if (!isAllowedConnectTarget(target)) {
      violations.push(describeTarget(target));
      throw offlineGuardError(target);
    }
    return originalCreateConnection.apply(net, args);
  }

  // The http path reaches the guard here (http.Agent.createConnection is
  // net.createConnection).
  net.connect = guardedCreateConnection;
  net.createConnection = guardedCreateConnection;

  // The https/tls path reaches it here (tls.connect connects a TLSSocket, a
  // net.Socket subclass).
  net.Socket.prototype.connect = function guardedConnect(...args) {
    const target = targetFromConnectArgs(args);
    if (!isAllowedConnectTarget(target)) {
      violations.push(describeTarget(target));
      throw offlineGuardError(target);
    }
    return originalConnect.apply(this, args);
  };
}

// Run once per test file by test/offlineGuard.setup.js: a fresh violation
// slate (the patch persists across files in a worker) and the teardown sweep
// that fails the file if any blocked attempt went unhandled.
function sweepBlockedConnectionsOnTeardown() {
  resetOfflineGuardViolations();
  if (typeof afterAll === 'function') {
    afterAll(() => {
      const sweep = offlineSweepResult();
      if (sweep) throw sweep;
    });
  }
}

module.exports = {
  GUARD_CODE,
  isLoopbackHost,
  targetFromConnectArgs,
  isAllowedConnectTarget,
  describeTarget,
  offlineGuardError,
  blockedConnectionsCount,
  resetOfflineGuardViolations,
  offlineSweepResult,
  installOfflineGuard,
  sweepBlockedConnectionsOnTeardown
};
