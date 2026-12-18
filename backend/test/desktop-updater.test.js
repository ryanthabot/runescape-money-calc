// Pure unit tests for the Electron shell's updater module
// (desktop/updater.js). They live here only to reuse this Jest setup; they
// touch no database and no app code, and no network: `autoUpdater` is a fake
// EventEmitter with the events and methods electron-updater exposes.
const { EventEmitter } = require('events');
const { createUpdater, hasPrerelease } = require('../../desktop/updater');

const MODULE = require.resolve('../../desktop/updater');
const BETA = '2.0.0-beta.1';
const NEXT = '2.0.0-beta.2';
const EVENTS = [
  'update-not-available',
  'update-available',
  'update-downloaded',
  'update-cancelled',
  'error'
];
const IDLE = { status: 'idle', version: BETA, updateVersion: null, error: null };

// A stand-in for electron-updater's autoUpdater. Like the real one it runs one
// check at a time, and the check in flight settles when the test emits an
// event, always after the listeners have run: `update-not-available` and
// `update-available` resolve it, `error` rejects it. Methods are recorded.
function fakeAutoUpdater() {
  const fake = new EventEmitter();
  let check = null;
  fake.checkForUpdates = jest.fn(
    () =>
      new Promise((resolve, reject) => {
        check = { resolve, reject };
      })
  );
  fake.quitAndInstall = jest.fn();
  const emit = fake.emit.bind(fake);
  fake.emit = (event, ...args) => {
    emit(event, ...args);
    const settling = check;
    check = null;
    if (!settling) return;
    if (event === 'error') settling.reject(args[0]);
    if (event === 'update-not-available') settling.resolve({ isUpdateAvailable: false });
    if (event === 'update-available') {
      settling.resolve({ isUpdateAvailable: true, updateInfo: args[0], downloadPromise: null });
    }
  };
  return fake;
}

function silentLog() {
  return { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

// An updater over a fresh fake, with a silent logger and spying callbacks.
function create(overrides) {
  const harness = {
    autoUpdater: fakeAutoUpdater(),
    log: silentLog(),
    notify: jest.fn(),
    onChange: jest.fn(),
    ...overrides
  };
  harness.updater = createUpdater({ version: BETA, ...harness });
  return harness;
}

// Runs a check that finds `version`; resolves to the state the check ends in.
function findUpdate(harness, version) {
  const checking = harness.updater.check();
  harness.autoUpdater.emit('update-available', { version });
  return checking;
}

describe('hasPrerelease', () => {
  it('is true for a version with a prerelease part', () => {
    expect(hasPrerelease('2.0.0-beta.1')).toBe(true);
    expect(hasPrerelease('2.0.0-beta')).toBe(true);
    expect(hasPrerelease('2.0.0-alpha.1')).toBe(true);
    expect(hasPrerelease('2.0.0-rc.1')).toBe(true);
    expect(hasPrerelease('2.0.0-0.3.7')).toBe(true);
    expect(hasPrerelease('v2.1.0-beta.2+sha.5')).toBe(true);
  });

  it('is false for a release, for build metadata alone, and for anything that is not a version', () => {
    expect(hasPrerelease('2.0.0')).toBe(false);
    expect(hasPrerelease('v2.0.0')).toBe(false);
    expect(hasPrerelease('2.0.0+build.7')).toBe(false);
    for (const version of [undefined, null, 2, {}, '', '  ', '2.0', '2.0.0-', '2.0.0-beta..1', 'beta']) {
      expect(hasPrerelease(version)).toBe(false);
    }
  });
});

describe('createUpdater', () => {
  it('loads without Electron or electron-updater', () => {
    // This file required the module above, so it is in the cache: it must
    // have required nothing but Node's built-ins, which are not listed.
    expect(require.cache[MODULE].children).toEqual([]);
  });

  it('only configures autoUpdater when created: no check, no install, no callback', () => {
    const { autoUpdater, log, notify, onChange, updater } = create();
    expect(autoUpdater.autoDownload).toBe(true);
    expect(autoUpdater.autoInstallOnAppQuit).toBe(true);
    // A full installer only: nothing offered as a web-installer package.
    expect(autoUpdater.disableWebInstaller).toBe(true);
    // electron-updater's own log lines go to the logger it was given.
    autoUpdater.logger.info('from electron-updater');
    expect(log.info).toHaveBeenCalledWith('from electron-updater');
    // It listens to the events it maps, and to nothing else.
    expect(autoUpdater.eventNames().sort()).toEqual([...EVENTS].sort());
    for (const event of EVENTS) {
      expect(autoUpdater.listenerCount(event)).toBe(1);
    }
    // Every other option is left at electron-updater's default.
    expect(autoUpdater.allowDowngrade).toBeUndefined();
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(updater.state).toEqual(IDLE);
  });

  it('allows prereleases only when the running version is one', () => {
    expect(create({ version: '2.0.0-beta.1' }).autoUpdater.allowPrerelease).toBe(true);
    expect(create({ version: '2.0.0-alpha.1' }).autoUpdater.allowPrerelease).toBe(true);
    expect(create({ version: '2.0.0' }).autoUpdater.allowPrerelease).toBe(false);
    expect(create({ version: '2.0.0+build.7' }).autoUpdater.allowPrerelease).toBe(false);
    expect(create({ version: undefined }).autoUpdater.allowPrerelease).toBe(false);
  });

  it('check() resolves when the check fails, and logs the failure once', async () => {
    const { autoUpdater, log, notify, onChange, updater } = create();
    const failure = new Error('getaddrinfo ENOTFOUND github.com');
    const checking = updater.check();
    autoUpdater.emit('error', failure);
    const failed = { status: 'error', version: BETA, updateVersion: null, error: failure.message };
    await expect(checking).resolves.toEqual(failed);
    // The event and the rejected promise report the same failure: one line.
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledWith(`[updater] Update check failed: ${failure.message}`);
    expect(onChange).toHaveBeenLastCalledWith(failed);
    expect(notify).not.toHaveBeenCalled();
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('check() also resolves when checkForUpdates() throws, or answers that there is nothing to check', async () => {
    const { autoUpdater, log, updater } = create();
    autoUpdater.checkForUpdates.mockImplementation(() => {
      throw new Error('no update config');
    });
    await expect(updater.check()).resolves.toMatchObject({ status: 'error', error: 'no update config' });
    // electron-updater resolves null, with no event, for an unpackaged app.
    autoUpdater.checkForUpdates.mockResolvedValue(null);
    await expect(updater.check()).resolves.toMatchObject({ status: 'idle', error: null });
    expect(log.error).toHaveBeenCalledTimes(1);
  });

  it('logs an error emitted outside a check, without throwing', () => {
    const { autoUpdater, log, updater } = create();
    // An EventEmitter with no `error` listener would throw here.
    expect(() => autoUpdater.emit('error', new Error('checksum mismatch'), 'detail')).not.toThrow();
    expect(log.error).toHaveBeenCalledWith('[updater] Updater failed: checksum mismatch');
    expect(updater.state).toMatchObject({ status: 'error', error: 'checksum mismatch' });
  });

  it('announces a found update as "A new version is downloading"', async () => {
    const harness = create();
    await expect(findUpdate(harness, NEXT)).resolves.toEqual({
      status: 'downloading',
      version: BETA,
      updateVersion: NEXT,
      error: null
    });
    expect(harness.notify).toHaveBeenCalledTimes(1);
    expect(harness.notify).toHaveBeenCalledWith({
      type: 'downloading',
      version: NEXT,
      title: 'A new version is downloading',
      body: `Version ${NEXT} is downloading in the background and will be installed when you quit.`
    });
    expect(harness.onChange.mock.calls.map(([state]) => state.status)).toEqual([
      'checking',
      'downloading'
    ]);
  });

  it('announces a downloaded update as "Restart to update", and installs nothing by itself', async () => {
    const harness = create();
    await findUpdate(harness, NEXT);
    harness.autoUpdater.emit('update-downloaded', {
      version: NEXT,
      downloadedFile: 'C:\\cache\\pending\\setup.exe'
    });
    expect(harness.notify).toHaveBeenCalledTimes(2);
    expect(harness.notify).toHaveBeenLastCalledWith({
      type: 'ready',
      version: NEXT,
      title: 'Restart to update',
      body: `Version ${NEXT} is ready. It installs when you quit, or restart the app now.`
    });
    expect(harness.updater.state).toEqual({ status: 'ready', version: BETA, updateVersion: NEXT, error: null });
    expect(harness.autoUpdater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('shows each notification once per version', async () => {
    const harness = create();
    await findUpdate(harness, NEXT);
    harness.autoUpdater.emit('update-downloaded', { version: NEXT });
    // A later check finds the same version again, and reports the download
    // it already has: nothing changes, and nothing is said again.
    await findUpdate(harness, NEXT);
    harness.autoUpdater.emit('update-downloaded', { version: NEXT });
    expect(harness.notify.mock.calls.map(([note]) => note.type)).toEqual(['downloading', 'ready']);
    expect(harness.onChange).toHaveBeenCalledTimes(3);
    await findUpdate(harness, '2.0.0-beta.3');
    expect(harness.notify).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'downloading', version: '2.0.0-beta.3' })
    );
  });

  it('handles the download promise, and reports its failure once', async () => {
    const harness = create();
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    const failure = new Error('socket hang up');
    harness.autoUpdater.checkForUpdates.mockImplementation(() => {
      harness.autoUpdater.emit('update-available', { version: NEXT });
      return Promise.resolve({ isUpdateAvailable: true, downloadPromise: Promise.reject(failure) });
    });
    try {
      await harness.updater.check();
      // electron-updater reports a failed download twice: the `error` event
      // and the rejected download promise carry the same error.
      harness.autoUpdater.emit('error', failure);
      expect(harness.updater.state).toMatchObject({ status: 'error', error: 'socket hang up' });
      expect(harness.log.error).toHaveBeenCalledTimes(1);
      expect(harness.log.error).toHaveBeenCalledWith('[updater] Update download failed: socket hang up');
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('keeps a ready update ready when a later check fails', async () => {
    const harness = create();
    await findUpdate(harness, NEXT);
    harness.autoUpdater.emit('update-downloaded', { version: NEXT });
    const checking = harness.updater.check();
    expect(harness.updater.state.status).toBe('ready');
    harness.autoUpdater.emit('error', new Error('offline'));
    await checking;
    expect(harness.updater.state).toEqual({ status: 'ready', version: BETA, updateVersion: NEXT, error: null });
    expect(harness.onChange).toHaveBeenCalledTimes(3);
    expect(harness.autoUpdater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('answers update-not-available with up-to-date, and update-cancelled with idle', async () => {
    const harness = create();
    const checking = harness.updater.check();
    harness.autoUpdater.emit('update-not-available', { version: BETA });
    await expect(checking).resolves.toMatchObject({ status: 'up-to-date', updateVersion: null });
    harness.autoUpdater.emit('update-cancelled', { version: NEXT });
    expect(harness.updater.state).toMatchObject({ status: 'idle', updateVersion: null });
    expect(harness.notify).not.toHaveBeenCalled();
  });

  it('calls quitAndInstall() only on request, and only once an update is ready', async () => {
    const harness = create();
    expect(harness.updater.quitAndInstall()).toBe(false);
    await findUpdate(harness, NEXT);
    expect(harness.updater.quitAndInstall()).toBe(false);
    harness.autoUpdater.emit('update-downloaded', { version: NEXT });
    expect(harness.autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    expect(harness.updater.quitAndInstall()).toBe(true);
    // With electron-updater's own defaults: install, then run the app again.
    expect(harness.autoUpdater.quitAndInstall).toHaveBeenCalledTimes(1);
    expect(harness.autoUpdater.quitAndInstall).toHaveBeenCalledWith();
  });

  it('logs a callback that throws instead of letting it escape into the updater', async () => {
    const harness = create();
    harness.notify.mockImplementation(() => {
      throw new Error('no notification service');
    });
    harness.onChange.mockImplementation(() => {
      throw new Error('the tray is gone');
    });
    await expect(findUpdate(harness, NEXT)).resolves.toMatchObject({ status: 'downloading' });
    expect(harness.log.error).toHaveBeenCalledWith('[updater] The onChange callback failed: the tray is gone');
    expect(harness.log.error).toHaveBeenCalledWith(
      '[updater] The notify callback failed: no notification service'
    );
  });

  it('resolves even when the logger itself throws', async () => {
    const toConsole = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const log = silentLog();
      log.error.mockImplementation(() => {
        throw new Error('disk full');
      });
      const harness = create({ log });
      harness.autoUpdater.checkForUpdates.mockRejectedValue(new Error('offline'));
      await expect(harness.updater.check()).resolves.toMatchObject({ status: 'error', error: 'offline' });
      expect(toConsole).toHaveBeenCalledWith(
        '[updater] The logger failed:',
        '[updater] Update check failed: offline'
      );
    } finally {
      toConsole.mockRestore();
    }
  });

  it('does nothing, and throws nothing, without an autoUpdater', async () => {
    const log = silentLog();
    const updater = createUpdater({ version: BETA, log });
    await expect(updater.check()).resolves.toEqual(IDLE);
    expect(updater.quitAndInstall()).toBe(false);
    expect(log.warn).toHaveBeenCalledWith('[updater] Update check skipped: there is no usable autoUpdater');
    expect(log.error).not.toHaveBeenCalled();

    // Nor without anything at all: the console is the logger then.
    const toConsole = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const bare = createUpdater();
      await expect(bare.check()).resolves.toEqual({ ...IDLE, version: null });
      expect(toConsole).toHaveBeenCalledTimes(2);
    } finally {
      toConsole.mockRestore();
    }
  });
});
