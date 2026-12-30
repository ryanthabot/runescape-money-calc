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
const { parseIdParam, parsePagination } = require('../middleware/queryParams');
const { ensureSeeded } = require('../services/methodsSeed');
const wikiHarvest = require('../services/wikiHarvest');
const wikiTitles = require('../services/wikiTitles');
const { decorateMethod, loadItemIndex, loadPriceBasis } = require('../services/methodView');
const requirementLevels = require('../services/requirementLevels');
const { slugify } = require('../services/slugify');
const { compareCodeUnits } = require('../services/compareCodeUnits');
const { copyName } = require('../services/copyName');
const { parseProfileQuery, loadProfile } = require('../services/profileFilter');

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
// The fields PUT /:id can update, one row each: the body field, the methods
// column it writes and how the write loop stores the value (`json` stringifies
// the validated list, `boolean` encodes members to 1/0). The early no-field
// guard, the 400 message, the write loop and the post-loop guard all derive
// from this one table, so a field added here is guarded, named and written —
// a drift between separate hand-kept lists cannot happen again (#1148,
// #1186, #1261).
const METHOD_COLUMNS = [
  { field: 'name', column: 'name' },
  { field: 'skill', column: 'skill' },
  { field: 'category', column: 'category' },
  { field: 'members', column: 'members', boolean: true },
  { field: 'description', column: 'description' },
  { field: 'wiki_url', column: 'wiki_url' },
  { field: 'intensity', column: 'intensity' },
  { field: 'requirements', column: 'requirements', json: true },
  { field: 'inputs', column: 'inputs', json: true },
  { field: 'outputs', column: 'outputs', json: true },
  { field: 'base_xp', column: 'base_xp' },
  { field: 'iterations_per_hour', column: 'iterations_per_hour' }
];
// Derived from the table above, in validateMethodPayload's order. An update
// carrying none of them would write nothing, so it answers 400 naming these
// instead of a success message that lies (#1148) — the same contract every
// sibling update route keeps.
const UPDATABLE_FIELDS = METHOD_COLUMNS.map((entry) => entry.field);
// The no-op update answer, shared by the early answer and the post-loop
// guard: 400 naming the fields the route accepts (#1148, #1186).
function noFieldsError() {
  return {
    error: {
      message: `No fields to update — send at least one of: ${UPDATABLE_FIELDS.join(', ')}`,
      status: 400
    }
  };
}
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

// Custom methods share a name-based slug space with seeds: append a numeric
// counter until the slug is free in the methods table. Distinct from
// services/slugify.js's uniqueSlug(name, taken), which suffixes a short hash
// within one caller's taken set and never reads the database.
function uniqueMethodSlug(name) {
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
      uniqueMethodSlug(values.name),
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

// --- Routes -----------------------------------------------------------------

// List methods decorated with live economics.
// ?skill=&category=&search=&members=(all|f2p|members)&sort=(profit_hr|profit_iter|xp_hr|name)&direction=&limit=&offset=&origin=(all|seed|custom|wiki)
router.get('/', async (req, res, next) => {
  try {
    // Malformed limit/offset answer 422 like the guides list does; valid
    // params fall back to 50/0 inside parsePagination.
    const pagination = parsePagination(req.query);
    if (!pagination.ok) {
      return res.status(422).json(validationMessage(pagination.message));
    }
    const { limit, offset } = pagination.value;

    const profileQuery = parseProfileQuery(req.query);
    if (!profileQuery.ok) {
      return res.status(422).json(validationMessage(profileQuery.message));
    }

    await ensureSeeded();
    // The profile is local data: an unknown name answers 404 before any
    // catalogue work, and a read never touches upstream.
    let profile = null;
    if (profileQuery.value) {
      profile = loadProfile(profileQuery.value.name);
      if (!profile) {
        return res.status(404).json({ error: { message: 'Profile not found', status: 404 } });
      }
    }
    const { skill, category, search, members, sort, direction } = req.query;

    const originRaw = req.query.origin === undefined ? 'all' : String(req.query.origin);
    const origin = Object.prototype.hasOwnProperty.call(ORIGIN_WHERE, originRaw) ? originRaw : 'all';

    // ORDER BY id makes the pre-sort row order reproducible; the sort below
    // falls back to id for rows whose sort key ties.
    let rows = getAll(
      origin === 'all'
        ? 'SELECT * FROM methods WHERE source = \'custom\' OR is_seed_visible = 1 ORDER BY id'
        : `SELECT * FROM methods WHERE ${ORIGIN_WHERE[origin]} ORDER BY id`
    );

    // The filters read fields decoration copies verbatim off the row (skill,
    // category, name, members), so prune the raw rows before decorating: a
    // filtered page costs its own rows' decoration, not the whole table's.
    if (skill) {
      const wanted = String(skill).toLowerCase();
      rows = rows.filter((row) => (row.skill || '').toLowerCase() === wanted);
    }
    if (category) {
      const wanted = String(category).toLowerCase();
      rows = rows.filter((row) => (row.category || '') === wanted);
    }
    if (search) {
      const needle = String(search).toLowerCase();
      rows = rows.filter((row) => row.name.toLowerCase().includes(needle));
    }
    if (members === 'f2p') {
      rows = rows.filter((row) => !row.members);
    } else if (members === 'members') {
      rows = rows.filter((row) => !!row.members);
    }

    // A read never starts wiki work (the local API guard waves every GET
    // through): harvesting happens on POST /harvest and in the startup refresh.
    // The wiki_titles cache is read once per request and handed to decoration;
    // per-requirement point queries here used to dominate the list's latency.
    const itemsById = await loadItemIndex();
    const titlesByInput = wikiTitles.getCachedAll();
    // The price basis is read once per request (one bulk live quote, cached
    // by services/livePrices.js like the item page's — never per item) and
    // prices every row on it (services/priceBasis.js, issue #1513).
    const basis = await loadPriceBasis();
    let methods = rows.map((row) => decorateMethod(row, itemsById, titlesByInput, basis));

    if (profile) {
      // The quest index is built once for the request, never per method.
      const questIndex = requirementLevels.buildQuestIndex(profile.quests);
      methods = methods.map((method) => ({
        ...method,
        ...requirementLevels.matchRequirements(method.requirements, profile.skills, questIndex)
      }));
      if (profileQuery.value.canDo) {
        methods = methods.filter((method) => method.can_do);
      }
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
        // Equal numeric keys fall back to the name (code-unit order,
        // services/compareCodeUnits.js) before the id below — the documented
        // reproducible tie order, so the same rows answer in the same order
        // on every machine.
        cmp = a[numericKey] - b[numericKey] || compareCodeUnits(a.name, b.name);
      } else {
        cmp = compareCodeUnits(a.name, b.name);
      }
      // A full tie falls back to id, always ascending, so the same rows come
      // back in the same order whichever direction was asked for.
      if (cmp === 0) return a.id - b.id;
      return dir === 'asc' ? cmp : -cmp;
    });

    const total = methods.length;
    const page = methods.slice(offset, offset + limit);
    // The basis every figure on this answer is priced on, with the count of
    // entries on each kind (over every row the request priced, not only the
    // page: the sort priced them all).
    const body = { total, limit, offset, methods: page, price_basis: basis.summary() };
    if (profile) body.profile = { name: profile.name };
    res.json(body);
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

// Harvest progress: { status, failed_at, stage, progress while running } with
// the last success's counters under last_success.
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
    const basis = await loadPriceBasis();
    res.json({ method: decorateMethod(row, itemsById, null, basis), price_basis: basis.summary() });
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
    const basis = await loadPriceBasis();
    res.status(201).json({
      message: 'Method created successfully',
      method: decorateMethod(row, itemsById, null, basis),
      price_basis: basis.summary()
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

    // A body carrying none of the updatable fields would write nothing: it is
    // refused from the body's own keys, before the item-index read the
    // validator needs, so a no-op PUT pays no catalogue read (#1186).
    const body = req.body || {};
    if (!UPDATABLE_FIELDS.some((field) => body[field] !== undefined)) {
      return res.status(400).json(noFieldsError());
    }

    const itemsById = await loadItemIndex();
    const validated = validateMethodPayload(body, itemsById, { partial: true });
    if (!validated.ok) {
      return res.status(422).json(validationMessage(validated.message));
    }
    const updates = [];
    const params = [];
    for (const { field, column, json, boolean } of METHOD_COLUMNS) {
      if (validated.values[field] === undefined) continue;
      updates.push(`${column} = ?`);
      let value = validated.values[field];
      if (boolean) value = value ? 1 : 0;
      if (json) value = JSON.stringify(value);
      params.push(value);
    }
    // Derived from the loop itself rather than the validator's value set: if
    // the two field lists ever drift, this answers the no-field 400 instead
    // of writing nothing and saying success (#1148, #1186).
    if (updates.length === 0) {
      return res.status(400).json(noFieldsError());
    }
    updates.push('updated_at = CURRENT_TIMESTAMP');
    params.push(id);
    run(`UPDATE methods SET ${updates.join(', ')} WHERE id = ?`, params);
    // Requirement labels may have changed: trigger a background pass
    // (debounced, fire-and-forget — the response never waits on the wiki
    // API; failures log and retry on the next trigger).
    wikiTitles.schedulePendingTitlesResolution();

    const updated = getOne('SELECT * FROM methods WHERE id = ?', [id]);
    const basis = await loadPriceBasis();
    res.json({
      message: 'Method updated successfully',
      method: decorateMethod(updated, itemsById, null, basis),
      price_basis: basis.summary()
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
        uniqueMethodSlug(name),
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
    const basis = await loadPriceBasis();
    res.status(201).json({
      message: 'Method duplicated successfully',
      method: decorateMethod(copy, itemsById, null, basis),
      price_basis: basis.summary()
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
