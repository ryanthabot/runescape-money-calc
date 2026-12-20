const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const { getDatabase } = require('../models/database');
const marketStore = require('../services/marketStore');
const marketSignals = require('../services/marketSignals');
const livePrices = require('../services/livePrices');
const chartStats = require('../services/chartStats');
const backfill = require('../services/backfill');
const marketIndexes = require('../services/marketIndexes');
const geCatalogueHarvest = require('../services/geCatalogueHarvest');
const geCatalogueCategories = require('../data/geCatalogueCategories');
const exchangeStatus = require('../services/exchangeStatus');
const { pageUrl } = require('../services/wiki');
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
  const nature = byId.get(NATURE_RUNE_ID);
  const fire = byId.get(FIRE_RUNE_ID);
  runePriceCache = {
    at: Date.now(),
    nature: nature ? nature.price || 0 : null,
    fire: fire ? fire.price || 0 : null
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
    profitPct: hasPrice && price > 0 ? round2((profit / price) * 100) : null,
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
    const statsMap = marketStore.buildStatsMap(db); // one aggregate scan, not per-item queries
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
    // for the returned page.
    const records = [];
    const volumeFloor = minVolume.value === undefined ? 0 : minVolume.value;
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
      history_coverage: coverage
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
// value still shows); min_profit/min_volume only filter when provided.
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
      if (!name || !(name in ALCH_SORTS)) {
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
    const runeCost = (runes.nature || 0) + (runes.fire || 0) * fireRuneCount;
    // No default profit floor — every alchable item shows unless the caller
    // explicitly asks for one (null-profit items drop out when a floor is set).
    const profitFloor = minProfit.value === undefined ? null : minProfit.value;
    const volumeFloor = minVolume.value === undefined ? 0 : minVolume.value;

    const items = [];
    for (const item of mapping) {
      if (!item.name || !(item.highalch > 0)) continue;
      const price = item.price || 0;
      const volume = item.volume || 0;
      if (volume < volumeFloor) continue;
      if (search && !item.name.toLowerCase().includes(search)) continue;
      if (membersFilter.value === 'f2p' && item.members) continue;
      if (membersFilter.value === 'members' && !item.members) continue;

      const hasPrice = price > 0;
      const profit = hasPrice ? item.highalch - price - runeCost : null;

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

// GET /api/market/history/:itemId — stored daily points. Triggers an
// opportunistic 90d backfill fire-and-forget; the response reflects what is
// already stored.
router.get('/history/:itemId', async (req, res, next) => {
  try {
    const itemId = parseInt(req.params.itemId, 10);
    if (!Number.isInteger(itemId) || itemId <= 0) {
      return res.status(404).json({ error: { message: 'Item not found', status: 404 } });
    }

    const mapping = await weirdgloop.getItemMapping();
    const item = mapping.find((i) => i.id === itemId);
    if (!item) {
      return res.status(404).json({ error: { message: 'Item not found', status: 404 } });
    }

    marketStore.backfillItem(getDatabase(), itemId).catch(() => {
      // Backfill is best-effort; the stored series is served either way.
    });

    const db = getDatabase();
    const series = marketStore.getHistory(db, itemId, 289);
    const daysStored = marketStore.countStoredDays(db, itemId);
    const points = series.slice(-90);
    const overlaysRaw = chartStats.buildOverlays(series);
    const overlays = {
      ma30: overlaysRaw.ma30.slice(-points.length),
      ma90: overlaysRaw.ma90.slice(-points.length),
      ma200: overlaysRaw.ma200.slice(-points.length),
      median90: overlaysRaw.median90.slice(-points.length)
    };
    res.json({
      itemId: item.id,
      name: item.name,
      days: points.length,
      points,
      days_stored: daysStored,
      overlays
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
    change_pct: summaryFigure(pct, 'derived: (last - first) / first', stats.latestDay),
    direction: pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat',
    window: { days: stats.days, from_day: stats.firstDay, to_day: stats.latestDay },
    first: summaryFigure(stats.firstPrice, STORED_GUIDE_KIND, stats.firstDay),
    last: summaryFigure(stats.lastPrice, STORED_GUIDE_KIND, stats.latestDay)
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
    const statsMap = marketStore.buildStatsMap(db);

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

    // Guide movers: the stored window's first and last guide price, ranked by
    // the absolute percentage change so the largest rises and falls both
    // surface (the row keeps the signed pct and its direction). A window with
    // one day, or a non-positive end, has no percentage to state.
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

    const meta = db
      .prepare("SELECT value FROM market_meta WHERE key = 'last_snapshot'")
      .get();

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
      refresh: meta ? meta.value : null,
      backfill: backfill.getProgress(db)
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/market/indexes - the six wiki Grand Exchange market indexes with
// their day change. Answered from the cache the poller keeps warm. The
// service refreshes only what is due (a cold cache, a missing price, a series
// past its TTL or back-off), and a read landing mid-refresh waits for it, so
// a read never starts a second refresh. One degraded series marks that index
// stale instead of failing the whole answer: only an empty cache can turn a
// refresh failure into 502/504.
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

// GET /api/market/tables — every documented GE catalogue category with the
// count its membership store holds and the harvest's lifecycle. Serves
// stored rows only; a category the harvest has not covered answers count 0.
router.get('/tables', (req, res) => {
  const db = getDatabase();
  const counts = new Map(
    db
      .prepare('SELECT category_id, COUNT(*) AS n FROM ge_category_items GROUP BY category_id')
      .all()
      .map((row) => [row.category_id, row.n])
  );
  const status = geCatalogueHarvest.getGeCatalogueHarvestStatus();
  res.json({
    tables: geCatalogueCategories.map((category) => ({
      id: category.id,
      name: category.name,
      item_count: counts.get(category.id) || 0
    })),
    harvest: { status: status.status, last_harvest: status.last_harvest }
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

// GET /api/market/tables/harvest-status — lifecycle + counters of the last run.
router.get('/tables/harvest-status', (req, res) => {
  res.json(geCatalogueHarvest.getGeCatalogueHarvestStatus());
});

// GET /api/market/tables/:categoryId — the category's members priced live
// from the app's own catalogue, ordered by name. Every price carries its
// kind and age once in the response's `price` (identical for every row of
// the page — one shared snapshot, not one per row), and a member the
// catalogue cannot price is listed with prices_known: false rather than
// folded in as 0. The members flag is the harvested GE membership — the
// table is about Jagex's own taxonomy.
router.get('/tables/:categoryId', async (req, res, next) => {
  try {
    const categoryId = parseIdParam(req.params.categoryId);
    const category =
      categoryId === null
        ? null
        : geCatalogueCategories.find((entry) => entry.id === categoryId);
    if (!category) {
      return res.status(404).json({ error: { message: 'Category not found', status: 404 } });
    }
    const membersFilter = parseMembersFilter(req.query);
    if (!membersFilter.ok) return badRequest(res, membersFilter.message);
    const pagination = parsePagination(req.query);
    if (!pagination.ok) return badRequest(res, pagination.message);
    const { limit, offset } = pagination.value;

    const db = getDatabase();
    const stored = db
      .prepare(
        `SELECT item_id, name, members FROM ge_category_items
         WHERE category_id = ?
         ORDER BY item_id`
      )
      .all(categoryId);

    const mapping = await weirdgloop.getItemMapping();
    const itemById = new Map(mapping.map((item) => [item.id, item]));

    const members = [];
    for (const row of stored) {
      if (membersFilter.value === 'f2p' && row.members) continue;
      if (membersFilter.value === 'members' && !row.members) continue;
      const item = itemById.get(row.item_id);
      const name = item && item.name ? item.name : row.name;
      // Same rule as routes/prices.js: no /latest overlay here — the
      // catalogue's guide price is the daily reference this table prices
      // with, and its age is the catalogue snapshot's (kind + age above).
      const price = item ? item.price || item.value || null : null;
      members.push({
        item_id: row.item_id,
        name,
        icon: getIconUrl(item ? item.icon : null, name),
        wiki_url: name ? pageUrl(name) : null,
        members: Boolean(row.members),
        price,
        prices_known: price !== null
      });
    }

    // Order by the SERVED name (the catalogue's name when joined, the
    // harvested one otherwise), so the alphabetical page the caller sees
    // holds no matter which spelling the store row kept; item_id breaks ties.
    members.sort(
      (a, b) =>
        a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.item_id - b.item_id
    );

    res.json({
      category: { id: category.id, name: category.name },
      total: members.length,
      limit,
      offset,
      price: priceMeta(weirdgloop.getCatalogueFetchedAt()),
      items: members.slice(offset, offset + limit)
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
