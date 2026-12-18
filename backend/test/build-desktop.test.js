// Unit tests for scripts/build-desktop.js (issues #159 and #164): the
// publish policy read from the environment, the five commands of the chain,
// how npm is started, and that the chain stops at the first failure. No
// process is started here: the runner takes its command and spawn as
// arguments.
const {
  publishPolicy,
  npmCommand,
  buildSteps,
  runStep,
  runChain,
  parseArgs
} = require('../../scripts/build-desktop');

const NPM = { command: 'C:\\node\\node.exe', args: ['C:\\npm\\bin\\npm-cli.js'], shell: false };

describe('publishPolicy', () => {
  it('is never without a tag or an explicit request', () => {
    expect(publishPolicy({})).toBe('never');
    expect(publishPolicy(undefined)).toBe('never');
    expect(publishPolicy({ RS_CALC_PUBLISH: 'never' })).toBe('never');
  });

  it('is always when CI_COMMIT_TAG is set, as in the release workflow', () => {
    expect(publishPolicy({ CI_COMMIT_TAG: 'v2.0.0-beta.1' })).toBe('always');
    expect(publishPolicy({ CI_COMMIT_TAG: 'v2.0.0-beta.1', RS_CALC_PUBLISH: 'never' })).toBe('always');
  });

  it('is always when RS_CALC_PUBLISH is exactly always', () => {
    expect(publishPolicy({ RS_CALC_PUBLISH: 'always' })).toBe('always');
    expect(publishPolicy({ RS_CALC_PUBLISH: 'always', EP_DRAFT: 'true', GH_TOKEN: 'secret' })).toBe('always');
  });

  it('treats an empty tag and any other value as no request to publish', () => {
    expect(publishPolicy({ CI_COMMIT_TAG: '' })).toBe('never');
    expect(publishPolicy({ CI_COMMIT_TAG: '   ' })).toBe('never');
    expect(publishPolicy({ CI_COMMIT_TAG: undefined })).toBe('never');
    expect(publishPolicy({ RS_CALC_PUBLISH: 'ALWAYS' })).toBe('never');
    expect(publishPolicy({ RS_CALC_PUBLISH: ' always' })).toBe('never');
    expect(publishPolicy({ RS_CALC_PUBLISH: 'onTag' })).toBe('never');
    expect(publishPolicy({ RS_CALC_PUBLISH: true })).toBe('never');
  });
});

describe('buildSteps', () => {
  const context = { policy: 'never', npm: NPM };
  const labels = (steps) => steps.map((step) => step.label);

  it('runs the five steps of the desktop build in order', () => {
    const steps = buildSteps(context);
    expect(labels(steps)).toEqual([
      'npm run build:frontend',
      'npm run build:backend',
      'npm run rebuild:native',
      'npm exec -- electron-builder --win --publish never',
      'npm run smoke:packaged'
    ]);
    expect(steps.map((step) => step.name)).toEqual([
      'build:frontend',
      'build:backend',
      'rebuild:native',
      'electron-builder',
      'smoke:packaged'
    ]);
  });

  it('starts each npm script through npm itself, without a shell', () => {
    for (const step of buildSteps(context).filter((it) => it.name !== 'electron-builder')) {
      expect(step.command).toBe(NPM.command);
      expect(step.args).toEqual([...NPM.args, 'run', step.name]);
      expect(step.shell).toBe(false);
    }
  });

  it('starts electron-builder, the root dependency\'s binary, through npm exec with the policy stated', () => {
    const [, , , packaging] = buildSteps(context);
    expect(packaging).toEqual({
      name: 'electron-builder',
      label: 'npm exec -- electron-builder --win --publish never',
      command: NPM.command,
      args: [...NPM.args, 'exec', '--', 'electron-builder', '--win', '--publish', 'never'],
      shell: false
    });

    const [, , , releasing] = buildSteps({ ...context, policy: 'always' });
    expect(releasing.args).toEqual([...NPM.args, 'exec', '--', 'electron-builder', '--win', '--publish', 'always']);
    expect(releasing.label).toBe('npm exec -- electron-builder --win --publish always');
  });

  it('changes nothing but the policy between a plain build and a release', () => {
    const plain = buildSteps(context);
    const release = buildSteps({ ...context, policy: 'always' });
    expect(release.slice(0, 3)).toEqual(plain.slice(0, 3));
    expect(release[4]).toEqual(plain[4]);
  });
});

describe('npmCommand', () => {
  it('uses the npm that started the script, under the current Node, without a shell', () => {
    expect(npmCommand({ npm_execpath: 'C:\\Program Files\\nodejs\\npm\\bin\\npm-cli.js' }, 'win32', 'node.exe')).toEqual(
      { command: 'node.exe', args: ['C:\\Program Files\\nodejs\\npm\\bin\\npm-cli.js'], shell: false }
    );
  });

  it('falls back to npm on the PATH, through a shell where npm is a .cmd file', () => {
    expect(npmCommand({}, 'win32', 'node.exe')).toEqual({ command: 'npm.cmd', args: [], shell: true });
    expect(npmCommand({}, 'linux', 'node.exe')).toEqual({ command: 'npm', args: [], shell: false });
  });
});

describe('runChain', () => {
  const steps = buildSteps({ policy: 'never', npm: NPM });

  it('runs every step in order when each succeeds', async () => {
    const ran = [];
    await expect(runChain(steps, async (step) => (ran.push(step.name), 0), () => {})).resolves.toBe(0);
    expect(ran).toEqual(['build:frontend', 'build:backend', 'rebuild:native', 'electron-builder', 'smoke:packaged']);
  });

  it('stops at the first failure and returns its exit code', async () => {
    const ran = [];
    const run = async (step) => {
      ran.push(step.name);
      return step.name === 'rebuild:native' ? 3 : 0;
    };
    const log = jest.fn();

    await expect(runChain(steps, run, log)).resolves.toBe(3);
    expect(ran).toEqual(['build:frontend', 'build:backend', 'rebuild:native']);
    expect(log).toHaveBeenLastCalledWith(
      'build-desktop: rebuild:native failed with exit code 3; the remaining steps are not run.'
    );
  });

  it('never starts the smoke test after a failed packaging', async () => {
    const run = jest.fn(async (step) => (step.name === 'electron-builder' ? 1 : 0));
    await expect(runChain(steps, run, () => {})).resolves.toBe(1);
    expect(run.mock.calls.map(([step]) => step.name)).not.toContain('smoke:packaged');
  });

  it('announces each step', async () => {
    const log = jest.fn();
    await runChain(steps, async () => 0, log);
    expect(log.mock.calls[0][0]).toBe('build-desktop: [1/5] npm run build:frontend');
    expect(log.mock.calls[4][0]).toBe('build-desktop: [5/5] npm run smoke:packaged');
    expect(log).toHaveBeenLastCalledWith('build-desktop: all steps succeeded.');
  });
});

describe('runStep', () => {
  // A stand-in for spawn: it hands back a child-like object and, a tick
  // later, emits what the real child would.
  const startReturning = (emit) => () => {
    const listeners = {};
    const child = {
      on: (event, listener) => (listeners[event] = listener)
    };
    setImmediate(() => emit(listeners));
    return child;
  };

  it('starts the step with the inherited stdio and resolves with its exit code', async () => {
    const start = jest.fn(startReturning((listeners) => listeners.close(0, null)));

    await expect(runStep({ name: 'a', command: 'cmd', args: ['x'], shell: false }, start)).resolves.toBe(0);
    expect(start).toHaveBeenCalledWith('cmd', ['x'], { stdio: 'inherit', shell: false });
  });

  it('starts a .cmd step through a shell', async () => {
    const start = jest.fn(startReturning((listeners) => listeners.close(0, null)));

    await expect(runStep({ name: 'a', command: 'npm.cmd', args: ['run', 'x'], shell: true }, start)).resolves.toBe(0);
    expect(start).toHaveBeenCalledWith('npm.cmd', ['run', 'x'], { stdio: 'inherit', shell: true });
  });

  it('resolves with 1 when the step could not start or was stopped by a signal', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(runStep({ name: 'a', command: 'nope', args: [] }, startReturning((l) => l.error(new Error('ENOENT'))))).resolves.toBe(1);
      await expect(runStep({ name: 'a', command: 'cmd', args: [] }, startReturning((l) => l.close(null, 'SIGINT')))).resolves.toBe(1);
      expect(error).toHaveBeenCalledWith('build-desktop: could not start a: ENOENT');
      expect(error).toHaveBeenCalledWith('build-desktop: a was stopped by SIGINT');
    } finally {
      error.mockRestore();
    }
  });
});

describe('parseArgs', () => {
  it('builds by default', () => {
    expect(parseArgs([])).toEqual({ dryRun: false, help: false });
  });

  it('reads --dry-run and --help', () => {
    expect(parseArgs(['--dry-run'])).toEqual({ dryRun: true, help: false });
    expect(parseArgs(['--help'])).toEqual({ dryRun: false, help: true });
    expect(parseArgs(['-h'])).toEqual({ dryRun: false, help: true });
  });

  it('refuses anything else', () => {
    expect(() => parseArgs(['--publish', 'always'])).toThrow(/unknown argument "--publish"/);
    expect(() => parseArgs(['v1.0.0'])).toThrow(/unknown argument "v1.0.0"/);
  });
});
