const express = require('express');
const router = express.Router();
const { run, getAll, getOne } = require('../models/database');
const {
  validationMessage,
  parsePositiveInteger,
  parseName,
  parseOptionalText,
  parseWikiUrl,
  parseBoolean,
  NAME_MAX
} = require('../middleware/validate');
const { getItemMapping } = require('../services/weirdgloop');
const { pageUrl } = require('../services/wiki');
const { ensureSeeded } = require('../services/methodsSeed');
const wikiHarvest = require('../services/wikiHarvest');
const wikiTitles = require('../services/wikiTitles');
const { taxOnSale } = require('../services/geTax');

const CATEGORIES = ['processing', 'production', 'gathering', 'combat', 'other'];
// Mirrors the share codec's accepted requirement types so methods imported
// from share links POST cleanly.
const REQUIREMENT_TYPES = ['skill', 'quest', 'item', 'other', 'level', 'currency'];
const MAX_LIST_ENTRIES = 50;
const MAX_QUANTITY = 1000000;
const MAX_RATE = 1000000;
const MAX_SKILL_CHARS = 100;
const MAX_DESCRIPTION_CHARS = 5000;

// Wiki guides label effort Low/Medium/High, but free text stays editable.
const MAX_INTENSITY_CHARS = 50;
const REQUIREMENT_LABEL_MAX = 300;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const SEED_READONLY_MESSAGE = 'Seed methods are read-only — duplicate it first';
const WIKI_READONLY_MESSAGE = 'Wiki-imported methods are read-only — duplicate it first to customise';
// Seeds and wiki-harvested rows ship read-only; only custom methods mutate.
const READONLY_BY_SOURCE = {
  seed: SEED_READONLY_MESSAGE,
  'wiki-recipe': WIKI_READONLY_MESSAGE,
  'wiki-mmg': WIKI_READONLY_MESSAGE
};
const WIKI_SOURCE_SQL = "source IN ('wiki-recipe', 'wiki-mmg')";
// ?origin= filter — 'all' keeps the historic custom-or-visible-seed view.
const ORIGIN_WHERE = {
  all: null,
  seed: "source = 'seed' AND is_seed_visible = 1",
  custom: "source = 'custom'",
  wiki: WIKI_SOURCE_SQL
};

function parseIdParam(raw) {
  return /^\d+$/.test(raw) ? Number(raw) : null;
}

// --- Decoration -----------------------------------------------------------

// Attach live-catalogue economics to a stored method row.
function decorateMethod(row, itemsById) {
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

// --- Validation -----------------------------------------------------------

// Integer 1..1,000,000 (method items and rates cap below the global 1e9).
function parseCappedInteger(value, fieldName, max, maxLabel) {
  const parsed = parsePositiveInteger(value, fieldName);
  if (!parsed.ok) return parsed;
  if (parsed.value > max) {
    return { ok: false, message: `${fieldName} must be between 1 and ${maxLabel}` };
  }
  return parsed;
}

// Validates an inputs/outputs list against the live catalogue. Returns normalized
// [{id, name, quantity}] — names default to the catalogue's official name.
function parseItemList(raw, fieldName, itemsById) {
  if (raw === undefined || raw === null) {
    return { ok: true, value: [] };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, message: `${fieldName} must be an array` };
  }
  if (raw.length > MAX_LIST_ENTRIES) {
    return { ok: false, message: `${fieldName} cannot have more than ${MAX_LIST_ENTRIES} entries` };
  }
  const parsed = [];
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, message: `${fieldName}[${i}] must be an object with id, name and quantity` };
    }
    const id = parsePositiveInteger(entry.id, `${fieldName}[${i}].id`);
    if (!id.ok) return { ok: false, message: id.message };
    const item = itemsById.get(id.value);
    if (!item) {
      return { ok: false, message: `${fieldName}[${i}].id ${id.value} is not a known item` };
    }
    let name = item.name;
    if (entry.name !== undefined && entry.name !== null) {
      const parsedName = parseOptionalText(entry.name, `${fieldName}[${i}].name`, NAME_MAX);
      if (!parsedName.ok) return { ok: false, message: parsedName.message };
      name = parsedName.value || item.name;
    }
    const quantity = parseCappedInteger(
      entry.quantity === undefined ? 1 : entry.quantity,
      `${fieldName}[${i}].quantity`,
      MAX_QUANTITY,
      String(MAX_QUANTITY)
    );
    if (!quantity.ok) return { ok: false, message: quantity.message };
    parsed.push({ id: id.value, name, quantity: quantity.value });
  }
  return { ok: true, value: parsed };
}

function parseRequirements(raw) {
  if (raw === undefined || raw === null) {
    return { ok: true, value: [] };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, message: 'requirements must be an array' };
  }
  if (raw.length > MAX_LIST_ENTRIES) {
    return { ok: false, message: `requirements cannot have more than ${MAX_LIST_ENTRIES} entries` };
  }
  const parsed = [];
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, message: `requirements[${i}] must be an object with type and label` };
    }
    const type = entry.type === undefined || entry.type === null ? 'other' : entry.type;
    if (typeof type !== 'string' || !REQUIREMENT_TYPES.includes(type.trim().toLowerCase())) {
      return {
        ok: false,
        message: `requirements[${i}].type must be one of ${REQUIREMENT_TYPES.join(', ')}`
      };
    }
    const label = parseOptionalText(entry.label, `requirements[${i}].label`, REQUIREMENT_LABEL_MAX);
    if (!label.ok) return { ok: false, message: label.message };
    if (!label.value) {
      return { ok: false, message: `requirements[${i}].label must not be empty` };
    }
    parsed.push({ type: type.trim().toLowerCase(), label: label.value });
  }
  return { ok: true, value: parsed };
}

function parseBaseXp(value, fieldName) {
  if (value === undefined || value === null) return { ok: true, value: 0 };
  let candidate = value;
  if (typeof candidate === 'string') {
    candidate = candidate.trim() === '' ? 0 : Number(candidate);
  }
  if (typeof candidate !== 'number' || !Number.isFinite(candidate) || candidate < 0) {
    return { ok: false, message: `${fieldName} must be a number of at least 0` };
  }
  return { ok: true, value: candidate };
}

function parseRate(value, fieldName) {
  if (value === undefined || value === null || value === '' || value === 0 || value === '0') {
    // 0/empty means "rate unknown" — the builder form sends 0 when unset
    return { ok: true, value: null };
  }
  return parseCappedInteger(value, fieldName, MAX_RATE, String(MAX_RATE));
}

function parseCategory(value) {
  if (value === undefined || value === null || value === '') {
    return { ok: true, value: null };
  }
  if (typeof value !== 'string' || !CATEGORIES.includes(value.trim().toLowerCase())) {
    return { ok: false, message: `category must be one of ${CATEGORIES.join(', ')}` };
  }
  return { ok: true, value: value.trim().toLowerCase() };
}

// Validates a create/update payload. In partial mode only provided fields
// are checked and returned; in full mode missing optionals get defaults.
// Returns { ok, values } or { ok: false, message }.
function validateMethodPayload(body, itemsById, { partial }) {
  const values = {};
  const has = (field) => body[field] !== undefined;

  if (!partial || has('name')) {
    const name = parseName(body.name, 'name');
    if (!name.ok) return name;
    values.name = name.value;
  }
  if (!partial || has('skill')) {
    const skill = parseOptionalText(has('skill') ? body.skill : undefined, 'skill', MAX_SKILL_CHARS);
    if (!skill.ok) return skill;
    values.skill = skill.value || null;
  }
  if (!partial || has('category')) {
    const category = parseCategory(has('category') ? body.category : undefined);
    if (!category.ok) return category;
    values.category = category.value;
  }
  if (!partial || has('members')) {
    const members = has('members') ? parseBoolean(body.members, 'members') : { ok: true, value: true };
    if (!members.ok) return members;
    values.members = members.value;
  }
  if (!partial || has('description')) {
    const description = parseOptionalText(
      has('description') ? body.description : undefined,
      'description',
      MAX_DESCRIPTION_CHARS
    );
    if (!description.ok) return description;
    values.description = description.value;
  }
  if (!partial || has('wiki_url')) {
    const url = parseWikiUrl(has('wiki_url') ? body.wiki_url : undefined, 'wiki_url');
    if (!url.ok) return url;
    values.wiki_url = url.value;
  }
  if (!partial || has('intensity')) {
    const intensity = parseOptionalText(
      has('intensity') ? body.intensity : undefined,
      'intensity',
      MAX_INTENSITY_CHARS
    );
    if (!intensity.ok) return intensity;
    values.intensity = intensity.value;
  }
  if (!partial || has('requirements')) {
    const requirements = parseRequirements(has('requirements') ? body.requirements : undefined);
    if (!requirements.ok) return requirements;
    values.requirements = requirements.value;
  }
  if (!partial || has('inputs')) {
    const inputs = parseItemList(has('inputs') ? body.inputs : undefined, 'inputs', itemsById);
    if (!inputs.ok) return inputs;
    values.inputs = inputs.value;
  }
  if (!partial || has('outputs')) {
    const outputs = parseItemList(has('outputs') ? body.outputs : undefined, 'outputs', itemsById);
    if (!outputs.ok) return outputs;
    values.outputs = outputs.value;
  }
  if (!partial || has('base_xp')) {
    const baseXp = parseBaseXp(has('base_xp') ? body.base_xp : undefined, 'base_xp');
    if (!baseXp.ok) return baseXp;
    values.base_xp = baseXp.value;
  }
  if (!partial || has('iterations_per_hour')) {
    const rate = parseRate(has('iterations_per_hour') ? body.iterations_per_hour : undefined, 'iterations_per_hour');
    if (!rate.ok) return rate;
    values.iterations_per_hour = rate.value;
  }

  return { ok: true, values };
}

// --- Persistence helpers ----------------------------------------------------

function slugify(name) {
  const base = String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return base || 'method';
}

// Custom methods share a name-based slug space with seeds; append a counter
// until unique.
function uniqueSlug(name) {
  const base = slugify(name);
  let candidate = base;
  let counter = 2;
  while (getOne('SELECT 1 FROM methods WHERE slug = ?', [candidate])) {
    candidate = `${base}-${counter}`;
    counter += 1;
  }
  return candidate;
}

function insertMethod(values) {
  const result = run(
    `INSERT INTO methods (
       slug, name, skill, category, members, description, requirements,
       inputs, outputs, base_xp, iterations_per_hour, wiki_url, intensity, source
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'custom')`,
    [
      uniqueSlug(values.name),
      values.name,
      values.skill,
      values.category,
      values.members ? 1 : 0,
      values.description,
      JSON.stringify(values.requirements),
      JSON.stringify(values.inputs),
      JSON.stringify(values.outputs),
      values.base_xp,
      values.iterations_per_hour,
      values.wiki_url,
      values.intensity
    ]
  );
  return getOne('SELECT * FROM methods WHERE id = ?', [Number(result.lastInsertRowid)]);
}

function findMethod(id) {
  return getOne(
    'SELECT * FROM methods WHERE id = ? AND (source = \'custom\' OR is_seed_visible = 1)',
    [id]
  );
}

// '<name> (copy)' trimmed to fit the 200-char column.
function copyName(name) {
  return `${String(name).slice(0, NAME_MAX - 7)} (copy)`;
}

// --- Routes -----------------------------------------------------------------

// List methods decorated with live economics.
// ?skill=&category=&search=&members=(all|f2p|members)&sort=(profit_hr|profit_iter|xp_hr|name)&direction=&limit=&offset=&origin=(all|seed|custom|wiki)
router.get('/', async (req, res, next) => {
  try {
    await ensureSeeded();
    const { skill, category, search, members, sort, direction } = req.query;
    const limitRaw = parseInt(req.query.limit, 10);
    const offsetRaw = parseInt(req.query.offset, 10);
    const limit = Number.isInteger(limitRaw) ? Math.min(Math.max(limitRaw, 1), MAX_LIMIT) : DEFAULT_LIMIT;
    const offset = Number.isInteger(offsetRaw) && offsetRaw > 0 ? offsetRaw : 0;

    const originRaw = req.query.origin === undefined ? 'all' : String(req.query.origin);
    const origin = Object.prototype.hasOwnProperty.call(ORIGIN_WHERE, originRaw) ? originRaw : 'all';

    const rows = getAll(
      origin === 'all'
        ? 'SELECT * FROM methods WHERE source = \'custom\' OR is_seed_visible = 1'
        : `SELECT * FROM methods WHERE ${ORIGIN_WHERE[origin]}`
    );

    // A read never starts wiki work (the local API guard waves every GET
    // through): harvesting happens on POST /harvest and in the startup refresh.
    const itemsById = await loadItemIndex();
    let methods = rows.map((row) => decorateMethod(row, itemsById));

    if (skill) {
      const wanted = String(skill).toLowerCase();
      methods = methods.filter((m) => (m.skill || '').toLowerCase() === wanted);
    }
    if (category) {
      const wanted = String(category).toLowerCase();
      methods = methods.filter((m) => (m.category || '') === wanted);
    }
    if (search) {
      const needle = String(search).toLowerCase();
      methods = methods.filter((m) => m.name.toLowerCase().includes(needle));
    }
    if (members === 'f2p') {
      methods = methods.filter((m) => !m.members);
    } else if (members === 'members') {
      methods = methods.filter((m) => m.members);
    }

    const sortKey = ['profit_hr', 'profit_iter', 'xp_hr', 'name'].includes(sort) ? sort : 'profit_hr';
    const dir = direction === 'asc' || direction === 'desc' ? direction : (sortKey === 'name' ? 'asc' : 'desc');
    const numericKey = { profit_hr: 'profitPerHour', profit_iter: 'profitPerIteration', xp_hr: 'xpPerHour' }[sortKey];
    methods.sort((a, b) => {
      // Null economics always sort last regardless of direction.
      if (numericKey) {
        const aNull = a[numericKey] == null;
        const bNull = b[numericKey] == null;
        if (aNull !== bNull) return aNull ? 1 : -1;
      }
      let cmp;
      if (numericKey) {
        cmp = a[numericKey] - b[numericKey];
      } else {
        cmp = String(a.name).localeCompare(String(b.name));
      }
      if (cmp === 0) cmp = String(a.name).localeCompare(String(b.name));
      return dir === 'asc' ? cmp : -cmp;
    });

    const total = methods.length;
    const page = methods.slice(offset, offset + limit);
    res.json({ total, limit, offset, methods: page });
  } catch (error) {
    next(error);
  }
});

// Manual re-run of the wiki import (recipes + money-making guides).
router.post('/harvest', (req, res) => {
  if (wikiHarvest.isRunning()) {
    return res.status(409).json({
      error: { message: 'Methods harvest already in progress', status: 409 }
    });
  }
  wikiHarvest.runMethodsHarvest();
  res.status(202).json({ status: 'running' });
});

// Harvest progress: {status, stage, imported_recipes, imported_mmg, skipped, last_harvest}.
router.get('/harvest-status', (req, res) => {
  res.json(wikiHarvest.getMethodsHarvestStatus());
});

// Single method with full decoration.
router.get('/:id', async (req, res, next) => {
  try {
    await ensureSeeded();
    const id = parseIdParam(req.params.id);
    const row = id != null ? findMethod(id) : null;
    if (!row) {
      return res.status(404).json({ error: { message: 'Method not found', status: 404 } });
    }
    const itemsById = await loadItemIndex();
    res.json({ method: decorateMethod(row, itemsById) });
  } catch (error) {
    next(error);
  }
});

// Create a custom method.
router.post('/', async (req, res, next) => {
  try {
    await ensureSeeded();
    const itemsById = await loadItemIndex();
    const validated = validateMethodPayload(req.body || {}, itemsById, { partial: false });
    if (!validated.ok) {
      return res.status(422).json(validationMessage(validated.message));
    }
    const row = insertMethod(validated.values);
    // New requirement labels may need resolving: trigger a background pass
    // (debounced, fire-and-forget — the response never waits on the wiki API;
    // failures log and retry on the next trigger).
    wikiTitles.schedulePendingTitlesResolution();
    res.status(201).json({
      message: 'Method created successfully',
      method: decorateMethod(row, itemsById)
    });
  } catch (error) {
    next(error);
  }
});

// Update a custom method (seeds are read-only).
router.put('/:id', async (req, res, next) => {
  try {
    await ensureSeeded();
    const id = parseIdParam(req.params.id);
    const row = id != null ? findMethod(id) : null;
    if (!row) {
      return res.status(404).json({ error: { message: 'Method not found', status: 404 } });
    }
    if (READONLY_BY_SOURCE[row.source]) {
      return res.status(403).json({ error: { message: READONLY_BY_SOURCE[row.source], status: 403 } });
    }

    const itemsById = await loadItemIndex();
    const validated = validateMethodPayload(req.body || {}, itemsById, { partial: true });
    if (!validated.ok) {
      return res.status(422).json(validationMessage(validated.message));
    }

    const updates = [];
    const params = [];
    for (const [field, column] of [
      ['name', 'name'],
      ['skill', 'skill'],
      ['category', 'category'],
      ['members', 'members'],
      ['description', 'description'],
      ['wiki_url', 'wiki_url'],
      ['intensity', 'intensity'],
      ['base_xp', 'base_xp'],
      ['iterations_per_hour', 'iterations_per_hour']
    ]) {
      if (validated.values[field] !== undefined) {
        updates.push(`${column} = ?`);
        params.push(field === 'members' ? (validated.values.members ? 1 : 0) : validated.values[field]);
      }
    }
    for (const [field, column] of [
      ['requirements', 'requirements'],
      ['inputs', 'inputs'],
      ['outputs', 'outputs']
    ]) {
      if (validated.values[field] !== undefined) {
        updates.push(`${column} = ?`);
        params.push(JSON.stringify(validated.values[field]));
      }
    }
    if (updates.length > 0) {
      updates.push('updated_at = CURRENT_TIMESTAMP');
      params.push(id);
      run(`UPDATE methods SET ${updates.join(', ')} WHERE id = ?`, params);
      // Requirement labels may have changed: trigger a background pass
      // (debounced, fire-and-forget — the response never waits on the wiki
      // API; failures log and retry on the next trigger).
      wikiTitles.schedulePendingTitlesResolution();
    }

    const updated = getOne('SELECT * FROM methods WHERE id = ?', [id]);
    res.json({
      message: 'Method updated successfully',
      method: decorateMethod(updated, itemsById)
    });
  } catch (error) {
    next(error);
  }
});

// Delete a custom method (seeds are read-only).
router.delete('/:id', async (req, res, next) => {
  try {
    await ensureSeeded();
    const id = parseIdParam(req.params.id);
    const row = id != null ? findMethod(id) : null;
    if (!row) {
      return res.status(404).json({ error: { message: 'Method not found', status: 404 } });
    }
    if (READONLY_BY_SOURCE[row.source]) {
      return res.status(403).json({ error: { message: READONLY_BY_SOURCE[row.source], status: 403 } });
    }
    run('DELETE FROM methods WHERE id = ?', [id]);
    res.json({ message: 'Method deleted successfully', id });
  } catch (error) {
    next(error);
  }
});

// Duplicate any method (seed or custom) into a new custom method.
router.post('/:id/duplicate', async (req, res, next) => {
  try {
    await ensureSeeded();
    const id = parseIdParam(req.params.id);
    const row = id != null ? findMethod(id) : null;
    if (!row) {
      return res.status(404).json({ error: { message: 'Method not found', status: 404 } });
    }

    const itemsById = await loadItemIndex();
    const name = copyName(row.name);
    const result = run(
      `INSERT INTO methods (
         slug, name, skill, category, members, description, requirements,
         inputs, outputs, base_xp, iterations_per_hour, wiki_url, intensity, source
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'custom')`,
      [
        uniqueSlug(name),
        name,
        row.skill,
        row.category,
        row.members,
        row.description,
        row.requirements,
        row.inputs,
        row.outputs,
        row.base_xp,
        row.iterations_per_hour,
        row.wiki_url,
        row.intensity
      ]
    );
    const copy = getOne('SELECT * FROM methods WHERE id = ?', [Number(result.lastInsertRowid)]);
    res.status(201).json({
      message: 'Method duplicated successfully',
      method: decorateMethod(copy, itemsById)
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
