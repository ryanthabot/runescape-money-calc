// In-process mock of the WeirdGloop service — no live network in tests.
// Loaded via jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock')).
//
// The mock tracks the catalogue a suite currently answers through
// getItemMapping's mock APIs (and through jest.spyOn) so that the two reads
// getItemMappingCached and getItemIndexCached describe the same catalogue:
// an override must not leave one read behind (#712/#797/#820). The cached
// read stays cold (null) until something is fetched or a suite warms it.

const FIXTURE_ITEMS = [
  { id: 4151, name: 'Abyssal whip', examine: 'A weapon from the abyss.', members: true, icon: null, highalch: 72000, lowalch: 48000, limit: 4, value: 120001, price: 1523456, volume: 1234 },
  { id: 1342, name: 'Rune sword', examine: 'A razor sharp sword.', members: false, icon: 'Rune sword.png', highalch: 12480, lowalch: 8320, limit: 70, value: 20800, price: 18724, volume: 812 },
  { id: 995, name: 'Coins', examine: 'Lovely money!', members: false, icon: null, highalch: 0, lowalch: 0, limit: null, value: 1, price: 1, volume: null },
  { id: 1513, name: 'Magic logs', examine: 'Logs cut from a magic tree.', members: true, icon: null, highalch: 96, lowalch: 64, limit: 12000, value: 160, price: 211, volume: 45000 },
  { id: 453, name: 'Coal', examine: 'Hmm, a non-renewable energy source.', members: false, icon: null, highalch: 27, lowalch: 18, limit: 25000, value: 45, price: 167, volume: 999999 },
  { id: 562, name: 'Nature rune', examine: "Used for powerful magic spells.", members: false, icon: null, highalch: 216, lowalch: 144, limit: 25000, value: 432, price: 214, volume: 5000 },
  { id: 554, name: 'Fire rune', examine: 'One of the 4 basic elemental runes.', members: false, icon: null, highalch: 2, lowalch: 1, limit: 25000, value: 4, price: 4, volume: 9000 },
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
  { id: 901, name: 'Unpriced relic', examine: 'Nobody has ever traded this.', members: true, icon: null, highalch: 0, lowalch: 0, limit: null, value: null, price: null, volume: null }
];

const LATEST_PRICES = { '4151': 1600000 };
const LATEST_FETCHED_AT = Date.parse('2026-12-19T12:00:00Z');
const LATEST_TIMESTAMPS = { '4151': new Date(LATEST_FETCHED_AT).toISOString() };
const HISTORY_POINTS = [{ price: 100 }, { price: 110 }, { price: 120 }];
const { buildItemIndex } = jest.requireActual('../src/services/weirdgloop');
const buildIndex = buildItemIndex;

const CATALOG_FETCHED_AT = Date.parse('2026-12-18T00:00:00Z');

let store;

let indexedMapping = null;
let indexedItems = null;
function indexFor(mapping) {
  if (mapping !== indexedMapping) {
    indexedMapping = mapping;
    indexedItems = buildIndex(mapping);
  }
  return indexedItems;
}

// --- simple mocks (no tracking needed) ---
const getLatestPrices = jest.fn().mockImplementation(async (ids) => {
  const out = {};
  for (const id of ids) {
    const key = String(id);
    if (key in LATEST_PRICES) out[key] = LATEST_PRICES[key];
  }
  return out;
});

const getLatestTimestamps = jest.fn().mockImplementation((ids) => {
  const out = {};
  for (const id of Array.isArray(ids) ? ids : []) {
    const key = String(id);
    if (key in LATEST_TIMESTAMPS) out[key] = LATEST_TIMESTAMPS[key];
  }
  return out;
});

const getLast90d = jest.fn().mockResolvedValue(HISTORY_POINTS);
const getCatalogueFetchedAt = jest.fn().mockReturnValue(CATALOG_FETCHED_AT);
const getCatalogueState = jest.fn().mockReturnValue({ fetchedAt: CATALOG_FETCHED_AT, failed: false });
const getLatestEntries = jest.fn().mockResolvedValue({});

// --- tracked mocks ---
const getItemMappingImpl = jest.fn();

function trackMapping(value) {
  store.currentMapping = value;
  store.currentCached = value;
}

function trackImplementation(fn) {
  if (typeof fn !== 'function') return fn;
  return (...args) => {
    const result = fn(...args);
    if (result && typeof result.then === 'function') result.then((v) => trackMapping(v), () => {});
    else trackMapping(result);
    return result;
  };
}

// wrappers that track on the mock's own APIs (used by the proxy)
//
// One stable wrapper, built on the first access (#901): every method looks up
// the CURRENT getItemMapping at each call, so a wrapper a suite captured
// earlier always acts on the mock the module serves now. `.mock` is a live
// getter for the same reason — Jest deletes the state object and lazily
// rebuilds it across mockClear/mockReset, so a snapshot taken when the
// wrapper was built would keep reporting calls the live mock no longer has.
// Every configuring method returns the wrapper itself, Jest's own chain
// shape, so a chained second call acts through the wrapper and keeps the
// tracked catalogue in step instead of escaping to the inner mock (#913).
let trackedWrapper = null;

function makeTrackedMock() {
  if (trackedWrapper) return trackedWrapper;
  const w = (...args) => {
    const f = store.getItemMapping;
    const r = f(...args);
    if (r && typeof r.then === 'function') r.then((v) => trackMapping(v), () => {});
    else trackMapping(r);
    return r;
  };
  w._isMockFunction = true;
  Object.defineProperty(w, 'mock', { get: () => store.getItemMapping.mock, enumerable: true, configurable: true });
  w.mockClear = () => {
    store.getItemMapping.mockClear();
    return w;
  };
  w.mockReset = () => {
    store.getItemMapping.mockReset();
    store.currentMapping = undefined;
    store.currentCached = null;
    return w;
  };
  w.mockRestore = () => {
    const f = store.getItemMapping;
    if (typeof f.mockRestore === 'function') f.mockRestore();
    // jest's mockRestore on a plain mock is mockReset: drop the tracked
    // catalogue with the implementation.
    store.currentMapping = undefined;
    store.currentCached = null;
    return w;
  };
  w.mockImplementation = (fn) => {
    store.getItemMapping.mockImplementation(trackImplementation(fn));
    return w;
  };
  w.mockImplementationOnce = (fn) => {
    store.getItemMapping.mockImplementationOnce(trackImplementation(fn));
    return w;
  };
  w.mockResolvedValue = (value) => {
    trackMapping(value);
    store.getItemMapping.mockResolvedValue(value);
    return w;
  };
  // Both once-value flavours present the queued catalogue to the cached and
  // index reads the moment the suite queues it, so the same suite sees the
  // same cached state before the call whichever API it used (#901); the
  // call-time tracking above keeps the store in step as once-values are
  // consumed.
  w.mockResolvedValueOnce = (value) => {
    trackMapping(value);
    store.getItemMapping.mockResolvedValueOnce(value);
    return w;
  };
  w.mockReturnValue = (value) => {
    trackMapping(value);
    store.getItemMapping.mockReturnValue(value);
    return w;
  };
  w.mockReturnValueOnce = (value) => {
    trackMapping(value);
    store.getItemMapping.mockReturnValueOnce(value);
    return w;
  };
  // A rejection's rule follows what the calls after it can answer: a
  // permanent rejection clears the tracked catalogue because no later call
  // answers one, while a once rejection leaves it because the calls after it
  // fall back to the implementation that answers the last catalogue (and the
  // real service keeps serving its cache after a failed fetch).
  w.mockRejectedValue = (value) => {
    store.currentMapping = undefined;
    store.currentCached = null;
    store.getItemMapping.mockRejectedValue(value);
    return w;
  };
  w.mockRejectedValueOnce = (value) => {
    store.getItemMapping.mockRejectedValueOnce(value);
    return w;
  };
  w.getMockImplementation = () => store.getItemMapping.getMockImplementation();
  w.getMockName = () => store.getItemMapping.getMockName();
  w.mockName = (name) => {
    store.getItemMapping.mockName(name);
    return w;
  };
  trackedWrapper = w;
  return w;
}

// getItemMappingCached: cold (null) by default, tracks store.currentCached
const getItemMappingCached = jest.fn(() => (store.currentCached === undefined ? null : store.currentCached));

// getItemIndexCached: builds from store.currentMapping. Cold (undefined, as
// after mockReset or a rejected value) answers null like the real service
// before its first fetch — never an index of nothing (#901). A null
// catalogue (a suite stubbing a failed or empty fetch) answers null too:
// one 'no catalogue' answer across the two reads (#913).
const getItemIndexCached = jest.fn(() => (
  store.currentMapping === undefined || store.currentMapping === null ? null : indexFor(store.currentMapping)
));

store = {
  currentMapping: FIXTURE_ITEMS,
  currentCached: null,
  getItemMapping: getItemMappingImpl,
  getItemMappingCached,
  getItemIndexCached,
  getCatalogueFetchedAt,
  getCatalogueState,
  getLatestPrices,
  getLatestTimestamps,
  getLatestEntries,
  getLast90d,
  buildIndex,
  FIXTURE_ITEMS,
  LATEST_PRICES,
  LATEST_TIMESTAMPS,
  HISTORY_POINTS,
  CATALOG_FETCHED_AT,
  LATEST_FETCHED_AT
};

const FIXTURE_INDEX = indexFor(FIXTURE_ITEMS);
store.FIXTURE_INDEX = FIXTURE_INDEX;

// default fetch answer: warms the index (currentMapping) but leaves the cached
// read cold, matching the intentional cold-cache default.
store.getItemMapping.mockResolvedValue(FIXTURE_ITEMS);
// manually keep cached cold (do not track the default fetch into currentCached)
store.currentCached = null;

// Proxy so jest.spyOn and direct property access both go through tracking.
const proxy = new Proxy(store, {
  get(target, prop) {
    if (prop === 'getItemMapping') return makeTrackedMock();
    return target[prop];
  },
  set(target, prop, value) {
    target[prop] = value;
    return true;
  },
  getOwnPropertyDescriptor(target, prop) {
    if (prop === 'getItemMapping') {
      return { value: target.getItemMapping, writable: true, enumerable: true, configurable: true };
    }
    return Object.getOwnPropertyDescriptor(target, prop);
  }
});

module.exports = proxy;
