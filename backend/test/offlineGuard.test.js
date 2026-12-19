// Pins the Jest-level offline guard that backend/jest.config.js wires into
// every suite through setupFilesAfterEnv. The rule it enforces: backend
// tests never call live APIs - an unstubbed outbound call must fail with a
// clear offline-guard error instead of reaching the network, while loopback
// (what supertest uses to answer the app in-process) stays open.
//
// No test here aims at a live host: every client-level test (axios, fetch,
// raw sockets) targets 192.0.2.1 (RFC 5737 TEST-NET-1), a reserved
// unroutable IP literal that needs no DNS query. While the guard works it
// rejects before any TCP attempt. If the guard itself regressed - the very
// thing these tests exist to catch - the attempt would emit a SYN toward
// 192.0.2.1 before failing, so the reserved address bounds the harm
// (unroutable, no answer, no DNS) rather than eliminating it in every
// outcome. The live upstream hostnames appear only in the pure classifier
// tables below, where they are named, never handed to a client.

const net = require('net');
const http = require('http');
const os = require('os');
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

  test('reads every global fetch input shape', () => {
    expect(guard.targetFromFetchArgs(['http://a.example:8080/x']))
      .toEqual({ host: 'a.example', port: '8080' });
    expect(guard.targetFromFetchArgs([new URL('http://a.example/x')]))
      .toEqual({ host: 'a.example', port: '80' });
    expect(guard.targetFromFetchArgs([new URL('https://a.example/x')]))
      .toEqual({ host: 'a.example', port: '443' });
    expect(guard.targetFromFetchArgs([new Request('http://a.example/x')]))
      .toEqual({ host: 'a.example', port: '80' });
    expect(guard.targetFromFetchArgs([new URL('http://[::1]:3003/x')]))
      .toEqual({ host: '::1', port: '3003' }); // IPv6 hostnames arrive bracketed
    expect(guard.targetFromFetchArgs(['/relative-only'])).toBeNull(); // the real fetch fails it
    expect(guard.targetFromFetchArgs([new URL('data:text/plain,hi')])).toBeNull(); // no network
    expect(guard.targetFromFetchArgs([])).toBeNull();
  });

  test('describeTarget names the host and port a leak aimed at', () => {
    expect(guard.describeTarget({ host: 'prices.runescape.wiki', port: 443 }))
      .toBe('prices.runescape.wiki:443');
    expect(guard.describeTarget({ port: 443 })).toBe('localhost:443');
  });
});

describe('installed guard (this suite runs with it, like every suite)', () => {
  test('an unstubbed axios call (https) fails with the offline-guard error, not the network', async () => {
    // 192.0.2.1 is RFC 5737 TEST-NET-1: reserved, unroutable, and an IP
    // literal (no DNS), so this pin cannot turn into a live-API caller even
    // if the guard itself regressed. The real upstream hostnames stay pinned
    // per-hostname in the pure isLoopbackHost table above.
    const attempt = axios.get('https://192.0.2.1/api/v2/rs/mapping');
    await expect(attempt).rejects.toMatchObject({ code: GUARD_CODE });
  });

  test('an unstubbed axios call (http) is blocked the same way', async () => {
    const attempt = axios.get('http://192.0.2.1/exchange/history/rs/latest?id=2');
    const err = await attempt.catch((e) => e);
    expect(err.code).toBe(GUARD_CODE);
    expect(err.message).toMatch(/offline guard/i);
    expect(err.message).toContain('192.0.2.1:80');
  });

  test('an unstubbed global fetch (http) is rejected with the offline-guard error before any socket', async () => {
    // The blind spot the guard's comment used to document: undici builds its
    // sockets in its own connector, below the net entry points on some Node
    // versions. The guard classifies the fetch URL before undici is
    // involved, so the caller awaits the guard's error with its code intact.
    const err = await fetch('http://192.0.2.1/mapping').then(() => null, (e) => e);
    expect(err.code).toBe(GUARD_CODE);
    expect(err.message).toMatch(/offline guard/i);
    expect(err.message).toContain('192.0.2.1:80');
  });

  test('an unstubbed global fetch (https) is rejected the same way', async () => {
    const err = await fetch('https://192.0.2.1/mapping').then(() => null, (e) => e);
    expect(err.code).toBe(GUARD_CODE);
    expect(err.message).toContain('192.0.2.1:443');
  });

  test('a URL object and a Request input are classified like a string', async () => {
    const errUrl = await fetch(new URL('http://192.0.2.1/url-object')).then(() => null, (e) => e);
    expect(errUrl.code).toBe(GUARD_CODE);
    const errRequest = await fetch(new Request('http://192.0.2.1/request')).then(() => null, (e) => e);
    expect(errRequest.code).toBe(GUARD_CODE);
  });

  test('a swallowed fetch rejection still feeds the teardown sweep, which names the target', async () => {
    expect(guard.offlineSweepResult()).toBeNull(); // slate was reset by afterEach
    await fetch('http://192.0.2.1/swallowed').catch(() => {}); // production code may swallow
    expect(guard.blockedConnectionsCount()).toBe(1);
    const sweep = guard.offlineSweepResult();
    expect(sweep).toBeInstanceOf(Error);
    expect(sweep.message).toContain('192.0.2.1:80');
    expect(sweep.message).toMatch(/never call live APIs/);
    guard.resetOfflineGuardViolations();
    expect(guard.offlineSweepResult()).toBeNull();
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
      net.connect(443, '192.0.2.1');
      outcome = 'no guard throw';
    } catch (err) {
      outcome = err.code;
    }
    expect(outcome).toBe(GUARD_CODE);
  });

  test('a blocked attempt feeds the teardown sweep, which names the target', () => {
    expect(guard.offlineSweepResult()).toBeNull(); // slate was reset by afterEach
    try {
      net.connect({ host: '192.0.2.1', port: 443 });
      throw new Error('guard did not throw');
    } catch (err) {
      expect(err.code).toBe(GUARD_CODE);
    }
    expect(guard.blockedConnectionsCount()).toBe(1);
    const sweep = guard.offlineSweepResult();
    expect(sweep).toBeInstanceOf(Error);
    expect(sweep.message).toContain('192.0.2.1:443');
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

  test('a real global fetch to a 127.0.0.1 server succeeds', async () => {
    const server = http.createServer((req, res) => res.end('loopback-fetch-ok'));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address();
      const response = await fetch(`http://127.0.0.1:${port}/`);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('loopback-fetch-ok');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

// The runtime guard cannot see code that imports the npm undici package
// directly and calls its own fetch (see the note in offlineGuard.js). This
// source scan is that rule's structural half: a future direct import in the
// guarded code fails a test instead of relying on someone remembering a
// comment. Specifiers are built from pieces so this file does not match the
// scan it runs over backend/test.
const UNDICI = 'undici';

function plantedSource(specifier, form) {
  if (form === 'require') return `const client = require('${specifier}');\n`;
  if (form === 'dynamic') return `const client = import('${specifier}');\n`;
  return `import { fetch } from '${specifier}';\n`;
}

describe('the undici blind spot is enforced structurally', () => {
  it('backend/src and backend/test contain no direct undici import', () => {
    expect(guard.findDirectUndiciImports([path.join(__dirname, '..', 'src'), __dirname])).toEqual([]);
  });

  it('the scan fires on a planted require, dynamic import, static import and subpath', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'undici-scan-'));
    try {
      fs.writeFileSync(path.join(dir, 'require.js'), plantedSource(UNDICI, 'require'));
      fs.writeFileSync(path.join(dir, 'dynamic.js'), plantedSource(UNDICI, 'dynamic'));
      fs.writeFileSync(path.join(dir, 'static.js'), plantedSource(UNDICI, 'static'));
      fs.writeFileSync(path.join(dir, 'subpath.js'), plantedSource(`${UNDICI}/lib/fetch`, 'require'));
      fs.writeFileSync(path.join(dir, 'allowed.js'), [
        "const axios = require('axios');",
        `const local = require('./${UNDICI}');`,
        `const mock = require('${UNDICI}-mock');`
      ].join('\n'));

      const found = guard.findDirectUndiciImports([dir]);
      expect(found.map((hit) => hit.file).sort()).toEqual([
        'dynamic.js', 'require.js', 'static.js', 'subpath.js'
      ]);
      expect(found.map((hit) => hit.specifier)).toEqual(
        expect.arrayContaining([UNDICI, `${UNDICI}/lib/fetch`])
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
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
