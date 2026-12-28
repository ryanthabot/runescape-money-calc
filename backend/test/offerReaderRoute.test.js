const { useThrowawayDataDir } = require('./setup');
const dataDir = useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const zlib = require('zlib');
const request = require('supertest');

const weirdgloopMock = require('./weirdgloopMock');
const app = require('../src/index');
const engine = require('../src/services/offerReader/engine');

// The decode is spied, not replaced: the refusal tests below must prove the
// route answers before any decode is spent, and the spy (wrapping the real
// decoder) is what makes that provable. A test that reaches the decode
// asserts the spy ran, so a mock that stopped intercepting could not let a
// "never called" assertion pass vacuously.
jest.mock('../src/services/offerReader/image', () => {
  const actual = jest.requireActual('../src/services/offerReader/image');
  return { ...actual, decodePng: jest.fn(actual.decodePng) };
});
const image = require('../src/services/offerReader/image');

// The offer reader warms its OCR worker on the first request and each read
// takes a few hundred milliseconds; give the suite room on a slow CI box.
jest.setTimeout(60000);

const FIXTURES_DIR = path.join(__dirname, 'fixtures', 'offer-reader');

function fixture(name) {
  return fs.readFileSync(path.join(FIXTURES_DIR, name));
}

// A body of exactly one PNG: the signature and an IHDR chunk declaring the
// given dimensions - a header, and nothing else (see offerReader.test.js).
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
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([type, data])) >>> 0, 0);
  return Buffer.concat([signature, length, type, data, crc]);
}

function postImage(buffer, contentType = 'image/png') {
  return request(app)
    .post('/api/trades/offer-reader')
    .set('Content-Type', contentType)
    .send(buffer);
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

// An IHDR chunk: the signature's followers of a PNG that carries exactly the
// headers asked for (plus an optional IDAT and an IEND). interlace is the
// header's interlace method byte.
function ihdrChunk(width, height, interlace = 0) {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data[8] = 8; // bit depth
  data[9] = 6; // colour type: RGBA
  data[12] = interlace;
  return pngChunk('IHDR', data);
}

function pngBody(headers, idat = null) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const parts = [signature, ...headers.map(({ width, height, interlace }) => ihdrChunk(width, height, interlace))];
  if (idat) parts.push(pngChunk('IDAT', idat));
  parts.push(pngChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

// Every file under the data directory, as path+size+sha256 triples - the
// shape the nothing-stored assertion compares between requests: names,
// sizes and contents, so a rewrite that kept a file's size would still be
// caught (the docs call the directory byte-identical, and this is what
// proves it).
function dataDirListing(dir = dataDir, prefix = '') {
  const entries = [];
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix === '' ? item.name : `${prefix}/${item.name}`;
    if (item.isDirectory()) {
      entries.push(...dataDirListing(path.join(dir, item.name), relative));
    } else {
      const bytes = fs.readFileSync(path.join(dir, item.name));
      const digest = crypto.createHash('sha256').update(bytes).digest('hex');
      entries.push(`${relative}:${bytes.length}:${digest}`);
    }
  }
  return entries.sort();
}

const BUY_100 = {
  api_item_id: '1513',
  item_name: 'Magic logs',
  direction: 'buy',
  quantity: 12000,
  price_each: 211
};

beforeAll(async () => {
  // The warm catalogue, the way the app has it once prices have loaded.
  weirdgloopMock.getItemMappingCached.mockReturnValue(weirdgloopMock.FIXTURE_ITEMS);
  // One ordinary read up front, so the database (and any journal files it
  // keeps beside it) exist before the nothing-stored snapshot is taken.
  const warmed = await request(app).get('/api/trades');
  expect(warmed.status).toBe(200);
  await engine.warm();
});

afterAll(async () => {
  await engine.terminate();
});

beforeEach(() => {
  image.decodePng.mockClear();
});

describe('POST /api/trades/offer-reader', () => {
  test('a captured buy offer reads into the fields the page can confirm', async () => {
    const res = await postImage(fixture('offer-buy-100.png'));
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.fields).toEqual(BUY_100);
    expect(res.body.confidence).toBeGreaterThanOrEqual(80);
    expect(res.body.details.total).toBe(12000 * 211);
  });

  test('a crop that is not an offer answers the reason and no fields', async () => {
    const res = await postImage(fixture('not-an-offer.png'));
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(false);
    expect(typeof res.body.reason).toBe('string');
    expect(res.body.reason.length).toBeGreaterThan(0);
    expect(res.body.fields).toBeUndefined();
  });

  test('a non-image content type is 415', async () => {
    const res = await postImage(fixture('offer-buy-100.png'), 'text/plain');
    expect(res.status).toBe(415);
    expect(res.body.error.message).toMatch(/image\/png/);
  });

  test('an image content type that is not PNG is 415', async () => {
    const res = await postImage(fixture('offer-buy-100.png'), 'image/jpeg');
    expect(res.status).toBe(415);
    expect(res.body.error.message).toMatch(/image\/png/);
  });

  test('bytes without a PNG signature are 415', async () => {
    const res = await postImage(Buffer.from('definitely not a png'));
    expect(res.status).toBe(415);
    expect(res.body.error.message).toMatch(/PNG|not/i);
  });

  test('an empty body is 415', async () => {
    const res = await request(app)
      .post('/api/trades/offer-reader')
      .set('Content-Type', 'image/png')
      .send();
    expect(res.status).toBe(415);
    expect(res.body.error.message).toMatch(/PNG bytes/i);
  });

  test('a body above the size cap is 413', async () => {
    const tooBig = Buffer.alloc(8 * 1024 * 1024 + 1, 0x89);
    // Give the oversized payload the PNG magic so it passes any early check
    // and reaches the cap itself.
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(tooBig, 0);
    const res = await postImage(tooBig);
    expect(res.status).toBe(413);
    expect(res.body.error.message.length).toBeGreaterThan(0);
    expect(res.body.error.status).toBe(413);
  });

  test('a body whose header declares huge dimensions is 413 before the decode', async () => {
    // 34 bytes: signature + IHDR declaring 60000 x 60000, no pixel data at
    // all. pngjs would size its decode work (inflate chunk size, filter and
    // bitmapper buffers) straight from that header - a decode of this body
    // could never succeed - so the 413 naming the declared size proves the
    // header was checked and the image refused before any decode work.
    const res = await postImage(ihdrOnlyBody(60000, 60000));
    expect(res.status).toBe(413);
    expect(res.body.error.status).toBe(413);
    expect(res.body.error.message).toMatch(/declares 60000 x 60000 pixels/);
    expect(res.body.error.message).toMatch(/at most 4096 x 4096 pixels/);
  });

  test('a header within the dimension bound is not refused by it', async () => {
    // One past the refusal on the allowed side: 4096 x 4096 passes the
    // gate and reaches the decode, which fails on the truncated body - 415
    // with the decode reason, not the size one. The decode spy is asserted
    // to have run exactly once, so the "never called" assertions of the
    // refusal tests below are proven to bite (a spy that stopped
    // intercepting would make them pass without proving anything).
    const res = await postImage(ihdrOnlyBody(4096, 4096));
    expect(res.status).toBe(415);
    expect(res.body.error.message).toMatch(/could not be decoded/i);
    expect(image.decodePng).toHaveBeenCalledTimes(1);
  });

  test('a body carrying a second IHDR is 413 before the decode', async () => {
    // pngjs keeps parsing IHDR chunks and lets the LAST one size the decode,
    // so the fixed-offset check of the first header alone was bypassable: a
    // 91-byte body - an honest 100 x 100 header, then 12000 x 12000 - walked
    // straight past the gate, decoded to a full-size bitmap (+1.7 GB of
    // buffers) and reached the OCR engine, answering 200. The route must
    // refuse the duplicate header the way it refuses an oversized one, and
    // the decode spy proves it happened before any decode was spent.
    const res = await postImage(pngBody([{ width: 100, height: 100 }, { width: 12000, height: 12000 }]));
    expect(res.status).toBe(413);
    expect(res.body.error.status).toBe(413);
    expect(res.body.error.message).toMatch(/second IHDR/);
    expect(res.body.error.message).toMatch(/declaring 12000 x 12000 pixels/);
    expect(image.decodePng).not.toHaveBeenCalled();
  });

  test('an interlaced body is 415 before the decode', async () => {
    // pngjs inflates an interlaced image with no length bound at all (plain
    // zlib.inflateSync of the whole stream), so the dimension bound cannot
    // cap an interlaced decode: a half-megabyte interlaced body inflates to
    // half a gigabyte and more. The interlace method sits in the IHDR, so
    // the header gate refuses the kind outright - 415, like the other
    // undecodable-PNG answers - before the decode is spent.
    const idat = zlib.deflateSync(Buffer.alloc(16));
    const res = await postImage(pngBody([{ width: 64, height: 64, interlace: 1 }], idat));
    expect(res.status).toBe(415);
    expect(res.body.error.status).toBe(415);
    expect(res.body.error.message).toMatch(/interlaced/i);
    expect(image.decodePng).not.toHaveBeenCalled();
  });

  test('a foreign Origin is refused by the local API guard', async () => {
    const res = await request(app)
      .post('/api/trades/offer-reader')
      .set('Content-Type', 'image/png')
      .set('Origin', 'https://evil.example')
      .send(fixture('offer-buy-100.png'));
    expect(res.status).toBe(403);
    expect(res.body.error.message).toMatch(/cross-site/i);
  });
});

describe('the offer reader stores nothing', () => {
  test('the data directory holds no new file after a read', async () => {
    const before = dataDirListing();
    const read = await postImage(fixture('offer-buy-100.png'));
    expect(read.status).toBe(200);
    const failed = await postImage(fixture('not-an-offer.png'));
    expect(failed.status).toBe(200);
    const after = dataDirListing();
    expect(after).toEqual(before);
  });

  test('a read records no trade', async () => {
    const read = await postImage(fixture('offer-sell-100.png'));
    expect(read.status).toBe(200);
    expect(read.body.ok).toBe(true);
    const list = await request(app).get('/api/trades');
    expect(list.body.count).toBe(0);
  });
});

describe('the read fields flow into the offer ingest without double-counting', () => {
  test('posting the fields records one trade and posting them again records nothing', async () => {
    const read = await postImage(fixture('offer-buy-100.png'));
    expect(read.status).toBe(200);
    expect(read.body.fields).toEqual(BUY_100);

    // The page supplies the instant from the capture: the screen itself
    // shows no time, and the dedupe key hangs off it.
    const placedAt = '2026-12-24T09:30:00Z';
    const first = await request(app)
      .post('/api/trades/ingest')
      .send({ ...read.body.fields, offer_placed_at: placedAt });
    expect(first.status).toBe(201);
    expect(first.body.duplicate).toBe(false);
    expect(first.body.trade.source).toBe('offer_reader');
    expect(first.body.trade.item_name).toBe('Magic logs');
    expect(first.body.trade.quantity).toBe(12000);
    expect(first.body.trade.price_each).toBe(211);

    const again = await request(app)
      .post('/api/trades/ingest')
      .send({ ...read.body.fields, offer_placed_at: placedAt });
    expect(again.status).toBe(200);
    expect(again.body.duplicate).toBe(true);

    const list = await request(app).get('/api/trades');
    expect(list.body.count).toBe(1);
  });
});
