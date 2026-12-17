// Harvests the wiki's structured `recipe` and `money_making_guide` buckets
// into the methods table as live-computed money-making methods. Wiki item
// names join against the RS3 item catalogue; a row only imports when every input
// and output resolves there — prices recompute live on every request, so the
// wiki's cached numbers are never stored.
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
const { getDatabase } = require('../models/database');

const RECIPE_SELECT = ['page_name', 'production_json'];
const MMG_SELECT = ['page_name', 'json', 'skill', 'obsolete'];

const INSERT_CHUNK = 500;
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

function setMeta(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)').run(key, String(value));
}

function getMetaValue(db, key) {
  const row = db.prepare('SELECT value FROM harvest_meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

function getMetaInt(db, key) {
  const parsed = Number(getMetaValue(db, key));
  return Number.isFinite(parsed) ? parsed : 0;
}

// Catalogue names and wiki names disagree on casing/whitespace; compare on a
// collapsed lowercase form.
function normalizeName(name) {
  return String(name).trim().toLowerCase().replace(/\s+/g, ' ');
}

function slugify(name) {
  const base = String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return base || 'method';
}

function parseJsonColumn(raw) {
  if (raw == null) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch (err) {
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
  return `https://runescape.wiki/w/${encodeURIComponent(String(pageName))}`;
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
function resolveEntries(
  entries,
  byName,
  { quantityKey = 'quantity', fixedCost = false, valuedFallback = false } = {}
) {
  if (!Array.isArray(entries)) return null;
  const resolved = [];
  for (const entry of entries) {
    if (!entry || typeof entry.name !== 'string') return null;
    const quantity = toNumber(entry[quantityKey]);
    if (quantity == null || quantity <= 0) return null;
    let item = byName.get(normalizeName(entry.name));
    let valuedFallbackUsed = false;
    if (!item && valuedFallback) {
      const value = toNumber(entry.value);
      if (value != null && value > 0) {
        item = { id: pseudoItemId(entry.name), name: entry.name, price: value };
        valuedFallbackUsed = true;
      }
    }
    if (!item) return null;
    const out = { item, quantity, isph: entry.isph === true };
    const wikiValue = toNumber(entry.value);
    const nonGemw = entry.pricetype && String(entry.pricetype).toLowerCase() !== 'gemw';
    if (fixedCost && ((nonGemw && wikiValue != null && wikiValue >= 0) || valuedFallbackUsed)) {
      if (wikiValue != null && wikiValue >= 0) out.fixed_cost = wikiValue;
    }
    resolved.push(out);
  }
  return resolved;
}

function methodEntry(resolved) {
  const entry = { id: Number(resolved.item.id), name: resolved.item.name, quantity: resolved.quantity };
  if (resolved.fixed_cost != null) entry.fixed_cost = resolved.fixed_cost;
  return entry;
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
    if (!production || !outputs || !materials || outputs.length === 0) {
      skipped++; // nothing sellable, or an item the catalogue can't price
      continue;
    }
    const tuple = JSON.stringify([row.page_name, outputs, materials]);
    if (seen.has(tuple)) {
      skipped++;
      continue;
    }
    seen.add(tuple);

    const skills = Array.isArray(production.skills) ? production.skills : [];
    methods.push({
      slug_base: `wr-${slugify(row.page_name)}`,
      name: String(row.page_name),
      skill: skills.length && typeof skills[0].name === 'string' ? skills[0].name : null,
      category: 'production',
      members: toMembersFlag(production.members),
      description: null,
      requirements: skillRequirements(skills),
      inputs: materials.map(methodEntry),
      outputs: outputs.map(methodEntry),
      base_xp: firstNumber(skills.map((s) => s && s.experience)) || 0,
      // Actions/hour is unknowable from recipe data; profit/iteration still
      // computes and the UI sorts null rates last.
      iterations_per_hour: null,
      wiki_url: wikiUrl(row.page_name),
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
      let finalName = `${method.name} (${suffix})`.slice(0, 200);
      let counter = 2;
      while (used.has(finalName)) {
        finalName = `${method.name} (${suffix} ${counter++})`.slice(0, 200);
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

function harvestMmg(rows, byName) {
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
    if (!data || !rawInputs || !rawOutputs || rawOutputs.length === 0) {
      skipped++;
      continue;
    }
    const kph = toNumber(data.prices && data.prices.default_kph);
    const inputs = perIterationEntries(rawInputs, kph);
    const outputs = perIterationEntries(rawOutputs, kph);
    if (outputs.length === 0) {
      skipped++; // nothing interpretable per-iteration
      continue;
    }
    const tuple = JSON.stringify([row.page_name, inputs, outputs]);
    if (seen.has(tuple)) {
      skipped++;
      continue;
    }
    seen.add(tuple);

    const entries = [...rawInputs, ...rawOutputs];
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

    methods.push({
      slug_base: `mmg-${slugify(row.page_name)}`,
      // page_name is "Money making guide/<title>" — display just the title.
      name: String(row.page_name).split('/').pop().trim(),
      // wiki variant label ("Free-to-play", "with Plant Power T4", …) —
      // used to disambiguate multi-variant pages after the loop.
      variant_label:
        typeof data.version === 'string' && data.version.trim() !== ''
          ? data.version.trim()
          : undefined,
      skill: skillFromXp || skillFromColumn,
      category: mapCategory(data.category),
      members: toMembersFlag(data.members),
      description: description || null,
      requirements,
      inputs: inputs.map(methodEntry),
      outputs: outputs.map(methodEntry),
      base_xp: baseXp || 0,
      iterations_per_hour: rate,
      // The wiki's own stated profit/hr at its last price snapshot — shown
      // alongside our live computation so users can cross-check the site.
      stated_profit:
        toNumber(data.prices && data.prices.default_value) > 0
          ? Math.round(toNumber(data.prices.default_value))
          : null,
      wiki_url: wikiUrl(row.page_name),
      intensity: data.intensity ? String(data.intensity).slice(0, INTENSITY_MAX) : null,
      source: 'wiki-mmg'
    });
  }
  disambiguateVariantNames(methods);
  return { methods, skipped };
}

// --- Replace + insert ----------------------------------------------------------

// A full harvest replaces the wiki-sourced methods in ONE transaction:
// DELETE both sources, then chunked prepared inserts. Seeds and custom
// methods never participate.
function replaceWikiMethods(db, methods) {
  // stated_profit column (wiki's own cached profit/hr) — added by migration
  // for databases created before it existed.
  const columns = db.prepare('PRAGMA table_info(methods)').all().map((c) => c.name);
  if (!columns.includes('stated_profit')) {
    db.prepare('ALTER TABLE methods ADD COLUMN stated_profit REAL').run();
  }
  const insert = db.prepare(
    `INSERT INTO methods (
       slug, name, skill, category, members, description, requirements,
       inputs, outputs, base_xp, iterations_per_hour, wiki_url, intensity, source, stated_profit
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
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

  const rows = methods.map((m) => [
    allocate(m.slug_base),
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
    m.stated_profit ?? null
  ]);

  db.transaction(() => {
    db.prepare(`DELETE FROM methods WHERE source IN ('wiki-recipe', 'wiki-mmg')`).run();
    for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
      for (const params of rows.slice(i, i + INSERT_CHUNK)) insert.run(params);
    }
  })();
}

async function performHarvest() {
  const db = getDatabase();
  setMeta(db, 'methods_status', 'running');
  setMeta(db, 'methods_stage', 'recipes');

  const byName = await buildItemIndex();

  const recipeRows = await fetchAllRows('recipe', RECIPE_SELECT);
  const recipes = harvestRecipes(recipeRows, byName);
  setMeta(db, 'methods_imported_recipes', recipes.methods.length);
  setMeta(db, 'methods_stage', 'mmg');

  const mmgRows = await fetchAllRows('money_making_guide', MMG_SELECT);
  const mmg = harvestMmg(mmgRows, byName);

  replaceWikiMethods(db, [...recipes.methods, ...mmg.methods]);

  setMeta(db, 'methods_imported_mmg', mmg.methods.length);
  setMeta(db, 'methods_skipped', recipes.skipped + mmg.skipped);
  setMeta(db, 'methods_last_harvest', new Date().toISOString());
  setMeta(db, 'methods_stage', 'complete');
  setMeta(db, 'methods_status', 'done');
}

// Kicks (or joins) the single in-flight run. The returned promise always
// resolves — failures are logged and recorded as status 'error'.
function runMethodsHarvest() {
  if (currentRun) return currentRun;
  currentRun = performHarvest()
    .catch((error) => {
      console.error('Methods harvest failed:', error && error.message);
      try {
        setMeta(getDatabase(), 'methods_status', 'error');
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
  let status = getMetaValue(db, 'methods_status') || 'idle';
  // 'running' in storage without a live in-process run means the process
  // died mid-harvest — report it as the error it is.
  if (status === 'running' && !currentRun) status = 'error';
  return {
    status: currentRun ? 'running' : status,
    stage: getMetaValue(db, 'methods_stage') || 'complete',
    imported_recipes: getMetaInt(db, 'methods_imported_recipes'),
    imported_mmg: getMetaInt(db, 'methods_imported_mmg'),
    skipped: getMetaInt(db, 'methods_skipped'),
    last_harvest: getMetaValue(db, 'methods_last_harvest')
  };
}

module.exports = { runMethodsHarvest, isRunning, getMethodsHarvestStatus };
