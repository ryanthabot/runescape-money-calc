#!/usr/bin/env node
'use strict';

// Starts the packaged portable app once and asks its backend for
// /api/health, so a build that produces an app which does not start fails
// instead of shipping.
//
//   node scripts/smoke-packaged.js [--dist <dir>] [--timeout <seconds>]
//
// The portable executable in dist-desktop/ is started with RS_CALC_DATA_DIR
// pointing at a new folder under the system temp folder and RS_CALC_PORT at
// a port probed free a moment earlier, so the user's database under
// %APPDATA%\runescape-calc\data is never opened. The Chromium profile
// (--user-data-dir) goes to a second new folder for the same reason, and it
// gives this copy a single-instance lock of its own. Then
// http://127.0.0.1:<port>/api/health is polled until it answers 200 (90
// seconds by default), the app is stopped, the scratch folders are removed,
// and the script exits 0. Any other outcome prints what was captured, names
// the cause when it can, and exits 1.
//
// The app is single-instance per Chromium profile. With a profile of its own
// this copy runs beside the user's; if the profile could not be set apart, a
// running copy would make this one hand over to it and exit at once. Either
// way, when the started copy exits before the health check answers, the
// smoke test fails at once and says so instead of waiting for the timeout.
//
// Stopping: the portable executable is an unpacker that starts the app,
// waits for it and then deletes the files it unpacked. The process owning
// the smoke port is the app, so it is the one ended (taskkill /T /F takes
// its children with it); the unpacker then cleans up after it and exits by
// itself. Only an unpacker still running after that is killed as a tree.
//
// When the app does not answer, the cause is printed instead of being left
// in a dialog nobody may be watching: the packaged backend is started once
// more under the installed Electron, straight from the built archive and
// against the same scratch data folder (packaged-backend-probe.js), which is
// what desktop/main.js does to start it.
//
// The pure parts (argument parsing, finding the executable, the poll loop,
// reading which process owns a port, the stop sequence) are exported and
// tested in backend/test/smoke-packaged.test.js with fakes; nothing in this
// file starts a process at require time.

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const DEFAULT_TIMEOUT_SECONDS = 90;
const POLL_INTERVAL_MS = 500;
const REQUEST_TIMEOUT_MS = 3000;
// How long the unpacker gets to remove its files once the app is gone.
const UNPACKER_GRACE_MS = 20000;
const STOP_TIMEOUT_MS = 10000;
// The backend starts in a second or two; the limit only stops a hung Electron.
const DIAGNOSIS_TIMEOUT_MS = 120000;
// The app is a graphical program and prints little; keep the end of it.
const CAPTURE_LIMIT = 32 * 1024;

const USAGE = `Usage: node scripts/smoke-packaged.js [--dist <dir>] [--timeout <seconds>]

Starts the portable app in dist-desktop/ (the .exe that is not the
"<product> Setup <version>.exe" installer) against a scratch data folder
under the system temp folder and a free port, polls
http://127.0.0.1:<port>/api/health until it answers 200, then stops the app.

  --dist <dir>          Where electron-builder wrote the app
                        (default: dist-desktop in the repository).
  --timeout <seconds>   How long to wait for /api/health (default ${DEFAULT_TIMEOUT_SECONDS}).
  --help                This text.

Exit code 0 when the app started, answered 200 and was stopped; 1 otherwise.
The copy started here has a data folder and a Chromium profile of its own,
so it opens neither your database nor your profile, and it runs beside your
own copy of the app.`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {string[]} argv  The arguments after the script path.
 * @returns {{ distDir: string, timeoutMs: number, help: boolean }}
 */
function parseArgs(argv) {
  const options = {
    distDir: path.resolve(__dirname, '..', 'dist-desktop'),
    timeoutMs: DEFAULT_TIMEOUT_SECONDS * 1000,
    help: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const equals = arg.indexOf('=');
    const name = equals === -1 ? arg : arg.slice(0, equals);
    const value = () => (equals === -1 ? argv[i + 1] : arg.slice(equals + 1));

    if (name === '--dist') {
      const dir = value();
      if (!dir || dir.startsWith('--')) throw new Error('--dist needs a directory');
      options.distDir = path.resolve(dir);
    } else if (name === '--timeout') {
      const seconds = Number(value());
      if (!Number.isFinite(seconds) || seconds <= 0) {
        throw new Error('--timeout needs a number of seconds greater than 0');
      }
      options.timeoutMs = seconds * 1000;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      throw new Error(`unknown argument "${arg}"`);
    }
    if (equals === -1 && (name === '--dist' || name === '--timeout')) i += 1;
  }
  return options;
}

// electron-builder names the NSIS installer "<product> Setup <version>.exe"
// and the portable app "<product> <version>.exe".
const INSTALLER_NAME = /\s+Setup\s/;

/**
 * The portable app's file among a directory listing.
 *
 * @param {string[]} fileNames
 * @returns {string}
 */
function pickPortableExe(fileNames) {
  const executables = fileNames.filter((name) => /\.exe$/i.test(name));
  const candidates = executables.filter((name) => !INSTALLER_NAME.test(name) && !/^uninstall/i.test(name));
  if (candidates.length === 1) return candidates[0];

  const namedPortable = candidates.filter((name) => /portable/i.test(name));
  if (namedPortable.length === 1) return namedPortable[0];

  const found = executables.length === 0 ? 'it holds no .exe' : `its executables are ${executables.join(', ')}`;
  throw new Error(
    `cannot tell which file is the portable app in this folder: ${found}. ` +
      'Expected "<product> <version>.exe" beside the "<product> Setup <version>.exe" installer ' +
      '(run electron-builder first).'
  );
}

/**
 * @param {string} distDir
 * @returns {string}  The absolute path of the portable executable.
 */
function findPortableExe(distDir) {
  let entries;
  try {
    entries = fs.readdirSync(distDir);
  } catch (err) {
    throw new Error(`cannot read ${distDir} (${err.code}): run electron-builder first`);
  }
  return path.join(distDir, pickPortableExe(entries));
}

const healthUrl = (port) => `http://127.0.0.1:${port}/api/health`;

/**
 * Polls `url` until it answers 200.
 *
 * @param {{
 *   url: string,
 *   timeoutMs: number,
 *   fetch?: (url: string) => Promise<{ status: number }>,
 *   sleep?: (ms: number) => Promise<void>,
 *   now?: () => number,
 *   exited?: () => ({ code: number | null, signal: string | null } | null),
 *   onAttempt?: (attempt: { attempts: number, elapsedMs: number, lastStatus: number | null, lastError: string | null }) => void,
 * }} params
 * @returns {Promise<object>}  `{ ok: true, attempts, elapsedMs, status }`, or
 *   `{ ok: false, reason: 'exited' | 'timeout', attempts, elapsedMs, lastStatus, lastError, exit }`.
 */
async function pollUntilHealthy({
  url,
  timeoutMs,
  fetch: request = (target) => globalThis.fetch(target, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
  sleep: pause = sleep,
  now = Date.now,
  exited = () => null,
  onAttempt = () => {}
}) {
  const startedAt = now();
  let attempts = 0;
  let lastStatus = null;
  let lastError = null;

  for (;;) {
    const exit = exited();
    if (exit) {
      return { ok: false, reason: 'exited', attempts, elapsedMs: now() - startedAt, lastStatus, lastError, exit };
    }

    attempts += 1;
    try {
      const response = await request(url);
      lastStatus = response.status;
      lastError = null;
      if (response.status === 200) {
        return { ok: true, attempts, elapsedMs: now() - startedAt, status: response.status };
      }
    } catch (err) {
      lastStatus = null;
      lastError = err && err.message ? err.message : String(err);
    }

    const elapsedMs = now() - startedAt;
    if (elapsedMs >= timeoutMs) {
      return { ok: false, reason: 'timeout', attempts, elapsedMs, lastStatus, lastError, exit: null };
    }
    onAttempt({ attempts, elapsedMs, lastStatus, lastError });
    await pause(POLL_INTERVAL_MS);
  }
}

/**
 * The process id listening on `port`, from `netstat -ano -p TCP` output.
 * The state word is left out on purpose: Windows translates it ("ÉCOUTE"),
 * while a line's local address and last column are the same everywhere.
 *
 * @param {string} netstatOutput
 * @param {number} port
 * @returns {number | null}
 */
function parsePortOwner(netstatOutput, port) {
  for (const line of String(netstatOutput).split(/\r?\n/)) {
    const columns = line.trim().split(/\s+/);
    if (columns.length < 5 || columns[0].toUpperCase() !== 'TCP') continue;
    const local = columns[1];
    const separator = local.lastIndexOf(':');
    if (separator === -1 || Number(local.slice(separator + 1)) !== port) continue;
    const pid = Number(columns[columns.length - 1]);
    if (Number.isInteger(pid) && pid > 0) return pid;
  }
  return null;
}

// A probe of the OS for a free port, closed again at once: the same idea as
// desktop/main.js's findFreePort.
function findFreePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, host, () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}

function taskkill(pid) {
  const result = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { encoding: 'utf8' });
  if (result.error) throw result.error;
  return result.status;
}

function portOwner(port) {
  const result = spawnSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8' });
  if (result.error) throw result.error;
  return parsePortOwner(result.stdout, port);
}

/**
 * Ends the app and lets the unpacker clean up after it.
 *
 * @param {{
 *   pid: number,
 *   getExit: () => object | null,
 *   onceExit: (callback: () => void) => void,
 * }} app  The started executable and what is known about its exit.
 * @param {number} port  The port the app's backend listens on.
 * @param {{
 *   ownerOf?: (port: number) => number | null,
 *   kill?: (pid: number) => number,
 *   waitExit?: (app: object, timeoutMs: number) => Promise<object | null>,
 * }} [effects]  Replaced in tests.
 * @returns {Promise<{ exit: object | null, stillRunning: boolean }>}
 */
async function stopApp(app, port, effects = {}) {
  const ownerOf = effects.ownerOf || portOwner;
  const kill = effects.kill || taskkill;
  const waitExit = effects.waitExit || waitForExit;

  if (app.getExit() === null) {
    const owner = ownerOf(port);
    if (owner === null) {
      // Nothing answers on the port: the app never got that far, so there is
      // nothing for the unpacker to wait for. End the unpacker's whole tree.
      kill(app.pid);
    } else {
      // The port's owner is the app. Once it is gone its unpacker sees it,
      // removes the files it unpacked and exits by itself.
      kill(owner);
      if ((await waitExit(app, UNPACKER_GRACE_MS)) === null) kill(app.pid);
    }
  }
  const exit = await waitExit(app, STOP_TIMEOUT_MS);
  return { exit, stillRunning: exit === null };
}

// Resolves with the app's exit once it has exited, or with null when the
// time is up.
function waitForExit(app, timeoutMs) {
  if (app.getExit() !== null) return Promise.resolve(app.getExit());
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(app.getExit()), timeoutMs);
    app.onceExit(() => {
      clearTimeout(timer);
      resolve(app.getExit());
    });
  });
}

/**
 * Starts the portable executable. The returned `app` carries the child
 * process, what it printed and its exit, in the shape stopApp() reads.
 */
function startApp({ exe, port, dataDir, profileDir }) {
  const env = {
    ...process.env,
    RS_CALC_DATA_DIR: dataDir,
    RS_CALC_PORT: String(port)
  };
  // Either would send the packaged app somewhere else.
  delete env.RS_CALC_DEV;
  delete env.ELECTRON_RUN_AS_NODE;

  const child = spawn(exe, [`--user-data-dir=${profileDir}`], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const captured = { stdout: '', stderr: '' };
  const keep = (stream) => (chunk) => {
    captured[stream] = (captured[stream] + chunk.toString()).slice(-CAPTURE_LIMIT);
  };
  child.stdout.on('data', keep('stdout'));
  child.stderr.on('data', keep('stderr'));

  let exit = null;
  // Registered first, so it has recorded the exit before anyone is told.
  child.on('exit', (code, signal) => {
    exit = { code, signal };
  });
  child.on('error', (err) => {
    exit = { code: null, signal: null, error: err.message };
  });

  return { pid: child.pid, captured, getExit: () => exit, onceExit: (callback) => child.once('exit', callback) };
}

function removeScratchDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (err) {
    console.warn(`smoke-packaged: could not remove ${dir}: ${err.message}`);
  }
}

function describeExit(exit) {
  if (!exit) return 'it is still running';
  if (exit.error) return `it could not start: ${exit.error}`;
  return `it exited with code ${exit.code}${exit.signal ? ` (${exit.signal})` : ''}`;
}

const indent = (text) =>
  String(text)
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n');

// What the app printed, for a failure report.
const report = (app) =>
  [`  stdout: ${app.captured.stdout.trim() || '(nothing)'}`, `  stderr: ${app.captured.stderr.trim() || '(nothing)'}`].join('\n');

/**
 * Names the cause when the packaged app did not answer: its backend is
 * started once more under the installed Electron, straight from the packaged
 * archive and against the same scratch data folder. desktop/main.js reports
 * a backend that cannot start in a dialog, which nobody may be watching.
 *
 * @param {{ electronPath: string, appAsar: string, dataDir: string }} context
 * @param {Function} [spawn]  spawnSync, replaced in tests.
 * @returns {string}  What the probe said.
 */
function diagnoseBackendStart({ electronPath, appAsar, dataDir }, spawn = spawnSync) {
  if (!fs.existsSync(appAsar)) return `nothing to examine: ${appAsar} does not exist`;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawn(
    electronPath,
    [path.join(__dirname, 'packaged-backend-probe.js'), appAsar, dataDir],
    { encoding: 'utf8', env, timeout: DIAGNOSIS_TIMEOUT_MS }
  );
  const output = [result.stdout, result.stderr]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean)
    .join('\n');
  if (output) return output;
  return result.error
    ? `the probe could not start: ${result.error.message}`
    : `the probe exited with code ${result.status} and printed nothing`;
}

/**
 * @param {string[]} [argv]
 * @returns {Promise<number>}  The process exit code.
 */
async function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (err) {
    console.error(`smoke-packaged: ${err.message}\n\n${USAGE}`);
    return 1;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  if (process.platform !== 'win32') {
    console.error('smoke-packaged: the packaged app is built for Windows; run this on Windows.');
    return 1;
  }

  let exe;
  try {
    exe = findPortableExe(options.distDir);
  } catch (err) {
    console.error(`smoke-packaged: ${err.message}`);
    return 1;
  }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-calc-smoke-data-'));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-calc-smoke-profile-'));
  const port = await findFreePort();
  const url = healthUrl(port);
  console.log(`smoke-packaged: starting ${exe}`);
  console.log(`smoke-packaged: data ${dataDir}`);
  console.log(`smoke-packaged: profile ${profileDir}, port ${port}, timeout ${options.timeoutMs / 1000}s`);

  const app = startApp({ exe, port, dataDir, profileDir });

  // Ctrl-C in a console does not reach a graphical program: stop it here too.
  const onInterrupt = () => {
    stopApp(app, port).then(() => process.exit(130));
  };
  process.once('SIGINT', onInterrupt);

  let nextNoticeAt = 5000;
  let result = null;
  let body = null;
  let failure = null;
  try {
    result = await pollUntilHealthy({
      url,
      timeoutMs: options.timeoutMs,
      exited: app.getExit,
      onAttempt: ({ attempts, elapsedMs, lastStatus, lastError }) => {
        if (elapsedMs >= nextNoticeAt) {
          nextNoticeAt += 10000;
          const last = lastStatus !== null ? `last answer ${lastStatus}` : `last error ${lastError}`;
          console.log(
            `smoke-packaged: still waiting for ${url} (${attempts} attempts, ${Math.round(elapsedMs / 1000)}s, ${last})`
          );
        }
      }
    });
    if (result.ok) {
      body = await globalThis.fetch(url).then((response) => response.text());
    }
  } catch (err) {
    failure = err && err.message ? err.message : String(err);
  }

  // Whatever happened above, the app is stopped before anything else.
  const stopped = await stopApp(app, port);
  process.removeListener('SIGINT', onInterrupt);
  const captured = report(app);

  // Why the app did not answer, found while its files are still where the
  // build put them. It needs the installed Electron and starts nothing that
  // stays running.
  let diagnosis = null;
  if (failure || !result.ok) {
    try {
      diagnosis = diagnoseBackendStart({
        electronPath: require('electron'),
        appAsar: path.join(path.dirname(exe), 'win-unpacked', 'resources', 'app.asar'),
        dataDir
      });
    } catch (err) {
      diagnosis = `the diagnosis could not run: ${err && err.message ? err.message : err}`;
    }
  }

  // Only now is nothing holding files in the scratch folders.
  if (!stopped.stillRunning) {
    removeScratchDir(dataDir);
    removeScratchDir(profileDir);
  }

  const exit = result && result.exit ? result.exit : stopped.exit;
  const after = (result ? `${result.attempts} attempts, ` : '') + `exit: ${describeExit(exit)}`;
  const explain = () => {
    console.error(captured);
    if (diagnosis !== null) {
      console.error('smoke-packaged: the packaged backend, started on its own under the installed Electron:');
      console.error(indent(diagnosis));
    }
  };

  if (failure) {
    console.error(`smoke-packaged: FAIL. The smoke test itself failed: ${failure}`);
    console.error(`smoke-packaged: ${after}`);
    explain();
    return 1;
  }

  if (!result.ok) {
    const why =
      result.reason === 'exited'
        ? 'The app exited before /api/health answered. It is single-instance: if your own copy is running under this profile, the new one hands over to it and quits at once.'
        : `The app did not answer 200 on ${url} within ${options.timeoutMs / 1000}s.`;
    console.error(`smoke-packaged: FAIL. ${why}`);
    console.error(`smoke-packaged: ${after}`);
    explain();
    return 1;
  }

  console.log(
    `smoke-packaged: ${url} answered 200 after ${result.attempts} attempts (${(result.elapsedMs / 1000).toFixed(1)}s): ${body.trim()}`
  );
  if (stopped.stillRunning) {
    console.error(`smoke-packaged: FAIL. The app (pid ${app.pid}, port ${port}) could not be stopped; end it from the tray or Task Manager.`);
    console.error(captured);
    return 1;
  }
  console.log(`smoke-packaged: the app is stopped (${describeExit(stopped.exit)}); scratch folders removed.`);
  console.log('smoke-packaged: PASS');
  return 0;
}

module.exports = {
  DEFAULT_TIMEOUT_SECONDS,
  POLL_INTERVAL_MS,
  UNPACKER_GRACE_MS,
  STOP_TIMEOUT_MS,
  DIAGNOSIS_TIMEOUT_MS,
  parseArgs,
  pickPortableExe,
  findPortableExe,
  healthUrl,
  pollUntilHealthy,
  parsePortOwner,
  findFreePort,
  stopApp,
  waitForExit,
  startApp,
  removeScratchDir,
  diagnoseBackendStart,
  main
};

if (require.main === module) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(`smoke-packaged: ${err && err.stack ? err.stack : err}`);
      process.exitCode = 1;
    }
  );
}
