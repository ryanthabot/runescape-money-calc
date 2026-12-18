const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const { resolvePorts } = require('./ports');

function listen(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

function canBind(port) {
  return listen(port).then((server) => new Promise((resolve) => server.close(() => resolve(true))));
}

test('honours E2E_BACKEND_PORT and E2E_FRONTEND_PORT', () => {
  const ports = resolvePorts({ E2E_BACKEND_PORT: '4100', E2E_FRONTEND_PORT: '4101' });
  assert.strictEqual(ports.backendPort, 4100);
  assert.strictEqual(ports.frontendPort, 4101);
  assert.strictEqual(ports.backendUrl, 'http://127.0.0.1:4100');
  assert.strictEqual(ports.frontendUrl, 'http://127.0.0.1:4101');
});

test('rejects an invalid or shared override', () => {
  assert.throws(() => resolvePorts({ E2E_BACKEND_PORT: 'nope' }), /E2E_BACKEND_PORT/);
  assert.throws(() => resolvePorts({ E2E_FRONTEND_PORT: '70000' }), /E2E_FRONTEND_PORT/);
  assert.throws(
    () => resolvePorts({ E2E_BACKEND_PORT: '4100', E2E_FRONTEND_PORT: '4100' }),
    /must be different ports/
  );
});

test('probes distinct, bindable ports that nothing else holds', async () => {
  // Occupy two ports first: a probed pair must avoid them, never collide.
  const occupied = await Promise.all([listen(0), listen(0)]);
  const taken = occupied.map((server) => server.address().port);
  try {
    const ports = resolvePorts({});
    assert.notStrictEqual(ports.backendPort, ports.frontendPort);
    for (const port of [ports.backendPort, ports.frontendPort]) {
      assert.ok(!taken.includes(port), `probed port ${port} is already in use`);
      assert.ok(await canBind(port), `probed port ${port} should be free`);
    }
  } finally {
    await Promise.all(occupied.map((server) => new Promise((resolve) => server.close(resolve))));
  }
});

test('a pinned backend port is never reused for the probed frontend', () => {
  const ports = resolvePorts({ E2E_BACKEND_PORT: '3103' });
  assert.strictEqual(ports.backendPort, 3103);
  assert.notStrictEqual(ports.frontendPort, 3103);
});
