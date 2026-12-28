// Offer reader (Vision Goal 9): the pure decision core. It takes the words
// the OCR engine read off a Grand Exchange offer crop - text, confidence and
// bounding box each - plus a catalogue lookup, and answers either the trade
// fields or a reason. No file, clock, network or Electron access lives here;
// the purity test runs it with all of those stubbed to throw.
//
// The confidence rule (the issue's honesty bar): every recorded field is
// built from OCR words whose confidence must read at or above
// MIN_WORD_CONFIDENCE, every number must pass a strict grouped-digits
// grammar, the item name must resolve in the catalogue through the app's
// existing warm-cache lookup, and when the screen shows a total it must
// equal quantity x price - the arithmetic is what verifies the total, so a
// total the OCR read weakly or split into adjacent fragments can still
// carry its read, while one that disagrees fails it. Any miss answers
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

// A fragment of a number the OCR split into several words: digits and the
// group separators only. The grammar below still decides what parses.
const NUMBER_FRAGMENT_RE = /^[\d.,\x20]+$/;

// Candidate readings of the total, best first. The first is the best single
// number word under the label (the normal case). A long total - a ten-digit
// figure at the 150% UI scale, say - can arrive as several adjacent words
// instead, so the remaining candidate joins the anchor word with the digit
// fragments beside it on its row (within one anchor height, left or right,
// at most four words in all, in reading order). Each reading is
// { text, words, confidence }: the text is what the grammar parses, words
// are the OCR words behind it, confidence the weakest of them. Which
// reading is the total is decided by the cross-check against quantity x
// price, not by the OCR (see scanOfferWords step 4).
function totalReadingsFor(label, words) {
  const anchor = valueWordFor(label, words);
  if (!anchor) return [];
  const readings = [{ text: anchor.text, words: [anchor], confidence: wordConfidence(anchor) }];
  const reach = anchor.box.y1 - anchor.box.y0;
  const fragments = words
    .filter((word) => word !== anchor
      && word !== label
      && sameRow(anchor, word)
      && NUMBER_FRAGMENT_RE.test(word.text)
      && (word.box.x0 >= anchor.box.x1
        ? word.box.x0 - anchor.box.x1
        : anchor.box.x0 - word.box.x1) <= reach)
    .sort((a, b) => (a.box.x0 - b.box.x0) || (a.box.x1 - b.box.x1));
  if (fragments.length === 0) return readings;
  const joined = [anchor, ...fragments.slice(0, 3)]
    .sort((a, b) => (a.box.x0 - b.box.x0) || (a.box.x1 - b.box.x1));
  readings.push({
    text: joined.map((word) => word.text).join(''),
    words: joined,
    confidence: Math.min(...joined.map(wordConfidence))
  });
  return readings;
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

  // 3b. The trade log's own bound, before any total is read: quantity x
  // price must stay exact (the same rule POST /api/trades/ingest applies),
  // so a read that would come out rounded fails here instead of recording
  // an approximation - and it is the product the total's reading below is
  // checked against.
  const product = quantity * priceEach;
  if (!Number.isSafeInteger(product)) {
    return fail('quantity x price is too large to record exactly in the trade log');
  }

  // 4. The optional total: read when the screen shows it, and checked
  // against quantity x price - the one cross-check the panel itself offers.
  // A screen's own total can arrive weakly read (a low OCR confidence) or
  // split into several adjacent words (a ten-digit figure), so the readings
  // (totalReadingsFor) are matched against the product: the reading that
  // quantity x price reproduces exactly is the total, however weakly the
  // OCR read it - the arithmetic, not the confidence, is what verifies it,
  // and the total is never recorded (ingest takes none of it). A reading
  // that parses but does not reproduce the product fails the cross-check
  // in step 7; one that cannot parse at all fails here.
  const totalLabel = words.find((word) => word.upper === 'TOTAL');
  let total = null;
  let totalReading = null;
  if (totalLabel) {
    const candidates = totalReadingsFor(totalLabel, words);
    if (candidates.length === 0) {
      return fail('the total did not read cleanly - no number under the total label');
    }
    const parsed = candidates
      .map((reading) => ({ ...reading, value: parseGroupedNumber(reading.text) }))
      .filter((reading) => reading.value !== null && reading.value > 0);
    if (parsed.length === 0) {
      return fail(`the total did not read cleanly ("${candidates[0].text}")`);
    }
    totalReading = parsed.find((reading) => reading.value === product) || parsed[0];
    total = totalReading.value;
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

  // 6. The confidence floor over the recorded fields: the field is only as
  // strong as its weakest word. One answer names the weakest field, never a
  // guessed correction. (The total is deliberately not among them: it is
  // never recorded, and step 4 verified it against quantity x price
  // exactly - its OCR confidence is reported beside the fields, not gating.)
  const fields = [
    { field: 'direction', words: [sideWord] },
    { field: 'quantity', words: [quantityWord] },
    { field: 'price_each', words: [priceWord] },
    { field: 'item_name', words: nameWords }
  ];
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

  // 7. The cross-check: a parsed total that does not reproduce the product
  // is a screen the reader cannot trust (a misread digit, another row's
  // figure) - the disagreement, not a guess, is the answer.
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
  if (totalReading) {
    for (const word of totalReading.words) consumed.add(word);
  }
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
        // The total's own OCR confidence - the weakest word behind its
        // reading - is reported, never gating (step 4 verified it against
        // quantity x price exactly).
        ...(total !== null ? { total: Math.round(totalReading.confidence) } : {})
      },
      read_text: {
        item_name: nameText,
        quantity: quantityWord.text,
        price_each: priceWord.text,
        // What the screen showed: for a ten-digit total read as adjacent
        // fragments, the joined reading - what the cross-check verified.
        ...(total !== null ? { total: totalReading.text } : {})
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
