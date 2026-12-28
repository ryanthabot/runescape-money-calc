// The engine's own contract, with tesseract.js mocked: a rejected OCR job or
// a failed engine start answers { ok: false, reason } from readOffer - never
// an uncaught exception out of the process - and the next read starts a
// fresh worker (the engine is usable again). The real tesseract.js handles a
// rejected job by rejecting the job's promise AND, when no errorHandler was
// given, throwing Error(data) inside its own message handler - an uncaught
// exception that exits the process (code 1) before the awaiting catch can
// run, which in the packaged app is Electron's main process. The fake below
// mirrors exactly that contract: it calls the errorHandler the engine passed
// when there is one, and otherwise throws on a future tick the way the
// message handler would - so removing the errorHandler from engine.js makes
// these tests die loudly instead of passing.
//
// The same suite pins the model bundling: the offline guard cannot see the
// worker thread, where a dropped or remote langPath would silently fall back
// to tesseract.js's CDN, and CI has network - so the worker options are what
// the test asserts.

const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const fs = require('fs');
const path = require('path');

const weirdgloopMock = require('./weirdgloopMock');
const { readOffer } = require('../src/services/offerReader');
const engine = require('../src/services/offerReader/engine');
const { PNG } = require('pngjs');

let mockCreateWorker;
jest.mock('tesseract.js', () => ({
  createWorker: (...args) => mockCreateWorker(...args)
}));

// A real, tiny, decodable PNG: it must pass every buffer check (signature,
// declared size, decode) so the read reaches the engine itself.
function pngBuffer() {
  const png = new PNG({ width: 8, height: 8 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = 40;
    png.data[i + 1] = 42;
    png.data[i + 2] = 48;
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

const HEALTHY_WORDS = [
  { text: 'SELL', confidence: 95, bbox: { x0: 20, y0: 16, x1: 106, y1: 44 } },
  { text: 'OFFER', confidence: 95, bbox: { x0: 130, y0: 16, x1: 238, y1: 44 } },
  { text: 'Abyssal whip', confidence: 94, bbox: { x0: 20, y0: 64, x1: 282, y1: 92 } },
  { text: 'Quantity', confidence: 96, bbox: { x0: 21, y0: 112, x1: 208, y1: 140 } },
  { text: '5', confidence: 92, bbox: { x0: 20, y0: 160, x1: 60, y1: 188 } },
  { text: 'Price', confidence: 96, bbox: { x0: 21, y0: 208, x1: 160, y1: 236 } },
  { text: '137,000,000', confidence: 89, bbox: { x0: 20, y0: 256, x1: 279, y1: 286 } }
];

// The fake createWorker. behaviour 'reject job' mirrors the real worker's
// failure contract (see the file comment); behaviour 'read' answers a canned
// sell-offer scan; behaviour 'fail to start' rejects createWorker itself.
function fakeCreateWorker(behaviour) {
  return jest.fn((lang, oem, options) => {
    if (behaviour === 'fail to start') {
      return Promise.reject(new Error('wasm build unavailable'));
    }
    return Promise.resolve({
      setParameters: jest.fn().mockResolvedValue(undefined),
      terminate: jest.fn().mockResolvedValue(undefined),
      recognize: jest.fn(async () => {
        if (behaviour === 'reject job') {
          const failure = 'Error: Error attempting to read image.';
          if (typeof options.errorHandler === 'function') {
            options.errorHandler(failure);
          } else {
            // The crash the review pins: without an errorHandler,
            // tesseract.js throws inside its message handler.
            setImmediate(() => {
              throw Error(failure);
            });
          }
          throw new Error(failure);
        }
        return { data: { blocks: [{ paragraphs: [{ lines: [{ words: HEALTHY_WORDS }] }] }] } };
      })
    });
  });
}

const EXPECTED_FIELDS = {
  api_item_id: '4151',
  item_name: 'Abyssal whip',
  direction: 'sell',
  quantity: 5,
  price_each: 137000000
};

beforeAll(() => {
  weirdgloopMock.getItemMappingCached.mockReturnValue(weirdgloopMock.FIXTURE_ITEMS);
});

beforeEach(async () => {
  // Each test starts the engine cold: terminate() puts down whatever worker
  // a previous test memoized (the engine keeps one worker for the process).
  await engine.terminate();
});

afterAll(async () => {
  await engine.terminate();
});

describe('a rejected or failed OCR job is an answer, not a crash', () => {
  test('a rejected job answers { ok: false, reason } and the next read works', async () => {
    const failing = fakeCreateWorker('reject job');
    mockCreateWorker = failing;
    const image = pngBuffer();

    const first = await readOffer(image);
    expect(first.ok).toBe(false);
    expect(first.reason).toMatch(/could not be scanned/i);
    expect(first.reason).toContain('Error attempting to read image.');
    expect(first.fields).toBeUndefined();
    expect(first.confidence).toBeUndefined();

    // The engine passed an errorHandler for the worker - the option whose
    // absence makes tesseract.js throw inside its message handler and exit
    // the process instead of landing here. The whole options object is
    // pinned, not a fragment of it: a mutant dropping ...workerOptions()
    // from the createWorker call must fail right here, because without it
    // the worker falls back to tesseract.js's CDN for the model and writes
    // a cache file to the working directory - and no runtime test (the
    // offline guard included) can see inside the worker thread where that
    // happens.
    expect(failing).toHaveBeenCalledWith('eng', 1, {
      ...engine.workerOptions(),
      errorHandler: expect.any(Function)
    });

    // The read did not leave the engine unusable: a fresh worker answers
    // the next read with the fields.
    mockCreateWorker = fakeCreateWorker('read');
    const second = await readOffer(image);
    expect(second.ok).toBe(true);
    expect(second.fields).toEqual(EXPECTED_FIELDS);
    expect(mockCreateWorker).toHaveBeenCalledTimes(1);
  });

  test('a failed engine start answers { ok: false, reason } and the next read tries again', async () => {
    mockCreateWorker = fakeCreateWorker('fail to start');
    const image = pngBuffer();

    const first = await readOffer(image);
    expect(first.ok).toBe(false);
    expect(first.reason).toMatch(/could not be scanned/i);
    expect(first.reason).toContain('wasm build unavailable');
    expect(first.fields).toBeUndefined();

    mockCreateWorker = fakeCreateWorker('read');
    const second = await readOffer(image);
    expect(second.ok).toBe(true);
    expect(second.fields).toEqual(EXPECTED_FIELDS);
  });
});

describe('the engine bundles its language model (the offline guard cannot see the worker thread)', () => {
  test('the worker options resolve the model inside this install, never a URL', () => {
    // tesseract.js's worker script uses langPath as given, and falls back to
    // its own CDN when the option is missing; CI has network, and the
    // offline guard's stubs bind this process only - not the worker thread.
    // So the pin is the options themselves: a local path under this
    // install's node_modules, holding the trained data on disk.
    const options = engine.workerOptions();
    const backendNodeModules = path.join(__dirname, '..', 'node_modules') + path.sep;
    expect(options).toEqual({ langPath: expect.any(String), gzip: true, cacheMethod: 'none' });
    expect(path.isAbsolute(options.langPath)).toBe(true);
    expect(options.langPath.startsWith(backendNodeModules)).toBe(true);
    expect(options.langPath).not.toMatch(/^[a-z][a-z0-9+.-]*:\/\//i);
    expect(fs.existsSync(path.join(options.langPath, 'eng.traineddata.gz'))).toBe(true);
  });
});
