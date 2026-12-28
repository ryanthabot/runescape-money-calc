const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const fs = require('fs');
const path = require('path');
const Module = require('module');
const net = require('net');
const zlib = require('zlib');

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

// A body of exactly one PNG: the signature and an IHDR chunk declaring the
// given dimensions - a header, and nothing else. Decoding it would fail (no
// pixel data follows), so any answer that comes from the declared size alone
// proves the size was checked before the decode.
function ihdrOnlyBody(width, height) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const type = Buffer.from('IHDR', 'latin1');
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data[8] = 8; // bit depth
  data[9] = 6; // colour type: RGBA
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(require('zlib').crc32(Buffer.concat([type, data])) >>> 0, 0);
  return Buffer.concat([signature, length, type, data, crc]);
}

// One PNG chunk with a valid CRC (pngjs checks them - a body whose chunks
// pngjs itself would reject cannot prove which side refused it).
function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type, 'latin1'), data])) >>> 0, 0);
  return Buffer.concat([length, Buffer.from(type, 'latin1'), data, crc]);
}

// An IHDR header description: { width, height, interlace? }.
function ihdrHeader(width, height, interlace = 0) {
  return { width, height, interlace };
}

// The signature, each header as its own chunk, an optional IDAT, and an
// IEND - the smallest body carrying the headers asked for.
function pngBody(headers, idat = null) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const parts = [signature];
  for (const { width, height, interlace } of headers) {
    const data = Buffer.alloc(13);
    data.writeUInt32BE(width, 0);
    data.writeUInt32BE(height, 4);
    data[8] = 8; // bit depth
    data[9] = 6; // colour type: RGBA
    data[12] = interlace;
    parts.push(pngChunk('IHDR', data));
  }
  if (idat) parts.push(pngChunk('IDAT', idat));
  parts.push(pngChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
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
    // The spec's hard shape at 150%: the OCR reads the total below the
    // confidence floor, and the quantity x price agreement carries it.
    file: 'offer-buy-150.png',
    fields: { api_item_id: '1342', item_name: 'Rune sword', direction: 'buy', quantity: 12500, price_each: 1020 }
  },
  {
    // The spec's other hard shape at 150%: the ten-digit total arrives as
    // two adjacent fragments, which the reader joins and verifies.
    file: 'offer-sell-150.png',
    fields: { api_item_id: '4151', item_name: 'Abyssal whip', direction: 'sell', quantity: 2, price_each: 2147483647 }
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

  test('the 150% buy crop carries its total by the quantity x price agreement, not by its confidence', async () => {
    // The spec's shape: this total reads below MIN_WORD_CONFIDENCE - the
    // fixture test above would fail with 'total did not read cleanly' if
    // the arithmetic verification were removed - and it is never recorded:
    // its confidence is reported, the offer's own confidence stays the
    // weakest of the recorded fields.
    const result = await readOffer(fixture('offer-buy-150.png'));
    expect(result.ok).toBe(true);
    expect(result.fields.quantity).toBe(12500);
    expect(result.fields.price_each).toBe(1020);
    expect(result.details.total).toBe(12500 * 1020);
    expect(result.details.per_field.total).toBeLessThan(MIN_WORD_CONFIDENCE);
    expect(result.confidence).toBeGreaterThanOrEqual(MIN_WORD_CONFIDENCE);
  });

  test('the 150% sell crop joins the fragments its ten-digit total arrives as', async () => {
    // The spec's other shape: the total reads as two adjacent words, neither
    // alone the total. The joined reading is what the cross-check verifies.
    const result = await readOffer(fixture('offer-sell-150.png'));
    expect(result.ok).toBe(true);
    expect(result.fields.quantity).toBe(2);
    expect(result.fields.price_each).toBe(2147483647);
    expect(result.details.total).toBe(2 * 2147483647);
    expect(parseGroupedNumber(result.details.read_text.total)).toBe(2 * 2147483647);
    expect(result.details.cross_check).toMatch(/quantity x price/);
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

  test('a header declaring more than one offer panel is refused before the decode', async () => {
    // The body is signature + IHDR only: a decode of it could never
    // succeed, so the reason naming the declared size proves the size was
    // checked first - pngjs would otherwise size its decode work straight
    // from this header.
    const result = await readOffer(ihdrOnlyBody(60000, 60000));
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/declares 60000 x 60000 pixels/);
    expect(result.reason).toMatch(/at most 4096 x 4096/);
    expect(result.fields).toBeUndefined();
  });

  test('a header within the bound is not refused by it', async () => {
    // 4096 x 4096 is allowed: the dimension gate lets it through to the
    // decode, which fails on the truncated body - the plain decode reason,
    // not the size one.
    const result = await readOffer(ihdrOnlyBody(4096, 4096));
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('the image could not be decoded as a PNG');
  });

  test('a second IHDR header chunk is refused before the decode', async () => {
    // pngjs keeps parsing IHDR chunks and lets the last one size the decode,
    // so a tiny honest header followed by a huge one walked straight past
    // the old fixed-offset check: this 91-byte body decoded to a full
    // 12000 x 12000 bitmap (+1.7 GB of buffers) and reached the OCR engine.
    const body = pngBody([ihdrHeader(100, 100), ihdrHeader(12000, 12000)]);
    const result = await readOffer(body);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/second IHDR/);
    expect(result.reason).toMatch(/declaring 12000 x 12000 pixels/);
    expect(result.fields).toBeUndefined();
  });

  test('an interlaced image is refused before the decode', async () => {
    // pngjs inflates an interlaced body with no length bound at all, so the
    // dimension bound cannot protect it: refuse the kind on the header,
    // before the decode is spent.
    const body = pngBody([ihdrHeader(64, 64, 1)], zlib.deflateSync(Buffer.alloc(16)));
    const result = await readOffer(body);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/interlaced/);
    expect(result.fields).toBeUndefined();
  });
});

describe('readOffer purity: the main thread touches no file, clock, network or Electron', () => {
  // The engine was warmed in beforeAll, so the model lives in wasm memory
  // inside its worker thread, where these stubs cannot see (and where the
  // recognition itself calls performance.now()). Everything readOffer's own
  // thread does afterwards is in-memory: these stubs make any relapse on it -
  // reading a file, touching the clock, opening a socket, loading Electron -
  // fail the test loudly.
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

  test('a total the OCR read below the floor is carried by the exact quantity x price agreement', () => {
    // The spec's shape: the total word reads 78 - the old rule failed the
    // whole read on it. The total is never recorded, and the arithmetic
    // (12,500 x 1,020 = 12,750,000, exactly what the strict-grammar parse
    // says) is what verifies the digits, so the read stands and the weak
    // confidence is reported honestly.
    const result = scanOfferWords(
      offerScan({
        quantity: word('12,500', 95, 20, 160, 160, 188),
        price: word('1,020', 96, 20, 256, 130, 284),
        totalLabel: word('Total', 96, 20, 304, 120, 332),
        total: word('12,750,000', 78, 20, 352, 220, 380)
      }),
      { lookup, catalogueReady: true }
    );
    expect(result.ok).toBe(true);
    expect(result.fields.quantity).toBe(12500);
    expect(result.fields.price_each).toBe(1020);
    expect(result.details.total).toBe(12750000);
    expect(result.details.per_field.total).toBe(78);
    expect(result.confidence).toBeGreaterThanOrEqual(80);
  });

  test('a weak total that does not match the product still fails the cross-check', () => {
    // One digit off: 12,750,001 never equals quantity x price, so the
    // arithmetic cannot carry it and the disagreement is the answer.
    const result = scanOfferWords(
      offerScan({
        quantity: word('12,500', 95, 20, 160, 160, 188),
        price: word('1,020', 96, 20, 256, 130, 284),
        totalLabel: word('Total', 96, 20, 304, 120, 332),
        total: word('12,750,001', 70, 20, 352, 220, 380)
      }),
      { lookup, catalogueReady: true }
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/numbers on the screen disagree/);
    expect(result.reason).toContain('12750000');
  });

  test('a ten-digit total read as adjacent fragments is joined and verified', () => {
    // The spec's other shape: the OCR split 4,294,967,294 into "4.294" and
    // ".967.294". Neither alone is the total; the join parses to exactly
    // 2 x 2,147,483,647, which is what carries it (both fragments read at
    // confidence 0 - the arithmetic is the verification, and the weak
    // confidence is reported).
    const result = scanOfferWords(
      offerScan({
        quantity: word('2', 92, 20, 160, 60, 188),
        price: word('2,147,483,647', 89, 20, 256, 320, 284),
        totalLabel: word('Total', 96, 20, 304, 120, 332),
        total: word('4.294', 0, 20, 352, 110, 380),
        totalFragment: word('.967.294', 0, 130, 352, 320, 380)
      }),
      { lookup, catalogueReady: true }
    );
    expect(result.ok).toBe(true);
    expect(result.fields.quantity).toBe(2);
    expect(result.fields.price_each).toBe(2147483647);
    expect(result.details.total).toBe(4294967294);
    expect(result.details.read_text.total).toBe('4.294.967.294');
    expect(result.details.per_field.total).toBe(0);
    // Both fragments are consumed by the reading - neither leaks into
    // other_words as an unexplained figure.
    expect(result.details.other_words).toEqual([]);
  });

  test('fragments that join to a number the product does not reproduce fail the cross-check', () => {
    // The join is a candidate, not a licence: "4.294" parses alone, the
    // fragments join to 4,294,967,294, and neither equals 169,058 - the
    // first parse is named in the disagreement.
    const result = scanOfferWords(
      offerScan({
        totalLabel: word('Total', 96, 20, 304, 120, 332),
        total: word('4.294', 90, 20, 352, 110, 380),
        totalFragment: word('.967.294', 90, 130, 352, 320, 380)
      }),
      { lookup, catalogueReady: true }
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/numbers on the screen disagree/);
    expect(result.reason).toContain('4294');
  });

  test('a fragment beyond one row gap is never joined into the total', () => {
    // A number sitting far to the right of the total's own word (another
    // column's figure) stays out of the join: the anchor alone parses, and
    // the far word is reported, not consumed.
    const result = scanOfferWords(
      offerScan({
        quantity: word('12,500', 95, 20, 160, 160, 188),
        price: word('1,020', 96, 20, 256, 130, 284),
        totalLabel: word('Total', 96, 20, 304, 120, 332),
        total: word('12,750,000', 78, 20, 352, 220, 380),
        stray: word('1,024', 95, 400, 352, 460, 380)
      }),
      { lookup, catalogueReady: true }
    );
    expect(result.ok).toBe(true);
    expect(result.details.total).toBe(12750000);
    expect(result.details.other_words).toEqual(['1,024']);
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
