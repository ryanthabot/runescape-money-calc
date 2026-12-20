// The one method view: a stored methods row decorated with live catalogue
// economics. routes/methods.js serves it in every list and detail response and
// routes/calculators.js ranks exactly the same economics for its XP
// calculator, so the decoration lives here once instead of in two route files.

const { getItemMapping } = require('./weirdgloop');
const { pageUrl } = require('./wiki');
const wikiTitles = require('./wikiTitles');

// Attach live-catalogue economics to a stored method row.
function decorateMethod(row, itemsById) {
  const decorateList = (raw) =>
    (raw || []).map((entry) => {
      const item = itemsById.get(Number(entry.id));
      // Wiki-fixed costs (e.g. shop-priced inputs) override the live catalogue.
      const price = entry.fixed_cost != null ? entry.fixed_cost : item ? item.price : null;
      return {
        id: entry.id,
        name: entry.name,
        quantity: entry.quantity,
        price,
        total: price != null ? price * entry.quantity : null,
        wiki_url: item && item.name ? pageUrl(item.name) : null
      };
    });

  const inputs = decorateList(JSON.parse(row.inputs));
  const outputs = decorateList(JSON.parse(row.outputs));
  // A null total means the entry's price is unknown: the item is missing
  // from the catalogue or unpriced upstream. Folding it in as 0 would
  // present an invented exact profit, so the economics stay null and
  // prices_known: false signals the gap; complete prices stay exact.
  const pricesKnown = [...inputs, ...outputs].every((e) => e.total != null);
  const profitPerIteration = pricesKnown
    ? Math.round(
        outputs.reduce((sum, e) => sum + e.total, 0) -
          inputs.reduce((sum, e) => sum + e.total, 0)
      )
    : null;
  const rate = row.iterations_per_hour;

  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    skill: row.skill,
    category: row.category,
    members: !!row.members,
    description: row.description,
    requirements: wikiTitles.attachWiki(JSON.parse(row.requirements || '[]'), itemsById),
    wiki_url: row.wiki_url,
    wiki_page: row.wiki_page || null,
    variant_key: row.variant_key || null,
    version: row.version || row.version_label || row.variant_label || null,
    intensity: row.intensity || null,
    source: row.source,
    stated_profit: row.stated_profit != null ? Number(row.stated_profit) : null,
    inputs,
    outputs,
    prices_known: pricesKnown,
    profitPerIteration,
    // Unknown prices leave the economics null; the null * rate coercion of
    // JS must not turn that into 0.
    profitPerHour: rate == null || profitPerIteration == null ? null : profitPerIteration * rate,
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
