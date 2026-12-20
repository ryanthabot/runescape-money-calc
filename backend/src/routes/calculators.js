const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const inventionMachines = require('../services/inventionMachines');
const { pageUrl } = require('../services/wiki');
const { badRequest, parseIntParam } = require('../middleware/queryParams');
const { getAll } = require('../models/database');
const { ensureSeeded } = require('../services/methodsSeed');
const { decorateMethod, loadItemIndex } = require('../services/methodView');
const { buildXpPlan } = require('../services/xpCalculator');
const xpCurve = require('../../../shared/xpCurve');

// Machine calculators: what an item nets when a player feeds it through an
// Invention machine, as opposed to the plain per-cast High Alch table
// (routes/market.js) or a money-making method (routes/methods.js).
//
// The alchemiser's own constants (items per hour, machine charges, runes,
// the GE price cap) come from backend/src/data/invention-machines.json,
// attributed to the RuneScape Wiki's Alchemiser page.

// Rune item ids are fixed by the Grand Exchange, like the alch table's.
const NATURE_RUNE_ID = 562;
const FIRE_RUNE_ID = 554;
const MAX_CHARGE_COST = 1000000000;

// Item icon URL: the catalogue's icon filename when present, else the item
// name (same rule as routes/search.js and routes/market.js).
const RS3_WIKI_ICON_BASE = 'https://runescape.wiki/w/Special:FilePath';

function getIconUrl(iconName, itemName) {
  if (iconName && iconName.endsWith('.png')) {
    return `${RS3_WIKI_ICON_BASE}/${iconName.replace(/ /g, '_')}`;
  }
  if (itemName) {
    return `${RS3_WIKI_ICON_BASE}/${itemName.replace(/ /g, '_')}.png`;
  }
  return null;
}

function notFound(res, message) {
  return res.status(404).json({ error: { message, status: 404 } });
}

function unprocessable(res, message) {
  return res.status(422).json({ error: { message, status: 422 } });
}

function round2(value) {
  return value === null || value === undefined ? null : Math.round(value * 100) / 100;
}

// Required positive whole number (item id).
function parseItemId(raw) {
  if (raw === undefined || raw === null) {
    return { ok: false, message: 'itemId is required' };
  }
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    return { ok: false, message: 'itemId must be a positive whole number' };
  }
  const value = Number(str);
  if (value <= 0) {
    return { ok: false, message: 'itemId must be a positive whole number' };
  }
  return { ok: true, value };
}

// Optional machine-charge cost in gp: a non-negative number (decimals are a
// real assumption, e.g. 19.5). Absent means "use the wiki-stated default".
function parseChargeCost(raw) {
  if (raw === undefined) return { ok: true, value: undefined };
  const str = String(raw).trim();
  if (!/^\d+(\.\d+)?$/.test(str)) {
    return { ok: false, message: 'charge_cost must be a non-negative number' };
  }
  const value = Number(str);
  if (!Number.isFinite(value) || value > MAX_CHARGE_COST) {
    return { ok: false, message: `charge_cost must be at most ${MAX_CHARGE_COST}` };
  }
  return { ok: true, value };
}

// Skill name for the XP calculator: required, trimmed, at most the methods'
// own skill column length.
function parseSkill(raw) {
  if (raw === undefined || raw === null) {
    return { ok: false, message: 'skill is required' };
  }
  const value = String(raw).trim();
  if (!value) return { ok: false, message: 'skill is required' };
  if (value.length > 100) {
    return { ok: false, message: 'skill must be at most 100 characters' };
  }
  return { ok: true, value };
}

// Optional level, clamped into the XP curve's 1..MAX_LEVEL range (a valid
// whole number outside it is clamped, malformed input is rejected).
function parseLevel(raw, fieldName) {
  const parsed = parseIntParam(raw, fieldName);
  if (!parsed.ok) return parsed;
  if (parsed.value === undefined) return parsed;
  return { ok: true, value: Math.min(Math.max(parsed.value, 1), xpCurve.MAX_LEVEL) };
}

// A guide price's kind and age. The catalogue is the app's existing price
// source; its fetch time is the age of the snapshot, and the wiki's guide
// prices themselves are daily.
function priceMeta(fetchedAt) {
  const fetched = Number.isFinite(fetchedAt) ? fetchedAt : null;
  return {
    kind: 'guide price (daily)',
    fetched_at: fetched === null ? null : new Date(fetched).toISOString(),
    age_seconds: fetched === null ? null : Math.max(0, Math.round((Date.now() - fetched) / 1000))
  };
}

function runeView(item, fetchedAt) {
  return {
    id: item.id,
    name: item.name,
    price: item.price,
    ...priceMeta(fetchedAt)
  };
}

// GET /api/calculators/alchemiser?itemId=4151&charge_cost=20
// Profit per item = high alch - GE price - (nature + fire runes) - charges,
// where charges = 65/8 per item x the charge-cost assumption. Profit per hour
// is 8 items' worth. Every derived figure is labelled live-computed; the
// constants are wiki-stated.
router.get('/alchemiser', async (req, res, next) => {
  try {
    const itemId = parseItemId(req.query.itemId);
    if (!itemId.ok) return badRequest(res, itemId.message);
    const chargeCostParam = parseChargeCost(req.query.charge_cost);
    if (!chargeCostParam.ok) return badRequest(res, chargeCostParam.message);

    const machine = inventionMachines.getAlchemiser();
    const mapping = await weirdgloop.getItemMapping();
    const fetchedAt = weirdgloop.getCatalogueFetchedAt();

    const item = mapping.find((entry) => entry.id === itemId.value);
    if (!item) return notFound(res, 'Item not found');
    if (!(item.highalch > 0)) {
      return unprocessable(res, 'This item has no High Alch value, so the alchemiser cannot process it');
    }
    const price = item.price;
    if (!(price > 0)) {
      return unprocessable(res, 'No Grand Exchange price for this item');
    }

    const byId = new Map(mapping.map((entry) => [entry.id, entry]));
    const nature = byId.get(NATURE_RUNE_ID);
    const fire = byId.get(FIRE_RUNE_ID);
    if (!nature || !(nature.price > 0) || !fire || !(fire.price > 0)) {
      return unprocessable(res, 'Nature or fire rune price unavailable');
    }

    const chargeCost =
      chargeCostParam.value === undefined ? machine.defaultChargeCostGp : chargeCostParam.value;
    const chargeCostKind = chargeCostParam.value === undefined ? 'wiki-stated' : 'user-entered';

    const chargesCost = machine.chargesPerItem * chargeCost;
    const natureCost = nature.price;
    const fireCost = machine.fireRunesPerItem * fire.price;
    const runeCost = natureCost + fireCost;
    const totalCost = price + runeCost + chargesCost;
    const profitPerItem = item.highalch - totalCost;
    const profitPerHour = profitPerItem * machine.itemsPerHour;

    const machineUsable = price <= machine.maxGePrice;
    const warnings = machineUsable
      ? []
      : [
          `The alchemiser cannot process items worth more than ${machine.maxGePrice} gp on the Grand Exchange`
        ];

    res.json({
      item: {
        id: item.id,
        name: item.name,
        icon: getIconUrl(item.icon, item.name),
        wiki_url: item.name ? pageUrl(item.name) : null,
        members: item.members
      },
      high_alch: { value: item.highalch, kind: 'wiki-stated' },
      ge_price: { value: price, ...priceMeta(fetchedAt) },
      nature_rune: runeView(nature, fetchedAt),
      fire_rune: runeView(fire, fetchedAt),
      charges: {
        per_item: machine.chargesPerItem,
        per_hour: machine.machineChargesPerHour,
        items_per_hour: machine.itemsPerHour,
        cost: round2(chargesCost),
        cost_default: machine.defaultChargeCostGp,
        cost_kind: chargeCostKind,
        wiki_stated_cost_per_item: machine.wikiStatedChargeCostPerItemGp
      },
      costs: {
        item: price,
        nature: natureCost,
        fire: fireCost,
        charges: round2(chargesCost),
        total: round2(totalCost)
      },
      profit_per_item: round2(profitPerItem),
      profit_per_hour: round2(profitPerHour),
      profit_kind: 'live-computed',
      machine_usable: machineUsable,
      warnings,
      assumptions: {
        items_per_hour: machine.itemsPerHour,
        machine_charges_per_hour: machine.machineChargesPerHour,
        nature_runes_per_item: machine.natureRunesPerItem,
        fire_runes_per_item: machine.fireRunesPerItem,
        max_ge_price: machine.maxGePrice,
        charge_cost_gp: chargeCost
      },
      wiki: {
        page: machine.name,
        url: machine.wikiUrl,
        accessed: machine.accessed
      }
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/calculators/xp?skill=Smithing&from=1&to=99
// Cost per XP and XP per hour per method of the skill, ranked cheapest first,
// with XP-to-target from the shared curve. A profitable method's cost per XP
// is negative: it pays you to train. No boost, wastage or tax assumptions -
// not_covered says so, and each method's own assumptions live on the method.
router.get('/xp', async (req, res, next) => {
  try {
    const skill = parseSkill(req.query.skill);
    if (!skill.ok) return badRequest(res, skill.message);
    const from = parseLevel(req.query.from, 'from');
    if (!from.ok) return badRequest(res, from.message);
    const to = parseLevel(req.query.to, 'to');
    if (!to.ok) return badRequest(res, to.message);

    const fromLevel = from.value === undefined ? 1 : from.value;
    const toLevel = to.value === undefined ? xpCurve.MAX_LEVEL : to.value;
    if (toLevel < fromLevel) return badRequest(res, 'to must be at least from');

    await ensureSeeded();
    const rows = getAll(
      "SELECT * FROM methods WHERE source = 'custom' OR is_seed_visible = 1"
    );
    const itemsById = await loadItemIndex();
    const methods = rows.map((row) => decorateMethod(row, itemsById));

    const fetchedAt = weirdgloop.getCatalogueFetchedAt();
    const now = Date.now();
    const priceMeta = {
      fetched_at: fetchedAt == null ? null : new Date(fetchedAt).toISOString(),
      age_seconds:
        fetchedAt == null ? null : Math.max(0, Math.round((now - fetchedAt) / 1000))
    };

    res.json(
      buildXpPlan({
        skill: skill.value,
        from: fromLevel,
        to: toLevel,
        methods,
        curve: xpCurve,
        priceMeta,
        now
      })
    );
  } catch (error) {
    next(error);
  }
});

module.exports = router;
