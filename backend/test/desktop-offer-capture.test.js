// Pure unit tests for the Electron shell's offer-reader capture module
// (desktop/offer-capture.js). They live here only to reuse this Jest setup;
// they touch no database, no Electron and no network: desktopCapturer and
// screen are fakes, and the purity test below stubs the file system, the
// network and Electron itself to throw, so a relapse of the capture path
// into any of them fails loudly instead of passing silently. The wiring in
// desktop/main.js and the bridge in desktop/preload.js are read as source
// and pinned, never executed (except the bridge, which the electron mock
// lets run under plain Node).
const { useThrowawayDataDir } = require('./setup');
const dataDir = useThrowawayDataDir();

const fs = require('fs');
const path = require('path');
const Module = require('module');
const net = require('net');

const { createOfferCapture, largestNativeSize } = require('../../desktop/offer-capture');
const { blockedConnectionsCount } = require('./offlineGuard');

const DESKTOP_DIR = path.join(__dirname, '..', '..', 'desktop');
const MAIN_SOURCE = fs.readFileSync(path.join(DESKTOP_DIR, 'main.js'), 'utf8');
const CAPTURE_SOURCE = fs.readFileSync(path.join(DESKTOP_DIR, 'offer-capture.js'), 'utf8');
const PRELOAD_SOURCE = fs.readFileSync(path.join(DESKTOP_DIR, 'preload.js'), 'utf8');

// The bridge runs for real: with `electron` mocked, requiring
// desktop/preload.js under plain Node exercises the exposeInMainWorld call.
jest.mock(
  'electron',
  () => ({
    contextBridge: { exposeInMainWorld: jest.fn() },
    ipcRenderer: { invoke: jest.fn() }
  }),
  { virtual: true }
);
const electron = require('electron');
require('../../desktop/preload');

const PNG_BYTES = [137, 80, 78, 71, 13, 10, 26, 10];

// --- fakes ---

function display({ id = 1, width = 1920, height = 1080, scaleFactor = 1 } = {}) {
  return { id, size: { width, height }, scaleFactor };
}

// A NativeImage stand-in: the size the capture came back at, and the PNG
// bytes `toPNG` reports. `over` replaces either method (a throwing toPNG, an
// empty getSize).
function fakeThumbnail({ width = 1920, height = 1080, bytes = PNG_BYTES, over = {} } = {}) {
  return {
    getSize: over.getSize || (() => ({ width, height })),
    toPNG: over.toPNG || (() => Uint8Array.from(bytes))
  };
}

function fakeSource({ id = 'screen:0', name = 'Display 1', thumbnail } = {}) {
  return { id, name, thumbnail: thumbnail === undefined ? fakeThumbnail() : thumbnail };
}

// A desktopCapturer that records the options it is called with and answers
// with `sources`, rejects with `rejectsWith`, or throws `throwSync`.
function fakeDesktopCapturer({ sources = [], rejectsWith = null, throwSync = null } = {}) {
  const getSources = jest.fn(() => {
    if (throwSync) throw throwSync;
    if (rejectsWith) return Promise.reject(rejectsWith);
    return Promise.resolve(sources);
  });
  return { desktopCapturer: { getSources }, getSources };
}

function fakeScreen(displays = [display()]) {
  const getAllDisplays = jest.fn(() => displays);
  return { screen: { getAllDisplays }, getAllDisplays };
}

// A capture module over fresh fakes: one screen captured by default, so the
// happy-path tests need no setup of their own.
function harness({ displays, sources, rejectsWith, throwSync } = {}) {
  const capturer = fakeDesktopCapturer({
    sources: sources === undefined ? [fakeSource()] : sources,
    rejectsWith,
    throwSync
  });
  const screenFake = fakeScreen(displays);
  const capture = createOfferCapture({
    desktopCapturer: capturer.desktopCapturer,
    screen: screenFake.screen
  });
  return { capture, getSources: capturer.getSources, getAllDisplays: screenFake.getAllDisplays };
}

// Every failure answers the same shape: a reason in words, never a rejection
// and never a half answer.
async function expectFailure(promise) {
  const result = await promise;
  expect(result.ok).toBe(false);
  expect(typeof result.reason).toBe('string');
  expect(result.reason.length).toBeGreaterThan(0);
  expect(result.screens).toBeUndefined();
  return result;
}

describe('creating the factory', () => {
  it('captures nothing: no source list is read until captureScreens is called', () => {
    const { getSources, getAllDisplays } = harness();
    expect(getSources).not.toHaveBeenCalled();
    expect(getAllDisplays).not.toHaveBeenCalled();
  });

  it('needs no collaborator to be constructed', () => {
    expect(() => createOfferCapture()).not.toThrow();
    expect(() => createOfferCapture({})).not.toThrow();
  });
});

describe('captureScreens: the request', () => {
  it('asks for screens only, once, and forwards no renderer argument', async () => {
    const { capture, getSources } = harness();
    // A stray argument, as a compromised renderer might pass one: the
    // operating system must never see it.
    const result = await capture.captureScreens({ types: ['window'], thumbnailSize: { width: 64, height: 64 } });
    expect(result.ok).toBe(true);
    expect(getSources).toHaveBeenCalledTimes(1);
    const options = getSources.mock.calls[0][0];
    expect(options.types).toEqual(['screen']);
    expect(Object.keys(options).sort()).toEqual(['thumbnailSize', 'types']);
  });

  it('requests the largest display\u2019s native pixel size (DIP size x scaleFactor)', async () => {
    // 2560 x 1440 at 150 % UI scale is 3840 x 2160 native pixels.
    const displays = [display({ width: 1920, height: 1080, scaleFactor: 1 }), display({ id: 2, width: 2560, height: 1440, scaleFactor: 1.5 })];
    const { capture, getSources } = harness({ displays });
    await capture.captureScreens();
    expect(getSources.mock.calls[0][0].thumbnailSize).toEqual({ width: 3840, height: 2160 });
  });
});

describe('largestNativeSize', () => {
  it('takes the max width and height independently, so portrait and landscape both fit', () => {
    const size = largestNativeSize([display({ width: 1920, height: 1080 }), display({ id: 2, width: 1080, height: 1920 })]);
    expect(size).toEqual({ width: 1920, height: 1920 });
  });

  it('reads a missing or unusable scaleFactor as 1 and a missing size as nothing', () => {
    expect(largestNativeSize([display({ width: 1000, height: 500, scaleFactor: 0 })])).toEqual({ width: 1000, height: 500 });
    expect(largestNativeSize([{ size: { width: 800, height: 600 } }])).toEqual({ width: 800, height: 600 });
    expect(largestNativeSize([display({ width: 640, height: 480 }), { id: 9 }])).toEqual({ width: 640, height: 480 });
  });

  it('answers null when no display reports a usable size', () => {
    expect(largestNativeSize([])).toBeNull();
    expect(largestNativeSize()).toBeNull();
    expect(largestNativeSize([{ id: 1 }, { id: 2, size: { width: -4, height: 0 } }])).toBeNull();
  });
});

describe('captureScreens: the answer', () => {
  it('answers one entry per captured screen, with the fake\u2019s PNG bytes and the capture\u2019s own size', async () => {
    const sources = [
      fakeSource({ id: 'screen:0', name: 'Display 1', thumbnail: fakeThumbnail({ width: 1920, height: 1080, bytes: [1, 2, 3] }) }),
      fakeSource({ id: 'screen:1', name: 'Display 2', thumbnail: fakeThumbnail({ width: 3840, height: 2160, bytes: [4, 5, 6] }) })
    ];
    const { capture } = harness({ sources });
    const result = await capture.captureScreens();
    expect(result.ok).toBe(true);
    expect(result.screens).toHaveLength(2);
    expect(result.screens.map((screen) => screen.id)).toEqual(['screen:0', 'screen:1']);
    for (const [index, screen] of result.screens.entries()) {
      expect(Object.keys(screen).sort()).toEqual(['height', 'id', 'name', 'png', 'width']);
      expect(screen.name).toBe(`Display ${index + 1}`);
      expect(screen.png).toBeInstanceOf(Uint8Array);
      expect([...screen.png]).toEqual([index * 3 + 1, index * 3 + 2, index * 3 + 3]);
    }
    expect(result.screens[0].width).toBe(1920);
    expect(result.screens[0].height).toBe(1080);
    expect(result.screens[1].width).toBe(3840);
    expect(result.screens[1].height).toBe(2160);
  });

  it('answers a reason when no source comes back', async () => {
    const { capture } = harness({ sources: [] });
    await expectFailure(capture.captureScreens());
  });

  it('answers a reason when the capturer rejects, and never rejects itself', async () => {
    const { capture } = harness({ rejectsWith: new Error('the capturer is down') });
    const result = await expectFailure(capture.captureScreens());
    expect(result.reason).toContain('the capturer is down');
  });

  it('answers a reason when the capturer throws synchronously', async () => {
    const { capture } = harness({ throwSync: new Error('exploded at once') });
    const result = await expectFailure(capture.captureScreens());
    expect(result.reason).toContain('exploded at once');
  });

  it('answers a reason when a screen\u2019s PNG encoding fails', async () => {
    const sources = [
      fakeSource({ id: 'screen:0', name: 'Good display', thumbnail: fakeThumbnail() }),
      fakeSource({
        id: 'screen:1',
        name: 'Bad display',
        thumbnail: fakeThumbnail({ over: { toPNG: () => { throw new Error('no encoder'); } } })
      })
    ];
    const { capture } = harness({ sources });
    const result = await expectFailure(capture.captureScreens());
    expect(result.reason).toContain('Bad display');
    expect(result.reason).toContain('no encoder');
  });

  it('answers a reason when a capture comes back empty (a secure desktop covers the screen)', async () => {
    const sources = [
      fakeSource({ name: 'Covered display', thumbnail: fakeThumbnail({ over: { getSize: () => ({ width: 0, height: 0 }) } }) })
    ];
    const { capture } = harness({ sources });
    const result = await expectFailure(capture.captureScreens());
    expect(result.reason).toContain('Covered display');
  });

  it('answers a reason when a source carries no thumbnail at all', async () => {
    const { capture } = harness({ sources: [fakeSource({ thumbnail: null })] });
    await expectFailure(capture.captureScreens());
  });

  it('answers a reason when the display list itself fails or is unusable', async () => {
    const throwing = harness();
    throwing.getAllDisplays.mockImplementation(() => { throw new Error('no displays today'); });
    await expectFailure(throwing.capture.captureScreens());
    await expectFailure(harness({ displays: [{ id: 9 }] }).capture.captureScreens());
    await expectFailure(harness({ displays: [] }).capture.captureScreens());
  });

  it('answers a reason, never a throw, when a collaborator is missing or not usable', async () => {
    await expectFailure(createOfferCapture().captureScreens());
    await expectFailure(createOfferCapture({ desktopCapturer: {}, screen: {} }).captureScreens());
    await expectFailure(createOfferCapture({ desktopCapturer: { getSources: () => {} } }).captureScreens());
  });
});

describe('captureScreens purity: no file, no network, no Electron', () => {
  // The capture's one thread must be in-memory only: these stubs make any
  // relapse — reading or writing a file, opening a socket, fetching, loading
  // Electron — fail the test loudly.
  function forbidTheWorld() {
    const restore = [];
    const boom = (what) => () => {
      throw new Error(`capture purity: ${what} was called during captureScreens`);
    };
    for (const fn of [
      'readFile', 'readFileSync', 'createReadStream', 'open', 'openSync',
      'writeFile', 'writeFileSync', 'appendFile', 'appendFileSync',
      'readdir', 'readdirSync', 'stat', 'statSync', 'existsSync', 'unlink'
    ]) {
      if (typeof fs[fn] === 'function') restore.push(() => fs[fn].mockRestore());
      jest.spyOn(fs, fn).mockImplementation(boom(`fs.${fn}`));
    }
    for (const fn of ['connect', 'createConnection']) {
      restore.push(() => net[fn].mockRestore());
      jest.spyOn(net, fn).mockImplementation(boom(`net.${fn}`));
    }
    restore.push(() => net.Socket.prototype.connect.mockRestore());
    jest.spyOn(net.Socket.prototype, 'connect').mockImplementation(boom('socket connect'));
    const originalFetch = globalThis.fetch;
    const throwingFetch = boom('fetch');
    restore.push(() => { globalThis.fetch = originalFetch; });
    globalThis.fetch = throwingFetch;
    const originalLoad = Module._load;
    restore.push(() => { Module._load = originalLoad; });
    Module._load = function forbiddenModuleLoad(request, parent, isMain) {
      if (request === 'electron' || String(request).startsWith('electron/')) {
        throw new Error('capture purity: the offer capture must not load Electron');
      }
      return originalLoad.call(this, request, parent, isMain);
    };
    return () => {
      for (const undo of restore.reverse()) undo();
    };
  }

  it('a capture still succeeds with fs, net, fetch and Electron stubbed to throw', async () => {
    const sources = [
      fakeSource({ id: 'screen:0', name: 'Display 1', thumbnail: fakeThumbnail({ bytes: [9, 8, 7] }) }),
      fakeSource({ id: 'screen:1', name: 'Display 2' })
    ];
    const { capture } = harness({ sources });
    const restore = forbidTheWorld();
    let result;
    try {
      result = await capture.captureScreens();
    } finally {
      restore();
    }
    expect(result.ok).toBe(true);
    expect(result.screens).toHaveLength(2);
    expect([...result.screens[0].png]).toEqual([9, 8, 7]);
    // The suite's own guard saw no outbound attempt either, handled or not.
    expect(blockedConnectionsCount()).toBe(0);
  });

  it('the module imports nothing at all (source scan)', () => {
    expect(CAPTURE_SOURCE.match(/\brequire\s*\(/g)).toBeNull();
    expect(CAPTURE_SOURCE.match(/\bimport\b/g)).toBeNull();
  });

  it('the module schedules nothing and listens to nothing (source scan)', () => {
    expect(CAPTURE_SOURCE.match(/setInterval|setTimeout|addListener|globalShortcut/)).toBeNull();
  });
});

describe('nothing is kept', () => {
  it('the data directory holds no new file after a capture', async () => {
    const listing = () =>
      fs
        .readdirSync(dataDir, { withFileTypes: true })
        .map((entry) => `${entry.name}:${entry.isFile() ? fs.statSync(path.join(dataDir, entry.name)).size : 'dir'}`)
        .sort();
    const before = listing();
    const { capture } = harness();
    const result = await capture.captureScreens();
    expect(result.ok).toBe(true);
    expect(listing()).toEqual(before);
  });
});

describe('the wiring in desktop/main.js (read as source, never executed)', () => {
  it('keeps the window\u2019s security settings and adds only the preload', () => {
    expect(MAIN_SOURCE).toMatch(/contextIsolation:\s*true/);
    expect(MAIN_SOURCE).toMatch(/nodeIntegration:\s*false/);
    expect(MAIN_SOURCE).toMatch(/preload:\s*path\.join\(__dirname,\s*'preload\.js'\)/);
  });

  it('registers exactly one channel, over the module, handing it no renderer argument', () => {
    expect((MAIN_SOURCE.match(/ipcMain\.handle\(/g) || []).length).toBe(1);
    expect(MAIN_SOURCE).toMatch(/createOfferCapture\(\{\s*desktopCapturer,\s*screen\s*\}\)/);
    expect(MAIN_SOURCE).toMatch(/ipcMain\.handle\('offer-reader:capture-screens',\s*\(\)\s*=>\s*offerCapture\.captureScreens\(\)\)/);
  });

  it('never drives the capturer itself, and calls captureScreens only from the handler', () => {
    expect(MAIN_SOURCE).not.toMatch(/desktopCapturer\.getSources/);
    expect((MAIN_SOURCE.match(/captureScreens\(/g) || []).length).toBe(1);
  });

  it('adds no timer, hotkey or input listener for this', () => {
    expect(MAIN_SOURCE.match(/setInterval|globalShortcut|before-input-event/)).toBeNull();
  });
});

describe('the bridge in desktop/preload.js', () => {
  const calls = electron.contextBridge.exposeInMainWorld.mock.calls;

  it('exposes exactly one thing: rsDesktop with only captureOfferScreens', () => {
    expect(calls).toHaveLength(1);
    const [name, api] = calls[0];
    expect(name).toBe('rsDesktop');
    expect(Object.keys(api).sort()).toEqual(['captureOfferScreens']);
  });

  it('captureOfferScreens invokes the capture channel and answers with the main process\u2019s answer as-is', async () => {
    const [, api] = calls[0];
    const answer = {
      ok: true,
      screens: [{ id: 'screen:0', name: 'Display 1', width: 100, height: 80, png: new Uint8Array(PNG_BYTES) }]
    };
    electron.ipcRenderer.invoke.mockResolvedValueOnce(answer);
    await expect(api.captureOfferScreens()).resolves.toBe(answer);
    expect(electron.ipcRenderer.invoke).toHaveBeenCalledTimes(1);
    expect(electron.ipcRenderer.invoke).toHaveBeenCalledWith('offer-reader:capture-screens');
  });

  it('source pins: one expose, one channel, and electron is the only module it requires', () => {
    expect((PRELOAD_SOURCE.match(/exposeInMainWorld/g) || []).length).toBe(1);
    expect(PRELOAD_SOURCE).toMatch(/captureOfferScreens/);
    expect(PRELOAD_SOURCE).toMatch(/invoke\('offer-reader:capture-screens'\)/);
    const requires = [...PRELOAD_SOURCE.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)].map((match) => match[1]);
    expect(requires).toEqual(['electron']);
    expect((PRELOAD_SOURCE.match(/ipcRenderer\.invoke/g) || []).length).toBe(1);
  });
});
