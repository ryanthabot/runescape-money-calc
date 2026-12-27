// The portfolio snapshot: the one computation behind both GET /api/portfolio
// and its CSV export. It reads the stored trades, groups them per item and
// prices each holding through the ordinary catalogue price path - no harvest,
// no upstream work beyond getItemMapping and getLatestPrices. The trade replay
// itself is services/positions.js, shared with the net-worth series. Its light
// read, listHeldItems, answers the held set from that same replay with no
// catalogue or price read at all.
const weirdgloop = require('./weirdgloop');
const { isBond, taxOnSale } = require('./geTax');
const positions = require('./positions');
const { canonicalItemId } = require('./itemIds');
const { getAll } = require('../models/database');
const { pageUrl } = require('./wiki');

const TRADES_SELECT = `SELECT id, api_item_id, item_name, direction, quantity, price_each, traded_at
 FROM trades
 ORDER BY id`;

function priceMeta(fetchedAt) {
  const fetched = Number.isFinite(fetchedAt) ? fetchedAt : null;
  return {
    kind: 'guide price (daily)',
    fetched_at: fetched === null ? null : new Date(fetched).toISOString(),
    age_seconds: fetched === null ? null : Math.max(0, Math.round((Date.now() - fetched) / 1000))
  };
}

// The honest unknown, the shape GET /api/prices serves when no source spoke:
// kind 'unknown' with no instant and no age. The snapshot answers it wherever
// nothing named or aged a used price - an empty book, a cold catalogue, or
// used prices with no readable instant - never an instant borrowed from a
// price the answer did not use (#1197).
const UNKNOWN_PRICE_META = { kind: 'unknown', fetched_at: null, age_seconds: null };

// The instant a meta describes, from a feed timestamp (the ISO instant the
// /latest entry carries) or a ms epoch. An unparseable instant yields NaN so
// the caller falls back instead of showing a wrong age.
function instantMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value !== '') {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  return NaN;
}

// Each branch names the kind of price it actually used, with the age of that
// same price: a live /latest price is labelled with the feed's own instant
// (services/weirdgloop.js keeps it beside the price), a catalogue dump price
// with the catalogue's fetch time. The meta is spread first so its own kind
// field (the catalogue's guide-price label) can never overwrite the branch's
// truthful one. A feed entry without a readable instant answers no age at all
// (#1197): the catalogue's instant describes the guide price, never this
// quote, so it is not borrowed - the GET /api/prices rule (#1192's class).
function currentPriceView(item, latestEntry, fetchedAt, latestAt) {
  if (!item) return { value: null, ...priceMeta(fetchedAt), kind: 'unknown' };
  if (typeof latestEntry === 'number') {
    const instant = instantMs(latestAt);
    if (!Number.isFinite(instant)) return { value: latestEntry, ...UNKNOWN_PRICE_META, kind: 'latest' };
    return { value: latestEntry, ...priceMeta(instant), kind: 'latest' };
  }
  const dumpPrice = item.price || item.value || null;
  if (dumpPrice === null) return { value: null, ...priceMeta(fetchedAt), kind: 'unknown' };
  return { value: dumpPrice, ...priceMeta(fetchedAt), kind: 'dump' };
}

// The snapshot's summary meta: what the held, priced positions actually used,
// never a fixed guide-price claim over live-priced holdings. One kind names
// itself ('latest', or the catalogue label 'guide price (daily)'); kinds that
// differ get the explicit mixed label. The summary's age is the stalest
// instant used - as fresh as its stalest price, the prices route's rule. With
// nothing priced (an empty book, a cold catalogue) or no used price carrying
// a readable instant, the summary shows no instant: the honest unknown,
// null/null - never the catalogue's, which describes a price the answer may
// not even have read (#1197).
function summaryPriceMeta(used) {
  if (used.length === 0) return { ...UNKNOWN_PRICE_META };
  const label = { latest: 'latest', dump: 'guide price (daily)' };
  const kinds = [...new Set(used.map((u) => u.kind))];
  const named = kinds.map((k) => label[k] || k);
  const instants = used.map((u) => u.instant).filter((ms) => Number.isFinite(ms));
  const meta =
    instants.length > 0
      ? priceMeta(instants.reduce((a, b) => (Date.now() - a >= Date.now() - b ? a : b)))
      : { ...UNKNOWN_PRICE_META };
  if (named.length === 1) return { ...meta, kind: named[0] };
  return { ...meta, kind: `mixed (${named.join(' + ')})` };
}

// Minimal integer sale price that clears the held cost basis after GE tax.
// The taxable net per unit is p - floor(p / 50), so it is within about 2% of p:
// the answer sits a couple of gp above ceil((avgCost - 1) / 0.98), never the
// one-gp scan from floor(avgCost) - tens of millions of steps at rare/dye
// prices, each re-running the bond check inside taxOnSale.
function breakEvenPrice(avgCost, itemName) {
  if (!Number.isFinite(avgCost) || avgCost <= 0) return avgCost <= 0 ? 0 : null;
  // Untaxed (a bond at any price, or below the 50 gp tax floor): cost itself.
  if (isBond(itemName) || avgCost <= 49) return Math.ceil(avgCost);
  // net(p) <= 0.98p + 1, so no solution is below this lower bound; net(p) >=
  // 0.98p, so the ceiling above it already clears. One gp of slack each way
  // absorbs floating-point rounding; the scan stays a few steps.
  let p = Math.max(50, Math.floor((avgCost - 1) / 0.98));
  const last = Math.ceil(avgCost / 0.98) + 1;
  for (; p <= last; p += 1) {
    const sale = taxOnSale({ unitPrice: p, quantity: 1, name: itemName });
    const netPerUnit = sale.net == null ? p : sale.net;
    if (netPerUnit >= avgCost) return p;
    // Above 2^53 consecutive integers are no longer representable and p += 1
    // is a no-op, so the scan would never advance. The exact answer is not
    // representable there: answer unknown instead of looping forever.
    if (p + 1 === p) return null;
  }
  return null;
}

// Group the stored trades per item, under the one canonical id spelling so a
// stored '019' and the catalogue's 19 are the same holding, then replay each
// group through the shared position logic (services/positions.js). This is the
// one first half of the priced snapshot and of the warnings route's held set,
// so the two can never drift apart on which items are held. itemById is the
// catalogue Map the replay's bond exemption resolves through (#1001); a caller
// that reads no catalogue (listHeldItems) omits it and gets the stored-name
// fallback.
function replayPositionsByItem(trades, itemById) {
  const byItem = new Map();
  for (const t of trades) {
    const key = canonicalItemId(t.api_item_id);
    if (!byItem.has(key)) byItem.set(key, { name: null, nameTrade: null, trades: [] });
    const info = byItem.get(key);
    info.trades.push(t);
    // The stored display name is the item_name of the newest trade by
    // traded_at (then id), not of whichever row SQLite happens to return last.
    // A renamed holding must not show an older name just because a
    // later-inserted row (higher id) carried it. This stored name is the held
    // set's label (which reads no catalogue) and the priced snapshot's
    // fallback; the snapshot's own label prefers the catalogue's current name
    // for a resolved id, below.
    if (t.item_name && (info.nameTrade === null || positions.byTradedAt(t, info.nameTrade) >= 0)) {
      info.name = t.item_name;
      info.nameTrade = t;
    }
  }

  const replayed = [];
  for (const [itemId, info] of byItem) {
    const itemTrades = [...info.trades].sort(positions.byTradedAt);
    replayed.push({ api_item_id: itemId, item_name: info.name, state: positions.replayTrades(itemTrades, itemById) });
  }
  return replayed;
}

// The held items on their own, from the trades replay: what the player still
// holds and how many. No catalogue read and no price - a priced read can fail
// or wait upstream for a caller that never shows a price, like the update
// warnings. A position holds something only when quantity_held > 0: a fully
// sold or oversold (negative) one is not a holding. An empty stored name stays
// unknown rather than becoming the item id, which would be a bogus wiki link.
function listHeldItems() {
  return replayPositionsByItem(getAll(TRADES_SELECT, []))
    .filter(({ state }) => state.heldQty > 0)
    .map(({ api_item_id, item_name, state }) => ({
      api_item_id,
      item_name: item_name || null,
      quantity_held: state.heldQty
    }));
}

// The wiki link for a stored trade name used as the fallback label: a name
// made only of digits is a stored item id, not a page title. The offer-reader
// ingest route stores the bare id as item_name when the catalogue was cold at
// capture time (routes/trades.js), and a link built from it would be a page
// that does not exist - so it answers null, exactly as an unresolved id with
// no stored name does. A stored real item name keeps its link.
function storedNameWikiUrl(name) {
  return name && !/^\d+$/.test(name) ? pageUrl(name) : null;
}

// Live snapshot: per-item positions from the stored trades, valued at the
// current catalogue price, through the shared replay (services/positions.js).
async function buildPortfolioSnapshot() {
  // Offline-first: the trades are stored, so the snapshot must open even when
  // the catalogue cannot be read (#1165) — the watchlist route's rule
  // (routes/watchlist.js). A failed catalogue read degrades to an empty
  // mapping: the replay's bond exemption falls back to each row's stored name
  // (#948, #1001) and currentPriceView answers every position unknown (never
  // 0), instead of raising the read's 502 over the stored portfolio. With a
  // warm catalogue nothing changes: getItemMapping already serves stale on a
  // failed refresh and only rejects cold.
  let mapping = [];
  let catalogueReadFailed = false;
  try {
    mapping = await weirdgloop.getItemMapping();
  } catch {
    // The degrade is the answer here, not a failure (#1165).
    catalogueReadFailed = true;
  }
  // The catalogue is read before the replay: the replay's sale tax resolves
  // its bond exemption through the same identity the break-even and the
  // served label use (#1001).
  const byId = new Map(mapping.map((item) => [canonicalItemId(item.id), item]));
  const replayed = replayPositionsByItem(getAll(TRADES_SELECT, []), byId);
  const fetchedAt = weirdgloop.getCatalogueFetchedAt();
  const ids = replayed.map((position) => position.api_item_id);
  // A failed catalogue read skips the /latest fetch and its timestamps read
  // entirely (#1197): with nothing in byId, currentPriceView's unknown branch
  // precedes the live-quote branch, so every quote would be discarded and the
  // fetch would only wait out its request timeout over prices the snapshot
  // throws away. routes/watchlist.js keeps its own /latest read in the same
  // spot - its first rung prices from the feed without a catalogue (#1168).
  // getLatestPrices never rejects — its own failures mean "use catalogue
  // prices" — so this catch only keeps that reading literal: a failed /latest
  // read is no quotes, never a failed snapshot.
  const latest = catalogueReadFailed ? {} : await weirdgloop.getLatestPrices(ids).catch(() => ({}));
  // The feed's own instants beside the prices: a latest-priced position
  // labels its age with them, not with the catalogue's.
  const latestTimestamps = catalogueReadFailed ? {} : weirdgloop.getLatestTimestamps(ids);

  const positionsOut = [];
  // What the held, priced positions were valued at: { kind, instant } each,
  // for the summary meta.
  const usedPrices = [];
  let totalInvested = 0;
  let totalRealized = 0;
  let totalUnrealized = 0;

  // The replay applies each trade's own name, exactly as the net-worth series
  // does. The group's newest stored name (by traded_at, then id) is the
  // display fallback; the catalogue's current name wins the served label for a
  // resolved id, below.
  for (const { api_item_id: itemId, item_name: name, state } of replayed) {
    const heldQty = state.heldQty;
    const avgCost = state.avgCost;
    const invested = positions.investedOf(state);
    const realizedPnl = state.realizedPnl;

    const item = byId.get(itemId);
    const cp = currentPriceView(item, latest[itemId], fetchedAt, latestTimestamps[itemId]);
    const priceKnown = cp.value !== null;
    if (heldQty !== 0 && priceKnown) {
      usedPrices.push({ kind: cp.kind, instant: instantMs(cp.fetched_at) });
    }
    const unrealizedValue = priceKnown && heldQty !== 0 ? heldQty * cp.value : (heldQty === 0 ? 0 : null);
    const unrealizedPnl = priceKnown && heldQty !== 0 ? unrealizedValue - invested : (heldQty === 0 ? 0 : null);
    // The exemption reads the same name the label serves below: the
    // catalogue's current name for a resolved id, the stored trade name only
    // the fallback for an unresolved or legacy name-only group (#948's rule).
    // A bond logged under an old name or a typo keeps its exemption, and a
    // non-bond whose stored name says Bond gains none. The replay's own sale
    // tax resolves each row the same way now (#1001), so realized P/L,
    // break-even and the net-worth series agree about one holding.
    const exemptionName = (item && item.name) || name || null;
    const be = heldQty > 0 ? breakEvenPrice(avgCost, exemptionName) : null;

    const pricesKnown = priceKnown || heldQty === 0;

    if (heldQty !== 0) {
      totalInvested += invested;
      if (priceKnown) totalUnrealized += (unrealizedValue - invested);
    }
    totalRealized += realizedPnl;

    positionsOut.push({
      api_item_id: itemId,
      // The served label is the catalogue's current name for a resolved id: a
      // stored trade name is a typo, an old name or a rename that would
      // otherwise stick to the holding's label forever. The newest stored
      // name stays the fallback for an unresolved id or a catalogue miss
      // (legacy name-only trades keep working), and the bare id is the last
      // resort when even that is missing.
      item_name: (item && item.name) || name || itemId,
      // The link agrees with the label: the catalogue's current name for a
      // resolved id; the stored name only when it is a page title, not the
      // bare digits a cold catalogue left stored (#1004).
      wiki_url: item && item.name ? pageUrl(item.name) : storedNameWikiUrl(name),
      quantity_held: heldQty,
      average_cost_basis: avgCost,
      cost_basis: invested,
      realized_pnl: realizedPnl,
      price: cp.value,
      current_price: cp,
      prices_known: pricesKnown,
      unrealized_value: priceKnown ? (heldQty === 0 ? 0 : unrealizedValue) : (heldQty === 0 ? 0 : null),
      unrealized_pnl: priceKnown ? (heldQty === 0 ? 0 : unrealizedPnl) : (heldQty === 0 ? 0 : null),
      break_even_price: priceKnown ? be : (heldQty === 0 ? null : null)
    });
    // break-even depends on cost, not price; but unknown price => null per spec
    if (!priceKnown && heldQty > 0) positionsOut[positionsOut.length - 1].break_even_price = null;
  }

  // If no held position but unknown price? prices_known true.
  const totalNetWorth = totalRealized + totalUnrealized;

  return {
    positions: positionsOut,
    price: summaryPriceMeta(usedPrices),
    totals: {
      invested: totalInvested,
      realized: totalRealized,
      unrealized: totalUnrealized,
      net_worth: totalNetWorth
    }
  };
}

module.exports = { buildPortfolioSnapshot, listHeldItems, currentPriceView, breakEvenPrice, storedNameWikiUrl };
