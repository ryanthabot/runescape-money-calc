// Pure transcription of the RuneScape Wiki's Farming yield formulation —
// expected harvest yield per patch for "harvest lives" crops (herb,
// allotment, hops, cave nightshade). No I/O, no database: the tables below
// are the wiki's, and the numbers the caller supplies (low/high pair, level,
// base lives) come from its own data, so refreshing the source never means
// editing this file.
//
// Source: https://runescape.wiki/w/Farming (read 2026-12-20) —
//   §4.3   "Harvest lives"        → the lives grid (COMPOST_LIVES_BONUS and
//                                   PLANT_POWER_LIVES_BONUS reproduce it),
//   §4.4.1 "Modifiers"            → the low/high pair bonus table
//                                   (lowHighBonusPct),
//   §4.5.4 "Full formulation"     → StatRandom, ChanceToSave, ExpectedYield
//                                   (statRoll, chanceToSave, expectedYield).
// The floor placement inside StatRandom follows the wiki's own calculator
// source (Module:Farming yield calculator → Module:Farming harvest chart's
// jagex_interpolate): each /98 term is floored individually, and pair
// bonuses apply as floor(value × (1 + bonus)). Note the Lua module's own
// bonus constants there (ring 3%, amulet 5% on both) contradict the page's
// §4.4.1 table; this file transcribes the page's table, which the page's
// worked example (⌊101 × 1.1⌋ = 111 with magic secateurs) also pins.
//
// The page's worked example, which the tests pin to the digit: a farming
// level of 50 harvesting potatoes (low/high pair 101/180) from a
// supercomposted patch (5 lives) has a stat roll of 140 and an expected
// yield of 1280/115; with magic secateurs the pair becomes 111/198, the
// stat roll 154 and the expected yield 1280/101.
//
// What this does NOT cover (the page treats these separately, and so do we):
// predetermined-yield crops (bushes, fruit trees, flowers, cactus,
// mushrooms — a seed whose base lives is 0 is exactly the wiki's own
// calculator branching away from this formulation), disease, death and
// junk chance, harvest buffs outside the three low/high pair items
// (secateurs, amulet of nature, ring of whispers) and the two harvest-life
// saving outfits (crop farmer, master farmer), and any patch-count
// multiplication — every figure here is one patch's harvest.
//
// A note on arithmetic: ChanceToSave = (StatRandom + 1)/256 and the outfit
// save is a whole-percent chance, so ExpectedYield has an exact integer
// fraction, 256 × (100 × lives − outfitPct) / ((255 − StatRandom) ×
// (100 − outfitPct)). expectedYieldExact returns it reduced, so callers and
// tests can quote the wiki's numbers without float error.

// §4.3: every herb, allotment, hops and cave nightshade patch begins with
// 3 lives; normal compost adds 1, supercompost 2, ultracompost 3.
const COMPOST_LIVES_BONUS = {
  none: 0,
  compost: 1,
  supercompost: 2,
  ultracompost: 3
};

// §4.3: the plant power upgrade (herb patches, Sydekix's Shop of Balance)
// lets a player plant several seeds at once: 2 seeds add 2 lives, 4 add 5,
// 7 add 9, 10 add 12. Together with the compost bonus this reproduces the
// page's grid cell-for-cell (3–18 lives).
const PLANT_POWER_LIVES_BONUS = { 1: 0, 2: 2, 4: 5, 7: 9, 10: 12 };

// §4.4.1: harvest-life saving rolls — a 5% (crop farmer) or 10% (master
// farmer) chance to keep a life a failed roll would lose, except the last
// one. Whole percentages, as the table states them.
const OUTFIT_SAVE_PCT = { none: 0, crop: 5, master: 10 };

function isNonNegativeInt(value) {
  return Number.isInteger(value) && value >= 0;
}

// One table row's worth of boolean flags, undefined meaning false.
function isBoolOrUndefined(value) {
  if (value === undefined) return true;
  return typeof value === 'boolean';
}

// §4.3: lives = base lives + compost bonus + plant-power bonus. The base
// comes from the seed's own data (3 for the standard lives crops; a base
// of 0 marks a predetermined-yield crop the formulation does not cover),
// so it is an input, not a constant here.
function harvestLives({ compost = 'none', seedsPlanted = 1, baseLives = 3 } = {}) {
  const compostBonus = COMPOST_LIVES_BONUS[compost];
  if (compostBonus === undefined) return null;
  const plantPowerBonus = PLANT_POWER_LIVES_BONUS[seedsPlanted];
  if (plantPowerBonus === undefined) return null;
  if (!isNonNegativeInt(baseLives)) return null;
  return baseLives + compostBonus + plantPowerBonus;
}

// §4.4.1's table, as three flags. The ring of whispers adds +1 percentage
// point to whichever other bonus applies; amulet and secateurs do not
// stack — only the largest magnitude boost to each of the pair applies
// (the amulet's is high-only, so the low value keeps the secateurs' bonus).
function lowHighBonusPct({ secateurs = false, amulet = false, ringOfWhispers = false } = {}) {
  for (const flag of [secateurs, amulet, ringOfWhispers]) {
    if (!isBoolOrUndefined(flag)) return null;
  }
  const secateursPct = secateurs ? (ringOfWhispers ? 11 : 10) : 0;
  const amuletPct = amulet ? (ringOfWhispers ? 9 : 8) : 0; // high value only
  return {
    lowPct: secateursPct,
    highPct: Math.max(secateursPct, amuletPct)
  };
}

// §4.5.4's StatRandom (the page's prose calls it the "stat roll"):
//
//   StatRandom = ⌊⌊low·m_low⌋·(99−level)⌋/98 + ⌊⌊high·m_high⌋·(level−1)⌋/98
//
// with m_low = (100 + lowPct)/100 and m_high = (100 + highPct)/100, and
// level the minimum of the player's Farming level and 99. Each /98 term is
// floored individually — the wiki's calculator floors the division, not
// the sum — and the bonus multiplication stays in integers
// (value × (100 + pct) / 100) so the floor is float-exact.
function statRoll({ low, high, level, lowPct = 0, highPct = 0 } = {}) {
  if (!isNonNegativeInt(low) || !isNonNegativeInt(high)) return null;
  if (!Number.isInteger(level) || level < 1) return null;
  if (!isNonNegativeInt(lowPct) || !isNonNegativeInt(highPct)) return null;
  const flooredLow = Math.floor((low * (100 + lowPct)) / 100);
  const flooredHigh = Math.floor((high * (100 + highPct)) / 100);
  const capped = Math.min(level, 99);
  return (
    Math.floor((flooredLow * (99 - capped)) / 98) +
    Math.floor((flooredHigh * (capped - 1)) / 98)
  );
}

// §4.5.2: the per-harvest chance of not losing a life, the +1 correcting
// the off-by-one of a roll over 0–255.
function chanceToSave(statRollValue) {
  if (!isNonNegativeInt(statRollValue)) return null;
  return (statRollValue + 1) / 256;
}

function gcd(a, b) {
  while (b !== 0) {
    const rest = a % b;
    a = b;
    b = rest;
  }
  return a;
}

// §4.5.4's ExpectedYield exactly:
//
//   ExpectedYield = (lives − 1)/((1 − ChanceToSave)(1 − p_outfit))
//                 + 1/(1 − ChanceToSave)
//
// as its exact reduced fraction, or null when the yield is unbounded or the
// inputs are invalid — expectedYield tells the two apart. A stat roll of
// 255 or more means ChanceToSave is 1 and no life is ever lost, so the
// yield has no finite expectation; that is answered as unbounded
// (expectedYield's Infinity), never folded to 0.
function expectedYieldExact({ lives, statRoll: statRollValue, outfitSavePct = 0 } = {}) {
  if (!Number.isInteger(lives) || lives < 1) return null;
  if (!isNonNegativeInt(statRollValue)) return null;
  // A save chance in whole percentage points: 0–99.
  if (!isNonNegativeInt(outfitSavePct) || outfitSavePct >= 100) return null;
  const livesDenominator = 255 - statRollValue;
  if (livesDenominator <= 0) return null;
  const numerator = 256 * (100 * lives - outfitSavePct);
  const denominator = livesDenominator * (100 - outfitSavePct);
  const divisor = gcd(numerator, denominator);
  return { numerator: numerator / divisor, denominator: denominator / divisor };
}

function expectedYield(inputs) {
  const exact = expectedYieldExact(inputs);
  if (exact !== null) return exact.numerator / exact.denominator;
  // expectedYieldExact answered null: either the inputs are invalid or the
  // yield is unbounded. Separate the two honestly.
  const outfitSavePct = inputs && inputs.outfitSavePct === undefined ? 0 : inputs && inputs.outfitSavePct;
  const valid =
    inputs &&
    Number.isInteger(inputs.lives) &&
    inputs.lives >= 1 &&
    isNonNegativeInt(inputs.statRoll) &&
    isNonNegativeInt(outfitSavePct) &&
    outfitSavePct < 100;
  if (!valid) return null;
  return 255 - inputs.statRoll <= 0 ? Infinity : null;
}

// The whole formulation in one call — the entry point the Farming
// money-maker route (a later piece, once the wiki seed store lands)
// composes. Answers { lives, statRoll, chanceToSave, expectedYield,
// expectedYieldExact, unbounded } for one patch, or null when any input is
// invalid or the crop is not a harvest-lives crop.
function expectedYieldFor(options = {}) {
  // The argument is an options object. A positional null is guarded here so a
  // caller with a missing object gets the honest null answer instead of a
  // TypeError on null.x (the route tests pin the guard).
  if (options === null) return null;
  const {
    low,
    high,
    level,
    compost = 'none',
    seedsPlanted = 1,
    baseLives = 3,
    secateurs = false,
    amulet = false,
    ringOfWhispers = false,
    outfit = 'none'
  } = options;
  // A seed whose own base lives is 0 is a predetermined-yield crop — the
  // wiki's calculator branches away from this formulation there, and so
  // does the composed call.
  if (!isNonNegativeInt(baseLives) || baseLives < 1) return null;
  const lives = harvestLives({ compost, seedsPlanted, baseLives });
  if (lives === null) return null;
  const bonus = lowHighBonusPct({ secateurs, amulet, ringOfWhispers });
  if (bonus === null) return null;
  const outfitSavePct = OUTFIT_SAVE_PCT[outfit];
  if (outfitSavePct === undefined) return null;
  const roll = statRoll({ low, high, level, lowPct: bonus.lowPct, highPct: bonus.highPct });
  if (roll === null) return null;
  const exact = expectedYieldExact({ lives, statRoll: roll, outfitSavePct });
  const unbounded = exact === null;
  return {
    lives,
    statRoll: roll,
    chanceToSave: chanceToSave(roll),
    expectedYield: unbounded ? Infinity : exact.numerator / exact.denominator,
    expectedYieldExact: unbounded ? null : exact,
    unbounded
  };
}

module.exports = {
  COMPOST_LIVES_BONUS,
  PLANT_POWER_LIVES_BONUS,
  OUTFIT_SAVE_PCT,
  harvestLives,
  lowHighBonusPct,
  statRoll,
  chanceToSave,
  expectedYieldExact,
  expectedYield,
  expectedYieldFor
};
