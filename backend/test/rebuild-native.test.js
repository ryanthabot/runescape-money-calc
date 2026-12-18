// Pure unit tests for scripts/rebuild-native.js (issue #164): the options it
// hands @electron/rebuild's Node API, the command line it falls back to, its
// argument parsing, and how it reads a probe. Electron and @electron/rebuild
// are never loaded here: the script only requires them inside the functions
// that run them.
const fs = require('fs');

const {
  MODULES,
  parseArgs,
  rebuildOptions,
  rebuildCommand,
  runRebuild,
  probeResult,
  runProbe
} = require('../../scripts/rebuild-native');

const CONTEXT = {
  backendDir: 'C:\\repo\\backend',
  electronVersion: '44.5.1',
  arch: 'x64',
  cliScript: 'C:\\repo\\node_modules\\@electron\\rebuild\\lib\\cli.js'
};

describe('rebuildOptions', () => {
  it('rebuilds only better-sqlite3 in the backend, forced, for the installed Electron', () => {
    expect(rebuildOptions(CONTEXT)).toEqual({
      buildPath: CONTEXT.backendDir,
      electronVersion: '44.5.1',
      onlyModules: ['better-sqlite3'],
      force: true,
      arch: 'x64'
    });
  });

  it('follows the Electron version and architecture it is given', () => {
    const options = rebuildOptions({ ...CONTEXT, electronVersion: '45.0.0', arch: 'arm64' });
    expect(options.electronVersion).toBe('45.0.0');
    expect(options.arch).toBe('arm64');
  });

  it('hands out a fresh module list each time', () => {
    expect(rebuildOptions(CONTEXT).onlyModules).not.toBe(rebuildOptions(CONTEXT).onlyModules);
    expect(MODULES).toEqual(['better-sqlite3']);
  });
});

describe('rebuildCommand', () => {
  it('is the equivalent of npx @electron/rebuild --force --only better-sqlite3 --module-dir backend', () => {
    expect(rebuildCommand(CONTEXT)).toEqual({
      command: process.execPath,
      args: [
        CONTEXT.cliScript,
        '--force',
        '--only',
        'better-sqlite3',
        '--module-dir',
        CONTEXT.backendDir,
        '--version',
        '44.5.1',
        '--arch',
        'x64'
      ]
    });
  });

  it('runs the tool under the current Node with plain arguments', () => {
    const { command, args } = rebuildCommand(CONTEXT);
    expect(command).toBe(process.execPath);
    expect(args).toHaveLength(10);
    for (const arg of args) {
      expect(arg).not.toMatch(/[|&;<>()$`]/);
    }
  });
});

describe('runProbe', () => {
  it('gives the probe a scratch Chromium profile and removes it afterwards', () => {
    let profileDir = null;
    const spawn = jest.fn((electronPath, args) => {
      expect(args[0]).toMatch(/^--user-data-dir=.*rs-calc-native-probe-/);
      profileDir = args[0].slice('--user-data-dir='.length);
      expect(fs.existsSync(profileDir)).toBe(true);
      return { status: 0, stdout: 'PASS\n', stderr: '' };
    });

    const result = runProbe({ electronPath: 'electron.exe', probeScript: 'probe.js', moduleDir: 'better-sqlite3' }, spawn);

    expect(result).toEqual({ ok: true, output: 'PASS' });
    expect(spawn).toHaveBeenCalledWith(
      'electron.exe',
      [expect.stringMatching(/^--user-data-dir=/), 'probe.js', 'better-sqlite3'],
      expect.objectContaining({ timeout: expect.any(Number) })
    );
    expect(fs.existsSync(profileDir)).toBe(false);
  });

  it('passes no switch on to Electron that would change what runs', () => {
    const previous = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    const env = process.env;
    process.env = previous;
    try {
      runProbe({ electronPath: 'e', probeScript: 'p', moduleDir: 'm' }, (electronPath, args, options) => {
        expect(options.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
        return { status: 0, stdout: '', stderr: '' };
      });
    } finally {
      process.env = env;
    }
  });
});

describe('parseArgs', () => {
  it('checks first by default', () => {
    expect(parseArgs([])).toEqual({ force: false, dryRun: false, help: false });
  });

  it('reads --force, --dry-run and --help in any order', () => {
    expect(parseArgs(['--force'])).toEqual({ force: true, dryRun: false, help: false });
    expect(parseArgs(['--dry-run'])).toEqual({ force: false, dryRun: true, help: false });
    expect(parseArgs(['--help'])).toEqual({ force: false, dryRun: false, help: true });
    expect(parseArgs(['-h'])).toEqual({ force: false, dryRun: false, help: true });
    expect(parseArgs(['--dry-run', '--force'])).toEqual({ force: true, dryRun: true, help: false });
  });

  it('refuses anything else', () => {
    expect(() => parseArgs(['--force', 'better-sqlite3'])).toThrow(/unknown argument "better-sqlite3"/);
    expect(() => parseArgs(['-f'])).toThrow(/unknown argument "-f"/);
    expect(() => parseArgs(['--version', '44.5.1'])).toThrow(/unknown argument "--version"/);
  });
});

describe('runRebuild', () => {
  const apiOptions = rebuildOptions(CONTEXT);
  const command = rebuildCommand(CONTEXT);

  it('uses the Node API with the computed options', async () => {
    const rebuild = jest.fn(() => Promise.resolve());
    const runCommand = jest.fn();

    await expect(runRebuild({ apiOptions, command, loadApi: async () => ({ rebuild }), runCommand })).resolves.toBe(
      'api'
    );
    expect(rebuild).toHaveBeenCalledTimes(1);
    expect(rebuild).toHaveBeenCalledWith(apiOptions);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('names the modules the API found', async () => {
    // The script attaches its listener after rebuild() returns, so the event
    // is emitted on a later microtask, as the real rebuild does on a later tick.
    const listeners = {};
    const running = Promise.resolve();
    running.lifecycle = { on: (event, listener) => (listeners[event] = listener) };
    const apiFor = (names) => async () => ({
      rebuild: () => {
        Promise.resolve().then(() => listeners['modules-found'](names));
        return running;
      }
    });
    const log = jest.fn();

    await runRebuild({ apiOptions, command, loadApi: apiFor(['better-sqlite3']), log });
    expect(log).toHaveBeenCalledWith('rebuild-native: building better-sqlite3');

    const emptyLog = jest.fn();
    await runRebuild({ apiOptions, command, loadApi: apiFor([]), log: emptyLog });
    expect(emptyLog).toHaveBeenCalledWith('rebuild-native: no native module found');
  });

  it('falls back to the command line when the library cannot be loaded', async () => {
    const runCommand = jest.fn(() => 0);

    await expect(
      runRebuild({ apiOptions, command, loadApi: async () => { throw new Error('Cannot find module'); }, runCommand })
    ).resolves.toBe('cli');
    expect(runCommand).toHaveBeenCalledWith(command);
  });

  it('falls back to the command line when the library has no rebuild function', async () => {
    const runCommand = jest.fn(() => 0);

    await expect(runRebuild({ apiOptions, command, loadApi: async () => ({}), runCommand })).resolves.toBe('cli');
    await expect(runRebuild({ apiOptions, command, loadApi: async () => null, runCommand })).resolves.toBe('cli');
    expect(runCommand).toHaveBeenCalledTimes(2);
  });

  it('reports a failed command line', async () => {
    await expect(
      runRebuild({ apiOptions, command, loadApi: async () => ({}), runCommand: () => 1 })
    ).rejects.toThrow('electron-rebuild exited with code 1');
  });

  it('reports a failed rebuild without retrying it on the command line', async () => {
    const runCommand = jest.fn(() => 0);
    const failure = new Error("node-gyp failed to rebuild 'better-sqlite3'");

    await expect(
      runRebuild({ apiOptions, command, loadApi: async () => ({ rebuild: () => Promise.reject(failure) }), runCommand })
    ).rejects.toBe(failure);
    expect(runCommand).not.toHaveBeenCalled();
  });
});

describe('probeResult', () => {
  const output = 'Electron 44.5.1\nPASS: better-sqlite3@13.0.3 loaded under Electron and SELECT 1 answered {"one":1}';

  it('is ok when Electron exited 0, keeping what it printed', () => {
    expect(probeResult({ status: 0, stdout: output, stderr: '' })).toEqual({ ok: true, output });
    expect(probeResult({ status: 0, stdout: 'out\n', stderr: 'err\n' })).toEqual({ ok: true, output: 'out\nerr' });
  });

  it('is not ok when Electron exited with another code, with the error it printed', () => {
    const error = 'The module was compiled against a different Node.js version using NODE_MODULE_VERSION 137.';
    const result = probeResult({ status: 1, stdout: 'FAIL: better-sqlite3 did not load under Electron\n', stderr: error });
    expect(result.ok).toBe(false);
    expect(result.output).toBe(`FAIL: better-sqlite3 did not load under Electron\n${error}\n(Electron exited with code 1)`);
  });

  it('says why when Electron printed nothing', () => {
    expect(probeResult({ status: null, signal: 'SIGTERM' })).toEqual({
      ok: false,
      output: 'Electron was stopped by SIGTERM'
    });
    expect(probeResult({ status: 3221225781 })).toEqual({ ok: false, output: 'Electron exited with code 3221225781' });
    expect(probeResult({ status: null, error: new Error('spawn electron.exe ENOENT') })).toEqual({
      ok: false,
      output: 'Electron could not start: spawn electron.exe ENOENT'
    });
  });

  it('prefers a start error over an exit code', () => {
    expect(probeResult({ status: null, signal: null, error: new Error('ETIMEDOUT') }).output).toBe(
      'Electron could not start: ETIMEDOUT'
    );
  });
});
