// Starts the backend (nodemon) and the frontend (Vite) together.
// CodeDen's "Test app" runs this through `npm run dev`.
const { spawn, spawnSync } = require('child_process');
const path = require('path');

const isWindows = process.platform === 'win32';
const root = path.resolve(__dirname, '..');

console.log('[dev] Backend: http://127.0.0.1:3003  |  App: http://127.0.0.1:5173');

function start(name, cwd) {
  // npm is npm.cmd on Windows, which needs a shell (a single command string
  // avoids Node's shell-with-args deprecation warning).
  const child = isWindows
    ? spawn('npm run dev', { cwd, stdio: 'inherit', shell: true })
    // Own process group on POSIX so the whole npm -> nodemon/vite tree can be stopped.
    : spawn('npm', ['run', 'dev'], { cwd, stdio: 'inherit', detached: true });

  child.on('error', (err) => {
    console.error(`[dev] Failed to start ${name}: ${err.message}`);
    stopAll(1);
  });

  child.on('exit', (code, signal) => {
    if (shuttingDown) return;
    console.log(`[dev] ${name} exited (${signal || code}); stopping the other server.`);
    stopAll(code === null ? 1 : code);
  });

  return child;
}

function terminate(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;

  if (isWindows) {
    // Kill the whole tree: cmd.exe -> npm -> nodemon/vite -> node.
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }

  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      // Already gone.
    }
  }
}

let shuttingDown = false;

function stopAll(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  terminate(backend);
  terminate(frontend);
  process.exit(code);
}

const backend = start('backend', path.join(root, 'backend'));
const frontend = start('frontend', path.join(root, 'frontend'));

process.on('SIGINT', () => {
  console.log('\n[dev] Stopping servers...');
  stopAll(0);
});

process.on('SIGTERM', () => {
  stopAll(0);
});
