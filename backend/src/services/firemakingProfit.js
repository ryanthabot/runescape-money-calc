const data = require('../data/firemaking-calculator.json');

// The Firemaking money-maker's arithmetic: the wiki's own static Firemaking
// calculators transcribed as a pure module, the runecrafting precedent
// (services/runecraftingProfit.js over data/runecrafting-calculator.json).
//
// The wiki-stated rows live in data/firemaking-calculator.json:
// - Calculator:Firemaking/Burning logs' Normal logs table (one row per log
//   burned on a bonfire with the dwarven army axe equipped, the wiki-stated
//   XP per log and the cell's own Coins per XP arithmetic — the log's price
//   over its XP) and the pyre-log table its Pyre logs tab transcludes from
//   Template:Pyre log cremation (one row per pyre log, with the remains it
//   can cremate);
// - Calculator:Firemaking/Incense sticks' four tables: a stick cut from two
//   logs (the calculator's own XP per stick), a stick coated with two of its
//   ashes, and a clean or a grimy herb added to an ashy stick. The coating
//   and herb steps state no XP on the calculator, so those rows carry the
//   Firemaking and Prayer XP the Incense sticks page states beside each step
//   (the page's recorded December 2026 revision).
//
// Burning logs is a cost, not a profit: the row's output is no item, its
// profit per action is the negative of the log's price, and it answers a
// cost per XP (the calculator's own Coins per XP reading, sign-flipped to a
// positive cost) beside the family's negative profit per XP.
//
// Live prices ride the drops calculator's price path through the priceFor
// callback the route hands in (/latest first, then the catalogue, then the
// item's value, then an honest unknown — never a 0). The figures are never
// stored: they are computed live on each request, and an unknown price
// answers null (never 0) with prices_known: false, the family's rule.
//
// The boosts are the effects the recorded pages state quantities for:
// - fired_up_pieces: the hub form's own Outfit Bonus (pieces) choice — each
//   worn piece of the Fired up set (the ring of fire, the flame gloves) adds
//   2% Firemaking experience, both together a 1% set bonus, so the full set
//   multiplies the row's stated XP by 1.05 (the Fired up set page);
// - pyrelord: the Firemaking page's stated Pyrelord effect — a tinderbox
//   with an additional 10 XP bonus to every log, added after the percentage
//   boosts like the page's own "+5% +10 XP" column prices it — on the
//   burning-logs rows only, the rows the effect is stated for.
//
// What this does NOT cover lives in NOT_COVERED below: the hub's goal
// solver, the boosts the pages state no quantity for (a Prifddinas fire pit,
// the Firemaker's Curse quest items, the bonfire's other-players bonus, BXP
// pools, the book of char), the Prayer XP cremating remains grants beside
// the template's own unstated figure, and Methods' own infernal-magic-sticks
// coating row.

// The page each table's rows cite, as the route states it in its wiki block.
const TABLE_PAGES = {
  logs: 'Calculator:Firemaking/Burning logs',
  pyre_logs: 'Template:Pyre log cremation',
  incense_sticks: 'Calculator:Firemaking/Incense sticks',
  incense_ashing: 'Calculator:Firemaking/Incense sticks',
  incense_herbing: 'Calculator:Firemaking/Incense sticks'
};

const TABLES = Object.keys(data.tables || {});

// The output items Methods already shows as money-making methods: the built-in
// seed "Infernal magic incense sticks" (backend/src/data/seed-methods.json)
// coats 2 infernal ashes onto magic incense sticks — exactly the incense
// ashing table's Magic row. It stays in the transcription (it mirrors the
// wiki table); the served list drops it, and NOT_COVERED names it.
const METHOD_OUTPUTS = data.methods_outputs || [];

// The stated boost quantities (data.boosts.*).
const FIRED_UP_FACTORS =
  data.boosts && data.boosts.fired_up_pieces && data.boosts.fired_up_pieces.factors
    ? data.boosts.fired_up_pieces.factors
    : { 0: 1, 1: 1.02, 2: 1.05 };
const FIRED_UP_CHOICES = Object.keys(FIRED_UP_FACTORS);
const PYRELORD_BONUS_XP =
  data.boosts && data.boosts.pyrelord && Number.isFinite(data.boosts.pyrelord.bonus_xp)
    ? data.boosts.pyrelord.bonus_xp
    : 10;
const PYRELORD_TABLES =
  data.boosts && data.boosts.pyrelord && Array.isArray(data.boosts.pyrelord.tables)
    ? data.boosts.pyrelord.tables
    : ['logs'];

const NOT_COVERED = [
  'The hub calculator (Calculator:Firemaking) is a goal solver, not a per-item price: how many of an item to burn for a goal level, pulling the player\'s HiScores experience. Its boost inputs are the player\'s own (a clan avatar\'s 3-6%, a custom boost, a bonus-XP pool), so none is modelled; its other sub-categories (Barbarian, Shades of Mort\'ton, Char, Woodcutting with Superheat Form and Wood spirits) name no static table at the recorded revisions.',
  'A "Prifddinas fire pit" names no effect on any recorded page: the wiki keeps no page for one, and neither calculator nor the Firemaking page states an effect for one, so none is modelled.',
  "The Firemaker's Curse artefacts are not covered: The Firemaker's Curse is the 2012 quest, and its items (the pitch can, the fire powders, the compiled journal) are untradeable quest items no Firemaking calculator prices.",
  'Boosts the recorded pages state no quantity for are not modelled: the cremation table\'s footnote names only the All Fired Up set pieces (no familiar effect is stated for cremation — the Pyrelord\'s +10 XP is stated for burning logs), the Reborn phoenix\'s chance to burn two logs at once is a chance rather than a stated per-log figure, and a bonus-XP pool and the book of char\'s double XP stand outside the tables\' stated figures (the Firemaking page\'s own boost table excludes them the same way).',
  "The bonfire's other-players bonus (up to 4% extra XP) is not modelled: the burning-logs table's XP column is stated for a bonfire with the dwarven army axe equipped, the basis the calculator's own Coins per XP cells price.",
  'The Maple logs and Yew logs rows state a level-dependent XP range (135 to 175 and 220 to 260): the row prices the low end, like the calculator\'s own Coins per XP cells do, and carries the range in its note.',
  "Cremating a remain also grants Prayer experience — the template's own 'a little bit': no per-remain figure is stated on the recorded template, so the pyre-log rows state no Prayer XP.",
  "The incense coating and herb steps state no XP on the calculator, so their rows carry the Firemaking and Prayer XP the Incense sticks page states beside each step; where that page's figure differs from the calculator's own cutting XP (Maple: 54.2 against 54; Magic: 121.5 against 121), the cutting row keeps the calculator's.",
  'The recorded pages render some cells from a different name than they display: the Ashing tab\'s Magic row shows the Yew sticks\' price in its raw-material cost, and the Herbing tabs render "Guam incense sticks" in the Harralander and Ranarr rows\' output cell (the Toadflax row\'s cost cell reads the plain impious stick). The transcription prices each row from its own price references, so such a cell\'s served figure can differ from the wiki\'s rendered table; each such row carries the page\'s quirk in its note.',
  `Rows Methods already shows as money-making methods are dropped from the list (${METHOD_OUTPUTS.join(
    ', '
  )} — the built-in infernal magic incense sticks seed coats 2 infernal ashes onto magic incense sticks, exactly that table's row); the wiki row stays in the transcription.`,
  'The Firemaking page\'s own boost table is flagged Incomplete for eternal magic logs: the row\'s XP is the calculator\'s stated 553, and no boost table reaches it.',
  'A price the catalogue cannot know answers null figures for the row (never 0).',
  'The Grand Exchange sale tax is not subtracted.'
];

const ASSUMPTIONS = [
  "Every figure is for one action of the calculator's row: one log burned on a bonfire with the dwarven army axe equipped, one pyre log cremated with its remains, one incense stick cut from two logs, one stick coated with two of its ashes, or one herb added to one ashy stick.",
  "The burning-logs and pyre-log rows are costs, not profits: burning the log buys Firemaking experience, so the row answers a cost per XP (its price over its stated XP) beside a negative profit per XP — the calculator's own Coins per XP reading — and prices_known follows the same rule as a profit row's.",
  'Profit per hour multiplies profit per action by the ?actions_per_hour assumption; no per-hour figure is stated without it (it is the player\'s own assumption, not a measured rate).',
  'The Grand Exchange sale tax is not subtracted.'
];

const FIRED_UP_ASSUMPTION =
  "fired_up_pieces=1|2 applies the Fired up set's stated boost: each worn piece (the ring of fire, the flame gloves) adds 2% Firemaking experience and both together add a 1% set bonus, so the row's stated XP is multiplied by 1.02 or 1.05.";

const PYRELORD_ASSUMPTION =
  "pyrelord=true applies the Firemaking page's stated Pyrelord effect: the level-46 Summoning familiar counts as a tinderbox with an additional 10 XP bonus to every log, added to the burning-logs rows' stated XP after the Fired up set's percentage (the pages state no familiar effect on cremation or the incense steps).";

// Where a table's stated XP comes from: the cutting table's XP is the
// calculator's own; the coating and herb steps state no XP there, so their
// rows carry the figure the Incense sticks page states beside the step.
const XP_KIND = {
  logs: 'wiki-stated',
  pyre_logs: 'wiki-stated',
  incense_sticks: 'wiki-stated',
  incense_ashing: 'wiki-stated (the Incense sticks page)',
  incense_herbing: 'wiki-stated (the Incense sticks page)'
};

// A catalogue price is a price only when it is a finite positive number — the
// live feed's own rule (services/livePrices.js parseFeedPrice): 0 is the
// catalogue's "no price" encoding, never a free item. Shaped like
// services/smithingProfit.js knownPrice.
function knownPrice(value) {
  return Number.isFinite(value) && value > 0 ? value : null;
}

function tables() {
  return [...TABLES];
}

function getRows(table) {
  if (!table || !data.tables || !data.tables[table]) return null;
  return data.tables[table];
}

function wikiPageFor(table) {
  return TABLE_PAGES[table] || null;
}

// Whether the stated boost quantities reach this row's XP: the Fired up set
// multiplies every Firemaking XP figure the tables state (no gate — it is
// a Firemaking-experience boost); the Pyrelord's +10 XP is stated for
// burning logs only.
function pyrelordReaches(table) {
  return PYRELORD_TABLES.includes(table);
}

// The row's XP under the chosen boosts: the stated figure multiplied by the
// Fired up set's factor, then the Pyrelord's flat +10 added (the Firemaking
// page's own column prices "+5% +10 XP" as base x 1.05 + 10).
function boostedXp(table, statedXp, options) {
  const factor = FIRED_UP_FACTORS[String(options.firedUpPieces)] || 1;
  const flat = options.pyrelord && pyrelordReaches(table) ? PYRELORD_BONUS_XP : 0;
  return statedXp * factor + flat;
}

// The transcribed rows this calculator serves: the wiki tables' rows minus
// the outputs Methods already features. The dropped rows stay in the data
// file (the transcription mirrors the wiki table); the filter is the app's
// own complement rule.
function servedRows() {
  const served = [];
  for (const table of tables()) {
    for (const row of getRows(table)) {
      if (row.herbed_stick && METHOD_OUTPUTS.includes(row.herbed_stick)) continue;
      if (row.ashed_stick && METHOD_OUTPUTS.includes(row.ashed_stick)) continue;
      served.push({ ...row, table });
    }
  }
  return served;
}

// The row's label: the action the calculator cell prices, so a failure
// message names exactly one row.
function labelFor(row) {
  if (row.table === 'logs') return `Burn ${row.log}`;
  if (row.table === 'pyre_logs') return `Cremate on ${row.log}`;
  if (row.table === 'incense_sticks') return `Cut ${row.stick}`;
  if (row.table === 'incense_ashing') {
    return `Coat ${row.stick} with ${row.ash}`;
  }
  return `Add ${row.herb} to ${row.stick}`;
}

// The row's inputs, in the calculator cell's own quantities.
function inputsFor(row) {
  if (row.table === 'logs') {
    return [{ role: 'log', name: row.log, quantity: 1 }];
  }
  if (row.table === 'pyre_logs') {
    return [{ role: 'pyre log', name: row.log, quantity: 1 }];
  }
  if (row.table === 'incense_sticks') {
    return [{ role: 'log', name: row.log, quantity: row.log_quantity || 2 }];
  }
  if (row.table === 'incense_ashing') {
    return [
      { role: 'incense stick', name: row.stick, quantity: 1 },
      { role: 'ashes', name: row.ash, quantity: row.ash_quantity || 2 }
    ];
  }
  return [
    { role: 'ashy incense stick', name: row.stick, quantity: 1 },
    { role: 'herb', name: row.herb, quantity: 1 }
  ];
}

// The item the row produces: none for the two cost tables — burning a log
// and cremating a pyre log leave no item, which is what makes them costs.
function outputFor(row) {
  if (row.table === 'incense_sticks') return row.stick;
  if (row.table === 'incense_ashing') return row.ashed_stick;
  if (row.table === 'incense_herbing') return row.herbed_stick;
  return null;
}

// Whether the row is a cost: the burning-logs and cremation rows buy their
// XP rather than sell an output.
function isCostRow(row) {
  return row.table === 'logs' || row.table === 'pyre_logs';
}

// One row's economics at live prices. `priceFor` answers the catalogue's
// current unit price for a name or null (the route's price path). All
// figures come back raw; the route rounds at its output boundary. options:
//   firedUpPieces: 0 | 1 | 2 — the Fired up set's stated factors;
//   pyrelord: boolean — the stated +10 XP on the burning-logs rows;
//   actionsPerHour: number — when given, profit per hour.
function computeRow(row, options = {}) {
  const lookup = typeof options.priceFor === 'function' ? options.priceFor : () => null;
  const actionsPerHour =
    Number.isFinite(options.actionsPerHour) && options.actionsPerHour > 0
      ? options.actionsPerHour
      : null;
  const costRow = isCostRow(row);
  const outputName = outputFor(row);

  const inputs = inputsFor(row).map((input) => {
    const price = knownPrice(lookup(input.name));
    return {
      role: input.role,
      name: input.name,
      quantity: input.quantity,
      price,
      cost: price === null ? null : input.quantity * price
    };
  });
  const inputsKnown = inputs.every((input) => input.price !== null);
  const cost = inputsKnown ? inputs.reduce((sum, input) => sum + input.cost, 0) : null;

  const unpriced = [];
  for (const input of inputs) {
    if (input.price === null) unpriced.push(input.name);
  }

  let outputPrice = null;
  let revenue = null;
  let pricesKnown = inputsKnown;
  if (outputName !== null) {
    outputPrice = knownPrice(lookup(outputName));
    if (outputPrice === null) unpriced.push(outputName);
    revenue = outputPrice;
    pricesKnown = inputsKnown && outputPrice !== null;
  }

  const profit = pricesKnown ? (costRow ? -cost : revenue - cost) : null;

  const statedXp = Number.isFinite(row.xp) && row.xp > 0 ? row.xp : null;
  const xp = statedXp === null ? null : boostedXp(row.table, statedXp, options);
  const firedUp = options.firedUpPieces !== undefined && String(options.firedUpPieces) !== '0';
  const pyrelordOn = Boolean(options.pyrelord);
  const sourceKind = XP_KIND[row.table] || 'wiki-stated';
  const xpKind =
    xp === null
      ? null
      : firedUp && pyrelordOn && pyrelordReaches(row.table)
        ? 'live-computed (wiki-stated × fired-up + pyrelord)'
        : firedUp
          ? 'live-computed (wiki-stated × fired-up)'
          : pyrelordOn && pyrelordReaches(row.table)
            ? 'live-computed (wiki-stated + pyrelord)'
            : sourceKind;

  const costPerXp = costRow && profit !== null && xp !== null ? cost / xp : null;
  const profitPerXp = profit !== null && xp !== null ? profit / xp : null;
  const profitPerHour =
    profit !== null && actionsPerHour !== null ? profit * actionsPerHour : null;

  return {
    table: row.table,
    label: labelFor(row),
    economics: costRow ? 'cost' : 'profit',
    output_name: outputName,
    output_price: outputPrice,
    inputs,
    xp,
    base_xp: statedXp,
    xp_kind: xpKind,
    prayer_xp: Number.isFinite(row.prayer_xp) ? row.prayer_xp : null,
    level: row.level,
    note: row.note || row.xp_note || null,
    remains: Array.isArray(row.remains) ? [...row.remains] : null,
    revenue,
    cost,
    cost_per_xp: costPerXp,
    profit,
    profit_per_xp: profitPerXp,
    profit_per_hour: profitPerHour,
    fired_up_pieces: firedUp ? options.firedUpPieces : 0,
    pyrelord: pyrelordOn,
    prices_known: pricesKnown,
    unpriced: [...new Set(unpriced)]
  };
}

// Every served row for the structural checks
// (test/calculatorsNoMethodDuplicates.test.js): the items the row prices,
// the one skill it trains and the calculator page the route cites for it.
// The burning-logs and cremation rows produce no item: their outputs list is
// empty, so no output + skill pair can collide.
function listRows() {
  return servedRows().map((row) => ({
    calculator: 'firemaking',
    label: labelFor(row),
    wiki_page: wikiPageFor(row.table),
    skill: 'Firemaking',
    outputs: outputFor(row) === null ? [] : [{ name: outputFor(row) }]
  }));
}

module.exports = {
  data,
  tables,
  getRows,
  wikiPageFor,
  servedRows,
  computeRow,
  listRows,
  TABLE_PAGES,
  METHOD_OUTPUTS,
  FIRED_UP_FACTORS,
  FIRED_UP_CHOICES,
  XP_KIND,
  PYRELORD_BONUS_XP,
  PYRELORD_TABLES,
  NOT_COVERED,
  ASSUMPTIONS,
  FIRED_UP_ASSUMPTION,
  PYRELORD_ASSUMPTION
};
