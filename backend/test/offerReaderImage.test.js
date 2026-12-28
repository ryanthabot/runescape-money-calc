// The pure PNG header gate (services/offerReader/image.js), unit-tested
// directly: the walk over the chunk list that readOffer and the offer-reader
// route share, so their refusals can never drift apart. pngjs honours the
// LAST IHDR chunk (its metadata handler overwrites the dimensions on every
// one) and inflates an interlaced image with no length bound at all, so a
// check of the first header's dimensions alone is bypassable twice over -
// with a duplicated header and with the interlace method. No decode runs
// here: every answer below comes from the header bytes alone.
const zlib = require('zlib');

const { inspectPngHeader, pngExceedsDimensionLimit, PNG_MAX_DIMENSION, readIhdrChunks } = require('../src/services/offerReader/image');

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type, 'latin1'), data])) >>> 0, 0);
  return Buffer.concat([length, Buffer.from(type, 'latin1'), data, crc]);
}

function ihdrChunk(width, height, interlace = 0, dataLength = 13) {
  const data = Buffer.alloc(dataLength);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data[8] = 8; // bit depth
  data[9] = 6; // colour type: RGBA
  data[12] = interlace;
  return pngChunk('IHDR', data);
}

function pngBody(headers, idat = null) {
  const parts = [SIGNATURE, ...headers];
  if (idat) parts.push(pngChunk('IDAT', idat));
  parts.push(pngChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

describe('the IHDR walk', () => {
  test('reads the one header of an ordinary PNG body', () => {
    const headers = readIhdrChunks(pngBody([ihdrChunk(100, 100)]));
    expect(headers).toEqual([{ width: 100, height: 100, interlace: 0 }]);
  });

  test('reads every IHDR a body carries, in order', () => {
    const headers = readIhdrChunks(pngBody([ihdrChunk(100, 100), ihdrChunk(12000, 12000)]));
    expect(headers).toEqual([
      { width: 100, height: 100, interlace: 0 },
      { width: 12000, height: 12000, interlace: 0 }
    ]);
  });

  test('answers null when the first chunk is not an IHDR', () => {
    // pngjs itself fails a body whose first chunk is not the header
    // ("Expected IHDR on beggining") - the gate leaves that verdict to the
    // decode rather than refusing it as a duplicate.
    const body = Buffer.concat([SIGNATURE, pngChunk('gAMA', Buffer.alloc(4)), ihdrChunk(12000, 12000), pngChunk('IEND', Buffer.alloc(0))]);
    expect(readIhdrChunks(body)).toBeNull();
  });

  test('answers null when no well-formed header is found', () => {
    expect(readIhdrChunks(pngBody([]))).toBeNull();
    expect(readIhdrChunks(Buffer.alloc(0))).toBeNull();
    expect(readIhdrChunks(Buffer.from('this is not an image'))).toBeNull();
    expect(readIhdrChunks(null)).toBeNull();
  });

  test('answers null when the header chunk runs past the buffer', () => {
    // A truncated IHDR (declares 13 data bytes, carries fewer): the walk
    // stops, the decode fails the body the normal way.
    const body = Buffer.concat([SIGNATURE, ihdrChunk(100, 100).subarray(0, 16)]);
    expect(readIhdrChunks(body)).toBeNull();
  });
});

describe('inspectPngHeader', () => {
  test('passes a single header within the bound, with its size', () => {
    expect(inspectPngHeader(pngBody([ihdrChunk(1920, 1080)]))).toEqual({ ok: true, width: 1920, height: 1080 });
    // One past the refusal on the allowed side: the bound is inclusive.
    expect(inspectPngHeader(pngBody([ihdrChunk(PNG_MAX_DIMENSION, PNG_MAX_DIMENSION)]))).toEqual({
      ok: true,
      width: PNG_MAX_DIMENSION,
      height: PNG_MAX_DIMENSION
    });
  });

  test('refuses the reviewer-shaped body: an honest header, then a huge one', () => {
    // The bypass probe: 91 bytes, first IHDR 100 x 100 (what the old
    // fixed-offset check read), second IHDR 12000 x 12000 (what pngjs
    // actually decoded - +1.7 GB of buffers, and the route answered 200).
    const verdict = inspectPngHeader(pngBody([ihdrChunk(100, 100), ihdrChunk(12000, 12000)]));
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toMatch(/second IHDR/);
    expect(verdict.reason).toMatch(/declaring 12000 x 12000 pixels/);
    expect(verdict.refusal).toBe('second-ihdr');
  });

  test('refuses a second IHDR even when it declares less than the first', () => {
    // The duplicate is the refusal, not its size: a screenshot carries
    // exactly one header, and whichever header pngjs would honour cannot be
    // known from the first one alone.
    const verdict = inspectPngHeader(pngBody([ihdrChunk(12000, 12000), ihdrChunk(100, 100)]));
    expect(verdict.ok).toBe(false);
    expect(verdict.refusal).toBe('second-ihdr');
    expect(verdict.reason).toMatch(/declaring 100 x 100 pixels/);
  });

  test('refuses a body with three headers', () => {
    const verdict = inspectPngHeader(pngBody([ihdrChunk(100, 100), ihdrChunk(200, 200), ihdrChunk(300, 300)]));
    expect(verdict.ok).toBe(false);
    expect(verdict.refusal).toBe('second-ihdr');
  });

  test('refuses an interlaced header whatever its size', () => {
    // pngjs inflates interlaced data with no length bound, so the dimension
    // bound cannot protect an interlaced decode: refuse the kind.
    const verdict = inspectPngHeader(pngBody([ihdrChunk(64, 64, 1)]));
    expect(verdict.ok).toBe(false);
    expect(verdict.refusal).toBe('interlaced');
    expect(verdict.reason).toMatch(/interlaced/);
    expect(inspectPngHeader(pngBody([ihdrChunk(4096, 4096, 1)])).refusal).toBe('interlaced');
  });

  test('refuses a single header beyond the bound with the standing wording', () => {
    const verdict = inspectPngHeader(pngBody([ihdrChunk(60000, 60000)]));
    expect(verdict.ok).toBe(false);
    expect(verdict.refusal).toBe('declared-size');
    expect(verdict.reason).toMatch(/declares 60000 x 60000 pixels/);
    expect(verdict.reason).toMatch(new RegExp(`at most ${PNG_MAX_DIMENSION} x ${PNG_MAX_DIMENSION} pixels`));
  });

  test('answers null where the decode owns the verdict', () => {
    // An interlace byte that is neither 0 nor 1 is not interlacing, it is a
    // malformed header: the decode fails it ("Unsupported interlace
    // method") and the gate leaves that answer to the decode.
    expect(inspectPngHeader(pngBody([ihdrChunk(64, 64, 2)]))).toBeNull();
    // No header at all.
    expect(inspectPngHeader(pngBody([]))).toBeNull();
    // First chunk not an IHDR.
    expect(inspectPngHeader(Buffer.concat([SIGNATURE, pngChunk('gAMA', Buffer.alloc(4)), ihdrChunk(64, 64), pngChunk('IEND', Buffer.alloc(0))]))).toBeNull();
  });
});

describe('pngExceedsDimensionLimit (the bound both sides of one past it)', () => {
  test('the bound itself passes, one past it fails', () => {
    expect(pngExceedsDimensionLimit({ width: PNG_MAX_DIMENSION, height: PNG_MAX_DIMENSION })).toBe(false);
    expect(pngExceedsDimensionLimit({ width: PNG_MAX_DIMENSION + 1, height: 1 })).toBe(true);
    expect(pngExceedsDimensionLimit({ width: 1, height: PNG_MAX_DIMENSION + 1 })).toBe(true);
    expect(pngExceedsDimensionLimit(null)).toBe(false);
  });
});
