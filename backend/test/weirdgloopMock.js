// In-process mock of the WeirdGloop service — no live network in tests.
// Loaded via jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock')).

const FIXTURE_ITEMS = [
  { id: 4151, name: 'Abyssal whip', examine: 'A weapon from the abyss.', members: true, icon: null, highalch: 72000, lowalch: 48000, limit: 4, value: 120001, price: 1523456, volume: 1234 },
  { id: 1342, name: 'Rune sword', examine: 'A razor sharp sword.', members: false, icon: 'Rune sword.png', highalch: 12480, lowalch: 8320, limit: 70, value: 20800, price: 18724, volume: 812 },
  { id: 995, name: 'Coins', examine: 'Lovely money!', members: false, icon: null, highalch: 0, lowalch: 0, limit: null, value: 1, price: 1, volume: null },
  { id: 1513, name: 'Magic logs', examine: 'Logs cut from a magic tree.', members: true, icon: null, highalch: 96, lowalch: 64, limit: 12000, value: 160, price: 211, volume: 45000 },
  { id: 453, name: 'Coal', examine: 'Hmm, a non-renewable energy source.', members: false, icon: null, highalch: 27, lowalch: 18, limit: 25000, value: 45, price: 167, volume: 999999 },
  // Runes needed by the high-alch cost model (item ids fixed by the GE)
  { id: 562, name: 'Nature rune', examine: "Used for powerful magic spells.", members: false, icon: null, highalch: 216, lowalch: 144, limit: 25000, value: 432, price: 214, volume: 5000 },
  { id: 554, name: 'Fire rune', examine: 'One of the 4 basic elemental runes.', members: false, icon: null, highalch: 2, lowalch: 1, limit: 25000, value: 4, price: 4, volume: 9000 },
  // Extra items referenced by the seeded money-making methods (src/data/seed-methods.json).
  // Coal (453) and Magic logs (1513) above intentionally keep their original prices.
  { id: 314, name: 'Feather', examine: 'Used with fly fishing and fletching.', members: false, icon: null, highalch: 1, lowalch: 0, limit: 8000, value: 2, price: 4, volume: 9765625 },
  { id: 52, name: 'Shaft', examine: 'A wooden arrow shaft.', members: false, icon: null, highalch: 0, lowalch: 0, limit: 25000, value: 1, price: 25, volume: 13205757 },
  { id: 53, name: 'Headless shaft', examine: 'A wooden arrow shaft with flights attached.', members: false, icon: null, highalch: 0, lowalch: 0, limit: 25000, value: 1, price: 60, volume: 13892226 },
  { id: 40, name: 'Iron arrowheads', examine: 'Could be fired from a bow.', members: false, icon: null, highalch: 0, lowalch: 0, limit: 25000, value: 1, price: 8, volume: 489065 },
  { id: 884, name: 'Iron arrow', examine: 'Arrows with iron heads.', members: false, icon: null, highalch: 1, lowalch: 0, limit: 25000, value: 3, price: 45, volume: 128657 },
  { id: 820, name: 'Iron dart tip', examine: 'A deadly looking dart tip.', members: false, icon: null, highalch: 0, lowalch: 0, limit: 25000, value: 1, price: 109, volume: 26000 },
  { id: 807, name: 'Iron dart', examine: 'A deadly throwing dart.', members: false, icon: null, highalch: 1, lowalch: 0, limit: 25000, value: 2, price: 18, volume: 364 },
  { id: 1517, name: 'Maple logs', examine: 'Logs cut from a maple tree.', members: false, icon: null, highalch: 8, lowalch: 5, limit: 25000, value: 40, price: 327, volume: 4517967 },
  { id: 62, name: 'Maple longbow (unstrung)', examine: 'An unstrung maple longbow.', members: false, icon: null, highalch: 96, lowalch: 64, limit: 18000, value: 640, price: 454, volume: 8170 },
  { id: 1777, name: 'Bowstring', examine: 'I can use this to make a bow.', members: false, icon: null, highalch: 1, lowalch: 0, limit: 25000, value: 5, price: 626, volume: 316813 },
  { id: 851, name: 'Maple longbow', examine: 'A nice sturdy bow.', members: false, icon: null, highalch: 384, lowalch: 256, limit: 18000, value: 1280, price: 1107, volume: 28844 },
  { id: 249, name: 'Clean guam', examine: 'A fresh herb.', members: false, icon: null, highalch: 2, lowalch: 1, limit: 10000, value: 3, price: 474, volume: 13714 },
  { id: 227, name: 'Vial of water', examine: 'A vial of water.', members: false, icon: null, highalch: 0, lowalch: 0, limit: 10000, value: 10, price: 20, volume: 1557131 },
  { id: 91, name: 'Guam potion (unfinished)', examine: 'An unfinished potion.', members: false, icon: null, highalch: 1, lowalch: 0, limit: 10000, value: 40, price: 882, volume: 1575 },
  { id: 221, name: 'Eye of newt', examine: 'It seems to be looking at me.', members: false, icon: null, highalch: 1, lowalch: 0, limit: 25000, value: 3, price: 14, volume: 436741 },
  { id: 121, name: 'Attack potion (3)', examine: '3 doses of attack potion.', members: false, icon: null, highalch: 16, lowalch: 11, limit: 2000, value: 36, price: 645, volume: 1335 },
  { id: 257, name: 'Clean ranarr', examine: 'A fresh herb.', members: true, icon: null, highalch: 11, lowalch: 7, limit: 10000, value: 25, price: 1431, volume: 52281 },
  { id: 99, name: 'Ranarr potion (unfinished)', examine: 'An unfinished potion.', members: true, icon: null, highalch: 12, lowalch: 8, limit: 10000, value: 50, price: 2133, volume: 23635 },
  { id: 231, name: 'Snape grass', examine: 'Strange grass that grows near water.', members: true, icon: null, highalch: 1, lowalch: 1, limit: 25000, value: 3, price: 330, volume: 56630 },
  { id: 139, name: 'Prayer potion (3)', examine: '3 doses of restore prayer potion.', members: false, icon: null, highalch: 78, lowalch: 52, limit: 2000, value: 160, price: 2963, volume: 17197 },
  { id: 259, name: 'Clean irit', examine: 'A fresh herb.', members: true, icon: null, highalch: 2, lowalch: 1, limit: 10000, value: 40, price: 784, volume: 109820 },
  { id: 101, name: 'Irit potion (unfinished)', examine: 'An unfinished potion.', members: true, icon: null, highalch: 3, lowalch: 2, limit: 10000, value: 40, price: 1970, volume: 152245 },
  { id: 145, name: 'Super attack (3)', examine: '3 doses of super attack potion.', members: true, icon: null, highalch: 66, lowalch: 44, limit: 2000, value: 145, price: 5510, volume: 65718 },
  { id: 1745, name: 'Green dragon leather', examine: "It's made from green dragon hide.", members: false, icon: null, highalch: 60, lowalch: 40, limit: 25000, value: 100, price: 887, volume: 113638 },
  { id: 1135, name: 'Green dragonhide body', examine: 'Made from 100% real dragonhide.', members: false, icon: null, highalch: 468, lowalch: 312, limit: 500, value: 780, price: 3350, volume: 14573 },
  { id: 1391, name: 'Battlestaff', examine: 'It\'s a slightly magical stick.', members: true, icon: null, highalch: 512, lowalch: 341, limit: 500, value: 1000, price: 4385, volume: 244617 },
  { id: 573, name: 'Air orb', examine: 'A glowing orb.', members: true, icon: null, highalch: 91, lowalch: 60, limit: 25000, value: 300, price: 811, volume: 17885 },
  { id: 1397, name: 'Air battlestaff', examine: 'It gives an air magic bonus.', members: true, icon: null, highalch: 768, lowalch: 512, limit: 500, value: 1500, price: 7611, volume: 10401 },
  { id: 1743, name: 'Hard leather', examine: 'Tough-looking leather.', members: false, icon: null, highalch: 1, lowalch: 1, limit: 25000, value: 5, price: 793, volume: 1808 },
  { id: 1131, name: 'Hard leather body', examine: 'Harder than standard leather.', members: false, icon: null, highalch: 21, lowalch: 14, limit: 500, value: 70, price: 1297, volume: 1645 },
  { id: 12183, name: 'Spirit shards', examine: 'Shards of a spirit.', members: false, icon: null, highalch: 0, lowalch: 0, limit: 2500000, value: 25, price: 25, volume: 38384344 },
  { id: 2859, name: 'Wolf bones', examine: 'Bones of a wolf.', members: false, icon: null, highalch: 1, lowalch: 0, limit: 3000, value: 1, price: 2690, volume: 5405 },
  { id: 12047, name: 'Spirit wolf pouch', examine: 'I can summon a spirit wolf with this.', members: false, icon: null, highalch: 265, lowalch: 176, limit: 5000, value: 300, price: 461, volume: 60 },
  { id: 440, name: 'Iron ore', examine: 'This needs refining.', members: false, icon: null, highalch: 14, lowalch: 9, limit: 25000, value: 34, price: 545, volume: 286719 },
  { id: 12009, name: 'Granite crab pouch', examine: 'I can summon a granite crab with this.', members: true, icon: null, highalch: 378, lowalch: 252, limit: 5000, value: 400, price: 336, volume: 2393 },
  { id: 3363, name: 'Thin snail', examine: 'A thin swamp snail.', members: true, icon: null, highalch: 0, lowalch: 0, limit: 6000, value: 1, price: 3088, volume: 431 },
  { id: 12019, name: 'Thorny snail pouch', examine: 'I can summon a thorny snail with this.', members: true, icon: null, highalch: 200, lowalch: 133, limit: 5000, value: 200, price: 517, volume: 23 },
  { id: 2353, name: 'Steel bar', examine: 'It\'s a bar of steel.', members: false, icon: null, highalch: 120, lowalch: 80, limit: 25000, value: 350, price: 1324, volume: 873059 },
  { id: 444, name: 'Gold ore', examine: 'This needs refining.', members: false, icon: null, highalch: 18, lowalch: 12, limit: 25000, value: 75, price: 1124, volume: 640002 },
  { id: 2357, name: 'Gold bar', examine: 'It\'s a bar of gold.', members: false, icon: null, highalch: 180, lowalch: 120, limit: 25000, value: 350, price: 2151, volume: 742879 },
  { id: 7936, name: 'Pure essence', examine: 'An uncharged rune of pure capability.', members: false, icon: null, highalch: 2, lowalch: 1, limit: 25000, value: 4, price: 17, volume: 24664822 },
  { id: 556, name: 'Air rune', examine: 'One of the 4 basic elemental runes.', members: false, icon: null, highalch: 2, lowalch: 1, limit: 25000, value: 4, price: 15, volume: 8139670 },
  { id: 561, name: 'Nature rune', examine: 'Used for powerful magic spells.', members: false, icon: null, highalch: 108, lowalch: 72, limit: 25000, value: 216, price: 387, volume: 5623488 },
  { id: 371, name: 'Raw swordfish', examine: 'I should try cooking this.', members: false, icon: null, highalch: 40, lowalch: 26, limit: 20000, value: 120, price: 305, volume: 245082 },
  { id: 373, name: 'Swordfish', examine: 'I\'d better be careful eating this.', members: false, icon: null, highalch: 80, lowalch: 53, limit: 10000, value: 220, price: 119, volume: 102615 },
  { id: 383, name: 'Raw shark', examine: 'I should try cooking this.', members: true, icon: null, highalch: 80, lowalch: 53, limit: 20000, value: 200, price: 371, volume: 393340 },
  { id: 385, name: 'Shark', examine: 'I\'d better be careful eating this.', members: true, icon: null, highalch: 160, lowalch: 106, limit: 10000, value: 400, price: 227, volume: 270931 },
  { id: 47691, name: 'Magic incense sticks', examine: 'A bundle of incense sticks (Magic).', members: false, icon: null, highalch: 400, lowalch: 266, limit: 5000, value: 700, price: 4089, volume: 30161 },
  { id: 20268, name: 'Infernal ashes', examine: 'A heap of infernal ashes.', members: true, icon: null, highalch: 120, lowalch: 80, limit: 25000, value: 200, price: 305, volume: 504898 },
  { id: 47698, name: 'Infernal magic incense sticks', examine: 'A bundle of ashy incense sticks (Magic).', members: true, icon: null, highalch: 600, lowalch: 400, limit: 5000, value: 1000, price: 8494, volume: 16375 },
  { id: 29320, name: 'Lustrous energy', examine: 'A chunk of tier 7 divination energy.', members: true, icon: null, highalch: 2, lowalch: 1, limit: 25000, value: 3, price: 157, volume: 443019 },
  { id: 29253, name: 'Portent of restoration VIII', examine: 'Automatically heals you when you fall below half health.', members: true, icon: null, highalch: 600, lowalch: 400, limit: 500, value: 1000, price: 3854, volume: 5449 },
  // Catalogued but priced nowhere: no /latest entry, no dump price and no
  // value — the never-traded case GET /api/prices must not answer 0 for.
  { id: 901, name: 'Unpriced relic', examine: 'Nobody has ever traded this.', members: true, icon: null, highalch: 0, lowalch: 0, limit: null, value: null, price: null, volume: null }
];

// Only the whip has a live /latest price; everything else exercises the
// dump fallback.
const LATEST_PRICES = { '4151': 1600000 };

// The whip's /latest entry also carries the feed's own instant: the ISO
// timestamp the WeirdGloop /latest response sets on each entry (the instant
// the price itself was recorded at). It sits twelve hours after the
// catalogue's fixed fetch time, so a latest-priced figure's honest age and
// the catalogue's differ whenever the instants do.
const LATEST_FETCHED_AT = Date.parse('2026-12-19T12:00:00Z');
const LATEST_TIMESTAMPS = { '4151': new Date(LATEST_FETCHED_AT).toISOString() };

const HISTORY_POINTS = [{ price: 100 }, { price: 110 }, { price: 120 }];

// The real service's index builder: the mock's index is production's shape,
// never a second copy of the logic that could drift from it.
const { buildItemIndex } = jest.requireActual('../src/services/weirdgloop');
const buildIndex = buildItemIndex;

const getItemMapping = jest.fn();
const getItemMappingCached = jest.fn().mockReturnValue(null);

// What getItemMapping currently answers: the fixture until a suite points it
// at its own catalogue. getItemIndexCached builds from it, so stubbing the
// mapping alone keeps the pair consistent.
let currentMapping = FIXTURE_ITEMS;

function trackMapping(value) {
  currentMapping = value;
}

// An implementation stub is only known when it runs: record what it returns
// (a promise's resolved value, or a plain value) as it does.
function trackImplementation(fn) {
  if (typeof fn !== 'function') return fn;
  return (...args) => {
    const result = fn(...args);
    if (result && typeof result.then === 'function') result.then(trackMapping, () => {});
    else trackMapping(result);
    return result;
  };
}

// Keep the value-setting mock APIs in step, and wrap implementations so a
// suite's own stub is followed too. The wrappers survive mockReset/mockClear,
// which only reset Jest's own state.
const mockImplementation = getItemMapping.mockImplementation;
const mockImplementationOnce = getItemMapping.mockImplementationOnce;
const mockResolvedValue = getItemMapping.mockResolvedValue;
const mockReturnValue = getItemMapping.mockReturnValue;
const mockReset = getItemMapping.mockReset;
getItemMapping.mockImplementation = (fn) => mockImplementation(trackImplementation(fn));
getItemMapping.mockImplementationOnce = (fn) => mockImplementationOnce(trackImplementation(fn));
getItemMapping.mockResolvedValue = (value) => {
  trackMapping(value);
  return mockResolvedValue(value);
};
getItemMapping.mockReturnValue = (value) => {
  trackMapping(value);
  return mockReturnValue(value);
};
getItemMapping.mockReset = () => {
  currentMapping = undefined;
  return mockReset();
};

// The default answer goes through the wrappers too, so a call that falls back
// to it after a suite's one-off stub puts the index back in step.
getItemMapping.mockResolvedValue(FIXTURE_ITEMS);

// Last mapping -> its index: the fixture is built once, and a suite that never
// touches the mocks pays nothing beyond the identity check.
let indexedMapping = null;
let indexedItems = null;
function indexFor(mapping) {
  if (mapping !== indexedMapping) {
    indexedMapping = mapping;
    indexedItems = buildIndex(mapping);
  }
  return indexedItems;
}

const FIXTURE_INDEX = indexFor(FIXTURE_ITEMS);
const getItemIndexCached = jest.fn(() => indexFor(currentMapping));

const getLatestPrices = jest.fn().mockImplementation(async (ids) => {
  const out = {};
  for (const id of ids) {
    const key = String(id);
    if (key in LATEST_PRICES) out[key] = LATEST_PRICES[key];
  }
  return out;
});

// The feed's own instants for the ids a caller priced latest: the shape the
// service exposes beside its prices (id -> ISO timestamp, or null when the
// entry carried none). Only the whip has one.
const getLatestTimestamps = jest.fn().mockImplementation((ids) => {
  const out = {};
  for (const id of Array.isArray(ids) ? ids : []) {
    const key = String(id);
    if (key in LATEST_TIMESTAMPS) out[key] = LATEST_TIMESTAMPS[key];
  }
  return out;
});

const getLast90d = jest.fn().mockResolvedValue(HISTORY_POINTS);

// The catalogue's fetch time: fixed so price ages are deterministic.
const CATALOG_FETCHED_AT = Date.parse('2026-12-18T00:00:00Z');
const getCatalogueFetchedAt = jest.fn().mockReturnValue(CATALOG_FETCHED_AT);

// The catalogue's refresh bookkeeping for the status endpoint: fetched on
// time, nothing failed. A test overrides the return value to say otherwise.
const getCatalogueState = jest.fn().mockReturnValue({ fetchedAt: CATALOG_FETCHED_AT, failed: false });

// Index ids (and any non-item id) go through this one: no entry by default,
// so a caller must provide its own data.
const getLatestEntries = jest.fn().mockResolvedValue({});

module.exports = {
  getItemMapping,
  getItemMappingCached,
  buildIndex,
  getItemIndexCached,
  getCatalogueFetchedAt,
  getCatalogueState,
  getLatestPrices,
  getLatestTimestamps,
  getLatestEntries,
  getLast90d,
  FIXTURE_ITEMS,
  FIXTURE_INDEX,
  LATEST_PRICES,
  LATEST_TIMESTAMPS,
  HISTORY_POINTS,
  CATALOG_FETCHED_AT,
  LATEST_FETCHED_AT
};
