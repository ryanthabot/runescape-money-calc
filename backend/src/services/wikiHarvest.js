// Harvests the wiki's structured `recipe` and `money_making_guide` buckets
// into the methods table as live-computed money-making methods. Wiki item
// names join against the RS3 item catalogue; an entry the catalogue cannot
// price and the wiki carries no usable value for is carried as price-unknown
// (the whole variant still stores — #1448), while a structurally unusable
// entry (no name, quantity ≤ 0) skips its row. Prices recompute live on
// every request, so the wiki's cached numbers are never stored.
//
// The recipes path keeps its stricter rule: a recipe row whose entries are
// not all catalogue-priced is skipped (see harvestRecipes below).
//
// Field shapes verified live against the Bucket API:
// - production_json / json arrive as JSON STRINGS (parse before use);
// - recipe `skill` is a boolean flag; the skill name lives in skills[];
// - mmg `category`/`intensity` live inside json (they are not bucket columns);
// - quantities arrive as strings ("1") or floats (7.66).
//
// Status/counters live in harvest_meta under methods_* keys; runs are
// fire-and-forget safe (errors are logged and recorded, never thrown).

const { fetchAllRows } = require('./wikiBucket');
const weirdgloop = require('./weirdgloop');
const harvestStatus = require('./harvestStatus');
const { getDatabase } = require('../models/database');
const wikiTitles = require('./wikiTitles');
const reviewLedger = require('./reviewLedger');
const { slugify } = require('./slugify');
const { compareCodeUnits } = require('./compareCodeUnits');
const { NAME_MAX } = require('../middleware/validate');
const crypto = require('crypto');

const RECIPE_SELECT = ['page_name', 'production_json'];
const MMG_SELECT = ['page_name', 'json', 'skill', 'obsolete'];

const MAX_REQUIREMENTS = 15;
const DESCRIPTION_MAX = 5000;
const INTENSITY_MAX = 50;

// mmg json.category is free wiki text (Processing, Combat/High, ...); fold
// it into the method engine's five fixed categories.
const CATEGORY_MAP = {
  processing: 'processing',
  collecting: 'gathering',
  gathering: 'gathering',
  divination: 'gathering'
};

let currentRun = null;

// The status shape and the figures it records (services/harvestStatus.js).
// `imported_recipes` is written mid-run too, so it doubles as live progress;
// the stage is the latest run's own and stays at the top level.
const STATUS = {
  prefix: 'methods',
  counters: {
    imported_recipes: 'methods_imported_recipes',
    imported_mmg: 'methods_imported_mmg',
    skipped: 'methods_skipped'
  },
  progress: { imported_recipes: 'methods_imported_recipes' }
};

function setMeta(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)').run(key, String(value));
}

function getMetaValue(db, key) {
  const row = db.prepare('SELECT value FROM harvest_meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

// Catalogue names and wiki names disagree on casing/whitespace; compare on a
// collapsed lowercase form.
function normalizeName(name) {
  return String(name).trim().toLowerCase().replace(/\s+/g, ' ');
}

function parseJsonColumn(raw) {
  if (raw == null) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// Bucket numbers arrive as strings; junk like '?' becomes null.
function toNumber(raw) {
  if (raw == null) return null;
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  return Number.isFinite(n) ? n : null;
}

// 'No'/false/0 mean free-to-play; anything else (including absent) is the
// safe members default for RS3 content.
function toMembersFlag(raw) {
  return raw !== 'No' && raw !== false && raw !== 0;
}

function wikiUrl(pageName) {
  // Canonical form matching wiki.js pageUrl: each path segment encoded
  // separately so the slash between "Money making guide" and the title stays
  // a real slash. Methods and guides then share one stored URL form and can
  // join on it (or on the decoded title).
  return `https://runescape.wiki/w/${String(pageName)
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
    .replace(/%3A/g, ':')}`;
}

function titleCase(value) {
  const s = String(value).trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

async function buildItemIndex() {
  const mapping = await weirdgloop.getItemMapping();
  const byName = new Map();
  for (const item of mapping) {
    if (item && item.name) {
      const key = normalizeName(item.name);
      if (!byName.has(key)) byName.set(key, item);
    }
  }
  return byName;
}

// Stable pseudo item id for wiki entries whose item isn't in the GE catalogue
// (untradeable, but the wiki prices it via its cached `value`). These live
// far above real item ids so they can't collide.
function pseudoItemId(name) {
  let hash = 0;
  const str = String(name);
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return 100000000 + (hash % 899999999);
}

// Maps wiki entries onto catalogue items. With valuedFallback, an entry whose
// item isn't tradeable (not in the catalogue) still resolves when the wiki
// carries a numeric per-unit `value` — priced as a fixed cost, which is
// exactly how the wiki's own calculators price it.
//
// Returns { entries, unpricedNames }: `entries` is every entry resolved to a
// catalogue item (or, since #1448, to a stable pseudo item when nothing can
// price it), `unpricedNames` the names of those price-unknown entries.
// Returns null only for a structurally unusable list — not an array, an
// entry without a string name, a quantity that is missing or ≤ 0 — so the
// caller can keep skipping genuine wiki-data defects while storing variants
// whose only defect is a missing price.
function resolveEntries(
  entries,
  byName,
  { quantityKey = 'quantity', fixedCost = false, valuedFallback = false } = {}
) {
  if (!Array.isArray(entries)) return null;
  const resolved = [];
  const unpricedNames = [];
  for (const entry of entries) {
    if (!entry || typeof entry.name !== 'string') return null;
    const quantity = toNumber(entry[quantityKey]);
    if (quantity == null || quantity <= 0) return null;
    let item = byName.get(normalizeName(entry.name));
    let valuedFallbackUsed = false;
    let unpriced = false;
    if (!item && valuedFallback) {
      const value = toNumber(entry.value);
      if (value != null && value > 0) {
        item = { id: pseudoItemId(entry.name), name: entry.name, price: value };
        valuedFallbackUsed = true;
      }
    }
    if (!item) {
      // Price-unknown (#1448): the entry names a real thing — a value-0 or
      // value-less untradeable like Sign of the porter V — that neither the
      // catalogue nor a wiki value can price. Carried on the same stable
      // pseudo id the valued fallback uses, with NO price of any kind (the
      // wiki's 0 is its "no value" encoding, never stored as 0 gp), so the
      // variant stores and decoration answers prices_known: false — instead
      // of null, which used to drop the whole row.
      unpriced = true;
      unpricedNames.push(entry.name);
      item = { id: pseudoItemId(entry.name), name: entry.name, price: null };
    }
    const out = { item, quantity, isph: entry.isph === true };
    const wikiValue = toNumber(entry.value);
    const nonGemw = entry.pricetype && String(entry.pricetype).toLowerCase() !== 'gemw';
    if (
      fixedCost &&
      !unpriced &&
      ((nonGemw && wikiValue != null && wikiValue >= 0) || valuedFallbackUsed)
    ) {
      if (wikiValue != null && wikiValue >= 0) out.fixed_cost = wikiValue;
    }
    resolved.push(out);
  }
  return { entries: resolved, unpricedNames };
}

function methodEntry(resolved) {
  const entry = { id: Number(resolved.item.id), name: resolved.item.name, quantity: resolved.quantity };
  if (resolved.fixed_cost != null) entry.fixed_cost = resolved.fixed_cost;
  return entry;
}

function variantKeyFromEntries(inputs, outputs) {
  const norm = (list) =>
    (Array.isArray(list) ? list : [])
      .map((e) => ({ id: Number(e.id), q: Number(e.quantity) }))
      .filter((e) => Number.isFinite(e.id))
      .sort((a, b) => a.id - b.id || a.q - b.q);
  const payload = JSON.stringify({ i: norm(inputs), o: norm(outputs) });
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

// The reviewed content of one harvested method (issue #1308): the fields an
// audit reviews — name, skill, category, members flag, requirements, the
// inputs/outputs with their quantities, and the description — plus the
// method's own shape (xp, iterations rate, intensity, the variant labels and
// key). Deliberately left out: the wiki's stated profit, which is their live
// Grand Exchange snapshot and moves on every refresh, so a price-only refresh
// must not return a reviewed entry to unreviewed; the price figures the wiki
// itself computes at render time (issue #1493) — see priceBlindEntries below;
// and the identity/derived fields (slug_base, wiki_url, wiki_page,
// wiki_page_id, source), since a rename or a backfilled page id is not a
// content change.

// Strips the wiki's render-time computed price figures off one inputs/outputs
// entry list, without mutating it (the same method objects are serialized
// into the database by replaceWikiMethods, which needs the figures kept —
// they price the method's live computation as a fallback). An entry's
// reviewed content is its {id, name, quantity} shape (issue #1493): the wiki
// computes an entry's fixed_cost from its components' GE prices when it
// renders the page (a pricetype=calcvalue input, a value-priced fallback), so
// every price re-render rewrites those figures with no edit to the page and
// no change to what an audit reviews — the app recomputes prices live on
// every request and never trusts the wiki's cached figure. Any future
// price-derived entry field belongs in this strip, beside fixed_cost.
function priceBlindEntries(list) {
  if (!Array.isArray(list)) return list;
  return list.map((entry) => {
    if (!entry || typeof entry !== 'object' || entry.fixed_cost === undefined) return entry;
    const blind = { ...entry };
    delete blind.fixed_cost;
    return blind;
  });
}

function reviewedContent(m) {
  return {
    name: m.name ?? null,
    skill: m.skill ?? null,
    category: m.category ?? null,
    members: m.members ?? null,
    description: m.description ?? null,
    requirements: m.requirements ?? [],
    inputs: priceBlindEntries(m.inputs ?? []),
    outputs: priceBlindEntries(m.outputs ?? []),
    base_xp: m.base_xp ?? 0,
    iterations_per_hour: m.iterations_per_hour ?? null,
    intensity: m.intensity ?? null,
    version: m.version ?? null,
    version_label: m.version_label ?? null,
    variant_label: m.variant_label ?? null,
    variant_key: m.variant_key ?? null
  };
}

// A page-grain integer fingerprint of the reviewed content of every harvested
// method on one wiki page, shared by all of that page's rows (any variant
// change moves it for the whole page). Used as the row's recorded source
// state; the ledger compares it to an entry's wikiRevisionId. Price-derived
// figures are excluded (see reviewedContent and priceBlindEntries), so the
// wiki's price bot rewriting a stated profit — or the render-time computed
// component prices it recomputes on every render (#1493) — never moves it.
function pageSourceRevisionId(pageMethods) {
  const sorted = (Array.isArray(pageMethods) ? pageMethods : [pageMethods])
    .map((m) => (m && typeof m === 'object' ? m : {}))
    // Code-unit order via services/compareCodeUnits.js, not localeCompare:
    // collation depends on the machine's locale and ICU build, which would
    // make the fingerprint non-deterministic.
    .sort((a, b) => compareCodeUnits(a.variant_key || '', b.variant_key || ''))
    .map(reviewedContent);
  const payload = JSON.stringify(sorted);
  const hash = crypto.createHash('sha256').update(payload).digest('hex');
  const n = parseInt(hash.slice(0, 8), 16);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function skillRequirements(skills) {
  if (!Array.isArray(skills)) return [];
  return skills
    .filter((s) => s && typeof s.name === 'string')
    .slice(0, MAX_REQUIREMENTS)
    .map((s) => {
      const level = toNumber(s.level);
      return { type: 'skill', label: level != null ? `${s.name} ${level}` : s.name };
    });
}

function firstNumber(list) {
  return (Array.isArray(list) ? list : []).map(toNumber).find((n) => n != null);
}

// --- Recipes -----------------------------------------------------------------

function harvestRecipes(rows, byName) {
  const methods = [];
  let skipped = 0;
  // The bucket repeats page_name for variant recipes (members/F2P, etc.);
  // identical tuples are cache duplicates, distinct variants get suffixed
  // slugs at insert time.
  const seen = new Set();

  for (const row of rows) {
    const production = parseJsonColumn(row.production_json);
    const outputs = production ? resolveEntries(production.outputs, byName) : null;
    const materials = production ? resolveEntries(production.materials, byName) : null;
    // The recipes path keeps its stricter rule (#1448): an entry the
    // catalogue can't price (unpricedNames non-empty) still skips the row —
    // checked explicitly, so resolveEntries carrying price-unknown entries
    // for the mmg path cannot silently change what stores here.
    if (
      !production ||
      !outputs ||
      !materials ||
      outputs.unpricedNames.length > 0 ||
      materials.unpricedNames.length > 0 ||
      outputs.entries.length === 0
    ) {
      skipped++; // nothing sellable, or an item the catalogue can't price
      continue;
    }
    const tuple = JSON.stringify([row.page_name, outputs.entries, materials.entries]);
    // Figures-only is correct here, unlike harvestMmg's tuple (#1419): a
    // recipe row's stored identity is variantKeyFromEntries — a hash of these
    // same figures — so two rows of one page with identical outputs and
    // materials share one identity and cannot store as two rows regardless;
    // a real same-page recipe variant always differs in materials or outputs
    // (F2P vs Members essence, material tiers) and never enters this branch.
    if (seen.has(tuple)) {
      skipped++;
      continue;
    }
    seen.add(tuple);

    const skills = Array.isArray(production.skills) ? production.skills : [];
    const inputEntries = materials.entries.map(methodEntry);
    const outputEntries = outputs.entries.map(methodEntry);
    methods.push({
      slug_base: `wr-${slugify(row.page_name)}`,
      name: String(row.page_name),
      skill: skills.length && typeof skills[0].name === 'string' ? skills[0].name : null,
      category: 'production',
      members: toMembersFlag(production.members),
      description: null,
      requirements: skillRequirements(skills),
      inputs: inputEntries,
      outputs: outputEntries,
      base_xp: firstNumber(skills.map((s) => s && s.experience)) || 0,
      // Actions/hour is unknowable from recipe data; profit/iteration still
      // computes and the UI sorts null rates last.
      iterations_per_hour: null,
      wiki_url: wikiUrl(row.page_name),
      wiki_page: String(row.page_name),
      variant_key: variantKeyFromEntries(inputEntries, outputEntries),
      version: null,
      version_label: null,
      variant_label: null,
      intensity: null,
      source: 'wiki-recipe'
    });
  }
  disambiguateVariantNames(methods);
  return { methods, skipped };
}

// The buckets keep multiple VARIANT rows per page (F2P vs Members, with vs
// without an upgrade, different material tiers — the wiki's own version
// labels). Rather than N identically-named methods with different numbers,
// suffix each variant with what makes it different.
// The methods name ceiling is validate.js's NAME_MAX: parseName rejects
// anything longer on updates, so disambiguated variant names must stay inside
// it too.

// Cut to at most maxUnits UTF-16 code units without splitting a surrogate
// pair: a cut landing between the pair's two units backs off one unit and
// drops the whole character rather than storing a lone half (#1166).
function cutCodeUnitsSafe(text, maxUnits) {
  if (text.length <= maxUnits) return text;
  let cut = text.slice(0, maxUnits);
  const lastUnit = cut.charCodeAt(cut.length - 1);
  if (lastUnit >= 0xd800 && lastUnit <= 0xdbff) cut = cut.slice(0, -1);
  return cut;
}

function disambiguateVariantNames(methods) {
  const groups = new Map();
  for (const method of methods) {
    if (!groups.has(method.name)) groups.set(method.name, []);
    groups.get(method.name).push(method);
  }
  for (const group of groups.values()) {
    if (group.length === 1) continue;
    const siblingInputs = group.map((m) => new Set((m.inputs || []).map((i) => i.name)));
    const membersFlags = new Set(group.map((m) => m.members));
    const used = new Set();
    group.forEach((method, index) => {
      let suffix;
      if (method.variant_label) {
        suffix = String(method.variant_label).slice(0, 80);
      } else {
        // materials unique to this variant among its siblings
        const uniqueInputs = (method.inputs || [])
          .map((i) => i.name)
          .filter((name) => !siblingInputs.some((set, j) => j !== index && set.has(name)));
        if (uniqueInputs.length > 0) {
          suffix = uniqueInputs.slice(0, 2).join(' + ');
        } else if (membersFlags.size > 1) {
          suffix = method.members ? 'Members' : 'Free-to-play';
        } else {
          suffix = String(index + 1);
        }
      }
      // The candidate cuts the BASE to reserve room for the whole " (label)"
      // tail, so the suffix and the uniqueness counter always survive the
      // ceiling (#1166 — #1147's rule at this end): a page_name at the cap
      // used to slice the candidate from the left instead, which threw the
      // suffix away and landed every variant of the page on one identical
      // truncated string, and the loop below could then never change the
      // string it re-tested (the counter's digits sat past the cut), hanging
      // the harvest with its worker pinned.
      const candidate = (label) => {
        const tail = ` (${label})`;
        const base = cutCodeUnitsSafe(method.name, Math.max(0, NAME_MAX - tail.length));
        return `${base}${tail}`;
      };
      let finalName = candidate(suffix);
      let counter = 2;
      while (used.has(finalName)) {
        finalName = candidate(`${suffix} ${counter++}`);
      }
      used.add(finalName);
      method.name = finalName;
      method.variant_label = undefined;
    });
  }
}

// --- Money making guides -----------------------------------------------------

// The wiki lists quantities in two units: isph:false = per kill/action,
// isph:true = per hour. Mixed rows STACK them (the per-hour entry is an
// additional rate component, not a duplicate of the per-kill one — verified
// against the wiki's own stated values on e.g. the necrotic runes page).
// Normalize everything to per-iteration: per-kill stays; per-hour divides
// by the kills-per-hour rate. A method stated entirely in hourly
// quantities with no rate keeps them (one "iteration" == one hour).
function perIterationEntries(entries, kph) {
  const byItem = new Map();
  const addItem = (entry, quantity) => {
    const prev = byItem.get(entry.item.id);
    if (!prev) {
      byItem.set(entry.item.id, { ...entry, quantity });
    } else {
      prev.quantity += quantity;
    }
  };
  const allHourly = entries.every((e) => e.isph);
  for (const entry of entries) {
    if (!entry.isph) {
      addItem(entry, entry.quantity);
    } else if (kph != null && kph > 0) {
      addItem(entry, entry.quantity / kph);
    } else if (allHourly) {
      addItem(entry, entry.quantity);
    }
    // mixed with hourly entries but no rate: the hourly quantity is
    // uninterpretable per-iteration — dropped.
  }
  return [...byItem.values()].filter((e) => e.quantity > 0);
}

// mmg skill/quest/other fields are wiki-rendered HTML with the structured
// data living in data-mmg-* attributes.
function parseRequirementAttrs(html, attrName, type) {
  const out = [];
  const pattern = new RegExp(`data-mmg-${attrName}="([^"]+)"(?:[^>]*?data-mmg-imp="([^"]*)")?`, 'g');
  let match;
  while ((match = pattern.exec(String(html || ''))) !== null) {
    const recommended = match[2] === 'recommended';
    out.push({
      type,
      label: `${titleCase(match[1])}${recommended ? ' (recommended)' : ''}`
    });
  }
  // Fallback: some rows carry plain text (or markup without the data
  // attributes) — strip tags/links and use the lines as-is.
  if (out.length === 0) {
    const text = String(html || '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, '$1')
      .replace(/\[\[([^\]]*)\]\]/g, '$1')
      .replace(/&nbsp;/g, ' ')
      .trim();
    if (text && text !== 'None') {
      for (const line of text.split('\n')) {
        const label = line.replace(/^[\s*]+/, '').trim().slice(0, 200);
        if (label && label !== 'None') out.push({ type, label });
      }
    }
  }
  return out;
}

// skill attributes carry the level too: data-mmg-skill / data-mmg-level /
// data-mmg-imp. Match the whole tag, then read each attribute off it —
// order-agnostic and no lazy-quantifier traps.
function parseSkillRequirements(html) {
  const out = [];
  const pattern = /data-mmg-skill="([^"]+)"[^>]*>/g;
  let match;
  while ((match = pattern.exec(String(html || ''))) !== null) {
    const tag = match[0];
    const level = (tag.match(/data-mmg-level="(\d+)"/) || [])[1];
    const imp = (tag.match(/data-mmg-imp="([^"]*)"/) || [])[1];
    const name = titleCase(match[1]);
    const label = level ? `${name} ${level}` : name;
    out.push({ type: 'skill', label: imp === 'recommended' ? `${label} (recommended)` : label });
  }
  return out;
}

function parseMmgRequirements(data) {
  const skills = parseSkillRequirements(data.skill);
  const quests = parseRequirementAttrs(data.quest, 'quest', 'quest');
  const items = parseRequirementAttrs(data.other, 'item', 'item');
  // required skills first, then quests, then other prerequisites, then the
  // merely-recommended ones at the back.
  const ordered = [
    ...skills.filter((r) => !r.label.endsWith('(recommended)')),
    ...quests.filter((r) => !r.label.endsWith('(recommended)')),
    ...items.filter((r) => !r.label.endsWith('(recommended)')),
    ...skills.filter((r) => r.label.endsWith('(recommended)')),
    ...quests.filter((r) => r.label.endsWith('(recommended)')),
    ...items.filter((r) => r.label.endsWith('(recommended)'))
  ];
  const seen = new Set();
  return ordered
    .filter((req) => {
      if (seen.has(req.label)) return false;
      seen.add(req.label);
      return true;
    })
    .slice(0, MAX_REQUIREMENTS);
}

// Canonical JSON: object keys sorted, so a value parsed back from a stored
// column compares equal to the in-memory value that wrote it regardless of
// key order drift. Array order is meaningful (recipe steps) and preserved.
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

// The row's own figures, as one comparable string: what tells two variant
// rows of a page apart (dedupeVariantKeys pins rows to stored identities by
// it, #1255). The display name is deliberately left out — it is the page
// title at dedupe time but the disambiguated name once stored.
function contentFingerprint(inputs, outputs) {
  return canonicalJson([Array.isArray(inputs) ? inputs : [], Array.isArray(outputs) ? outputs : []]);
}

function stripWikiLinks(text) {
  return String(text || '')
    .replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, '$1')
    .replace(/\[\[([^\]]*)\]\]/g, '$1');
}

function mapCategory(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return 'other';
  const key = raw.trim().toLowerCase().split('/')[0];
  if (key === 'combat') return 'combat';
  return CATEGORY_MAP[key] || 'other';
}

// Two rows on one page can compute the same variant_key: the wiki repeats a
// `version` label across a page's variant rows (#1199 — an "Alternative"
// setup, a second table row), and two label-less rows fold onto one hash when
// only their shop-vs-GEMW pricing differs. The identity must stay unique per
// row — otherwise replaceWikiMethods updates the first variant's row over
// with the second's figures while imported_mmg still counts both — so the
// first row keeps the bare key and a repeat gets a deterministic occurrence
// suffix ("key #2"). The suffix skips keys already taken on the page (a bare
// label can be anything, including the suffixed form, and a taken bare label
// must never be stolen), so no two rows ever share one identity while the
// same page content yields the same keys on every harvest: surviving rows
// keep their id and slug, and only a genuinely changed page re-keys.
//
// #1255: the suffix counts the current harvest's rows alone, so relabelling
// the FIRST of two same-labelled rows dissolves the repeat and hands the bare
// key to the sibling — replaceWikiMethods then overwrites the first row's
// stored record with the sibling's figures and sweeps the sibling's own
// ("key #2") record. Deduping therefore consults the stored variants of the
// page: a row whose figures (inputs/outputs, compared structurally — never
// page order) match the stored record that held its unchanged label keeps
// that record's key. A row that relabelled — or whose figures changed —
// re-keys per the doctrine (variant_key still derives from the label),
// suffixing onward past the keys the sticky rows hold.
function dedupeVariantKeys(methods, storedVariants = []) {
  const byPage = new Map();
  for (const method of methods) {
    if (!byPage.has(method.wiki_page)) byPage.set(method.wiki_page, []);
    byPage.get(method.wiki_page).push(method);
  }
  if (byPage.size === 0) return;
  const storedByPage = new Map();
  for (const row of storedVariants) {
    if (
      !row ||
      typeof row.wiki_page !== 'string' ||
      typeof row.variant_key !== 'string' ||
      row.variant_key === ''
    ) {
      continue;
    }
    if (!byPage.has(row.wiki_page)) continue; // the page is not in this harvest
    if (!storedByPage.has(row.wiki_page)) storedByPage.set(row.wiki_page, []);
    storedByPage.get(row.wiki_page).push({
      key: row.variant_key,
      label: row.version_label ?? null,
      fingerprint: contentFingerprint(parseJsonColumn(row.inputs), parseJsonColumn(row.outputs)),
      claimed: false
    });
  }
  for (const [page, rows] of byPage) {
    const stored = storedByPage.get(page) || [];
    // A fingerprint shared by several stored rows (figures alone cannot tell
    // them apart) pins nothing: those rows fall back to the label algorithm.
    const fingerprintCounts = new Map();
    for (const s of stored) {
      fingerprintCounts.set(s.fingerprint, (fingerprintCounts.get(s.fingerprint) || 0) + 1);
    }
    for (const s of stored) s.unique = fingerprintCounts.get(s.fingerprint) === 1;

    // Sticky: a row whose figures match the record that held its unchanged
    // label keeps that record's key. First claim wins; the matching stored
    // row is spent so no two rows inherit one identity.
    const sticky = new Map();
    for (const row of rows) {
      const label = row.version_label ?? null;
      const fingerprint = contentFingerprint(row.inputs, row.outputs);
      const match = stored.find(
        (s) => s.unique && !s.claimed && s.label === label && s.fingerprint === fingerprint
      );
      if (match) {
        sticky.set(row, match.key);
        match.claimed = true;
      }
    }

    // Every bare key on the page is taken from the start: a repeat may never
    // inherit a key another row owns bare. The sticky keys are taken too —
    // a relabel onto a sibling's suffixed key suffixes onward, never steals.
    const taken = new Set(rows.map((row) => row.variant_key));
    const stickyKeys = new Set(sticky.values());
    for (const key of stickyKeys) taken.add(key);
    const occurrences = new Map();
    for (const row of rows) {
      const count = (occurrences.get(row.variant_key) || 0) + 1;
      occurrences.set(row.variant_key, count);
      if (sticky.has(row)) {
        row.variant_key = sticky.get(row);
        continue;
      }
      // A first occurrence keeps its bare key unless a sticky row holds it.
      if (count === 1 && !stickyKeys.has(row.variant_key)) continue;
      let suffix = 2;
      let key;
      do {
        key = `${row.variant_key} #${suffix}`;
        suffix += 1;
      } while (taken.has(key));
      row.variant_key = key;
      taken.add(key);
    }
  }
}

function harvestMmg(rows, byName, storedVariants = []) {
  const methods = [];
  let skipped = 0;
  const seen = new Set();

  for (const row of rows) {
    if (row.obsolete) {
      skipped++; // flagged obsolete on the wiki (column currently empty live)
      continue;
    }
    const data = parseJsonColumn(row.json);
    const rawInputs = data
      ? resolveEntries(data.inputs, byName, { quantityKey: 'qty', fixedCost: true, valuedFallback: true })
      : null;
    const rawOutputs = data
      ? resolveEntries(data.outputs, byName, { quantityKey: 'qty', fixedCost: true, valuedFallback: true })
      : null;
    // Only a structural defect skips the row (#1448): an entry nothing can
    // price comes back in entries as price-unknown and the variant still
    // stores — dropping a whole setup because one consumable (e.g. Sign of
    // the porter V on the runite-ore low-intensity variant) has no price
    // hid it from the app and the audit while its siblings showed. The skip
    // counter keeps meaning genuine wiki-data defects.
    if (!data || !rawInputs || !rawOutputs || rawOutputs.entries.length === 0) {
      skipped++;
      continue;
    }
    const kph = toNumber(data.prices && data.prices.default_kph);
    const inputs = perIterationEntries(rawInputs.entries, kph);
    const outputs = perIterationEntries(rawOutputs.entries, kph);
    if (outputs.length === 0) {
      skipped++; // nothing interpretable per-iteration
      continue;
    }
    const versionLabel =
      typeof data.version === 'string' && data.version.trim() !== ''
        ? data.version.trim()
        : null;
    // The tuple must match the stored identity below, not the figures alone:
    // the dedupe exists for the Cargo cache repeating identical rows, but two
    // same-figure variants of one page whose Version labels differ (Necromancy
    // vs Melee on "Killing abyssal beasts") are distinct identities and must
    // both store (#1419).
    const tuple = JSON.stringify([row.page_name, versionLabel, inputs, outputs]);
    if (seen.has(tuple)) {
      skipped++;
      continue;
    }
    seen.add(tuple);

    const entries = [...rawInputs.entries, ...rawOutputs.entries];
    // A method stated entirely in hourly quantities with no rate: one
    // "iteration" == one hour.
    const rate =
      kph != null && kph > 0
        ? Math.round(kph)
        : entries.every((e) => e.isph)
          ? 1
          : null;

    const requirements = parseMmgRequirements(data);

    // Prefer the per-iteration xp entry; hourly xp converts via the rate.
    const xpEntries = Array.isArray(data.xp) ? data.xp.filter(Boolean) : [];
    const xpEntry =
      xpEntries.find((x) => x.isph === false) ??
      (kph != null && kph > 0
        ? xpEntries.map((x) => (x.isph === true ? { ...x, xp: toNumber(x.xp) / kph } : x)).find((x) => x.xp != null)
        : xpEntries[0]);
    const skillFromXp = xpEntry && typeof xpEntry.skill === 'string' ? xpEntry.skill : null;
    const baseXp = xpEntry ? toNumber(xpEntry.xp) : null;
    const skillFromColumn =
      Array.isArray(row.skill) && typeof row.skill[0] === 'string' ? titleCase(row.skill[0]) : null;

    const activity = stripWikiLinks(data.activity).trim();
    const description = `${activity}${data.isperkill === true ? ' (per kill)' : ''}`.slice(0, DESCRIPTION_MAX);

    const mmgInputs = inputs.map(methodEntry);
    const mmgOutputs = outputs.map(methodEntry);
    methods.push({
      slug_base: `mmg-${slugify(row.page_name)}`,
      // page_name is "Money making guide/<title>" — display just the title.
      name: String(row.page_name).split('/').pop().trim(),
      // wiki variant label ("Free-to-play", "with Plant Power T4", …) —
      // used to disambiguate multi-variant pages after the loop.
      variant_label: versionLabel || undefined,
      skill: skillFromXp || skillFromColumn,
      category: mapCategory(data.category),
      members: toMembersFlag(data.members),
      description: description || null,
      requirements,
      inputs: mmgInputs,
      outputs: mmgOutputs,
      base_xp: baseXp || 0,
      iterations_per_hour: rate,
      // The wiki's own stated profit/hr at its last price snapshot — shown
      // alongside our live computation so users can cross-check the site.
      stated_profit:
        toNumber(data.prices && data.prices.default_value) > 0
          ? Math.round(toNumber(data.prices.default_value))
          : null,
      wiki_url: wikiUrl(row.page_name),
      wiki_page: String(row.page_name),
      version: versionLabel,
      version_label: versionLabel,
      variant_key: versionLabel || variantKeyFromEntries(mmgInputs, mmgOutputs),
      intensity: data.intensity ? String(data.intensity).slice(0, INTENSITY_MAX) : null,
      source: 'wiki-mmg'
    });
  }
  // Repeated keys get their occurrence suffix before the display names are
  // disambiguated, so the stored identities are unique even where the names
  // already were (#1199). The stored variants pin unchanged rows to their
  // records across label edits of their siblings (#1255).
  dedupeVariantKeys(methods, storedVariants);
  disambiguateVariantNames(methods);
  return { methods, skipped };
}

// --- Replace + insert ----------------------------------------------------------

// A full harvest upserts the wiki-sourced methods by their stable identity
// (source, wiki_page, variant_key) inside ONE transaction, so surviving rows
// keep their id and slug across harvests. Rows whose page is gone from the
// wiki (removed or hidden with a reason) are swept deterministically.
function replaceWikiMethods(db, methods) {
  // Ensure identity columns exist (idempotent, re-runnable).
  const { ensureMethodColumns } = require('./methodsSeed');
  ensureMethodColumns(db);

  const WIKI_SOURCES = ['wiki-recipe', 'wiki-mmg'];
  const sourceList = WIKI_SOURCES.map((s) => `'${s}'`).join(', ');

  const newKeys = new Set(
    methods.map((m) => `${m.source}\u0000${m.wiki_page}\u0000${m.variant_key}`)
  );

  db.transaction(() => {
    // Sweep: delete wiki rows whose stable identity is not in the new set
    // (page removed/hidden, or a variant that no longer exists).
    const existing = db
      .prepare(`SELECT id, source, wiki_page, variant_key FROM methods WHERE source IN (${sourceList})`)
      .all();
    for (const row of existing) {
      const key = `${row.source}\u0000${row.wiki_page}\u0000${row.variant_key}`;
      if (!newKeys.has(key)) {
        db.prepare('DELETE FROM methods WHERE id = ?').run(row.id);
      }
    }

    // Slugs share one namespace with seeds/custom methods; the wr-/mmg-
    // prefixes keep collisions to wiki rows themselves (dup page_name).
    const taken = new Set(db.prepare('SELECT slug FROM methods').all().map((r) => r.slug));
    const allocate = (base) => {
      let slug = base;
      let counter = 2;
      while (taken.has(slug)) {
        slug = `${base}-${counter}`;
        counter += 1;
      }
      taken.add(slug);
      return slug;
    };

    const selectExisting = db.prepare(
      `SELECT * FROM methods WHERE source = ? AND wiki_page = ? AND variant_key = ?`
    );
    const update = db.prepare(
      `UPDATE methods SET
         name = ?, skill = ?, category = ?, members = ?, description = ?,
         requirements = ?, inputs = ?, outputs = ?, base_xp = ?,
         iterations_per_hour = ?, wiki_url = ?, intensity = ?, stated_profit = ?,
         version = ?, version_label = ?, variant_label = ?, wiki_page = ?,
         wiki_page_id = COALESCE(?, wiki_page_id), variant_key = ?,
         wiki_revision_id = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`
    );
    const insert = db.prepare(
      `INSERT INTO methods (
         slug, name, skill, category, members, description, requirements,
         inputs, outputs, base_xp, iterations_per_hour, wiki_url, intensity, source,
         stated_profit, wiki_page, wiki_page_id, variant_key, version, version_label,
         variant_label, wiki_revision_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    // A page-grain fingerprint shared by every variant of a page: any change to
    // any variant moves the recorded state for the whole page.
    const pageRevision = new Map();
    for (const m of methods) {
      if (!pageRevision.has(m.wiki_page)) {
        pageRevision.set(
          m.wiki_page,
          pageSourceRevisionId(methods.filter((x) => x.wiki_page === m.wiki_page))
        );
      }
    }

    for (const m of methods) {
      const row = selectExisting.get(m.source, m.wiki_page, m.variant_key);
      const revisionId = pageRevision.get(m.wiki_page);
      const params = [
        m.name,
        m.skill,
        m.category,
        m.members ? 1 : 0,
        m.description,
        JSON.stringify(m.requirements),
        JSON.stringify(m.inputs),
        JSON.stringify(m.outputs),
        m.base_xp,
        m.iterations_per_hour,
        m.wiki_url,
        m.intensity,
        m.stated_profit ?? null,
        m.version ?? null,
        m.version_label ?? null,
        m.variant_label != null ? String(m.variant_label) : null,
        m.wiki_page,
        m.wiki_page_id ?? null,
        m.variant_key,
        revisionId
      ];
      if (row) {
        update.run(...params, row.id);
      } else {
        const slug = allocate(m.slug_base);
        insert.run(
          slug,
          m.name,
          m.skill,
          m.category,
          m.members ? 1 : 0,
          m.description,
          JSON.stringify(m.requirements),
          JSON.stringify(m.inputs),
          JSON.stringify(m.outputs),
          m.base_xp,
          m.iterations_per_hour,
          m.wiki_url,
          m.intensity,
          m.source,
          m.stated_profit ?? null,
          m.wiki_page,
          m.wiki_page_id ?? null,
          m.variant_key,
          m.version ?? null,
          m.version_label ?? null,
          m.variant_label != null ? String(m.variant_label) : null,
          revisionId
        );
      }
    }
  })();
}

async function performHarvest() {
  const db = getDatabase();
  harvestStatus.beginHarvest(db, STATUS);
  setMeta(db, 'methods_stage', 'recipes');

  const byName = await buildItemIndex();

  const recipeRows = await fetchAllRows('recipe', RECIPE_SELECT);
  const recipes = harvestRecipes(recipeRows, byName);
  setMeta(db, 'methods_imported_recipes', recipes.methods.length);
  setMeta(db, 'methods_stage', 'mmg');

  const mmgRows = await fetchAllRows('money_making_guide', MMG_SELECT);
  // The stored identities dedupeVariantKeys pins unchanged rows to (#1255);
  // ensureMethodColumns first, so a database from before the identity columns
  // reads them safely. replaceWikiMethods re-runs the same idempotent call.
  const { ensureMethodColumns } = require('./methodsSeed');
  ensureMethodColumns(db);
  const storedVariants = db
    .prepare(
      `SELECT wiki_page, variant_key, version_label, inputs, outputs
         FROM methods WHERE source = 'wiki-mmg'`
    )
    .all();
  const mmg = harvestMmg(mmgRows, byName, storedVariants);

  // Store the stable wiki page id beside the title (issue #753): the review
  // ledger matches by it first, so a renamed page keeps its review. Cache
  // first -- titles already resolved cost no request -- and a failed pass
  // leaves ids null, which the ledger's title fallback tolerates.
  const methods = [...recipes.methods, ...mmg.methods];
  const pageIds = await wikiTitles.resolvePageIds(methods.map((m) => m.wiki_page));
  for (const method of methods) {
    method.wiki_page_id = pageIds.get(method.wiki_page) || null;
  }

  replaceWikiMethods(db, methods);

  // Re-apply the review ledger after the upsert (Goal 2): surviving rows keep
  // their status, new rows are unreviewed, and a row whose entry changed is
  // relabelled. The ledger logs its own problems; even an unexpected failure
  // here never fails the harvest that already wrote its rows.
  try {
    reviewLedger.applyReviewLedger({ db });
  } catch (ledgerError) {
    console.error('Review ledger could not be applied after the methods harvest:', ledgerError.message);
  }

  setMeta(db, 'methods_imported_mmg', mmg.methods.length);
  setMeta(db, 'methods_skipped', recipes.skipped + mmg.skipped);
  setMeta(db, 'methods_stage', 'complete');
  harvestStatus.finishHarvest(db, STATUS);
}

// Kicks (or joins) the single in-flight run. The returned promise always
// resolves — failures are logged and recorded as status 'error'.
function runMethodsHarvest() {
  if (currentRun) return currentRun;
  currentRun = performHarvest()
    .then(() => {
      // The harvest just wrote requirement rows: resolve any new labels in
      // the background (debounced, fire-and-forget — never waits on the
      // wiki API; failures log and retry on the next trigger).
      wikiTitles.schedulePendingTitlesResolution();
    })
    .catch((error) => {
      console.error('Methods harvest failed:', error && error.message);
      try {
        harvestStatus.failHarvest(getDatabase(), STATUS);
      } catch (metaError) {
        console.error('Methods harvest status update failed:', metaError && metaError.message);
      }
    })
    .finally(() => {
      currentRun = null;
    });
  return currentRun;
}

function isRunning() {
  return currentRun !== null;
}

function getMethodsHarvestStatus() {
  const db = getDatabase();
  return {
    ...harvestStatus.readHarvestStatus(db, STATUS, currentRun !== null),
    stage: getMetaValue(db, 'methods_stage') || 'complete'
  };
}

// The pure field-derivers and the mmg select are exported beside the run
// control: review-sweep.js's compare mode (issue #1458) re-derives a stored
// method row's compared fields from a re-read Bucket row through these same
// functions, so both sides of its comparison are the harvest's own
// derivations rather than a second copy of them.
module.exports = {
  runMethodsHarvest,
  isRunning,
  getMethodsHarvestStatus,
  pageSourceRevisionId,
  MMG_SELECT,
  parseJsonColumn,
  toNumber,
  toMembersFlag,
  parseMmgRequirements,
  mapCategory,
  canonicalJson
};
