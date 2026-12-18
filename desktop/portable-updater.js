// Self-updater for the portable exe. The portable file is an NSIS launcher
// that unpacks the app under %TEMP% and runs it from there, so the running
// program is not the user's file: the launcher puts its own path in the
// environment as PORTABLE_EXECUTABLE_FILE, and that file is what a new
// release replaces. electron-updater cannot do it (a check there would
// download and run the installer), so this module does.
//
// Like desktop/updater.js, the module imports neither Electron nor
// electron-updater and takes its collaborators as parameters, so it runs
// under plain Jest with fakes (backend/test/desktop-portable-updater.test.js)
// and creating it touches nothing at all — no network, no file — until a
// method is called.
//
// Goal 10 / "Local-first and private": the update check is the only traffic
// besides reads of public game data, and it only reads GitHub.
//
// THE CONTRACT (what the wiring in desktop/main.js uses)
//
//   const updater = createPortableUpdater({
//     currentVersion, // required: the running version, app.getVersion()
//     launcherPath,   // required: the user's file, PORTABLE_EXECUTABLE_FILE
//     log,            // optional: { info, warn, error }; defaults to console
//     notify,         // optional: ({ type, version, title, body, url }) => void
//     onChange,       // optional: (state) => void
//     fetch,          // optional: WHATWG fetch; defaults to the global fetch,
//                     //   and null turns the updater off
//     fs,             // optional: see "The file system" below
//     spawn,          // optional: child_process.spawn; defaults to Node's
//     now             // optional: () => milliseconds; defaults to Date.now
//   });
//
//   updater.cleanup();                      // at start: removes a leftover
//                                           // <launcher>.old, or an unfinished
//                                           // .download, best-effort
//   await updater.check();                  // always resolves, to updater.state
//   await updater.check({ force: true });   // the tray's "Check for updates"
//   await updater.download();               // always resolves; "Download update"
//   updater.swap();                         // boolean; "Restart to update"
//   updater.swap({ restart: false });       // boolean; when the app quits
//   updater.state;                          // { status, version, updateVersion,
//                                           //   error, releaseUrl }
//
// - `status` is 'idle', 'checking', 'available', 'downloading', 'ready',
//   'swapped', 'up-to-date' or 'error'. `updateVersion` is the version on
//   offer; `releaseUrl` its release page; `error` the last failure.
// - A check reads the release list and only that: nothing downloads until
//   the wiring calls download() for an explicit "Download update". Results
//   are cached for four hours per app run; `force` asks again.
// - The tray shows "Download update" while `status` is 'available' and
//   "Restart to update" while it is 'ready'.
// - swap() renames the launcher to <launcher>.old, moves the verified
//   download into the launcher's name and, unless `restart` is false, starts
//   a detached helper that starts the new file about two seconds later. The
//   wiring calls it only while the app is about to exit, and quits the app
//   when it answers true. It is synchronous, so `before-quit` can call it.
// - `notify` receives type 'available' ("A new version is available") once a
//   release is found and type 'ready' ("Restart to update") once it is
//   downloaded and verified — each once per version and app run — and, every
//   time a download cannot be used, type 'unwritable' ("A new version is
//   available", with the release page) or 'failed' ("The update was not
//   installed").
// - Nothing this module does can throw, whatever its collaborators do: a
//   failing logger or callback is logged and the app carries on.
// - It is off — every method a logged no-op — without a semantic version,
//   without an absolute `launcherPath` ending in `.exe`
//   (isSafeLauncherPath decides), or without `fetch`.
//
// The file system. `fs` defaults to Node's; the fakes in the tests mirror it.
// `open(path, flags)` and `unlink(path)` return promises and are the
// download's; `renameSync` and `unlinkSync` are the swap's, which must be
// synchronous. An `open` handle has `write(buffer)` and `close()`.
//
// WHAT IS VERIFIED. A release counts only when it is published (never a
// draft), newer than the running version by semantic version precedence,
// fit for the running line (a prerelease build takes prereleases and finals;
// a final build takes finals only) and carries an asset named
// RuneScape-Money-Calc-<version>.exe. The asset downloads into
// <launcher>.download beside the launcher — the same volume, so the swap is
// a rename — and its SHA-256 must equal the `digest` the release lists for
// the asset (`sha256:<hex>`). No digest, a different digest or a different
// size: the file is deleted and nothing is ever run or swapped unverified.
// Only https addresses are followed.
//
// THE RESTART HELPER. Windows lets a running program be renamed but not
// overwritten, hence the two renames. The new file is started by
// `cmd.exe /d /s /c "ping -n 3 127.0.0.1 >nul & start "" "<launcher>""`,
// spawned detached with no stdio and a hidden window: a grace period of about
// two seconds, which outlasts desktop/main.js's own exit (it forces
// `app.exit(0)` 1.5 seconds after `will-quit`), then the launch, once. It is
// `ping` rather than `timeout` because `timeout` exits at once when its
// standard input is redirected, as it is in a process with no console. The
// next start calls cleanup() for the `.old` file.
const crypto = require('crypto');
const childProcess = require('child_process');
const fs = require('fs');
const path = require('path');

// The one place updates come from: constants, never configuration.
const OWNER = 'ryanthabot';
const REPOSITORY = 'runescape-money-calc';
const API = `https://api.github.com/repos/${OWNER}/${REPOSITORY}`;
const RELEASES = `${API}/releases?per_page=20`;
const REPOSITORY_URL = `https://github.com/${OWNER}/${REPOSITORY}`;
const RELEASE_PAGE = `${REPOSITORY_URL}/releases`;
const PRODUCT = 'RuneScape-Money-Calc';

// An automatic check runs at most this often. The tray's "Check for updates"
// is an explicit request and asks again.
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 30 * 1000;
// A download that delivers nothing for this long is given up.
const DOWNLOAD_IDLE_MS = 60 * 1000;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = [301, 302, 303, 307, 308];
const OLD_SUFFIX = '.old';
const DOWNLOAD_SUFFIX = '.download';

// How the helper is started: on its own, so it outlives this process.
const HELPER_OPTIONS = {
  detached: true,
  stdio: 'ignore',
  windowsHide: true,
  // The command line is quoted here, for cmd.exe; Node must not quote again.
  windowsVerbatimArguments: true
};

const NOTIFICATIONS = {
  available: {
    title: 'A new version is available',
    body: (version) => `Version ${version} is available. Choose "Download update" in the tray menu to get it.`
  },
  ready: {
    title: 'Restart to update',
    body: (version) => `Version ${version} is downloaded and verified. Choose "Restart to update" in the tray menu, or quit: it installs when the app closes.`
  },
  unwritable: {
    title: 'A new version is available',
    body: (version, url) =>
      `Version ${version} is available, but the app cannot replace itself in this folder. Download it from ${url}.`
  },
  failed: {
    title: 'The update was not installed',
    body: (version, url, detail) =>
      `Version ${version} ${detail} Nothing was changed. It can be downloaded from ${url}.`
  }
};

// The statuses a check starts from. From 'available', 'downloading', 'ready'
// or 'swapped' it runs without announcing itself, so a re-check never hides
// what the tray already offers.
const RESTING_STATUSES = ['idle', 'up-to-date', 'error'];

// A semantic version has a prerelease part when a hyphen and at least one
// identifier follow the major.minor.patch core: `2.0.0-beta.1` has one,
// `2.0.0` and `2.0.0+build.7` (build metadata only) do not. A leading `v` is
// tolerated.
const SEMVER =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const SHA256 = /^sha256:([0-9a-f]{64})$/i;

/**
 * The parsed semantic version of `value` — `{ major, minor, patch,
 * prerelease, raw }`, `prerelease` a list of identifiers and `raw` the
 * version without the `v` and the build metadata — or null.
 */
function parseVersion(value) {
  if (typeof value !== 'string') return null;
  const match = SEMVER.exec(value.trim());
  if (match === null) return null;
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return {
    major,
    minor,
    patch,
    prerelease: match[4] === undefined ? [] : match[4].split('.'),
    raw: `${major}.${minor}.${patch}${match[4] === undefined ? '' : `-${match[4]}`}`
  };
}

// Semantic version precedence of two prerelease identifier lists.
function comparePrereleases(left, right) {
  // A version without a prerelease part sorts above the same version with one.
  if (left.length === 0 || right.length === 0) {
    if (left.length === right.length) return 0;
    return left.length === 0 ? 1 : -1;
  }
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const a = left[index];
    const b = right[index];
    // A longer list sorts above a shorter one when all before are equal.
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    if (a === b) continue;
    const numericA = /^\d+$/.test(a);
    const numericB = /^\d+$/.test(b);
    if (numericA && numericB) return Number(a) < Number(b) ? -1 : 1;
    // Numeric identifiers sort below alphanumeric ones.
    if (numericA !== numericB) return numericA ? -1 : 1;
    return a < b ? -1 : 1;
  }
  return 0;
}

/**
 * Semantic version precedence of two versions (parsed, or strings): -1, 0 or
 * 1, or null when either is not a version.
 */
function compareVersions(a, b) {
  const left = typeof a === 'string' ? parseVersion(a) : a;
  const right = typeof b === 'string' ? parseVersion(b) : b;
  if (!left || !right) return null;
  for (const part of ['major', 'minor', 'patch']) {
    if (left[part] !== right[part]) return left[part] < right[part] ? -1 : 1;
  }
  return comparePrereleases(left.prerelease, right.prerelease);
}

/**
 * True when `value` is an absolute Windows path ending in `.exe`: what the
 * updater may rename. Anything else — unset, relative, another extension —
 * keeps it off.
 */
function isSafeLauncherPath(value) {
  return typeof value === 'string' && path.win32.isAbsolute(value) && /\.exe$/i.test(value);
}

/**
 * The command the restart helper runs: a grace period of about two seconds,
 * then the new launcher, once.
 */
function helperCommand(launcherPath) {
  return `ping -n 3 127.0.0.1 >nul & start "" "${launcherPath}"`;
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
          console.error('[portable-updater] The logger failed:', ...args);
        } catch {
          // Nothing is left to try: the message is lost, the app is not.
        }
      }
    };
  }
  return logger;
}

function assetNameFor(version) {
  return `${PRODUCT}-${version.raw}.exe`;
}

// The portable asset of a release, or null when it has none.
function findAsset(release, version) {
  if (!Array.isArray(release.assets)) return null;
  const asset = release.assets.find((it) => it && it.name === assetNameFor(version));
  if (!asset) return null;
  const { id } = asset;
  const numbered = typeof id === 'number' && Number.isInteger(id) && id > 0;
  if (!numbered && !(typeof id === 'string' && /^\d+$/.test(id))) return null;
  return { asset, id };
}

// The release page GitHub lists, when it is this repository's; else the
// repository's releases page.
function releasePageOf(release) {
  try {
    const url = new URL(release.html_url);
    return url.protocol === 'https:' && url.hostname === 'github.com' ? release.html_url : RELEASE_PAGE;
  } catch {
    return RELEASE_PAGE;
  }
}

// What the updater needs of a release: its version, the portable asset's
// address (built from the asset's id, never taken from the answer), the
// digest it must match and the size it should have.
function describeRelease(release, asset, id, version) {
  const digest = typeof asset.digest === 'string' ? SHA256.exec(asset.digest.trim()) : null;
  return {
    version,
    assetName: asset.name,
    assetUrl: `${API}/releases/assets/${id}`,
    digest: digest ? digest[1].toLowerCase() : null,
    size: typeof asset.size === 'number' && asset.size > 0 ? asset.size : null,
    releaseUrl: releasePageOf(release)
  };
}

/**
 * The release a portable build of `currentVersion` updates to, from the
 * GitHub release list, or null: the newest (by semantic version precedence)
 * that is published, newer than the running version, fit for the running
 * line and carrying the portable asset.
 */
function findRelease(releases, currentVersion) {
  const current = parseVersion(currentVersion);
  if (!current || !Array.isArray(releases)) return null;
  let newest = null;
  for (const release of releases) {
    if (!release || release.draft) continue;
    const version = parseVersion(release.tag_name) || parseVersion(release.name);
    if (!version || compareVersions(version, current) <= 0) continue;
    // A final build takes finals only; a prerelease build takes both.
    if (current.prerelease.length === 0 && version.prerelease.length > 0) continue;
    if (newest && compareVersions(version, newest.version) <= 0) continue;
    const found = findAsset(release, version);
    if (!found) continue;
    newest = describeRelease(release, found.asset, found.id, version);
  }
  return newest;
}

// Why a finished download cannot be used, or null when it can.
function verificationProblem(target, actualDigest, bytes) {
  if (!target.digest) return 'has no SHA-256 digest in its release, so it could not be verified and was deleted';
  if (target.digest !== actualDigest.toLowerCase()) {
    return 'does not match the SHA-256 digest of its release and was deleted';
  }
  if (target.size !== null && target.size !== bytes) {
    return `is ${bytes} bytes where its release lists ${target.size}, so it was deleted`;
  }
  return null;
}

const DEFAULT_FS = {
  open: (file, flags) => fs.promises.open(file, flags),
  unlink: (file) => fs.promises.unlink(file),
  renameSync: (from, to) => fs.renameSync(from, to),
  unlinkSync: (file) => fs.unlinkSync(file)
};

function cmdExe() {
  return path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
}

/**
 * The portable app's self-updater: see THE CONTRACT at the top of this file.
 */
function createPortableUpdater(options) {
  const opts = options || {};
  const log = makeLogger(opts.log);
  const notify = typeof opts.notify === 'function' ? opts.notify : null;
  const onChange = typeof opts.onChange === 'function' ? opts.onChange : null;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  // An explicit `fetch: null` is not "missing": it turns the updater off.
  const globalFetch =
    typeof globalThis.fetch === 'function' ? (input, init) => globalThis.fetch(input, init) : null;
  const fetch =
    opts.fetch === undefined ? globalFetch : typeof opts.fetch === 'function' ? opts.fetch : null;
  const fileSystem = { ...DEFAULT_FS, ...(opts.fs || {}) };
  const spawn = opts.spawn === undefined ? childProcess.spawn : opts.spawn;

  const launcherPath = isSafeLauncherPath(opts.launcherPath) ? opts.launcherPath : null;
  const oldPath = launcherPath ? `${launcherPath}${OLD_SUFFIX}` : null;
  const downloadPath = launcherPath ? `${launcherPath}${DOWNLOAD_SUFFIX}` : null;
  const version = parseVersion(opts.currentVersion);
  const userAgent = `RuneScape-Money-Calc/${
    typeof opts.currentVersion === 'string' ? opts.currentVersion.trim() : 'unknown'
  } (${REPOSITORY_URL})`;

  if (!launcherPath) {
    log.warn(`[portable-updater] Updates are off: "${opts.launcherPath}" is not an absolute path to an .exe file`);
  }
  if (!version) {
    log.warn(`[portable-updater] Updates are off: "${opts.currentVersion}" is not a semantic version`);
  }
  if (!fetch) log.warn('[portable-updater] Updates are off: this runtime has no fetch');
  const usable = !!(launcherPath && version && fetch);

  const state = { status: 'idle', version: version ? version.raw : null, updateVersion: null, error: null, releaseUrl: null };
  // The release on offer (see describeRelease), while there is one.
  let release = null;
  // `${type}:${version}` of every notification already shown in this run.
  const announced = new Set();
  // When the last check started, whatever it found; null before the first.
  let checkedAt = null;
  let checking = null;

  function snapshot() {
    return { ...state };
  }

  // One place changes the state: what the new status does not carry is
  // cleared. `onChange` hears about it only when something really changed.
  function setStatus(status, fields) {
    const before = snapshot();
    Object.assign(state, { status, updateVersion: null, error: null, releaseUrl: null }, fields);
    if (state.updateVersion === null) release = null;
    const unchanged =
      before.status === state.status &&
      before.updateVersion === state.updateVersion &&
      before.error === state.error &&
      before.releaseUrl === state.releaseUrl;
    if (unchanged || !onChange) return;
    try {
      onChange(snapshot());
    } catch (err) {
      log.error(`[portable-updater] The onChange callback failed: ${describe(err)}`);
    }
  }

  function show(note) {
    if (!notify) return;
    try {
      notify(note);
    } catch (err) {
      log.error(`[portable-updater] The notify callback failed: ${describe(err)}`);
    }
  }

  // 'available' and 'ready' are said once per version and app run.
  function announce(type) {
    const key = `${type}:${state.updateVersion}`;
    if (announced.has(key)) return;
    announced.add(key);
    show({ type, version: state.updateVersion, title: NOTIFICATIONS[type].title, body: NOTIFICATIONS[type].body(state.updateVersion) });
  }

  // A download that cannot be used. The release stays on offer, so the tray
  // keeps "Download update" and the user can try again.
  function failDownload(type, detail) {
    const message = `Update ${release.version.raw} ${detail}.`;
    log.error(`[portable-updater] ${message}`);
    setStatus('available', {
      updateVersion: release.version.raw,
      releaseUrl: release.releaseUrl,
      error: message
    });
    show({
      type,
      version: release.version.raw,
      title: NOTIFICATIONS[type].title,
      body:
        type === 'unwritable'
          ? NOTIFICATIONS.unwritable.body(release.version.raw, release.releaseUrl)
          : NOTIFICATIONS.failed.body(release.version.raw, release.releaseUrl, `${detail}.`),
      url: release.releaseUrl
    });
  }

  // A check that fails undoes nothing that is already on offer or on disk:
  // only a check that had announced itself ends in 'error'.
  function reportCheckError(err, quiet) {
    log.error(`[portable-updater] Update check failed: ${describe(err)}`);
    if (!quiet) setStatus('error', { error: describe(err) });
  }

  async function remove(file) {
    try {
      await fileSystem.unlink(file);
      return true;
    } catch (err) {
      if (!err || err.code !== 'ENOENT') {
        log.warn(`[portable-updater] Could not remove ${path.win32.basename(file)}: ${describe(err)}`);
      }
      return false;
    }
  }

  function removeSync(file) {
    try {
      fileSystem.unlinkSync(file);
      return true;
    } catch (err) {
      if (!err || err.code !== 'ENOENT') {
        log.warn(`[portable-updater] Could not remove ${path.win32.basename(file)}: ${describe(err)}`);
      }
      return false;
    }
  }

  // One request, following redirects by hand so that only https is ever
  // followed: the asset address answers with a redirect to a storage host.
  async function request(url, accept, signal) {
    let target = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const response = await fetch(target, {
        headers: { Accept: accept, 'User-Agent': userAgent },
        redirect: 'manual',
        signal
      });
      if (!REDIRECT_STATUSES.includes(response.status)) {
        if (response.status < 200 || response.status >= 300) throw new Error(`HTTP ${response.status}`);
        return response;
      }
      if (response.body && typeof response.body.cancel === 'function') {
        response.body.cancel().catch(() => {});
      }
      const location = response.headers.get('location');
      if (!location) throw new Error(`HTTP ${response.status} without a location`);
      const next = new URL(location, target);
      if (next.protocol !== 'https:') {
        throw new Error(`refused a redirect to ${next.protocol}//${next.hostname}`);
      }
      target = next.href;
    }
    throw new Error(`more than ${MAX_REDIRECTS} redirects`);
  }

  // A found release becomes the one on offer. A download under way or
  // already swapped is left alone; a verified download of another release is
  // no longer wanted and is removed.
  async function offer(found) {
    if (state.status === 'downloading' || state.status === 'swapped') {
      log.info(
        `[portable-updater] ${found.version.raw} is out, but ${state.updateVersion} is ${state.status}: nothing changed`
      );
      return;
    }
    if (state.status === 'ready' && release.version.raw === found.version.raw) return;
    if (state.status === 'ready') await remove(downloadPath);
    const fields = { updateVersion: found.version.raw, releaseUrl: found.releaseUrl };
    release = found;
    setStatus('available', fields);
    announce('available');
  }

  async function runCheck(force) {
    if (!usable) {
      log.warn('[portable-updater] Update check skipped: the portable updater is off');
      return snapshot();
    }
    const at = now();
    const age = at - checkedAt;
    if (!force && checkedAt !== null && age >= 0 && age < CHECK_INTERVAL_MS) {
      log.info('[portable-updater] Update check skipped: the last one was less than four hours ago');
      return snapshot();
    }
    checkedAt = at;
    // From a resting status the check announces itself and owns the outcome;
    // from any other it runs quietly and never hides what is on offer.
    const quiet = !RESTING_STATUSES.includes(state.status);
    if (!quiet) setStatus('checking');
    log.info(`[portable-updater] Checking for updates (running ${version.raw})`);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
    try {
      const response = await request(RELEASES, 'application/vnd.github+json', controller.signal);
      const releases = await response.json();
      if (!Array.isArray(releases)) throw new Error('the release list is not a list');
      const found = findRelease(releases, version.raw);
      if (found) {
        await offer(found);
      } else if (quiet) {
        log.info(`[portable-updater] Nothing newer than ${state.updateVersion}, still ${state.status}`);
      } else {
        log.info('[portable-updater] No update available');
        setStatus('up-to-date');
      }
    } catch (err) {
      reportCheckError(err, quiet);
    } finally {
      clearTimeout(timeout);
    }
    return snapshot();
  }

  /**
   * Reads the release list for a newer portable release and puts it on
   * offer; nothing downloads. Always resolves, to the state: a failed check
   * is logged and the app carries on. At most one check every four hours per
   * app run unless `force` is true.
   */
  function check(options) {
    if (checking) return checking;
    checking = runCheck(!!(options && options.force))
      .catch((err) => {
        // Nothing below is meant to throw; a collaborator still might.
        log.error(`[portable-updater] Update check failed: ${describe(err)}`);
        if (state.status === 'checking') setStatus('error', { error: describe(err) });
        return snapshot();
      })
      .finally(() => {
        checking = null;
      });
    return checking;
  }

  /**
   * Downloads the release on offer beside the launcher and verifies its
   * SHA-256 against the release's digest; on success the state is 'ready'.
   * Always resolves, to the state. A download that cannot be saved or
   * verified is deleted and said, and the release stays on offer.
   */
  async function download() {
    if (state.status === 'downloading' || state.status === 'ready' || state.status === 'swapped') {
      log.info(`[portable-updater] Download skipped: ${state.updateVersion} is ${state.status}`);
      return snapshot();
    }
    if (!release) {
      log.warn('[portable-updater] Download skipped: no newer release was found');
      return snapshot();
    }
    const target = release;
    const fields = { updateVersion: target.version.raw, releaseUrl: target.releaseUrl };
    setStatus('downloading', fields);
    const controller = new AbortController();
    let idle = null;
    let handle = null;
    const keepAlive = () => {
      clearTimeout(idle);
      idle = setTimeout(() => controller.abort(), DOWNLOAD_IDLE_MS);
    };
    try {
      // Creating the file is the write test: where the folder cannot be
      // written, nothing is downloaded and the release page is offered.
      try {
        handle = await fileSystem.open(downloadPath, 'w');
      } catch (err) {
        failDownload('unwritable', `cannot be saved beside the app (${describe(err)})`);
        return snapshot();
      }
      keepAlive();
      const response = await request(target.assetUrl, 'application/octet-stream', controller.signal);
      const hash = crypto.createHash('sha256');
      let bytes = 0;
      for await (const chunk of response.body) {
        keepAlive();
        hash.update(chunk);
        await handle.write(chunk);
        bytes += chunk.length;
      }
      await handle.close();
      handle = null;
      const problem = verificationProblem(target, hash.digest('hex'), bytes);
      if (problem) {
        await remove(downloadPath);
        failDownload('failed', problem);
        return snapshot();
      }
      log.info(`[portable-updater] Update ${target.version.raw} downloaded and verified (${bytes} bytes)`);
      setStatus('ready', fields);
      announce('ready');
    } catch (err) {
      if (handle) {
        try {
          await handle.close();
        } catch {
          // The download is lost either way; nothing more to try.
        }
      }
      await remove(downloadPath);
      failDownload('failed', `could not be downloaded (${describe(err)}) and was deleted`);
    } finally {
      clearTimeout(idle);
    }
    return snapshot();
  }

  // download() itself, so that the wiring's promise never rejects: every
  // failure inside is handled there, and this catches what is not meant to
  // happen (a collaborator throwing outside its own try).
  async function downloadSafely() {
    try {
      return await download();
    } catch (err) {
      log.error(`[portable-updater] Update download failed: ${describe(err)}`);
      return snapshot();
    }
  }

  function renameSync(from, to) {
    try {
      fileSystem.renameSync(from, to);
      return null;
    } catch (err) {
      log.error(`[portable-updater] Could not rename ${path.win32.basename(from)} to ${path.win32.basename(to)}: ${describe(err)}`);
      return err;
    }
  }

  // Puts things back when the helper could not be started: the new file
  // returns to its download name and the launcher gets its own back.
  function undoSwap() {
    renameSync(launcherPath, downloadPath);
    if (renameSync(oldPath, launcherPath)) removeSync(downloadPath);
  }

  /**
   * Replaces the launcher with the verified download. The wiring calls it
   * only while the app is about to exit, and quits the app when it answers
   * true. With `restart` false (the default is true) nothing is started:
   * that is the wiring's plain quit, as the installed updater installs
   * silently when the app closes. Every failure leaves the launcher as it
   * was and returns false.
   */
  function swap(options) {
    const restart = !(options && options.restart === false);
    if (state.status !== 'ready') {
      log.warn(`[portable-updater] Nothing to swap: no verified download is waiting (status ${state.status})`);
      return false;
    }
    const target = release;
    log.info(`[portable-updater] Swapping in ${target.version.raw}${restart ? ' and restarting' : ''}`);
    // 1. The running launcher is renamed; Windows refuses to overwrite it.
    const first = renameSync(launcherPath, oldPath);
    if (first) {
      // Nothing else changed: the download goes and the release stays on offer.
      removeSync(downloadPath);
      const message = `The running file could not be renamed (${describe(first)}), so the update was not installed`;
      log.error(`[portable-updater] ${message}`);
      setStatus('available', { updateVersion: target.version.raw, releaseUrl: target.releaseUrl, error: message });
      return false;
    }
    // 2. The verified download takes the launcher's name.
    const second = renameSync(downloadPath, launcherPath);
    if (second) {
      renameSync(oldPath, launcherPath);
      removeSync(downloadPath);
      const message = `The downloaded update could not be moved into place (${describe(second)}), so the update was not installed`;
      log.error(`[portable-updater] ${message}`);
      setStatus('available', { updateVersion: target.version.raw, releaseUrl: target.releaseUrl, error: message });
      return false;
    }
    // 3. The helper starts the new file once this process is gone.
    if (restart && !startHelper()) {
      undoSwap();
      const message = 'The restart helper could not be started, so the update was not installed';
      setStatus('ready', { updateVersion: target.version.raw, releaseUrl: target.releaseUrl, error: message });
      return false;
    }
    setStatus('swapped', { updateVersion: target.version.raw, releaseUrl: target.releaseUrl });
    return true;
  }

  function startHelper() {
    try {
      const child = spawn(cmdExe(), ['/d', '/s', '/c', `"${helperCommand(launcherPath)}"`], HELPER_OPTIONS);
      if (child && typeof child.unref === 'function') child.unref();
      if (child && typeof child.on === 'function') {
        // A spawn that fails later reports here; unlistened, it would throw.
        child.on('error', (err) => log.error(`[portable-updater] The restart helper failed: ${describe(err)}`));
      }
      return true;
    } catch (err) {
      log.error(`[portable-updater] The restart helper could not be started: ${describe(err)}`);
      return false;
    }
  }

  /**
   * Removes what a previous run left beside the launcher — its `.old` file
   * and an unfinished `.download` — best-effort, and logs what it could not.
   * The wiring calls it once at start. Never throws.
   */
  function cleanup() {
    if (!usable) return;
    removeSync(oldPath);
    removeSync(downloadPath);
  }

  return {
    check,
    download: downloadSafely,
    swap,
    cleanup,
    get state() {
      return snapshot();
    }
  };
}

module.exports = {
  createPortableUpdater,
  parseVersion,
  compareVersions,
  findRelease,
  isSafeLauncherPath,
  helperCommand
};
