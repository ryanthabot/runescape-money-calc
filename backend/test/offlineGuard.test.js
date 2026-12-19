// Pins the Jest-level offline guard that backend/jest.config.js wires into
// every suite through setupFilesAfterEnv. The rule it enforces: backend
// tests never call live APIs - an unstubbed outbound call must fail with a
// clear offline-guard error instead of reaching the network, while loopback
// (what supertest uses to answer the app in-process) stays open.
//
// The blocked targets below are only ever named, never contacted: the guard
// rejects at the socket layer before any DNS lookup or TCP attempt, so these
// tests generate no network traffic at all.

const net = require('net');
const http = require('http');
const axios = require('axios').default;
const fs = require('fs');
const path = require('path');
const guard = require('./offlineGuard');

const { GUARD_CODE } = guard;

// Every test here triggers the guard on purpose; clear the violation slate
// afterwards so the file's own teardown sweep stays clean.
afterEach(() => guard.resetOfflineGuardViolations());

describe('pure connect-target classifier', () => {
  test.each([
    ['localhost', true],
    ['LOCALHOST', true],
    ['127.0.0.1', true],
    ['127.255.254.253', true], // the whole 127.0.0.0/8 is loopback
    ['::1', true],
    ['::ffff:127.0.0.1', true], // IPv4-mapped loopback
    [undefined, true] // net.connect with no host defaults to localhost
  ])('isLoopbackHost(%j) is %j', (host, expected) => {
    expect(guard.isLoopbackHost(host)).toBe(expected);
  });

  test.each([
    ['prices.runescape.wiki', false],
    ['api.weirdgloop.org', false],
    ['runescape.wiki', false],
    ['192.0.2.1', false], // RFC 5737 TEST-NET-1: non-loopback even though unroutable
    ['192.168.1.10', false], // a LAN address is not loopback either
    ['::2', false],
    ['::ffff:8.8.8.8', false]
  ])('isLoopbackHost(%j) is %j', (host, expected) => {
    expect(guard.isLoopbackHost(host)).toBe(expected);
  });

  test.each([
    [{ host: 'localhost', port: 3003 }, true],
    [{ host: '127.0.0.1', port: 3003 }, true],
    [{ port: 3003 }, true], // no host = localhost
    [{ path: '\\\\.\\pipe\\rscalc' }, true], // IPC pipe, never a network connection
    [{ host: 'prices.runescape.wiki', port: 443 }, false],
    [{ host: '140.238.10.21', port: 80 }, false]
  ])('isAllowedConnectTarget(%j) is %j', (target, expected) => {
    expect(guard.isAllowedConnectTarget(target)).toBe(expected);
  });

  test('reads every net.connect call shape', () => {
    expect(guard.targetFromConnectArgs([{ host: 'a.example', port: 1 }]))
      .toEqual({ host: 'a.example', port: 1 });
    expect(guard.targetFromConnectArgs([8080, 'b.example']))
      .toEqual({ host: 'b.example', port: 8080 });
    expect(guard.targetFromConnectArgs([8080])).toEqual({ host: undefined, port: 8080 });
    expect(guard.targetFromConnectArgs(['\\\\.\\pipe\\x'])).toEqual({ path: '\\\\.\\pipe\\x' });
    expect(guard.targetFromConnectArgs([])).toBeNull();
  });

  test('describeTarget names the host and port a leak aimed at', () => {
    expect(guard.describeTarget({ host: 'prices.runescape.wiki', port: 443 }))
      .toBe('prices.runescape.wiki:443');
    expect(guard.describeTarget({ port: 443 })).toBe('localhost:443');
  });
});

describe('installed guard (this suite runs with it, like every suite)', () => {
  test('an unstubbed axios call to a wiki upstream fails with the offline-guard error, not the network', async () => {
    // The real upstream hostname, named but never contacted: rejection
    // happens before DNS, so the failure cannot be a network success.
    const attempt = axios.get('https://prices.runescape.wiki/api/v2/rs/mapping');
    await expect(attempt).rejects.toMatchObject({ code: GUARD_CODE });
  });

  test('an unstubbed axios call to the WeirdGloop upstream is blocked the same way', async () => {
    const attempt = axios.get('https://api.weirdgloop.org/exchange/history/rs/latest?id=2');
    const err = await attempt.catch((e) => e);
    expect(err.code).toBe(GUARD_CODE);
    expect(err.message).toMatch(/offline guard/i);
    expect(err.message).toContain('api.weirdgloop.org:443');
  });

  test('a raw net.connect to a non-loopback address is rejected before any TCP', () => {
    let outcome;
    try {
      const socket = net.connect({ host: '192.0.2.1', port: 53 }); // RFC 5737 TEST-NET-1
      socket.on('error', () => {});
      outcome = 'no guard throw';
    } catch (err) {
      outcome = err.code;
    }
    expect(outcome).toBe(GUARD_CODE);
  });

  test('the net.connect(port, host) call shape is guarded too', () => {
    let outcome;
    try {
      net.connect(443, 'runescape.wiki');
      outcome = 'no guard throw';
    } catch (err) {
      outcome = err.code;
    }
    expect(outcome).toBe(GUARD_CODE);
  });

  test('a blocked attempt feeds the teardown sweep, which names the target', () => {
    expect(guard.offlineSweepResult()).toBeNull(); // slate was reset by afterEach
    try {
      net.connect({ host: 'prices.runescape.wiki', port: 443 });
      throw new Error('guard did not throw');
    } catch (err) {
      expect(err.code).toBe(GUARD_CODE);
    }
    expect(guard.blockedConnectionsCount()).toBe(1);
    const sweep = guard.offlineSweepResult();
    expect(sweep).toBeInstanceOf(Error);
    expect(sweep.message).toContain('prices.runescape.wiki:443');
    expect(sweep.message).toMatch(/never call live APIs/);
    guard.resetOfflineGuardViolations();
    expect(guard.offlineSweepResult()).toBeNull();
  });
});

describe('loopback stays open', () => {
  // Supertest answers the app over 127.0.0.1; a test may also serve a stub
  // from a local port. Both must keep working with the guard installed.
  test('a real HTTP request to a 127.0.0.1 server succeeds', async () => {
    const server = http.createServer((req, res) => res.end('loopback-ok'));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address();
      const response = await axios.get(`http://127.0.0.1:${port}/`);
      expect(response.data).toBe('loopback-ok');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('a real HTTP request to a localhost server succeeds', async () => {
    const server = http.createServer((req, res) => res.end('localhost-ok'));
    await new Promise((resolve) => server.listen(0, 'localhost', resolve));
    try {
      const { port } = server.address();
      const response = await axios.get(`http://localhost:${port}/`);
      expect(response.data).toBe('localhost-ok');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('the guard is wired for every suite', () => {
  // Source-scan style (moneyGuard, designTokens): read the config as text so
  // deleting the wiring fails here even though this suite would then run
  // unguarded.
  test('backend/jest.config.js runs test/offlineGuard.setup.js before every file', () => {
    const config = fs.readFileSync(path.join(__dirname, '..', 'jest.config.js'), 'utf8');
    expect(config).toContain('setupFilesAfterEnv');
    expect(config).toContain('test/offlineGuard.setup.js');
  });
});
