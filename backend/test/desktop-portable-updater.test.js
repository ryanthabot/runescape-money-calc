// Pure unit tests for the Electron shell's portable self-updater
// (desktop/portable-updater.js). They live here only to reuse this Jest
// setup; they touch no database and no app code, and no network and no disk:
// `fetch`, the file system and `spawn` are fakes. Nothing here starts a
// process: the restart helper's command line is asserted, never run.
const crypto = require('crypto');
const path = require('path');
const {
  createPortableUpdater,
  parseVersion,
  compareVersions,
  findRelease,
  isSafeLauncherPath,
  helperCommand
} = require('../../desktop/portable-updater');

const MODULE = require.resolve('../../desktop/portable-updater');
const API = 'https://api.github.com/repos/ryanthabot/runescape-money-calc';
const RELEASES = `${API}/releases?per_page=20`;
const RELEASE_PAGE = 'https://github.com/ryanthabot/runescape-money-calc/releases';
const USER_AGENT = 'RuneScape-Money-Calc/2.0.0-beta.1 (https://github.com/ryanthabot/runescape-money-calc)';
const CMD = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
const HELPER_OPTIONS = {
  detached: true,
  stdio: 'ignore',
  windowsHide: true,
  windowsVerbatimArguments: true
};

const BETA = '2.0.0-beta.1';
const NEXT = '2.0.0-beta.2';
const LATER = '2.0.0-beta.3';
const DIR = 'C:\\Apps\\RuneScape Money Calc';
const LAUNCHER = `${DIR}\\RuneScape-Money-Calc-${BETA}.exe`;
const OLD = `${LAUNCHER}.old`;
const DOWNLOAD = `${LAUNCHER}.download`;
const CMD_LINE = `ping -n 3 127.0.0.1 >nul & start "" "${LAUNCHER}"`;
const IDLE = { status: 'idle', version: BETA, updateVersion: null, error: null, releaseUrl: null };
const RELEASE_HEADERS = { Accept: 'application/vnd.github+json', 'User-Agent': USER_AGENT };
const ASSET_HEADERS = { Accept: 'application/octet-stream', 'User-Agent': USER_AGENT };
const STORAGE = 'https://release-assets.githubusercontent.com/out/1/asset.bin?token=secret';
const NEXT_PAGE = `${RELEASE_PAGE}/tag/v${NEXT}`;
const NO_DIGEST = 'has no SHA-256 digest in its release, so it could not be verified and was deleted';
const WRONG_DIGEST = 'does not match the SHA-256 digest of its release and was deleted';
const OFFLINE = `getaddrinfo ENOTFOUND ${new URL(RELEASES).hostname}`;

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const DIGEST = sha256('NEW');

// An asset of the release list. The default is the portable exe of `tag`,
// complete: its digest is that of the three bytes "NEW".
let nextId = 1000;
function portable(tag, overrides = {}) {
  nextId += 1;
  return {
    id: nextId,
    name: `RuneScape-Money-Calc-${tag.replace(/^v/, '')}.exe`,
    size: 3,
    digest: `sha256:${DIGEST}`,
    ...overrides
  };
}

function installer(tag) {
  nextId += 1;
  return {
    id: nextId,
    name: `RuneScape-Money-Calc-Setup-${tag.replace(/^v/, '')}.exe`,
    size: 5,
    digest: `sha256:${sha256(tag)}`
  };
}

// A release of the list, as the GitHub API answers it.
function release(tag, overrides = {}) {
  return {
    tag_name: `v${tag}`,
    name: tag,
    draft: false,
    prerelease: tag.includes('-'),
    html_url: `${RELEASE_PAGE}/tag/v${tag}`,
    assets: [installer(tag), portable(tag)],
    ...overrides
  };
}

// A WHATWG-shaped fetch: `routes` maps a URL to a response, or to a function
// of the request's options returning one; any other URL rejects like a dead
// network. Every call is recorded in `calls`.
function fakeFetch() {
  const routes = new Map();
  const calls = [];
  const fetch = jest.fn(async (url, init) => {
    calls.push({ url, init });
    if (!routes.has(url)) throw new Error(`getaddrinfo ENOTFOUND ${new URL(url).hostname}`);
    const route = routes.get(url);
    return typeof route === 'function' ? route(init) : route;
  });
  return { fetch, routes, calls };
}

const noHeaders = { get: () => null };
const listing = (...releases) => ({ status: 200, headers: noHeaders, body: null, json: async () => releases });

function redirect(location, status = 302) {
  return {
    status,
    headers: { get: (name) => (name === 'location' ? location : null) },
    body: { cancel: async () => {} }
  };
}

// The asset's bytes as a fetch body, an async iterable. With `failAfter` it
// stops delivering after that many chunks and, like a real body that stalls,
// errors when the request is aborted.
function assetResponse(chunks, { signal = null, failAfter = Infinity } = {}) {
  let index = 0;
  const end = async () => {
    if (index < failAfter) return { value: undefined, done: true };
    await new Promise((_, reject) => {
      if (signal) signal.addEventListener('abort', () => reject(new Error('This operation was aborted')));
    });
    return { value: undefined, done: true };
  };
  return {
    status: 200,
    headers: noHeaders,
    body: {
      [Symbol.asyncIterator]() {
        return {
          next: async () => {
            if (index >= chunks.length || index >= failAfter) return end();
            const chunk = Buffer.from(chunks[index]);
            index += 1;
            return { value: chunk, done: false };
          }
        };
      }
    }
  };
}

// An in-memory file system: `files` maps a path to its contents. Every call
// is recorded in `calls`; `fail*` scripts the next failure of a method with
// an error carrying that code, as the real file system reports one.
function fakeFs(initial) {
  const files = new Map(Object.entries(initial));
  const calls = [];
  const failures = new Map();
  const fail = (method, key, code) => {
    failures.set(`${method} ${key}`, Object.assign(new Error(`${code}: ${key}`), { code }));
  };
  const take = (method, key) => {
    const error = failures.get(`${method} ${key}`);
    failures.delete(`${method} ${key}`);
    if (error) throw error;
  };
  const missing = (file) => Object.assign(new Error(`ENOENT: no such file, unlink '${file}'`), { code: 'ENOENT' });
  return {
    files,
    calls,
    failOpen: (file, code) => fail('open', file, code),
    failRenameSync: (from, to, code) => fail('renameSync', `${from} > ${to}`, code),
    failUnlinkSync: (file, code) => fail('unlinkSync', file, code),
    async open(file, flags) {
      calls.push(['open', file, flags]);
      take('open', file);
      files.set(file, Buffer.alloc(0));
      return {
        write: async (buffer) => {
          calls.push(['write', file]);
          files.set(file, Buffer.concat([files.get(file), Buffer.from(buffer)]));
        },
        close: async () => {
          calls.push(['close', file]);
        }
      };
    },
    unlink: async (file) => {
      calls.push(['unlink', file]);
      if (!files.delete(file)) throw missing(file);
    },
    renameSync: (from, to) => {
      calls.push(['renameSync', from, to]);
      take('renameSync', `${from} > ${to}`);
      files.set(to, files.get(from));
      files.delete(from);
    },
    unlinkSync: (file) => {
      calls.push(['unlinkSync', file]);
      take('unlinkSync', file);
      if (!files.delete(file)) throw missing(file);
    }
  };
}

function silentLog() {
  return { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

const text = (harness, file) => harness.fs.files.get(file).toString();

// An updater over fresh fakes: the launcher is on disk, nothing else is. The
// clock is `harness.clock.value`.
function create(overrides = {}) {
  const net = fakeFetch();
  const clock = { value: 1_000_000 };
  const harness = {
    currentVersion: BETA,
    launcherPath: LAUNCHER,
    log: silentLog(),
    notify: jest.fn(),
    onChange: jest.fn(),
    fetch: net.fetch,
    fs: fakeFs({ [LAUNCHER]: Buffer.from('OLD') }),
    spawn: jest.fn(() => ({ unref: jest.fn(), on: jest.fn() })),
    now: () => clock.value,
    ...overrides
  };
  harness.net = net;
  harness.clock = clock;
  harness.updater = createPortableUpdater(harness);
  return harness;
}

// The asset address offerNext() registered for NEXT.
const assetUrl = (harness) => [...harness.net.routes.keys()].find((url) => url.startsWith(`${API}/releases/assets/`));

// Puts NEXT on offer, asking the release list again; its asset downloads
// `chunks` from STORAGE, behind the https redirect GitHub answers with.
async function offerNext(harness, chunks = ['NE', 'W'], overrides = {}) {
  const asset = portable(NEXT, overrides);
  harness.net.routes.set(RELEASES, listing(release(BETA), release(NEXT, { assets: [asset] })));
  harness.net.routes.set(`${API}/releases/assets/${asset.id}`, redirect(STORAGE));
  // A fresh body for every request, like the real one.
  harness.net.routes.set(STORAGE, () => assetResponse(chunks));
  await harness.updater.check({ force: true });
}

// offerNext(), then the download: the state is 'ready' unless `chunks` fail
// verification.
async function ready(harness, chunks, overrides) {
  await offerNext(harness, chunks, overrides);
  return harness.updater.download();
}

// Lets every promise already queued settle, as a macro task would.
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('parseVersion', () => {
  it('parses finals and prereleases, tolerating a leading v and build metadata', () => {
    expect(parseVersion('2.1.3')).toEqual({ major: 2, minor: 1, patch: 3, prerelease: [], raw: '2.1.3' });
    expect(parseVersion(' v2.0.0-beta.1+build.7 ')).toEqual({
      major: 2,
      minor: 0,
      patch: 0,
      prerelease: ['beta', '1'],
      raw: '2.0.0-beta.1'
    });
    expect(parseVersion('v2.0.0+sha.5').prerelease).toEqual([]);
  });

  it('is null for anything that is not a semantic version', () => {
    for (const value of [undefined, null, 2, {}, '', '  ', '2.0', '2.0.0-', '2.0.0-beta..1', 'beta', '2.0.0.1']) {
      expect(parseVersion(value)).toBeNull();
    }
  });
});

describe('compareVersions', () => {
  it('orders finals by major, minor and patch, and equal versions as equal', () => {
    expect(compareVersions('2.0.1', '2.0.0')).toBe(1);
    expect(compareVersions('2.1.0', '2.0.9')).toBe(1);
    expect(compareVersions('3.0.0', '2.9.9')).toBe(1);
    expect(compareVersions('2.0.0-beta.1', '2.0.1-beta.1')).toBe(-1);
    expect(compareVersions('2.0.0', 'v2.0.0')).toBe(0);
    // Build metadata is not part of precedence.
    expect(compareVersions('2.0.0+build.7', '2.0.0')).toBe(0);
  });

  it('orders a release above its own prereleases, and prereleases by their identifiers', () => {
    expect(compareVersions('2.0.0-beta.1', '2.0.0')).toBe(-1);
    expect(compareVersions('2.0.0-beta.2', '2.0.0-beta.1')).toBe(1);
    expect(compareVersions('2.0.0-beta.1', '2.0.0-beta.1+sha.5')).toBe(0);
    // Numeric identifiers compare as numbers, and sort below alphanumeric ones.
    expect(compareVersions('2.0.0-beta.11', '2.0.0-beta.2')).toBe(1);
    expect(compareVersions('2.0.0-rc.1', '2.0.0-beta.9')).toBe(1);
    expect(compareVersions('2.0.0-1', '2.0.0-alpha')).toBe(-1);
    // Fewer identifiers sort below more, when all before are equal.
    expect(compareVersions('2.0.0-beta', '2.0.0-beta.1')).toBe(-1);
  });

  it('is null when either side is not a version', () => {
    expect(compareVersions('garbage', '2.0.0')).toBeNull();
    expect(compareVersions(null, '2.0.0')).toBeNull();
    expect(compareVersions('2.0.0', '2.0')).toBeNull();
  });
});

describe('isSafeLauncherPath and helperCommand', () => {
  it('accepts an absolute Windows path to an .exe, on a drive or a share', () => {
    expect(isSafeLauncherPath(LAUNCHER)).toBe(true);
    expect(isSafeLauncherPath('C:/Apps/RuneScape-Money-Calc-2.0.0-beta.1.exe')).toBe(true);
    expect(isSafeLauncherPath('C:\\Apps\\RSMC.EXE')).toBe(true);
    expect(isSafeLauncherPath('\\\\nas\\apps\\RuneScape-Money-Calc-2.0.0-beta.1.exe')).toBe(true);
  });

  it('refuses anything else: unset, relative, another extension, not a string', () => {
    for (const value of [
      undefined,
      null,
      '',
      'RuneScape-Money-Calc-2.0.0-beta.1.exe',
      '.\\RuneScape-Money-Calc-2.0.0-beta.1.exe',
      'C:RuneScape-Money-Calc-2.0.0-beta.1.exe',
      'C:\\Apps',
      'C:\\Apps\\notes.txt',
      '"C:\\Apps\\RuneScape-Money-Calc-2.0.0-beta.1.exe"'
    ]) {
      expect(isSafeLauncherPath(value)).toBe(false);
    }
  });

  it('builds the helper: a two-second grace period, then the launcher, once', () => {
    expect(helperCommand(LAUNCHER)).toBe(CMD_LINE);
  });
});

describe('findRelease', () => {
  it('picks the newest release newer than the running one, whatever the list order', () => {
    const list = [release(NEXT), release(BETA), release('2.0.0-beta.4'), release(LATER)];
    expect(findRelease(list, BETA).version.raw).toBe('2.0.0-beta.4');
    // Older and equal versions are not updates.
    expect(findRelease([release(BETA), release('2.0.0-alpha.9')], BETA)).toBeNull();
    expect(findRelease([], BETA)).toBeNull();
    expect(findRelease(list, '2.0.0-beta.4')).toBeNull();
  });

  it('skips drafts, without letting one hide the release below it', () => {
    const draft = release(NEXT, { draft: true });
    expect(findRelease([draft], BETA)).toBeNull();
    expect(findRelease([draft, release('2.0.0-beta.1.1')], BETA).version.raw).toBe('2.0.0-beta.1.1');
  });

  it('skips releases without the portable asset', () => {
    const installerOnly = release(NEXT, { assets: [installer(NEXT)] });
    const noAssets = release(NEXT, { assets: [] });
    // The installer does not count, nor does another version's portable exe.
    const foreign = release(NEXT, { assets: [portable(LATER)] });
    expect(findRelease([installerOnly, noAssets, foreign], BETA)).toBeNull();
    // An asset without a usable id cannot be addressed.
    expect(findRelease([release(NEXT, { assets: [portable(NEXT, { id: 'abc' })] })], BETA)).toBeNull();
    expect(findRelease([release(NEXT, { assets: [portable(NEXT, { id: 0 })] })], BETA)).toBeNull();
    expect(findRelease([release(NEXT, { assets: [portable(NEXT, { id: '4155' })] })], BETA).assetUrl).toBe(
      `${API}/releases/assets/4155`
    );
  });

  it('lets a final build take finals only, and a prerelease build prereleases and finals', () => {
    const list = [release('2.1.0-beta.1'), release('2.0.1'), release(NEXT)];
    expect(findRelease(list, '2.0.0').version.raw).toBe('2.0.1');
    expect(findRelease(list, BETA).version.raw).toBe('2.1.0-beta.1');
    // The final of the same line sorts above its betas.
    expect(findRelease([release(NEXT), release('2.0.0')], BETA).version.raw).toBe('2.0.0');
    expect(findRelease([release(NEXT)], '2.0.0')).toBeNull();
  });

  it('takes the version from the tag, or from the name when the tag is not one', () => {
    expect(findRelease([release(NEXT)], BETA).version.raw).toBe(NEXT);
    expect(findRelease([release(NEXT, { tag_name: 'beta-2', name: `v${NEXT}` })], BETA).version.raw).toBe(NEXT);
    expect(findRelease([release(NEXT, { tag_name: 'beta-2', name: 'Second beta' })], BETA)).toBeNull();
  });

  it('describes the release from the answer: the asset address is built from the id', () => {
    const asset = portable(NEXT, { digest: `SHA256:${DIGEST.toUpperCase()}`, url: 'https://evil.example/asset' });
    expect(findRelease([release(NEXT, { assets: [asset] })], BETA)).toEqual({
      version: parseVersion(NEXT),
      assetName: `RuneScape-Money-Calc-${NEXT}.exe`,
      assetUrl: `${API}/releases/assets/${asset.id}`,
      digest: DIGEST,
      size: 3,
      releaseUrl: NEXT_PAGE
    });
  });

  it('falls back to the releases page when the release page is not this repository on https', () => {
    const http = release(NEXT, { html_url: `http://github.com/ryanthabot/runescape-money-calc/releases/tag/v${NEXT}` });
    const elsewhere = release(NEXT, { html_url: 'https://evil.example/releases/2' });
    const broken = release(NEXT, { html_url: 'not a url' });
    for (const item of [http, elsewhere, broken]) {
      expect(findRelease([item], BETA).releaseUrl).toBe(RELEASE_PAGE);
    }
  });

  it('is null without a list or without a running version, and steps over junk in the list', () => {
    expect(findRelease(null, BETA)).toBeNull();
    expect(findRelease({ not: 'a list' }, BETA)).toBeNull();
    expect(findRelease([release(NEXT)], 'not-a-version')).toBeNull();
    expect(findRelease([null, 'junk', 7, release(NEXT)], BETA).version.raw).toBe(NEXT);
  });
});

describe('createPortableUpdater', () => {
  it('loads without Electron or electron-updater', () => {
    // This file required the module above, so it is in the cache: it must
    // have required nothing but Node's built-ins, which are not listed.
    expect(require.cache[MODULE].children).toEqual([]);
  });

  it('only sets itself up when created: no request, no file, no process, no callback', () => {
    const harness = create();
    expect(harness.fetch).not.toHaveBeenCalled();
    expect(harness.fs.calls).toEqual([]);
    expect(harness.spawn).not.toHaveBeenCalled();
    expect(harness.notify).not.toHaveBeenCalled();
    expect(harness.onChange).not.toHaveBeenCalled();
    expect(harness.log.warn).not.toHaveBeenCalled();
    expect(harness.updater.state).toEqual(IDLE);
  });

  it('is off without a semantic version, a safe launcher path or fetch', async () => {
    const off = create({ currentVersion: 'beta one', launcherPath: 'RuneScape-Money-Calc.exe', fetch: null });
    const nothing = { ...IDLE, version: null };
    await expect(off.updater.check()).resolves.toEqual(nothing);
    await expect(off.updater.download()).resolves.toEqual(nothing);
    expect(off.updater.swap()).toBe(false);
    off.updater.cleanup();
    expect(off.net.fetch).not.toHaveBeenCalled();
    expect(off.fs.calls).toEqual([]);
    expect(off.spawn).not.toHaveBeenCalled();
    expect(off.log.warn).toHaveBeenCalledWith('[portable-updater] Updates are off: "beta one" is not a semantic version');
    expect(off.log.warn).toHaveBeenCalledWith(
      '[portable-updater] Updates are off: "RuneScape-Money-Calc.exe" is not an absolute path to an .exe file'
    );
    expect(off.log.warn).toHaveBeenCalledWith('[portable-updater] Updates are off: this runtime has no fetch');
    expect(off.log.warn).toHaveBeenCalledWith('[portable-updater] Update check skipped: the portable updater is off');

    // Any one of the three missing turns the whole updater off: a check that
    // could never download or swap is no use.
    const noLauncher = create({ launcherPath: undefined });
    noLauncher.net.routes.set(RELEASES, listing());
    await expect(noLauncher.updater.check()).resolves.toEqual(IDLE);
    await expect(noLauncher.updater.download()).resolves.toEqual(IDLE);
    expect(noLauncher.updater.swap()).toBe(false);
    expect(noLauncher.net.fetch).not.toHaveBeenCalled();
    expect(noLauncher.fs.calls).toEqual([]);
    expect(noLauncher.log.warn).toHaveBeenCalledWith(
      '[portable-updater] Updates are off: "undefined" is not an absolute path to an .exe file'
    );
  });

  describe('check', () => {
    it('reads the release list with GitHub headers and the app as its User-Agent, and downloads nothing', async () => {
      const harness = create();
      await offerNext(harness);
      expect(harness.fetch).toHaveBeenCalledTimes(1);
      expect(harness.fetch).toHaveBeenLastCalledWith(RELEASES, {
        headers: RELEASE_HEADERS,
        redirect: 'manual',
        signal: expect.any(AbortSignal)
      });
      expect(harness.updater.state).toEqual({
        status: 'available',
        version: BETA,
        updateVersion: NEXT,
        error: null,
        releaseUrl: NEXT_PAGE
      });
      expect(harness.notify).toHaveBeenCalledTimes(1);
      expect(harness.notify).toHaveBeenCalledWith({
        type: 'available',
        version: NEXT,
        title: 'A new version is available',
        body: `Version ${NEXT} is available. Choose "Download update" in the tray menu to get it.`
      });
      expect(harness.onChange.mock.calls.map(([state]) => state.status)).toEqual(['checking', 'available']);
      // A check only reads.
      expect(harness.fs.calls).toEqual([]);
      expect(harness.spawn).not.toHaveBeenCalled();
    });

    it('answers up-to-date when nothing is newer', async () => {
      const harness = create();
      harness.net.routes.set(RELEASES, listing(release(BETA)));
      await harness.updater.check();
      expect(harness.updater.state).toEqual({ ...IDLE, status: 'up-to-date' });
      expect(harness.notify).not.toHaveBeenCalled();
      expect(harness.updater.swap()).toBe(false);
    });

    it('resolves when fetch rejects, and logs the failure once', async () => {
      const harness = create();
      // No route: the network is down.
      const failed = { ...IDLE, status: 'error', error: OFFLINE };
      await expect(harness.updater.check()).resolves.toEqual(failed);
      expect(harness.log.error).toHaveBeenCalledTimes(1);
      expect(harness.log.error).toHaveBeenLastCalledWith(`[portable-updater] Update check failed: ${OFFLINE}`);
      expect(harness.onChange).toHaveBeenLastCalledWith(failed);
      expect(harness.notify).not.toHaveBeenCalled();
      expect(harness.fs.calls).toEqual([]);
      expect(harness.spawn).not.toHaveBeenCalled();
    });

    it('also resolves on an HTTP error, a non-list answer, a refused redirect and a broken body', async () => {
      const harness = create();
      const attempt = async (route, error) => {
        harness.net.routes.set(RELEASES, route);
        await expect(harness.updater.check({ force: true })).resolves.toMatchObject({ status: 'error', error });
      };
      await attempt({ ...listing(), status: 403, json: async () => ({ message: 'API rate limit exceeded' }) }, 'HTTP 403');
      await attempt({ ...listing(), json: async () => ({ not: 'a list' }) }, 'the release list is not a list');
      // Only https is followed, on the way to the release list too.
      await attempt(redirect('http://api.github.com/relocated'), 'refused a redirect to http://api.github.com');
      await attempt({ status: 302, headers: noHeaders, body: null }, 'HTTP 302 without a location');
      await attempt(
        { ...listing(), json: async () => Promise.reject(new SyntaxError('Unexpected token <')) },
        'Unexpected token <'
      );
      expect(harness.fetch).toHaveBeenCalledTimes(5);
      expect(harness.log.error).toHaveBeenCalledTimes(5);
      expect(harness.onChange.mock.calls.map(([state]) => state.status)).toEqual([
        'checking',
        'error',
        'checking',
        'error',
        'checking',
        'error',
        'checking',
        'error',
        'checking',
        'error'
      ]);
      expect(harness.notify).not.toHaveBeenCalled();
    });

    it('follows https redirects, up to five', async () => {
      const harness = create();
      harness.net.routes.set(RELEASES, redirect(`${API}/releases-moved`, 301));
      harness.net.routes.set(`${API}/releases-moved`, redirect(`${API}/releases-moved-again`, 307));
      harness.net.routes.set(`${API}/releases-moved-again`, listing(release(NEXT)));
      await expect(harness.updater.check()).resolves.toMatchObject({ status: 'available', updateVersion: NEXT });
      expect(harness.net.calls.map((call) => call.url)).toEqual([
        RELEASES,
        `${API}/releases-moved`,
        `${API}/releases-moved-again`
      ]);

      // The sixth hop is one too many: nothing on offer changes.
      harness.net.routes.set(`${API}/releases-moved-again`, redirect(`${API}/releases-moved`));
      await expect(harness.updater.check({ force: true })).resolves.toMatchObject({
        status: 'available',
        updateVersion: NEXT,
        error: null
      });
      expect(harness.log.error).toHaveBeenLastCalledWith('[portable-updater] Update check failed: more than 5 redirects');
    });

    it('gives up a check that answers nothing after 30 seconds', async () => {
      jest.useFakeTimers();
      try {
        const harness = create();
        harness.net.routes.set(
          RELEASES,
          (init) =>
            new Promise((_, reject) => {
              init.signal.addEventListener('abort', () => reject(new Error('This operation was aborted')));
            })
        );
        const checking = harness.updater.check();
        expect(harness.updater.state.status).toBe('checking');
        await jest.advanceTimersByTimeAsync(30_001);
        await expect(checking).resolves.toMatchObject({ status: 'error', error: 'This operation was aborted' });
        expect(harness.log.error).toHaveBeenCalledWith(
          '[portable-updater] Update check failed: This operation was aborted'
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('caches a check for four hours per app run; the tray asks again', async () => {
      const harness = create();
      harness.net.routes.set(RELEASES, listing(release(NEXT)));
      await harness.updater.check();
      const { clock } = harness;
      clock.value += 3 * 60 * 60 * 1000;
      await expect(harness.updater.check()).resolves.toMatchObject({ status: 'available' });
      expect(harness.fetch).toHaveBeenCalledTimes(1);
      expect(harness.log.info).toHaveBeenLastCalledWith(
        '[portable-updater] Update check skipped: the last one was less than four hours ago'
      );
      // "Check for updates" in the tray is an explicit request.
      await harness.updater.check({ force: true });
      expect(harness.fetch).toHaveBeenCalledTimes(2);
      // Four hours after the last check, the automatic one asks again.
      clock.value += 4 * 60 * 60 * 1000;
      await harness.updater.check();
      expect(harness.fetch).toHaveBeenCalledTimes(3);
      // Nothing new is said about the same release.
      expect(harness.notify).toHaveBeenCalledTimes(1);
      expect(harness.onChange).toHaveBeenCalledTimes(2);
    });

    it('caches a failed check too, but not one whose clock went backwards', async () => {
      const harness = create();
      await harness.updater.check();
      expect(harness.fetch).toHaveBeenCalledTimes(1);
      await harness.updater.check();
      expect(harness.fetch).toHaveBeenCalledTimes(1);
      // A clock that steps back makes the age negative: not a fresh result.
      harness.clock.value -= 1000;
      await harness.updater.check();
      expect(harness.fetch).toHaveBeenCalledTimes(2);
    });

    it('joins a check that is already running', async () => {
      const harness = create();
      let answer = null;
      harness.net.routes.set(RELEASES, () => new Promise((resolve) => (answer = resolve)));
      const first = harness.updater.check();
      expect(harness.updater.check()).toBe(first);
      expect(typeof answer).toBe('function');
      answer(listing());
      await expect(first).resolves.toMatchObject({ status: 'up-to-date' });
      expect(harness.fetch).toHaveBeenCalledTimes(1);
    });

    it('changes nothing a check cannot: a failure while a release is on offer, or ready', async () => {
      const harness = create();
      await offerNext(harness);
      harness.net.routes.clear();
      await harness.updater.check({ force: true });
      expect(harness.updater.state).toMatchObject({ status: 'available', updateVersion: NEXT, error: null });
      expect(harness.log.error).toHaveBeenLastCalledWith(`[portable-updater] Update check failed: ${OFFLINE}`);
      expect(harness.onChange).toHaveBeenCalledTimes(2);

      await ready(harness);
      harness.net.routes.clear();
      await harness.updater.check({ force: true });
      expect(harness.updater.state).toMatchObject({ status: 'ready', updateVersion: NEXT, error: null });
      expect(harness.fs.files.has(DOWNLOAD)).toBe(true);
      expect(harness.log.error).toHaveBeenCalledTimes(2);
    });

    it('swaps the release on offer for a newer one, and says nothing new for the same', async () => {
      const harness = create();
      harness.net.routes.set(RELEASES, listing(release(NEXT)));
      await harness.updater.check();
      expect(harness.updater.state.updateVersion).toBe(NEXT);
      // The same release again: nothing changes and nothing is said.
      harness.net.routes.set(RELEASES, listing(release(NEXT), release(LATER)));
      await harness.updater.check({ force: true });
      expect(harness.updater.state).toMatchObject({ status: 'available', updateVersion: LATER, error: null });
      expect(harness.notify).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'available', version: LATER }));
      expect(harness.notify).toHaveBeenCalledTimes(2);
      harness.net.routes.set(RELEASES, listing(release(LATER)));
      await harness.updater.check({ force: true });
      expect(harness.notify).toHaveBeenCalledTimes(2);
      expect(harness.onChange).toHaveBeenCalledTimes(3);
    });

    it('removes a verified download once a newer release supersedes it', async () => {
      const harness = create();
      await ready(harness);
      expect(harness.fs.files.has(DOWNLOAD)).toBe(true);
      harness.net.routes.set(RELEASES, listing(release(NEXT), release(LATER)));
      await harness.updater.check({ force: true });
      expect(harness.fs.calls.slice(-1)).toEqual([['unlink', DOWNLOAD]]);
      expect(harness.fs.files.has(DOWNLOAD)).toBe(false);
      expect(harness.updater.state).toMatchObject({ status: 'available', updateVersion: LATER, error: null });
      expect(harness.updater.swap()).toBe(false);
    });

    it('keeps a ready download through a re-check that finds the same release', async () => {
      const harness = create();
      await ready(harness);
      await harness.updater.check({ force: true });
      expect(harness.updater.state).toMatchObject({ status: 'ready', updateVersion: NEXT, error: null });
      expect(harness.fs.files.has(DOWNLOAD)).toBe(true);
      expect(harness.fs.calls).not.toContainEqual(['unlink', DOWNLOAD]);
    });

    it('leaves a download in flight alone', async () => {
      const harness = create();
      const asset = portable(NEXT);
      harness.net.routes.set(RELEASES, listing(release(NEXT, { assets: [asset] })));
      harness.net.routes.set(`${API}/releases/assets/${asset.id}`, redirect(STORAGE));
      let releaseIt = null;
      harness.net.routes.set(STORAGE, () => new Promise((resolve) => (releaseIt = resolve)));
      await harness.updater.check();
      const downloading = harness.updater.download();
      await settle();
      harness.net.routes.set(RELEASES, listing(release(LATER)));
      await harness.updater.check({ force: true });
      expect(harness.updater.state.status).toBe('downloading');
      expect(harness.log.info).toHaveBeenLastCalledWith(
        `[portable-updater] ${LATER} is out, but ${NEXT} is downloading: nothing changed`
      );
      releaseIt(assetResponse(['NEW']));
      await expect(downloading).resolves.toMatchObject({ status: 'ready', updateVersion: NEXT });
    });
  });

  describe('download', () => {
    it('downloads the asset beside the launcher over an https redirect, and verifies its digest', async () => {
      const harness = create();
      await ready(harness);
      expect(harness.updater.state).toEqual({
        status: 'ready',
        version: BETA,
        updateVersion: NEXT,
        error: null,
        releaseUrl: NEXT_PAGE
      });
      expect(harness.net.calls.map((call) => [call.url, call.init.headers, call.init.redirect])).toEqual([
        [RELEASES, RELEASE_HEADERS, 'manual'],
        [assetUrl(harness), ASSET_HEADERS, 'manual'],
        [STORAGE, ASSET_HEADERS, 'manual']
      ]);
      // Into the launcher's folder, with the bytes the release lists.
      expect(harness.fs.calls).toEqual([
        ['open', DOWNLOAD, 'w'],
        ['write', DOWNLOAD],
        ['write', DOWNLOAD],
        ['close', DOWNLOAD]
      ]);
      expect(text(harness, DOWNLOAD)).toBe('NEW');
      expect(text(harness, LAUNCHER)).toBe('OLD');
      expect(harness.notify).toHaveBeenCalledTimes(2);
      expect(harness.notify).toHaveBeenLastCalledWith({
        type: 'ready',
        version: NEXT,
        title: 'Restart to update',
        body: `Version ${NEXT} is downloaded and verified. Choose "Restart to update" in the tray menu, or quit: it installs when the app closes.`
      });
      expect(harness.log.error).not.toHaveBeenCalled();
      // Downloaded is not installed: nothing is swapped or started.
      expect(harness.fs.calls.map(([method]) => method)).not.toContain('renameSync');
      expect(harness.spawn).not.toHaveBeenCalled();
    });

    it('deletes the download and says so when the release lists no digest', async () => {
      const harness = create();
      await offerNext(harness, ['NEW'], { digest: undefined });
      await harness.updater.download();
      expect(harness.updater.state).toEqual({
        status: 'available',
        version: BETA,
        updateVersion: NEXT,
        error: `Update ${NEXT} ${NO_DIGEST}.`,
        releaseUrl: NEXT_PAGE
      });
      expect(harness.fs.calls.map(([method]) => method)).toEqual(['open', 'write', 'close', 'unlink']);
      expect(harness.fs.files.has(DOWNLOAD)).toBe(false);
      expect(text(harness, LAUNCHER)).toBe('OLD');
      expect(harness.notify).toHaveBeenCalledTimes(2);
      expect(harness.notify).toHaveBeenLastCalledWith({
        type: 'failed',
        version: NEXT,
        title: 'The update was not installed',
        body: `Version ${NEXT} ${NO_DIGEST}. Nothing was changed. It can be downloaded from ${NEXT_PAGE}.`,
        url: NEXT_PAGE
      });
      expect(harness.log.error).toHaveBeenLastCalledWith(`[portable-updater] Update ${NEXT} ${NO_DIGEST}.`);
      expect(harness.updater.swap()).toBe(false);
      expect(harness.spawn).not.toHaveBeenCalled();
    });

    it('deletes the download when the digest is malformed', async () => {
      const harness = create();
      for (const digest of ['md5:abc', 'sha256:zz', `sha256:${DIGEST.slice(1)}`, 'not a digest', 42]) {
        harness.net.routes.clear();
        await offerNext(harness, ['NEW'], { digest });
        await expect(harness.updater.download()).resolves.toMatchObject({ status: 'available', updateVersion: NEXT });
        expect(harness.updater.state.error).toBe(`Update ${NEXT} ${NO_DIGEST}.`);
        expect(harness.fs.files.has(DOWNLOAD)).toBe(false);
        expect(text(harness, LAUNCHER)).toBe('OLD');
      }
      // A failed download is said every time: it answers a click.
      expect(harness.notify.mock.calls.map(([note]) => note.type)).toEqual(['available', 'failed', 'failed', 'failed', 'failed', 'failed']);
    });

    it('deletes the download when its digest does not match', async () => {
      const harness = create();
      await ready(harness, ['EVI']);
      expect(harness.updater.state).toMatchObject({ status: 'available', error: `Update ${NEXT} ${WRONG_DIGEST}.` });
      expect(harness.fs.files.has(DOWNLOAD)).toBe(false);
      expect(text(harness, LAUNCHER)).toBe('OLD');
      expect(harness.notify).toHaveBeenLastCalledWith({
        type: 'failed',
        version: NEXT,
        title: 'The update was not installed',
        body: `Version ${NEXT} ${WRONG_DIGEST}. Nothing was changed. It can be downloaded from ${NEXT_PAGE}.`,
        url: NEXT_PAGE
      });
      expect(harness.log.error).toHaveBeenLastCalledWith(`[portable-updater] Update ${NEXT} ${WRONG_DIGEST}.`);
      expect(harness.updater.swap()).toBe(false);
      expect(harness.spawn).not.toHaveBeenCalled();
    });

    it('deletes the download when its size is not the one the release lists', async () => {
      const harness = create();
      await ready(harness, ['NEW'], { size: 4 });
      expect(harness.updater.state).toMatchObject({
        status: 'available',
        error: `Update ${NEXT} is 3 bytes where its release lists 4, so it was deleted.`
      });
      expect(harness.fs.files.has(DOWNLOAD)).toBe(false);
    });

    it('refuses a redirect that is not https', async () => {
      const harness = create();
      const asset = portable(NEXT);
      harness.net.routes.set(RELEASES, listing(release(NEXT, { assets: [asset] })));
      harness.net.routes.set(
        `${API}/releases/assets/${asset.id}`,
        redirect('http://release-assets.githubusercontent.com/out/1/asset.bin')
      );
      await harness.updater.check();
      await harness.updater.download();
      expect(harness.updater.state).toMatchObject({
        status: 'available',
        updateVersion: NEXT,
        error: `Update ${NEXT} could not be downloaded (refused a redirect to http://release-assets.githubusercontent.com) and was deleted.`
      });
      expect(harness.net.calls.map((call) => call.url)).toEqual([RELEASES, `${API}/releases/assets/${asset.id}`]);
      expect(harness.fs.files.has(DOWNLOAD)).toBe(false);
      expect(text(harness, LAUNCHER)).toBe('OLD');
      expect(harness.notify).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'failed', url: NEXT_PAGE }));
    });

    it('deletes the download when it fails on the way', async () => {
      const harness = create();
      const asset = portable(NEXT);
      harness.net.routes.set(RELEASES, listing(release(NEXT, { assets: [asset] })));
      harness.net.routes.set(`${API}/releases/assets/${asset.id}`, {
        status: 200,
        headers: noHeaders,
        body: (async function* () {
          yield Buffer.from('NE');
          throw new Error('socket hang up');
        })()
      });
      await harness.updater.check();
      await harness.updater.download();
      expect(harness.updater.state).toMatchObject({
        status: 'available',
        updateVersion: NEXT,
        error: `Update ${NEXT} could not be downloaded (socket hang up) and was deleted.`
      });
      expect(harness.fs.calls.map(([method]) => method)).toEqual(['open', 'write', 'close', 'unlink']);
      expect(harness.fs.files.has(DOWNLOAD)).toBe(false);
      expect(text(harness, LAUNCHER)).toBe('OLD');
    });

    it('gives up a download that delivers nothing for a minute, and deletes what it had', async () => {
      jest.useFakeTimers();
      try {
        const harness = create();
        const asset = portable(NEXT);
        harness.net.routes.set(RELEASES, listing(release(NEXT, { assets: [asset] })));
        harness.net.routes.set(
          `${API}/releases/assets/${asset.id}`,
          (init) => assetResponse(['NE'], { signal: init.signal, failAfter: 1 })
        );
        await harness.updater.check();
        const downloading = harness.updater.download();
        expect(harness.updater.state.status).toBe('downloading');
        await jest.advanceTimersByTimeAsync(60_001);
        await expect(downloading).resolves.toMatchObject({ status: 'available', updateVersion: NEXT });
        expect(harness.updater.state.error).toBe(
          `Update ${NEXT} could not be downloaded (This operation was aborted) and was deleted.`
        );
        expect(harness.fs.files.has(DOWNLOAD)).toBe(false);
        expect(harness.fs.calls.map(([method]) => method)).toEqual(['open', 'write', 'close', 'unlink']);
      } finally {
        jest.useRealTimers();
      }
    });

    it('offers the release page instead when the folder cannot be written to', async () => {
      const harness = create();
      await offerNext(harness);
      harness.fs.failOpen(DOWNLOAD, 'EACCES');
      await harness.updater.download();
      expect(harness.updater.state).toEqual({
        status: 'available',
        version: BETA,
        updateVersion: NEXT,
        error: `Update ${NEXT} cannot be saved beside the app (EACCES: ${DOWNLOAD}).`,
        releaseUrl: NEXT_PAGE
      });
      // Nothing was downloaded, and nothing else was touched.
      expect(harness.net.calls.map((call) => call.url)).toEqual([RELEASES]);
      expect(harness.fs.calls).toEqual([['open', DOWNLOAD, 'w']]);
      expect(harness.fs.files.has(DOWNLOAD)).toBe(false);
      expect(text(harness, LAUNCHER)).toBe('OLD');
      expect(harness.notify).toHaveBeenCalledTimes(2);
      expect(harness.notify).toHaveBeenLastCalledWith({
        type: 'unwritable',
        version: NEXT,
        title: 'A new version is available',
        body: `Version ${NEXT} is available, but the app cannot replace itself in this folder. Download it from ${NEXT_PAGE}.`,
        url: NEXT_PAGE
      });
      expect(harness.log.error).toHaveBeenLastCalledWith(`[portable-updater] ${harness.updater.state.error}`);
      expect(harness.updater.swap()).toBe(false);
      expect(harness.spawn).not.toHaveBeenCalled();
    });

    it('is not started without a release on offer, nor twice, nor once ready', async () => {
      const harness = create();
      harness.net.routes.set(RELEASES, listing());
      await harness.updater.check();
      await expect(harness.updater.download()).resolves.toMatchObject({ status: 'up-to-date' });
      expect(harness.log.warn).toHaveBeenLastCalledWith('[portable-updater] Download skipped: no newer release was found');
      expect(harness.fs.calls).toEqual([]);

      const asset = portable(NEXT);
      harness.net.routes.set(RELEASES, listing(release(NEXT, { assets: [asset] })));
      let finish = null;
      harness.net.routes.set(
        `${API}/releases/assets/${asset.id}`,
        () => new Promise((resolve) => (finish = resolve))
      );
      await harness.updater.check({ force: true });
      const downloading = harness.updater.download();
      await expect(harness.updater.download()).resolves.toMatchObject({ status: 'downloading' });
      expect(harness.log.info).toHaveBeenLastCalledWith(`[portable-updater] Download skipped: ${NEXT} is downloading`);
      await settle();
      finish(assetResponse(['NEW']));
      await expect(downloading).resolves.toMatchObject({ status: 'ready' });
      await expect(harness.updater.download()).resolves.toMatchObject({ status: 'ready' });
      expect(harness.log.info).toHaveBeenLastCalledWith(`[portable-updater] Download skipped: ${NEXT} is ready`);
      expect(harness.fetch).toHaveBeenCalledTimes(3);
    });

    it('says available and ready once per version, through a download that is made again', async () => {
      const harness = create();
      await ready(harness);
      await harness.updater.check({ force: true });
      // A swap that cannot rename the launcher puts the release back on offer.
      harness.fs.failRenameSync(LAUNCHER, OLD, 'EPERM');
      expect(harness.updater.swap()).toBe(false);
      await expect(harness.updater.download()).resolves.toMatchObject({ status: 'ready' });
      expect(harness.notify.mock.calls.map(([note]) => note.type)).toEqual(['available', 'ready']);
    });
  });

  describe('swap', () => {
    it('does nothing without a verified download, and starts nothing before it is asked', async () => {
      const harness = create();
      expect(harness.updater.swap()).toBe(false);
      expect(harness.log.warn).toHaveBeenLastCalledWith(
        '[portable-updater] Nothing to swap: no verified download is waiting (status idle)'
      );
      await ready(harness, ['EVI']);
      expect(harness.updater.swap()).toBe(false);
      expect(harness.updater.swap({ restart: false })).toBe(false);
      expect(harness.spawn).not.toHaveBeenCalled();
      expect(harness.fs.calls.map(([method]) => method)).not.toContain('renameSync');
    });

    it('renames in order, starts the helper detached, and reports swapped', async () => {
      const harness = create();
      await ready(harness);
      harness.onChange.mockClear();
      expect(harness.updater.swap()).toBe(true);
      // 1. The running launcher is renamed; 2. the verified download takes its name.
      expect(harness.fs.calls.slice(-2)).toEqual([
        ['renameSync', LAUNCHER, OLD],
        ['renameSync', DOWNLOAD, LAUNCHER]
      ]);
      expect([...harness.fs.files.keys()].sort()).toEqual([LAUNCHER, OLD].sort());
      expect(text(harness, LAUNCHER)).toBe('NEW');
      expect(text(harness, OLD)).toBe('OLD');
      // 3. The helper waits out this process, then starts the new file.
      expect(harness.spawn).toHaveBeenCalledTimes(1);
      expect(harness.spawn).toHaveBeenCalledWith(CMD, ['/d', '/s', '/c', `"${CMD_LINE}"`], HELPER_OPTIONS);
      const child = harness.spawn.mock.results[0].value;
      expect(child.unref).toHaveBeenCalledTimes(1);
      expect(child.on).toHaveBeenCalledTimes(1);
      expect(child.on.mock.calls[0][0]).toBe('error');
      expect(harness.updater.state).toEqual({
        status: 'swapped',
        version: BETA,
        updateVersion: NEXT,
        error: null,
        releaseUrl: NEXT_PAGE
      });
      expect(harness.onChange).toHaveBeenCalledTimes(1);
      expect(harness.onChange).toHaveBeenCalledWith(harness.updater.state);
      expect(harness.log.info).toHaveBeenLastCalledWith(`[portable-updater] Swapping in ${NEXT} and restarting`);
    });

    it('swaps the file but starts nothing when the app quits', async () => {
      const harness = create();
      await ready(harness);
      expect(harness.updater.swap({ restart: false })).toBe(true);
      expect(harness.fs.calls.slice(-2)).toEqual([
        ['renameSync', LAUNCHER, OLD],
        ['renameSync', DOWNLOAD, LAUNCHER]
      ]);
      expect(text(harness, LAUNCHER)).toBe('NEW');
      expect(harness.updater.state.status).toBe('swapped');
      expect(harness.spawn).not.toHaveBeenCalled();
      expect(harness.log.info).toHaveBeenLastCalledWith(`[portable-updater] Swapping in ${NEXT}`);
    });

    it('happens once: a second swap is refused and starts nothing more', async () => {
      const harness = create();
      await ready(harness);
      expect(harness.updater.swap()).toBe(true);
      expect(harness.updater.swap()).toBe(false);
      expect(harness.updater.swap({ restart: false })).toBe(false);
      expect(harness.spawn).toHaveBeenCalledTimes(1);
      expect(harness.fs.calls.filter(([method]) => method === 'renameSync')).toHaveLength(2);
      expect(harness.log.warn).toHaveBeenLastCalledWith(
        '[portable-updater] Nothing to swap: no verified download is waiting (status swapped)'
      );
    });

    it('leaves everything as it was when the launcher cannot be renamed', async () => {
      const harness = create();
      await ready(harness);
      harness.fs.failRenameSync(LAUNCHER, OLD, 'EPERM');
      expect(harness.updater.swap()).toBe(false);
      // The download is removed; nothing else changed.
      expect(harness.fs.calls.slice(-2)).toEqual([
        ['renameSync', LAUNCHER, OLD],
        ['unlinkSync', DOWNLOAD]
      ]);
      expect([...harness.fs.files.keys()]).toEqual([LAUNCHER]);
      expect(text(harness, LAUNCHER)).toBe('OLD');
      expect(harness.spawn).not.toHaveBeenCalled();
      const message = `The running file could not be renamed (EPERM: ${LAUNCHER} > ${OLD}), so the update was not installed`;
      expect(harness.updater.state).toMatchObject({ status: 'available', updateVersion: NEXT, error: message });
      expect(harness.log.error).toHaveBeenLastCalledWith(`[portable-updater] ${message}`);
    });

    it('gives the launcher its name back when the download cannot be moved', async () => {
      const harness = create();
      await ready(harness);
      harness.fs.failRenameSync(DOWNLOAD, LAUNCHER, 'EACCES');
      expect(harness.updater.swap()).toBe(false);
      expect(harness.fs.calls.slice(-4)).toEqual([
        ['renameSync', LAUNCHER, OLD],
        ['renameSync', DOWNLOAD, LAUNCHER],
        ['renameSync', OLD, LAUNCHER],
        ['unlinkSync', DOWNLOAD]
      ]);
      expect([...harness.fs.files.keys()]).toEqual([LAUNCHER]);
      expect(text(harness, LAUNCHER)).toBe('OLD');
      expect(harness.spawn).not.toHaveBeenCalled();
      const message = `The downloaded update could not be moved into place (EACCES: ${DOWNLOAD} > ${LAUNCHER}), so the update was not installed`;
      expect(harness.updater.state).toMatchObject({ status: 'available', updateVersion: NEXT, error: message });
    });

    it('puts everything back when the helper cannot be started', async () => {
      const harness = create();
      await ready(harness);
      harness.spawn.mockImplementation(() => {
        throw new Error('spawn cmd.exe ENOENT');
      });
      expect(harness.updater.swap()).toBe(false);
      expect(harness.fs.calls.slice(-4)).toEqual([
        ['renameSync', LAUNCHER, OLD],
        ['renameSync', DOWNLOAD, LAUNCHER],
        ['renameSync', LAUNCHER, DOWNLOAD],
        ['renameSync', OLD, LAUNCHER]
      ]);
      // The launcher is its old self again, and the verified download waits.
      expect(text(harness, LAUNCHER)).toBe('OLD');
      expect(text(harness, DOWNLOAD)).toBe('NEW');
      expect([...harness.fs.files.keys()].sort()).toEqual([DOWNLOAD, LAUNCHER].sort());
      expect(harness.updater.state).toMatchObject({
        status: 'ready',
        updateVersion: NEXT,
        error: 'The restart helper could not be started, so the update was not installed'
      });
      expect(harness.log.error).toHaveBeenCalledWith(
        '[portable-updater] The restart helper could not be started: spawn cmd.exe ENOENT'
      );
      // A retry, with the helper back, swaps again.
      harness.spawn.mockImplementation(() => ({ unref: jest.fn(), on: jest.fn() }));
      expect(harness.updater.swap()).toBe(true);
    });

    it("logs the helper's own failure without throwing", async () => {
      const harness = create();
      await ready(harness);
      harness.updater.swap();
      const onError = harness.spawn.mock.results[0].value.on.mock.calls[0][1];
      expect(() => onError(new Error('spawn cmd.exe ENOENT'))).not.toThrow();
      expect(harness.log.error).toHaveBeenCalledWith('[portable-updater] The restart helper failed: spawn cmd.exe ENOENT');
    });
  });

  describe('cleanup', () => {
    it('removes a leftover .old and an unfinished .download at start, and nothing else', () => {
      const harness = create();
      harness.fs.files.set(OLD, Buffer.from('OLDER'));
      harness.fs.files.set(DOWNLOAD, Buffer.from('partial'));
      harness.updater.cleanup();
      expect(harness.fs.calls).toEqual([
        ['unlinkSync', OLD],
        ['unlinkSync', DOWNLOAD]
      ]);
      expect([...harness.fs.files.keys()]).toEqual([LAUNCHER]);
      expect(harness.log.warn).not.toHaveBeenCalled();
      expect(harness.fetch).not.toHaveBeenCalled();
      expect(harness.spawn).not.toHaveBeenCalled();
    });

    it('is quiet when there is nothing to remove, and only warns when it cannot', () => {
      const harness = create();
      harness.updater.cleanup();
      expect(harness.log.warn).not.toHaveBeenCalled();
      harness.fs.files.set(OLD, Buffer.from('OLDER'));
      harness.fs.failUnlinkSync(OLD, 'EBUSY');
      expect(() => harness.updater.cleanup()).not.toThrow();
      expect(harness.log.warn).toHaveBeenCalledTimes(1);
      expect(harness.log.warn).toHaveBeenCalledWith(
        `[portable-updater] Could not remove ${path.win32.basename(OLD)}: EBUSY: ${OLD}`
      );
      expect(text(harness, OLD)).toBe('OLDER');
    });
  });

  it('logs a callback that throws instead of letting it escape into the updater', async () => {
    const harness = create();
    harness.notify.mockImplementation(() => {
      throw new Error('no notification service');
    });
    harness.onChange.mockImplementation(() => {
      throw new Error('the tray is gone');
    });
    await expect(ready(harness)).resolves.toMatchObject({ status: 'ready' });
    expect(harness.log.error).toHaveBeenCalledWith('[portable-updater] The onChange callback failed: the tray is gone');
    expect(harness.log.error).toHaveBeenCalledWith('[portable-updater] The notify callback failed: no notification service');
  });

  it('resolves even when the logger itself throws', async () => {
    const toConsole = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const harness = create();
      harness.log.error.mockImplementation(() => {
        throw new Error('disk full');
      });
      // No route: the network is down, and the logger cannot say so.
      await expect(harness.updater.check()).resolves.toMatchObject({ status: 'error' });
      expect(toConsole).toHaveBeenCalledWith(
        '[portable-updater] The logger failed:',
        `[portable-updater] Update check failed: ${OFFLINE}`
      );
    } finally {
      toConsole.mockRestore();
    }
  });
});
