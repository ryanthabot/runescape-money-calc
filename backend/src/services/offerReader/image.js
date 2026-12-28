// Offer reader (Vision Goal 9): image half of the pure parse. The module
// never touches the disk, the clock, the network or Electron: a PNG buffer
// arrives in memory, is checked and decoded in memory, and nothing is kept.
//
// This file holds the buffer checks both readOffer and the route share, so
// the route's 415 answers and the reader's own rejection can never drift
// apart. It is pure: requiring it loads pngjs, but no function here performs
// I/O of any kind.

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IHDR_TYPE = Buffer.from('IHDR', 'latin1');

// The declared-dimension bound, checked straight from the IHDR before any
// decode. pngjs sizes its decode work from the header - inflateSync gets a
// chunk size of rowSize x height and the filter and bitmapper step allocate
// per declared pixel - all BEFORE reading a pixel, so a tiny body with a
// rewritten header can otherwise drive a gigabyte allocation and minutes of
// CPU (a 34 KB body with its header rewritten to 60000 x 60000 reached
// 14.4 GB). The use is a single offer-slot screenshot: the game's largest UI
// scale on a 4K monitor is 3840 x 2160 for the whole screen, and one offer
// panel is a fraction of that, so 4096 on a side is generous headroom above
// any real crop - and it caps the decode allocation at 4096 x 4096 x 4 =
// 64 MB, so a lying header cannot request more.
//
// The bound alone is not enough, which is why the gate below walks the whole
// chunk list instead of reading the first header's dimensions:
// - pngjs keeps parsing IHDR chunks and its metadata handler overwrites the
//   width and height on every one, so the LAST header sizes the decode. A
//   91-byte body with an honest 100 x 100 first header and a 12000 x 12000
//   second one walked straight past a fixed-offset check and decoded to a
//   full-size bitmap (+1.7 GB of buffers), reaching the OCR engine.
// - pngjs inflates an interlaced image with plain zlib.inflateSync of the
//   whole stream - no maxLength at all - so no dimension bound caps an
//   interlaced decode (half a megabyte of interlaced body inflates to half
//   a gigabyte and more). The interlace method byte is therefore a refusal
//   of its own.
const PNG_MAX_DIMENSION = 4096;

// True when the buffer carries the eight PNG magic bytes. A cheap first
// filter; decodePng below is the real read.
function looksLikePng(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= PNG_SIGNATURE.length
    && buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
}

// Walk the chunk list of a PNG buffer and return every IHDR header it
// carries, in order: { width, height, interlace }. Answers null when the
// bytes do not begin with a well-formed IHDR chunk (the caller falls through
// to decodePng, which fails the malformed PNG the normal way) or when the
// first chunk is not an IHDR (pngjs fails that with "Expected IHDR on
// beggining" at the decode, and the gate leaves that verdict there).
//
// The walk is structural only: it reads no CRC and validates nothing but the
// chunk framing, stopping at the first chunk that would run past the buffer.
// A body whose chunks pngjs itself would reject cannot prove which side
// refused it, so anything ambiguous is left to the decode.
function readIhdrChunks(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < PNG_SIGNATURE.length + 12) return null;
  let offset = PNG_SIGNATURE.length;
  let first = true;
  const headers = [];
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length; // may run past the buffer
    if (dataEnd + 4 > buffer.length) break; // truncated chunk: stop walking
    if (first && !type.equals(IHDR_TYPE)) return null;
    first = false;
    if (type.equals(IHDR_TYPE) && dataEnd - dataStart >= 13) {
      headers.push({
        width: buffer.readUInt32BE(dataStart),
        height: buffer.readUInt32BE(dataStart + 4),
        interlace: buffer[dataStart + 12]
      });
    }
    offset = dataEnd + 4;
  }
  if (headers.length === 0) return null;
  return headers;
}

// True when a declared size is beyond what one offer panel needs.
function pngExceedsDimensionLimit(size) {
  return !!size && (size.width > PNG_MAX_DIMENSION || size.height > PNG_MAX_DIMENSION);
}

// The header verdict both readOffer and the route share, so their refusals
// can never drift apart:
//   { ok: true, width, height }   - one header, within every bound;
//   { ok: false, refusal, reason } - refused before any decode is spent;
//   null                          - no well-formed first IHDR; the decode
//                                   fails the body the normal way.
// refusal is machine-readable ('second-ihdr' | 'interlaced' | 'declared-size')
// so the route can pick its status code without parsing the reason.
function inspectPngHeader(buffer) {
  const headers = readIhdrChunks(buffer);
  if (headers === null) return null;
  const [first, second] = headers;
  // Whatever pngjs would honour, a screenshot carries exactly one header -
  // and the duplicate is how the fixed-offset check was bypassed.
  if (second !== undefined) {
    return {
      ok: false,
      refusal: 'second-ihdr',
      reason: `the image carries a second IHDR header chunk (declaring ${second.width} x ${second.height} pixels) - a PNG carries exactly one`
    };
  }
  // An interlace byte that is neither 0 nor 1 is a malformed header, not
  // interlacing: the decode fails it ("Unsupported interlace method") and
  // the gate leaves that verdict there.
  if (first.interlace !== 0 && first.interlace !== 1) return null;
  // An interlaced decode has no length bound at all, so it is refused on the
  // header whatever its declared size.
  if (first.interlace === 1) {
    return {
      ok: false,
      refusal: 'interlaced',
      reason: 'the image is interlaced - the offer reader reads plain, non-interlaced screenshots'
    };
  }
  if (pngExceedsDimensionLimit(first)) {
    return {
      ok: false,
      refusal: 'declared-size',
      reason: `the image declares ${first.width} x ${first.height} pixels - the offer reader reads one offer panel, at most ${PNG_MAX_DIMENSION} x ${PNG_MAX_DIMENSION} pixels`
    };
  }
  return { ok: true, width: first.width, height: first.height };
}

// Decode a PNG buffer to pixels, in memory. Throws when the bytes are not a
// readable PNG - the route maps that to 415 and readOffer to a plain
// { ok: false, reason } answer. pngjs decodes synchronously from the
// buffer it is given; no file, no network.
function decodePng(buffer) {
  const { PNG } = require('pngjs');
  return PNG.sync.read(buffer);
}

module.exports = {
  looksLikePng,
  decodePng,
  readIhdrChunks,
  inspectPngHeader,
  pngExceedsDimensionLimit,
  PNG_MAX_DIMENSION,
  PNG_SIGNATURE
};
