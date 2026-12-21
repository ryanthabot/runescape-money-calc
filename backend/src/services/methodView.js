// The one method view: a stored methods row decorated with live catalogue
// economics. routes/methods.js serves it in every list and detail response and
// routes/calculators.js ranks exactly the same economics for its XP
// calculator, so the decoration lives here once instead of in two route files.

const { getItemMapping } = require('./weirdgloop');
const { pageUrl } = require('./wiki');
const wikiTitles = require('./wikiTitles');
const { taxOnSale } = require('./geTax');

// Attach live-catalogue economics to a stored method row. titlesByInput is an
// optional wikiTitles.getCachedAll() map: list routes read the wiki_titles
// cache once per request and pass it down, so decoration does no per-requirement
// point query. Callers without the map keep the per-title getCached() lookup.
function decorateMethod(row, itemsById, titlesByInput) {
  const decorateList = (raw, { afterTax = false } = {}) =>
    (raw || []).map((entry) => {
      const item = itemsById.get(Number(entry.id));
      // Wiki-fixed costs (e.g. shop-priced inputs) override the live catalogue.
      const price = entry.fixed_cost != null ? entry.fixed_cost : item ? item.price : null;
      const decorated = {
        id: entry.id,
        name: entry.name,
        quantity: entry.quantity,
        price,
        total: price != null ? price * entry.quantity : null,
        wiki_url: item && item.name ? pageUrl(item.name) : null
      };
      // Only Grand-Exchange-priced outputs pay the sale tax: a wiki fixed cost
      // is not a GE sale. An unknown price leaves tax and after-tax total null
      // instead of presenting a 0 gp tax as fact.
      if (afterTax && entry.fixed_cost == null) {
        const sale =
          price == null
            ? null
            : taxOnSale({
                unitPrice: price,
                quantity: entry.quantity,
                name: item && item.name ? item.name : entry.name
              });
        decorated.tax = sale ? sale.perItem : null;
        decorated.totalAfterTax = sale ? sale.net : null;
      }
      return decorated;
    });

  const inputs = decorateList(JSON.parse(row.inputs));
  const outputs = decorateList(JSON.parse(row.outputs), { afterTax: true });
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

module.exports = { decorateMethod, loadItemIndex };
