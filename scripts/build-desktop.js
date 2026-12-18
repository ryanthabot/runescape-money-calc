#!/usr/bin/env node
'use strict';

// The desktop build as one command: npm run build:desktop.
//
//   node scripts/build-desktop.js [--dry-run]
//
// Five steps, each started only when the one before it succeeded. The first
// failure ends the chain with that step's exit code.
//
//   1. npm run build:frontend    the built UI
//   2. npm run build:backend     the backend's production dependencies
//   3. npm run rebuild:native    the backend's better-sqlite3 must load under Electron
//   4. npm exec -- electron-builder --win --publish <policy>
//   5. npm run smoke:packaged    the packaged app must start and answer /api/health
//
// electron-builder is the root dependency's binary, so it is started the way
// npm starts any dependency's binary; the runner needs to know nothing about
// where the package keeps its entry file.
//
// The publish policy is the one decision the chain makes, and it comes from
// the environment: `always` when CI_COMMIT_TAG is set (the release workflow
// runs on a tag) or RS_CALC_PUBLISH is `always`; `never` otherwise. It is
// always stated. With a publish block in the configuration, an unflagged
// electron-builder 26 publishes on its own whenever it finds a release tag or
// runs on a CI machine (there it would create a draft release), so a plain
// build has to say `never` as much as a release has to say `always`. Nothing
// else in the environment is touched: EP_DRAFT, the tokens and everything
// else pass through to electron-builder as they are.
//
// The policy and the command list are pure functions of their inputs and are
// tested in backend/test/build-desktop.test.js; requiring this file starts
// nothing.

const { spawn } = require('child_process');

const USAGE = `Usage: node scripts/build-desktop.js [--dry-run]

The desktop build, in five steps that stop at the first failure:
npm run build:frontend, npm run build:backend, npm run rebuild:native,
npm exec -- electron-builder --win --publish <policy>, npm run smoke:packaged.

The policy is "always" when CI_COMMIT_TAG is set (the release workflow runs on
a tag) or RS_CALC_PUBLISH is "always", and "never" otherwise. The rest of the
environment passes through to electron-builder untouched.

  --dry-run   Print the policy and the five commands; run nothing.
  --help      This text.

Exit code 0 when every step succeeded, otherwise the exit code of the step
that failed.`;

// A tag is a non-empty string: an empty CI_COMMIT_TAG names no release.
const hasTag = (env) => typeof env.CI_COMMIT_TAG === 'string' && env.CI_COMMIT_TAG.trim() !== '';

/**
 * Whether electron-builder uploads what it built.
 *
 * @param {{ CI_COMMIT_TAG?: string, RS_CALC_PUBLISH?: string }} [env]
 * @returns {'always' | 'never'}
 */
function publishPolicy(env = {}) {
  if (hasTag(env)) return 'always';
  // Only the exact word: anything else, including a typo, publishes nothing.
  if (env.RS_CALC_PUBLISH === 'always') return 'always';
  return 'never';
}

/**
 * How to start npm. Under `npm run` the variable npm_execpath is npm's own
 * script (under yarn and pnpm too), which runs under the current Node
 * without a shell; without it, npm comes from the PATH, and on Windows that
 * is a .cmd file, which can only be started through a shell.
 *
 * @param {object} [env]
 * @param {string} [platform]
 * @param {string} [node]  The Node that runs this script.
 * @returns {{ command: string, args: string[], shell: boolean }}
 */
function npmCommand(env = process.env, platform = process.platform, node = process.execPath) {
  if (env.npm_execpath) return { command: node, args: [env.npm_execpath], shell: false };
  return platform === 'win32'
    ? { command: 'npm.cmd', args: [], shell: true }
    : { command: 'npm', args: [], shell: false };
}

/**
 * The five commands of the chain, in order. electron-builder is started
 * through `npm exec` as the root dependency's binary.
 *
 * @param {{
 *   policy: 'always' | 'never',
 *   npm: { command: string, args: string[], shell: boolean }
 * }} context  npm as a command to start.
 * @returns {Array<{ name: string, label: string, command: string, args: string[], shell: boolean }>}
 */
function buildSteps({ policy, npm }) {
  const run = (script) => ({
    name: script,
    label: `npm run ${script}`,
    command: npm.command,
    args: [...npm.args, 'run', script],
    shell: npm.shell
  });
  return [
    run('build:frontend'),
    run('build:backend'),
    run('rebuild:native'),
    {
      name: 'electron-builder',
      label: `npm exec -- electron-builder --win --publish ${policy}`,
      command: npm.command,
      args: [...npm.args, 'exec', '--', 'electron-builder', '--win', '--publish', policy],
      shell: npm.shell
    },
    run('smoke:packaged')
  ];
}

/**
 * Starts one step with this process's stdio and environment, and resolves
 * with its exit code (1 when it could not start or was stopped by a signal).
 *
 * @param {{ name: string, command: string, args: string[], shell?: boolean }} step
 * @param {Function} [start]  spawn, replaced in tests.
 * @returns {Promise<number>}
 */
function runStep(step, start = spawn) {
  return new Promise((resolve) => {
    const child = start(step.command, step.args, { stdio: 'inherit', shell: Boolean(step.shell) });
    child.on('error', (err) => {
      console.error(`build-desktop: could not start ${step.name}: ${err.message}`);
      resolve(1);
    });
    child.on('close', (code, signal) => {
      if (code === null) {
        console.error(`build-desktop: ${step.name} was stopped by ${signal}`);
        resolve(1);
      } else {
        resolve(code);
      }
    });
  });
}

/**
 * Runs the steps in order and returns the first failure's exit code, or 0.
 *
 * @param {Array<object>} steps
 * @param {(step: object) => Promise<number>} [run]
 * @param {(message: string) => void} [log]
 * @returns {Promise<number>}
 */
async function runChain(steps, run = runStep, log = (message) => console.log(message)) {
  for (const [index, step] of steps.entries()) {
    log(`build-desktop: [${index + 1}/${steps.length}] ${step.label}`);
    const code = await run(step);
    if (code !== 0) {
      log(`build-desktop: ${step.name} failed with exit code ${code}; the remaining steps are not run.`);
      return code;
    }
  }
  log('build-desktop: all steps succeeded.');
  return 0;
}

/**
 * @param {string[]} argv  The arguments after the script path.
 * @returns {{ dryRun: boolean, help: boolean }}
 */
function parseArgs(argv) {
  const options = { dryRun: false, help: false };
  for (const arg of argv) {
    if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      throw new Error(`unknown argument "${arg}"`);
    }
  }
  return options;
}

const quote = (arg) => (/[\s"^&|<>()]/.test(arg) ? JSON.stringify(arg) : arg);

/**
 * @param {string[]} [argv]
 * @returns {Promise<number>}  The process exit code.
 */
async function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (err) {
    console.error(`build-desktop: ${err.message}\n\n${USAGE}`);
    return 1;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }

  const policy = publishPolicy(process.env);
  const steps = buildSteps({ policy, npm: npmCommand() });

  if (options.dryRun) {
    const why = hasTag(process.env)
      ? `CI_COMMIT_TAG is set (${process.env.CI_COMMIT_TAG})`
      : policy === 'always'
        ? 'RS_CALC_PUBLISH is "always"'
        : 'neither CI_COMMIT_TAG is set nor RS_CALC_PUBLISH is "always"';
    console.log(`build-desktop: publish policy "${policy}" (${why}). Would run:`);
    for (const [index, step] of steps.entries()) {
      console.log(`  [${index + 1}/${steps.length}] ${step.label}`);
      console.log(`      ${[step.command, ...step.args].map(quote).join(' ')}`);
    }
    return 0;
  }

  return runChain(steps);
}

module.exports = { publishPolicy, npmCommand, buildSteps, runStep, runChain, parseArgs, main };

if (require.main === module) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(`build-desktop: ${err && err.stack ? err.stack : err}`);
      process.exitCode = 1;
    }
  );
}
