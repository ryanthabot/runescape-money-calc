const { pageUrl } = require('./wiki');
const weirdgloop = require('./weirdgloop');

// Stored rows keep the item name from when the user saved them, which may be
// old or edited. The canonical wiki page always comes from the catalogue's
// current name for the row's game item id, never from that stored text.
//
// A catalogue that cannot be loaded (offline, upstream outage) is not an
// error for these lists: the app shows everything stored, just without links.
async function withItemWikiUrls(rows) {
  let nameById = new Map();
  try {
    const mapping = await weirdgloop.getItemMapping();
    nameById = new Map(
      mapping
        .filter((item) => item && item.id !== null && item.id !== undefined && item.name)
        .map((item) => [String(item.id), item.name])
    );
  } catch {
    // No catalogue: every row answers wiki_url: null below.
  }

  return rows.map((row) => {
    const id = row && row.api_item_id;
    const name = id === null || id === undefined ? null : nameById.get(String(id));
    return { ...row, wiki_url: name ? pageUrl(name) : null };
  });
}

module.exports = { withItemWikiUrls };
