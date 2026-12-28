// Offer reader (Vision Goal 9): the pure decision core. It takes the words
// the OCR engine read off a Grand Exchange offer crop - text, confidence and
// bounding box each - plus a catalogue lookup, and answers either the trade
// fields or a reason. No file, clock, network or Electron access lives here;
// the purity test runs it with all of those stubbed to throw.
//
// The confidence rule (the issue's honesty bar): every field is built from
// OCR words whose confidence must read at or above MIN_WORD_CONFIDENCE, every
// number must pass a strict grouped-digits grammar, the item name must resolve
// in the catalogue through the app's existing warm-cache lookup, and when the
// screen shows a total it must equal quantity x price. Any miss answers
// { ok: false, reason } naming what failed - the reader never guesses a
// number and never fills one in from another source.

// A word the OCR read below this confidence (tesseract's 0-100 scale) is not
// a figure the app is willing to put in front of the player. The fixture
// probes read clean crops at 90+, so 80 leaves honest headroom without
// guessing.
const MIN_WORD_CONFIDENCE = 80;

// The one number grammar a Grand Exchange offer can show: digits, optionally
// grouped in threes by a comma, a full stop (the OCR reads the game's comma
// this way - both spellings mean the same grouped integer) or a space. A
// decimal point is never meaningful on an offer, so a spelling the grammar
// rejects is a failed read, never stripped-down digits.
const GROUPED_NUMBER_RE = /^(\d{1,3})([.,\x20]\d{3})+$/;
const BARE_DIGITS_RE = /^\d+$/;

// Sides: the open offer's heading/tab word. Both present at once means the
// crop does not say which side is active, so the read fails rather than
// guessing.
const SIDE_WORDS = { BUY: 'buy', BUYING: 'buy', SELL: 'sell', SELLING: 'sell' };

// The name lookup's one normalisation: trim, collapse whitespace, fold case.
// The catalogue side is normalised the same way (the app's existing
// trim/lowercase name matching in routes/calculators.js and
// services/wikiHarvest.js), so a screen that reads in caps still resolves.
function normalizeName(text) {
  return String(text).trim().replace(/\s+/g, ' ').toLowerCase();
}

// "12.000" / "12,000" / "12 000" -> 12000; "211" -> 211. Anything else is
// null: the caller fails the read instead of stripping stray characters.
function parseGroupedNumber(text) {
  const value = String(text).trim();
  if (BARE_DIGITS_RE.test(value)) return Number(value);
  if (!GROUPED_NUMBER_RE.test(value)) return null;
  return Number(value.replace(/[.,\x20]/g, ''));
}

function isDigitWord(word) {
  return parseGroupedNumber(word.text) !== null;
}

// Words in reading order (the engine sorts them: top to bottom, then left).
function inReadingOrder(words) {
  return [...words].sort((a, b) => (a.box.y0 - b.box.y0) || (a.box.x0 - b.box.x0));
}

function sameRow(a, b) {
  return a.box.y0 < b.box.y1 && b.box.y0 < a.box.y1;
}

// The value for a label: a number word fully below the label's row (the
// layout both the fixtures and the game's offer panel use - the label sits
// above its input box), or failing that a number word on the same row to its
// right. Nearest wins; ties break leftmost. A candidate below the label must
// also sit close to it - within one and a half label heights of the label's
// bottom - so the reader can never reach past the value row and quietly pick
// up a figure that belongs to another row. Only words that pass the number
// grammar are candidates: a label never claims a word that is not a number.
function valueWordFor(label, words) {
  const labelHeight = label.box.y1 - label.box.y0;
  const belowLimit = label.box.y1 + 1.5 * labelHeight;
  let best = null;
  let bestGap = Infinity;
  for (const word of words) {
    if (!isDigitWord(word) || word === label) continue;
    let gap = null;
    if (word.box.y0 >= label.box.y1 && word.box.y0 <= belowLimit) {
      gap = word.box.y0 - label.box.y1; // below the label, and near it
    } else if (sameRow(label, word) && word.box.x0 >= label.box.x1) {
      gap = (word.box.x0 - label.box.x1) + (label.box.y1 - label.box.y0); // right of it, penalised
    }
    if (gap === null) continue;
    if (gap < bestGap || (gap === bestGap && word.box.x0 < best.box.x0)) {
      best = word;
      bestGap = gap;
    }
  }
  return best;
}

function wordConfidence(word) {
  const confidence = Number(word.confidence);
  return Number.isFinite(confidence) ? confidence : 0;
}

function fail(reason) {
  return { ok: false, reason };
}

// The scan core. scan is { words: [{ text, confidence, box: { x0, y0, x1, y1 } }] };
// deps is { lookup, catalogueReady, confidenceThreshold } where
// lookup(normalizedName) answers { id, name } from the catalogue or null.
function scanOfferWords(scan, deps) {
  const threshold = deps.confidenceThreshold === undefined ? MIN_WORD_CONFIDENCE : deps.confidenceThreshold;
  const words = inReadingOrder((scan && scan.words) || []).map((word) => ({
    ...word,
    text: String(word.text).trim(),
    upper: String(word.text).trim().toUpperCase()
  }));

  // 1. The side. Words read whole, so "BUY OFFER" contributes BUY and OFFER.
  const sides = words.filter((word) => SIDE_WORDS[word.upper] !== undefined);
  if (sides.length === 0) {
    return fail('no offer side word on the screen - this does not look like an open offer');
  }
  const sideValues = new Set(sides.map((word) => SIDE_WORDS[word.upper]));
  if (sideValues.size > 1) {
    return fail('both a buy and a sell side word on the screen - the crop does not say which offer is open');
  }
  // Highest-confidence side word wins; every candidate already agrees.
  const sideWord = sides.reduce((best, word) => (wordConfidence(word) > wordConfidence(best) ? word : best));
  const direction = SIDE_WORDS[sideWord.upper];

  // 2. The Quantity and Price labels. Both missing means the crop is not an
  // offer panel at all (a chat box, an inventory tab). Order of checks is
  // fixed so the same crop always answers the same reason.
  const quantityLabel = words.find((word) => word.upper === 'QUANTITY' || word.upper === 'QTY');
  const priceLabel = words.find((word) => word.upper === 'PRICE');
  if (!quantityLabel) {
    return fail('no quantity row on the screen - this does not look like an open offer');
  }
  if (!priceLabel) {
    return fail('no price row on the screen - this does not look like an open offer');
  }

  // 3. The values under the labels.
  const quantityWord = valueWordFor(quantityLabel, words);
  const priceWord = valueWordFor(priceLabel, words);
  if (!quantityWord) {
    return fail('the quantity did not read cleanly - no number under the quantity label');
  }
  if (!priceWord) {
    return fail('the price did not read cleanly - no number under the price label');
  }
  const quantity = parseGroupedNumber(quantityWord.text);
  const priceEach = parseGroupedNumber(priceWord.text);
  if (quantity === null || quantity <= 0) {
    return fail(`the quantity did not read cleanly ("${quantityWord.text}")`);
  }
  if (priceEach === null || priceEach <= 0) {
    return fail(`the price did not read cleanly ("${priceWord.text}")`);
  }

  // 4. The optional total: read when the screen shows it, and checked
  // against quantity x price - the one cross-check the panel itself offers.
  const totalLabel = words.find((word) => word.upper === 'TOTAL');
  let total = null;
  let totalWord = null;
  if (totalLabel) {
    totalWord = valueWordFor(totalLabel, words);
    if (!totalWord) {
      return fail('the total did not read cleanly - no number under the total label');
    }
    total = parseGroupedNumber(totalWord.text);
    if (total === null || total <= 0) {
      return fail(`the total did not read cleanly ("${totalWord.text}")`);
    }
  }

  // 5. The item name: the words between the side word's row and the quantity
  // label's row. The name band holds the item's name alone (the values sit
  // below their labels, outside the band), so everything read there is name.
  const nameWords = words.filter(
    (word) => word !== sideWord
      && !sameRow(word, sideWord)
      && word.box.y0 >= sideWord.box.y1
      && word.box.y1 <= quantityLabel.box.y0
  );
  if (nameWords.length === 0) {
    return fail('no item name on the screen');
  }
  const nameText = nameWords.map((word) => word.text).join(' ');

  // 6. The confidence floor: the field is only as strong as its weakest
  // word. One answer names the weakest field, never a guessed correction.
  const fields = [
    { field: 'direction', words: [sideWord] },
    { field: 'quantity', words: [quantityWord] },
    { field: 'price_each', words: [priceWord] },
    { field: 'item_name', words: nameWords }
  ];
  if (total !== null) {
    fields.push({ field: 'total', words: [totalWord] });
  }
  let weakest = null;
  for (const entry of fields) {
    const confidence = Math.min(...entry.words.map(wordConfidence));
    if (weakest === null || confidence < weakest.confidence) {
      weakest = { field: entry.field, confidence };
    }
  }
  if (weakest.confidence < threshold) {
    return fail(`${weakest.field} did not read cleanly (confidence ${Math.round(weakest.confidence)} of ${threshold} needed)`);
  }

  // 7. The trade log's own bound: quantity x price must stay exact (the
  // same rule POST /api/trades/ingest applies), so a read that would come
  // out rounded fails here instead of recording an approximation.
  const product = quantity * priceEach;
  if (!Number.isSafeInteger(product)) {
    return fail('quantity x price is too large to record exactly in the trade log');
  }
  if (total !== null && product !== total) {
    return fail(`the numbers on the screen disagree: quantity x price is ${product} but the total reads ${total}`);
  }

  // 8. The catalogue: the app's existing warm-cache resolver, never a fetch
  // and never a fuzzy match. Cold catalogue and unknown item are different
  // honest answers.
  if (!deps.catalogueReady) {
    return fail('the item catalogue is not loaded yet - try again once prices have loaded');
  }
  const known = typeof deps.lookup === 'function' ? deps.lookup(normalizeName(nameText)) : null;
  if (!known) {
    return fail(`the item name "${nameText}" is not in the catalogue`);
  }

  // Everything else the panel showed (status words, a guide price) is
  // reported, never recorded: the ingest endpoint takes none of it.
  const consumed = new Set([sideWord, quantityLabel, priceLabel, quantityWord, priceWord, ...nameWords]);
  if (totalLabel) consumed.add(totalLabel);
  if (totalWord) consumed.add(totalWord);
  const otherWords = words.filter((word) => !consumed.has(word)).map((word) => word.text);

  return {
    ok: true,
    fields: {
      api_item_id: String(known.id),
      item_name: known.name,
      direction,
      quantity,
      price_each: priceEach
    },
    confidence: Math.round(weakest.confidence),
    details: {
      per_field: {
        direction: Math.round(wordConfidence(sideWord)),
        quantity: Math.round(wordConfidence(quantityWord)),
        price_each: Math.round(wordConfidence(priceWord)),
        item_name: Math.round(Math.min(...nameWords.map(wordConfidence))),
        ...(total !== null ? { total: Math.round(wordConfidence(totalWord)) } : {})
      },
      read_text: {
        item_name: nameText,
        quantity: quantityWord.text,
        price_each: priceWord.text,
        ...(total !== null ? { total: totalWord.text } : {})
      },
      total: total,
      cross_check: total !== null ? `quantity x price = ${product}, matching the total the screen shows` : null,
      other_words: otherWords
    }
  };
}

module.exports = {
  MIN_WORD_CONFIDENCE,
  normalizeName,
  parseGroupedNumber,
  scanOfferWords
};
