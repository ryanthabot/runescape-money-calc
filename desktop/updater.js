// Auto-update policy for the Electron shell, around electron-updater's
// `autoUpdater`. The module imports neither Electron nor electron-updater:
// the wiring in desktop/main.js (a protected area) creates the updater and
// passes it in. So it runs under plain Jest with a fake (backend/test/
// desktop-updater.test.js), and creating it touches nothing at all — no
// network included — until check() is called.
//
// Goal 10 / "Local-first and private": the update check is the only traffic
// besides reads of public game data, and it only reads.
//
// THE CONTRACT (what the wiring in desktop/main.js uses)
//
//   const updater = createUpdater({
//     autoUpdater, // required: electron-updater's `autoUpdater`
//     version,     // required: the running version, e.g. app.getVersion()
//     log,         // optional: { info, warn, error }; defaults to console
//     notify,      // optional: ({ type, version, title, body }) => void
//     onChange     // optional: (state) => void
//   });
//
//   await updater.check();     // always resolves, to updater.state
//   updater.quitAndInstall();  // boolean; only ever on an explicit request
//   updater.state;             // { status, version, updateVersion, error }
//
// - `status` is 'idle', 'checking', 'downloading', 'ready', 'up-to-date' or
//   'error'; `updateVersion` is the version that is downloading or ready.
// - `notify` receives type 'downloading' (title "A new version is
//   downloading") when an update is found, and type 'ready' (title "Restart
//   to update") once it is downloaded — each once per version and app run.
// - `onChange` receives the state on every change; a tray adds its "Restart
//   to update" item while `state.status === 'ready'`.
// - Nothing this module does can throw, whatever its collaborators do: a
//   failing logger or callback is logged and the app carries on.
//
// On `autoUpdater` it sets `autoDownload`, `autoInstallOnAppQuit`,
// `allowPrerelease` and `disableWebInstaller`, assigns `logger`, and listens
// to `update-not-available`, `update-available`, `update-downloaded`,
// `update-cancelled` and `error`. It calls `checkForUpdates()` only from
// check() and `quitAndInstall()` only from quitAndInstall(): an update
// otherwise installs by itself when the app next quits normally.

// A semantic version has a prerelease part when a hyphen and at least one
// identifier follow the major.minor.patch core: `2.0.0-beta.1` has one,
// `2.0.0` and `2.0.0+build.7` (build metadata only) do not. A leading `v` is
// tolerated. Anything else is not a version with a prerelease part, so an
// unparsable version keeps `allowPrerelease` off.
const SEMVER =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

// The two notifications, by `type`.
const NOTIFICATIONS = {
  downloading: {
    title: 'A new version is downloading',
    body: (subject) => `${subject} is downloading in the background and will be installed when you quit.`
  },
  ready: {
    title: 'Restart to update',
    body: (subject) => `${subject} is ready. It installs when you quit, or restart the app now.`
  }
};

// The states a check starts from. From 'downloading' or 'ready' a check runs
// without announcing itself, so a re-check never hides an update that is on
// its way or already on disk.
const RESTING_STATUSES = ['idle', 'up-to-date', 'error'];

// What failed, by the state it failed in.
const FAILING = { checking: 'Update check', downloading: 'Update download' };

/**
 * True when `version` is a semantic version with a prerelease part.
 */
function hasPrerelease(version) {
  if (typeof version !== 'string') return false;
  const match = SEMVER.exec(version.trim());
  return match !== null && match[4] !== undefined;
}

function describe(error) {
  if (error && typeof error.message === 'string' && error.message) return error.message;
  return String(error);
}

// A logger for this module that never throws: a failing log call (a full
// disk, say) must not turn a handled update error into a crash. A missing
// method falls back to the console.
function makeLogger(log) {
  const logger = {};
  for (const level of ['info', 'warn', 'error']) {
    const write =
      log && typeof log[level] === 'function' ? log[level].bind(log) : console[level].bind(console);
    logger[level] = (...args) => {
      try {
        write(...args);
      } catch {
        try {
          console.error('[updater] The logger failed:', ...args);
        } catch {
          // Nothing is left to try: the message is lost, the app is not.
        }
      }
    };
  }
  return logger;
}

/**
 * The updater of the shell: see THE CONTRACT at the top of this file.
 */
function createUpdater(options) {
  const opts = options || {};
  const autoUpdater = opts.autoUpdater;
  const log = makeLogger(opts.log);
  const notify = typeof opts.notify === 'function' ? opts.notify : null;
  const onChange = typeof opts.onChange === 'function' ? opts.onChange : null;
  const version = typeof opts.version === 'string' ? opts.version.trim() : null;
  if (!version || !SEMVER.test(version)) {
    log.warn(`[updater] "${opts.version}" is not a semantic version: updates stay on the stable channel`);
  }

  const state = { status: 'idle', version, updateVersion: null, error: null };
  // `${type}:${version}` of every notification already shown in this run.
  const announced = new Set();
  // The last error object logged. electron-updater reports one failure twice
  // for a check — the `error` event and the rejected promise carry the same
  // error — and each error object is logged once.
  let lastLoggedError = null;

  function snapshot() {
    return { ...state };
  }

  // One place changes the state: what the new status does not carry is
  // cleared. `onChange` hears about it only when something really changed.
  function setStatus(status, fields) {
    const before = snapshot();
    Object.assign(state, { status, updateVersion: null, error: null }, fields);
    const unchanged =
      before.status === state.status &&
      before.updateVersion === state.updateVersion &&
      before.error === state.error;
    if (unchanged || !onChange) return;
    try {
      onChange(snapshot());
    } catch (err) {
      log.error(`[updater] The onChange callback failed: ${describe(err)}`);
    }
  }

  function announce(type, updateVersion) {
    const key = `${type}:${updateVersion}`;
    if (announced.has(key)) return;
    announced.add(key);
    const text = NOTIFICATIONS[type];
    const note = {
      type,
      version: updateVersion || null,
      title: text.title,
      body: text.body(updateVersion ? `Version ${updateVersion}` : 'The new version')
    };
    if (!notify) return;
    try {
      notify(note);
    } catch (err) {
      log.error(`[updater] The notify callback failed: ${describe(err)}`);
    }
  }

  // A download that is ready stays ready: a failed later check (offline, say)
  // undoes nothing that is already on disk.
  function reportError(err) {
    if (err === lastLoggedError) return;
    lastLoggedError = err;
    log.error(`[updater] ${FAILING[state.status] || 'Updater'} failed: ${describe(err)}`);
    if (state.status !== 'ready') setStatus('error', { error: describe(err) });
  }

  function onUpdateNotAvailable(info) {
    log.info(`[updater] No update available (latest: ${(info && info.version) || 'an unknown version'})`);
    setStatus('up-to-date');
  }

  function onUpdateAvailable(info) {
    const updateVersion = (info && info.version) || null;
    log.info(`[updater] Update found: ${updateVersion || 'an unknown version'}`);
    // A check that finds the version already on disk changes nothing.
    const ready = state.status === 'ready' && state.updateVersion === updateVersion;
    setStatus(ready ? 'ready' : 'downloading', { updateVersion });
    announce('downloading', updateVersion);
  }

  function onUpdateDownloaded(info) {
    const updateVersion = (info && info.version) || state.updateVersion;
    log.info(`[updater] Update ${updateVersion || ''} downloaded: it installs when the app quits`);
    setStatus('ready', { updateVersion });
    announce('ready', updateVersion);
  }

  function onUpdateCancelled(info) {
    log.info(`[updater] Update download cancelled (${(info && info.version) || 'an unknown version'})`);
    setStatus('idle');
  }

  let usable =
    !!autoUpdater &&
    typeof autoUpdater.on === 'function' &&
    typeof autoUpdater.checkForUpdates === 'function' &&
    typeof autoUpdater.quitAndInstall === 'function';
  if (usable) {
    try {
      autoUpdater.autoDownload = true;
      autoUpdater.autoInstallOnAppQuit = true;
      autoUpdater.allowPrerelease = hasPrerelease(version);
      // The app ships as a full installer, never as a web installer: an update
      // offered as one is refused instead of downloaded.
      autoUpdater.disableWebInstaller = true;
      // electron-updater's own lines ("Checking for update", "Found version")
      // go to the same log as this module's.
      autoUpdater.logger = log;
      autoUpdater.on('update-not-available', onUpdateNotAvailable);
      autoUpdater.on('update-available', onUpdateAvailable);
      autoUpdater.on('update-downloaded', onUpdateDownloaded);
      autoUpdater.on('update-cancelled', onUpdateCancelled);
      autoUpdater.on('error', reportError);
    } catch (err) {
      usable = false;
      log.error(`[updater] Could not set up autoUpdater, updates are off: ${describe(err)}`);
    }
  }

  /**
   * Asks the feed whether a newer version exists and, when there is one,
   * starts downloading it. Always resolves, to the state: a failed check is
   * logged and the app carries on.
   */
  async function check() {
    if (!usable) {
      log.warn('[updater] Update check skipped: there is no usable autoUpdater');
      return snapshot();
    }
    log.info(`[updater] Checking for updates (running ${version || 'an unknown version'})`);
    if (RESTING_STATUSES.includes(state.status)) setStatus('checking');
    try {
      const result = await autoUpdater.checkForUpdates();
      // The download carries on after the check resolves. Its failure arrives
      // through the `error` event; this only sees that its promise is handled.
      if (result && result.downloadPromise) {
        Promise.resolve(result.downloadPromise).catch(reportError);
      }
      // electron-updater resolves null, with no event, for an unpackaged app.
      if (!result) log.info('[updater] Nothing to check: the updater is off for an unpackaged app');
      if (state.status === 'checking') setStatus('idle');
    } catch (err) {
      reportError(err);
    }
    return snapshot();
  }

  /**
   * Installs the downloaded update now and relaunches the app. The wiring
   * calls it only for an explicit "Restart to update"; nothing here ever
   * calls it by itself. Returns true when the install was started.
   */
  function quitAndInstall() {
    if (state.status !== 'ready') {
      log.warn('[updater] Nothing to install: no update is ready');
      return false;
    }
    try {
      log.info(`[updater] Installing ${state.updateVersion || 'the update'} and restarting`);
      autoUpdater.quitAndInstall();
      return true;
    } catch (err) {
      reportError(err);
      return false;
    }
  }

  return {
    check,
    quitAndInstall,
    get state() {
      return snapshot();
    }
  };
}

module.exports = { createUpdater, hasPrerelease };
