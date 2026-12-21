// The one slug builder for every backend slug space (issue #606): the slug
// stored with each harvested method (`wr-…` / `mmg-…`, services/wikiHarvest.js),
// custom and seed methods' slugs (routes/methods.js) and the served/resolved
// market table slugs (routes/market.js) all compute the same slug for the same
// name. market.js used to carry a private copy with neither the 64-character
// cap nor the empty fallback, so the stored slug space (this form) and the
// served/resolved one (that copy) diverged: a page name whose slug exceeds 64
// characters was stored capped but served uncapped, and an all-punctuation
// name served an empty key.
//
// Canonical semantics: lowercase, every run of non-alphanumeric characters
// becomes one dash, leading and trailing dashes stripped, capped at 64
// characters, and a slug that would come out empty falls back to 'method' —
// an all-punctuation name still gets a usable, matchable key.
function slugify(name) {
  const base = String(name == null ? '' : name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return base || 'method';
}

module.exports = { slugify };
