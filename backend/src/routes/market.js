const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const { getDatabase } = require('../models/database');
const marketStore = require('../services/marketStore');
const marketSignals = require('../services/marketSignals');
const livePrices = require('../services/livePrices');
const liveArchive = require('../services/liveArchive');
const marketHistory = require('../services/marketHistory');
const chartStats = require('../services/chartStats');
const backfill = require('../services/backfill');
const marketIndexes = require('../services/marketIndexes');
const geCatalogueHarvest = require('../services/geCatalogueHarvest');
const geCatalogueCategories = require('../data/geCatalogueCategories');
const raresData = require('../data/rares');
const dyesData = require('../data/dyes');
const exchangeStatus = require('../services/exchangeStatus');
const flipFinder = require('../services/flipFinder');
const poller = require('../services/poller');
const { pageUrl } = require('../services/wiki');
// uniqueSlug here is the caller-`taken`-set variant (hash suffix), not
// routes/methods.js's database-counter uniqueMethodSlug.
const { slugify, slugKey, uniqueSlug } = require('../services/slugify');
const { compareCodeUnits } = require('../services/compareCodeUnits');
const {
  badRequest,
  parseIntParam,
  parsePagination,
  parseMembersFilter,
  parseIdParam
} = require('../middleware/queryParams');

// Market-data endpoints on top of the daily price_history snapshots: a
// full-market screener (deviation/trend signals), a high-alch profit
// ranking, per-item stored history, and a dashboard summary.

const NATURE_RUNE_ID = 562;
const FIRE_RUNE_ID = 554;
const RUNE_PRICE_TTL = 5 * 60 * 1000;

const SCREENER_SORTS = ['deviation_7d', 'deviation_30d', 'volume', 'price', 'alch_spread'];

// signal= is a comma-separated list of market-signal labels; an item passes
// when it carries at least one of them (OR). Empty means no filter.
function parseSignalFilter(value) {
  if (value === undefined || value === '') return { ok: true, value: [] };
  if (typeof value !== 'string') {
    return { ok: false, message: `signal must be one or more of ${marketSignals.SIGNAL_LABELS.join('|')}` };
  }
  const labels = [];
  for (const part of value.split(',')) {
    const label = part.trim();
    if (!label) continue;
    if (!marketSignals.SIGNAL_LABELS.includes(label)) {
      return { ok: false, message: `signal must be one or more of ${marketSignals.SIGNAL_LABELS.join('|')}` };
    }
    if (!labels.includes(label)) labels.push(label);
  }
  return { ok: true, value: labels };
}

// Item icon URL: the catalogue's icon filename when present, else the item
// name (same rule as routes/search.js).
const RS3_WIKI_ICON_BASE = 'https://runescape.wiki/w/Special:FilePath';

function getIconUrl(iconName, itemName) {
  if (iconName && iconName.endsWith('.png')) {
    return `${RS3_WIKI_ICON_BASE}/${iconName.replace(/ /g, '_')}`;
  }
  if (itemName) {
    return `${RS3_WIKI_ICON_BASE}/${itemName.replace(/ /g, '_')}.png`;
  }
  return null;
}

function round2(value) {
  return value === null || value === undefined ? null : Math.round(value * 100) / 100;
}

// Rune prices for the alch cost model, resolved from the item catalogue and
// cached briefly so list endpoints don't rescan the mapping every call.
let runePriceCache = { at: 0, nature: null, fire: null };

function resolveRunePrices(mapping) {
  if (runePriceCache.nature !== null && Date.now() - runePriceCache.at < RUNE_PRICE_TTL) {
    return runePriceCache;
  }
  const byId = new Map(mapping.map((item) => [item.id, item]));
  // The catalogue's 0 for a rune it lists is an unknown exchange price, and a
  // rune it does not list at all is unknown too: both are null here, never a
  // free rune. Callers must treat a cost built from null as unknown.
  const runePrice = (rune) => (rune && rune.price > 0 ? rune.price : null);
  runePriceCache = {
    at: Date.now(),
    nature: runePrice(byId.get(NATURE_RUNE_ID)),
    fire: runePrice(byId.get(FIRE_RUNE_ID))
  };
  return runePriceCache;
}

const EMPTY_STATS = {
  avg7d: null,
  avg30d: null,
  min30d: null,
  max30d: null,
  deviation7dPct: null,
  deviation30dPct: null
};

// Uniform view of an item for list responses. `runes` (optional) enables
// the alchSpread field: highalch minus GE price minus one nature rune —
// the standard no-fire-rune alch margin. `statusMap` (optional) carries the
// item's GE exchange status from the catalogue membership walk
// (services/exchangeStatus.js): 'active' or 'removed' with the sweep's
// timestamp and stated reason, null when no successful sweep ever covered
// the item. The label says the item left the EXCHANGE, not the game.
function buildItemView(item, stats, runes, statusMap) {
  const s = stats || EMPTY_STATS;
  const price = item.price || 0;
  const view = {
    id: item.id,
    name: item.name,
    icon: getIconUrl(item.icon, item.name),
    wiki_url: item.name ? pageUrl(item.name) : null,
    price,
    volume: item.volume || 0,
    highalch: item.highalch || 0,
    limit: item.limit || null,
    members: Boolean(item.members),
    avg7d: round2(s.avg7d),
    avg30d: round2(s.avg30d),
    deviation7dPct: round2(s.deviation7dPct),
    deviation30dPct: round2(s.deviation30dPct),
    exchange_status: exchangeStatus.view(statusMap && statusMap.get(item.id))
  };
  if (runes && runes.nature !== null) {
    view.alchSpread =
      item.highalch > 0 && price > 0 ? item.highalch - price - runes.nature : null;
  } else {
    view.alchSpread = null;
  }
  return view;
}

// The alch route's row view (highalch minus GE price minus the rune cost).
// `profit` comes in precomputed from the filter pass; profitPct is derived
// here exactly as before so rounding and key order are unchanged.
// `statusMap` (optional) adds the same additive exchange_status field as
// buildItemView (services/exchangeStatus.js).
function buildAlchView(item, runeCost, profit, statusMap) {
  const price = item.price || 0;
  const hasPrice = price > 0;
  return {
    id: item.id,
    name: item.name,
    icon: getIconUrl(item.icon, item.name),
    wiki_url: pageUrl(item.name),
    price: hasPrice ? price : null,
    highalch: item.highalch,
    runeCost,
    profit,
    // A null profit (unknown rune cost) stays null: null / price is 0 in JS.
    profitPct: hasPrice && profit !== null ? round2((profit / price) * 100) : null,
    volume: item.volume || 0,
    limit: item.limit || null,
    members: Boolean(item.members),
    exchange_status: exchangeStatus.view(statusMap && statusMap.get(item.id))
  };
}

// Sort by a possibly-null numeric key; nulls always sink to the bottom
// regardless of direction (cold-start items shouldn't top deviation sorts).
function sortByKey(items, key, direction) {
  sortByKeys(items, [{ key, direction }]);
}

// Multi-key sort: keys are tried in priority order; the first non-equal
// comparison decides. Nulls always sort last regardless of direction.
function sortByKeys(items, sortDefs) {
  items.sort((a, b) => {
    for (const { key, direction } of sortDefs) {
      const av = a[key];
      const bv = b[key];
      const aNull = av === null || av === undefined;
      const bNull = bv === null || bv === undefined;
      if (aNull || bNull) {
        if (aNull && bNull) continue;
        return aNull ? 1 : -1;
      }
      const cmp = av - bv;
      if (cmp !== 0) return direction === 'asc' ? cmp : -cmp;
    }
    return a.id - b.id;
  });
}

// Ranked-list cache for the two paginated catalogue routes below (screener
// and alch, issue #876): both rank the WHOLE catalogue per request while the
// UI pages through it 200 rows at a time, so without this a full scroll
// repeats the identical pass ~37 times. An entry is the sorted record list for
// one query, served to every later offset of that query; the page slice, its
// exchange-status decoration and the totals are still built per request.
//
// The key carries every ranking input: the route's parsed parameters (never
// limit/offset, which only slice) and one epoch per source object. The
// catalogue array, the stats map and the live-quote map are replaced - never
// mutated in place - when their data changes, so object identity is the
// epoch; the rune prices and snapshot age the pass reads are in the key too.
// Entries are shared read-only: routes slice them and build fresh views.
//
// The stats epoch is the map marketStore.buildStatsMap SERVES: after a write
// to stored history it keeps handing out the previous map and rebuilds out of
// band, so the cached ranking follows the served map — a stored-history change
// re-ranks the list when that rebuild replaces the map, never inside the
// request that made the write (tests settle it with test/statsSettle.js).
const RANKED_LIST_CACHE_LIMIT = 4;
const rankedLists = new Map();
const epochIds = new WeakMap();
let nextEpochId = 1;

function epochOf(value) {
  if (value === null || value === undefined) return 'none';
  if (typeof value !== 'object' && typeof value !== 'function') return String(value);
  let id = epochIds.get(value);
  if (id === undefined) {
    id = nextEpochId;
    nextEpochId += 1;
    epochIds.set(value, id);
  }
  return id;
}

function rankedListKey(route, params, epochs) {
  return `${route}|${params.join('|')}|${epochs}`;
}

function readRankedList(key) {
  const records = rankedLists.get(key);
  if (records === undefined) return null;
  // Least-recently-used eviction: a served query moves to the newest slot so
  // the list being scrolled survives while older queries age out.
  rankedLists.delete(key);
  rankedLists.set(key, records);
  return records;
}

function writeRankedList(key, records) {
  rankedLists.delete(key);
  rankedLists.set(key, records);
  while (rankedLists.size > RANKED_LIST_CACHE_LIMIT) {
    rankedLists.delete(rankedLists.keys().next().value);
  }
}

// The screener's sort key for a raw item, derived exactly as buildItemView
// derives the matching view field (deviations are round2'd, alchSpread
// computed against the nature-rune price), so sorting raw records keeps
// today's exact page order — round2 ties and null sinking included — while
// the views themselves are built only for the returned page.
function screenerSortKey(sort, item, stats, runes) {
  switch (sort) {
    case 'deviation_7d':
      return round2((stats || EMPTY_STATS).deviation7dPct);
    case 'deviation_30d':
      return round2((stats || EMPTY_STATS).deviation30dPct);
    case 'volume':
      return item.volume || 0;
    case 'price':
      return item.price || 0;
    case 'alch_spread': {
      const price = item.price || 0;
      return runes.nature !== null && item.highalch > 0 && price > 0
        ? item.highalch - price - runes.nature
        : null;
    }
    default:
      return undefined;
  }
}

// Per-field alch sort keys with the view's exact value semantics: price 0
// and limit 0 both view as null (and sink in every direction), profitPct is
// the view's round2 value so rounding ties keep today's id order. Keys are
// computed only for the fields the request actually sorts by.
const ALCH_KEY_OF = {
  profit: (item, profit) => profit,
  highalch: (item) => item.highalch,
  price: (item) => ((item.price || 0) > 0 ? item.price : null),
  profitPct: (item, profit) =>
    profit === null ? null : round2((profit / (item.price || 0)) * 100),
  volume: (item) => item.volume || 0,
  limit: (item) => item.limit || null
};

// GET /api/market/screener — rank the whole market by price deviation,
// volume, price or alch spread, decorated with stored-history statistics and
// per-item market signals (services/marketSignals.js). signal= keeps items
// carrying at least one requested label, before the sort.
router.get('/screener', async (req, res, next) => {
  try {
    const sort = req.query.sort === undefined ? 'deviation_7d' : String(req.query.sort);
    if (!SCREENER_SORTS.includes(sort)) {
      return badRequest(res, `sort must be one of ${SCREENER_SORTS.join('|')}`);
    }
    const direction = req.query.direction === undefined ? 'desc' : String(req.query.direction);
    if (direction !== 'asc' && direction !== 'desc') {
      return badRequest(res, 'direction must be asc or desc');
    }
    const membersFilter = parseMembersFilter(req.query);
    if (!membersFilter.ok) return badRequest(res, membersFilter.message);
    const signalFilter = parseSignalFilter(req.query.signal);
    if (!signalFilter.ok) return badRequest(res, signalFilter.message);

    const minVolume = parseIntParam(req.query.min_volume, 'min_volume', { min: 0 });
    if (!minVolume.ok) return badRequest(res, minVolume.message);
    const maxPrice = parseIntParam(req.query.max_price, 'max_price', { min: 1 });
    if (!maxPrice.ok) return badRequest(res, maxPrice.message);
    const pagination = parsePagination(req.query);
    if (!pagination.ok) return badRequest(res, pagination.message);
    const { limit, offset } = pagination.value;

    const search =
      typeof req.query.search === 'string' && req.query.search.trim() !== ''
        ? req.query.search.trim().toLowerCase()
        : null;

    const db = getDatabase();
    const mapping = await weirdgloop.getItemMapping();
    const statsMap = await marketStore.buildStatsMap(db); // one aggregate scan, not per-item queries
    const runes = resolveRunePrices(mapping);

    // Live quotes feed the spread signal; they are best-effort, so an
    // unavailable feed means no live-derived signal, never a failed screener.
    let liveItems = null;
    try {
      liveItems = (await livePrices.getLatest()).items;
    } catch {
      liveItems = null;
    }
    const snapshotMeta = db
      .prepare("SELECT value FROM market_meta WHERE key = 'last_snapshot'")
      .get();
    const priceAge = snapshotMeta ? snapshotMeta.value : null;

    // Filter first, keeping raw items plus their view-equivalent sort key;
    // sorting these lightweight records costs a fraction of building a full
    // response view per catalogue item, and the views are then built only
    // for the returned page. The ranked list is cached per query (see
    // rankedLists): a later chunk of the same query reuses it.
    const volumeFloor = minVolume.value === undefined ? 0 : minVolume.value;
    const cacheKey = rankedListKey(
      'screener',
      [
        sort,
        direction,
        membersFilter.value,
        signalFilter.value.join(','),
        volumeFloor,
        maxPrice.value === undefined ? '' : maxPrice.value,
        search || ''
      ],
      `${epochOf(mapping)}|${epochOf(statsMap)}|${epochOf(liveItems)}|${runes.nature}|${runes.fire}|${priceAge || ''}`
    );
    let records = readRankedList(cacheKey);
    if (!records) {
      records = [];
      for (const item of mapping) {
        if (!item.name) continue;
        const volume = item.volume || 0;
        // Default 0 = the whole catalogue ("every item"), even never-traded ones.
        if (volume < volumeFloor) continue;
        const price = item.price || 0;
        if (maxPrice.value !== undefined && price > maxPrice.value) continue;
        if (search && !item.name.toLowerCase().includes(search)) continue;
        if (membersFilter.value === 'f2p' && item.members) continue;
        if (membersFilter.value === 'members' && !item.members) continue;
        const stats = statsMap.get(item.id);
        const signals = marketSignals.computeSignals({
          price,
          stats,
          live: liveItems ? liveItems[item.id] || null : null,
          highalch: item.highalch,
          natureRunePrice: runes.nature,
          priceAge
        });
        if (
          signalFilter.value.length > 0 &&
          !marketSignals.matchesSignalFilter(signals, signalFilter.value)
        ) {
          continue;
        }
        records.push({ id: item.id, item, stats, key: screenerSortKey(sort, item, stats, runes), signals });
      }

      sortByKey(records, 'key', direction);
      writeRankedList(cacheKey, records);
    }

    const coverage = db.prepare('SELECT COUNT(DISTINCT day) AS n FROM price_history').get().n;
    const pageRecords = records.slice(offset, offset + limit);
    const statusMap = exchangeStatus.getStatusMap(
      db,
      pageRecords.map((record) => record.id)
    );
    res.json({
      items: pageRecords.map((record) => ({
        ...buildItemView(record.item, record.stats, runes, statusMap),
        signals: record.signals
      })),
      total: records.length,
      limit,
      offset,
      history_coverage: coverage,
      // The labels signal= accepts, in the service's order, so a screen
      // offers exactly the signals this server can filter by.
      signal_labels: marketSignals.SIGNAL_LABELS
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/market/alch — high-alch browsing for EVERY item with an alch
// value. profit = highalch - GE price - runeCost, where runeCost is one
// nature rune plus `fire_runes` fire runes. fire_runes defaults to 0 because
// a fire staff supplies the fire rune for standard spellbook alching; set it
// to 1 when pricing casts made without a staff. Items without a GE price are
// included (price/profit render as null — you can't buy them, but their alch
// value still shows); a rune with no exchange price makes the rune cost and
// every profit built on it null too (unknown, never free);
// min_profit/min_volume only filter when provided.
// sort: profit (default) | highalch | price | profit_pct | volume.
router.get('/alch', async (req, res, next) => {
  try {
    const ALCH_SORTS = {
      profit: 'profit',
      highalch: 'highalch',
      price: 'price',
      profit_pct: 'profitPct',
      volume: 'volume',
      limit: 'limit'
    };
    // Multi-key sort: `sort=volume,profit` sorts primarily by volume with
    // profit breaking ties, in click order. A `-` prefix flips that one key
    // ascending (`sort=volume,-profit`); unsigned keys use `direction`.
    const rawSort =
      req.query.sort === undefined || req.query.sort === '' ? 'profit' : String(req.query.sort);
    const globalDirection = req.query.direction === 'asc' ? 'asc' : 'desc';
    const sortDefs = [];
    const sortNames = [];
    for (const part of rawSort.split(',')) {
      let name = part.trim();
      if (!name) continue;
      let direction = globalDirection;
      if (name.startsWith('-')) {
        direction = direction === 'asc' ? 'desc' : 'asc';
        name = name.slice(1).trim();
      }
      if (!name || !Object.prototype.hasOwnProperty.call(ALCH_SORTS, name)) {
        return badRequest(
          res,
          `sort must be one of ${Object.keys(ALCH_SORTS).join('|')} (comma-separated, '-' prefix = ascending)`
        );
      }
      if (sortNames.includes(name)) continue; // dedupe: first occurrence wins
      if (sortDefs.length >= 4) break; // cap compound sorts
      sortDefs.push({ key: ALCH_SORTS[name], direction });
      sortNames.push(name);
    }
    if (sortDefs.length === 0) {
      sortDefs.push({ key: ALCH_SORTS.profit, direction: 'desc' });
      sortNames.push('profit');
    }

    const fireRunes = parseIntParam(req.query.fire_runes, 'fire_runes', { min: 0 });
    if (!fireRunes.ok) return badRequest(res, fireRunes.message);
    const minProfit = parseIntParam(req.query.min_profit, 'min_profit', {
      min: -1000000000,
      allowNegative: true
    });
    if (!minProfit.ok) return badRequest(res, minProfit.message);
    const minVolume = parseIntParam(req.query.min_volume, 'min_volume', { min: 0 });
    if (!minVolume.ok) return badRequest(res, minVolume.message);
    const membersFilter = parseMembersFilter(req.query);
    if (!membersFilter.ok) return badRequest(res, membersFilter.message);
    const pagination = parsePagination(req.query);
    if (!pagination.ok) return badRequest(res, pagination.message);
    const { limit, offset } = pagination.value;

    const search =
      typeof req.query.search === 'string' && req.query.search.trim() !== ''
        ? req.query.search.trim().toLowerCase()
        : null;

    const mapping = await weirdgloop.getItemMapping();
    const runes = resolveRunePrices(mapping);
    const fireRuneCount = fireRunes.value === undefined ? 0 : fireRunes.value;
    // A cost that needs a rune with no known price is unknown, never a
    // partial sum: the fire price matters only when fire runes are counted.
    const runeCost =
      runes.nature === null || (fireRuneCount > 0 && runes.fire === null)
        ? null
        : runes.nature + (runes.fire || 0) * fireRuneCount;
    // No default profit floor — every alchable item shows unless the caller
    // explicitly asks for one (null-profit items drop out when a floor is set).
    const profitFloor = minProfit.value === undefined ? null : minProfit.value;
    const volumeFloor = minVolume.value === undefined ? 0 : minVolume.value;

    // The ranked list is cached per query (see rankedLists): a later chunk of
    // the same query reuses it. The normalized sort definitions carry both the
    // keys and their directions, so `sort=volume,-profit` and its spelling
    // variants share one entry while a different ranking never does.
    const cacheKey = rankedListKey(
      'alch',
      [
        sortDefs.map(({ key, direction }) => `${key}:${direction}`).join(','),
        fireRuneCount,
        profitFloor === null ? '' : profitFloor,
        volumeFloor,
        membersFilter.value,
        search || ''
      ],
      `${epochOf(mapping)}|${runes.nature}|${runes.fire}`
    );
    let items = readRankedList(cacheKey);
    if (!items) {
      items = [];
      for (const item of mapping) {
        if (!item.name || !(item.highalch > 0)) continue;
        const price = item.price || 0;
        const volume = item.volume || 0;
        if (volume < volumeFloor) continue;
        if (search && !item.name.toLowerCase().includes(search)) continue;
        if (membersFilter.value === 'f2p' && item.members) continue;
        if (membersFilter.value === 'members' && !item.members) continue;

        const hasPrice = price > 0;
        const profit = hasPrice && runeCost !== null ? item.highalch - price - runeCost : null;

        if (profitFloor !== null && (profit === null || profit < profitFloor)) continue;

        // Keep the raw item plus the view-equivalent values the sort keys
        // need (profit here, the sorted-on fields below) — the response view
        // itself is built only for the returned page.
        const record = { id: item.id, item, profit };
        for (const { key } of sortDefs) {
          if (!(key in record)) record[key] = ALCH_KEY_OF[key](item, profit);
        }
        items.push(record);
      }

      sortByKeys(items, sortDefs);
      writeRankedList(cacheKey, items);
    }

    const pageRecords = items.slice(offset, offset + limit);
    const statusMap = exchangeStatus.getStatusMap(
      getDatabase(),
      pageRecords.map((record) => record.id)
    );
    res.json({
      items: pageRecords.map((record) => buildAlchView(record.item, runeCost, record.profit, statusMap)),
      natureRunePrice: runes.nature,
      fireRunePrice: runes.fire,
      fireRunes: fireRuneCount,
      sort: sortNames.join(','),
      direction: globalDirection,
      total: items.length,
      limit,
      offset
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/market/flips — the flip finder (Goal 6, part 1): rank the
// tradeable catalogue by after-tax profit per 4-hour buy-limit window, from
// the already-cached reported-trade snapshots and the catalogue's wiki-stated
// buy limits. A flip buys at the instant-sell price and sells at the
// instant-buy price; the Grand Exchange sale tax (services/geTax.js) comes
// off the sale. services/flipFinder.js evaluates each item and excludes —
// with a labelled reason — anything without a stored buy limit, a quote side
// or a positive quote price; ranked items carry thin/erratic/stale risk
// labels and a fill-time estimate per side. Read-only: it starts no upstream
// work beyond the shared snapshot refresh any consumer triggers, and a
// snapshot failure answers 502/504 like GET /api/prices/live.
const FLIP_SORTS = {
  window_profit: 'window_profit',
  margin: 'margin_per_item',
  margin_pct: 'margin_pct'
};

router.get('/flips', async (req, res, next) => {
  try {
    const sort = req.query.sort === undefined || req.query.sort === '' ? 'window_profit' : String(req.query.sort);
    // Own keys only: `sort in FLIP_SORTS` would accept Object.prototype names
    // (constructor, toString, ...) and sort on a key no record has.
    if (!Object.prototype.hasOwnProperty.call(FLIP_SORTS, sort)) {
      return badRequest(res, `sort must be one of ${Object.keys(FLIP_SORTS).join('|')}`);
    }
    const direction = req.query.direction === undefined ? 'desc' : String(req.query.direction);
    if (direction !== 'asc' && direction !== 'desc') {
      return badRequest(res, 'direction must be asc or desc');
    }
    const membersFilter = parseMembersFilter(req.query);
    if (!membersFilter.ok) return badRequest(res, membersFilter.message);
    const pagination = parsePagination(req.query);
    if (!pagination.ok) return badRequest(res, pagination.message);
    const { limit, offset } = pagination.value;

    const [latest, avg5m, avg1h] = await Promise.all([
      livePrices.getLatest(),
      livePrices.getAverages('5m'),
      livePrices.getAverages('1h')
    ]);
    const now = Date.now();
    // The response is as fresh as its stalest snapshot, each against its own
    // endpoint's interval (same rule as /live).
    const fetchedAtMs = Math.min(
      Date.parse(latest.fetchedAt),
      Date.parse(avg5m.fetchedAt),
      Date.parse(avg1h.fetchedAt)
    );

    const mapping = await weirdgloop.getItemMapping();
    const itemById = new Map(mapping.map((item) => [item.id, item]));

    const records = [];
    const excluded = [];
    const excludedCounts = {};
    for (const reason of flipFinder.EXCLUSION_REASONS) excludedCounts[reason] = 0;

    for (const item of mapping) {
      if (!item.name) continue;
      if (membersFilter.value === 'f2p' && item.members) continue;
      if (membersFilter.value === 'members' && !item.members) continue;
      const result = flipFinder.evaluateFlip(item, {
        latestEntry: latest.items[item.id] || null,
        avg5mEntry: avg5m.items[item.id] || null,
        avg1hEntry: avg1h.items[item.id] || null,
        now
      });
      if (result.ok) {
        records.push(result.record);
      } else {
        excludedCounts[result.reason] += 1;
        // The counts stay exact; the list itself is capped (the ranked list
        // is the deliverable — the excluded names only demonstrate why).
        if (excluded.length < flipFinder.EXCLUDED_CAP) {
          excluded.push({ id: item.id, name: item.name, reason: result.reason });
        }
      }
    }

    sortByKeys(records, [{ key: FLIP_SORTS[sort], direction }]);
    const pageRecords = records.slice(offset, offset + limit);

    res.json({
      items: pageRecords.map((record) => {
        const item = itemById.get(record.id);
        return {
          ...record,
          icon: getIconUrl(item ? item.icon : null, record.name),
          wiki_url: record.name ? pageUrl(record.name) : null
        };
      }),
      total: records.length,
      limit,
      offset,
      sort,
      direction,
      excluded_counts: excludedCounts,
      excluded_total: flipFinder.EXCLUSION_REASONS.reduce(
        (sum, reason) => sum + excludedCounts[reason],
        0
      ),
      excluded,
      // Snapshot meta, the same shape and staleness rule as
      // GET /api/prices/live and /api/market/offer_hint: the response is as
      // fresh as its stalest snapshot.
      source: 'reported-trades',
      fetchedAt: new Date(fetchedAtMs).toISOString(),
      stale:
        livePrices.isStale('latest', latest.fetchedAt) ||
        livePrices.isStale('5m', avg5m.fetchedAt) ||
        livePrices.isStale('1h', avg1h.fetchedAt),
      asOf: new Date(now).toISOString(),
      blocks: {
        '5m': { block_time: avg5m.blockTime, fetched_at: avg5m.fetchedAt },
        '1h': { block_time: avg1h.blockTime, fetched_at: avg1h.fetchedAt }
      },
      assumptions: {
        margin:
          'Buy at the instant-sell price (instant_sell) and sell at the instant-buy price (instant_buy); the Grand Exchange sale tax (2% of the sale, rounded down per item; under 50 gp and bonds exempt) comes off the sale. Figures are estimates from reported trades, not offers that are guaranteed to fill.',
        quantity: "The item's wiki-stated 4-hour Grand Exchange buy limit.",
        fill:
          'Limit ÷ recent reported volume per hour per side (the 5-minute block scaled to an hour, or the 1-hour block, whichever is higher).',
        risks: `thin: a side cannot fill the limit within ${flipFinder.THIN_WINDOW_HOURS} hours at recent volume (or its volume is unknown); erratic: a block average disagrees with the instant quote by more than ${Math.round(
          flipFinder.ERRATIC_FRACTION * 100
        )}%; stale: a side last traded more than ${flipFinder.STALE_SECONDS / 60} minutes ago.`,
        window: 'One Grand Exchange buy-limit window: 4 hours.'
      }
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/market/history/:itemId — stored daily points. Triggers an
// opportunistic 90d backfill fire-and-forget; the response reflects what is
// already stored.
//
// ?days=N (1..400) asks for a range instead of the legacy last-90 view: the
// served series is the app's own history over the last N UTC days, hourly
// archive rows where part 1 captured them (services/liveArchive.js's reader),
// daily rows for the days it did not (inside the wiki's 90-day window the
// backfill can fill those from upstream), and an explicit gap label for days
// with neither. Each point carries its kind and age; the overlays run over
// the served series through the unchanged chart statistics.
router.get('/history/:itemId', async (req, res, next) => {
  try {
    // Digits only: parseInt let '4151abc' serve item 4151's stored series.
    const itemId = parseIdParam(req.params.itemId);
    if (itemId === null || itemId <= 0) {
      return res.status(404).json({ error: { message: 'Item not found', status: 404 } });
    }

    // Stored first (issue #562): the app's own stores — the daily rows and
    // the captured archive — decide whether the id is answerable, and their
    // rows serve whether or not the catalogue is reachable (a fresh boot with
    // upstream trouble included). The catalogue is only a naming aid here,
    // read from the warm cache without ever starting a fetch; the name is
    // null when it has not been fetched yet or lacks the id. The 404 keeps
    // only today's healthy-catalogue shape: an id nobody holds and the warm
    // catalogue does not know.
    const db = getDatabase();
    const catalogue = weirdgloop.getItemMappingCached();
    const item = Array.isArray(catalogue)
      ? catalogue.find((entry) => entry.id === itemId)
      : null;
    const hasStored =
      marketStore.countStoredDays(db, itemId) > 0 || liveArchive.hasRows(db, itemId);
    if (!hasStored && !item) {
      return res.status(404).json({ error: { message: 'Item not found', status: 404 } });
    }

    const days = parseIntParam(req.query.days, 'days', {
      min: 1,
      max: marketHistory.RANGE_MAX_DAYS
    });
    if (!days.ok) return badRequest(res, days.message);

    marketStore.backfillItem(db, itemId).catch(() => {
      // Backfill is best-effort; the stored series is served either way.
    });

    if (days.value === undefined) {
      // A stored 0-price day is an unknown-price day, not a quote at 0 — the
      // rule #921 gave the Screener's stats, applied to this chart (issue
      // #943): the served points are the priced rows only, and the overlays
      // run over the same priced series, so the index alignment the chart
      // zips on holds. days_stored keeps counting every stored row.
      //
      // The read reaches the store's whole depth (issue #1017): the 200-day
      // average needs 200 priced points before the window's first point, so a
      // full 90-point window needs 289 *priced* rows. A fixed 289-row read
      // would fall short whenever an unknown-price day sat among the newest
      // rows, even with plenty of priced rows behind it. Filter first, slice
      // after.
      const daysStored = marketStore.countStoredDays(db, itemId);
      const series = marketStore.getHistory(db, itemId, daysStored).filter(chartStats.isPriced);
      const points = series.slice(-90);
      const overlaysRaw = chartStats.buildOverlays(series);
      const overlays = {
        ma30: overlaysRaw.ma30.slice(-points.length),
        ma90: overlaysRaw.ma90.slice(-points.length),
        ma200: overlaysRaw.ma200.slice(-points.length),
        median90: overlaysRaw.median90.slice(-points.length)
      };
      return res.json({
        itemId,
        name: item ? item.name : null,
        days: points.length,
        points,
        days_stored: daysStored,
        overlays
      });
    }

    const now = Date.now();
    const toDay = new Date(now).toISOString().slice(0, 10);
    const fromDay = new Date(now - (days.value - 1) * 86400000).toISOString().slice(0, 10);
    const from = `${fromDay}T00:00:00.000Z`;
    const to = new Date(now).toISOString();

    // The stored daily rows: getHistory takes the newest rows, and one row
    // per day means `days + 1` newest rows always cover the drawn window.
    // They are read once at the overlay series' deeper depth (the warm-up
    // below reaches OVERLAY_WARMUP_DAYS before the window) and filtered per
    // use, so the two series never see different rows.
    const storedDailyRows = marketStore.getHistory(
      db,
      itemId,
      days.value + 1 + marketHistory.OVERLAY_WARMUP_DAYS
    );
    const dailyRows = storedDailyRows.filter((row) => row.day >= fromDay && row.day <= toDay);
    // The archive half is bounded (issue #573): a range within the default
    // window serves every hourly row (guarded at the capture's hourly worst
    // case), a longer range answers one point per day — the day's newest
    // capture — so a dense item's response holds a documented constant of
    // points instead of the window's whole hourly read. buildRange is
    // unchanged: every covered day stays covered, so gap labels and the
    // overlay series match the unbounded read.
    const archiveRows =
      days.value <= marketHistory.RANGE_HOURLY_DAYS
        ? liveArchive.getSeries(db, itemId, { from, to, limit: marketHistory.RANGE_HOURLY_LIMIT })
        : liveArchive.getSeriesPerDay(db, itemId, { from, to });
    const { points, gaps } = marketHistory.buildRange({
      dailyRows,
      archiveRows,
      fromDay,
      toDay,
      now
    });

    // The overlays are counted in stored UTC days, never in served points
    // (issue #1237): on an hourly range a point-count window under the
    // "30-day MA" label spans about 30 hours, because the served series
    // holds up to 24 captures a day. The overlay input is one point per
    // stored UTC day — the long ranges' own downsampling — over a span
    // warmed OVERLAY_WARMUP_DAYS days before the drawn one, so the
    // 30/90/200-day averages and the 90-day median fill at the window's
    // first point when stored history reaches back that far (the legacy view
    // reads the store's whole depth for the same reason). buildOverlays runs
    // over that series unchanged — its windows count stored days there — and
    // the values are mapped onto the served points by day: every capture of
    // a day carries its day's overlay value, and the arrays stay
    // index-aligned with the points.
    const overlayFromDay = marketHistory.overlayWindowStart(fromDay);
    const overlaySeries = marketHistory.buildRange({
      dailyRows: storedDailyRows.filter((row) => row.day >= overlayFromDay && row.day <= toDay),
      archiveRows: liveArchive.getSeriesPerDay(db, itemId, {
        from: `${overlayFromDay}T00:00:00.000Z`,
        to
      }),
      fromDay: overlayFromDay,
      toDay,
      now
    }).points;
    const overlays = marketHistory.alignOverlaysToPoints(
      points,
      overlaySeries,
      chartStats.buildOverlays(overlaySeries)
    );

    return res.json({
      itemId,
      name: item ? item.name : null,
      range: { days: days.value, from, to },
      points,
      days_stored: marketStore.countStoredDays(db, itemId),
      overlays,
      gaps,
      sources: marketHistory.describeSources(points, { fromDay, toDay })
    });
  } catch (error) {
    next(error);
  }
});

// --- Dashboard summary lists (Goal 5) --------------------------------------
//
// The summary's market-overview lists are built only from what the app already
// holds: the catalogue's guide prices, the stored daily history
// (marketStore.buildStatsMap), the live feed's reported averages/volumes and
// their own timestamps. The named windows and thresholds below are pinned by
// backend/test/marketSummary.test.js.

const SUMMARY_MOST_TRADED_LIMIT = 100;
const SUMMARY_MOVERS_LIMIT = 10;
const SUMMARY_ANOMALY_LIMIT = 10;
const SUMMARY_MOVER_MIN_DAYS = 2;
// Volume anomalies compare the live 1-hour volume with the stored mean daily
// volume converted to an hour (a day has 24), so both figures share a unit;
// at or above twice that hourly equivalent is the anomaly. Fewer than three
// stored days is not enough history to call anything average.
const SUMMARY_ANOMALY_RATIO = 2;
const SUMMARY_ANOMALY_MIN_DAYS = 3;

function ageSeconds(at) {
  if (!at) return null;
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.round((Date.now() - ms) / 1000));
}

// One response figure with its kind (which source family) and age (that
// source's own timestamp: a stored UTC day or a live ISO block time).
function summaryFigure(value, kind, at) {
  return {
    value: value === undefined ? null : value,
    kind,
    age: { at: at || null, age_seconds: ageSeconds(at) }
  };
}

const STORED_GUIDE_KIND = 'guide price (daily, stored)';

function summaryIdentity(item) {
  return {
    id: item.id,
    name: item.name,
    icon: getIconUrl(item.icon, item.name),
    wiki_url: item.name ? pageUrl(item.name) : null
  };
}

function buildMostTradedView(item, stats) {
  return {
    ...summaryIdentity(item),
    trailing_volume: summaryFigure(
      round2(stats.avgVolume),
      'stored daily volume (mean over window)',
      stats.latestDay
    ),
    total_volume: summaryFigure(
      stats.totalVolume,
      'stored daily volume (sum over window)',
      stats.latestDay
    ),
    window: { days: stats.days, from_day: stats.firstDay, to_day: stats.latestDay }
  };
}

function buildGuideMoverView(item, stats, pct) {
  return {
    ...summaryIdentity(item),
    // The end quotes are dated with their own priced days
    // (firstPriceDay/lastPriceDay), never with the stored window's ends: a
    // stored 0-price day inside the window is unknown, not a day at 0.
    change_pct: summaryFigure(pct, 'derived: (last - first) / first', stats.lastPriceDay),
    direction: pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat',
    window: { days: stats.days, from_day: stats.firstDay, to_day: stats.latestDay },
    first: summaryFigure(stats.firstPrice, STORED_GUIDE_KIND, stats.firstPriceDay),
    last: summaryFigure(stats.lastPrice, STORED_GUIDE_KIND, stats.lastPriceDay)
  };
}

// Mid of the two reported sides; a missing side is not a 0 quote.
function liveMid(entry) {
  if (!entry) return null;
  const { buy, sell } = entry;
  if (!Number.isFinite(buy) || !Number.isFinite(sell) || buy <= 0 || sell <= 0) return null;
  return (buy + sell) / 2;
}

function liveVolume(entry) {
  if (!entry) return null;
  const buy = entry.buyVolume;
  const sell = entry.sellVolume;
  if (!Number.isFinite(buy) && !Number.isFinite(sell)) return null;
  return (Number.isFinite(buy) ? buy : 0) + (Number.isFinite(sell) ? sell : 0);
}

function buildLiveMoverView(item, five, hour, pct) {
  const fiveAt = five.blockTime || five.fetchedAt;
  const hourAt = hour.blockTime || hour.fetchedAt;
  return {
    ...summaryIdentity(item),
    change_pct: summaryFigure(pct, 'derived: (5m mid - 1h mid) / 1h mid', fiveAt),
    direction: pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat',
    avg_5m: summaryFigure(liveMid(five.items[item.id]), 'live reported average (5m, buy/sell mid)', fiveAt),
    avg_1h: summaryFigure(liveMid(hour.items[item.id]), 'live reported average (1h, buy/sell mid)', hourAt)
  };
}

function buildVolumeAnomalyView(item, stats, volume, ratio, liveAt) {
  return {
    ...summaryIdentity(item),
    live_volume_1h: summaryFigure(volume, 'live reported volume (1h, buy+sell)', liveAt),
    stored_avg_daily_volume: summaryFigure(
      round2(stats.avgVolume),
      'stored daily volume average',
      stats.latestDay
    ),
    stored_avg_hourly_volume: summaryFigure(
      round2(stats.avgVolume / 24),
      'stored daily average / 24',
      stats.latestDay
    ),
    ratio: summaryFigure(ratio, 'live 1h volume / stored hourly equivalent', liveAt),
    threshold: SUMMARY_ANOMALY_RATIO,
    window: { days: stats.days, from_day: stats.firstDay, to_day: stats.latestDay }
  };
}

// GET /api/market/summary — dashboard digest: busiest items, the strongest
// 30d-average deviations among liquid items, the four market-overview lists
// (most traded, movers by guide price, movers by live trades, volume
// anomalies), the last snapshot time, and how far the bootstrap history
// backfill has progressed.
router.get('/summary', async (req, res, next) => {
  try {
    const db = getDatabase();
    const mapping = await weirdgloop.getItemMapping();
    const statsMap = await marketStore.buildStatsMap(db);

    // Rank raw items on the values the views would carry (volume, and the
    // round2'd 30d deviation for deals), keeping the exact former order —
    // round2 ties resolve by id — then build the 10 returned views.
    const named = mapping.filter((item) => item.name);
    const statsOf = (item) => statsMap.get(item.id) || EMPTY_STATS;

    const mostActive = [...named]
      .sort((a, b) => (b.volume || 0) - (a.volume || 0) || a.id - b.id)
      .slice(0, 5);

    const potentialDeals = named
      .filter(
        (item) => (item.volume || 0) >= 500 && statsOf(item).deviation30dPct !== null
      )
      .map((item) => ({ item, deviation30dPct: round2(statsOf(item).deviation30dPct) }))
      .sort((a, b) => b.deviation30dPct - a.deviation30dPct || a.item.id - b.item.id)
      .slice(0, 5)
      .map((deal) => deal.item);

    const refresh = marketStore.getLastSnapshot(db);

    // The new lists rank lightweight records (id + stats + one sort key) and
    // build their views only for the returned rows, never per catalogue item
    // (the #272 pattern). The id index resolves a stored row to its item
    // once, so there is no per-row search through the mapping.
    const itemById = new Map(named.map((item) => [item.id, item]));

    // Most traded: the trailing mean daily volume from the own store (not the
    // live feed), so it stays truthful offline. The mean, not the sum, keeps
    // an item with 90 stored days comparable to one with 3.
    const mostTraded = [];
    for (const [id, stats] of statsMap) {
      const item = itemById.get(id);
      if (!item || !(stats.avgVolume > 0)) continue;
      mostTraded.push({ id, item, stats, key: stats.avgVolume });
    }
    mostTraded.sort((a, b) => b.key - a.key || a.id - b.id);

    // Guide movers: the stored window's first and last priced guide quotes —
    // the nearest real quotes past any stored 0-price day (a day with volume
    // but no price), each dated with its own priced day, not the window's
    // ends — ranked by the absolute percentage change so the largest rises
    // and falls both surface (the row keeps the signed pct and its
    // direction). A window with fewer than two days, or without a priced
    // quote at one end, has no percentage to state.
    const guideMovers = [];
    for (const [id, stats] of statsMap) {
      const item = itemById.get(id);
      if (!item || stats.days < SUMMARY_MOVER_MIN_DAYS) continue;
      if (!(stats.firstPrice > 0) || !(stats.lastPrice > 0)) continue;
      const pct = ((stats.lastPrice - stats.firstPrice) / stats.firstPrice) * 100;
      if (pct === 0) continue; // unchanged is not a mover
      guideMovers.push({ id, item, stats, pct, key: Math.abs(pct) });
    }
    guideMovers.sort((a, b) => b.key - a.key || a.id - b.id);

    // Live averages are best-effort, exactly like the screener's live quotes:
    // an unavailable feed means no live-derived list, never a failed summary.
    let fiveMin = null;
    let hour = null;
    try {
      fiveMin = await livePrices.getAverages('5m');
    } catch {
      fiveMin = null;
    }
    try {
      hour = await livePrices.getAverages('1h');
    } catch {
      hour = null;
    }

    // Live movers: the 5-minute average against the 1-hour average, both sides
    // present; the feed's own block times are the figures' ages.
    const liveMovers = [];
    if (fiveMin && hour) {
      for (const [id, five] of Object.entries(fiveMin.items)) {
        const item = itemById.get(Number(id));
        if (!item) continue;
        const mid5 = liveMid(five);
        const mid1h = liveMid(hour.items[id]);
        if (mid5 === null || mid1h === null || mid1h <= 0) continue;
        const pct = ((mid5 - mid1h) / mid1h) * 100;
        if (pct === 0) continue;
        liveMovers.push({ id: item.id, item, pct, key: Math.abs(pct) });
      }
      liveMovers.sort((a, b) => b.key - a.key || a.id - b.id);
    }

    // Volume anomalies: the latest live 1h volume against the stored mean
    // daily volume per hour. Not enough stored history means not flagged.
    const anomalies = [];
    if (hour) {
      for (const [id, entry] of Object.entries(hour.items)) {
        const item = itemById.get(Number(id));
        const stats = item ? statsMap.get(item.id) : null;
        if (!item || !stats || stats.days < SUMMARY_ANOMALY_MIN_DAYS) continue;
        if (!(stats.avgVolume > 0)) continue;
        const volume = liveVolume(entry);
        if (volume === null) continue;
        const ratio = volume / (stats.avgVolume / 24);
        if (ratio < SUMMARY_ANOMALY_RATIO) continue;
        anomalies.push({
          id: item.id,
          item,
          stats,
          volume,
          ratio,
          key: ratio,
          liveAt: hour.blockTime || hour.fetchedAt
        });
      }
      anomalies.sort((a, b) => b.key - a.key || a.id - b.id);
    }

    // One status lookup for both ranked lists (services/exchangeStatus.js):
    // items absent from the table answer exchange_status null.
    const statusMap = exchangeStatus.getStatusMap(
      db,
      [...mostActive, ...potentialDeals].map((item) => item.id)
    );

    res.json({
      most_active: mostActive.map((item) =>
        buildItemView(item, statsMap.get(item.id), undefined, statusMap)
      ),
      potential_deals: potentialDeals.map((item) =>
        buildItemView(item, statsMap.get(item.id), undefined, statusMap)
      ),
      most_traded: mostTraded
        .slice(0, SUMMARY_MOST_TRADED_LIMIT)
        .map((record) => buildMostTradedView(record.item, record.stats)),
      movers_guide: guideMovers
        .slice(0, SUMMARY_MOVERS_LIMIT)
        .map((record) => buildGuideMoverView(record.item, record.stats, record.pct)),
      movers_live: liveMovers
        .slice(0, SUMMARY_MOVERS_LIMIT)
        .map((record) => buildLiveMoverView(record.item, fiveMin, hour, record.pct)),
      volume_anomalies: anomalies
        .slice(0, SUMMARY_ANOMALY_LIMIT)
        .map((record) =>
          buildVolumeAnomalyView(
            record.item,
            record.stats,
            record.volume,
            record.ratio,
            record.liveAt
          )
        ),
      refresh,
      backfill: backfill.getProgress(db)
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/market/indexes - the six wiki Grand Exchange market indexes with
// their day change. Answered from the cache the poller keeps warm. The
// service refreshes only what is due (a cold cache, a price the feed has not
// answered — a fetched-null price holds for the refresh interval (#1238), a
// series past its TTL or back-off), and a read landing mid-refresh waits for
// it, so a read never starts a second refresh. One degraded series marks
// that index stale instead of failing the whole answer: only an empty cache
// can turn a refresh failure into 502/504.
router.get('/indexes', async (req, res, next) => {
  try {
    await marketIndexes.refreshIndexes();
    const data = marketIndexes.getCachedIndexes();
    res.json({
      source: 'RuneScape Wiki: Grand Exchange Market Watch',
      kind: 'wiki index (daily guide prices)',
      fetched_at: data ? data.fetched_at : null,
      indexes: data ? data.indexes : []
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/market/status - how fresh the app's prices are, for the status
// chip in the shell's footer (and a page's own chip when its figures are
// older). Three facts, each a plain read of what is already recorded:
// - last_snapshot:     when the hourly market snapshot last stored rows
//                      (market_meta, so it survives a restart);
// - last_live_prices:  when the reported-trade feed was last fetched
//                      successfully;
// - last_guide_prices: when the item catalogue — the wiki's guide prices —
//                      was last fetched successfully;
// - last_archive_capture_attempt / last_archive_capture: when the hourly
//                      live-price archive capture last started and last
//                      succeeded (services/liveArchive.js);
// - archive_capture_failed_at: when that capture last failed, cleared by its
//                      next success;
// - last_refresh_failed: the latest attempt of any of them failed and
//                      nothing has succeeded since.
// Plus the archive's coverage (issue #1475): `archive` — { rows, items,
// first_captured_at, last_captured_at, span_days } from
// liveArchive.getCoverage, four indexed reads over live_price_archive — so
// how far back the archive reaches can be read off the app (the footer
// chip's tooltip and the Settings page's data section say it in words).
// Every answer is a plain read of what is already recorded. A read never
// starts a refresh (the vision: reads stay read-only): it goes nowhere near
// getItemMapping, getSnapshot, refreshIndexes or the archive capture, so it
// makes no upstream call however cold or stale the caches are.
router.get('/status', (req, res, next) => {
  try {
    const live = livePrices.getStatus();
    const catalogue = weirdgloop.getCatalogueState();
    const pollerStatus = poller.getStatus();
    const archive = liveArchive.getStatus();
    res.json({
      last_snapshot: marketStore.getLastSnapshot(getDatabase()),
      last_live_prices: live.lastFetchAt,
      last_guide_prices:
        catalogue.fetchedAt === null ? null : new Date(catalogue.fetchedAt).toISOString(),
      last_archive_capture_attempt: archive.lastAttemptAt,
      last_archive_capture: archive.lastSuccessAt,
      archive_capture_failed_at: archive.failedAt,
      archive: liveArchive.getCoverage(getDatabase()),
      last_refresh_failed:
        live.failed.length > 0 ||
        catalogue.failed ||
        pollerStatus.snapshot_failed_at !== null ||
        pollerStatus.indexes_failed_at !== null ||
        archive.failedAt !== null
    });
  } catch (error) {
    next(error);
  }
});

// --- Curated price tables (Goal 5, part 1) ---------------------------------
//
// Jagex's Grand Exchange catalogue categories as a membership store: the
// harvest (geCatalogueHarvest, started only on POST /api/market/tables/
// harvest and in the startup refresh) walks every documented category and
// stores one (category_id, item_id, name, members) row per membership. The
// routes below serve what is on disk and join the item catalogue's prices
// per request — prices are never stored.

// A guide price's kind and age (same decoration as routes/calculators.js):
// the catalogue is the app's existing price source; its fetch time is the
// age of the snapshot, and the wiki's guide prices themselves are daily.
function priceMeta(fetchedAt) {
  const fetched = Number.isFinite(fetchedAt) ? fetchedAt : null;
  return {
    kind: 'guide price (daily)',
    fetched_at: fetched === null ? null : new Date(fetched).toISOString(),
    age_seconds: fetched === null ? null : Math.max(0, Math.round((Date.now() - fetched) / 1000))
  };
}

function normaliseStaticEntry(entry) {
  if (entry === null || entry === undefined) return { item_id: null, name: null };
  if (typeof entry === 'number') return { item_id: entry, name: null };
  if (typeof entry === 'string') return { item_id: null, name: entry };
  if (typeof entry === 'object') {
    const item_id =
      entry.item_id !== undefined ? entry.item_id : entry.id !== undefined ? entry.id : null;
    const name = entry.name !== undefined ? entry.name : entry.title !== undefined ? entry.title : null;
    return { item_id, name };
  }
  return { item_id: null, name: null };
}

function listBossTables(db) {
  // monsters holds one row per infobox version (schema 010: identity is
  // (page_name, version_anchor)), so a multi-version page yields several
  // DISTINCT (page_name, name) pairs that would all map to the same
  // boss:<slug> id. One entry per page: dedupe by page_name. The table
  // represents the whole page, so it is named after the page title (issue
  // #769) — a version named exactly as the page keeps that name, but an
  // arbitrary version's label ("... (Hard)") never becomes the table's.
  const seen = new Map();
  for (const row of db
    .prepare(
      'SELECT page_name, name, version_anchor FROM monsters ORDER BY page_name, version_anchor'
    )
    .all()) {
    const kept = seen.get(row.page_name);
    if (!kept || (kept.name !== kept.page_name && row.name === row.page_name)) {
      seen.set(row.page_name, row);
    }
  }
  const rows = [...seen.values()];
  const pages =
    rows.length > 0
      ? rows
      : db.prepare('SELECT DISTINCT page_name FROM monster_drops ORDER BY page_name').all().map((r) => ({
          page_name: r.page_name,
          name: r.page_name
        }));
  const counts = new Map(
    db
      .prepare('SELECT page_name, COUNT(DISTINCT item_name) AS n FROM monster_drops GROUP BY page_name')
      .all()
      .map((r) => [r.page_name, r.n])
  );
  // pages is in page-name order, so the first colliding name keeps the plain
  // 64-character slug and the later ones get a hash suffix (issue #685).
  const takenSlugs = new Set();
  return pages.map((m) => {
    const slug = uniqueSlug(m.page_name, takenSlugs);
    return {
      id: 'boss:' + slug,
      name: m.page_name || m.name,
      item_count: counts.get(m.page_name) || 0,
      _page_name: m.page_name
    };
  });
}

// One curated table per Archaeology collection in the harvested store
// (schema 017). Serves stored rows only: an unharvested store contributes
// no tables, and a read never starts the harvest — that stays the
// archaeology area's POST /harvest and the startup refresh.
function listCollectionTables(db) {
  const rows = db
    .prepare('SELECT page_name, name FROM archaeology_collections ORDER BY page_name')
    .all();
  const counts = new Map(
    db
      .prepare(
        'SELECT collection_page_name, COUNT(*) AS n FROM archaeology_collection_artefacts GROUP BY collection_page_name'
      )
      .all()
      .map((r) => [r.collection_page_name, r.n])
  );
  // rows is in page-name order: first colliding name keeps the plain slug,
  // later ones get a hash suffix (issue #685).
  const takenSlugs = new Set();
  return rows.map((m) => {
    const slug = uniqueSlug(m.page_name, takenSlugs);
    return {
      id: 'collection:' + slug,
      name: m.name || m.page_name,
      item_count: counts.get(m.page_name) || 0,
      _page_name: m.page_name
    };
  });
}

// The boss and collection lists change only when a harvest lands, so they
// are built once and reused across requests instead of rescanning monsters,
// monster_drops and the archaeology store on every read (issue #593), and
// the GE category membership counts are cached the same way (issue #724).
// The stamp pairs the source tables' row counts with the store's own
// harvest_meta timestamp — the same harvest-status gating the harvests
// themselves use. The counts catch a harvest (or a test's direct write)
// that adds, removes or renumbers rows, cheaply: no ordered scan, no rows
// into JavaScript. The timestamp (drops_last_harvest /
// archaeology_last_harvest / ge_catalogue_last_harvest, re-stamped on every
// successful run) catches a harvest that renames pages or moves members
// without moving the counts. The stores' only writers are their harvests,
// which always re-stamp on completion; a direct write that swaps content
// without moving the counts must re-stamp the same way (the cache tests
// model this). The cached arrays are shared by GET /tables and
// GET /tables/:slug and the cached count map by GET /tables, and all are
// read-only — consumers build their own rows from them and never mutate the
// cache.
let bossTablesCache = null;
let collectionTablesCache = null;
let geCategoryCountsCache = null;

function harvestMetaValue(db, key) {
  const row = db.prepare('SELECT value FROM harvest_meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

function bossTablesStamp(db) {
  const monsters = db.prepare('SELECT COUNT(*) AS n FROM monsters').get().n;
  const drops = db.prepare('SELECT COUNT(*) AS n FROM monster_drops').get().n;
  return `${monsters}:${drops}:${harvestMetaValue(db, 'drops_last_harvest') || ''}`;
}

function collectionTablesStamp(db) {
  const collections = db.prepare('SELECT COUNT(*) AS n FROM archaeology_collections').get().n;
  const artefacts = db
    .prepare('SELECT COUNT(*) AS n FROM archaeology_collection_artefacts')
    .get().n;
  return `${collections}:${artefacts}:${harvestMetaValue(db, 'archaeology_last_harvest') || ''}`;
}

function listBossTablesCached(db) {
  const stamp = bossTablesStamp(db);
  if (!bossTablesCache || bossTablesCache.stamp !== stamp) {
    bossTablesCache = { stamp, tables: listBossTables(db) };
  }
  return bossTablesCache.tables;
}

function listCollectionTablesCached(db) {
  const stamp = collectionTablesStamp(db);
  if (!collectionTablesCache || collectionTablesCache.stamp !== stamp) {
    collectionTablesCache = { stamp, tables: listCollectionTables(db) };
  }
  return collectionTablesCache.tables;
}

// Per-category membership counts for the tables list (issue #724): the
// GROUP BY only decorates the 51 category entries and scans the whole store,
// so it runs once per catalogue and the map is served from memory after
// that. geCatalogueHarvest is the store's only writer and re-stamps
// ge_catalogue_last_harvest after every successful sweep, so the timestamp
// alone identifies a catalogue; the row count keeps the same stamp contract
// as the lists above (a direct write that adds or removes rows invalidates
// without a re-stamp).
function geCategoryCountsStamp(db) {
  const items = db.prepare('SELECT COUNT(*) AS n FROM ge_category_items').get().n;
  return `${items}:${harvestMetaValue(db, 'ge_catalogue_last_harvest') || ''}`;
}

function geCategoryCountsCached(db) {
  const stamp = geCategoryCountsStamp(db);
  if (!geCategoryCountsCache || geCategoryCountsCache.stamp !== stamp) {
    geCategoryCountsCache = {
      stamp,
      counts: new Map(
        db
          .prepare('SELECT category_id, COUNT(*) AS n FROM ge_category_items GROUP BY category_id')
          .all()
          .map((row) => [row.category_id, row.n])
      )
    };
  }
  return geCategoryCountsCache.counts;
}

// Resolve one curated table from the request's raw slug. The capped slug
// alone cannot tell apart two page names sharing their first 64 slug
// characters (issue #685), so the exact id / name / page name and then the
// full (uncapped) slug are tried first; the capped fallback last keeps the
// as-typed spellings resolving ('Giant mole', 'Giant_mole', 'boss:giant-mole').
function findCuratedTable(entries, raw) {
  const fields = (entry) => [entry.id, entry.name, entry._page_name].filter((value) => value != null);
  const full = slugKey(raw);
  const capped = slugify(raw);
  return (
    entries.find((entry) => fields(entry).includes(raw)) ||
    entries.find((entry) => fields(entry).some((value) => slugKey(value) === full)) ||
    entries.find((entry) => fields(entry).some((value) => slugify(value) === capped)) ||
    null
  );
}

// GET /api/market/tables - every curated table: the 51 GE catalogue
// categories, rares, dyes, one per boss in the drop store, and one per
// Archaeology collection in the collection store. Serves stored rows only;
// unharvested stores answer count 0 or no tables at all.
router.get('/tables', (req, res) => {
  const db = getDatabase();
  const counts = geCategoryCountsCached(db);
  const status = geCatalogueHarvest.getGeCatalogueHarvestStatus();
  const tables = [];
  for (const category of geCatalogueCategories) {
    tables.push({
      id: category.id,
      name: category.name,
      item_count: counts.get(category.id) || 0
    });
  }
  tables.push({
    id: 'rares',
    name: 'Rares',
    item_count: raresData.items.length
  });
  tables.push({
    id: 'dyes',
    name: 'Dyes',
    item_count: dyesData.items.length
  });
  for (const boss of listBossTablesCached(db)) {
    tables.push({ id: boss.id, name: boss.name, item_count: boss.item_count });
  }
  for (const collection of listCollectionTablesCached(db)) {
    tables.push({ id: collection.id, name: collection.name, item_count: collection.item_count });
  }
  res.json({
    tables,
    harvest: {
      status: status.status,
      failed_at: status.failed_at,
      last_success: status.last_success
    }
  });
});

// POST /api/market/tables/harvest — kick a background re-harvest of the
// whole catalogue (~3.4k page requests, one at a time under the politeness
// budget: minutes, not seconds).
router.post('/tables/harvest', (req, res) => {
  if (geCatalogueHarvest.isRunning()) {
    return res
      .status(409)
      .json({ error: { message: 'Catalogue tables harvest already running', status: 409 } });
  }
  geCatalogueHarvest.runGeCatalogueHarvest();
  return res.status(202).json({ status: 'running' });
});

// GET /api/market/tables/harvest-status — the latest run's lifecycle ({ status,
// failed_at, progress while running) and the last success under last_success.
router.get('/tables/harvest-status', (req, res) => {
  res.json(geCatalogueHarvest.getGeCatalogueHarvestStatus());
});

// GET /api/market/tables/:slug — a curated table's members priced live from
// the app's own catalogue, ordered by name. Every price carries its kind and
// age once in the response's `price_meta` (identical for every row of the
// page — one shared snapshot, not one per row), and a member the catalogue cannot
// price is listed with prices_known: false rather than folded in as 0. The
// members flag prefers the catalogue's own members flag when the item joins,
// falling back to the stored (harvested) flag for unjoined rows. Categories
// resolve by numeric id, the named sets by rares/dyes, bosses by their drop
// store's page name, and Archaeology collections by their collection store's
// page name (`collection:` prefixed or bare). The request key is slugified
// the same way as the names and ids it is matched against, so the as-typed
// spellings resolve too: 'Giant mole', 'Giant_mole' and 'giant-mole' are the
// same key, with or without the `boss:`/`collection:` prefix.
router.get('/tables/:slug', async (req, res, next) => {
  try {
    const raw = req.params.slug;
    const db = getDatabase();
    const numericId = parseIdParam(raw);
    let table = null;
    let stored = null;
    if (numericId !== null) {
      const category = geCatalogueCategories.find((entry) => entry.id === numericId);
      if (category) {
        table = { id: category.id, name: category.name, kind: 'category' };
        stored = db
          .prepare(
            `SELECT item_id, name, members FROM ge_category_items
             WHERE category_id = ?
             ORDER BY item_id`
          )
          .all(numericId);
      }
    }
    if (!table) {
      // One key, slugified exactly like the ids and page names it is matched
      // against: the tables list publishes 'boss:giant-mole', and the
      // prefixed spellings survive because the full ids are slugified for
      // comparison too ('boss:Giant mole' and 'boss-giant-mole' both become
      // 'boss-giant-mole').
      const key = slugify(raw);
      if (key === 'rares' || key === 'rare') {
        table = { id: 'rares', name: 'Rares', kind: 'rares' };
        stored = raresData.items.map((e) => {
          const n = normaliseStaticEntry(e);
          return { item_id: n.item_id, name: n.name, members: 1 };
        });
      } else if (key === 'dyes' || key === 'dye') {
        table = { id: 'dyes', name: 'Dyes', kind: 'dyes' };
        stored = dyesData.items.map((e) => {
          const n = normaliseStaticEntry(e);
          return { item_id: n.item_id, name: n.name, members: 1 };
        });
      } else {
        const bosses = listBossTablesCached(db);
        const boss = findCuratedTable(bosses, raw);
        if (boss) {
          table = { id: boss.id, name: boss.name, kind: 'boss', page_name: boss._page_name };
          const rows = db
            .prepare(
              `SELECT item_id, item_name FROM monster_drops WHERE page_name = ?`
            )
            .all(boss._page_name);
          const seen = new Set();
          stored = [];
          for (const r of rows) {
            const key2 = r.item_id !== null && r.item_id !== undefined ? 'id:' + r.item_id : 'name:' + r.item_name;
            if (seen.has(key2)) continue;
            seen.add(key2);
            stored.push({ item_id: r.item_id, name: r.item_name, members: 1 });
          }
        } else {
          const collections = listCollectionTablesCached(db);
          const collection = findCuratedTable(collections, raw);
          if (collection) {
            table = {
              id: collection.id,
              name: collection.name,
              kind: 'collection',
              page_name: collection._page_name
            };
            // The collection's ordered membership joined to the artefacts'
            // per-artefact chronotes. item_id is the harvest's catalogue
            // resolution; NULL means the name never resolved — the member
            // still lists, unpriced (prices_known: false below).
            stored = db
              .prepare(
                `SELECT m.artefact_page_name, m.item_id, a.chronotes
                 FROM archaeology_collection_artefacts m
                 LEFT JOIN archaeology_artefacts a ON a.page_name = m.artefact_page_name
                 WHERE m.collection_page_name = ?
                 ORDER BY m.position, m.artefact_page_name`
              )
              .all(collection._page_name)
              .map((r) => ({
                item_id: r.item_id,
                name: r.artefact_page_name,
                // Archaeology is a members-only skill; when the artefact joins
                // the catalogue the loop below prefers the item's own members
                // flag, so 1 is only the unjoined default.
                members: 1,
                chronotes: r.chronotes
              }));
          }
        }
      }
    }
    if (!table || stored === null) {
      return res.status(404).json({ error: { message: 'Table not found', status: 404 } });
    }
    const membersFilter = parseMembersFilter(req.query);
    if (!membersFilter.ok) return badRequest(res, membersFilter.message);
    const pagination = parsePagination(req.query);
    if (!pagination.ok) return badRequest(res, pagination.message);
    const { limit, offset } = pagination.value;

    const mapping = await weirdgloop.getItemMapping();
    const itemById = new Map(mapping.map((item) => [item.id, item]));
    // One lowercase-name index per request for the rows that join by name
    // alone — the smithing/machines pattern in routes/calculators.js — not a
    // catalogue rescan per unresolved row. First occurrence wins, matching
    // the Array#find it replaces.
    const itemByName = new Map();
    for (const item of mapping) {
      if (item.name) {
        const lower = String(item.name).toLowerCase();
        if (!itemByName.has(lower)) itemByName.set(lower, item);
      }
    }

    const members = [];
    for (const row of stored) {
      let item = row.item_id !== null && row.item_id !== undefined ? itemById.get(row.item_id) : null;
      if (!item && row.name) {
        item = itemByName.get(String(row.name).toLowerCase()) || null;
      }
      const isMembers = item ? Boolean(item.members) : Boolean(row.members);
      if (membersFilter.value === 'f2p' && isMembers) continue;
      if (membersFilter.value === 'members' && !isMembers) continue;
      const name = item && item.name ? item.name : row.name;
      const price = item ? item.price || item.value || null : null;
      const member = {
        item_id: row.item_id !== null && row.item_id !== undefined ? row.item_id : item ? item.id : null,
        name,
        icon: getIconUrl(item ? item.icon : null, name),
        wiki_url: name ? pageUrl(name) : null,
        members: isMembers,
        price,
        prices_known: price !== null
      };
      // Collection tables pass the artefact's wiki-stated chronotes through;
      // the other stored shapes carry none, so their rows stay byte-identical.
      if (row.chronotes !== undefined) member.chronotes = row.chronotes;
      members.push(member);
    }

    // Lowercased names in code-unit order (services/compareCodeUnits.js):
    // the same table answers in the same order whatever the machine's
    // locale is; the id breaks exact-name ties.
    members.sort(
      (a, b) =>
        compareCodeUnits(a.name.toLowerCase(), b.name.toLowerCase()) || a.item_id - b.item_id
    );

    res.json({
      table: { id: table.id, name: table.name, kind: table.kind },
      category: { id: table.id, name: table.name },
      total: members.length,
      limit,
      offset,
      // price_meta, not price: each member row's price is a bare number, and
      // one level up the same key would name two different things.
      price_meta: priceMeta(weirdgloop.getCatalogueFetchedAt()),
      items: members.slice(offset, offset + limit)
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
