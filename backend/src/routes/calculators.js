const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const inventionMachines = require('../services/inventionMachines');
<<<<<<< HEAD
const smithingProfit = require('../services/smithingProfit');
=======
const disassemblyCost = require('../services/disassemblyCost');
>>>>>>> dcc2212 (feat: Invention disassembly cost per component calculator (backend))
const { getAll, getDatabase } = require('../models/database');
const { pageUrl } = require('../services/wiki');
const { badRequest } = require('../middleware/queryParams');
const { taxOnSale } = require('../services/geTax');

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

// --- PvM drop calculator --------------------------------------------------
//
// Expected value per kill from the harvested drop tables (010_drops.sql,
// services/dropHarvest.js). The drop lines are priced through the same path
// as GET /api/prices and the watchlist: /latest first, then the catalogue
// price, then the item's value, then an honest unknown (never a fabricated
// 0). A line that cannot contribute exactly is still listed, with its
// reason, and is never folded into the sum as 0 (#256 convention).

const MAX_KILLS_PER_HOUR = 1000000;
const PRICE_AGE_NOTE =
  "A price's age is the item catalogue snapshot's; a latest reported trade is at most five minutes newer.";
const QUANTITY_MIDPOINT = "Quantity is the midpoint of the wiki's low..high range when they differ.";
const QUANTITY_ONE_BOUND = 'Quantity uses the only bound the wiki states.';
const ROLLS_ASSUMED = 'A drop line with no rolls is treated as one roll.';
const KILLS_ASSUMED = "Kills per hour is the player's own assumption, not a measured rate.";

const EXCLUSION = {
  item: 'item not in catalogue',
  rarity: 'rarity not exact',
  quantity: 'quantity unknown',
  price: 'no price'
};

const DROP_NOT_COVERED = [
  'Supply and death costs are not subtracted.',
  'Drop lines are summed across the whole monster page; the store keeps no per-version drop identity.',
  'Rarities the store cannot parse as an exact fraction (it parses 1/N and Always) are excluded and listed with their reason.',
  'The rare drop table is priced as the wiki states each line; its inner table is not expanded.',
  "The wiki's per-line Drop Value is the item's per-unit high-alchemy value (from Module:GEHighAlchs/data.json, then exchange._highalch, then infobox_item.high_alchemy_value); a stored non-positive value means the item cannot be alchemised and carries no wiki-stated value.",
  "Lines whose Drop Value is an altvalue (their item has no high-alchemy value and is not Coins, which the wiki pins at 1 gp) are labelled 'wiki-stated (non-coin currency)' and kept out of the gp cross-check; the currency itself is not recorded."
];

function parseMonster(raw) {
  if (raw === undefined || raw === null) {
    return { ok: false, message: 'monster is required' };
  }
  const value = String(raw).trim();
  if (!value) return { ok: false, message: 'monster is required' };
  if (value.length > 200) return { ok: false, message: 'monster must be at most 200 characters' };
  return { ok: true, value };
}

// Optional kills-per-hour assumption: a positive number (decimals are a real
// assumption, like the methods' actions per hour). Absent means no per-hour
// figure at all.
function parseKillsPerHour(raw) {
  if (raw === undefined) return { ok: true, value: undefined };
  const str = String(raw).trim();
  if (!/^\d+(\.\d+)?$/.test(str)) {
    return { ok: false, message: 'kills_per_hour must be a positive number' };
  }
  const value = Number(str);
  if (!Number.isFinite(value) || value <= 0 || value > MAX_KILLS_PER_HOUR) {
    return {
      ok: false,
      message: `kills_per_hour must be greater than 0 and at most ${MAX_KILLS_PER_HOUR}`
    };
  }
  return { ok: true, value };
}

// Quantity the wiki states: exact when low and high agree, the midpoint when
// they differ (labelled), the one known bound when only one is stored.
function expectedQuantity(low, high) {
  const lo = Number.isFinite(low) ? low : null;
  const hi = Number.isFinite(high) ? high : null;
  if (lo === null && hi === null) return { value: null, assumption: null };
  if (lo !== null && hi !== null) {
    return lo === hi
      ? { value: lo, assumption: null }
      : { value: (lo + hi) / 2, assumption: QUANTITY_MIDPOINT };
  }
  return { value: lo === null ? hi : lo, assumption: QUANTITY_ONE_BOUND };
}

function priceView(item, latestEntry, fetchedAt) {
  // priceMeta carries the alchemiser's guide-price kind; a drop line's kind
  // says which source actually answered, so it is spread first and overridden.
  const meta = priceMeta(fetchedAt);
  if (!item) return { ...meta, value: null, kind: 'unknown' };
  if (typeof latestEntry === 'number') return { ...meta, value: latestEntry, kind: 'latest' };
  const dumpPrice = item.price || item.value || null;
  if (dumpPrice === null) return { ...meta, value: null, kind: 'unknown' };
  return { ...meta, value: dumpPrice, kind: 'dump' };
}

function parseCategory(raw) {
  if (raw == null) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// GET /api/calculators/drops?monster=Chicken&kills_per_hour=120
// The monster's stored stats, every stored drop line priced with kind and
// age, the expected value per kill over exactly-known lines, and - when the
// player supplies kills per hour - a labelled value per hour. The wiki's own
// Drop Value rides along as a wiki-stated cross-check.
router.get('/drops', async (req, res, next) => {
  try {
    const monster = parseMonster(req.query.monster);
    if (!monster.ok) return badRequest(res, monster.message);
    const killsPerHour = parseKillsPerHour(req.query.kills_per_hour);
    if (!killsPerHour.ok) return badRequest(res, killsPerHour.message);

    const versions = getAll(
      `SELECT page_name, version_anchor, name, combat_level, life_points,
              slayer_category, slayer_level, is_members_only
       FROM monsters
       WHERE page_name = ? COLLATE NOCASE
       ORDER BY version_anchor`,
      [monster.value]
    );
    // SELECT *: an upgraded database may not have drop_value until the next
    // harvest adds it, and the cross-check then reads as absent, not an error.
    const lines = getAll(
      'SELECT * FROM monster_drops WHERE page_name = ? COLLATE NOCASE ORDER BY id',
      [monster.value]
    );

    if (versions.length === 0 && lines.length === 0) {
      return notFound(res, `Monster not found: ${monster.value}`);
    }

    const pageName = (versions[0] && versions[0].page_name) || lines[0].page_name;
    const ids = [
      ...new Set(
        lines
          .map((line) => line.item_id)
          .filter((id) => Number.isFinite(id))
          .map((id) => String(id))
      )
    ];
    const [mapping, latest] = await Promise.all([
      weirdgloop.getItemMapping(),
      weirdgloop.getLatestPrices(ids)
    ]);
    const fetchedAt = weirdgloop.getCatalogueFetchedAt();
    const byId = new Map(mapping.map((item) => [String(item.id), item]));

    const assumptions = new Set([PRICE_AGE_NOTE]);
    const excludedByReason = {};
    let valuePerKill = 0;
    let included = 0;
    let wikiStatedTotal = 0;
    let wikiStatedLines = 0;

    const drops = lines.map((line) => {
      const key = Number.isFinite(line.item_id) ? String(line.item_id) : null;
      const item = key === null ? null : byId.get(key);
      const price = priceView(item, key === null ? undefined : latest[key], fetchedAt);
      const quantity = expectedQuantity(line.quantity_low, line.quantity_high);

      const rollsAssumed = !Number.isFinite(line.rolls);
      const rolls = rollsAssumed ? 1 : line.rolls;
      if (rollsAssumed) assumptions.add(ROLLS_ASSUMED);
      if (quantity.assumption) assumptions.add(quantity.assumption);

      const rarity = Number.isFinite(line.rarity_fraction) ? line.rarity_fraction : null;
      let excludedReason = null;
      if (!item) excludedReason = EXCLUSION.item;
      else if (rarity === null) excludedReason = EXCLUSION.rarity;
      else if (quantity.value === null) excludedReason = EXCLUSION.quantity;
      else if (price.value === null) excludedReason = EXCLUSION.price;

      const expectedValue =
        excludedReason === null ? rolls * rarity * quantity.value * price.value : null;
      if (excludedReason === null) {
        valuePerKill += expectedValue;
        included++;
      } else {
        excludedByReason[excludedReason] = (excludedByReason[excludedReason] || 0) + 1;
      }

      // The wiki's per-line Drop Value is the item's per-unit high-alchemy
      // value. The wiki emits a non-positive value (in practice 0 or -1)
      // when the item cannot be alchemised, so any stored value <= 0 is the
      // wiki's "no value" sentinel, not a stated gp amount (#375, #388).
      const rawDropValue = Number.isFinite(line.drop_value) ? line.drop_value : null;
      const isSentinel = rawDropValue !== null && rawDropValue <= 0;
      const dropValue = isSentinel ? null : rawDropValue;
      // The module substitutes the altvalue for the alch value only when the
      // item has no alch value anywhere. Coins are the wiki's documented
      // exception: DropsLine pins their Drop Value at 1 precisely because
      // coins have no alch value (schema 015), so a coin line is genuine gp.
      // Any other Drop Value whose item has no positive catalogue highalch
      // carries an unverifiable currency (tokkul, zemomark, ...) and must not
      // enter the gp cross-check.
      const isCoins = Boolean(item) && String(item.id) === '995';
      const verifiableGp = Boolean(item && (item.highalch > 0 || isCoins));
      const dropValueKind = isSentinel
          ? 'not stated (wiki sentinel)'
          : dropValue === null
          ? null
          : verifiableGp
          ? 'wiki-stated'
          : 'wiki-stated (non-coin currency)';
      const wikiStatedValue =
        dropValue !== null && verifiableGp && rarity !== null && quantity.value !== null
          ? rolls * rarity * quantity.value * dropValue
          : null;
      if (wikiStatedValue !== null) {
        wikiStatedTotal += wikiStatedValue;
        wikiStatedLines++;
      }

      return {
        item_name: line.item_name,
        item_id: line.item_id == null ? null : line.item_id,
        icon: getIconUrl(item && item.icon, line.item_name),
        wiki_url: pageUrl(line.item_name),
        dropped_from: line.dropped_from,
        rarity: { raw: line.rarity_raw, fraction: rarity },
        rolls,
        rolls_assumed: rollsAssumed,
        quantity: {
          low: line.quantity_low,
          high: line.quantity_high,
          expected: quantity.value,
          assumption: quantity.assumption
        },
        price,
        drop_value: dropValue,
        drop_value_kind: dropValueKind,
        wiki_stated_value: wikiStatedValue === null ? null : round2(wikiStatedValue),
        expected_value: expectedValue === null ? null : round2(expectedValue),
        included: excludedReason === null,
        excluded_reason: excludedReason
      };
    });

    if (killsPerHour.value !== undefined) assumptions.add(KILLS_ASSUMED);

    res.json({
      monster: {
        page_name: pageName,
        name: (versions.find((version) => version.name) || {}).name || pageName,
        wiki_url: pageUrl(pageName),
        versions: versions.map((version) => ({
          version_anchor: version.version_anchor,
          name: version.name,
          combat_level: version.combat_level,
          life_points: version.life_points,
          slayer_category: parseCategory(version.slayer_category),
          slayer_level: version.slayer_level,
          members_only: Boolean(version.is_members_only)
        }))
      },
      drops,
      value_per_kill: {
        // Null, not 0, when nothing could be priced exactly (#256): the
        // coverage below says why. A real 0 from stated prices stays 0.
        value: included === 0 ? null : round2(valuePerKill),
        kind: 'live-computed',
        coverage: {
          lines: lines.length,
          included,
          excluded: lines.length - included,
          excluded_by_reason: excludedByReason
        }
      },
      value_per_hour: {
        value:
          included === 0 || killsPerHour.value === undefined
            ? null
            : round2(valuePerKill * killsPerHour.value),
        kills_per_hour: killsPerHour.value === undefined ? null : killsPerHour.value,
        kind: 'user-entered assumption'
      },
      wiki_stated_value_per_kill:
        wikiStatedLines === 0
          ? null
          : {
              value: round2(wikiStatedTotal),
              kind: 'wiki-stated',
              coverage: { lines: wikiStatedLines }
            },
      assumptions: [...assumptions],
      not_covered: DROP_NOT_COVERED
    });
  } catch (error) {
    next(error);
  }
});

router.get('/smithing', async (req, res, next) => {
  try {
    const metalRaw = req.query.metal;
    if (metalRaw === undefined || metalRaw === null || String(metalRaw).trim() === '') {
      return badRequest(res, 'metal is required');
    }
    const metal = String(metalRaw).trim().toLowerCase();
    if (!smithingProfit.metals().includes(metal)) {
      return badRequest(res, 'metal must be one of ' + smithingProfit.metals().join('|'));
    }

    const mapping = await weirdgloop.getItemMapping();
    const fetchedAt = weirdgloop.getCatalogueFetchedAt();
    const byName = new Map(mapping.map((entry) => [String(entry.name).toLowerCase(), entry]));

    const result = smithingProfit.computeRows(metal, (name) => byName.get(String(name).toLowerCase()));
    if (!result) return badRequest(res, 'metal must be one of ' + smithingProfit.metals().join('|'));

    res.json({
      metal: result.metal,
      bar_name: result.bar_name,
      bar_price: result.bar_price,
      ...priceMeta(fetchedAt),
      scroll_modifier: result.scroll_modifier,
      high_alch_multiplier: result.high_alch_multiplier,
      rows: result.rows,
      not_covered: result.not_covered,
      wiki: {
        page: 'Module:Smithing profit calculator',
        url: 'https://runescape.wiki/w/Module:Smithing_profit_calculator',
        data_url: 'https://runescape.wiki/w/Module:Smithing_profit_calculator/Data',
        accessed: '2026-12-20'
      }
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/calculators/machines/:machine?charge_cost=20
// Prices every conversion a machine performs, live from the catalogue, ranked
// by profit per hour. Reuses the alchemiser's charge-cost assumption.
router.get('/machines/:machine', async (req, res, next) => {
  try {
    let machine;
    try {
      machine = inventionMachines.getMachine(req.params.machine);
    } catch {
      return notFound(res, 'Unknown invention machine');
    }

    const chargeCostParam = parseChargeCost(req.query.charge_cost);
    if (!chargeCostParam.ok) return badRequest(res, chargeCostParam.message);

    const chargeCost =
      chargeCostParam.value === undefined ? machine.defaultChargeCostGp : chargeCostParam.value;
    const chargeCostKind = chargeCostParam.value === undefined ? 'wiki-stated' : 'user-entered';

    const mapping = await weirdgloop.getItemMapping();
    const fetchedAt = weirdgloop.getCatalogueFetchedAt();

    const byName = new Map(mapping.map((entry) => [String(entry.name).toLowerCase(), entry]));

    const conversions = (machine.conversions || []).map(([inputName, outputName]) => {
      const input = byName.get(String(inputName).toLowerCase()) || null;
      const output = byName.get(String(outputName).toLowerCase()) || null;

      const inputPrice = input && Number.isFinite(input.price) ? input.price : null;
      const outputPrice = output && Number.isFinite(output.price) ? output.price : null;

      // Grand Exchange tax: the one rule in services/geTax.js (2% of the
      // output's sale, rounded down per item, exempt under 50 gp and for bonds).
      // With no output price there is no sale to tax, so the tax is an honest
      // unknown, not 0.
      const taxKnown = outputPrice !== null;
      const outputTax = taxKnown
        ? taxOnSale({
            unitPrice: outputPrice,
            quantity: 1,
            name: output && output.name
          }).perItem
        : null;

      // A secondary input the catalogue cannot price is an honest unknown
      // (never a fabricated 0): the vial is not free, its price is unknown.
      const secondaryRequired =
        Boolean(machine.secondaryInput) && (machine.secondaryInputPerItem || 0) > 0;
      let secondaryCost = 0;
      let secondaryView = null;
      let secondaryPricesKnown = true;
      if (secondaryRequired) {
        const sec = byName.get(String(machine.secondaryInput).toLowerCase()) || null;
        if (sec && Number.isFinite(sec.price) && sec.price > 0) {
          secondaryCost = machine.secondaryInputPerItem * sec.price;
          secondaryView = runeView(sec, fetchedAt);
        } else {
          secondaryPricesKnown = false;
        }
      }

      const pricesKnown =
        inputPrice !== null && outputPrice !== null && secondaryPricesKnown;

      const chargesCost = machine.chargesPerItem * chargeCost;
      // The total is only a number when every component is known; a sum with
      // an unknown folded in as 0 would misstate it (#256).
      const totalCost =
        inputPrice === null || !secondaryPricesKnown || !taxKnown
          ? null
          : inputPrice + secondaryCost + chargesCost + outputTax;
      const profitPerItem =
        outputPrice === null || totalCost === null || !pricesKnown
          ? null
          : outputPrice - totalCost;
      const profitPerHour =
        profitPerItem === null ? null : profitPerItem * machine.itemsPerHour;

      return {
        input: input
          ? { id: input.id, name: input.name, icon: getIconUrl(input.icon, input.name), price: inputPrice, ...priceMeta(fetchedAt) }
          : null,
        output: output
          ? { id: output.id, name: output.name, icon: getIconUrl(output.icon, output.name), price: outputPrice, ...priceMeta(fetchedAt) }
          : null,
        secondary_input: secondaryView,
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
          input: inputPrice,
          secondary: machine.secondaryInput && secondaryPricesKnown ? round2(secondaryCost) : null,
          charges: round2(chargesCost),
          tax: round2(outputTax),
          total: totalCost === null ? null : round2(totalCost)
        },
        prices_known: pricesKnown,
        profit_per_item: round2(profitPerItem),
        profit_per_hour: round2(profitPerHour),
        profit_kind: 'live-computed'
      };
    });

    conversions.sort((a, b) => {
      const av = a.profit_per_hour;
      const bv = b.profit_per_hour;
      if (av === null && bv === null) return 0;
      if (av === null) return 1;
      if (bv === null) return -1;
      return bv - av;
    });

    const allPricesKnown = conversions.every((c) => c.prices_known);

    res.json({
      machine: machine.key,
      name: machine.name,
      invention_level: machine.inventionLevel,
      items_per_hour: machine.itemsPerHour,
      machine_charges_per_hour: machine.machineChargesPerHour,
      charges_per_item: machine.chargesPerItem,
      default_charge_cost_gp: machine.defaultChargeCostGp,
      wiki_stated_charge_cost_per_item_gp: machine.wikiStatedChargeCostPerItemGp,
      secondary_input: machine.secondaryInput,
      secondary_input_per_item: machine.secondaryInputPerItem,
      conversions,
      prices_known: allPricesKnown,
      charge_cost: chargeCost,
      warnings: [],
      assumptions: {
        items_per_hour: machine.itemsPerHour,
        machine_charges_per_hour: machine.machineChargesPerHour,
        secondary_input_per_item: machine.secondaryInputPerItem,
        charge_cost_gp: chargeCost,
        tax: 'Profit is after the Grand Exchange sale tax (2% of each sale, rounded down per item; under 50 gp and bonds exempt).'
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
// --- Invention disassembly: cost per component at the player's level -------
//
// GET /api/calculators/disassembly?component=Simple+components&invention_level=90
// Ranks every item that disassembles into the component by cost per material.

function parseArr(s) {
  if (!s) return [];
  try {
    const p = JSON.parse(s);
    return Array.isArray(p) ? p : [p];
  } catch {
    return [];
  }
}


router.get('/disassembly', async (req, res, next) => {
  try {
    const component = req.query.component;
    if (component === undefined || component === null || String(component).trim() === '') {
      return badRequest(res, 'component is required');
    }
    const comp = String(component).trim();
    const levelRaw = req.query.invention_level !== undefined
      ? req.query.invention_level
      : (req.query.inventionLevel !== undefined ? req.query.inventionLevel : req.query.level);
    // validate level
    let inventionLevel = 99;
    if (levelRaw !== undefined) {
      const s = String(levelRaw).trim();
      if (!/^\d+$/.test(s)) return badRequest(res, 'invention_level must be a whole number');
      const n = Number(s);
      if (n < 1 || n > 120) return badRequest(res, 'invention_level must be between 1 and 120');
      inventionLevel = n;
    }

    const db = getDatabase();
    const rows = db.prepare('SELECT * FROM disassembly_items').all();
    const mapping = await weirdgloop.getItemMapping();
    const byId = new Map(mapping.map((e) => [e.id, e]));
    const fetchedAt = weirdgloop.getCatalogueFetchedAt();
    const priceMeta = {
      kind: 'guide price (daily)',
      fetched_at: Number.isFinite(fetchedAt) ? new Date(fetchedAt).toISOString() : null,
      age_seconds: Number.isFinite(fetchedAt) ? Math.max(0, Math.round((Date.now() - fetchedAt) / 1000)) : null
    };

    const short = disassemblyCost.stripComponentName(comp);
    const results = [];

    for (const row of rows) {
      const normal = parseArr(row.normal_materials).map((x) => String(x));
      const special = parseArr(row.special_materials).map((x) => String(x));
      const isSpecial = special.some((m) => disassemblyCost.stripComponentName(m) === short);
      const isNormal = normal.some((m) => disassemblyCost.stripComponentName(m) === short);
      if (!isSpecial && !isNormal) continue;

      const raw = (() => {
        try { return row.raw_json ? JSON.parse(row.raw_json) : null; } catch { return null; }
      })();
      const item = row.item_id != null ? byId.get(row.item_id) : null;
      // use catalogue price or value as last resort, matching search.js:
      let resolvedPrice = null;
      if (item) {
        if (item.price != null && item.price > 0) resolvedPrice = item.price;
        else if (item.value != null && item.value > 0) resolvedPrice = item.value;
      }
      const itemQty = row.required_quantity != null ? row.required_quantity : (raw && raw.item_quantity != null ? raw.item_quantity : 1);
      const augmented = row.augmented === 1;

      let entry;
      if (isSpecial) {
        let qty = 1;
        let fraction = null;
        let numerator = null;
        let denominator = null;
        if (raw && raw.special) {
          const parsed = disassemblyCost.parseSpecialEntry(raw.special, comp);
          if (parsed) {
            qty = parsed.quantity || 1;
            numerator = parsed.numerator;
            denominator = parsed.denominator;
            fraction = parsed.fraction;
          }
        }
        if (augmented) qty = qty * 4;
        const junk = 0;
        const expected = disassemblyCost.expectedMaterials({ junk, chance: fraction != null ? fraction : 0, quantity: qty });
        // if fraction unknown, expected 0 -> unknown
        const expectedVal = fraction == null ? null : expected;
        const cost = (fraction == null || resolvedPrice == null)
          ? null
          : disassemblyCost.costPerMaterial({ price: resolvedPrice, itemQuantity: itemQty, expected: expectedVal });
        const mph = fraction == null ? null : disassemblyCost.materialsPerHour(expectedVal);
        entry = {
          item: item ? { id: item.id, name: item.name, icon: null, members: item.members } : { id: row.item_id, name: row.name },
          profile: { name: row.name, level: row.level, category: row.category, augmented: augmented === 1 },
          kind: 'special',
          special_chance: fraction == null ? null : { numerator, denominator },
          quantity: qty,
          junk: 0,
          price: resolvedPrice != null ? { value: resolvedPrice, ...priceMeta } : { value: null, ...priceMeta },
          buy_limit: item ? item.limit : null,
          expected_materials_per_disassembly: expectedVal,
          master_modified_chance: null,
          cost_per_material: cost,
          materials_per_hour: mph,
          prices_known: resolvedPrice != null
        };
      } else {
        const normalQtyBase = row.normal_material_quantity != null
          ? row.normal_material_quantity
          : (raw && raw.mat_quantity != null ? raw.mat_quantity : 1);
        let normalQty = normalQtyBase;
        if (augmented) normalQty = normalQty * 4;
        const junk = disassemblyCost.junkChance(inventionLevel, augmented);
        const chanceFraction = disassemblyCost.chanceForCategory(row.category, short, raw && raw.materials);
        const masterMod = disassemblyCost.masterModifierForCategory(row.category, raw && raw.mastermod);
        const rare = disassemblyCost.isRareUncommonAncient(short);
        const masterModified = chanceFraction == null ? null : disassemblyCost.masterModifiedChance(chanceFraction, { isRareUncommonAncient: rare, masterModifier: masterMod });
        const expected = chanceFraction == null ? null : disassemblyCost.expectedMaterials({ junk, chance: chanceFraction, quantity: normalQty });
        const cost = (chanceFraction == null || resolvedPrice == null || expected == null)
          ? null
          : disassemblyCost.costPerMaterial({ price: resolvedPrice, itemQuantity: itemQty, expected });
        const mph = expected == null ? null : disassemblyCost.materialsPerHour(expected);
        entry = {
          item: item ? { id: item.id, name: item.name, icon: null, members: item.members } : { id: row.item_id, name: row.name },
          profile: { name: row.name, level: row.level, category: row.category, augmented: augmented === 1 },
          kind: 'normal',
          raw_chance: chanceFraction,
          master_modified_chance: masterModified,
          quantity: normalQty,
          junk: junk,
          price: resolvedPrice != null ? { value: resolvedPrice, ...priceMeta } : { value: null, ...priceMeta },
          buy_limit: item ? item.limit : null,
          expected_materials_per_disassembly: expected,
          cost_per_material: cost,
          materials_per_hour: mph,
          prices_known: resolvedPrice != null
        };
      }

      results.push(entry);
    }

    // rank by cost per material ascending; unknowns last
    results.sort((a, b) => {
      const ca = a.cost_per_material;
      const cb = b.cost_per_material;
      if (ca == null && cb == null) return 0;
      if (ca == null) return 1;
      if (cb == null) return -1;
      return ca - cb;
    });

    const allKnown = results.length > 0 && results.every((r) => r.prices_known);

    res.json({
      component: comp,
      invention_level: inventionLevel,
      count: results.length,
      prices_known: allKnown,
      results,
      not_covered: [
        'Disassembly XP is not computed.',
        'Augmented item levels beyond the x4 materials rule are not modelled.',
        'Machine specials are not covered.'
      ]
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
