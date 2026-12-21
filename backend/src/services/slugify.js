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
const crypto = require('crypto');

// The normalisation without the cap or the empty fallback: resolution uses it
// to tell apart two names that slugify() collapses onto the same 64-character
// key (issue #685).
function slugKey(name) {
  return String(name == null ? '' : name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function slugify(name) {
  return slugKey(name).slice(0, 64) || 'method';
}

// One slug per name, assigned in the caller's stable order: the first name
// keeps the plain capped slug, and only a later name whose slug is already
// taken appends a short hash of the full name (issue #685). The cap stays
// (the slug space matches the stored method slugs), non-colliding slugs never
// change, and the suffix is deterministic across runs. `taken` is the set of
// slugs already assigned by this caller. Distinct from uniqueMethodSlug in
// routes/methods.js, which appends a numeric counter after checking the
// methods table; this one never reads the database.
function uniqueSlug(name, taken) {
  const base = slugify(name);
  if (!taken.has(base)) {
    taken.add(base);
    return base;
  }
  const digest = crypto.createHash('sha256').update(String(name)).digest('hex');
  for (let length = 8; length <= digest.length; length += 4) {
    const candidate = `${base}-${digest.slice(0, length)}`;
    if (!taken.has(candidate)) {
      taken.add(candidate);
      return candidate;
    }
  }
  // Practically unreachable: the full digest differs unless the names do.
  let n = 1;
  while (taken.has(`${base}-${digest}-${n}`)) n += 1;
  const candidate = `${base}-${digest}-${n}`;
  taken.add(candidate);
  return candidate;
}

module.exports = { slugify, slugKey, uniqueSlug };
