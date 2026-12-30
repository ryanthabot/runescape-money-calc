// The one method view: a stored methods row decorated with live economics on
// the request's price basis (services/priceBasis.js, issue #1513). routes/
// methods.js serves it in every list and detail response and routes/
// calculators.js ranks exactly the same economics for its XP calculator, so
// the decoration lives here once instead of in two route files.
//
// The basis (the owner's decision of 2026-12-29): real-time prices are what
// every figure is computed from — an input at its instant-buy price, an
// output at its instant-sell price — and the guide price is the daily
// reference shown beside each one; an item with no fresh trade falls back to
// the guide price and says so (price_kind 'guide'). A caller that hands in no
// basis (the calculators route today) prices on the guide prices alone
// through the same seam, so its figures say 'guide' too.

const { getItemMapping, getCatalogueFetchedAt } = require('./weirdgloop');
const livePrices = require('./livePrices');
const priceBasis = require('./priceBasis');
const { pageUrl } = require('./wiki');
const wikiTitles = require('./wikiTitles');
const { taxOnSale } = require('./geTax');

// The instant the guide prices were last fetched, as ISO; null before the
// catalogue's first successful fetch of this process. Every guide-priced
// figure ages by it.
function guideTimeIso() {
  const at = getCatalogueFetchedAt();
  return Number.isFinite(at) && at > 0 ? new Date(at).toISOString() : null;
}

// The basis one request prices on: the live /latest snapshot read ONCE per
// request — livePrices.getLatest() is the item page's own cached bulk read
// (services/livePrices.js: one upstream request per endpoint per in-use
// interval under the shared politeness budget, shared by every caller; never
// per item) — with the guide prices' own instant beside it. A feed that is
// unavailable answers a guide-only basis instead of failing the list: every
// figure then says price_kind 'guide' and the response says basis 'guide'.
async function loadPriceBasis() {
  let latest = null;
  try {
    latest = await livePrices.getLatest();
  } catch {
    latest = null;
  }
  return priceBasis.createPriceBasis({ latest, guideTime: guideTimeIso(), now: Date.now() });
}

// Attach live economics to a stored method row. titlesByInput is an optional
// wikiTitles.getCachedAll() map: list routes read the wiki_titles cache once
// per request and pass it down, so decoration does no per-requirement point
// query. Callers without the map keep the per-title getCached() lookup.
// `basis` is the request's price basis (loadPriceBasis); without one the row
// prices on the guide prices alone. The method carries its own `price_basis`
// (the counts of its entries by kind) beside the response's.
function decorateMethod(row, itemsById, titlesByInput, basis = null) {
  const own = basis
    ? basis.child()
    : priceBasis.createPriceBasis({ latest: null, guideTime: guideTimeIso(), now: Date.now() });
  const decorateList = (raw, { afterTax = false, side = 'buy' } = {}) =>
    (raw || []).map((entry) => {
      const item = itemsById.get(Number(entry.id));
      // Wiki-fixed costs (e.g. shop-priced inputs) override every market
      // price; otherwise an input is bought at its instant-buy price and an
      // output sold at its instant-sell price, the guide price as the shown
      // fallback (services/priceBasis.js).
      const priced = own.price({
        side,
        id: entry.id,
        guide: item ? item.price : null,
        fixedCost: entry.fixed_cost === undefined ? null : entry.fixed_cost
      });
      const decorated = {
        id: entry.id,
        name: entry.name,
        quantity: entry.quantity,
        // The basis price with its kind and age, and the guide price beside
        // it as the daily reference.
        price: priced.price,
        price_kind: priced.price_kind,
        price_time: priced.price_time,
        price_age_seconds: priced.price_age_seconds,
        guide_price: priced.guide_price,
        total: priced.price != null ? priced.price * entry.quantity : null,
        wiki_url: item && item.name ? pageUrl(item.name) : null
      };
      // Only Grand-Exchange-priced outputs pay the sale tax: a wiki fixed cost
      // is not a GE sale. An unknown price leaves tax and after-tax total null
      // instead of presenting a 0 gp tax as fact.
      if (afterTax && entry.fixed_cost == null) {
        const sale =
          priced.price == null
            ? null
            : taxOnSale({
                unitPrice: priced.price,
                quantity: entry.quantity,
                name: item && item.name ? item.name : entry.name
              });
        decorated.tax = sale ? sale.perItem : null;
        decorated.totalAfterTax = sale ? sale.net : null;
      }
      return decorated;
    });

  const inputs = decorateList(JSON.parse(row.inputs));
  const outputs = decorateList(JSON.parse(row.outputs), { afterTax: true, side: 'sell' });
  // A null total means the entry's price is unknown: the item is missing
  // from the catalogue or unpriced upstream. Folding it in as 0 would
  // present an invented exact profit, so the economics stay null and
  // prices_known: false signals the gap; complete prices stay exact.
  const pricesKnown = [...inputs, ...outputs].every((e) => e.total != null);
  const inputsTotal = inputs.reduce((sum, e) => sum + e.total, 0);
  const profitPerIteration = pricesKnown
    ? Math.round(outputs.reduce((sum, e) => sum + e.total, 0) - inputsTotal)
    : null;
  // The tax a full iteration pays on its GE outputs; unknown prices keep it
  // null for the same reason the profit is null.
  const taxPerIteration = pricesKnown
    ? outputs.reduce((sum, e) => sum + (e.tax != null ? e.tax * e.quantity : 0), 0)
    : null;
  const profitPerIterationAfterTax =
    profitPerIteration == null
      ? null
      : Math.round(
          outputs.reduce((sum, e) => sum + (e.totalAfterTax != null ? e.totalAfterTax : e.total), 0) -
            inputsTotal
        );
  const rate = row.iterations_per_hour;

  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    skill: row.skill,
    category: row.category,
    members: !!row.members,
    description: row.description,
    requirements: wikiTitles.attachWiki(JSON.parse(row.requirements || '[]'), itemsById, titlesByInput),
    wiki_url: row.wiki_url,
    wiki_page: row.wiki_page || null,
    variant_key: row.variant_key || null,
    version: row.version || row.version_label || row.variant_label || null,
    intensity: row.intensity || null,
    source: row.source,
    // The review ledger's status (Goal 2). A custom method is the player's
    // own, so it carries no review: all four are null.
    review_status: row.source === 'custom' ? null : row.review_status || 'unreviewed',
    reviewed_at: row.source === 'custom' ? null : row.reviewed_at || null,
    review_reason: row.source === 'custom' ? null : row.review_reason || null,
    duplicate_of: row.source === 'custom' ? null : row.duplicate_of || null,
    stated_profit: row.stated_profit != null ? Number(row.stated_profit) : null,
    inputs,
    outputs,
    prices_known: pricesKnown,
    // What this method's figures are priced on: the basis and the count of
    // its entries on each kind (a method with a guide-price fallback says so).
    price_basis: own.summary(),
    profitPerIteration,
    taxPerIteration,
    profitPerIterationAfterTax,
    // Unknown prices leave the economics null; the null * rate coercion of
    // JS must not turn that into 0.
    profitPerHour: rate == null || profitPerIteration == null ? null : profitPerIteration * rate,
    profitPerHourAfterTax:
      rate == null || profitPerIterationAfterTax == null ? null : profitPerIterationAfterTax * rate,
    xpPerHour: rate == null ? null : row.base_xp * rate,
    base_xp: row.base_xp,
    iterations_per_hour: rate == null ? null : rate
  };
}

async function loadItemIndex() {
  const items = await getItemMapping();
  return new Map(items.map((item) => [Number(item.id), item]));
}

module.exports = { decorateMethod, loadItemIndex, loadPriceBasis, guideTimeIso };
