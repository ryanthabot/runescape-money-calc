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
const PNG_MAX_DIMENSION = 4096;

// True when the buffer carries the eight PNG magic bytes. A cheap first
// filter; decodePng below is the real read.
function looksLikePng(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= PNG_SIGNATURE.length
    && buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
}

// The size the IHDR chunk declares: { width, height }, or null when the
// bytes do not carry a header chunk (the caller falls through to decodePng,
// which fails the malformed PNG the normal way).
function readPngSize(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return null;
  if (!buffer.subarray(12, 16).equals(IHDR_TYPE)) return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

// True when a declared size is beyond what one offer panel needs - the
// reader and the route share this so the 413 answer and the reader's own
// rejection can never drift apart.
function pngExceedsDimensionLimit(size) {
  return !!size && (size.width > PNG_MAX_DIMENSION || size.height > PNG_MAX_DIMENSION);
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
  readPngSize,
  pngExceedsDimensionLimit,
  PNG_MAX_DIMENSION,
  PNG_SIGNATURE
};
