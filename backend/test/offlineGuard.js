// The offline guard: Jest-level enforcement of the repo rule that backend
// tests never call live APIs. backend/jest.config.js wires it through
// setupFilesAfterEnv, so every suite runs with it and no suite has to opt
// in. A suite that mocks whole services never reaches HTTP, and a suite that
// jest.mock('axios') answers through its own stub; only an unstubbed call
// reaches the socket layer, and that is what this guard rejects.
//
// It intercepts outbound connections at three points, so the transports the
// backend and its dependencies use are all covered:
// - net.connect/net.createConnection: the path http requests take through
//   http.Agent.
// - net.Socket.prototype.connect: the path https/tls requests take (tls
//   connects a TLSSocket, a net.Socket subclass).
// - globalThis.fetch: classified at the fetch boundary, before undici is
//   involved (see the fetch note below).
// Verified on the installed Node: axios in both schemes and global fetch in
// both schemes reach one of these, and the blocked error reaches the awaited
// caller with its code intact. Any attempt whose target is not loopback
// fails immediately (connect throws, fetch rejects), so a leaked call fails
// loudly with a clear offline-guard error instead of spending the app's
// network privilege.
//
// What stays allowed:
// - Loopback (localhost, 127.0.0.0/8, ::1, IPv4-mapped loopback, IPC pipes):
//   supertest answers the app's own HTTP in-process over 127.0.0.1, and a
//   test may serve a stub from a local port it started.
// - nock-style local interception is unaffected: it replaces http.request
//   before any socket exists, so no connect call ever reaches the guard.
//
// global fetch (undici) is intercepted at the fetch boundary itself: the
// guard wraps globalThis.fetch and classifies the request's URL with the
// same loopback rule before undici is involved, returning the guard's own
// rejection. Where undici builds its sockets is an undici-internal detail
// that varies with the Node version - its connector sits below the net entry
// points on some versions and reaches them on others - so the guard does not
// depend on it. Not covered at runtime: code importing the npm undici package
// directly and calling its own fetch. That blind spot is closed structurally
// instead: findDirectUndiciImports below scans the guarded source trees, and
// offlineGuard.test.js fails on any direct undici import (with a planted
// import proving the scan fires). The app's only outbound transport is axios
// over the core http/https modules (services/weirdgloop.js, services/wiki.js,
// services/wikiBucket.js, services/livePrices.js), so keep tests on those
// clients too.
//
// A blocked attempt is counted as well as thrown, because production code
// may swallow the error (getLatestPrices in services/weirdgloop.js catches
// everything): the per-file teardown sweep
// (offlineGuard.sweepBlockedConnectionsOnTeardown) fails the file if any
// attempt was blocked during it, handled or not.

const fs = require('fs');
const path = require('path');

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

// global fetch takes a string, a URL object or a Request (whose .url is the
// absolute string). Anything unparseable or not http/https (data:, blob:) is
// passed through untouched: the real fetch fails or serves it its own way,
// and the guard does not guess.
function targetFromFetchArgs(args) {
  const [input] = args;
  let url;
  try {
    if (typeof input === 'string') url = new URL(input);
    else if (input instanceof URL) url = input;
    else if (input && typeof input.url === 'string') url = new URL(input.url);
  } catch {
    return null;
  }
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return null;
  return {
    host: url.hostname.replace(/^\[|\]$/g, ''), // IPv6 hostnames arrive bracketed
    port: url.port !== '' ? url.port : (url.protocol === 'https:' ? '443' : '80')
  };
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

// The structural half of the undici rule: the runtime patch cannot see a
// direct import of the npm undici package (see the note above), so the
// guarded source trees are scanned as text instead. offlineGuard.test.js runs
// this over backend/src and backend/test, and plants imports in a temp tree to
// prove the scan fires. Pure: reads files, never loads them.
//
// Matches a require or dynamic import of undici, a static import from it, a
// side-effect import, and undici subpaths (undici/lib/...). Look-alikes such
// as ./undici or undici-mock do not match.
const IMPORT_SPECIFIER = /\b(?:require\s*\(\s*|import\s*\(\s*|from\s+|import\s+)(['"])([^'"]+)\1/g;

function isDirectUndiciSpecifier(specifier) {
  return specifier === 'undici' || specifier.startsWith('undici/');
}

function walkJs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJs(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

// Every direct undici import under the given roots, as
// { file, line, specifier } with file relative to its root.
function findDirectUndiciImports(roots) {
  const findings = [];
  for (const root of roots) {
    for (const file of walkJs(root)) {
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      lines.forEach((line, index) => {
        for (const match of line.matchAll(IMPORT_SPECIFIER)) {
          const specifier = match[2];
          if (isDirectUndiciSpecifier(specifier)) {
            findings.push({ file: path.relative(root, file), line: index + 1, specifier });
          }
        }
      });
    }
  }
  return findings;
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

  // The fetch path: the URL is classified before undici is involved, so the
  // rejection the caller awaits carries the guard's error with its code
  // intact and no socket is ever opened. Where undici's own connector builds
  // its sockets varies with the Node version (below the net entry points on
  // some, through them on others); the guard does not rely on where they
  // land. A rejection is returned rather than thrown so fetch keeps its
  // promise shape for callers with .catch chains.
  if (typeof globalThis.fetch === 'function') {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = function guardedFetch(...args) {
      const target = targetFromFetchArgs(args);
      if (target && !isLoopbackHost(target.host)) {
        violations.push(describeTarget(target));
        return Promise.reject(offlineGuardError(target));
      }
      return originalFetch.apply(globalThis, args);
    };
  }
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
  targetFromFetchArgs,
  isAllowedConnectTarget,
  describeTarget,
  offlineGuardError,
  blockedConnectionsCount,
  resetOfflineGuardViolations,
  offlineSweepResult,
  isDirectUndiciSpecifier,
  findDirectUndiciImports,
  installOfflineGuard,
  sweepBlockedConnectionsOnTeardown
};
