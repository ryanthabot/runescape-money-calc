const data = require('../data/fishing-calculator.json');

// The Fishing money-maker's arithmetic: the wiki's own catch-chance
// calculator (Calculator:Fishing/Chance, backed by Module:Fishing chance
// calculator and its data page) transcribed in
// backend/src/data/fishing-calculator.json, priced live through the priceFor
// callback the route hands in (the same price path as the drops and farming
// calculators). Pure: no upstream reads, no database, no Express.
//
// One row per fishing spot: the calculator's Spot rows. Each fish at a spot
// has a chance per catch attempt — the module's interpolation of the fish's
// low and high chance at the player's level, its per-tool and boost
// multipliers, and the rolling share the spot's earlier fish leave it — and
// the spot's Overall GP/hr is the expected raw-fish sale per hour at the
// spot's back-to-back attempt rate. The figures are never stored: profit is
// computed live on each request from current catalogue prices, and an unknown
// price answers null (never 0 — the wiki's own GP/hr cell prices a fish its
// price module lacks as 0, and this transcription refuses that fold) with
// prices_known: false, the farming calculator's rule.

// The calculator page the transcription cites, as routes/calculators.js
// states it in its wiki block.
const WIKI_PAGE = 'Calculator:Fishing/Chance';

// The chance formula's constants (data.formula).
const CHANCE_DENOMINATOR = data.formula.chance_denominator;
const DEFAULT_DELAY_TICKS = data.formula.default_delay_ticks;
const TICK_SECONDS = 0.6;

// The calculator form's own range for the level input (1-104) and its
// default (99).
const LEVEL_MIN = 1;
const LEVEL_MAX = 104;
const LEVEL_DEFAULT = 99;

const HONED_MAX = 6;
const MAX_ACTIONS_PER_HOUR = 1000000;

// The bait each spot's fish consume per caught fish, where the wiki states
// one (data.bait).
const BAIT_BY_SPOT = (data.bait && data.bait.by_spot) || {};
const BAIT_QUANTITY_PER_CATCH = (data.bait && data.bait.quantity_per_catch) || 1;

const MULTIPLIERS = data.multipliers || {};

// The rod-family tools the calculator's rod select reaches: one select for
// all three rods (the module's own condition). The oily fishing rod and the
// karambwan vessel belong to no tool group, so no tool multiplier ever
// reaches them.
const ROD_TOOLS = ['Fishing rod', 'Fly fishing rod', 'Barbarian rod'];
const HARPOON_TOOLS = ['Harpoon'];
const CAGE_TOOLS = ['Crayfish cage', 'Lobster pot'];
const NET_TOOLS = ['Small fishing net', 'Big fishing net'];

// Tool variant -> the spot's tool group, and each group's option slugs.
const TOOL_GROUPS = [
  { tools: ROD_TOOLS, options: MULTIPLIERS.high_chance.rod, param: 'rod' },
  { tools: HARPOON_TOOLS, options: MULTIPLIERS.high_chance.harpoon, param: 'harpoon' },
  { tools: CAGE_TOOLS, options: MULTIPLIERS.high_chance.cage, param: 'cage' },
  { tools: NET_TOOLS, options: MULTIPLIERS.high_chance.net, param: 'net' }
];

function spots() {
  return data.spots.map((spot) => spot.spot);
}

function getSpot(label) {
  if (!label) return null;
  return data.spots.find((spot) => spot.spot === label) || null;
}

// The bait a spot's fish consume per caught fish (the wiki-stated kind), or
// null where the wiki states none.
function baitFor(spot) {
  const name = BAIT_BY_SPOT[spot.spot];
  return name
    ? { name, quantity_per_catch: BAIT_QUANTITY_PER_CATCH }
    : null;
}

// The item names the served rows price: every fish of every served spot,
// plus the spots' bait — the set the route's one /latest call covers.
function pricedNames(options = {}) {
  const wanted = new Set();
  for (const spot of data.spots) {
    for (const fish of spot.fish) {
      if (fish.is_gws_toggle && !options.gws) continue;
      wanted.add(fish.item);
    }
    const bait = baitFor(spot);
    if (bait) wanted.add(bait.name);
  }
  return [...wanted];
}

// The module's jagexInterpolation: the low chance at level 1, the high
// chance at level 99, interpolated (and extrapolated) between.
function chanceRaw(high, low, level) {
  return Math.floor(((99 - level) * low + (level - 1) * high) / 98);
}

// The module's multifloor: floor after each multiplier, in list order.
function applyMultipliers(value, multipliers) {
  let x = value;
  for (const m of multipliers) {
    x = Math.floor(x * m);
  }
  return x;
}

// The high-chance and both-chance multiplier lists the form's inputs build,
// in the module's own order: skillchompa, outfit, familiar (high only);
// juju and the Deep Sea Fishing buff (high only); Honed (both, the only
// low-chance multiplier). An unset or 'standard'/'none' input adds nothing —
// the module's lookup miss, table.insert(list, nil), is a no-op there.
function buildMultipliers(options) {
  const hi = [];
  const lo = [];
  const high = MULTIPLIERS.high_chance || {};
  const boosts = MULTIPLIERS.catch_chance && MULTIPLIERS.catch_chance.familiar;

  if (options.skillchompa && high.skillchompa && high.skillchompa[options.skillchompa] != null) {
    hi.push(high.skillchompa[options.skillchompa]);
  }
  if (options.outfit && high.outfit && high.outfit[options.outfit] != null) {
    hi.push(high.outfit[options.outfit]);
  }
  if (options.familiar && boosts && boosts[options.familiar] != null) {
    hi.push(boosts[options.familiar]);
  }
  if (options.juju && high.juju != null) {
    hi.push(high.juju);
  }
  if (options.deepSeaBuff && high.deep_sea_buff != null) {
    hi.push(high.deep_sea_buff);
  }
  const honedRank = Number.isFinite(options.honed) ? options.honed : 0;
  if (honedRank > 0) {
    const both = MULTIPLIERS.high_and_low_chance || {};
    const perRank = Number.isFinite(both.honed_per_rank) ? both.honed_per_rank : 0.02;
    const rank = options.itemLevel20 && both.item_level_20_factor
      ? honedRank * both.item_level_20_factor
      : honedRank;
    const honed = 1 + perRank * rank;
    hi.push(honed);
    lo.push(honed);
  }
  return { hi, lo };
}

// The virtual levels the Ring of Whispers and the familiar add to the
// interpolation's level input.
function virtualLevels(options) {
  const virtual = MULTIPLIERS.virtual_levels || {};
  let levels = 0;
  if (options.ring && virtual.ring_of_whispers != null) {
    levels += virtual.ring_of_whispers;
  }
  if (options.familiar && virtual.familiar && virtual.familiar[options.familiar] != null) {
    levels += virtual.familiar[options.familiar];
  }
  return levels;
}

// The conditional high-chance multipliers one spot's fish take, in the
// module's order: the Menaphos reputation for the spots the data flags, then
// the tool group's multiplier for the chosen tool variant.
function conditionalFor(spot, options) {
  const cond = [];
  const high = MULTIPLIERS.high_chance || {};
  if (options.menaphos && high.menaphos != null && spot.fish.some((fish) => fish.is_menaphos)) {
    cond.push(high.menaphos);
  }
  if (spot.tool) {
    for (const group of TOOL_GROUPS) {
      if (!group.tools.includes(spot.tool)) continue;
      const slug = options[group.param];
      if (slug && group.options && group.options[slug] != null) {
        cond.push(group.options[slug]);
      }
      break;
    }
  }
  return cond;
}

// The spot's back-to-back attempt rate: the module's 3600/((delay or 4)*0.6)
// at the spot's first fish's delay, the delay the Nothing remainder shares.
function spotAttemptsPerHour(spot) {
  const delay = (spot.fish[0] && spot.fish[0].delay) || DEFAULT_DELAY_TICKS;
  return 3600 / (delay * TICK_SECONDS);
}

// A catalogue price is a price only when it is a finite positive number —
// the live feed's own rule (services/livePrices.js parseFeedPrice): 0 is the
// catalogue's "no price" encoding, never a free item.
function knownPrice(value) {
  return Number.isFinite(value) && value > 0 ? value : null;
}

// One spot's rows priced at the prices priceFor(name) answers (a number, or
// null when the catalogue has none). options:
//   level: 1-104 (the calculator form's own range; default 99)
//   rod / harpoon / cage / net: the tool-variant selects
//   skillchompa / outfit / familiar: the companion selects
//   honed: 0-6, itemLevel20: boolean — the Honed perk's both-chance boost
//   ring / juju / deepSeaBuff / menaphos / gws: the boolean toggles
//   actionsPerHour: the player's own attempt rate (the default is the
//     spot's back-to-back rate from its stated delay ticks)
function computeSpot(label, priceFor, options = {}) {
  const spot = getSpot(label);
  if (!spot) return null;
  const lookup = typeof priceFor === 'function' ? priceFor : () => null;
  const level = Number.isFinite(options.level) ? options.level : LEVEL_DEFAULT;

  const { hi, lo } = buildMultipliers(options);
  const virtual = virtualLevels(options);
  const cond = conditionalFor(spot, options);
  const attemptsDefault = spotAttemptsPerHour(spot);
  const overridden = Number.isFinite(options.actionsPerHour) && options.actionsPerHour > 0;
  const attempts = overridden ? options.actionsPerHour : attemptsDefault;

  const fish = [];
  let rolling = 0;
  let xpPerAttempt = 0;
  let revenuePerAttempt = 0;
  let baitCostPerAttempt = 0;
  let pricesKnown = true;
  let unknownNames = [];

  const bait = baitFor(spot);
  const baitPrice = bait ? knownPrice(lookup(bait.name)) : null;
  if (bait && baitPrice === null) {
    pricesKnown = false;
    unknownNames.push(bait.name);
  }

  for (const row of spot.fish) {
    if (row.is_gws_toggle && !options.gws) continue;

    // The module's chance chain: the boosts floor the high chance (and Honed
    // the low), the spot's conditional multipliers apply after them, and the
    // fish's share of the attempt is what the spot's earlier fish leave it.
    const high = applyMultipliers(applyMultipliers(row.high, hi), cond);
    const low = applyMultipliers(row.low, lo);
    const raw = chanceRaw(high, low, level + virtual);
    const clamped = Math.max(Math.min(raw / CHANCE_DENOMINATOR, 1), 0);
    const share = (1 - rolling) * clamped;
    rolling = rolling + share;

    const fph = overridden ? attempts * share : (3600 / ((row.delay || DEFAULT_DELAY_TICKS) * TICK_SECONDS)) * share;
    const price = knownPrice(lookup(row.item));
    if (price === null) {
      pricesKnown = false;
      unknownNames.push(row.item);
    } else {
      revenuePerAttempt += share * price;
    }
    if (bait && baitPrice !== null) {
      baitCostPerAttempt += share * baitPrice * (bait.quantity_per_catch || 1);
    }
    xpPerAttempt += share * row.xp;

    fish.push({
      text: row.text,
      item_name: row.item,
      level: row.level,
      xp: row.xp,
      share,
      fph,
      price,
      revenue_per_hour: price === null ? null : fph * price
    });
  }

  // The Nothing remainder: the attempt share no fish claims, at the spot's
  // own delay. It catches nothing, so it never enters the totals.
  const nothingShare = 1 - rolling;
  const nothing =
    nothingShare > 0
      ? {
          share: nothingShare,
          fph: overridden ? attempts * nothingShare : attemptsDefault * nothingShare
        }
      : null;

  const unpricedReason = (() => {
    const fishUnknown = unknownNames.filter((name) => !bait || name !== bait.name);
    const baitMissing = bait !== null && baitPrice === null;
    if (baitMissing && fishUnknown.length > 0) return 'fish and bait prices unknown';
    if (baitMissing) return 'bait price unknown';
    if (fishUnknown.length === 1) return 'fish price unknown';
    if (fishUnknown.length > 1) return 'fish prices unknown';
    return null;
  })();

  // The wiki rate's own figures: the module's Overall XP/hr and GP/hr
  // columns. The GP/hr is gross of bait (the calculator's own exclusion);
  // the route's profit subtracts the bait the wiki states.
  const xpPerHour = overridden ? attempts * xpPerAttempt : fish.reduce((sum, f) => sum + f.fph * f.xp, 0);
  const revenuePerHour = !pricesKnown
    ? null
    : overridden
      ? attempts * revenuePerAttempt
      : fish.reduce((sum, f) => sum + f.fph * f.price, 0);
  const baitCostPerHour =
    bait === null
      ? null
      : !pricesKnown
        ? null
        : overridden
          ? attempts * baitCostPerAttempt
          : fish.reduce((sum, f) => sum + f.fph * (baitPrice * (bait.quantity_per_catch || 1)), 0);
  const profitPerHour = revenuePerHour === null ? null : revenuePerHour - (baitCostPerHour || 0);
  const profitPerAttempt =
    profitPerHour === null || attempts === 0 ? null : profitPerHour / attempts;

  return {
    spot: spot.spot,
    tool: spot.tool,
    level: fish.length > 0 ? fish.reduce((min, f) => (f.level < min ? f.level : min), fish[0].level) : null,
    fish,
    nothing,
    bait:
      bait === null
        ? null
        : {
            name: bait.name,
            quantity_per_catch: bait.quantity_per_catch,
            price: baitPrice,
            cost_per_hour: baitCostPerHour
          },
    attempts_per_hour_default: attemptsDefault,
    attempts_per_hour: attempts,
    actions_overridden: overridden,
    xp_per_attempt: xpPerAttempt,
    xp_per_hour: xpPerHour,
    revenue_per_hour: revenuePerHour,
    profit_per_hour: profitPerHour,
    profit_per_attempt: profitPerAttempt,
    prices_known: pricesKnown,
    unpriced_reason: unpricedReason
  };
}

// Every served spot, ranked priced-best-first by profit per hour; unpriced
// spots keep the calculator's own order after them.
function computeRows(priceFor, options = {}) {
  const rows = [];
  for (const label of spots()) {
    const computed = computeSpot(label, priceFor, options);
    if (computed) rows.push(computed);
  }
  rows.sort((a, b) => {
    if (a.prices_known !== b.prices_known) return a.prices_known ? -1 : 1;
    if (!a.prices_known) return 0;
    return (b.profit_per_hour || 0) - (a.profit_per_hour || 0);
  });
  return { rows };
}

// Every transcribed spot for the structural checks
// (test/calculatorsNoMethodDuplicates.test.js): the items the spot's fish
// are, the one skill it trains and the calculator page the route cites for
// it. The gws-gated fish is part of its spot either way — the toggle hides
// it from a serving, not from the check.
function listRows() {
  return data.spots.map((spot) => ({
    calculator: 'fishing',
    label: spot.spot,
    wiki_page: WIKI_PAGE,
    skill: 'Fishing',
    outputs: spot.fish.map((fish) => ({ name: fish.item }))
  }));
}

const ASSUMPTIONS = [
  "Every figure is for one fishing spot: the chance calculator's Spot rows. Each fish's chance per attempt is the calculator's own arithmetic — the interpolation of its stated low and high chance at the chosen level, the boost and tool multipliers, and the rolling share the spot's earlier fish leave it.",
  "An action is one catch attempt: the spot's back-to-back cycle of its stated delay ticks (one 0.6 s game tick each, so a 4-tick spot is 1,500 attempts an hour). The Nothing remainder is the attempt share no fish claims.",
  'Actions per hour defaults to that back-to-back wiki rate per spot and is the player\'s own assumption to change (?actions_per_hour=).',
  "The fish are sold raw on the Grand Exchange — the calculator's Overall GP/hr column is that expected sale, gross of bait. Profit subtracts the bait the wiki states for the spot (one bait item per caught fish), where the calculator itself excludes bait.",
  "XP per action is the fish's stated Fishing XP weighted by its chance at the spot.",
  "A price the catalogue cannot know answers null figures for the spot (never 0); the wiki's own GP/hr cell prices a fish its price module lacks as 0, and this route refuses that fold instead.",
  'The Grand Exchange sale tax is not subtracted.'
];

const NOT_COVERED = [
  "The calculator's own exclusions stand: spot moving time, banking time, signs of the porter, divine charge, and any other passive effects that are not chance boosts.",
  'XP increases are not modelled — the calculator states they are not supported: the Fishing outfit\'s up-to-5% bonus XP, urns, avatars and bonus XP change the XP figures only, and the served XP is the fish\'s stated XP weighted by chance.',
  'Bait is subtracted only where the wiki states a bait for the spot: the bait/lure spot names the calculator\'s data carries (Net/bait: bait, Lure/bait: bait, Lure/bait: lure, Menaphos bait), the barbarian rod\'s feathers and karambwan\'s karambwanji the Fishing page states. Rod spots whose bait the page does not state (minnows, cavefish, rocktail, The Arc\'s rod spots, the jellyfish, the Deep Sea Fishing spots, the crystal urchins, the lava eel\'s oily rod) are priced bait-free.',
  'Tool variants the calculator\'s multiplier tables do not list (sacred clay and barb-tail harpoons, the cast nets, the small fishing rod-o-matic\'s charge states) are priced at the standard tool\'s rate.',
  'A tackle box is a Fish Flingers reward item and "spirit flakes" name no item or calculator field at all: the wiki states no effect for either, so neither is modelled.',
  "Prifddinas Waterfall Fishing's activity rewards (the urchin shop, harmony dust, the hermit crab) are not priced; its crystal urchins are the calculator's own rows and are priced as a raw sale.",
  'Only the raw fish\'s sale is priced: the fish → cooked pairs belong to cooking\'s money-maker (which prices raw → cooked at the wiki\'s burn levels) and are never duplicated here.',
  "Methods' wiki-harvested fishing guides price the same raw fish from their own stated hourly rates; this route prices the chance calculator's spots, and the structural no-duplicate check keeps the two apart.",
  'The karambwanji consumed as karambwan bait are themselves unpriced on the wiki (its price module holds no price); a karambwan spot prices only with a bait the catalogue can price.'
];

module.exports = {
  data,
  spots,
  getSpot,
  baitFor,
  pricedNames,
  chanceRaw,
  applyMultipliers,
  buildMultipliers,
  virtualLevels,
  conditionalFor,
  spotAttemptsPerHour,
  computeSpot,
  computeRows,
  listRows,
  ASSUMPTIONS,
  NOT_COVERED,
  WIKI_PAGE,
  LEVEL_MIN,
  LEVEL_MAX,
  LEVEL_DEFAULT,
  HONED_MAX,
  MAX_ACTIONS_PER_HOUR
};
