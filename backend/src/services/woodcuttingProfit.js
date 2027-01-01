const data = require('../data/woodcutting-calculator.json');

// The Woodcutting money-maker's arithmetic: the wiki's own static chance
// calculator (Calculator:Woodcutting/Chance, backed by Module:Woodcutting
// chance calculator) transcribed in
// backend/src/data/woodcutting-calculator.json, priced live through the
// priceFor callback the route hands in (the same price path as the farming,
// drops and fletching calculators). Pure: no upstream reads, no database, no
// Express.
//
// The calculator prices each tree's logs sold: its success chance (the
// module's own low/high roll interpolation over the hatchet's power), its
// logs per hour at the calculator's own rate (6000 ticks an hour over the
// 4-tick chop delay), and its GP/hr = logs/hr x the log's price — here the
// live catalogue price, never a stored one. One action is one chop attempt;
// the expected profit of an attempt is the success chance times the log's
// sale price, and an unknown price answers null (never 0) with
// prices_known: false, the family's rule.

// The page the route cites for its rows: the wiki calculator page the data
// file transcribes, as routes/calculators.js states it in its wiki block.
const WIKI_PAGE = 'Calculator:Woodcutting/Chance';

const CONSTANTS = data.constants;
const WOODCUTTING_MULT = CONSTANTS.woodcutting_mult;
const DEFAULT_CHOP_RATIO = CONSTANTS.default_chop_ratio;
const DEFAULT_ACTIONS_PER_HOUR = CONSTANTS.default_actions_per_hour;

// The calculator's toggle choices, in the form's own order (the data file's
// boost records carry the multipliers and their note).
const OUTFITS = ['none', 'sentinel', 'natures_sentinel'];
const CRYSTALLISE_CHOICES = ['none', 'crystallise', 'crystallise_and_light_form'];
const HATCHETS = data.hatchets;
const DEFAULT_HATCHET = 'bronze';

// The trees Methods already prices (data.methods_outputs): the calculator's
// rows whose log is one of these are never served, and the transcription
// keeps them (the filter is the app's own complement rule, not an omission).
const METHOD_OUTPUTS = data.methods_outputs;

// The level range the calculator's own form states (1-110).
const LEVEL_MIN = 1;
const LEVEL_MAX = 110;

// --- The recorded formula (Module:SkillUtils + the chance calculator) ------

// Module:SkillUtils simple_scale.
function simpleScale(value, from, to) {
  return Math.floor((value * to) / from);
}

// Module:SkillUtils woodcutting_low_high: the row's low and high rolls from
// the tree's base chance, the hatchet's power and the tree's chop ratio.
function woodcuttingLowHigh(chopChance, toolPower, chopRatio) {
  const scaled = chopChance * 10000;
  const ratio = chopRatio === undefined || chopRatio === null ? DEFAULT_CHOP_RATIO : chopRatio;
  const tierIncrement = Math.floor(scaled / 2);
  const low = scaled + simpleScale(tierIncrement, 100, toolPower - 100);
  const high = simpleScale(low, 10000, ratio);
  return { low, high };
}

// Module:SkillUtils jagex_interpolate: the player level's roll between the
// low and high bounds (not monotonic by the module's own note).
function jagexInterpolate(low, high, level) {
  return Math.floor((low * (99 - level)) / 98) + Math.floor((high * (level - 1)) / 98);
}

// Module:SkillUtils stat_roll at the Woodcutting mult: the success chance.
function statRoll(low, high, level, mult) {
  return (jagexInterpolate(low, high, level) + 1) / (256 * (mult === undefined ? 1 : mult));
}

// The module's multifloor: each multiplier floors its share (the outfit's
// application to the high roll).
function multifloor(x, multipliers) {
  let value = x;
  for (const m of multipliers) {
    value = Math.floor(value * m);
  }
  return value;
}

// The hatchet record for a ?hatchet= choice: an unknown short answers the
// module's own default (the first hatchet, Bronze), exactly as the module
// falls back when the form's value matches nothing.
function hatchetFor(short) {
  const found = HATCHETS.find((hatchet) => hatchet.short === short);
  if (found) return found;
  return HATCHETS.find((hatchet) => hatchet.short === DEFAULT_HATCHET);
}

// The hatchet's power at the player's level: the proficiency bonus joins at
// its own level (the Primal and Bloom and blight hatchets' +20 from 106).
function hatchetPower(hatchet, level) {
  let power = hatchet.power;
  if (hatchet.proficiency && level >= hatchet.proficiency.level) {
    power += hatchet.proficiency.power;
  }
  return power;
}

// The beaver's additive chance bonus, the module's own formula over the raw
// low and high rolls.
function beaverBonus(low, high) {
  return Math.floor(2 * Math.floor((10 * (high - low)) / 98) / 10);
}

function trees() {
  return data.trees;
}

// One tree's answer at one set of inputs: the chance, the logs per hour, the
// XP per attempt and per hour, and the priced figures. priceFor(name) answers
// the log's catalogue price (a number, or null when the catalogue has none).
// options:
//   level: the player's Woodcutting level (the calculator's default 99);
//   hatchet: the chosen hatchet's short (default the module's own, Bronze);
//   outfit: 'none' | 'sentinel' | 'natures_sentinel';
//   beaver: boolean - the familiar's additive formula;
//   crystallise: 'none' | 'crystallise' | 'crystallise_and_light_form';
//   actionsPerHour: the chop-attempt rate (the calculator's own 1500 when
//     absent).
function computeRow(tree, priceFor, options = {}) {
  const level = Number.isFinite(options.level) ? options.level : 99;
  const hatchet = hatchetFor(options.hatchet);
  const outfitChoice = options.outfit === undefined ? 'none' : options.outfit;
  const outfitMultiplier = data.boosts.outfit[outfitChoice];
  const beaver = Boolean(options.beaver);
  const crystalliseChoice = options.crystallise === undefined ? 'none' : options.crystallise;
  const crystalliseMultiplier = data.boosts.crystallise[crystalliseChoice];
  const actionsPerHour =
    Number.isFinite(options.actionsPerHour) && options.actionsPerHour > 0
      ? options.actionsPerHour
      : DEFAULT_ACTIONS_PER_HOUR;

  // The hatchet's power at this level (the proficiency bonus included).
  const power = hatchetPower(hatchet, level);
  const { low, high } = woodcuttingLowHigh(tree.chance, power, tree.ratio);

  // The outfit multiplies the high roll (floored); the beaver's additive
  // bonus is computed from the raw rolls and added to both.
  let newHigh = outfitMultiplier !== undefined && outfitMultiplier !== 1
    ? multifloor(high, [outfitMultiplier])
    : high;
  let newLow = low;
  if (beaver) {
    const fambuff = beaverBonus(low, high);
    newHigh += fambuff;
    newLow += fambuff;
  }

  // The success chance, capped at 100% like the module's own math.min.
  const chance = Math.min(statRoll(newLow, newHigh, level, WOODCUTTING_MULT), 1);

  // The XP per cut log: the Big Game Hunter trees' own rule gives the
  // player's level; the crystallise choice multiplies the trees it reaches
  // (the module's own order, though no BGH tree is crystallisable).
  let xp = tree.is_bgh_tree ? level : tree.xp;
  const crystallised = Boolean(tree.can_crystallise) && crystalliseChoice !== 'none';
  if (tree.can_crystallise) {
    xp = xp * crystalliseMultiplier;
  }

  const logPrice = typeof priceFor === 'function' ? priceFor(tree.logs) : null;
  const knownPrice = logPrice !== null && logPrice !== undefined && Number.isFinite(logPrice) && logPrice > 0
    ? logPrice
    : null;

  // The calculator's own columns: logs per hour, XP per hour, GP per hour.
  const logsPerHour = actionsPerHour * chance;
  const xpPerHour = logsPerHour * xp;
  const profitPerHour = knownPrice === null ? null : logsPerHour * knownPrice;
  // One action is one chop attempt: the chance-weighted figures.
  const profitPerAction = knownPrice === null ? null : chance * knownPrice;
  const xpPerAction = chance * xp;

  return {
    tree: tree.name,
    label: tree.name,
    level: tree.level,
    output_name: tree.logs,
    output_price: knownPrice,
    chance,
    logs_per_hour: logsPerHour,
    xp_per_hour: xpPerHour,
    profit_per_action: profitPerAction,
    profit_per_hour: profitPerHour,
    xp_per_action: xpPerAction,
    base_xp: tree.is_bgh_tree ? level : tree.xp,
    crystallised,
    crystallisable: Boolean(tree.can_crystallise),
    actions_per_hour: actionsPerHour,
    prices_known: knownPrice !== null,
    unpriced_reason: knownPrice === null ? 'output price unknown' : null
  };
}

// The served rows: every transcribed tree that yields a logs item the player
// can chop at the level input, minus the rows Methods already prices, priced
// at priceFor and ranked best-first by profit per hour with unpriced last.
function computeRows(priceFor, options = {}) {
  const level = Number.isFinite(options.level) ? options.level : 99;
  const served = [];
  for (const tree of data.trees) {
    if (!tree.logs || METHOD_OUTPUTS.includes(tree.logs)) continue;
    if (level < tree.level) continue;
    served.push(computeRow(tree, priceFor, options));
  }

  // Rank best-first by profit per hour (the money-maker lists' convention,
  // descending); unpriced last.
  served.sort((a, b) => {
    if (a.prices_known !== b.prices_known) return a.prices_known ? -1 : 1;
    if (!a.prices_known) return 0;
    return b.profit_per_hour - a.profit_per_hour;
  });

  return served;
}

// Every served row for the structural checks
// (test/calculatorsNoMethodDuplicates.test.js): the item the row makes, the
// one skill it trains and the calculator page the route cites for it. The
// Methods rows stay out here too, so the loader's own output is the served
// list's shape.
function listRows() {
  const rows = [];
  for (const tree of data.trees) {
    if (!tree.logs || METHOD_OUTPUTS.includes(tree.logs)) continue;
    rows.push({
      calculator: 'woodcutting',
      label: tree.name,
      wiki_page: WIKI_PAGE,
      skill: 'Woodcutting',
      outputs: [{ name: tree.logs }]
    });
  }
  return rows;
}

const ASSUMPTIONS = [
  'One action is one chop attempt at the tree: its expected profit is the row\'s success chance times the log\'s sale price, and its expected XP is the chance times the wiki-stated XP per cut log.',
  "actions_per_hour is the chop-attempt rate. The calculator's own rate (6000 ticks an hour over the 4-tick chop delay) serves as the default; ?actions_per_hour= replaces it with the player's own assumption, not a measured rate.",
  'The row\'s XP per action states the wiki-stated XP per cut log beside the chance-weighted figure; the Big Game Hunter trees\' own rule gives the player\'s level as their XP.',
  'The Grand Exchange sale tax is not subtracted.'
];

const NOT_COVERED = [
  'The sawmill step (logs to planks) is not covered: the wiki\'s own calculator for it (Calculator:Woodcutting/Special logs, its sale price, sawmill saving and GE benefit columns) no longer exists - the wiki answered missingtitle when this route\'s sources were recorded on 2027-01-01 - so there is no recorded calculator to transcribe. The log-consuming steps another route already prices, the Fletching money-maker\'s log-to-bow and log-to-stock rows, stay that route\'s and are never repeated here.',
  'The calculator\'s XP-only trees (Ivy, the Crystal tree and the Overgrown idol produce no logs item) cannot be a money-maker row; they are priced by nothing here.',
  "The Magic tree's row is Methods' own money-maker (the chopping-magic-logs seed) and is never served; the transcription keeps it so the wiki table stays mirrored.",
  'Boosts the calculator\'s form offers beyond this route\'s toggles are not modelled: the Honed perk ranks (and their level-20 hatchet step), the skillchompa tiers, the Ring of Whispers, the Overgrown idol chance boost, the Menaphos Imperial district reputation (the Acadia tree\'s own boost), Sana\'s fyrtorch, the Perfect juju woodcutting potion and the Torstol and Cadantine incense sticks\' potencies.',
  'The calculator\'s own exclusions stand: felling trees, moving and banking time, Signs of the Porter, Divine charge, and any passive effect that is not a chance boost (the page\'s own list).',
  'Crystallise changes the XP only, exactly as the recorded module computes it: the GP per hour column is unchanged, though in game a crystallised tree yields no logs at all - the calculator\'s own behaviour is transcribed, and the in-game XP-only mode is not modelled.',
  'A price the catalogue cannot know answers null figures for the row (never 0); the trees the wiki\'s own price module left at 0 at the record instant are such rows until the catalogue prices them.'
];

const OUTFIT_ASSUMPTION =
  "outfit=sentinel|natures_sentinel applies the calculator's own outfit multiplier: the Nature's sentinel outfit's pieces multiply the success chance's high roll by 1.05 (sentinel) or 1.07 (nature's sentinel), floored the way the module applies it.";

const BEAVER_ASSUMPTION =
  "beaver=true applies the calculator's own beaver formula: the familiar's additive bonus floor(2 x floor(10 x (high - low) / 98) / 10) is added to the row's low and high rolls before the success chance.";

const CRYSTALLISE_ASSUMPTION =
  "crystallise=crystallise|crystallise_and_light_form applies the calculator's own XP multiplier (1.2, or 1.4 with Light Form) to the trees it can be cast on; the recorded module changes XP only, and the spell's own rune cost is not priced.";

module.exports = {
  data,
  WIKI_PAGE,
  CONSTANTS,
  WOODCUTTING_MULT,
  DEFAULT_ACTIONS_PER_HOUR,
  OUTFITS,
  CRYSTALLISE_CHOICES,
  HATCHETS,
  DEFAULT_HATCHET,
  METHOD_OUTPUTS,
  LEVEL_MIN,
  LEVEL_MAX,
  trees,
  hatchetFor,
  hatchetPower,
  woodcuttingLowHigh,
  jagexInterpolate,
  statRoll,
  simpleScale,
  multifloor,
  beaverBonus,
  computeRow,
  computeRows,
  listRows,
  ASSUMPTIONS,
  NOT_COVERED,
  OUTFIT_ASSUMPTION,
  BEAVER_ASSUMPTION,
  CRYSTALLISE_ASSUMPTION
};
