const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const fs = require('fs');
const path = require('path');
const Module = require('module');
const net = require('net');

const weirdgloopMock = require('./weirdgloopMock');
const { readOffer } = require('../src/services/offerReader');
const engine = require('../src/services/offerReader/engine');
const { scanOfferWords, parseGroupedNumber, normalizeName, MIN_WORD_CONFIDENCE } = require('../src/services/offerReader/scan');
const { blockedConnectionsCount } = require('./offlineGuard');

// The OCR engine warms once per suite and each read takes a few hundred
// milliseconds; give the suite room on a slow CI box.
jest.setTimeout(60000);

const FIXTURES_DIR = path.join(__dirname, 'fixtures', 'offer-reader');

function fixture(name) {
  return fs.readFileSync(path.join(FIXTURES_DIR, name));
}

// The catalogue the tests resolve against is the mock's own FIXTURE_ITEMS,
// warmed through getItemMappingCached in beforeAll: the same entries the
// fixture panels draw (Magic logs, Abyssal whip, Rune sword, Coal).

const OFFER_FIXTURES = [
  {
    file: 'offer-buy-100.png',
    fields: { api_item_id: '1513', item_name: 'Magic logs', direction: 'buy', quantity: 12000, price_each: 211 },
    readText: { item_name: 'MAGIC LOGS', quantity: '12.000', price_each: '211' }
  },
  {
    file: 'offer-sell-100.png',
    fields: { api_item_id: '4151', item_name: 'Abyssal whip', direction: 'sell', quantity: 5, price_each: 137000000 }
  },
  {
    file: 'offer-buy-150.png',
    fields: { api_item_id: '1342', item_name: 'Rune sword', direction: 'buy', quantity: 2500, price_each: 1020 }
  },
  {
    file: 'offer-sell-150.png',
    fields: { api_item_id: '453', item_name: 'Coal', direction: 'sell', quantity: 3, price_each: 1200000 }
  }
];

const NEGATIVE_FIXTURES = ['not-an-offer.png', 'not-a-game.png'];

beforeAll(async () => {
  // The warm catalogue, the way the app has it once prices have loaded: the
  // reader resolves names through it and never starts a fetch.
  weirdgloopMock.getItemMappingCached.mockReturnValue(weirdgloopMock.FIXTURE_ITEMS);
  await engine.warm();
});

afterAll(async () => {
  await engine.terminate();
});

describe('readOffer over the constructed fixtures', () => {
  test.each(OFFER_FIXTURES)('%s reads into the exact trade fields', async ({ file, fields }) => {
    const result = await readOffer(fixture(file));
    expect(result.ok).toBe(true);
    expect(result.fields).toEqual(fields);
    // The confidence rule: every figure came from words at or above the
    // floor, and the offer's confidence is the weakest of them.
    expect(result.confidence).toBeGreaterThanOrEqual(MIN_WORD_CONFIDENCE);
    expect(result.details.per_field.quantity).toBeGreaterThanOrEqual(MIN_WORD_CONFIDENCE);
    expect(result.details.per_field.price_each).toBeGreaterThanOrEqual(MIN_WORD_CONFIDENCE);
    expect(result.details.per_field.item_name).toBeGreaterThanOrEqual(MIN_WORD_CONFIDENCE);
    expect(result.details.per_field.direction).toBeGreaterThanOrEqual(MIN_WORD_CONFIDENCE);
    // The panel's total backed the cross-check, and what the screen showed
    // is reported beside the resolved fields.
    expect(result.details.total).toBe(fields.quantity * fields.price_each);
    expect(result.details.cross_check).toMatch(/quantity x price/);
  });

  test.each(OFFER_FIXTURES)('%s reads deterministically', async ({ file }) => {
    const first = await readOffer(fixture(file));
    const second = await readOffer(fixture(file));
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  test('the 100% buy crop reports the screen text it resolved', async () => {
    const { readText } = OFFER_FIXTURES[0];
    const result = await readOffer(fixture(OFFER_FIXTURES[0].file));
    expect(result.ok).toBe(true);
    expect(result.details.read_text.item_name).toBe(readText.item_name);
    expect(result.details.read_text.quantity).toBe(readText.quantity);
    expect(result.details.read_text.price_each).toBe(readText.price_each);
    // Anything else on the panel (guide price, status words) is reported,
    // never recorded: ingest takes none of it.
    expect(result.details.other_words).toEqual(['OFFER', 'GUIDE', 'PRICE', '210']);
  });

  test.each(NEGATIVE_FIXTURES)('%s answers a reason and no fields', async (file) => {
    const result = await readOffer(fixture(file));
    expect(result.ok).toBe(false);
    expect(typeof result.reason).toBe('string');
    expect(result.reason.length).toBeGreaterThan(0);
    expect(result.fields).toBeUndefined();
    expect(result.confidence).toBeUndefined();
  });

  test('a buffer that is not a PNG is rejected without reading', async () => {
    const result = await readOffer(Buffer.from('this is not an image'));
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/not a PNG/i);
  });
});

describe('readOffer purity: no file, clock, network or Electron access', () => {
  // The engine was warmed in beforeAll, so the model lives in wasm memory
  // inside its worker thread. Everything readOffer itself does afterwards is
  // in-memory: these stubs make any relapse - reading a file, touching the
  // clock, opening a socket, loading Electron - fail the test loudly.
  function forbidTheWorld() {
    const restore = [];
    const boom = (what) => () => {
      throw new Error(`offline purity: ${what} was called during readOffer`);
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
    restore.push(() => { globalThis.fetch = originalFetch; });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = boom('fetch');
    restore.push(() => Date.now.mockRestore());
    jest.spyOn(Date, 'now').mockImplementation(boom('Date.now'));
    restore.push(() => performance.now.mockRestore());
    jest.spyOn(performance, 'now').mockImplementation(boom('performance.now'));
    const originalLoad = Module._load;
    restore.push(() => { Module._load = originalLoad; });
    Module._load = function forbiddenModuleLoad(request, parent, isMain) {
      if (request === 'electron' || String(request).startsWith('electron/')) {
        throw new Error('offline purity: the offer reader must not load Electron');
      }
      return originalLoad.call(this, request, parent, isMain);
    };
    return () => {
      for (const undo of restore.reverse()) undo();
    };
  }

  test('every fixture still reads with fs, net, fetch, the clock and Electron stubbed to throw', async () => {
    // The buffers come off the disk before the stubs go up: the window
    // forbids exactly what readOffer does, not the test's own setup.
    const buffers = [...OFFER_FIXTURES.map(({ file }) => ({ file, buffer: fixture(file) })), ...NEGATIVE_FIXTURES.map((file) => ({ file, buffer: fixture(file) }))];
    const restore = forbidTheWorld();
    const answers = [];
    try {
      for (const { file, buffer } of buffers) {
        answers.push({ file, result: await readOffer(buffer) });
      }
    } finally {
      restore();
    }
    for (const { file, result } of answers.slice(0, OFFER_FIXTURES.length)) {
      expect(`${file}: ${result.ok}`).toBe(`${file}: true`);
    }
    for (const { file, result } of answers.slice(OFFER_FIXTURES.length)) {
      expect(`${file}: ${result.ok}`).toBe(`${file}: false`);
    }
    // The suite's guard saw no outbound attempt either, handled or not.
    expect(blockedConnectionsCount()).toBe(0);
  });

  test('the pure scan core answers without the engine at all', () => {
    // A canned scan - words with boxes and confidences as the engine would
    // hand them over - so the decision logic runs with no OCR anywhere.
    const word = (text, confidence, x0, y0, x1, y1) => ({ text, confidence, box: { x0, y0, x1, y1 } });
    const scan = {
      words: [
        word('SELL', 95, 20, 16, 106, 44),
        word('OFFER', 95, 130, 16, 238, 44),
        word('Abyssal whip', 94, 20, 64, 282, 92),
        word('Quantity', 96, 21, 112, 208, 140),
        word('5', 92, 20, 160, 60, 188),
        word('Price', 96, 21, 208, 160, 236),
        word('137,000,000', 89, 20, 256, 279, 286),
        word('Total', 96, 20, 304, 136, 332),
        word('685,000,000', 90, 20, 352, 279, 382),
        word('Offer complete', 95, 20, 400, 352, 428)
      ]
    };
    const lookup = (name) => (name === 'abyssal whip' ? { id: 4151, name: 'Abyssal whip' } : null);
    const result = scanOfferWords(scan, { lookup, catalogueReady: true });
    expect(result.ok).toBe(true);
    expect(result.fields).toEqual({
      api_item_id: '4151',
      item_name: 'Abyssal whip',
      direction: 'sell',
      quantity: 5,
      price_each: 137000000
    });
    expect(result.details.total).toBe(685000000);
    expect(result.details.other_words).toEqual(['OFFER', 'Offer complete']);
  });
});

describe('scanOfferWords honesty rules (pure, no engine)', () => {
  const word = (text, confidence, x0, y0, x1, y1) => ({ text, confidence, box: { x0, y0, x1, y1 } });
  const lookup = (name) => (name === 'coal' ? { id: 453, name: 'Coal' } : null);

  function offerScan(overrides = {}) {
    const rows = {
      side: word('BUY', 95, 20, 16, 80, 44),
      name: word('Coal', 94, 20, 64, 80, 92),
      quantityLabel: word('Quantity', 96, 21, 112, 150, 140),
      quantity: word('1,234', 93, 20, 160, 120, 188),
      priceLabel: word('Price', 95, 21, 208, 120, 236),
      price: word('137', 92, 20, 256, 80, 284)
    };
    return { words: [...Object.values({ ...rows, ...overrides }).filter(Boolean)] };
  }

  test('a side word that is missing fails as not-an-offer', () => {
    const result = scanOfferWords(offerScan({ side: null }), { lookup, catalogueReady: true });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/no offer side word/);
  });

  test('both side words on one crop refuse to pick a side', () => {
    const result = scanOfferWords(offerScan({ side2: word('SELL', 95, 300, 16, 360, 44) }), { lookup, catalogueReady: true });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/both a buy and a sell/);
  });

  test('a quantity row the grammar cannot read fails instead of reaching for another figure', () => {
    // The unreadable word is no candidate, and the price further down the
    // panel sits beyond a label's reach - so the read fails and names the
    // row, never quietly recording the price as the quantity.
    const result = scanOfferWords(offerScan({ quantity: word('12.0.4', 90, 20, 160, 120, 188) }), { lookup, catalogueReady: true });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/quantity did not read cleanly - no number under the quantity label/);
  });

  test('a word below the confidence floor names its field', () => {
    const result = scanOfferWords(offerScan({ price: word('137', 40, 20, 256, 80, 284) }), { lookup, catalogueReady: true });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/price_each did not read cleanly \(confidence 40/);
  });

  test('a total that disagrees with quantity x price fails the cross-check', () => {
    const result = scanOfferWords(
      offerScan({
        totalLabel: word('Total', 96, 20, 304, 120, 332),
        total: word('456,789', 90, 20, 352, 140, 380)
      }),
      { lookup, catalogueReady: true }
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/numbers on the screen disagree/);
    expect(result.reason).toContain('169058');
  });

  test('a cold catalogue and an unknown item answer differently', () => {
    const cold = scanOfferWords(offerScan(), { lookup, catalogueReady: false });
    expect(cold.ok).toBe(false);
    expect(cold.reason).toMatch(/catalogue is not loaded yet/);

    const unknown = scanOfferWords(offerScan({ name: word('Zephyrium ore', 94, 20, 64, 200, 92) }), { lookup, catalogueReady: true });
    expect(unknown.ok).toBe(false);
    expect(unknown.reason).toMatch(/not in the catalogue/);
    expect(unknown.reason).toContain('Zephyrium ore');
  });

  test('quantity x price beyond the trade log bound fails instead of rounding', () => {
    const result = scanOfferWords(
      offerScan({
        quantity: word('3,037,000,500', 90, 20, 160, 300, 188),
        price: word('3,037,000,500', 90, 20, 256, 300, 284)
      }),
      { lookup, catalogueReady: true }
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/too large to record exactly/);
  });
});

describe('the number grammar and name normalisation', () => {
  test.each([
    ['137', 137],
    ['12.000', 12000],
    ['12,000', 12000],
    ['12 000', 12000],
    ['137.000.000', 137000000],
    ['2.147.483.647', 2147483647]
  ])('parseGroupedNumber(%j) is %i', (text, expected) => {
    expect(parseGroupedNumber(text)).toBe(expected);
  });

  test.each(['12.0.4', '1,23', '1 23', '1.2', '12,000.5', '1e6', '', 'abc', '12,', '.123', '-5'])(
    'parseGroupedNumber(%j) is null',
    (text) => {
      expect(parseGroupedNumber(text)).toBeNull();
    }
  );

  test('normalizeName folds case and whitespace the way the catalogue side does', () => {
    expect(normalizeName('  Abyssal   whip ')).toBe('abyssal whip');
    expect(normalizeName('ABYSSAL WHIP')).toBe('abyssal whip');
  });
});
