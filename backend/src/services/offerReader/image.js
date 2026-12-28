// Offer reader (Vision Goal 9): image half of the pure parse. The module
// never touches the disk, the clock, the network or Electron: a PNG buffer
// arrives in memory, is checked and decoded in memory, and nothing is kept.
//
// This file holds the buffer checks both readOffer and the route share, so
// the route's 415 answers and the reader's own rejection can never drift
// apart. It is pure: requiring it loads pngjs, but no function here performs
// I/O of any kind.

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// True when the buffer carries the eight PNG magic bytes. A cheap first
// filter; decodePng below is the real read.
function looksLikePng(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= PNG_SIGNATURE.length
    && buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
}

// Decode a PNG buffer to pixels, in memory. Throws when the bytes are not a
// readable PNG - the route maps that to 415 and readOffer to a plain
// { ok: false, reason } answer. pngjs decodes synchronously from the
// buffer it is given; no file, no network.
function decodePng(buffer) {
  const { PNG } = require('pngjs');
  return PNG.sync.read(buffer);
}

module.exports = { looksLikePng, decodePng, PNG_SIGNATURE };
