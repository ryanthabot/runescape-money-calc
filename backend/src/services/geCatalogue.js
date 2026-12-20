// Polite client for Jagex's documented Grand Exchange catalogue — the GE
// Database's category taxonomy over ~40k tradeable items. This is the
// membership substrate of the curated price tables (Goal 5, part 1):
// Docs: https://runescape.wiki/w/Application_programming_interface#Catalogue
//
//   category.json?category=X  — the category's per-letter item counts;
//   items.json?category=X&alpha=Y&page=Z — 12-item pages per (category,
//   letter), pages starting at 1 ('#' for digit-named items).
//
// Both live on secure.runescape.com (the old services.runescape.com host
// redirects there; the bare catalogue.json list path answers 404, so the
// category ids ship as constants in ../data/geCatalogueCategories.js).
//
// Verified live 2026-12-20 (shapes pinned by test/fixtures/ge-catalogue-items.json):
// - items.json answers {total, items[]} where `total` is the WHOLE
//   CATEGORY's item count — not the letter slice's — and a page past the
//   letter's end answers {"items":[]} with HTTP 200;
// - each item carries the numeric game id (the app's api_item_id), name and
//   a members flag that arrives as the STRING "true"/"false";
// - per-item `type` echoes "Miscellaneous" for categories 42-50, so it is
//   never read: the walk's category identity is its own loop variable.
//
// The walk is a harvest (~3.4k page requests for the full catalogue): it
// reads category.json's documented per-letter counts and fetches only
// non-empty letters' pages, one politeGet at a time through the shared
// upstream budget. Every response is parsed strictly — a malformed-but-200
// body rejects (UnreadableCatalogueResponse) instead of reading as empty,
// which would sweep the store away (the #252/#238 discipline). That includes
// the documented letter inventory: category.json must carry each of '#' and
// a-z exactly once, zero-count entries included, because an omitted letter
// reads as empty and its items would silently never be fetched.

const { politeGet } = require('./upstreamPolite');
const geCatalogueCategories = require('../data/geCatalogueCategories');

const BASE_URL = 'https://secure.runescape.com/m=itemdb_rs/api/catalogue';
const PAGE_SIZE = 12; // the documented fixed page size; live pages may be shorter
// The documented letter inventory: '#' for digit-named items plus a-z. The
// honest category.json answers every one of them as an entry, zero-count ones
// included (verified live 2026-12-20, category 48: all 27 present, 21 at 0).
const DOCUMENTED_LETTERS = ['#', ...'abcdefghijklmnopqrstuvwxyz'.split('')];
// Absolute bound on one letter's page requests: the honest catalogue never
// comes near it (the largest letter slice is a few hundred pages), so it
// only engages when the documented counts and totals both lie.
const MAX_PAGES_PER_LETTER = 500;

// A 200 response whose body does not carry the documented shape is
// UNREADABLE, not empty: reading it as zero items would make the harvest
// sweep the whole store. It must reject into the caller's error path
// instead. Not retried — the same request would answer the same shape.
class UnreadableCatalogueResponse extends Error {
  constructor(message) {
    super(message);
    this.name = 'UnreadableCatalogueResponse';
  }
}

// Short readable preview of an unreadable body for the error message (same
// shape as wikiBucket's describeBody).
function describeBody(data) {
  let text;
  try {
    text = typeof data === 'string' ? data : JSON.stringify(data);
  } catch {
    text = null;
  }
  return text == null ? String(data) : String(text).slice(0, 200);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function buildCategoryUrl(categoryId) {
  return `${BASE_URL}/category.json?category=${categoryId}`;
}

function buildItemsUrl(categoryId, alpha, page) {
  // '#' (digit-named items) must travel URL-encoded.
  return `${BASE_URL}/items.json?category=${categoryId}&alpha=${encodeURIComponent(alpha)}&page=${page}`;
}

// The documented letter inventory must be complete: each of '#' and a-z
// exactly once. An omitted letter is malformed-as-omission, not empty: the
// walk would never fetch it and the harvest would store an under-filled set
// (the #252/#238 discipline). Letters outside the set are tolerated here and
// skip-counted at the walk level, since an upstream addition is not a lie.
function auditDocumentedLetters(letters) {
  const seen = new Set();
  const repeated = [];
  for (const { letter } of letters) {
    if (!seen.has(letter)) {
      seen.add(letter);
    } else if (!repeated.includes(letter)) {
      repeated.push(letter);
    }
  }
  const missing = DOCUMENTED_LETTERS.filter((letter) => !seen.has(letter));
  const repeatedDocumented = repeated.filter((letter) => DOCUMENTED_LETTERS.includes(letter));
  const problems = [];
  if (missing.length) problems.push(`alpha is missing letters: ${missing.join(', ')}`);
  if (repeatedDocumented.length) problems.push(`alpha repeats letters: ${repeatedDocumented.join(', ')}`);
  return problems;
}

// category.json -> { ok, letters: [{letter, count}] }. Strict about the
// documented shape: a non-object body, a missing/non-array `alpha`, or an
// entry without a string letter and a non-negative integer count rejects, and
// so does an alpha whose documented letters are missing or repeated.
function parseCategoryPage(data) {
  if (!isPlainObject(data)) {
    return { ok: false, reason: 'body is not an object' };
  }
  if (!Array.isArray(data.alpha)) {
    return { ok: false, reason: 'alpha is not an array' };
  }
  const letters = [];
  for (const entry of data.alpha) {
    if (!isPlainObject(entry)) {
      return { ok: false, reason: 'alpha entry is not an object' };
    }
    if (typeof entry.letter !== 'string' || entry.letter === '') {
      return { ok: false, reason: 'alpha entry letter is not a non-empty string' };
    }
    const count = Number(entry.items);
    if (!Number.isInteger(count) || count < 0) {
      return { ok: false, reason: `alpha entry ${entry.letter} items is not a non-negative integer` };
    }
    letters.push({ letter: entry.letter, count });
  }
  const problems = auditDocumentedLetters(letters);
  if (problems.length) {
    return { ok: false, reason: problems.join('; ') };
  }
  return { ok: true, letters };
}

// items.json page -> { ok, total, items: [{id, name, members}], skipped }.
// Page-level structure is strict (reject); a single junk row is skipped and
// counted rather than poisoning its 11 good neighbours. The members flag
// arrives as the string "true"/"false"; a real boolean is accepted too.
// Prices/trends/type/typeIcon are ignored: prices come from the app's own
// catalogue, and the category identity is the walk's own loop variable.
function parseItemsPage(data) {
  if (!isPlainObject(data)) {
    return { ok: false, reason: 'body is not an object' };
  }
  const total = Number(data.total);
  if (!Number.isInteger(total) || total < 0) {
    return { ok: false, reason: 'total is not a non-negative integer' };
  }
  if (!Array.isArray(data.items)) {
    return { ok: false, reason: 'items is not an array' };
  }
  const items = [];
  let skipped = 0;
  for (const row of data.items) {
    if (!isPlainObject(row)) {
      skipped++;
      continue;
    }
    const id = Number(row.id);
    const name = typeof row.name === 'string' ? row.name.trim() : '';
    if (!Number.isInteger(id) || id <= 0 || !name) {
      skipped++;
      continue;
    }
    const members = row.members === true || row.members === 'true';
    items.push({ id, name, members });
  }
  return { ok: true, total, items, skipped };
}

// One letter's pages: the documented count drives the request budget, and
// three early stops keep a lying count from mis-serving the walk —
//   empty page   : the letter ended sooner than the count said (an item left
//                  the exchange between category.json and this page);
//   short page   : fewer than PAGE_SIZE items is the letter's last page, so
//                  the honest count's final short page needs no extra probe;
//   itemsSeen    : a letter slice can never exceed the category total a page
//                  carries, bounding a count that lied upward.
// Trusting the documented count means a count that lied downward truncates
// that letter's tail until the next harvest; the weekly refresh heals it.
// MAX_PAGES_PER_LETTER is the absolute bound so a pathological pair of lies
// cannot run the walk away.
async function fetchCategoryLetter(categoryId, letter, pageCount, onPage) {
  const rows = [];
  let skipped = 0;
  let itemsSeen = 0;
  let categoryTotal = null;
  const maxPages = Math.min(pageCount + 2, MAX_PAGES_PER_LETTER);
  for (let page = 1; page <= maxPages; page++) {
    const response = await politeGet(buildItemsUrl(categoryId, letter, page));
    if (onPage) onPage();
    const parsed = parseItemsPage(response.data);
    if (!parsed.ok) {
      throw new UnreadableCatalogueResponse(
        `Malformed catalogue items page (category ${categoryId}, alpha ${letter}, page ${page}): ` +
          `${parsed.reason} — body ${describeBody(response.data)}`
      );
    }
    if (categoryTotal === null) categoryTotal = parsed.total;
    skipped += parsed.skipped;
    if (parsed.items.length === 0) break;
    for (const row of parsed.items) rows.push(row);
    itemsSeen += parsed.items.length;
    if (parsed.items.length < PAGE_SIZE) break;
    if (page >= pageCount) break;
    if (itemsSeen >= categoryTotal) break;
  }
  return { rows, skipped };
}

// One category: category.json's documented per-letter counts, then only the
// non-empty letters' pages. Letters outside the documented set (a-z, '#')
// are skipped and counted — the walk serves the documented taxonomy rather
// than guessing at an upstream addition.
async function fetchCategory(categoryId, onPage) {
  const categoryResponse = await politeGet(buildCategoryUrl(categoryId));
  if (onPage) onPage();
  const parsed = parseCategoryPage(categoryResponse.data);
  if (!parsed.ok) {
    throw new UnreadableCatalogueResponse(
      `Malformed catalogue category page (category ${categoryId}): ${parsed.reason} — ` +
        `body ${describeBody(categoryResponse.data)}`
    );
  }
  const rows = [];
  let skipped = 0;
  for (const { letter, count } of parsed.letters) {
    if (!/^[a-z#]$/.test(letter)) {
      skipped += count;
      continue;
    }
    if (count === 0) continue; // the documented count says the letter is empty
    const pageCount = Math.ceil(count / PAGE_SIZE);
    const letterResult = await fetchCategoryLetter(categoryId, letter, pageCount, onPage);
    skipped += letterResult.skipped;
    for (const row of letterResult.rows) rows.push(row);
  }
  return { rows, skipped };
}

// The full catalogue: every documented category, one request at a time.
// Resolves { rows: [{category_id, item_id, name, members}], requests,
// skipped } only after every category succeeded — any failure rejects, so
// the caller's store stays untouched (all-or-nothing).
async function fetchWholeCatalogue(onPage) {
  const rows = [];
  let skipped = 0;
  let requests = 0;
  const tick = () => {
    requests++;
    if (onPage) onPage(requests);
  };
  for (const category of geCatalogueCategories) {
    const categoryResult = await fetchCategory(category.id, tick);
    for (const row of categoryResult.rows) {
      rows.push({
        category_id: category.id,
        item_id: row.id,
        name: row.name,
        members: row.members
      });
    }
    skipped += categoryResult.skipped;
  }
  return { rows, requests, skipped };
}

module.exports = {
  BASE_URL,
  PAGE_SIZE,
  MAX_PAGES_PER_LETTER,
  geCatalogueCategories,
  UnreadableCatalogueResponse,
  buildCategoryUrl,
  buildItemsUrl,
  parseCategoryPage,
  parseItemsPage,
  fetchCategoryLetter,
  fetchCategory,
  fetchWholeCatalogue
};
