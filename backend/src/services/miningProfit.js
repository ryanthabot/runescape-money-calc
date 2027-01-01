const data = require('../data/mining-calculator.json');

// The Mining money-maker's arithmetic: the wiki's own mining rate calculator
// (Calculator:Mining/Rate over Calculator:Mining/Rate/template,
// Module:Mining Rate Calculator Module and its Module:MS Data) transcribed as
// a pure module, the runecrafting precedent (services/runecraftingProfit.js
// over data/runecrafting-calculator.json).
//
// The wiki-stated rows live in data/mining-calculator.json: one row per rock
// the calculator documents - the ore it yields (its name_GrandExchange
// entry), the Mining level the rock states, its HP, XP multiplier, hardness,
// ores per rock, stone spirit, Varrock armour tiers and the double-ore,
// geode and crit chance level thresholds. Rocks whose data yields several
// items (the gem rocks, the sandstone and granite deposits) or no catalogue
// item at all stay in the transcription and are named in NOT_COVERED; the
// served list carries the single-output rocks only.
//
// The per-rock figures are the calculator's own arithmetic at the route's
// inputs, applied per rock mined (one action = one rock):
// - average damage = mining level + floor(99/10) + the pickaxe-vs-hardness
//   penalty (never above 0) + the crit table's contribution + the pickaxe's
//   average damage (the module's damage_base + pick.avg, the form's default
//   Strength 99 and no boosts);
// - XP per swing = floor(10 x damage x the rock's XP multiplier x 0.4)/10;
// - swings per rock = the rock's HP / the average damage (at least one);
// - XP per rock = XP per swing x swings per rock - the calculator's own
//   damage-based XP, reproduced exactly;
// - expected ore per rock = the rock's ores-per-rock + the double-ore chance
//   (the level thresholds plus the Varrock armour potency when the armour
//   applies), doubled by the stone-spirit rule when the toggle is on.
//
// Live prices ride the drops calculator's price path through the priceForName
// callback the route hands in (/latest first, then the catalogue, then the
// item's value, then an honest unknown - never a 0). The figures are never
// stored: profit is computed live on each request, and an unknown price
// answers null (never 0) with prices_known: false, the family's rule.
//
// The boosts are the effects the recorded pages state quantities for, applied
// where they change the per-rock figures:
// - stone_spirits: the module's own rule - "Stone spirits double the ore
//   yield - each ore mined gives 2 ores instead of 1" - with the rock's
//   spirit consumed at its spirits-per-rock count and priced as the input;
// - varrock_armour: Module:MS Data's potencies (4%/3%/2%/1% double-ore
//   chance at tiers 1-4) on the core rocks the data marks at that tier;
// - pickaxe: the ?pickaxe= tier enters the damage arithmetic (its hardness
//   penetration and average damage set the XP per swing) and its stated
//   level must be met; a pickaxe above the level is refused (422) where the
//   wiki's calculator silently substitutes the best usable one.
//
// What this does NOT cover lives in NOT_COVERED below: the calculator's
// rate-side machinery (the five mining methods and their stamina fractions,
// rockertunities, the strength and potion terms, the familiars' damage, the
// outfits' crit and XP bonuses - the rate is the player's own
// actions_per_hour assumption and XP boosts change no gp figure here), the
// geodes' average reward value and the urn costs the calculator's GP/hour
// column folds in, the Invention perks and cape and luck items that add to
// the same double-ore chance the armour toggle serves, and Methods' own
// Mining outputs.

// The calculator page the route cites for its rows, as routes/calculators.js
// states it in its wiki block and listRows() names.
const WIKI_PAGE = 'Calculator:Mining/Rate';

const CONSTANTS = data.constants;
const PICKS = data.picks || {};
const VARROCK_TIERS = data.varrock_armour ? data.varrock_armour.tiers : {};
const STONE_SPIRIT_MULTIPLIER = CONSTANTS.stone_spirit_multiplier;

// The output items Methods already shows as Mining money-makers (the built-in
// seed's Mining coal, backend/src/data/seed-methods.json). The rows stay in
// the transcription (it mirrors the calculator's data); the served list drops
// them, and NOT_COVERED names them.
const METHOD_OUTPUTS = data.methods_outputs || [];

const NOT_COVERED = [
  'The calculator\'s rate machinery is not transcribed: the five mining methods and their stamina fractions, rockertunities and their multiplier, the strength and potion terms and every boost that works through the damage and rate arithmetic (the familiars\' damage, the outfits\' critical and rockertunity bonuses, the dwarven ramhammer) change how fast rocks fall, not what a mined rock nets. The rate is the player\'s own ?actions_per_hour= assumption; no per-hour figure is stated without it.',
  'The mining outfits are not modelled: the Magic golem outfit\'s stated +5% critical hit chance and +1 rockertunity multiplier, the Starfury outfit\'s stated +5% critical hit chance on Seren stones and the golden mining suit\'s stated +1% XP per piece (up to +6% at five pieces) are rate- and XP-side effects. XP boosts change no gp figure here (the artisan\'s-outfit rule the crafting and runecrafting routes state).',
  'The golem familiars are not modelled: the obsidian golem\'s stated +7 mining damage, the lava titan\'s +10 and the gargoyle\'s +12 enter the calculator\'s damage arithmetic - everywhere they change how fast rocks fall, and on a rock destroyed in a single swing they change the damage-based XP the calculator prices for it. The route prices the calculator\'s own no-familiar damage default.',
  "The calculator's GP per hour column folds in the geodes' average reward value and the urn costs (the page's own note: \"The profit columns include geodes and urn costs - this has a significant impact for some high level ores\"). The route serves each core rock's geode chance as information and prices neither: a geode's value is a weighted average over its reward table, not one catalogue item, and urns are an XP-side item.",
  'The boosts that add to the same double-ore chance the Varrock armour toggle serves are not modelled: the honed (2% per rank up to 12% at Honed 6) and fortune (0.5% per rank up to 1.5% at Fortune 3) Invention perks, the Mining skillcape\'s core-rock bonus, the perfect juju mining potion\'s spirit savings, the Waterfiend familiars\' stated 5% duplicate-ore chance, the Trah-augmented hour\'s +20% on its rocks and the star sprite\'s first-15-minutes bonus. Their quantities are the wiki pages\' own; this route serves the armour\'s stated effect only.',
  'The luck and pocket items (the ring of whispers\' +3 damage, the rock-crushing and gem-finding scrimshaws, the Collector\'s insignia, the luck potions), the skillchompas, Crystallise and Light Form, porters, urns and the Double XP / reward-boost / clan-avatar XP multipliers are not modelled: they price rate, XP or geode-side effects, not the per-rock figures.',
  'Ore → bar is not a mining figure: the calculator prices mining the ore (its Ore Value column is the ore\'s sale value), and each rock\'s data names the bars the ore enters - carried on every row as information. Smelting an ore into its bar is priced by the Smithing calculator\'s from-scratch view, which already covers the metals it transcribes; this route does not re-price those conversions.',
  'The rocks whose data yields several items at its own weights are not served - the four gem rocks, the sandstone and granite deposits and the mineral deposit (the calculator prices them through a computed weighted value, not one catalogue item) - and neither are the rocks with no Grand Exchange item at all: the Shooting Star\'s stardust, Seren stones, the Lava Flow Mine\'s crust and geyser, Daeyalt ore, Blurite ore, \'Perfect\' gold ore, Rubium, Solid crystal, the living rock remains and the salty and Alaea crablets. Their rows stay in the transcription.',
  `Rocks whose output Methods already shows as a Mining money-maker are dropped from the list (${METHOD_OUTPUTS.join(
    ', '
  )} - the Mining coal seed's Coal, at the coal rock and the concentrated coal deposit); their rows stay in the transcription.`,
  'Every documented rock is served with the calculator\'s own arithmetic, including the rocks above the mining level (the calculator itself renders only the rocks minable at the level); each row states its rock\'s own level requirement.',
  'The strength and potion terms are held at the calculator form\'s defaults (Strength 99, no potion, the daemonheim-and-arc rocks\' data as recorded). The route takes no strength input.',
  'A price the catalogue cannot know answers null figures for the row (never 0).',
  'The Grand Exchange sale tax is not subtracted.'
];

const ASSUMPTIONS = [
  'One action is one rock mined: the row\'s expected output is the rock\'s own ores-per-rock plus the double-ore chance the level thresholds and the Varrock armour state, doubled by the stone-spirit rule when the toggle is on and the rock has a spirit.',
  'The XP per action is the calculator\'s own damage-based arithmetic at the route\'s inputs - the mining level and the pickaxe (its hardness penetration and average damage), at the form\'s default Strength 99 and no potions: floor(10 × average damage × the rock\'s XP multiplier × 0.4)/10 per swing, × the swings the rock\'s HP takes at that damage. The figures are computed per request and never stored.',
  'Prices are the catalogue\'s live figures (/latest first, then the daily guide price, then the item\'s store value), read per request and never stored.',
  'Profit per hour multiplies profit per rock by the ?actions_per_hour assumption; no per-hour figure is stated without it (it is the player\'s own rate, not the calculator\'s rendered rate).',
  'A pickaxe whose tier is above the mining level is refused (the wiki\'s calculator silently uses the best usable pickaxe instead).',
  'The Grand Exchange sale tax is not subtracted.'
];

const SPIRITS_ASSUMPTION =
  'stone_spirits=true applies the module\'s own stone-spirit rule - "Stone spirits double the ore yield - each ore mined gives 2 ores instead of 1" - and prices the rock\'s spirit as the row\'s input at its spirits-per-rock count (1 per rock on the standard rocks, 5 on the concentrated deposits).';

const VARROCK_ASSUMPTION =
  'varrock_armour=1|2|3|4 applies the calculator\'s own Varrock armour rule: the selected tier gates the rock (a core rock whose data marks a 1 at that tier), and the double-ore chance added is the rock\'s own weakest-working-tier potency - 4%, 3%, 2% or 1% (Module:MS Data\'s p.varrock table, at the calculator\'s default full diary completion).';

// A catalogue price is a price only when it is a finite positive number - the
// live feed's own rule (services/livePrices.js parseFeedPrice): 0 is the
// catalogue's "no price" encoding, never a free item. Shaped like
// services/smithingProfit.js knownPrice.
function knownPrice(value) {
  return Number.isFinite(value) && value > 0 ? value : null;
}

function pickaxes() {
  return Object.keys(PICKS);
}

function getPickaxe(name) {
  if (!name || !PICKS[name]) return null;
  return PICKS[name];
}

// The module's own substitution rule: a pickaxe whose tier is above the
// level is replaced by the best usable one - highest stated level, then
// highest maximum damage, first in the data's order winning ties.
function bestUsablePickaxe(level) {
  let best = null;
  for (const name of Object.keys(PICKS)) {
    const pick = PICKS[name];
    if (pick.level > level) continue;
    if (!best || pick.level > best.level || (pick.level === best.level && pick.max > best.max)) {
      best = pick;
    }
  }
  return best;
}

function pickaxeName(pick) {
  for (const name of Object.keys(PICKS)) {
    if (PICKS[name] === pick) return name;
  }
  return null;
}

function varrockChoices() {
  return ['none', ...Object.keys(VARROCK_TIERS)];
}

function rocks() {
  return data.rocks || [];
}

// The single-output rocks the served list carries: the transcription's rows
// minus the multi-output and output-less rocks (NOT_COVERED names them) and
// minus the outputs Methods already features (the complement rule).
function servedRocks() {
  return rocks().filter((rock) => rock.output && !METHOD_OUTPUTS.includes(rock.output));
}

// The row's label: the ore it prices at the calculator's own Rock cell.
function labelFor(rock) {
  return `${rock.output} (${rock.wiki_label})`;
}

function wikiPageFor() {
  return WIKI_PAGE;
}

// The chance a level-threshold table answers: the module's own ladder - the
// highest stated chance whose threshold the level has reached, else the base.
function thresholdChance(levels, chances, base, level) {
  for (let i = levels.length - 1; i >= 0; i--) {
    if (Number.isFinite(levels[i]) && level >= levels[i]) {
      const chance = chances[Math.min(i, chances.length - 1)];
      return Number.isFinite(chance) ? chance : base;
    }
  }
  return base;
}

// The module's critical-hit-bonus ladder, transcribed as written: a 1..20
// loop over the (level, bonus) pairs (the 21st pair is dead data - the
// data file's note).
function critBonusFor(level) {
  const levels = CONSTANTS.crit_bonus_levels || [];
  const values = CONSTANTS.crit_bonus_values || [];
  let bonus = 0;
  for (let i = 0; i < CONSTANTS.crit_loop_bound; i++) {
    if (level >= levels[i]) bonus = values[i];
    else break;
  }
  return bonus;
}

// The Varrock armour bonus this rock takes: the selected tier only gates the
// rock - the bonus is applied when the rock is a core rock whose varrock
// tiers mark a 1 at that tier - and the potency added is the rock's own
// varrock_no field's tier potency, the weakest armour that works on it (the
// module's own rule, data.varrock[r.varrock_no]['effect']).
function varrockBonus(rock, tier) {
  if (!tier || tier === 'none') return 0;
  const applies =
    rock.core && Array.isArray(rock.varrock_tiers) && rock.varrock_tiers[Number(tier) - 1] === 1;
  if (!applies) return 0;
  const potencyTier = rock.varrock_potency_tier;
  const potency = Number.isFinite(VARROCK_TIERS[potencyTier]) ? VARROCK_TIERS[potencyTier] : 0;
  return potency;
}

// One rock's figures at the route's inputs. `priceForName` answers the
// catalogue's current unit price for a name or null (the route's price path).
// All figures come back raw; the route rounds at its output boundary. options:
//   miningLevel: number (the route clamps; default the calculator's 99);
//   pickaxe: name from the data's picks (default the form's Earth and Song);
//   stoneSpirits: boolean - the stated x2 ore and the priced spirit input;
//   varrockArmour: 'none' | '1'..'4' - the stated double-ore potencies;
//   actionsPerHour: number - when given, profit per hour.
function computeRow(rock, options = {}) {
  const lookup = typeof options.priceForName === 'function' ? options.priceForName : () => null;
  const actionsPerHour =
    Number.isFinite(options.actionsPerHour) && options.actionsPerHour > 0
      ? options.actionsPerHour
      : null;
  const level = Number.isFinite(options.miningLevel) && options.miningLevel > 0 ? options.miningLevel : CONSTANTS.default_mining_level;
  const pick = getPickaxe(options.pickaxe || CONSTANTS.default_pickaxe) || getPickaxe(CONSTANTS.default_pickaxe);
  const spiritsOn = Boolean(options.stoneSpirits);
  const armourTier = options.varrockArmour && options.varrockArmour !== 'none' ? options.varrockArmour : null;

  // The module's damage arithmetic at the form's defaults (Strength 99, no
  // boosts): net hardness (never above 0), the level's crit chance and crit
  // bonus, then the pickaxe's average damage.
  const netHardness = Math.min(pick.pen - rock.hardness, 0);
  const critChance = thresholdChance(
    rock.crit_chance_levels || [],
    CONSTANTS.crit_chances,
    CONSTANTS.crit_chance_base,
    level
  );
  const critBonus = critBonusFor(level);
  const netCritBonus = Math.max(critBonus + netHardness, 1);
  const netCrit = netCritBonus * critChance;
  const strengthTerm = Math.floor(CONSTANTS.strength_level / 10);
  const damageBase = level + strengthTerm + netHardness + netCrit;
  const damageAvg = Math.max(damageBase + pick.avg, 1);
  const damageMin = Math.max(damageBase + pick.min, 1);
  const damageMax = Math.max(damageBase + pick.max, 1);

  // XP per swing (floored to a tenth, the module's own rounding), then the
  // swings the rock's HP takes and the XP per rock - the calculator's own
  // damage-based per-rock XP.
  const swingXp = {
    min: Math.floor(10 * damageMin * rock.xp_multiplier * CONSTANTS.base_xp) / 10,
    avg: Math.floor(10 * damageAvg * rock.xp_multiplier * CONSTANTS.base_xp) / 10,
    max: Math.floor(10 * damageMax * rock.xp_multiplier * CONSTANTS.base_xp) / 10
  };
  const swingsPerRock = Math.max(rock.rock_hp / damageAvg, 1);
  const xpPerAction = swingXp.avg * swingsPerRock;

  // The double-ore chance: the level thresholds plus the armour's potency,
  // then the expected ore per rock and the spirit's stated multiplier.
  const doubleOreChance =
    thresholdChance(rock.double_ore_levels || [], CONSTANTS.double_ore_chances, 0, level) +
    varrockBonus(rock, armourTier);
  const spiritMultiplier = spiritsOn && rock.spirit_name ? STONE_SPIRIT_MULTIPLIER : 1;
  const expectedOrePerRock = (rock.ore_per_rock + doubleOreChance) * spiritMultiplier;

  // The geode chance the row serves as information (core rocks only - the
  // calculator's own table leaves it blank elsewhere).
  const geodeChance = rock.core
    ? thresholdChance(rock.geode_chance_levels || [], CONSTANTS.geode_chances, 0, level)
    : null;

  const unpriced = [];
  const inputs = [];
  if (spiritsOn && rock.spirit_name) {
    const price = knownPrice(lookup(rock.spirit_name));
    if (price === null) unpriced.push(rock.spirit_name);
    inputs.push({
      role: 'stone spirit',
      name: rock.spirit_name,
      quantity: rock.spirits_per_rock,
      price,
      cost: price === null ? null : rock.spirits_per_rock * price
    });
  }

  const outputPrice = knownPrice(lookup(rock.output));
  if (outputPrice === null) unpriced.push(rock.output);
  const revenue = outputPrice === null ? null : expectedOrePerRock * outputPrice;

  const inputsKnown = inputs.every((input) => input.cost !== null);
  const cost = inputsKnown ? inputs.reduce((sum, input) => sum + input.cost, 0) : null;
  const profit = revenue !== null && cost !== null ? revenue - cost : null;

  const profitPerXp = profit !== null && xpPerAction > 0 ? profit / xpPerAction : null;
  const profitPerHour = profit !== null && actionsPerHour !== null ? profit * actionsPerHour : null;

  return {
    label: labelFor(rock),
    output_name: rock.output,
    rock_label: rock.wiki_label,
    level: rock.level,
    rock_hp: rock.rock_hp,
    xp_multiplier: rock.xp_multiplier,
    hardness: rock.hardness,
    hardness_penalty: netHardness,
    crit_chance: critChance,
    geode_chance: geodeChance,
    bars: rock.bars ? Object.keys(rock.bars) : [],
    pickaxe: {
      name: pickaxeName(pick),
      level: pick.level,
      average_damage: pick.avg,
      hardness_penetration: pick.pen
    },
    damage: {
      average: damageAvg,
      min: damageMin,
      max: damageMax,
      swings_per_rock: swingsPerRock
    },
    xp_per_swing: swingXp.avg,
    xp_per_action: xpPerAction,
    double_ore_chance: doubleOreChance,
    expected_ore_per_rock: expectedOrePerRock,
    spirit_multiplier: spiritMultiplier,
    inputs,
    output_price: outputPrice,
    revenue,
    cost,
    profit,
    profit_per_xp: profitPerXp,
    profit_per_hour: profitPerHour,
    prices_known: revenue !== null && inputsKnown,
    unpriced: [...new Set(unpriced)]
  };
}

// Every served row for the structural checks
// (test/calculatorsNoMethodDuplicates.test.js): the item the row makes, the
// one skill it trains and the calculator page the route cites for it.
function listRows() {
  return servedRocks().map((rock) => ({
    calculator: 'mining',
    label: labelFor(rock),
    wiki_page: WIKI_PAGE,
    skill: 'Mining',
    outputs: [{ name: rock.output }]
  }));
}

module.exports = {
  data,
  WIKI_PAGE,
  CONSTANTS,
  PICKS,
  VARROCK_TIERS,
  STONE_SPIRIT_MULTIPLIER,
  METHOD_OUTPUTS,
  NOT_COVERED,
  ASSUMPTIONS,
  SPIRITS_ASSUMPTION,
  VARROCK_ASSUMPTION,
  pickaxes,
  getPickaxe,
  bestUsablePickaxe,
  pickaxeName,
  varrockChoices,
  rocks,
  servedRocks,
  labelFor,
  wikiPageFor,
  computeRow,
  listRows
};
