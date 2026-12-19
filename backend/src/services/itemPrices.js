const weirdgloop = require('./weirdgloop');

// The one batch price view, shared by GET /api/prices and the watchlist.
//
// Per catalogue item id: `price` prefers the cached /latest value and falls
// back to the catalogue price, then the item's value; `source` names which
// (`latest`, `dump` - the historical label for the catalogue price - or
// `unknown`). An item no source prices answers `price: null,
// source: 'unknown'`, never a fabricated 0. Ids the catalogue does not know
// are omitted. `fetchedAt` carries the age of each answered figure: the
// /latest cache time for a live price, the catalogue snapshot time for a
// guide price, and null when nothing priced it.
async function getItemPriceViews(ids) {
  const [mapping, latestMeta] = await Promise.all([
    weirdgloop.getItemMapping(),
    weirdgloop.getLatestPricesMeta(ids)
  ]);

  const byId = new Map(mapping.map((item) => [String(item.id), item]));
  const catalogueFetchedAt = weirdgloop.getCatalogueFetchedAt();

  const prices = {};
  const fetchedAt = {};
  for (const id of ids) {
    const item = byId.get(id);
    if (!item) continue; // unknown item id - not in the catalogue

    const live = latestMeta[id];
    const hasLive = Boolean(live) && typeof live.price === 'number';
    const dumpPrice = item.price || item.value || null;
    prices[id] = {
      price: hasLive ? live.price : dumpPrice,
      highalch: item.highalch || 0,
      lowalch: item.lowalch || 0,
      limit: item.limit || null,
      volume: item.volume || null,
      name: item.name,
      source: hasLive ? 'latest' : (dumpPrice === null ? 'unknown' : 'dump')
    };
    fetchedAt[id] = hasLive
      ? (Number.isFinite(live.fetchedAt) ? live.fetchedAt : null)
      : (dumpPrice === null || !Number.isFinite(catalogueFetchedAt) ? null : catalogueFetchedAt);
  }

  return { prices, fetchedAt };
}

// The kind and age of one price figure. `source` is the price view's own
// kind; `fetchedAt` is its snapshot time in ms. Missing age stays null rather
// than pretending to be fresh.
function priceMeta(source, fetchedAt) {
  const kind = source === 'latest' ? 'live price' : source === 'dump' ? 'guide price (daily)' : 'unknown';
  const fetched = Number.isFinite(fetchedAt) ? fetchedAt : null;
  return {
    kind,
    fetched_at: fetched === null ? null : new Date(fetched).toISOString(),
    age_seconds: fetched === null ? null : Math.max(0, Math.round((Date.now() - fetched) / 1000))
  };
}

module.exports = {
  getItemPriceViews,
  priceMeta
};
