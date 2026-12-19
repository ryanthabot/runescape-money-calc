const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const inventionMachines = require('../services/inventionMachines');
const { pageUrl } = require('../services/wiki');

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

function badRequest(res, message) {
  return res.status(400).json({ error: { message, status: 400 } });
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

// Catalogue lookup for a machine conversion: the wiki item name is the key,
// matched without regard to case.
function findCatalogueItem(mapping, name) {
  if (!name) return null;
  const wanted = String(name).trim().toLowerCase();
  return mapping.find((entry) => entry.name && entry.name.toLowerCase() === wanted) || null;
}

function knownPrice(item) {
  if (!item) return null;
  const price = Number(item.price);
  return Number.isFinite(price) && price > 0 ? price : null;
}

// A conversion's item figure: the catalogue price when it has one, with its
// kind and age; otherwise a null price and the reason the pair cannot be
// priced (never a folded-in 0).
function conversionItemView(name, item, fetchedAt) {
  return {
    name,
    id: item ? item.id : null,
    price: knownPrice(item),
    ...priceMeta(fetchedAt)
  };
}

// GET /api/calculators/machines/:machine?charge_cost=20
// Every conversion pair of an Invention machine, priced live from the
// catalogue and ranked by profit per hour. Profit per item = output price -
// input price - secondary input - charges. A pair whose item is missing or
// unpriced is listed with prices_known: false and stays out of the ranking.
router.get('/machines/:machine', async (req, res, next) => {
  try {
    const machine = inventionMachines.getMachine(req.params.machine);
    if (!machine || !Array.isArray(machine.conversions)) {
      return notFound(res, 'Unknown machine');
    }
    const chargeCostParam = parseChargeCost(req.query.charge_cost);
    if (!chargeCostParam.ok) return unprocessable(res, chargeCostParam.message);

    const mapping = await weirdgloop.getItemMapping();
    const fetchedAt = weirdgloop.getCatalogueFetchedAt();

    const chargeCost =
      chargeCostParam.value === undefined ? machine.defaultChargeCostGp : chargeCostParam.value;
    const chargeCostKind = chargeCostParam.value === undefined ? 'wiki-stated' : 'user-entered';
    const chargesCost = machine.chargesPerItem * chargeCost;

    const secondary = machine.secondaryInput || null;
    const secondaryItem = secondary ? findCatalogueItem(mapping, secondary.name) : null;

    const conversions = machine.conversions.map((conversion) => {
      const inputItem = findCatalogueItem(mapping, conversion.input);
      const outputItem = findCatalogueItem(mapping, conversion.output);
      const inputPrice = knownPrice(inputItem);
      const outputPrice = knownPrice(outputItem);
      const secondaryPrice = secondary ? knownPrice(secondaryItem) : 0;

      const reasons = [];
      if (!inputItem) reasons.push(`${conversion.input} is not in the item catalogue`);
      else if (inputPrice === null) reasons.push(`No Grand Exchange price for ${conversion.input}`);
      if (!outputItem) reasons.push(`${conversion.output} is not in the item catalogue`);
      else if (outputPrice === null) reasons.push(`No Grand Exchange price for ${conversion.output}`);
      if (secondary) {
        if (!secondaryItem) reasons.push(`${secondary.name} is not in the item catalogue`);
        else if (secondaryPrice === null) reasons.push(`No Grand Exchange price for ${secondary.name}`);
      }

      const pricesKnown = reasons.length === 0;
      const secondaryCost = !secondary
        ? 0
        : pricesKnown
          ? secondaryPrice * secondary.perItem
          : null;
      const totalCost = pricesKnown ? inputPrice + secondaryCost + chargesCost : null;
      const profitPerItem = pricesKnown ? outputPrice - totalCost : null;
      const profitPerHour = pricesKnown ? profitPerItem * machine.itemsPerHour : null;

      return {
        rank: null,
        prices_known: pricesKnown,
        reason: pricesKnown ? null : reasons.join('; '),
        input: conversionItemView(conversion.input, inputItem, fetchedAt),
        output: conversionItemView(conversion.output, outputItem, fetchedAt),
        secondary_input: secondary
          ? {
              ...conversionItemView(secondary.name, secondaryItem, fetchedAt),
              per_item: secondary.perItem
            }
          : null,
        charges: {
          per_item: machine.chargesPerItem,
          per_hour: machine.machineChargesPerHour,
          items_per_hour: machine.itemsPerHour,
          cost: round2(chargesCost),
          cost_default: machine.defaultChargeCostGp,
          cost_kind: chargeCostKind,
          wiki_stated_cost_per_item: {
            value: machine.wikiStatedChargeCostPerItemGp,
            kind: 'wiki-stated'
          }
        },
        costs: {
          input: pricesKnown ? inputPrice : null,
          secondary: secondaryCost,
          charges: round2(chargesCost),
          total: round2(totalCost)
        },
        profit_per_item: round2(profitPerItem),
        profit_per_hour: round2(profitPerHour),
        profit_kind: pricesKnown ? 'live-computed' : null
      };
    });

    // Rank the priced pairs by profit per hour, best first; unpriced pairs
    // keep their wiki order at the end and are never ranked as 0.
    const ranked = conversions
      .filter((entry) => entry.prices_known)
      .sort((a, b) => b.profit_per_hour - a.profit_per_hour);
    ranked.forEach((entry, index) => {
      entry.rank = index + 1;
    });
    const ordered = [...ranked, ...conversions.filter((entry) => !entry.prices_known)];

    const notCovered = [
      'No Grand Exchange tax is applied; it waits on #72.',
      `The wiki's profit tables assume about 19.9 gp per machine charge; this calculator defaults to ${machine.defaultChargeCostGp} gp per charge and accepts charge_cost.`,
      'The upgraded machine variants (mk II, DX, high capacity, optimised) are not covered.'
    ];
    if (machine.id === 'hide-tanner') {
      notCovered.push(
        "The wiki's hide-tanner profit assumes the leather is sold at the Grand Exchange guide price and accounts for the trade tariff (sale tax); this calculator does not."
      );
    }

    res.json({
      machine: {
        id: machine.id,
        name: machine.name,
        invention_level: machine.inventionLevel,
        items_per_hour: machine.itemsPerHour,
        machine_charges_per_hour: machine.machineChargesPerHour,
        charges_per_item: machine.chargesPerItem,
        secondary_input: secondary
          ? { name: secondary.name, per_item: secondary.perItem }
          : null,
        wiki: {
          page: machine.name,
          url: machine.wikiUrl,
          accessed: machine.accessed
        },
        notes: machine.notes
      },
      charge_cost: {
        value: chargeCost,
        default: machine.defaultChargeCostGp,
        kind: chargeCostKind,
        wiki_stated_cost_per_item: {
          value: machine.wikiStatedChargeCostPerItemGp,
          kind: 'wiki-stated'
        }
      },
      conversions: ordered,
      ranking: ranked.map((entry) => ({
        rank: entry.rank,
        input: entry.input.name,
        output: entry.output.name,
        profit_per_hour: entry.profit_per_hour,
        profit_kind: entry.profit_kind
      })),
      not_covered: notCovered
    });
  } catch (error) {
    next(error);
  }
});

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

module.exports = router;
