const { execFileSync } = require('child_process');

// The e2e suite starts a real backend and the Vite dev server, so a run needs
// two ports nothing else on the machine is using. Probing at config load keeps
// concurrent runs (two checkouts, two agents) from sharing them: a fixed pair
// makes the second run collide, and its teardown stops the first run's servers.
// E2E_BACKEND_PORT / E2E_FRONTEND_PORT pin them when a developer wants a
// predictable URL.
function parsePort(value, name) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} must be a port number between 1 and 65535, got ${JSON.stringify(value)}`);
  }
  return port;
}

// Binding in this process would hold the port for the web servers, so a
// short-lived child binds port 0, reports what the OS handed out and exits,
// releasing it again.
function probeFreePort() {
  const script = [
    "const net = require('net');",
    'const server = net.createServer();',
    "server.listen(0, '127.0.0.1', () => {",
    '  process.stdout.write(String(server.address().port));',
    '  server.close();',
    '});',
  ].join('\n');
  const output = execFileSync(process.execPath, ['-e', script], {
    encoding: 'utf8',
    windowsHide: true,
  });
  return parsePort(output.trim(), 'probed port');
}

function resolvePorts(env = process.env) {
  const backendPort = env.E2E_BACKEND_PORT
    ? parsePort(env.E2E_BACKEND_PORT, 'E2E_BACKEND_PORT')
    : probeFreePort();

  let frontendPort;
  if (env.E2E_FRONTEND_PORT) {
    frontendPort = parsePort(env.E2E_FRONTEND_PORT, 'E2E_FRONTEND_PORT');
    if (frontendPort === backendPort) {
      throw new Error('E2E_BACKEND_PORT and E2E_FRONTEND_PORT must be different ports');
    }
  } else {
    do {
      frontendPort = probeFreePort();
    } while (frontendPort === backendPort);
  }

  // Playwright loads the config again in every worker and web server child.
  // Pin the probed pair in the environment so all of them agree on one run's
  // ports instead of probing a fresh pair each time.
  if (env === process.env) {
    env.E2E_BACKEND_PORT = String(backendPort);
    env.E2E_FRONTEND_PORT = String(frontendPort);
  }

  return {
    backendPort,
    frontendPort,
    backendUrl: `http://127.0.0.1:${backendPort}`,
    frontendUrl: `http://127.0.0.1:${frontendPort}`,
  };
}

module.exports = { resolvePorts, probeFreePort };
