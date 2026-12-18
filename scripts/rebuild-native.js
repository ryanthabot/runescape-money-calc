#!/usr/bin/env node
'use strict';

// Makes the backend's native module load inside the installed Electron
// before electron-builder packages it.
//
//   node scripts/rebuild-native.js             check; rebuild only if the check fails
//   node scripts/rebuild-native.js --force     rebuild first, then check
//   node scripts/rebuild-native.js --dry-run   print what it would do
//
// desktop/main.js requires the backend in-process, so better-sqlite3 is
// loaded by Electron's Node, which reports a NODE_MODULE_VERSION of its own.
// A binary compiled for plain Node fails there, and @electron/rebuild is what
// rebuilds it for Electron.
//
// The check comes first because better-sqlite3 13 ships a Node-API binary in
// its npm package (prebuilds/<platform>-<arch>.node). Node-API is stable
// across Node and Electron versions, so that one file loads in both, and its
// binding.gyp builds nothing while a prebuild is present: a forced rebuild
// would download the Electron headers, run an empty build and change no
// binary. So the installed Electron is started on better-sqlite3-electron-
// probe.js: when the module loads and answers SELECT 1 there is nothing to
// do; when it does not, @electron/rebuild runs and the probe is repeated.
// The probe gets a scratch Chromium profile, so the build writes nothing
// into %APPDATA%.
//
// What a build needs from this script is decided by exported pure functions
// (the options, the command line, the argument parsing); they are tested in
// backend/test/rebuild-native.test.js. Electron and @electron/rebuild are
// only ever loaded inside the functions that use them, so requiring this
// file has no side effects.

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// The backend's native modules, as they are named in backend/package.json.
const MODULES = ['better-sqlite3'];

// The Electron probe compiles nothing, so it is quick; the limit only stops a
// hung Electron from hanging the build.
const PROBE_TIMEOUT_MS = 120000;

const USAGE = `Usage: node scripts/rebuild-native.js [--force] [--dry-run]

Makes backend/node_modules/${MODULES.join(', ')} load inside the installed Electron.
The installed Electron is started on scripts/better-sqlite3-electron-probe.js
(requires the module, runs SELECT 1). When that fails, the module is rebuilt
for the installed Electron with @electron/rebuild (${MODULES.join(', ')} only,
forced) and the probe runs again.

  --force     Rebuild first, even when the check passes.
  --dry-run   Print the rebuild's options and command; change nothing.
  --help      This text.

Exit code 0 when the module loads under Electron, 1 otherwise.`;

/**
 * @param {string[]} argv  The arguments after the script path.
 * @returns {{ force: boolean, dryRun: boolean, help: boolean }}
 */
function parseArgs(argv) {
  const options = { force: false, dryRun: false, help: false };
  for (const arg of argv) {
    if (arg === '--force') {
      options.force = true;
    } else if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      throw new Error(`unknown argument "${arg}"`);
    }
  }
  return options;
}

/**
 * The options for @electron/rebuild's Node API (its `rebuild()`).
 *
 * `buildPath` is the directory whose node_modules is rebuilt: the backend's,
 * since that is where better-sqlite3 is installed (the CLI's --module-dir
 * lands here). `onlyModules` keeps the walk to the listed modules whatever
 * else the tree contains, and `force` rebuilds regardless of any marker an
 * earlier rebuild left behind.
 *
 * @param {{ backendDir: string, electronVersion: string, arch: string }} context
 */
function rebuildOptions({ backendDir, electronVersion, arch }) {
  return {
    buildPath: backendDir,
    electronVersion,
    onlyModules: [...MODULES],
    force: true,
    arch
  };
}

/**
 * The same rebuild through @electron/rebuild's command-line tool, used when
 * its library cannot be loaded. Plain arguments, no shell: the tool's script
 * runs under the current Node.
 *
 * @param {{ backendDir: string, electronVersion: string, arch: string, cliScript: string }} context
 * @returns {{ command: string, args: string[] }}
 */
function rebuildCommand({ backendDir, electronVersion, arch, cliScript }) {
  return {
    command: process.execPath,
    args: [
      cliScript,
      '--force',
      '--only',
      MODULES.join(','),
      '--module-dir',
      backendDir,
      '--version',
      electronVersion,
      '--arch',
      arch
    ]
  };
}

/**
 * Runs the rebuild: through the Node API when `loadApi()` delivers one, and
 * through the command line otherwise. An error from the rebuild itself is
 * reported, not retried on the command line.
 *
 * @param {{
 *   apiOptions: object,
 *   command: { command: string, args: string[] },
 *   loadApi?: () => Promise<{ rebuild?: Function }>,
 *   runCommand?: (command: { command: string, args: string[] }) => number,
 *   log?: (message: string) => void
 * }} params
 * @returns {Promise<'api' | 'cli'>}  Which path ran.
 */
async function runRebuild({
  apiOptions,
  command,
  loadApi = () => import('@electron/rebuild'),
  runCommand = (it) => {
    const result = spawnSync(it.command, it.args, { stdio: 'inherit' });
    if (result.error) throw result.error;
    return result.status === null ? 1 : result.status;
  },
  log = (message) => console.log(message)
}) {
  let api = null;
  try {
    api = await loadApi();
  } catch {
    // Not installed, or this Node cannot import it: the command line does
    // the same work.
    api = null;
  }

  if (api && typeof api.rebuild === 'function') {
    const running = api.rebuild(apiOptions);
    if (running.lifecycle && typeof running.lifecycle.on === 'function') {
      running.lifecycle.on('modules-found', (names) => {
        log(names.length > 0 ? `rebuild-native: building ${names.join(', ')}` : 'rebuild-native: no native module found');
      });
    }
    await running;
    return 'api';
  }

  const status = runCommand(command);
  if (status !== 0) {
    throw new Error(`electron-rebuild exited with code ${status}`);
  }
  return 'cli';
}

/**
 * What a finished probe means.
 *
 * @param {{ status: number | null, signal?: string | null, stdout?: string, stderr?: string, error?: Error }} result
 * @returns {{ ok: boolean, output: string }}
 */
function probeResult({ status, signal, stdout, stderr, error }) {
  const output = [stdout, stderr]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean)
    .join('\n');
  if (status === 0) return { ok: true, output };

  const reason = error
    ? `Electron could not start: ${error.message}`
    : signal
      ? `Electron was stopped by ${signal}`
      : `Electron exited with code ${status}`;
  return { ok: false, output: output ? `${output}\n(${reason})` : reason };
}

/**
 * Starts the installed Electron on the probe for one module directory. The
 * probe needs no Chromium profile, so it gets a scratch one under the system
 * temp folder: the build then writes nothing into %APPDATA%.
 *
 * @param {{ electronPath: string, probeScript: string, moduleDir: string }} context
 * @param {Function} [spawn]  spawnSync, replaced in tests.
 * @returns {{ ok: boolean, output: string }}
 */
function runProbe({ electronPath, probeScript, moduleDir }, spawn = spawnSync) {
  const env = { ...process.env };
  // Either switch, inherited from the caller, would change what Electron runs.
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_NO_ATTACH_CONSOLE;
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-calc-native-probe-'));
  try {
    const result = spawn(electronPath, [`--user-data-dir=${profileDir}`, probeScript, moduleDir], {
      encoding: 'utf8',
      env,
      timeout: PROBE_TIMEOUT_MS
    });
    return probeResult(result);
  } finally {
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

/**
 * Where everything is: the repository root from this file's location, the
 * backend's module, and the installed Electron and @electron/rebuild.
 * Downloads nothing; the Electron binary is located only when a probe runs.
 */
function resolveContext() {
  const repoRoot = path.resolve(__dirname, '..');
  const electronPackage = path.dirname(require.resolve('electron/package.json'));
  const rebuildPackage = path.resolve(path.dirname(require.resolve('@electron/rebuild')), '..');
  const rebuildBin = JSON.parse(fs.readFileSync(path.join(rebuildPackage, 'package.json'), 'utf8')).bin;
  return {
    repoRoot,
    backendDir: path.join(repoRoot, 'backend'),
    moduleDir: path.join(repoRoot, 'backend', 'node_modules', ...MODULES[0].split('/')),
    probeScript: path.join(__dirname, 'better-sqlite3-electron-probe.js'),
    electronDir: electronPackage,
    // Read from the installed package; the packaging uses the same Electron.
    electronVersion: JSON.parse(fs.readFileSync(path.join(electronPackage, 'package.json'), 'utf8')).version,
    cliScript: path.join(rebuildPackage, rebuildBin['electron-rebuild']),
    arch: process.arch
  };
}

const indent = (text) =>
  text
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n');

/**
 * @param {string[]} [argv]
 * @returns {Promise<number>}  The process exit code.
 */
async function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (err) {
    console.error(`rebuild-native: ${err.message}\n\n${USAGE}`);
    return 1;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }

  let context;
  try {
    context = resolveContext();
  } catch (err) {
    console.error(`rebuild-native: ${err.message} (run "npm install" at the repository root)`);
    return 1;
  }

  const apiOptions = rebuildOptions(context);
  const command = rebuildCommand(context);
  const target = `${MODULES.join(', ')} for Electron ${context.electronVersion} (${context.arch})`;

  if (options.dryRun) {
    console.log(`rebuild-native: would rebuild ${target}`);
    console.log(`  API: rebuild(${JSON.stringify(apiOptions)})`);
    console.log(`  CLI: ${command.command} ${command.args.join(' ')}`);
    return 0;
  }

  // require('electron') is the installed binary's path; since Electron 44 it
  // is downloaded on first use, which is also what electron-builder needs.
  context.electronPath = require('electron');

  if (!options.force) {
    const before = runProbe(context);
    if (before.ok) {
      console.log(`rebuild-native: ${target}: the module already loads, nothing to rebuild`);
      console.log(indent(before.output));
      return 0;
    }
    console.warn(`rebuild-native: ${target}: the module does not load under Electron. Rebuilding it.`);
    console.warn(indent(before.output));
  }

  try {
    const how = await runRebuild({ apiOptions, command });
    console.log(`rebuild-native: @electron/rebuild finished (${how === 'api' ? 'Node API' : 'command line'})`);
  } catch (err) {
    console.error(`rebuild-native: the rebuild failed: ${err && err.message ? err.message : err}`);
    return 1;
  }

  const after = runProbe(context);
  if (!after.ok) {
    console.error(`rebuild-native: ${target}: the module still does not load under Electron after the rebuild.`);
    console.error(indent(after.output));
    return 1;
  }
  console.log(`rebuild-native: rebuilt ${target}; the module loads.`);
  console.log(indent(after.output));
  return 0;
}

module.exports = {
  MODULES,
  PROBE_TIMEOUT_MS,
  parseArgs,
  rebuildOptions,
  rebuildCommand,
  runRebuild,
  probeResult,
  runProbe,
  resolveContext,
  main
};

if (require.main === module) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(`rebuild-native: ${err && err.stack ? err.stack : err}`);
      process.exitCode = 1;
    }
  );
}
