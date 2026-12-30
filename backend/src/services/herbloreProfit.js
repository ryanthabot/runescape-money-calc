// The Herblore money-maker's arithmetic: the RuneScape Wiki's own Herblore
// potion calculator transcribed as a pure module, the smithing-profit
// precedent (services/smithingProfit.js over data/smithing-profit.json).
//
// The wiki-stated rows live in data/herblore-potions.json, transcribed from
// Calculator:Herblore/Potions ("Making from clean herbs", the rows its /t
// template feeds Module:Herb calc row) and Calculator:Herblore/Unfinished
// potions ("Clean herb to unfinished potion", Template:UnfPotLine). The
// module's formula, reproduced exactly:
//
//   profit      = potion price x quantity - (vial + herb + secondary x qty)
//   profit SoC  = potion price x quantity - (vial + save_h x herb + save_s x secondary x qty)
//   profit / XP = profit / XP
//
// where the scroll-of-cleansing save is the module's own per-row mode
// (0: both ingredients saveable at x0.9, 1: none, 2: herb only, 3: secondary
// only; 0.9 is the scroll's 10% expected saving). The brooch of the gods
// raises the save chance to 15% (x0.85, the scroll page's stated effect, and
// the skill calculator's own `p.brooch = soc + 0.05`). The modified
// botanist's mask (worn with the full botanist's outfit) is the unfinished
// calculator's third column: x1.05 on the sale (the 5% duplicate) and x1.06
// on the XP.
//
// The module prices every row's base as a vial of water, including the rows
// whose base is another potion or a tar; this transcription reproduces that
// arithmetic and says so, rather than silently correcting it.
//
// Unknown PRICES follow the repository's convention: an input the catalogue
// cannot price makes the row's figures null (never a folded 0) with
// prices_known: false and the reason beside them. The wiki's own table shows
// N/A for an untradeable ingredient and folds it as 0; this module does not.
//
// What this does NOT cover lives in NOT_COVERED below: the potions Methods
// already features (the no-duplicate rule), the portable well (removed from
// the game and from the wiki's own calculator), the scroll's tick-speed
// effect, the grimy-herb paths and the hub's other Herblore categories.

const data = require('../data/herblore-potions.json');

// The page the calculator cites for its rows, and the revisions the
// transcription was checked against (backend/test/herbloreCalculator.test.js
// reproduces the rendered sample row from the recorded fixture).
const WIKI_PAGE = 'Calculator:Herblore/Potions';
const UNFINISHED_WIKI_PAGE = 'Calculator:Herblore/Unfinished potions';

const WIKI = {
  page: WIKI_PAGE,
  url: 'https://runescape.wiki/w/Calculator:Herblore/Potions',
  module: 'Module:Herb calc row',
  module_url: 'https://runescape.wiki/w/Module:Herb_calc_row',
  unfinished_page: UNFINISHED_WIKI_PAGE,
  unfinished_url: 'https://runescape.wiki/w/Calculator:Herblore/Unfinished_potions',
  accessed: data.source.accessed
};

// The scroll of cleansing's expected saving: a 10% chance to save the
// ingredient (the wiki prices it at x0.9 of the ingredient's cost), 15% with
// the brooch of the gods (x0.85). The brooch needs the scroll (the wiki's
// skill calculator: `p.brooch -- needs soc`).
const SCROLL_SAVE = 0.9;
const SCROLL_SAVE_BROOCH = 0.85;

// The modified botanist's mask worn with the full botanist's outfit: a 5%
// chance of a duplicate potion (x1.05 on the sale) and 6% bonus XP (x1.06).
const MASK_SALE_MULTIPLIER = 1.05;
const MASK_XP_MULTIPLIER = 1.06;

// The default actions-per-hour assumption: the wiki's own Herblore skill
// calculator mixes a potion in 2 game ticks (Module:Skill calc/Herblore/data
// production_ticks.standard and .unfinished) at 0.6 s per tick (the scroll
// page's own tick length), 3600 / 1.2 = 3000 per hour. The player's own
// assumption, editable per request.
const DEFAULT_ACTIONS_PER_HOUR = 3000;

// The per-row scroll modes Module:Herb calc row distinguishes, in the wiki
// table's own words (the page's SoC footnotes).
const SCROLL_MODES = {
  0: 'The scroll may save both the herb and the secondary for this potion.',
  1: 'The scroll has no effect on this item.',
  2: 'The scroll has no effect on the herb, but works on the secondary.',
  3: 'The scroll has no effect on the secondary, but works on the herb.'
};

// The output items Methods already shows as money-making methods — the four
// Herblore rows the built-in featured seeds carry (backend/src/data/
// seed-methods.json). The no-duplicate rule (Goal 7's done-when, checked
// structurally by test/calculatorsNoMethodDuplicates.test.js) keeps them out
// of this calculator's rows; NOT_COVERED names them.
const METHOD_OUTPUTS = [
  'Attack potion (3)',
  'Prayer potion (3)',
  'Super attack (3)',
  'Guam potion (unfinished)'
];

// One ingredient's saving multiplier under the request's boost state: the
// scroll applies the mode's save (x0.9, x0.85 with the brooch) only where the
// wiki's own mode says it works; without the scroll nothing is saved. The
// wiki module saves only the herb and the secondary — the vial never saves.
function saveMultiplier(input, { scrollOfCleansing, broochOfTheGods }) {
  if (!input.savesWithScroll || !scrollOfCleansing) return 1;
  return broochOfTheGods ? SCROLL_SAVE_BROOCH : SCROLL_SAVE;
}

// The transcribed rows this calculator serves: the wiki tables' rows minus
// the potions Methods already features. The dropped rows stay in the data
// file (the transcription mirrors the wiki table); the filter is the app's
// own complement rule.
function rows() {
  return [
    ...data.potions.filter((row) => !METHOD_OUTPUTS.includes(row.output)).map((row) => ({ ...row, kind: 'potion' })),
    ...data.unfinished.filter((row) => !METHOD_OUTPUTS.includes(row.output)).map((row) => ({ ...row, kind: 'unfinished' }))
  ];
}

// The wiki page each row's family cites.
function wikiPageFor(row) {
  return row.kind === 'unfinished' ? UNFINISHED_WIKI_PAGE : WIKI_PAGE;
}

// One row's economics at live prices. `priceForName` answers the catalogue's
// current unit price for a name or null (the route's price path: /latest
// first, then the catalogue, then the store value — never a 0 sentinel). All
// figures come back raw; the route rounds at its output boundary, as the wiki
// module rounds only in its rendering (its profit/XP columns divide the raw
// profit).
function computeRow(row, { priceForName, actionsPerHour, scrollOfCleansing, broochOfTheGods, botanistOutfit }) {
  const lookup = typeof priceForName === 'function' ? priceForName : () => null;
  const mode = Number.isFinite(row.scroll_mode) ? row.scroll_mode : 0;

  // The potion rows price a vial, a herb and a secondary; the unfinished rows
  // price a vial and a herb only (the clean tab states no secondary). The
  // scroll saves only where its own mode says: the herb on modes 0 and 3, the
  // secondary on modes 0 and 2, the vial never.
  const inputs = [
    { slot: 'vial', name: row.vial, quantity: 1, savesWithScroll: false },
    { slot: 'herb', name: row.herb, quantity: 1, savesWithScroll: mode === 0 || mode === 3 },
    ...(row.secondary
      ? [
          {
            slot: 'secondary',
            name: row.secondary,
            quantity: row.secondary_quantity,
            savesWithScroll: mode === 0 || mode === 2
          }
        ]
      : [])
  ];

  const unpriced = [];
  for (const input of inputs) {
    input.unit_price = lookup(input.name);
    input.save_multiplier = saveMultiplier(input, {
      scrollOfCleansing,
      broochOfTheGods
    });
    input.cost = input.unit_price === null ? null : input.unit_price * input.quantity * input.save_multiplier;
    if (input.unit_price === null) unpriced.push(input.name);
    delete input.savesWithScroll;
  }

  const outputUnitPrice = lookup(row.output);
  const revenue = outputUnitPrice === null ? null : outputUnitPrice * row.output_quantity * (botanistOutfit ? MASK_SALE_MULTIPLIER : 1);
  if (outputUnitPrice === null) unpriced.push(row.output);

  const costsKnown = inputs.every((input) => input.cost !== null);
  const cost = costsKnown ? inputs.reduce((sum, input) => sum + input.cost, 0) : null;
  const profit = revenue !== null && costsKnown ? revenue - cost : null;

  const xp = Number.isFinite(row.xp) && row.xp > 0 ? row.xp : null;
  const xpForRate = xp === null ? null : xp * (botanistOutfit ? MASK_XP_MULTIPLIER : 1);
  const profitPerXp = profit !== null && xpForRate !== null && xpForRate > 0 ? profit / xpForRate : null;
  const rate = Number.isFinite(actionsPerHour) && actionsPerHour > 0 ? actionsPerHour : null;
  const profitPerHour = profit !== null && rate !== null ? profit * rate : null;

  return {
    kind: row.kind,
    label: row.label,
    output: { name: row.output, quantity: row.output_quantity, unit_price: outputUnitPrice },
    inputs,
    unfinished: row.unfinished || null,
    level: row.level,
    xp_per_action: xp,
    scroll_mode: mode,
    revenue,
    cost_per_action: cost,
    profit,
    profit_per_xp: profitPerXp,
    profit_per_hour: profitPerHour,
    prices_known: revenue !== null && costsKnown,
    unpriced
  };
}

// Every transcribed row this calculator serves, for the structural checks
// (test/calculatorsNoMethodDuplicates.test.js): the item the row makes, the
// one skill it trains and the wiki page the calculator cites for it.
function listRows() {
  return rows().map((row) => ({
    calculator: 'herblore',
    label: row.label,
    wiki_page: wikiPageFor(row),
    skill: 'Herblore',
    outputs: [{ name: row.output }]
  }));
}

const NOT_COVERED = [
  `Potions Methods already shows as money-making methods are not re-priced here (${METHOD_OUTPUTS.join(
    ', '
  )}); their wiki rows are dropped from this list.`,
  'The portable well is not covered: the wiki removed the item from the game (23 November 2026) and from its own Herblore calculator, so no boost is priced for it.',
  "The scroll of cleansing's one-tick-faster mixing is not modelled: the per-hour figure uses the actions-per-hour assumption unchanged.",
  "The wiki's own table folds an untradeable ingredient (marked N/A) into the profit as 0; this calculator answers prices_known: false with null figures instead of folding an unpriced input in as 0.",
  'Grimy-herb paths (buying grimy herbs and cleaning them first) are not priced; the rows buy clean herbs.',
  "The hand-written Sanfew serum row (a two-stage mixture with its own base potion) is not transcribed.",
  'The calculator hub\'s other Herblore categories are not covered: juju herbs and potions, barbarian mixes, bombs, powerbursts, Daemonheim herbs and potions, primal extracts and fruit pulp, adrenaline crystals, combination potions and overload variants.',
  'Ingredient supply, buy limits and traded volume are not checked.',
  'XP rates beyond the wiki-stated per-action XP (outfit pieces beyond the botanist\'s-outfit toggle, bonus XP, Double XP) are not covered.'
];

const ASSUMPTIONS = [
  'Prices are the catalogue\'s live figures (/latest first, then the daily guide price, then the item\'s store value), read per request and never stored.',
  "Profit is the wiki module's own arithmetic: potion revenue less the vial, the herb and the secondary, per action. It subtracts a vial of water for every row, including rows whose base is another potion or a tar (the wiki calculator's own arithmetic).",
  `Scroll of cleansing: the wiki prices the save as a 10% expected saving, x${SCROLL_SAVE} of the saved ingredient's cost (x${SCROLL_SAVE_BROOCH} with the brooch of the gods, the 15% chance). Whether an ingredient saves at all is the wiki table's own per-row scroll mode.`,
  `Botanist's outfit toggle: wearing the modified botanist's mask implies the full botanist's outfit — a 5% duplicate potion (x${MASK_SALE_MULTIPLIER} revenue) and 6% bonus XP (x${MASK_XP_MULTIPLIER} on the XP the profit-per-XP divides by) — the wiki's own third column.`,
  `Actions per hour defaults to ${DEFAULT_ACTIONS_PER_HOUR}: the wiki's own 2-tick mix at 0.6 s per tick; it is the player's assumption to change.`,
  'The Grand Exchange sale tax is not subtracted.'
];

module.exports = {
  data,
  rows,
  computeRow,
  listRows,
  wikiPageFor,
  WIKI,
  WIKI_PAGE,
  UNFINISHED_WIKI_PAGE,
  SCROLL_MODES,
  SCROLL_SAVE,
  SCROLL_SAVE_BROOCH,
  MASK_SALE_MULTIPLIER,
  MASK_XP_MULTIPLIER,
  DEFAULT_ACTIONS_PER_HOUR,
  METHOD_OUTPUTS,
  NOT_COVERED,
  ASSUMPTIONS
};
