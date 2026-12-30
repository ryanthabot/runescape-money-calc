const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const livePrices = require('../services/livePrices');
const { pageUrl } = require('../services/wiki');

const MAX_IDS = 100;

// Shared ids validation for GET / and GET /live: required, numeric, at most
// MAX_IDS per request, deduplicated. Returns { ids } or { error }.
function parseIds(req) {
  const raw = typeof req.query.ids === 'string' ? req.query.ids : '';
  const idList = raw.split(',').map((s) => s.trim()).filter(Boolean);

  if (idList.length === 0) {
    return { error: { message: 'ids parameter is required (comma-separated item ids)', status: 400 } };
  }
  if (idList.length > MAX_IDS) {
    return { error: { message: `Too many ids; maximum is ${MAX_IDS} per request`, status: 400 } };
  }
  if (idList.some((id) => !/^\d+$/.test(id))) {
    return { error: { message: 'ids must be numeric item ids', status: 400 } };
  }
  return { ids: [...new Set(idList)] };
}

// Batch price lookup: GET /api/prices?ids=4151,1342
// Returns {fetchedAt, prices: {itemId: {price, highalch, lowalch, limit,
// volume, name, timestamp, source}}} where price prefers the cached /latest
// value and falls back to the catalogue, with `source` saying which (`dump`
// is the historical label for the catalogue price, `latest` the cached
// /latest value). Every figure carries its age (the vision: no price is
// shown without its kind and age): `timestamp` is the ISO instant the
// /latest block recorded for the item — the feed's own instant whenever it
// spoke for the item, whatever ended up pricing it — or null when the block
// carried none or never spoke for it; a figure with no timestamp of its own
// (a catalogue fallback) ages by the top-level `fetchedAt`, the moment the
// guide-price catalogue was last fetched (null before the first successful
// fetch of this process). An item no source prices — no /latest entry, no
// catalogue price and no value — answers `price: null, source: 'unknown'`,
// never a fabricated 0. Ids not present in the item catalogue are omitted.
router.get('/', async (req, res, next) => {
  try {
    const parsed = parseIds(req);
    if (parsed.error) return res.status(parsed.error.status).json({ error: parsed.error });
    const ids = parsed.ids;

    const [mapping, latest] = await Promise.all([
      weirdgloop.getItemMapping(),
      weirdgloop.getLatestPrices(ids)
    ]);
    // The feed's own instants, read after the prices resolve: an id fetched
    // for this request is in the cache by now, so its timestamp answers
    // beside its price (the portfolio snapshot's ordering). A warm read of
    // the cache — never any upstream work.
    const timestamps = weirdgloop.getLatestTimestamps(ids);

    // The age of the guide prices themselves: when the catalogue was last
    // fetched (ms epoch), as ISO — null before the first successful fetch.
    const catalogueFetchedAt = weirdgloop.getCatalogueFetchedAt();
    const fetchedAt =
      Number.isFinite(catalogueFetchedAt) && catalogueFetchedAt > 0
        ? new Date(catalogueFetchedAt).toISOString()
        : null;

    const byId = new Map(mapping.map((item) => [String(item.id), item]));

    const prices = {};
    for (const id of ids) {
      const item = byId.get(id);
      if (!item) continue; // unknown item id — not in the catalogue

      const live = latest[id];
      const hasLive = typeof live === 'number';
      // The catalogue price falls back to the mapping's value; when neither
      // has a number the honest answer is null/'unknown' — the dump supplied
      // nothing, so it must not be reported as having supplied 0 gp.
      const dumpPrice = item.price || item.value || null;
      prices[id] = {
        price: hasLive ? live : dumpPrice,
        highalch: item.highalch || 0,
        lowalch: item.lowalch || 0,
        limit: item.limit || null,
        volume: item.volume || null,
        name: item.name,
        // The item's canonical wiki page address, built by services/wiki's
        // pageUrl() (the app's one encoder): a list that resolves names here
        // can link them (item nicknames on Settings), the way the search
        // answers carry wiki_url for their names.
        wiki_url: item.name ? pageUrl(item.name) : null,
        // The /latest block's own instant for this item, whatever priced it;
        // null when the block carried none or never spoke for the id.
        timestamp: timestamps[id] || null,
        source: hasLive ? 'latest' : (dumpPrice === null ? 'unknown' : 'dump')
      };
    }

    res.json({ fetchedAt, prices });
  } catch (error) {
    next(error);
  }
});

// Live reported-trade prices: GET /api/prices/live?ids=4151,1342
// Returns { fetchedAt, stale, prices: {itemId: {buy, buyTime, sell, sellTime, avg5m, avg1h, source}} }
// from the wiki's reported-trade feed (services/livePrices.js): buy/sell are
// the instant-buy/instant-sell prices and buyTime/sellTime when each side last
// traded (ISO 8601); avg5m/avg1h carry that block's two-sided average with
// per-side volumes and the block start (blockTime). `fetchedAt` is the oldest
// of the three snapshots; `stale` is true when ANY of them is past its own
// endpoint's in-use interval (/latest one minute, /5m and /1h five) — so a
// snapshot kept after a failed refresh cannot pose as fresh. `source` names
// the kind of every figure here (`reported-trades`); guide prices (GET
// /api/prices) stay the daily reference. Ids the feed does not know are
// omitted and parts it has no data for are null — never faked.
router.get('/live', async (req, res, next) => {
  try {
    const parsed = parseIds(req);
    if (parsed.error) return res.status(parsed.error.status).json({ error: parsed.error });
    const ids = parsed.ids;

    const [latest, avg5m, avg1h] = await Promise.all([
      livePrices.getLatest(),
      livePrices.getAverages('5m'),
      livePrices.getAverages('1h')
    ]);

    // The response is as fresh as its stalest snapshot, each against its own
    // endpoint's interval.
    const fetchedAtMs = Math.min(
      Date.parse(latest.fetchedAt),
      Date.parse(avg5m.fetchedAt),
      Date.parse(avg1h.fetchedAt)
    );
    const fetchedAt = new Date(fetchedAtMs).toISOString();
    const stale =
      livePrices.isStale('latest', latest.fetchedAt) ||
      livePrices.isStale('5m', avg5m.fetchedAt) ||
      livePrices.isStale('1h', avg1h.fetchedAt);

    const prices = {};
    for (const id of ids) {
      const latestEntry = latest.items[id];
      const fiveMin = avg5m.items[id];
      const oneHour = avg1h.items[id];
      if (!latestEntry && !fiveMin && !oneHour) continue; // the feed does not know this id

      prices[id] = {
        buy: latestEntry ? latestEntry.buy : null,
        buyTime: latestEntry ? latestEntry.buyTime : null,
        sell: latestEntry ? latestEntry.sell : null,
        sellTime: latestEntry ? latestEntry.sellTime : null,
        avg5m: fiveMin ? { ...fiveMin, blockTime: avg5m.blockTime } : null,
        avg1h: oneHour ? { ...oneHour, blockTime: avg1h.blockTime } : null,
        source: 'reported-trades'
      };
    }

    res.json({ fetchedAt, stale, prices });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
