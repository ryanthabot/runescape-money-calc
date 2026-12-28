// Offer reader (Vision Goal 9), the parse half: pixels of a captured Grand
// Exchange offer in, the fields POST /api/trades/ingest accepts out - or an
// honest reason. Opt-in by construction: nothing here captures a screen.
// The route below the portfolio's trade log calls this only when the desktop
// half hands it a buffer the player chose to read; the buffer lives in
// memory for the one parse and is dropped - never written to the data
// directory, never sent anywhere. There is no network path in this module:
// the OCR model ships inside the app (services/offerReader/engine.js), and
// the catalogue is read warm, like every other local surface.
//
// Layout: image.js (pure PNG checks) -> engine.js (the one impure piece, the
// OCR worker) -> scan.js (the pure decision core: words to fields or a
// reason). This file wires the three together with the app's existing warm
// catalogue lookup.

const { looksLikePng, decodePng, readPngSize, pngExceedsDimensionLimit, PNG_MAX_DIMENSION } = require('./image');
const { scanOfferWords, normalizeName } = require('./scan');
const weirdgloop = require('../weirdgloop');

// The name -> item map, rebuilt only when the catalogue array itself is
// replaced (a WeakMap keyed on the array), so a read costs no scan of the
// whole catalogue. First item wins on a shared name (the mock catalogue's
// two Nature runes, say): deterministic, and the field carries the winner's
// exact catalogue spelling.
const lookupCache = new WeakMap();

function catalogueLookup(mapping) {
  if (!Array.isArray(mapping)) return () => null;
  let byName = lookupCache.get(mapping);
  if (byName === undefined) {
    byName = new Map();
    for (const item of mapping) {
      if (!item || typeof item.name !== 'string' || item.name.trim() === '') continue;
      const key = normalizeName(item.name);
      if (!byName.has(key)) byName.set(key, item);
    }
    lookupCache.set(mapping, byName);
  }
  return (name) => byName.get(name) || null;
}

// readOffer(imageBuffer) -> { ok: true, fields, confidence, details }
//                       | { ok: false, reason }
//
// fields is exactly what POST /api/trades/ingest accepts for one offer and
// can read off the screen: api_item_id (resolved through the catalogue),
// item_name (the catalogue's exact spelling), direction, quantity and
// price_each. offer_placed_at is not on a Grand Exchange offer screen, so
// the page supplies it from the capture instant when it posts to /ingest.
// The total shown on the panel and any status words are reported in details
// (the ingest takes neither); the total also backs the quantity x price
// cross-check. Confidence is the weakest OCR word behind the fields (0-100).
async function readOffer(imageBuffer) {
  if (!looksLikePng(imageBuffer)) {
    return { ok: false, reason: 'not a PNG image' };
  }
  // The declared size is checked before the decode: pngjs sizes its decode
  // work from the IHDR before reading a pixel (the bound and why are stated
  // in image.js), so an image declaring more than one offer panel can ever
  // need is refused without spending the work. The route answers the same
  // verdict as a 413; readOffer answers it as a reason.
  const declaredSize = readPngSize(imageBuffer);
  if (pngExceedsDimensionLimit(declaredSize)) {
    return {
      ok: false,
      reason: `the image declares ${declaredSize.width} x ${declaredSize.height} pixels - the offer reader reads one offer panel, at most ${PNG_MAX_DIMENSION} x ${PNG_MAX_DIMENSION}`
    };
  }
  try {
    decodePng(imageBuffer);
  } catch {
    return { ok: false, reason: 'the image could not be decoded as a PNG' };
  }

  // The mapping read is warm-or-nothing (getItemMappingCached never
  // fetches): a cold catalogue is its own honest reason, not a failed item.
  const mapping = weirdgloop.getItemMappingCached();

  const engine = require('./engine');
  // A read the OCR worker could not run - a crop its decoder refuses, a
  // worker that failed to start or errored mid-read - is an honest reason,
  // never an exception out of readOffer: the route answers 200 and the next
  // read starts with a fresh worker (engine.js drops the poisoned one).
  let scan;
  try {
    scan = await engine.scanImage(imageBuffer);
  } catch (error) {
    const detail = error && error.message ? error.message : 'unknown error';
    return { ok: false, reason: `the offer could not be scanned (${detail})` };
  }

  return scanOfferWords(scan, {
    lookup: catalogueLookup(mapping),
    catalogueReady: Array.isArray(mapping)
  });
}

module.exports = { readOffer };
