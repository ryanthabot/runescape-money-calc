const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const inventionMachines = require('../services/inventionMachines');
const smithingProfit = require('../services/smithingProfit');
const farmingYield = require('../services/farmingYield');
const seedYields = require('../data/farming-seed-yields.json');
const disassemblyCost = require('../services/disassemblyCost');
const { getAll, getOne, getDatabase } = require('../models/database');
const { pageUrl } = require('../services/wiki');
const { badRequest, parseIntParam } = require('../middleware/queryParams');
const { taxOnSale } = require('../services/geTax');
const archaeologyCost = require('../services/archaeologyCost');
const archaeologyDisassembly = require('../services/archaeologyDisassembly');
const cookingHarvest = require('../services/cookingHarvest');
const { compareCodeUnits } = require('../services/compareCodeUnits');
const { ensureSeeded } = require('../services/methodsSeed');
const { decorateMethod, loadItemIndex } = require('../services/methodView');
const wikiTitles = require('../services/wikiTitles');
const { parseProfileQuery, loadProfile } = require('../services/profileFilter');
const requirementLevels = require('../services/requirementLevels');
const { buildXpPlan } = require('../services/xpCalculator');
const xpCurve = require('../../../shared/xpCurve');

// Machine calculators: what an item nets when a player feeds it through an
// Invention machine, as opposed to the plain per-cast High Alch table
// (routes/market.js) or a money-making method (routes/methods.js).
//
// The alchemiser's own constants (items per hour, machine charges, runes,
// the GE price cap) come from backend/src/data/invention-machines.json,
// attributed to the RuneScape Wiki's Alchemiser page.

// The machines family's limits, served like every calculator route's
// not_covered (Goal 7): what each answer does not cover, beside its
// assumptions. The Calculators page renders the served list.
const MACHINES_NOT_COVERED = [
  'The list prices nothing: it serves each machine\'s name and Invention level only, and a machine\'s own economics live on its separate answer.',
  'Only the mk. I machines transcribed from the wiki are listed; the mk. II variants are not covered.',
  'Charge-drain variance is not covered: the wiki documents an hourly charge budget, not an exact per-item drain.',
  'Perk, gizmo and boost effects on machine output are not covered.'
];

const MACHINE_NOT_COVERED = [
  'Only the mk. I machine is priced; the wiki\'s mk. II variants are not covered.',
  'Charge-drain variance is not covered: the wiki documents an hourly charge budget, not an exact per-item drain.',
  'Perk, gizmo and boost effects on machine output are not covered.',
  'The charge cost is the player\'s assumption; the wiki\'s own per-item figure is shown beside it as a cross-check.'
];

// The alchemiser's limits — the page's own statement of them, now served so
// the page renders the route's list rather than its own copy.
const ALCHEMISER_NOT_COVERED = [
  'Alchemiser mk. II (108 Invention, no fire runes, a different charge cost).',
  'Boosts, perks or Invention level requirements.',
  'Junk chance or any other item-quality variation.',
  'Charge-drain variance: the wiki documents an hourly budget, not exact per-item drain.',
  'Rune or charge costs beyond the ones shown; the charge cost is your assumption.'
];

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

// ?profile=&can_do= for the profile-filtered calculators - the Invention
// machines and the four skill money-makers: parse the params (422), then
// load the stored profile (404 before any catalogue work). Returns
// { handled: true } when the response has already been written, else the
// profile (or null when no parameter was given) and the can_do flag.
function readProfile(req, res) {
  const parsed = parseProfileQuery(req.query);
  if (!parsed.ok) {
    unprocessable(res, parsed.message);
    return { handled: true };
  }
  if (!parsed.value) return { handled: false, profile: null, canDo: false };
  const profile = loadProfile(parsed.value.name);
  if (!profile) {
    notFound(res, 'Profile not found');
    return { handled: true };
  }
  return { handled: false, profile, canDo: parsed.value.canDo };
}

// One machine's requirement answer, or a 404 when can_do=1 asked for usable
// machines only and this one is not. Returns null when the response is written.
function gateMachine(res, machine, profile, canDo) {
  const requirements = inventionMachines.requirementFor(machine, profile.skills);
  if (canDo && !requirements.met) {
    notFound(res, 'Machine not available to this profile');
    return null;
  }
  return requirements;
}

// The skill money-makers' requirement datum: each row store carries one skill
// level, stated as the wiki label shape ("Farming 64") the shared matcher
// parses against the profile's skills. A level-less row is nothing to check,
// never a guess.
function skillRequirements(skill, level) {
  return Number.isFinite(level) && level > 0
    ? [{ type: 'skill', label: `${skill} ${level}` }]
    : [];
}

// A members-only monster is a player requirement the profile cannot check -
// the profile carries no membership datum - so the shared matcher reports it
// uncheckable and it never filters.
const MEMBERS_REQUIREMENT = { type: 'members', label: 'Members-only monster' };

// The verdicts for a list of rows, spread into each row exactly as the
// methods list does (can_do, missing_requirements, uncheckable_requirements).
// The quest index is built once per request, never per row.
function profileVerdicts(rows, profile, requirementsOf) {
  const questIndex = requirementLevels.buildQuestIndex(profile.quests);
  return rows.map((row) => ({
    ...row,
    ...requirementLevels.matchRequirements(requirementsOf(row), profile.skills, questIndex)
  }));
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

// The instant a meta describes, from a feed timestamp (the ISO instant a
// /latest entry carries) or a ms epoch. An unreadable instant yields NaN so
// the caller falls back instead of showing a wrong age.
function instantMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value !== '') {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  return NaN;
}

// An unknown price has no source, so no fetch instant describes it: its
// fetched_at and age_seconds are null rather than borrowing the catalogue's.
const UNKNOWN_PRICE_META = { fetched_at: null, age_seconds: null };

// A catalogue price is a price only when it is a finite positive number —
// the live feed's own rule (services/livePrices.js parseFeedPrice,
// #1129/#1140): 0 is the catalogue's "no price" encoding, never a free item.
// Shaped like services/smithingProfit.js knownPrice (#1271); the machines
// route's input, output and secondary gates share it, so a vanished price
// answers the conversion's honest unpriced shape, never a folded 0 (#1280).
function knownPrice(item) {
  return item && Number.isFinite(item.price) && item.price > 0 ? item.price : null;
}

// The rune prices are the catalogue's own (no /latest read feeds them), so
// their age is the catalogue snapshot's.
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
    // The machine's Invention requirement is local data: a malformed profile
    // param answers 422 and an unknown profile 404 before any catalogue read.
    const profileState = readProfile(req, res);
    if (profileState.handled) return;
    let requirements = null;
    if (profileState.profile) {
      requirements = gateMachine(res, machine, profileState.profile, profileState.canDo);
      if (!requirements) return;
    }
    const mapping = await weirdgloop.getItemMapping();
    const fetchedAt = weirdgloop.getCatalogueFetchedAt();

    const item = weirdgloop.getItemIndexCached().byId.get(itemId.value);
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

    const body = {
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
      not_covered: ALCHEMISER_NOT_COVERED,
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
    };
    // A request without profile parameters keeps exactly the response above;
    // the requirement fields (and the machine's level) join only when the
    // player's profile is in play.
    if (profileState.profile) {
      body.profile = { name: profileState.profile.name };
      body.invention_level = machine.inventionLevel;
      body.requirements = requirements;
    }
    res.json(body);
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
  "A price's age is its own source's: the /latest feed's instant for a latest reported trade, the item catalogue snapshot's for a catalogue price.";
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

// What a line's Drop Value says, and why a wiki-stated value did or did not
// enter the cross-check. A line's item may simply be absent from the
// catalogue: that is its own kind, never an assertion of an alternative
// currency, because the item could equally be an ordinary alchemisable item
// the catalogue lacks.
const DROP_VALUE_KIND = {
  stated: 'wiki-stated',
  sentinel: 'not stated (wiki sentinel)',
  nonCoin: 'wiki-stated (non-coin currency)',
  unresolvable: 'unverifiable (item absent from catalogue)'
};

const WIKI_STATED_EXCLUSION = {
  none: 'no Drop Value',
  sentinel: DROP_VALUE_KIND.sentinel,
  unresolvable: DROP_VALUE_KIND.unresolvable,
  nonCoin: 'unverifiable (non-coin currency)',
  rarity: EXCLUSION.rarity,
  quantity: EXCLUSION.quantity
};

const DROP_NOT_COVERED = [
  'Supply and death costs are not subtracted.',
  'Drop lines are summed across the whole monster page; the store keeps no per-version drop identity.',
  'Rarities the store cannot parse as an exact fraction (it parses N/M integers, 1/N and Always) are excluded and listed with their reason.',
  'The rare drop table is priced as the wiki states each line; its inner table is not expanded.',
  "The wiki's per-line Drop Value is the item's per-unit high-alchemy value (from Module:GEHighAlchs/data.json, then exchange._highalch, then infobox_item.high_alchemy_value); a stored non-positive value means the item cannot be alchemised and carries no wiki-stated value.",
  "Lines whose Drop Value is an altvalue (their item has no high-alchemy value and is not Coins, which the wiki pins at 1 gp) are labelled 'wiki-stated (non-coin currency)' and kept out of the gp cross-check; the currency itself is not recorded.",
  "A Drop Value on an item absent from the catalogue is labelled 'unverifiable (item absent from catalogue)': no currency is asserted, because the item may be an ordinary alchemisable item the catalogue lacks."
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

function priceView(item, latestEntry, fetchedAt, latestAt) {
  // priceMeta carries the alchemiser's guide-price kind; a drop line's kind
  // says which source actually answered, so it is spread first and overridden.
  if (!item) return { ...UNKNOWN_PRICE_META, value: null, kind: 'unknown' };
  if (typeof latestEntry === 'number') {
    // A latest price carries the /latest feed's own instant, not the
    // catalogue's. An entry with no readable one gives the price no instant
    // at all - the catalogue's describes the guide prices, never this
    // figure - so the meta is honest unknowns, the unknown price's own shape.
    const instant = instantMs(latestAt);
    return Number.isFinite(instant)
      ? { ...priceMeta(instant), value: latestEntry, kind: 'latest' }
      : { ...UNKNOWN_PRICE_META, value: latestEntry, kind: 'latest' };
  }
  const dumpPrice = item.price || item.value || null;
  if (dumpPrice === null) return { ...UNKNOWN_PRICE_META, value: null, kind: 'unknown' };
  return { ...priceMeta(fetchedAt), value: dumpPrice, kind: 'dump' };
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

    // The profile is local data: an unknown name answers 404 before any
    // catalogue work, after the monster's own 404 (the machines' item-first
    // order).
    const profileState = readProfile(req, res);
    if (profileState.handled) return;

    // Each version's verdict when a profile is given: the version's Slayer
    // level is the player requirement; a members-only flag is the one the
    // profile cannot check, so it never filters. The monster's own combat
    // level and life points are its stats, never a player requirement, and
    // stay plain fields.
    let versionViews = versions.map((version) => ({
      version_anchor: version.version_anchor,
      name: version.name,
      combat_level: version.combat_level,
      life_points: version.life_points,
      slayer_category: parseCategory(version.slayer_category),
      slayer_level: version.slayer_level,
      members_only: Boolean(version.is_members_only)
    }));
    if (profileState.profile) {
      versionViews = profileVerdicts(versionViews, profileState.profile, (view) => [
        ...skillRequirements('Slayer', view.slayer_level),
        ...(view.members_only ? [MEMBERS_REQUIREMENT] : [])
      ]);
      if (profileState.canDo) {
        versionViews = versionViews.filter((version) => version.can_do);
        if (versions.length > 0 && versionViews.length === 0) {
          return notFound(res, 'Monster not available to this profile');
        }
      }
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
    // The feed's own instants beside the prices (a warm cache read): a
    // latest-priced line labels its age with them, not with the catalogue's.
    const latestTimestamps = weirdgloop.getLatestTimestamps(ids);
    const byId = new Map(mapping.map((item) => [String(item.id), item]));

    const assumptions = new Set([PRICE_AGE_NOTE]);
    const excludedByReason = {};
    const includedPriceViews = [];
    let valuePerKill = 0;
    let included = 0;
    let wikiStatedTotal = 0;
    let wikiStatedIncluded = 0;
    const wikiStatedExcludedByReason = {};

    const drops = lines.map((line) => {
      const key = Number.isFinite(line.item_id) ? String(line.item_id) : null;
      const item = key === null ? null : byId.get(key);
      const price = priceView(
        item,
        key === null ? undefined : latest[key],
        fetchedAt,
        key === null ? undefined : latestTimestamps[key]
      );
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
        // The line's price view is one of the inputs the totals below age
        // by, kept beside the running sum.
        includedPriceViews.push(price);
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
      // enter the gp cross-check. An item the catalogue does not resolve at
      // all is a different, weaker fact: say only that it is unresolvable.
      const isCoins = Boolean(item) && String(item.id) === '995';
      const verifiableGp = Boolean(item && (item.highalch > 0 || isCoins));
      const dropValueKind = isSentinel
        ? DROP_VALUE_KIND.sentinel
        : dropValue === null
          ? null
          : !item
            ? DROP_VALUE_KIND.unresolvable
            : verifiableGp
              ? DROP_VALUE_KIND.stated
              : DROP_VALUE_KIND.nonCoin;

      // The wiki-stated cross-check's own coverage: every drop line is either
      // counted or listed with the reason it was not, so a count smaller than
      // the drop lines is self-explaining (same shape as the live coverage).
      let wikiStatedExclusion = null;
      if (isSentinel) wikiStatedExclusion = WIKI_STATED_EXCLUSION.sentinel;
      else if (dropValue === null) wikiStatedExclusion = WIKI_STATED_EXCLUSION.none;
      else if (!item) wikiStatedExclusion = WIKI_STATED_EXCLUSION.unresolvable;
      else if (!verifiableGp) wikiStatedExclusion = WIKI_STATED_EXCLUSION.nonCoin;
      else if (rarity === null) wikiStatedExclusion = WIKI_STATED_EXCLUSION.rarity;
      else if (quantity.value === null) wikiStatedExclusion = WIKI_STATED_EXCLUSION.quantity;

      const wikiStatedValue =
        wikiStatedExclusion === null ? rolls * rarity * quantity.value * dropValue : null;
      if (wikiStatedValue !== null) {
        wikiStatedTotal += wikiStatedValue;
        wikiStatedIncluded++;
      } else {
        wikiStatedExcludedByReason[wikiStatedExclusion] =
          (wikiStatedExcludedByReason[wikiStatedExclusion] || 0) + 1;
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

    // The per-hour figure is the per-kill value times the player's own
    // assumption; it is null exactly when the per-kill total is.
    const valuePerHour =
      included === 0 || killsPerHour.value === undefined
        ? null
        : valuePerKill * killsPerHour.value;

    const body = {
      monster: {
        page_name: pageName,
        name: (versions.find((version) => version.name) || {}).name || pageName,
        wiki_url: pageUrl(pageName),
        versions: versionViews
      },
      drops,
      value_per_kill: {
        // Null, not 0, when nothing could be priced exactly (#256): the
        // coverage below says why. A real 0 from stated prices stays 0.
        value: included === 0 ? null : round2(valuePerKill),
        kind: 'live-computed',
        // As fresh as the stalest priced line that entered the sum - honest
        // unknowns when nothing was priced or an included line's price
        // carries no instant (the archaeology totals' rule).
        ...totalAgeMeta(included === 0 ? null : valuePerKill, includedPriceViews),
        coverage: {
          lines: lines.length,
          included,
          excluded: lines.length - included,
          excluded_by_reason: excludedByReason
        }
      },
      value_per_hour: {
        value: valuePerHour === null ? null : round2(valuePerHour),
        kills_per_hour: killsPerHour.value === undefined ? null : killsPerHour.value,
        kind: 'user-entered assumption',
        ...totalAgeMeta(valuePerHour, includedPriceViews)
      },
      wiki_stated_value_per_kill:
        wikiStatedIncluded === 0
          ? null
          : {
              value: round2(wikiStatedTotal),
              kind: 'wiki-stated',
              coverage: {
                // `lines` is every drop line considered; `included` is the
                // count that entered the sum, not the other way round.
                lines: lines.length,
                included: wikiStatedIncluded,
                excluded: lines.length - wikiStatedIncluded,
                excluded_by_reason: wikiStatedExcludedByReason
              }
            },
      assumptions: [...assumptions],
      not_covered: DROP_NOT_COVERED
    };
    if (profileState.profile) body.profile = { name: profileState.profile.name };
    res.json(body);
  } catch (error) {
    next(error);
  }
});

// --- Farming money-maker --------------------------------------------------
//
// GET /api/calculators/farming?seed=Potato%20seed&level=50&compost=supercompost
//
// One seed from the harvested farming_seeds store (schema 014, the wiki's
// infobox_seed bucket) run through the wiki's harvest-lives yield formulation
// (services/farmingYield.js) and priced through the drops calculator's path.
// It complements Methods - a wiki money-making guide's stated row - and never
// duplicates one: this is a per-patch figure the wiki's formula computes at
// live prices. The low/high stat pair is transcribed from the wiki's own
// Module:SkillUtils/SeedData (data/farming-seed-yields.json): a seed absent
// there is a predetermined-yield crop the lives formulation does not cover.

const FARMING_WIKI = {
  page: 'Farming',
  url: 'https://runescape.wiki/w/Farming',
  seed_bucket: 'https://runescape.wiki/w/Bucket:Infobox_seed',
  accessed: '2026-12-20'
};

const COMPOSTS = ['none', 'compost', 'supercompost', 'ultracompost'];
const SEED_COUNTS = [1, 2, 4, 7, 10];
const OUTFITS = ['none', 'crop', 'master'];
const BASE_LIVES = 3;
const SEED_NAME_MAX = 200;

const FARMING_ASSUMPTIONS = [
  "cycle_length is the wiki infobox_seed bucket's growth-cycle length, in minutes.",
  'Runs per hour = 60 / cycle_length, assuming back-to-back replanting with no planting or digging time.',
  'Every figure is for one patch, not multiplied by the number of patches.',
  'Protection cost counts the wiki payment entries only; flower protections are planted, not bought, so they are not costed.',
  'Only the first harvested crop is priced.',
  'The Grand Exchange sale tax is not subtracted.'
];

const FARMING_NOT_COVERED = [
  'Disease, death and junk chance are not modelled.',
  'Harvest buffs outside magic secateurs, amulet of nature, ring of whispers and the crop/master farmer outfits are not modelled.',
  'Predetermined-yield crops (bushes, fruit trees, flowers, cactus, mushrooms) are outside the lives formulation.'
];

function normalizeSeedKey(name) {
  return String(name === null || name === undefined ? '' : name)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
}

function parseJsonArray(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseFarmingSeed(raw) {
  if (raw === undefined || raw === null) {
    return { ok: false, message: 'seed is required' };
  }
  if (typeof raw !== 'string') {
    return { ok: false, message: 'seed must be a single value' };
  }
  const value = raw.trim();
  if (!value) return { ok: false, message: 'seed is required' };
  if (value.length > SEED_NAME_MAX) {
    return { ok: false, message: `seed must be at most ${SEED_NAME_MAX} characters` };
  }
  return { ok: true, value };
}

function parseFarmingLevel(raw) {
  return parseIntParam(raw, 'level', { min: 1, max: 120 });
}

function parseFarmingChoice(raw, allowed, fieldName) {
  if (raw === undefined) return { ok: true, value: undefined };
  const value = String(raw).trim();
  if (!allowed.includes(value)) {
    return { ok: false, message: `${fieldName} must be one of ${allowed.join('|')}` };
  }
  return { ok: true, value };
}

function parseSeedsPlanted(raw) {
  const parsed = parseIntParam(raw, 'seeds_planted');
  const message = `seeds_planted must be one of ${SEED_COUNTS.join('|')}`;
  if (!parsed.ok) return { ok: false, message };
  if (parsed.value === undefined) return parsed;
  if (!SEED_COUNTS.includes(parsed.value)) return { ok: false, message };
  return parsed;
}

function parseFarmingToggle(raw, fieldName) {
  if (raw === undefined) return { ok: true, value: undefined };
  const value = String(raw).trim().toLowerCase();
  if (value === 'true' || value === '1') return { ok: true, value: true };
  if (value === 'false' || value === '0') return { ok: true, value: false };
  return { ok: false, message: `${fieldName} must be true or false` };
}

// A payment entry is the wiki's {name, amount, price} note. A trailing "(N)"
// in the name is its stack note ("Tomatoes (5)"): the lookup uses the base
// name and the amount is multiplied by N.
function paymentNameAndAmount(entry) {
  const amount = Number.isFinite(Number(entry.amount)) ? Number(entry.amount) : 1;
  const rawName = entry.name === null || entry.name === undefined ? '' : String(entry.name).trim();
  const match = rawName.match(/^(.*?)\s*\((\d+)\)$/);
  if (!match) return { name: rawName, amount };
  return { name: match[1].trim(), amount: amount * Number(match[2]) };
}

function numericOrText(raw) {
  const str = String(raw).trim();
  return /^-?\d+(\.\d+)?$/.test(str) ? Number(str) : str;
}

// The drops calculator's one price path, shaped for a named farming figure:
// cached /latest first, then the catalogue price, then the item's value, then
// an honest unknown (never 0), with the kind and the age of the source that
// answered (the /latest feed's own instant, or the catalogue snapshot's).
function farmingPrice(role, item, name, latestById, fetchedAt, latestTimestamps) {
  const key = item && item.id !== null && item.id !== undefined ? String(item.id) : null;
  const view = priceView(
    item,
    key === null ? undefined : latestById[key],
    fetchedAt,
    key === null ? undefined : latestTimestamps[key]
  );
  return {
    role,
    id: item ? item.id : null,
    name: item ? item.name : name === null || name === undefined ? null : String(name),
    price: view.value,
    kind: view.kind,
    fetched_at: view.fetched_at,
    age_seconds: view.age_seconds
  };
}

router.get('/farming', async (req, res, next) => {
  try {
    const seed = parseFarmingSeed(req.query.seed);
    if (!seed.ok) return badRequest(res, seed.message);
    const levelParam = parseFarmingLevel(req.query.level);
    if (!levelParam.ok) return badRequest(res, levelParam.message);
    const compost = parseFarmingChoice(req.query.compost, COMPOSTS, 'compost');
    if (!compost.ok) return badRequest(res, compost.message);
    const seedsPlanted = parseSeedsPlanted(req.query.seeds_planted);
    if (!seedsPlanted.ok) return badRequest(res, seedsPlanted.message);
    const secateurs = parseFarmingToggle(req.query.secateurs, 'secateurs');
    if (!secateurs.ok) return badRequest(res, secateurs.message);
    const amulet = parseFarmingToggle(req.query.amulet, 'amulet');
    if (!amulet.ok) return badRequest(res, amulet.message);
    const ring = parseFarmingToggle(req.query.ring_of_whispers, 'ring_of_whispers');
    if (!ring.ok) return badRequest(res, ring.message);
    const outfit = parseFarmingChoice(req.query.outfit, OUTFITS, 'outfit');
    if (!outfit.ok) return badRequest(res, outfit.message);

    const row = getOne('SELECT * FROM farming_seeds WHERE page_name = ? COLLATE NOCASE', [seed.value]);
    if (!row) return notFound(res, `Farming seed not found: ${seed.value}`);

    // The profile is local data: an unknown name answers 404 before any
    // catalogue work, after the seed's own 404 (the machines' item-first
    // order). The seed's stored requirement is the verdict's datum; can_do=1
    // answers 404 before the catalogue is read, as the single machines do.
    const profileState = readProfile(req, res);
    if (profileState.handled) return;
    let farmingVerdict = null;
    if (profileState.profile) {
      farmingVerdict = requirementLevels.matchRequirements(
        skillRequirements('Farming', row.level),
        profileState.profile.skills,
        requirementLevels.buildQuestIndex(profileState.profile.quests)
      );
      if (profileState.canDo && !farmingVerdict.can_do) {
        return notFound(res, 'Seed not available to this profile');
      }
    }

    // The yield's level input: an explicit ?level= wins over everything
    // (user-entered, as before); with a profile, the character's own Farming
    // level is the default figure, labelled, falling back to the seed's
    // stored requirement as before when the profile has no Farming row.
    const profileSkill = profileState.profile
      ? profileState.profile.skills.find(
          (entry) => entry && entry.skill && String(entry.skill).toLowerCase() === 'farming'
        ) || null
      : null;
    const profileLevel =
      profileSkill && Number.isFinite(profileSkill.level) ? profileSkill.level : null;
    const level =
      levelParam.value === undefined
        ? profileLevel !== null
          ? profileLevel
          : Number.isInteger(row.level)
            ? row.level
            : 1
        : levelParam.value;
    const levelKind =
      levelParam.value !== undefined
        ? 'user-entered'
        : profileLevel !== null
          ? 'profile'
          : 'wiki-stated (seed requirement)';

    // Resolve every item this run needs against the catalogue, then price
    // them all in one cached /latest call (the drops calculator's path).
    const mapping = await weirdgloop.getItemMapping();
    const byName = new Map();
    const byId = new Map();
    for (const item of mapping) {
      if (!item) continue;
      if (item.name) byName.set(String(item.name).trim().toLowerCase(), item);
      if (item.id !== null && item.id !== undefined) byId.set(String(item.id), item);
    }
    const lookup = (name) => (name ? byName.get(String(name).trim().toLowerCase()) || null : null);

    const cropNames = parseJsonArray(row.crop_names_json);
    const cropIds = parseJsonArray(row.crop_item_ids_json);
    const cropName = cropNames.length ? String(cropNames[0]) : null;
    const cropId = cropIds.length && cropIds[0] !== null && cropIds[0] !== undefined ? String(cropIds[0]) : null;
    const cropItem = (cropId === null ? null : byId.get(cropId)) || lookup(cropName);

    const seedItem = lookup(row.seed_name);
    const payments = parseJsonArray(row.protections_json)
      .filter((entry) => entry && entry.type === 'payment')
      .map((entry) => {
        const parsed = paymentNameAndAmount(entry);
        return { ...parsed, item: lookup(parsed.name) };
      });

    const priceIds = [
      ...new Set(
        [seedItem, cropItem, ...payments.map((payment) => payment.item)]
          .filter(Boolean)
          .map((item) => String(item.id))
      )
    ];
    const latestById = await weirdgloop.getLatestPrices(priceIds);
    const fetchedAt = weirdgloop.getCatalogueFetchedAt();
    // The feed's own instants beside the prices (a warm cache read).
    const latestTimestamps = weirdgloop.getLatestTimestamps(priceIds);

    const seedPrice = farmingPrice('seed', seedItem, row.seed_name, latestById, fetchedAt, latestTimestamps);
    const cropPrice = farmingPrice('crop', cropItem, cropName, latestById, fetchedAt, latestTimestamps);
    const protectionViews = payments.map((payment) => {
      const view = farmingPrice('protection', payment.item, payment.name, latestById, fetchedAt, latestTimestamps);
      return {
        ...view,
        amount: payment.amount,
        cost: view.price === null ? null : payment.amount * view.price
      };
    });

    const unknownPrices = [];
    if (seedPrice.price === null) unknownPrices.push(`seed "${seedPrice.name || 'unknown'}"`);
    if (cropPrice.price === null) unknownPrices.push(`crop "${cropPrice.name || 'unknown'}"`);
    for (const view of protectionViews) {
      if (view.price === null) unknownPrices.push(`protection "${view.name || 'unknown'}"`);
    }
    const pricesKnown = unknownPrices.length === 0;

    const stats = seedYields.seeds[normalizeSeedKey(row.seed_name || row.page_name)] || null;
    // A seed absent from the wiki's lives table is a predetermined-yield crop:
    // base lives 0 is the module's own branch point and answers null. Never a
    // positional null options object - the guard in farmingYield pins that.
    const yieldAnswer = farmingYield.expectedYieldFor({
      low: stats ? stats.low : undefined,
      high: stats ? stats.high : undefined,
      level,
      compost: compost.value === undefined ? 'none' : compost.value,
      seedsPlanted: seedsPlanted.value === undefined ? 1 : seedsPlanted.value,
      baseLives: stats ? BASE_LIVES : 0,
      secateurs: secateurs.value === undefined ? false : secateurs.value,
      amulet: amulet.value === undefined ? false : amulet.value,
      ringOfWhispers: ring.value === undefined ? false : ring.value,
      outfit: outfit.value === undefined ? 'none' : outfit.value
    });

    const covered = yieldAnswer !== null;
    const expectedYield = covered ? yieldAnswer.expectedYield : null;
    const boundedYield = covered && Number.isFinite(expectedYield) ? expectedYield : null;

    const seedCost =
      seedPrice.price === null || !Number.isFinite(row.seed_amount)
        ? null
        : row.seed_amount * seedPrice.price;
    const protectionCost =
      protectionViews.length === 0
        ? 0
        : protectionViews.every((view) => view.cost !== null)
          ? protectionViews.reduce((sum, view) => sum + view.cost, 0)
          : null;
    const cropValue =
      boundedYield === null || cropPrice.price === null ? null : boundedYield * cropPrice.price;
    const profitPerRun =
      cropValue === null || seedCost === null || protectionCost === null
        ? null
        : cropValue - seedCost - protectionCost;

    const cycleMinutes =
      Number.isFinite(row.cycle_minutes) && row.cycle_minutes > 0 ? row.cycle_minutes : null;
    const runsPerHour = cycleMinutes === null ? null : 60 / cycleMinutes;
    const profitPerHour = profitPerRun === null || runsPerHour === null ? null : profitPerRun * runsPerHour;

    // The priced inputs that entered the profits: the run's seed, crop and
    // payment views. Each profit is as fresh as the stalest instant among
    // them (the archaeology totals' rule), honest unknowns when a profit has
    // no figure or a priced input carries no readable instant.
    const profitInputs = [seedPrice, cropPrice, ...protectionViews];

    const notCovered = [];
    if (!covered) {
      notCovered.push(
        'Predetermined-yield crop: the wiki lives formulation does not cover it (the store has no harvest-life low/high pair for this seed).'
      );
    } else if (!Number.isFinite(expectedYield)) {
      notCovered.push('The expected yield is unbounded at these inputs, so no profit figure is stated.');
    }
    if (cycleMinutes === null) {
      notCovered.push('The store has no growth-cycle length for this seed, so no per-hour figure is stated.');
    }

    const body = {
      seed: {
        page_name: row.page_name,
        seed_name: row.seed_name,
        level_requirement: row.level,
        patches: parseJsonArray(row.patches_json),
        seed_amount: row.seed_amount,
        growth_cycles: row.growth_cycles,
        cycle_length: { value: row.cycle_minutes, unit: 'minutes', kind: 'wiki-stated' },
        crop_names: cropNames
      },
      inputs: {
        level,
        level_kind: levelKind,
        compost: compost.value === undefined ? 'none' : compost.value,
        seeds_planted: seedsPlanted.value === undefined ? 1 : seedsPlanted.value,
        secateurs: secateurs.value === undefined ? false : secateurs.value,
        amulet: amulet.value === undefined ? false : amulet.value,
        ring_of_whispers: ring.value === undefined ? false : ring.value,
        outfit: outfit.value === undefined ? 'none' : outfit.value
      },
      yield: {
        covered,
        kind: 'wiki-formula',
        expected: covered ? expectedYield : null,
        exact: covered ? yieldAnswer.expectedYieldExact : null,
        lives: covered ? yieldAnswer.lives : null,
        stat_roll: covered ? yieldAnswer.statRoll : null,
        chance_to_save: covered ? yieldAnswer.chanceToSave : null,
        unbounded: covered ? yieldAnswer.unbounded : null,
        low: stats ? stats.low : null,
        high: stats ? stats.high : null,
        base_lives: stats ? BASE_LIVES : null
      },
      wiki_stated_yield:
        row.yield_per_harvest_raw === null || row.yield_per_harvest_raw === undefined
          ? null
          : {
              value: numericOrText(row.yield_per_harvest_raw),
              raw: row.yield_per_harvest_raw,
              kind: 'wiki-stated'
            },
      prices: {
        known: pricesKnown,
        unknown: unknownPrices,
        seed: seedPrice,
        crop: cropPrice,
        protections: protectionViews
      },
      costs: {
        seed: round2(seedCost),
        protection: round2(protectionCost),
        total: seedCost === null || protectionCost === null ? null : round2(seedCost + protectionCost)
      },
      profit_per_run: {
        value: round2(profitPerRun),
        kind: 'live-computed',
        ...totalAgeMeta(profitPerRun, profitInputs)
      },
      profit_per_hour: {
        value: round2(profitPerHour),
        kind: 'live-computed (assumed runs per hour)',
        ...totalAgeMeta(profitPerHour, profitInputs),
        runs_per_hour: round2(runsPerHour)
      },
      prices_known: pricesKnown,
      assumptions: [...FARMING_ASSUMPTIONS, PRICE_AGE_NOTE],
      not_covered: [...notCovered, ...FARMING_NOT_COVERED],
      wiki: FARMING_WIKI
    };
    // The verdict's own fields (can_do, missing_requirements,
    // uncheckable_requirements) ride at the top level, the methods row's
    // shape; the profile's name answers beside them.
    if (farmingVerdict) Object.assign(body, farmingVerdict);
    if (profileState.profile) body.profile = { name: profileState.profile.name };
    res.json(body);
  } catch (error) {
    next(error);
  }
});

// --- Archaeology collection costs ------------------------------------------
//
// GET /api/calculators/archaeology?collection=Zarosian%20IV
//
// The wiki's Module:Archaeology collection costs — the cost table on the
// Chronotes page — over the harvested collection store (schema 017): per
// collection the materials cost, the total chronotes and its live value,
// the profit/loss, the XP with the archaeologist's outfit, the cost per XP
// and the profit per XP, ranked by profit per XP. The arithmetic is the
// wiki module's own, transcribed in services/archaeologyCost.js; prices
// ride the drops calculator's path (/latest first, then the catalogue
// price, then the item's value, then an honest unknown, never a 0). The
// route serves stored rows only: a read never starts the harvest — that
// stays the archaeology area's POST /harvest and the startup refresh. It
// complements Methods (no money-maker row duplicates a collection table)
// and states what it does not cover.

// The response's `wiki` block carries the wiki attribution line's source:
// the page and module this table transcribes and the access date.
const ARCHAEOLOGY_WIKI = {
  page: 'Chronotes',
  url: 'https://runescape.wiki/w/Chronotes',
  module: 'Module:Archaeology collection costs',
  module_url: 'https://runescape.wiki/w/Module:Archaeology_collection_costs',
  accessed: '2026-12-20'
};

const CHRONOTES_ITEM_NAME = 'Chronotes';

const ARCHAEOLOGY_ASSUMPTIONS = [
  "One complete hand-in of every artefact in the collection: each artefact's materials are bought once.",
  'Material quantities are aggregated by name across the collection and each name is priced once, as the wiki module does.',
  "Total chronotes is the collection's own reward plus each artefact's hand-in chronotes (a missing value counts as 0, the module's own rule).",
  "XP with outfit is the module's own buff: floor(experience * 10 * 1.06) / 10 per artefact.",
  'Recurring XP: a pylon-battery or rex-skeleton-fragments recurring reward adds lamp XP at the collection level, with the stored quantity x1.2 at 100 or more and x1.1 at 10 or more.',
  PRICE_AGE_NOTE
];

const ARCHAEOLOGY_NOT_COVERED = [
  'Disassembly of the artefacts and materials is a separate money-maker on its own route, not part of this table.',
  'No money-maker in Methods duplicates this table: a collection row prices one complete hand-in, a Methods row prices an hourly rate.',
  'The Grand Exchange sale tax is not subtracted.',
  "The museum donation bin pays 40% of a collection hand-in and is not modelled.",
  "Chronotes per hour from excavating is the wiki's separate Chronotes calculator and is not covered.",
  "Only the outfit's flat XP buff the module itself applies (+6%) is included; no other boost is modelled."
];

// Optional collection filter: matched against the store's page name and
// display name, case-insensitively. Absent means every collection.
function parseArchaeologyCollection(raw) {
  if (raw === undefined) return { ok: true, value: undefined };
  if (typeof raw !== 'string') {
    return { ok: false, message: 'collection must be a single value' };
  }
  const value = raw.trim();
  if (!value) return { ok: false, message: 'collection must not be empty' };
  if (value.length > 200) {
    return { ok: false, message: 'collection must be at most 200 characters' };
  }
  return { ok: true, value };
}

// A priced figure with the catalogue snapshot's kind and age.
function archaeologyPriceFigure(view) {
  return {
    value: view.value,
    kind: view.kind,
    fetched_at: view.fetched_at,
    age_seconds: view.age_seconds
  };
}

// A live-computed total is as fresh as the stalest price that entered it -
// the price-age doctrine's total rule - and answers honest unknowns when it
// has no figure (an input priced nowhere) or one of its inputs carries no
// instant (a /latest entry the feed did not timestamp): the catalogue's own
// instant describes the guide prices, never these totals.
function totalAgeMeta(value, views) {
  if (value === null || value === undefined) return { ...UNKNOWN_PRICE_META };
  let stalest = null;
  for (const view of views) {
    const ms = view ? instantMs(view.fetched_at) : NaN;
    if (!Number.isFinite(ms)) return { ...UNKNOWN_PRICE_META };
    if (stalest === null || ms < stalest) stalest = ms;
  }
  if (stalest === null) return { ...UNKNOWN_PRICE_META };
  return {
    fetched_at: new Date(stalest).toISOString(),
    age_seconds: Math.max(0, Math.round((Date.now() - stalest) / 1000))
  };
}

router.get('/archaeology', async (req, res, next) => {
  try {
    const collectionParam = parseArchaeologyCollection(req.query.collection);
    if (!collectionParam.ok) return badRequest(res, collectionParam.message);

    // The profile is local data: an unknown name answers 404 before the
    // store reads, let alone the catalogue.
    const profileState = readProfile(req, res);
    if (profileState.handled) return;

    const collections = getAll(
      `SELECT page_name, name, level, chronotes, collector, recurring, recurring_quantity
       FROM archaeology_collections
       ORDER BY page_name`
    );
    if (collections.length === 0) {
      return res.json({
        collections: [],
        ranked_by: 'profit_per_xp',
        count: 0,
        prices_known: false,
        note: 'The Archaeology collection store is empty - run the harvest first (POST /api/archaeology/harvest).',
        assumptions: [...ARCHAEOLOGY_ASSUMPTIONS],
        not_covered: ARCHAEOLOGY_NOT_COVERED,
        wiki: ARCHAEOLOGY_WIKI
      });
    }

    let selected = collections;
    if (collectionParam.value !== undefined) {
      const key = collectionParam.value.toLowerCase();
      selected = collections.filter(
        (c) =>
          String(c.name).toLowerCase() === key ||
          String(c.page_name).toLowerCase() === key
      );
      if (selected.length === 0) {
        return badRequest(res, `Unknown collection: ${collectionParam.value}`);
      }
    }

    // The store's rows: ordered membership joined to the artefacts'
    // economics, and each artefact's stored materials. Same queries the
    // #433 collection tables read (served stored rows only, never a run).
    const membership = getAll(
      `SELECT m.collection_page_name, m.artefact_page_name, m.position,
              a.chronotes AS artefact_chronotes, a.experience AS artefact_experience,
              a.item_id AS artefact_item_id
       FROM archaeology_collection_artefacts m
       LEFT JOIN archaeology_artefacts a ON a.page_name = m.artefact_page_name
       ORDER BY m.position, m.artefact_page_name`
    );
    const materialRows = getAll(
      'SELECT artefact_page_name, material_name, item_id, quantity FROM archaeology_artefact_materials'
    );

    const artefactsByCollection = new Map();
    for (const row of membership) {
      if (!artefactsByCollection.has(row.collection_page_name)) {
        artefactsByCollection.set(row.collection_page_name, []);
      }
      artefactsByCollection.get(row.collection_page_name).push(row);
    }
    const materialsByArtefact = new Map();
    for (const row of materialRows) {
      if (!materialsByArtefact.has(row.artefact_page_name)) {
        materialsByArtefact.set(row.artefact_page_name, []);
      }
      materialsByArtefact.get(row.artefact_page_name).push(row);
    }

    // The catalogue and one cached /latest call for every priced item: the
    // route's only upstream work (the price path, nothing else).
    const mapping = await weirdgloop.getItemMapping();
    const itemById = new Map(mapping.map((item) => [item.id, item]));
    const itemByName = new Map();
    for (const item of mapping) {
      if (item && item.name) itemByName.set(String(item.name).trim().toLowerCase(), item);
    }

    const chronotesItem = itemByName.get(CHRONOTES_ITEM_NAME.toLowerCase()) || null;

    // Material name -> catalogue item: the stored item id first (any stored
    // row of the name), then the catalogue's own name match (the same
    // resolution the market tables' collection members use, aggregated).
    const materialItemByName = new Map();
    for (const row of materialRows) {
      const key = String(row.material_name).trim().toLowerCase();
      if (materialItemByName.has(key)) continue;
      const item =
        row.item_id !== null && row.item_id !== undefined ? itemById.get(row.item_id) : null;
      if (item) materialItemByName.set(key, item);
    }
    for (const row of materialRows) {
      const key = String(row.material_name).trim().toLowerCase();
      if (materialItemByName.has(key)) continue;
      const item = itemByName.get(key) || null;
      if (item) materialItemByName.set(key, item);
    }

    const priceIds = [
      ...new Set(
        [
          ...[...materialItemByName.values()].map((item) => String(item.id)),
          ...(chronotesItem ? [String(chronotesItem.id)] : [])
        ]
      )
    ];
    const latestById = await weirdgloop.getLatestPrices(priceIds);
    const fetchedAt = weirdgloop.getCatalogueFetchedAt();
    // The feed's own instants beside the prices (a warm cache read).
    const latestTimestamps = weirdgloop.getLatestTimestamps(priceIds);

    // The views each total is priced from, by aggregated material name: a
    // total ages by the stalest instant among the views that entered it, so
    // the route keeps them beside the values the cost module reads.
    const materialViewsByName = new Map();
    const priceForName = (name) => {
      const key = String(name).trim().toLowerCase();
      const item = materialItemByName.get(key) || null;
      if (!item) return null;
      const view = priceView(
        item,
        latestById[String(item.id)],
        fetchedAt,
        latestTimestamps[String(item.id)]
      );
      materialViewsByName.set(key, view);
      return view.value;
    };
    const chronotesView = chronotesItem
      ? priceView(
          chronotesItem,
          latestById[String(chronotesItem.id)],
          fetchedAt,
          latestTimestamps[String(chronotesItem.id)]
        )
      : { ...UNKNOWN_PRICE_META, value: null, kind: 'unknown' };
    const chronotesPrice = chronotesView.value;

    const rows = selected.map((coll) => {
      // The collection's repeated fields are stored as JSON arrays (the
      // harvest's toJsonArray): parse them once for the module and the view.
      const collParsed = {
        ...coll,
        recurring: parseJsonArray(coll.recurring),
        recurring_quantity: parseJsonArray(coll.recurring_quantity)
      };
      const artefactRows = artefactsByCollection.get(coll.page_name) || [];
      const artefacts = artefactRows.map((row) => ({
        page_name: row.artefact_page_name,
        item_id: row.artefact_item_id,
        chronotes: row.artefact_chronotes,
        experience: row.artefact_experience,
        materials: (materialsByArtefact.get(row.artefact_page_name) || []).map((m) => ({
          name: m.material_name,
          quantity: m.quantity
        }))
      }));

      const totals = archaeologyCost.computeCollectionTotals(
        collParsed,
        artefacts,
        priceForName,
        chronotesPrice
      );

      const pricesKnown = totals.materialsCost !== null && totals.chronotesValue !== null;
      const unpriced = [];
      for (const name of totals.unpricedMaterials) {
        unpriced.push({ name, reason: 'no price' });
      }
      if (chronotesPrice === null || chronotesPrice === undefined) {
        unpriced.push({ name: CHRONOTES_ITEM_NAME, reason: 'no price' });
      }

      const recurringEntries = Array.isArray(collParsed.recurring) ? collParsed.recurring : [];
      const recurringQuantities = Array.isArray(collParsed.recurring_quantity)
        ? collParsed.recurring_quantity
        : [];

      // rankCollections reads the raw number and tie-breaks on the
      // collection's name, per its documented row shape.
      const rank = { collection: { name: coll.name }, profit_per_xp: totals.profitPerXp };

      // The views behind this collection's totals: one per aggregated
      // material (the same calls priceForName answered inside the cost
      // module) and the Chronotes view. Each total ages by the stalest
      // instant among the inputs that entered it, not by the catalogue's.
      const materialViews = totals.materials.map(
        (material) => materialViewsByName.get(String(material.name).trim().toLowerCase()) || null
      );

      const row = {
        collection: {
          page_name: coll.page_name,
          name: coll.name,
          level: coll.level,
          collector: coll.collector,
          chronotes: coll.chronotes,
          wiki_url: pageUrl(coll.page_name)
        },
        recurring: recurringEntries.map((name, idx) => ({
          name,
          quantity: recurringQuantities[idx] === undefined ? null : recurringQuantities[idx],
          contributes_xp: archaeologyCost.isRecurringXpItem(name)
        })),
        materials_cost: {
          value: totals.materialsCost,
          kind: 'live-computed',
          ...totalAgeMeta(totals.materialsCost, materialViews)
        },
        total_chronotes: { value: totals.totalChronotes, kind: 'wiki-stated' },
        chronotes_value: {
          value: totals.chronotesValue,
          kind: 'live-computed',
          ...totalAgeMeta(totals.chronotesValue, [chronotesView])
        },
        profit: {
          value: totals.profit,
          kind: 'live-computed',
          ...totalAgeMeta(totals.profit, [...materialViews, chronotesView])
        },
        xp_with_outfit: { value: totals.xp, kind: 'live-computed (wiki formula)' },
        cost_per_xp: {
          value: totals.costPerXp,
          kind: 'live-computed',
          ...totalAgeMeta(totals.costPerXp, materialViews)
        },
        profit_per_xp: {
          value: totals.profitPerXp,
          kind: 'live-computed',
          ...totalAgeMeta(totals.profitPerXp, [...materialViews, chronotesView])
        },
        prices_known: pricesKnown,
        xp_known: totals.xpKnown,
        xp_note: totals.xpNote === '' ? null : totals.xpNote,
        unpriced,
        xp_missing_artefacts: totals.xpMissingArtefacts,
        chronotes_price: {
          item_id: chronotesItem ? chronotesItem.id : null,
          name: chronotesItem ? chronotesItem.name : CHRONOTES_ITEM_NAME,
          ...archaeologyPriceFigure(chronotesView)
        },
        artefacts: artefacts.map((artefact) => ({
          name: artefact.page_name,
          item_id: artefact.item_id,
          wiki_url: pageUrl(artefact.page_name),
          chronotes: { value: artefact.chronotes, kind: 'wiki-stated' },
          experience: { value: artefact.experience, kind: 'wiki-stated' },
          xp_with_outfit: {
            value: archaeologyCost.buffedArtefactXp(artefact.experience),
            kind: 'live-computed (wiki formula)'
          },
          materials: artefact.materials.filter(
            (material) => !archaeologyCost.isOwnMaterial(artefact.page_name, material.name)
          )
        })),
        materials: totals.materials.map((material) => {
          const item = materialItemByName.get(String(material.name).trim().toLowerCase()) || null;
          const view = item
            ? priceView(
                item,
                latestById[String(item.id)],
                fetchedAt,
                latestTimestamps[String(item.id)]
              )
            : { ...UNKNOWN_PRICE_META, value: null, kind: 'unknown' };
          return {
            name: material.name,
            item_id: item ? item.id : null,
            wiki_url: pageUrl(material.name),
            quantity_total: material.quantity,
            price: archaeologyPriceFigure(view)
          };
        })
      };
      return { row, rank };
    });

    const ranked = archaeologyCost.rankCollections(rows.map((entry) => entry.rank));
    let decorated = ranked.map((rankEntry) => rows.find((entry) => entry.rank === rankEntry).row);

    // Each collection's verdict reads its own stored level; can_do=1 keeps
    // only what the character can make, and the counts below recompute over
    // the survivors. Ranking is the economics' order and stays whole.
    if (profileState.profile) {
      decorated = profileVerdicts(decorated, profileState.profile, (row) =>
        skillRequirements('Archaeology', row.collection.level)
      );
      if (profileState.canDo) decorated = decorated.filter((row) => row.can_do);
    }

    const body = {
      collections: decorated,
      ranked_by: 'profit_per_xp',
      count: decorated.length,
      prices_known: decorated.every((row) => row.prices_known),
      assumptions: [...ARCHAEOLOGY_ASSUMPTIONS],
      not_covered: ARCHAEOLOGY_NOT_COVERED,
      wiki: ARCHAEOLOGY_WIKI
    };
    if (profileState.profile) body.profile = { name: profileState.profile.name };
    res.json(body);
  } catch (error) {
    next(error);
  }
});

// --- Archaeology disassembly money-maker ------------------------------------
//
// GET /api/calculators/archaeology/disassembly?collection=&artefacts_per_hour=&invention_level=
//
// The wiki's Calculator:Archaeology/Disassembly profit (Module:Restoration
// profit) over the two harvested stores: for each collection the archaeology
// route prices, every artefact is excavated, restored (its stored materials
// bought at live prices) and disassembled - the guaranteed ancient components
// through the module's material-crate valuation (services/
// archaeologyDisassembly.js over backend/src/data/archaeology-crate-
// components.json), the normal Invention components at the disassembly
// chance table's per-category chances with junk at the chosen Invention
// level, and the restoration materials cost subtracted. Profit per artefact,
// and per hour at the player's own artefacts-per-hour assumption, ranked by
// profit per artefact. Every figure is computed live on the request; the
// wiki's own profit figure and materials cost (the calculator's profit basis
// and the profile's stated recipe cost) ride beside them. It complements
// Methods and the collection-cost calculator and states what it does not
// cover.

// The response's `wiki` block carries the wiki attribution line's source:
// the calculator page this route transcribes, its module and the access
// date. Its page is a Calculator-namespace page, not a money-making guide,
// so no money-maker row in Methods shares its wiki page id.
const ARCHAEOLOGY_DISASSEMBLY_WIKI = {
  page: 'Calculator:Archaeology/Disassembly profit',
  url: 'https://runescape.wiki/w/Calculator:Archaeology/Disassembly%20profit',
  module: 'Module:Restoration profit',
  module_url: 'https://runescape.wiki/w/Module:Restoration%20profit',
  accessed: '2026-12-29'
};

const PADDED_PARTS_NAME = 'Padded parts';
const PROTECTIVE_COMPONENTS_NAME = 'Protective components';
const MAX_ARTEFACTS_PER_HOUR = 1000000;

const ARCHAEOLOGY_DISASSEMBLY_ASSUMPTIONS = [
  'Every artefact is excavated, restored (its restoration materials bought at live prices) and then disassembled; nothing is handed in for chronotes.',
  "A collection's profit per artefact is the mean across its disassemblable artefacts, and profit per hour multiplies that mean by the artefacts-per-hour assumption.",
  "Artefacts per hour is the player's own assumption, not a measured rate.",
  'The ancient components are guaranteed on disassembly and unaffected by junk: they are expected from each artefact\'s stored special-material chances and quantities.',
  'Ancient components trade only inside material crates, so each is priced at the better of the wiki\'s two crate bases: selling small crates nets (crate price - 25 Padded parts - 1 Protective components) per small-crate size, selling large crates (crate price - 100 Padded parts - 2 Protective components) per large-crate size.',
  'Normal Invention components are expected at the profile\'s per-category chances (the disassembly chance table, its master modifier served beside each) with the artefact\'s junk chance at the chosen Invention level (default 1: no junk-reduction research); the expectation uses the unmodified chances, because the master disassembler changes the mix, not the expected total.',
  PRICE_AGE_NOTE
];

const ARCHAEOLOGY_DISASSEMBLY_NOT_COVERED = [
  'Chronotes are not priced here: handing restored artefacts to a collector or the museum is the collection-cost calculator\'s figure (GET /api/calculators/archaeology), and chronotes per hour from excavating is the wiki\'s separate Chronotes calculator.',
  'Only restored artefacts are disassembled - damaged artefacts are not modelled (only restored artefacts disassemble).',
  'The wiki calculator\'s "Components value" column prices each ancient component at its own curated material price (RS:Material prices); this route prices components through their tradeable material crates only.',
  'Excavation speed itself (time sprites and Sprite Focus, mattock precision, hotspot hitpoints, the bad-luck mitigation that shapes which artefact arrives) is not modelled - the artefacts-per-hour assumption stands in for all of it.',
  'Disassembly (Invention) XP is not computed; the XP shown is the artefact\'s own restoration XP.',
  'A price the catalogue cannot know makes the figures that need it null (never 0); the wiki\'s own table prices an unresolvable material at 0.',
  'The Grand Exchange sale tax is not subtracted.',
  'This route complements Methods and duplicates no row: the wiki\'s verified guide "Money making guide/Excavating saurthen debris and disassembling artefacts" states one hourly figure for one excavation spot, while this route prices every harvested collection\'s artefacts at live prices with the player\'s own artefacts-per-hour assumption.'
];

// Optional artefacts-per-hour assumption: a positive number (decimals are a
// real assumption, like the methods' actions per hour and the drops
// calculator's kills per hour). Absent means no per-hour figure at all.
function parseArtefactsPerHour(raw) {
  if (raw === undefined) return { ok: true, value: undefined };
  const str = String(raw).trim();
  if (!/^\d+(\.\d+)?$/.test(str)) {
    return { ok: false, message: 'artefacts_per_hour must be a positive number' };
  }
  const value = Number(str);
  if (!Number.isFinite(value) || value <= 0 || value > MAX_ARTEFACTS_PER_HOUR) {
    return {
      ok: false,
      message: `artefacts_per_hour must be greater than 0 and at most ${MAX_ARTEFACTS_PER_HOUR}`
    };
  }
  return { ok: true, value };
}

// One disassembly store row per artefact. The store's own join is the item
// id; the page name resolves an artefact whose id the harvest could not
// resolve. When several profiles match (an item carrying several), the
// non-augmented, lowest-level one answers, with the profile key as the
// stable tie-break.
function pickProfile(rows) {
  if (!rows || rows.length === 0) return null;
  const sorted = [...rows].sort((a, b) =>
    a.augmented - b.augmented ||
    (a.level === null ? 1 : a.level) - (b.level === null ? 1 : b.level) ||
    compareCodeUnits(String(a.profile_key), String(b.profile_key))
  );
  return sorted[0];
}

function parseProfileJson(row) {
  if (!row || row.raw_json == null) return {};
  try {
    const parsed = JSON.parse(row.raw_json);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

// The collections' ranking: profit per artefact, best first; a collection
// with no computable figure ranks last; ties break on the collection's name,
// in code-unit order (services/compareCodeUnits.js), like the
// collection-cost route's ranking.
function rankDisassemblyCollections(rows) {
  return [...rows].sort((a, b) => {
    const av = a.profit_per_artefact;
    const bv = b.profit_per_artefact;
    if (av === null && bv === null) {
      return compareCodeUnits(a.collection.name, b.collection.name);
    }
    if (av === null) return 1;
    if (bv === null) return -1;
    return bv - av || compareCodeUnits(a.collection.name, b.collection.name);
  });
}

router.get('/archaeology/disassembly', async (req, res, next) => {
  try {
    const collectionParam = parseArchaeologyCollection(req.query.collection);
    if (!collectionParam.ok) return badRequest(res, collectionParam.message);
    const artefactsPerHour = parseArtefactsPerHour(req.query.artefacts_per_hour);
    if (!artefactsPerHour.ok) return badRequest(res, artefactsPerHour.message);
    const parsedLevel = parseIntParam(req.query.invention_level, 'invention_level', { min: 1, max: 120 });
    if (!parsedLevel.ok) return badRequest(res, parsedLevel.message);
    const inventionLevel = parsedLevel.value === undefined ? 1 : parsedLevel.value;

    const collections = getAll(
      `SELECT page_name, name, level, chronotes
       FROM archaeology_collections
       ORDER BY page_name`
    );
    if (collections.length === 0) {
      return res.json({
        collections: [],
        ranked_by: 'profit_per_artefact',
        count: 0,
        prices_known: false,
        invention_level: inventionLevel,
        artefacts_per_hour: artefactsPerHour.value === undefined ? null : artefactsPerHour.value,
        note: 'The Archaeology collection store is empty - run the harvest first (POST /api/archaeology/harvest).',
        assumptions: [...ARCHAEOLOGY_DISASSEMBLY_ASSUMPTIONS],
        not_covered: ARCHAEOLOGY_DISASSEMBLY_NOT_COVERED,
        wiki: ARCHAEOLOGY_DISASSEMBLY_WIKI
      });
    }

    let selected = collections;
    if (collectionParam.value !== undefined) {
      const key = collectionParam.value.toLowerCase();
      selected = collections.filter(
        (c) =>
          String(c.name).toLowerCase() === key ||
          String(c.page_name).toLowerCase() === key
      );
      if (selected.length === 0) {
        return badRequest(res, `Unknown collection: ${collectionParam.value}`);
      }
    }
    const selectedPages = new Set(selected.map((c) => c.page_name));

    // The store's rows: ordered membership joined to the artefacts'
    // economics (restoration XP and the archaeology level), and each
    // artefact's stored materials. Same reads the collection tables and the
    // collection-cost calculator make - served stored rows only, never a
    // harvest run.
    const membership = getAll(
      `SELECT m.collection_page_name, m.artefact_page_name, m.position,
              a.level AS artefact_level, a.experience AS artefact_experience,
              a.item_id AS artefact_item_id
       FROM archaeology_collection_artefacts m
       LEFT JOIN archaeology_artefacts a ON a.page_name = m.artefact_page_name
       ORDER BY m.position, m.artefact_page_name`
    );
    const materialRows = getAll(
      'SELECT artefact_page_name, material_name, item_id, quantity FROM archaeology_artefact_materials'
    );

    const artefactsByCollection = new Map();
    const selectedArtefactNames = new Set();
    const selectedArtefactIds = new Set();
    for (const row of membership) {
      if (!artefactsByCollection.has(row.collection_page_name)) {
        artefactsByCollection.set(row.collection_page_name, []);
      }
      artefactsByCollection.get(row.collection_page_name).push(row);
      if (selectedPages.has(row.collection_page_name)) {
        selectedArtefactNames.add(row.artefact_page_name);
        if (row.artefact_item_id !== null && row.artefact_item_id !== undefined) {
          selectedArtefactIds.add(row.artefact_item_id);
        }
      }
    }
    const materialsByArtefact = new Map();
    for (const row of materialRows) {
      if (!materialsByArtefact.has(row.artefact_page_name)) {
        materialsByArtefact.set(row.artefact_page_name, []);
      }
      materialsByArtefact.get(row.artefact_page_name).push(row);
    }

    // The disassembly profiles for exactly the selected artefacts: the
    // store's own item-id join first, the page name for an artefact whose id
    // the harvest could not resolve. Two bounded IN reads, not a store scan.
    const profilesById = new Map();
    const idList = [...selectedArtefactIds];
    if (idList.length > 0) {
      const placeholders = idList.map(() => '?').join(',');
      for (const row of getAll(
        `SELECT * FROM disassembly_items WHERE item_id IN (${placeholders})`,
        idList
      )) {
        if (!profilesById.has(row.item_id)) profilesById.set(row.item_id, []);
        profilesById.get(row.item_id).push(row);
      }
    }
    // An artefact falls back to its page name when none of its membership
    // rows carries an id the disassembly store knows. The membership rows
    // are indexed by artefact page name for exactly this read (the
    // collection-keyed map above is the collections' own ordering).
    const artefactMembersByName = new Map();
    for (const row of membership) {
      if (!artefactMembersByName.has(row.artefact_page_name)) {
        artefactMembersByName.set(row.artefact_page_name, []);
      }
      artefactMembersByName.get(row.artefact_page_name).push(row);
    }
    const nameLookupList = [...selectedArtefactNames].filter(
      (name) =>
        !(artefactMembersByName.get(name) || []).some(
          (row) =>
            row.artefact_item_id !== null &&
            row.artefact_item_id !== undefined &&
            profilesById.has(row.artefact_item_id)
        )
    );
    const profilesByName = new Map();
    if (nameLookupList.length > 0) {
      const placeholders = nameLookupList.map(() => '?').join(',');
      // The collation must sit on the column, not postfix on the whole IN
      // expression (where it binds to the boolean result and matches
      // nothing): SQLite applies `name COLLATE NOCASE IN (...)`
      // case-insensitively.
      for (const row of getAll(
        `SELECT * FROM disassembly_items WHERE name COLLATE NOCASE IN (${placeholders})`,
        nameLookupList
      )) {
        const key = String(row.name).trim().toLowerCase();
        if (!profilesByName.has(key)) profilesByName.set(key, []);
        profilesByName.get(key).push(row);
      }
    }
    const resolveProfile = (member) => {
      if (member.artefact_item_id !== null && member.artefact_item_id !== undefined) {
        const rows = profilesById.get(member.artefact_item_id);
        if (rows && rows.length) return pickProfile(rows);
      }
      const rows = profilesByName.get(String(member.artefact_page_name).trim().toLowerCase());
      return rows && rows.length ? pickProfile(rows) : null;
    };

    // One profile answer per selected artefact, parsed once: its raw_json
    // names every component and crate family the run prices.
    const profileByArtefact = new Map();
    const pricedNames = new Set([PADDED_PARTS_NAME, PROTECTIVE_COMPONENTS_NAME]);
    for (const name of selectedArtefactNames) {
      const member = (artefactMembersByName.get(name) || [])[0] || { artefact_page_name: name };
      const profile = resolveProfile(member);
      const raw = parseProfileJson(profile);
      profileByArtefact.set(name, { profile, raw });
      for (const displayName of Object.keys(raw.materials || {})) pricedNames.add(displayName);
      for (const entry of archaeologyDisassembly.specialEntries(raw.special)) {
        const family = archaeologyDisassembly.familyFor(entry.short_name);
        if (family) {
          pricedNames.add(family.small_crate);
          pricedNames.add(family.large_crate);
        }
      }
    }
    for (const name of selectedArtefactNames) {
      for (const material of materialsByArtefact.get(name) || []) {
        pricedNames.add(material.material_name);
      }
    }

    // The catalogue and one cached /latest call for every priced item: the
    // route's only upstream work (the price path, nothing else). A stored
    // material's item id wins its resolution, as the collection tables do.
    const mapping = await weirdgloop.getItemMapping();
    const itemById = new Map(mapping.map((item) => [item.id, item]));
    const itemByName = new Map();
    for (const item of mapping) {
      if (item && item.name) itemByName.set(String(item.name).trim().toLowerCase(), item);
    }
    const materialItemByName = new Map();
    for (const row of materialRows) {
      const key = String(row.material_name).trim().toLowerCase();
      if (materialItemByName.has(key)) continue;
      if (row.item_id !== null && row.item_id !== undefined && itemById.has(row.item_id)) {
        materialItemByName.set(key, itemById.get(row.item_id));
      }
    }
    const resolveItem = (name) => {
      const key = String(name).trim().toLowerCase();
      return materialItemByName.get(key) || itemByName.get(key) || null;
    };

    const itemsByNameKey = new Map();
    for (const name of pricedNames) {
      itemsByNameKey.set(String(name).trim().toLowerCase(), resolveItem(name));
    }
    const priceIds = [
      ...new Set([...itemsByNameKey.values()].filter(Boolean).map((item) => String(item.id)))
    ];
    const latestById = await weirdgloop.getLatestPrices(priceIds);
    const fetchedAt = weirdgloop.getCatalogueFetchedAt();
    // The feed's own instants beside the prices (a warm cache read).
    const latestTimestamps = weirdgloop.getLatestTimestamps(priceIds);

    // One price view per priced name, kept beside its value: each total
    // below ages by the stalest instant among the views that entered it
    // (the collection-cost route's rule), never by the catalogue's
    // unconditionally.
    const viewsByName = new Map();
    for (const [key, item] of itemsByNameKey) {
      viewsByName.set(
        key,
        item
          ? priceView(item, latestById[String(item.id)], fetchedAt, latestTimestamps[String(item.id)])
          : { ...UNKNOWN_PRICE_META, value: null, kind: 'unknown' }
      );
    }
    const priceForName = (name) => {
      const view = viewsByName.get(String(name).trim().toLowerCase());
      return view ? view.value : null;
    };
    const viewForName = (name) =>
      viewsByName.get(String(name).trim().toLowerCase()) || {
        ...UNKNOWN_PRICE_META,
        value: null,
        kind: 'unknown'
      };

    const rows = selected.map((coll) => {
      const artefactRows = artefactsByCollection.get(coll.page_name) || [];
      const artefacts = artefactRows.map((member) => {
        const memberName = member.artefact_page_name;
        const base = {
          name: memberName,
          item_id: member.artefact_item_id,
          wiki_url: pageUrl(memberName),
          archaeology_level: member.artefact_level,
          xp_per_artefact:
            member.artefact_experience === null || member.artefact_experience === undefined
              ? null
              : { value: member.artefact_experience, kind: 'wiki-stated' }
        };
        const materials = (materialsByArtefact.get(memberName) || []).map((m) => ({
          name: m.material_name,
          quantity: m.quantity
        }));

        const { profile, raw } = profileByArtefact.get(memberName) || { profile: null, raw: {} };
        if (!profile) {
          return {
            ...base,
            excluded_reason:
              'no disassembly profile for this artefact in the store (run POST /api/disassembly/harvest)'
          };
        }

        const figures = archaeologyDisassembly.computeArtefactDisassembly({
          profile: {
            category: profile.category,
            augmented: profile.augmented === 1,
            rolls: profile.normal_material_quantity,
            raw
          },
          artefact: { page_name: memberName, materials },
          priceForName,
          inventionLevel
        });
        if (figures.excluded_reason) {
          return { ...base, excluded_reason: figures.excluded_reason };
        }

        // The views behind this artefact's figures: the ancient figures age
        // by the stalest instant among the crate-auxiliary prices that
        // entered them, the normal figures by their components', the
        // materials cost by its materials'.
        const crateViews = [];
        for (const comp of figures.special_components) {
          const family = archaeologyDisassembly.familyFor(comp.short_name);
          if (!family) continue;
          const winningCrate =
            comp.price.basis === 'small crate' ? family.small_crate : family.large_crate;
          const basisViews = [
            viewForName(winningCrate),
            viewForName(PADDED_PARTS_NAME),
            viewForName(PROTECTIVE_COMPONENTS_NAME)
          ];
          crateViews.push(...basisViews);
          comp.price = {
            ...comp.price,
            kind: 'live-computed (material crate)',
            ...totalAgeMeta(comp.price.value, basisViews)
          };
          comp.value = {
            value: comp.value,
            kind: 'live-computed',
            ...totalAgeMeta(comp.value, basisViews)
          };
        }
        const normalViews = figures.normal_components.map((comp) => viewForName(comp.name));
        for (const comp of figures.normal_components) {
          comp.price = archaeologyPriceFigure(viewForName(comp.name));
          comp.value = {
            value: comp.value,
            kind: 'live-computed',
            ...totalAgeMeta(comp.value, [viewForName(comp.name)])
          };
        }
        const materialViews = materials
          .filter((material) => !archaeologyCost.isOwnMaterial(memberName, material.name))
          .map((material) => viewForName(material.name));

        // The wiki's own stated materials cost: the profile's recipe-cost
        // figure (the bucket's calcvalue), the same figure the wiki's
        // Materials cost column states. An unreadable one stays null.
        const calcvalue = Number(raw.calcvalue);
        const wikiStatedMaterialsCost = Number.isFinite(calcvalue)
          ? { value: calcvalue, kind: 'wiki-stated' }
          : null;

        const componentsValue = figures.components_value;
        const materialsCost = figures.materials_cost;
        const profit =
          componentsValue === null || materialsCost === null ? null : componentsValue - materialsCost;
        const wikiBasisProfit =
          figures.ancient_components_value === null || materialsCost === null
            ? null
            : figures.ancient_components_value.best - materialsCost;
        const xp = member.artefact_experience;
        // The calculator's own Profit/XP rounding: ceil to two decimals.
        const profitPerXp =
          wikiBasisProfit === null || !Number.isFinite(xp) || xp === 0
            ? null
            : Math.ceil((wikiBasisProfit / xp) * 100) / 100;

        return {
          ...base,
          disassembly_profile: {
            category: profile.category,
            invention_level:
              profile.level === null || profile.level === undefined
                ? null
                : { value: profile.level, kind: 'wiki-stated' },
            augmented: profile.augmented === 1,
            rolls: figures.rolls,
            junk: figures.junk,
            master_modifier: figures.master_modifier
          },
          special_components: figures.special_components,
          normal_components: figures.normal_components,
          crate_pricing: {
            padded_parts: archaeologyPriceFigure(viewForName(PADDED_PARTS_NAME)),
            protective_components: archaeologyPriceFigure(viewForName(PROTECTIVE_COMPONENTS_NAME))
          },
          ancient_components_value:
            figures.ancient_components_value === null
              ? null
              : {
                  small_crates: {
                    value: figures.ancient_components_value.small_crates,
                    kind: 'live-computed (wiki basis)',
                    ...totalAgeMeta(figures.ancient_components_value.small_crates, crateViews)
                  },
                  large_crates: {
                    value: figures.ancient_components_value.large_crates,
                    kind: 'live-computed (wiki basis)',
                    ...totalAgeMeta(figures.ancient_components_value.large_crates, crateViews)
                  },
                  best: {
                    value: figures.ancient_components_value.best,
                    kind: 'live-computed (wiki basis)',
                    ...totalAgeMeta(figures.ancient_components_value.best, crateViews)
                  }
                },
          normal_components_value: {
            value: figures.normal_components_value,
            kind: 'live-computed',
            ...totalAgeMeta(figures.normal_components_value, normalViews)
          },
          components_value: {
            value: componentsValue,
            kind: 'live-computed',
            ...totalAgeMeta(componentsValue, [...crateViews, ...normalViews])
          },
          materials_cost: {
            value: materialsCost === null ? null : Math.round(materialsCost * 100) / 100,
            kind: 'live-computed',
            ...totalAgeMeta(materialsCost, materialViews)
          },
          wiki_stated_materials_cost: wikiStatedMaterialsCost,
          profit_per_artefact: {
            value: profit === null ? null : Math.round(profit * 100) / 100,
            kind: 'live-computed',
            ...totalAgeMeta(profit, [...crateViews, ...normalViews, ...materialViews])
          },
          wiki_basis_profit_per_artefact: {
            value: wikiBasisProfit,
            kind: 'live-computed (wiki basis)',
            ...totalAgeMeta(wikiBasisProfit, [...crateViews, ...materialViews])
          },
          profit_per_xp: {
            value: profitPerXp,
            kind: 'live-computed (wiki basis)'
          },
          prices_known: figures.prices_known,
          unpriced: figures.unpriced
        };
      });

      // The collection's own figures: the mean across its disassemblable
      // artefacts, null (never a partial mean) when any of them has no
      // figure. An excluded artefact - no profile, or a profile with no
      // ancient components, as the wiki's own table excludes - is not a
      // member of the mean.
      const priced = artefacts.filter((a) => a.excluded_reason === undefined);
      const profits = priced.map((a) => a.profit_per_artefact.value);
      const meanProfit =
        priced.length === 0 || profits.some((p) => p === null)
          ? null
          : profits.reduce((sum, p) => sum + p, 0) / priced.length;
      const meanViews = [];
      for (const artefact of priced) {
        for (const comp of artefact.special_components) {
          const family = archaeologyDisassembly.familyFor(comp.short_name);
          if (!family) continue;
          const winningCrate =
            comp.price.basis === 'small crate' ? family.small_crate : family.large_crate;
          meanViews.push(
            viewForName(winningCrate),
            viewForName(PADDED_PARTS_NAME),
            viewForName(PROTECTIVE_COMPONENTS_NAME)
          );
        }
        for (const comp of artefact.normal_components) meanViews.push(viewForName(comp.name));
        for (const material of materialsByArtefact.get(artefact.name) || []) {
          if (!archaeologyCost.isOwnMaterial(artefact.name, material.material_name)) {
            meanViews.push(viewForName(material.material_name));
          }
        }
      }

      const profitPerHour =
        meanProfit === null || artefactsPerHour.value === undefined
          ? null
          : meanProfit * artefactsPerHour.value;

      return {
        collection: {
          page_name: coll.page_name,
          name: coll.name,
          level: coll.level,
          chronotes: coll.chronotes,
          wiki_url: pageUrl(coll.page_name)
        },
        artefacts,
        disassemblable_artefacts: priced.length,
        profit_per_artefact: {
          value: meanProfit === null ? null : Math.round(meanProfit * 100) / 100,
          kind: 'live-computed',
          ...totalAgeMeta(meanProfit, meanViews)
        },
        profit_per_hour:
          artefactsPerHour.value === undefined
            ? null
            : {
                value: profitPerHour === null ? null : Math.round(profitPerHour * 100) / 100,
                artefacts_per_hour: artefactsPerHour.value,
                kind: 'live-computed (assumed artefacts per hour)',
                ...totalAgeMeta(profitPerHour, meanViews)
              },
        prices_known: priced.length > 0 && priced.every((a) => a.prices_known)
      };
    });

    const decorated = rankDisassemblyCollections(
      rows.map((row) => ({
        collection: row.collection,
        profit_per_artefact: row.profit_per_artefact.value
      }))
    ).map((rankEntry) =>
      rows.find((row) => row.collection.page_name === rankEntry.collection.page_name)
    );

    const body = {
      collections: decorated,
      ranked_by: 'profit_per_artefact',
      count: decorated.length,
      prices_known: decorated.every((row) => row.prices_known),
      invention_level: inventionLevel,
      artefacts_per_hour: artefactsPerHour.value === undefined ? null : artefactsPerHour.value,
      assumptions: [...ARCHAEOLOGY_DISASSEMBLY_ASSUMPTIONS],
      not_covered: ARCHAEOLOGY_DISASSEMBLY_NOT_COVERED,
      wiki: ARCHAEOLOGY_DISASSEMBLY_WIKI
    };
    res.json(body);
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

    // The profile is local data: an unknown name answers 404 before the
    // catalogue is read.
    const profileState = readProfile(req, res);
    if (profileState.handled) return;

    const mapping = await weirdgloop.getItemMapping();
    const fetchedAt = weirdgloop.getCatalogueFetchedAt();
    const byName = new Map(mapping.map((entry) => [String(entry.name).toLowerCase(), entry]));

    const result = smithingProfit.computeRows(metal, (name) => byName.get(String(name).toLowerCase()));
    if (!result) return badRequest(res, 'metal must be one of ' + smithingProfit.metals().join('|'));

    // The from-scratch view: the recipe bucket's ore → bar rows as stored by
    // the wiki harvest (read-only), priced at the same live catalogue prices.
    // ensureSeeded first, like the /xp route: it adds the runtime identity
    // columns (wiki_page) a database from before them still lacks.
    await ensureSeeded();
    const recipeRows = getAll(
      `SELECT id, name, skill, members, requirements, inputs, outputs, base_xp, wiki_page, wiki_url
         FROM methods WHERE source = 'wiki-recipe'`
    );
    const fromScratch = smithingProfit.computeFromScratch(
      metal,
      recipeRows,
      (name) => byName.get(String(name).toLowerCase())
    );

    const body = {
      metal: result.metal,
      bar_name: result.bar_name,
      bar_price: result.bar_price,
      ...priceMeta(fetchedAt),
      scroll_modifier: result.scroll_modifier,
      high_alch_multiplier: result.high_alch_multiplier,
      rows: result.rows,
      ranked_by: 'profit_per_xp',
      from_scratch: fromScratch,
      not_covered: result.not_covered,
      wiki: {
        page: smithingProfit.WIKI_PAGE,
        // The canonical pageUrl form of the recorded title: the checker pins
        // every rendered wiki anchor to it (e2e/link-check.js).
        url: 'https://runescape.wiki/w/Module:Smithing%20profit%20calculator',
        data_url: 'https://runescape.wiki/w/Module:Smithing_profit_calculator/Data',
        accessed: '2026-12-20'
      }
    };
    // Each row's verdict reads its own stored Smithing level; can_do=1 keeps
    // only what the character can smith, best-first order preserved. The
    // from-scratch rows are verdicted from the recipe's own stored level the
    // same way.
    if (profileState.profile) {
      body.rows = profileVerdicts(body.rows, profileState.profile, (row) =>
        skillRequirements('Smithing', row.level)
      );
      if (profileState.canDo) body.rows = body.rows.filter((row) => row.can_do);
      body.from_scratch.rows = profileVerdicts(body.from_scratch.rows, profileState.profile, (row) =>
        skillRequirements('Smithing', row.level)
      );
      if (profileState.canDo) {
        body.from_scratch.rows = body.from_scratch.rows.filter((row) => row.can_do);
        body.from_scratch.count = body.from_scratch.rows.length;
      }
      body.profile = { name: profileState.profile.name };
    }
    res.json(body);
  } catch (error) {
    next(error);
  }
});

// GET /api/calculators/machines?profile=&can_do=1
// The machines family as a list: each machine's name and Invention level. A
// stored profile annotates each with requirements:{met, missing} and can_do=1
// keeps only the machines it can build. Local data only - no catalogue read.
router.get('/machines', (req, res, next) => {
  try {
    const profileState = readProfile(req, res);
    if (profileState.handled) return;
    let rows = inventionMachines.listMachines().map((key) => {
      const machine = inventionMachines.getMachine(key);
      const view = {
        machine: key,
        name: machine.name,
        invention_level: machine.inventionLevel
      };
      if (profileState.profile) {
        view.requirements = inventionMachines.requirementFor(machine, profileState.profile.skills);
      }
      return view;
    });
    if (profileState.canDo) rows = rows.filter((row) => row.requirements.met);
    const body = { machines: rows, count: rows.length, not_covered: MACHINES_NOT_COVERED };
    if (profileState.profile) body.profile = { name: profileState.profile.name };
    res.json(body);
  } catch (error) {
    next(error);
  }
});

// GET /api/calculators/machines/:machine?charge_cost=20&profile=&can_do=1
// Prices every conversion a machine performs, live from the catalogue, ranked
// by profit per hour. Reuses the alchemiser's charge-cost assumption. With a
// profile it answers the machine's requirement (and can_do=1 hides what the
// character cannot build).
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

    const profileState = readProfile(req, res);
    if (profileState.handled) return;
    let requirements = null;
    if (profileState.profile) {
      requirements = gateMachine(res, machine, profileState.profile, profileState.canDo);
      if (!requirements) return;
    }

    const chargeCost =
      chargeCostParam.value === undefined ? machine.defaultChargeCostGp : chargeCostParam.value;
    const chargeCostKind = chargeCostParam.value === undefined ? 'wiki-stated' : 'user-entered';

    const mapping = await weirdgloop.getItemMapping();
    const fetchedAt = weirdgloop.getCatalogueFetchedAt();

    const byName = new Map(mapping.map((entry) => [String(entry.name).toLowerCase(), entry]));

    const conversions = (machine.conversions || []).map(([inputName, outputName]) => {
      const input = byName.get(String(inputName).toLowerCase()) || null;
      const output = byName.get(String(outputName).toLowerCase()) || null;

      // 0 is the catalogue's "no price" encoding, so a delisted item (or a
      // dump glitch answering 0) is an honest unknown here, never a free
      // input or a priceless sale folded into the arithmetic (#1280).
      const inputPrice = knownPrice(input);
      const outputPrice = knownPrice(output);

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
        const secPrice = knownPrice(sec);
        if (secPrice !== null) {
          secondaryCost = machine.secondaryInputPerItem * secPrice;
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

    const body = {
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
      not_covered: MACHINE_NOT_COVERED,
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
    };
    // Without profile parameters the response is exactly the one above.
    if (profileState.profile) {
      body.profile = { name: profileState.profile.name };
      body.requirements = requirements;
    }
    res.json(body);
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
    // buildXpPlan ranks only the requested skill and every decorated skill is
    // the stored row's own, so prune the raw rows before decorating: the plan
    // costs its skill's rows' decoration, not the whole table's.
    const wanted = String(skill.value).toLowerCase();
    const rows = getAll(
      "SELECT * FROM methods WHERE source = 'custom' OR is_seed_visible = 1"
    ).filter((row) => String(row.skill || '').toLowerCase() === wanted);
    // The wiki_titles cache is read once per request and handed to decoration;
    // per-requirement point queries here used to dominate the route's latency.
    const itemsById = await loadItemIndex();
    const titlesByInput = wikiTitles.getCachedAll();
    const methods = rows.map((row) => decorateMethod(row, itemsById, titlesByInput));

    res.json(
      buildXpPlan({
        skill: skill.value,
        from: fromLevel,
        to: toLevel,
        methods,
        curve: xpCurve,
        priceMeta: priceMeta(weirdgloop.getCatalogueFetchedAt()),
        now: Date.now()
      })
    );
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
    // Validate the level with the shared query-param parser. The default is 1
    // (no junk-reduction research), so a call without a level answers the wiki
    // calculator's own base numbers; pass the player's Invention level to
    // apply the research tiers.
    const parsedLevel = parseIntParam(levelRaw, 'invention_level', { min: 1, max: 120 });
    if (!parsedLevel.ok) return badRequest(res, parsedLevel.message);
    const inventionLevel = parsedLevel.value === undefined ? 1 : parsedLevel.value;

    const short = disassemblyCost.stripComponentName(comp);
    const db = getDatabase();
    // The component match below is textual: stripComponentName only lowercases
    // and strips a trailing 'parts'/'components' word, so an entry that
    // matches always contains the stripped query as a case-insensitive
    // substring of the stored JSON array (the wiki's component vocabulary is
    // ASCII, like the chances table it maps to). LIKE pre-filters the store so
    // the scan JSON-parses candidates only, never one parse per stored row per
    // request; the exact per-row match is unchanged and re-checks every
    // candidate. The JSON-escaped needle keeps rows whose stored names carry
    // escaped quotes or backslashes reachable; LIKE wildcards in the query are
    // escaped so user input can only ever over-match, never under-match.
    const likeEscape = (needle) => `%${needle.replace(/[\\%_]/g, '\\$&')}%`;
    const plainNeedle = likeEscape(short);
    const jsonNeedle = likeEscape(JSON.stringify(short).slice(1, -1));
    const rows = db.prepare(`
      SELECT * FROM disassembly_items
      WHERE normal_materials LIKE ? ESCAPE '\\'
         OR normal_materials LIKE ? ESCAPE '\\'
         OR special_materials LIKE ? ESCAPE '\\'
         OR special_materials LIKE ? ESCAPE '\\'
    `).all(plainNeedle, jsonNeedle, plainNeedle, jsonNeedle);
    // Warm the catalogue; the shared id -> item index below is built with it
    // (services/weirdgloop.js), never per request.
    await weirdgloop.getItemMapping();
    const byId = weirdgloop.getItemIndexCached().byId;
    const fetchedAt = weirdgloop.getCatalogueFetchedAt();
    const priceMeta = {
      kind: 'guide price (daily)',
      fetched_at: Number.isFinite(fetchedAt) ? new Date(fetchedAt).toISOString() : null,
      age_seconds: Number.isFinite(fetchedAt) ? Math.max(0, Math.round((Date.now() - fetchedAt) / 1000)) : null
    };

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
        // An unpriced row answers no figures: null means unknown, never 0.
        const mph = (fraction == null || resolvedPrice == null)
          ? null
          : disassemblyCost.materialsPerHour(expectedVal);
        entry = {
          item: item ? { id: item.id, name: item.name, icon: null, members: item.members } : { id: row.item_id, name: row.name },
          profile: { name: row.name, level: row.level, category: row.category, augmented },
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
        const junk = disassemblyCost.junkAtLevel(raw && raw.junk, inventionLevel, { augmented, itemLevel: row.level });
        const chanceFraction = disassemblyCost.chanceForCategory(row.category, short, raw && raw.materials);
        const masterMod = disassemblyCost.masterModifierForCategory(row.category, raw && raw.mastermod);
        const rare = disassemblyCost.isRareUncommonAncient(short);
        const masterModified = chanceFraction == null ? null : disassemblyCost.masterModifiedChance(chanceFraction, { isRareUncommonAncient: rare, masterModifier: masterMod });
        const expected = chanceFraction == null ? null : disassemblyCost.expectedMaterials({ junk, chance: chanceFraction, quantity: normalQty });
        const cost = (chanceFraction == null || resolvedPrice == null || expected == null)
          ? null
          : disassemblyCost.costPerMaterial({ price: resolvedPrice, itemQuantity: itemQty, expected });
        // An unpriced row answers no figures: null means unknown, never 0.
        const mph = (expected == null || resolvedPrice == null)
          ? null
          : disassemblyCost.materialsPerHour(expected);
        entry = {
          item: item ? { id: item.id, name: item.name, icon: null, members: item.members } : { id: row.item_id, name: row.name },
          profile: { name: row.name, level: row.level, category: row.category, augmented },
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

    // No stored profile gives this component: an unknown component name, not
    // an empty answer.
    if (results.length === 0) {
      return badRequest(res, `no disassembly profile gives ${comp}`);
    }

    const allKnown = results.every((r) => r.prices_known);

    res.json({
      component: comp,
      invention_level: inventionLevel,
      count: results.length,
      prices_known: allKnown,
      results,
      not_covered: [
        'Disassembly XP is not computed.',
        'Augmented item levels beyond the x4 materials rule are not modelled.',
        'Machine specials are not covered.',
        'A special material\'s materials per hour extrapolates the wiki module\'s 3000 disassemblies an hour.'
      ]
    });
  } catch (error) {
    next(error);
  }
});

// --- Cooking money-maker ---------------------------------------------------
//
// GET /api/calculators/skill/cooking?level=45&facility=range&gauntlets=1
//                                                           &toque=1&actions_per_hour=1500
//
// The wiki's own cooking calculators, priced live: every raw → cooked food
// the recipe bucket states for Category:Food with conditional burn immunity
// (the data Module:Cooking burn level table renders on Cooking/Burn level),
// with the food's Cooking level, XP per cooked item and the per-variant
// stop-burn levels the wiki states — a range vs. a fire, cooking gauntlets
// on either, the Cook-o-matic 25. On top of them the fish-profit
// calculator's value toggle: the modified sous chef's toque (+5% to the
// cooked food's value, Calculator:Cooking/Fish profit's only form boost).
//
// Profit per action is the cooked food's live value (× the toque multiplier,
// the wiki module's own unrounded arithmetic) minus the raw food's live
// value — the fish-profit calculator's Profit/Loss column, with the
// calculator's own assumptions stated: raw bought on the Grand Exchange,
// cooked sold there, and no food burned. Burned food is modelled through the
// stop-burn levels, never a chance: the wiki states no numeric burn chance
// for RS3, so when the player's level is below the chosen variant's
// stop-burn level (or the food never stops burning there) the row's figures
// answer null with the reason, and the row still names the level that stops
// the burning. Per hour at the actions-per-hour assumption (defaulted from
// the wiki's stated ticks at a perfect back-to-back 0.6 s tick, editable).

const COOKING_WIKI = {
  page: 'Cooking/Burn level',
  url: 'https://runescape.wiki/w/Cooking%2FBurn%20level',
  calculator_page: 'Calculator:Cooking/Fish profit',
  calculator_url: 'https://runescape.wiki/w/Calculator:Cooking%2FFish%20profit',
  calculator_template: 'Calculator:Cooking/Fish profit/template',
  module: 'Module:Cooking burn level table',
  module_url: 'https://runescape.wiki/w/Module:Cooking%20burn%20level%20table',
  data: 'recipe bucket, Category:Food with conditional burn immunity',
  accessed: '2026-12-29'
};

// The toque multiplier the fish-profit calculator defines:
// totalMult = (100 + 5 when the toque is ticked) / 100.
const TOQUE_MULTIPLIER = 1.05;

// The game tick the per-hour default assumes (0.6 s, RS3's tick length): a
// food cooking in N stated ticks takes N × 0.6 s, back to back.
const TICK_SECONDS = 0.6;
const MAX_ACTIONS_PER_HOUR = 1000000;

const COOKING_ASSUMPTIONS = [
  'All raw foods are bought at their live Grand Exchange prices and the cooked foods sold there — the fish-profit calculator\'s own assumptions.',
  'No food is burned while the chosen cooking variant\'s stop-burn level is met (or the level check is left off): the fish-profit calculator\'s own assumption. The wiki states no numeric burn chance for RS3, so a level below the stop-burn level answers no figures rather than an invented chance.',
  'Cooking gauntlets lower a food\'s stop-burn level only where the wiki states a level for it; where it states none, the gauntlets change nothing and the plain range/fire level applies.',
  'Where the Cook-o-matic 25\'s stop-burn level is not stated for a food, the plain range/fire level governs and the machine\'s reduction is not applied.',
  "The modified sous chef's toque adds 5% to the cooked food's value (Calculator:Cooking/Fish profit's boost; Module:Exchange multiplies the price, unrounded).",
  'Actions per hour defaults to a perfect back-to-back cook at the wiki-stated ticks per food (one 0.6 s game tick each) and is the player\'s own assumption to change.',
  PRICE_AGE_NOTE
];

const COOKING_NOT_COVERED = [
  'The wiki states no numeric burn chance for RS3, so no expected figure below a food\'s stop-burn level: a burnt cook gives no XP and an unknown share of raw food, and the route answers nulls with the reason rather than an invented chance.',
  'Burnt food is not priced: what a burnt item sells for (usually nothing tradeable) is not modelled.',
  'The cooking cape\'s never-burn perk, the Fort Forinthry tier-2 kitchen\'s stated −3% burn chance, the Livid Farm wish and event burn reductions are not modelled: the wiki states them as chances, not stop-burn levels, and this route models no chances.',
  'Non-Grand-Exchange foods (chimes- or currency-bought raws) and recipes whose raw or cooked food has no catalogue price answer null figures, never 0.',
  'Cooking urn XP, the Bonfire +10% XP and other XP modifiers are not computed; XP per action is the recipe\'s stated Cooking XP per cooked item.',
  'The cooked foods the curated seed methods already carry — cooking swordfish and cooking sharks — stay Methods rows: this route lists them as covered by Methods and prices the rest of the wiki\'s foods.',
  'The Grand Exchange sale tax is not subtracted.',
  'Preserving, splitting or otherwise processing a cooked food (stews, pies, spit-roasts outside the recorded category) is not covered.'
];

// The stop-burn text the store keeps — a level, "Never" (never stops burning
// on that variant), "Unknown" (the wiki states no level) or null — read into
// { level, never_burns, unknown }. A trailing wiki reference marker is
// stripped first, exactly as the wiki module's hasNote does (the level is
// stated; the note it carries lives on the item's article).
const WIKI_REF_MARKER = /'?"?`"?UNIQ-[\w-]+-QINU`"?'?/g;
function readStopBurn(text) {
  if (text === null || text === undefined) return { level: null, never_burns: false, unknown: false };
  const s = String(text).replace(WIKI_REF_MARKER, '').trim();
  if (/^never$/i.test(s)) return { level: null, never_burns: true, unknown: false };
  if (/^unknown$/i.test(s)) return { level: null, never_burns: false, unknown: true };
  const level = Number(s);
  return Number.isFinite(level) && level >= 0
    ? { level, never_burns: false, unknown: false }
    : { level: null, never_burns: false, unknown: true };
}

// The chosen variant's stop-burn level for one stored food. The variant
// order mirrors what each boost does: the Cook-o-matic 25 and the cooking
// gauntlets replace the plain range/fire level only where the wiki states a
// level for them; otherwise the plain level governs. The fire column falls
// back to the range level when the wiki states only one (the bucket often
// does, and the wiki module reads `fireburn or noburnlevel` for it).
function resolveStopBurn(row, facility, gauntlets, cookOMatic) {
  const range = readStopBurn(row.stops_burning_range);
  const fire = readStopBurn(row.stops_burning_fire);
  const plain = facility === 'fire' && (fire.level !== null || fire.never_burns) ? fire : range;
  const gaunt =
    facility === 'fire'
      ? readStopBurn(row.stops_burning_gauntlets_fire)
      : readStopBurn(row.stops_burning_gauntlets_range);
  const cookmatic = readStopBurn(row.stops_burning_cook_o_matic);

  if (cookOMatic && (cookmatic.level !== null || cookmatic.never_burns)) {
    return { ...cookmatic, source: 'Cook-o-matic 25' };
  }
  if (gauntlets && (gaunt.level !== null || gaunt.never_burns)) {
    return { ...gaunt, source: 'cooking gauntlets' };
  }
  return { ...plain, source: facility === 'fire' ? 'fire' : 'range' };
}

// The per-hour default: a perfect back-to-back cook at the wiki-stated
// ticks, on the 0.6 s game tick. Null when the wiki states no ticks.
function ticksToActionsPerHour(ticks) {
  const n = Number(ticks);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(3600 / (n * TICK_SECONDS));
}

function parseCookingLevel(raw) {
  return parseIntParam(raw, 'level', { min: 1, max: 120 });
}

function parseCookingFacility(raw) {
  if (raw === undefined) return { ok: true, value: undefined };
  const value = String(raw).trim().toLowerCase();
  if (value !== 'range' && value !== 'fire') {
    return { ok: false, message: 'facility must be one of range|fire' };
  }
  return { ok: true, value };
}

function parseCookingToggle(raw, fieldName) {
  if (raw === undefined) return { ok: true, value: undefined };
  const value = String(raw).trim().toLowerCase();
  if (value === 'true' || value === '1') return { ok: true, value: true };
  if (value === 'false' || value === '0') return { ok: true, value: false };
  return { ok: false, message: `${fieldName} must be true or false` };
}

// Optional actions-per-hour assumption: a positive number (decimals are a
// real assumption, like the methods' iterations per hour).
function parseActionsPerHour(raw) {
  if (raw === undefined) return { ok: true, value: undefined };
  const str = String(raw).trim();
  if (!/^\d+(\.\d+)?$/.test(str)) {
    return { ok: false, message: 'actions_per_hour must be a positive number' };
  }
  const value = Number(str);
  if (!Number.isFinite(value) || value <= 0 || value > MAX_ACTIONS_PER_HOUR) {
    return {
      ok: false,
      message: `actions_per_hour must be greater than 0 and at most ${MAX_ACTIONS_PER_HOUR}`
    };
  }
  return { ok: true, value };
}

router.get('/skill/cooking', async (req, res, next) => {
  try {
    const levelParam = parseCookingLevel(req.query.level);
    if (!levelParam.ok) return badRequest(res, levelParam.message);
    const facility = parseCookingFacility(req.query.facility);
    if (!facility.ok) return badRequest(res, facility.message);
    const gauntlets = parseCookingToggle(req.query.gauntlets, 'gauntlets');
    if (!gauntlets.ok) return badRequest(res, gauntlets.message);
    const cookOMatic = parseCookingToggle(req.query.cook_o_matic, 'cook_o_matic');
    if (!cookOMatic.ok) return badRequest(res, cookOMatic.message);
    const toque = parseCookingToggle(req.query.toque, 'toque');
    if (!toque.ok) return badRequest(res, toque.message);
    const actionsPerHourParam = parseActionsPerHour(req.query.actions_per_hour);
    if (!actionsPerHourParam.ok) return badRequest(res, actionsPerHourParam.message);

    // The profile is local data: an unknown name answers 404 before any
    // catalogue work, as the other skill money-makers do.
    const profileState = readProfile(req, res);
    if (profileState.handled) return;

    // The seeds' Cooking outputs are the structural no-duplicate rule's
    // other side: ensureSeeded first (like the /smithing route), then the
    // stored rows whose cooked food a seed already produces are served as
    // covered by Methods, never priced again.
    await ensureSeeded();
    const storedRows = getAll(
      `SELECT store_key, page_name, raw_name, raw_item_id, cooked_name, cooked_item_id,
              level, xp, ticks, members, facility_json,
              stops_burning_range, stops_burning_fire, stops_burning_gauntlets_range,
              stops_burning_gauntlets_fire, stops_burning_cook_o_matic
       FROM cooking_foods
       ORDER BY page_name, raw_name`
    );
    if (storedRows.length === 0) {
      return res.json({
        rows: [],
        in_methods: [],
        ranked_by: 'profit_per_action',
        count: 0,
        prices_known: false,
        actions_per_hour: null,
        note: 'The Cooking food store is empty - run the harvest first (POST /api/cooking/harvest).',
        assumptions: [...COOKING_ASSUMPTIONS],
        not_covered: COOKING_NOT_COVERED,
        wiki: COOKING_WIKI
      });
    }

    const seedFoods = cookingHarvest.seedCookedFoods(getDatabase());
    const facilityValue = facility.value === undefined ? 'range' : facility.value;
    const gauntletsValue = gauntlets.value === undefined ? false : gauntlets.value;
    const cookOMaticValue = cookOMatic.value === undefined ? false : cookOMatic.value;
    const toqueValue = toque.value === undefined ? false : toque.value;
    const multiplier = toqueValue ? TOQUE_MULTIPLIER : 1;

    // The catalogue and one cached /latest call for every priced item: the
    // route's only upstream work (the price path, nothing else).
    const mapping = await weirdgloop.getItemMapping();
    const byName = new Map();
    const byId = new Map();
    for (const item of mapping) {
      if (!item) continue;
      if (item.name) byName.set(String(item.name).trim().toLowerCase(), item);
      if (item.id !== null && item.id !== undefined) byId.set(String(item.id), item);
    }
    const priceIds = [
      ...new Set(
        storedRows
          .flatMap((row) => [row.raw_item_id, row.cooked_item_id])
          .filter((id) => id !== null && id !== undefined)
          .map((id) => String(id))
      )
    ];
    const latestById = await weirdgloop.getLatestPrices(priceIds);
    const fetchedAt = weirdgloop.getCatalogueFetchedAt();
    // The feed's own instants beside the prices (a warm cache read).
    const latestTimestamps = weirdgloop.getLatestTimestamps(priceIds);

    const priceFor = (itemId, name) => {
      const item =
        (itemId !== null && itemId !== undefined ? byId.get(String(itemId)) : null) ||
        (name ? byName.get(String(name).trim().toLowerCase()) : null) ||
        null;
      const key = item && item.id !== null && item.id !== undefined ? String(item.id) : null;
      const view = priceView(
        item,
        key === null ? undefined : latestById[key],
        fetchedAt,
        key === null ? undefined : latestTimestamps[key]
      );
      return {
        id: item ? item.id : null,
        name: item ? item.name : name || null,
        price: view.value,
        kind: view.kind,
        fetched_at: view.fetched_at,
        age_seconds: view.age_seconds
      };
    };

    const inMethodsRows = [];
    const pricedRows = [];
    for (const row of storedRows) {
      if (cookingHarvest.inMethods(row, seedFoods)) {
        inMethodsRows.push({
          page_name: row.page_name,
          raw_name: row.raw_name,
          cooked_name: row.cooked_name,
          wiki_url: pageUrl(row.page_name),
          covered_by: 'Methods (the curated seed methods\' cooking rows)'
        });
        continue;
      }

      const rawPrice = priceFor(row.raw_item_id, row.raw_name);
      const cookedPrice = priceFor(row.cooked_item_id, row.cooked_name);
      const pricesKnown = rawPrice.price !== null && cookedPrice.price !== null;

      const stopBurn = resolveStopBurn(row, facilityValue, gauntletsValue, cookOMaticValue);
      // The burn gate: only the player's own level can answer it, and only
      // then do the figures come off. No level given leaves the figures
      // standing on the fish-profit calculator's own no-burn assumption,
      // labelled in `assumptions`; a stated level at or above the stop-burn
      // level keeps them, and below it — or on a food that never stops
      // burning on this variant — takes them away rather than inventing a
      // burn chance the wiki does not state.
      let burningStopped = null;
      let burningReason = null;
      if (levelParam.value !== undefined) {
        if (stopBurn.never_burns) {
          burningStopped = false;
          burningReason = `this food never stops burning on ${stopBurn.source} (the wiki states no level that stops it)`;
        } else if (!stopBurn.unknown) {
          burningStopped = levelParam.value >= stopBurn.level;
          if (!burningStopped) {
            burningReason = `burning until Cooking ${stopBurn.level} on ${stopBurn.source} (the wiki states no burn chance below it)`;
          }
        }
      }

      const xp = Number.isFinite(row.xp) ? row.xp : null;
      const profitPerAction =
        pricesKnown && burningStopped !== false
          ? cookedPrice.price * multiplier - rawPrice.price
          : null;
      const xpPerAction = burningStopped === false ? null : xp;
      // The per-hour figure: the player's own assumption, defaulted from the
      // wiki's stated ticks when they give none.
      const defaultActionsPerHour = ticksToActionsPerHour(row.ticks);
      const actionsPerHour =
        actionsPerHourParam.value === undefined ? defaultActionsPerHour : actionsPerHourParam.value;
      const profitPerHour =
        profitPerAction === null || actionsPerHour === null ? null : profitPerAction * actionsPerHour;

      // Each profit is as fresh as the stalest price that entered it (the
      // archaeology totals' rule).
      const profitInputs = [rawPrice, cookedPrice];

      const priced = {
        page_name: row.page_name,
        raw: rawPrice,
        cooked: cookedPrice,
        wiki_url: pageUrl(row.page_name),
        level: Number.isFinite(row.level) ? row.level : null,
        xp_per_action:
          xpPerAction === null
            ? null
            : { value: xpPerAction, kind: 'wiki-stated' },
        stop_burning: {
          level: stopBurn.level,
          never_burns: stopBurn.never_burns,
          level_unknown: stopBurn.unknown,
          variant: stopBurn.source,
          facility: facilityValue,
          gauntlets: gauntletsValue,
          cook_o_matic: cookOMaticValue
        },
        value_multiplier: multiplier,
        actions_per_hour:
          actionsPerHour === null
            ? null
            : { value: actionsPerHour, kind: actionsPerHourParam.value === undefined ? 'wiki ticks assumed back-to-back' : 'user-entered' },
        profit_per_action:
          profitPerAction === null
            ? null
            : {
                value: round2(profitPerAction),
                kind: 'live-computed',
                ...totalAgeMeta(profitPerAction, profitInputs)
              },
        profit_per_hour:
          profitPerHour === null
            ? null
            : {
                value: round2(profitPerHour),
                kind: actionsPerHourParam.value === undefined
                  ? 'live-computed (assumed actions per hour from the wiki ticks)'
                  : 'live-computed (assumed actions per hour)',
                ...totalAgeMeta(profitPerHour, profitInputs)
              },
        prices_known: pricesKnown,
        unpriced_reason:
          pricesKnown ? null : rawPrice.price === null && cookedPrice.price === null
            ? 'raw and cooked food prices unknown'
            : rawPrice.price === null
              ? 'raw food price unknown'
              : 'cooked food price unknown',
        burning_stopped: burningStopped,
        burning_reason: burningStopped === false ? burningReason : null
      };
      pricedRows.push(priced);
    }

    // Rank best-first by profit per action (the hourly figure shares the
    // row's own rate, so one order serves both); unpriced and burning rows
    // last, by name.
    pricedRows.sort((a, b) => {
      const av = a.profit_per_action === null ? null : a.profit_per_action.value;
      const bv = b.profit_per_action === null ? null : b.profit_per_action.value;
      if (av === null && bv === null) {
        return compareCodeUnits(String(a.page_name), String(b.page_name));
      }
      if (av === null) return 1;
      if (bv === null) return -1;
      return bv - av || compareCodeUnits(String(a.page_name), String(b.page_name));
    });

    // Each row's verdict reads its own stored level; can_do=1 keeps only
    // what the character can cook, best-first order preserved.
    let decorated = pricedRows;
    if (profileState.profile) {
      decorated = profileVerdicts(decorated, profileState.profile, (row) =>
        skillRequirements('Cooking', row.level)
      );
      if (profileState.canDo) decorated = decorated.filter((row) => row.can_do);
    }

    const anyKnown = decorated.length > 0 && decorated.every((row) => row.prices_known);

    const body = {
      rows: decorated,
      in_methods: inMethodsRows,
      ranked_by: 'profit_per_action',
      count: decorated.length,
      prices_known: anyKnown,
      level: levelParam.value === undefined ? null : levelParam.value,
      facility: facilityValue,
      gauntlets: gauntletsValue,
      cook_o_matic: cookOMaticValue,
      toque: toqueValue,
      actions_per_hour: actionsPerHourParam.value === undefined ? null : actionsPerHourParam.value,
      assumptions: [...COOKING_ASSUMPTIONS],
      not_covered: COOKING_NOT_COVERED,
      wiki: COOKING_WIKI
    };
    // The verdict's own fields (can_do, missing_requirements,
    // uncheckable_requirements) ride at the top level, the methods row's
    // shape; the profile's name answers beside them.
    if (profileState.profile) {
      body.profile = { name: profileState.profile.name };
    }
    res.json(body);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
