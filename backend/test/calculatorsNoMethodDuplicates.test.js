const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

// The money-maker calculators must complement Methods, never duplicate it
// (Goal 7's done-when). This suite is the structural check: it loads every
// calculator's rows through its module's `listRows()` loader and the seed +
// wiki-mmg methods the recorded harvest fixtures produce, then fails when a
// calculator row and a method share a wiki page, or an output item + skill
// pair. The comparison is offline and structural: a shared page is compared
// by its canonical title (the string both sides store — methods.wiki_page and
// each calculator row's cited page; the harvest resolves the numeric page id
// beside it at harvest time, which the recorded fixtures leave null), and an
// item by its collapsed catalogue name, the one identity every side carries
// (the machines' and smithing's data files state names, not ids).

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/wikiBucket', () => ({
  fetchAllRows: jest.fn(),
  buildQuery: jest.fn(),
  API_URL: 'https://example.invalid'
}));
// Harvest completions trigger a background pending-titles pass through the
// real wiki client — answer it from this stub instead of the network.
jest.mock('axios', () => {
  const get = jest.fn().mockResolvedValue({ data: { query: { pages: [] } } });
  const client = { get };
  return { __esModule: true, default: { get, create: () => client }, get, create: () => client };
});

const { getAll } = require('../src/models/database');
const inventionMachines = require('../src/services/inventionMachines');
const smithingProfit = require('../src/services/smithingProfit');
const farmingSeedHarvest = require('../src/services/farmingSeedHarvest');
const dropHarvest = require('../src/services/dropHarvest');
const archaeologyHarvest = require('../src/services/archaeologyHarvest');
const disassemblyHarvest = require('../src/services/disassemblyHarvest');
const archaeologyDisassembly = require('../src/services/archaeologyDisassembly');
const firemakingProfit = require('../src/services/firemakingProfit');
const wikiHarvest = require('../src/services/wikiHarvest');
const methodsSeed = require('../src/services/methodsSeed');
const { decodeWikiPageFromUrl } = methodsSeed;
const wikiTitles = require('../src/services/wikiTitles');
const { fetchAllRows } = require('../src/services/wikiBucket');

// Harvest completions schedule the debounced pending-titles pass; cancel it so
// no pass fires after Jest tears the environment down.
afterAll(() => wikiTitles.cancelPendingTitlesResolution());

// --- The recorded fixture set ------------------------------------------------
//
// The same recordings the area's own suites use: the money making guide rows
// the methods harvest imports, the infobox_seed rows the farming store holds
// and the King Black Dragon dropsline rows the drops store holds.

const MMG_ROWS = require('./fixtures/mmg-abyssal-beasts.json');
const FARMING_ROWS = require('./fixtures/farming-seeds.json').rows;
const KBD_ROWS = require('./fixtures/dropsline-kbd.json');

// The monster row behind the recorded drop lines, as the lines state the page
// themselves ("Dropped from": "King Black Dragon#Members", "Drop level": 276).
// King Black Dragon states no Slayer level, so its drops row carries no skill
// — nothing to pair an output item with, exactly as the calculator gates it.
const KBD_MONSTER_ROWS = [
  {
    page_name: 'King Black Dragon',
    version_anchor: 'Members',
    name: 'King Black Dragon',
    combat_level: 276,
    life_points: null,
    slayer_category: [],
    slayer_level: null
  }
];

// --- The two structural comparisons ------------------------------------------
//
// Each collision entry names both sides — the calculator row and the method —
// because the failure message is what an agent or reviewer acts on.

function normalizeText(value) {
  return String(value === null || value === undefined ? '' : value)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function parseJsonArray(text) {
  if (!text) return [];
  try {
    const parsed = typeof text === 'string' ? JSON.parse(text) : text;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// A method's page key: the stored title when the harvest wrote one (its wiki
// rows), else the title decoded from the seed's stored wiki_url — a seed
// stores the URL alone and methods.wiki_page stays null for it. Underscores
// fold to spaces, so both spellings of one title meet one key.
function methodPageKey(method) {
  const page = method.wiki_page || decodeWikiPageFromUrl(method.wiki_url);
  return normalizeText(page).replace(/_/g, ' ');
}

// A calculator row's page key, folded the same way.
function calculatorPageKey(row) {
  return normalizeText(row.wiki_page).replace(/_/g, ' ');
}

// A calculator row and a method citing the same wiki page: the page-id check.
// The method side's title is its stored wiki_page, or the one decoded from its
// stored wiki_url when the column is unset (every seed row).
function findPageCollisions(calculatorRows, methodRows) {
  const byPage = new Map();
  for (const method of methodRows) {
    const page = methodPageKey(method);
    if (page) byPage.set(page, method);
  }
  const collisions = [];
  for (const row of calculatorRows) {
    const page = calculatorPageKey(row);
    const method = page ? byPage.get(page) : null;
    if (!method) continue;
    collisions.push({
      check: 'wiki page',
      calculator: `${row.calculator} row "${row.label}"`,
      calculator_wiki_page: row.wiki_page,
      method: `${method.source} method "${method.name}" (slug ${method.slug}, skill ${method.skill || 'none'})`,
      method_wiki_page: method.wiki_page || decodeWikiPageFromUrl(method.wiki_url)
    });
  }
  return collisions;
}

// A calculator row and a method producing the same item under the same skill.
// A row with no skill pairs nothing (there is no pair to share); the same
// item under a different skill is two money-makers, not a duplicate — the
// machine's Invention-driven conversion and the player's hand-driven method.
function findItemSkillCollisions(calculatorRows, methodRows) {
  const byPair = new Map();
  for (const method of methodRows) {
    const skill = normalizeText(method.skill);
    if (!skill) continue;
    for (const output of parseJsonArray(method.outputs)) {
      const name = normalizeText(output && output.name);
      if (name) byPair.set(`${name} \u0000 ${skill}`, method);
    }
  }
  const collisions = [];
  for (const row of calculatorRows) {
    const skill = normalizeText(row.skill);
    if (!skill) continue;
    for (const output of row.outputs || []) {
      const name = normalizeText(output && output.name);
      if (!name) continue;
      const method = byPair.get(`${name} \u0000 ${skill}`);
      if (!method) continue;
      collisions.push({
        check: 'output item + skill',
        calculator: `${row.calculator} row "${row.label}"`,
        calculator_output: output.name,
        calculator_skill: row.skill,
        method: `${method.source} method "${method.name}" (slug ${method.slug})`,
        method_output: output.name,
        method_skill: method.skill
      });
    }
  }
  return collisions;
}

// The money-maker calculators' rows, each through its own loader.
function calculatorRows() {
  return [
    ...inventionMachines.listRows(),
    ...smithingProfit.listRows(),
    ...farmingSeedHarvest.listRows(),
    ...dropHarvest.listRows(),
    ...archaeologyHarvest.listRows(),
    ...disassemblyHarvest.listRows(),
    ...archaeologyDisassembly.listRows(),
    ...firemakingProfit.listRows()
  ];
}

// --- Building the fixture set ------------------------------------------------

beforeAll(async () => {
  fetchAllRows.mockImplementation(async (table) => {
    if (table === 'money_making_guide') return MMG_ROWS;
    if (table === 'infobox_seed') return FARMING_ROWS;
    if (table === 'infobox_monster') return KBD_MONSTER_ROWS;
    if (table === 'dropsline') return KBD_ROWS;
    return []; // recipe: the fixture set is seed + wiki-mmg only
  });

  // The methods the fixtures produce: the built-in seeds, then the harvest's
  // wiki-mmg rows, in the app's own services — no HTTP, no live wiki.
  await methodsSeed.ensureSeeded();
  await wikiHarvest.runMethodsHarvest();
  await farmingSeedHarvest.runFarmingSeedHarvest();
  await dropHarvest.runDropHarvest();
});

describe('the fixture set is really there', () => {
  it('produced seed and wiki-mmg methods and filled the recorded stores', () => {
    const methods = getAll(
      "SELECT slug, name, skill, source, outputs, wiki_page, wiki_url FROM methods WHERE source IN ('seed', 'wiki-mmg')"
    );
    const sources = new Map();
    for (const row of methods) {
      sources.set(row.source, (sources.get(row.source) || 0) + 1);
    }
    expect(sources.get('seed')).toBe(25);
    expect(sources.get('wiki-mmg')).toBe(MMG_ROWS.length);

    // The page check's input resolves for every method: the harvest writes
    // wiki_page on its rows, and a seed stores the URL alone, so its title
    // decodes from wiki_url — all 25 seeds included.
    expect(methods.filter((row) => row.source === 'seed')).toHaveLength(25);
    for (const row of methods) {
      expect(methodPageKey(row)).not.toBe('');
    }

    // The farming and drops stores hold the recorded rows; the archaeology,
    // disassembly and archaeology-disassembly stores have no recorded fixture
    // yet, so their loaders answer empty — exercised, and honestly empty
    // rather than skipped.
    expect(farmingSeedHarvest.listRows().length).toBe(FARMING_ROWS.length);
    expect(dropHarvest.listRows()).toHaveLength(1);
    expect(Array.isArray(archaeologyHarvest.listRows())).toBe(true);
    expect(Array.isArray(disassemblyHarvest.listRows())).toBe(true);
    expect(Array.isArray(archaeologyDisassembly.listRows())).toBe(true);
  });

  it('loads every calculator\'s rows in the shared shape', () => {
    const rows = calculatorRows();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(typeof row.calculator).toBe('string');
      expect(typeof row.label).toBe('string');
      expect(row.wiki_page === null || typeof row.wiki_page === 'string').toBe(true);
      expect(row.skill === null || typeof row.skill === 'string').toBe(true);
      expect(Array.isArray(row.outputs)).toBe(true);
      for (const output of row.outputs) {
        expect(typeof output.name).toBe('string');
      }
    }
    // The static calculators are covered whole: every machine and every
    // transcribed smithing row is in the checked set.
    const byCalculator = new Map();
    for (const row of rows) {
      byCalculator.set(row.calculator, (byCalculator.get(row.calculator) || 0) + 1);
    }
    expect(byCalculator.get('machines')).toBe(inventionMachines.listMachines().length);
    const smithingRows = smithingProfit.metals().reduce(
      (sum, metal) => sum + smithingProfit.getRows(metal).length,
      0
    );
    expect(byCalculator.get('smithing')).toBe(smithingRows);
    // The firemaking transcription is covered whole: its loader serves the
    // data file's rows minus only the row whose output Methods already
    // features (the infernal magic incense sticks seed — the METHODS_OUTPUTS
    // complement rule), and never a row more or less. The burning-logs and
    // cremation rows produce no item, so they ride in the checked set with
    // an empty outputs list.
    const firemakingDataRows = firemakingProfit
      .tables()
      .flatMap((table) => firemakingProfit.getRows(table));
    const firemakingDropped = firemakingDataRows.filter(
      (row) =>
        (row.ashed_stick && firemakingProfit.METHOD_OUTPUTS.includes(row.ashed_stick)) ||
        (row.herbed_stick && firemakingProfit.METHOD_OUTPUTS.includes(row.herbed_stick))
    ).length;
    expect(firemakingDropped).toBe(1);
    expect(byCalculator.get('firemaking')).toBe(firemakingDataRows.length - firemakingDropped);
    // The drops row is the recorded page, and carries no Slayer skill — the
    // recorded monster states no Slayer level for it.
    const dropsRow = rows.find((row) => row.calculator === 'drops');
    expect(dropsRow.wiki_page).toBe('King Black Dragon');
    expect(dropsRow.skill).toBe(null);
    expect(dropsRow.outputs.map((output) => output.name).sort()).toEqual([
      'Blood rune',
      'Death rune',
      'Dragon Rider gloves',
      'Law rune'
    ]);
  });
});

describe('no money-maker calculator duplicates a Methods row', () => {
  it('shares no wiki page with any seed or wiki-mmg method', () => {
    const methods = getAll(
      "SELECT slug, name, skill, source, outputs, wiki_page, wiki_url FROM methods WHERE source IN ('seed', 'wiki-mmg')"
    );
    expect(findPageCollisions(calculatorRows(), methods)).toEqual([]);
  });

  it('shares no output item + skill pair with any seed or wiki-mmg method', () => {
    const methods = getAll(
      "SELECT slug, name, skill, source, outputs, wiki_page, wiki_url FROM methods WHERE source IN ('seed', 'wiki-mmg')"
    );
    expect(findItemSkillCollisions(calculatorRows(), methods)).toEqual([]);
  });
});

describe('the comparator bites', () => {
  // A method inserted into the fixture set citing a page a calculator row
  // cites (the acceptance's mutation, fed to the comparator directly).
  const smithingRow = {
    calculator: 'smithing',
    label: 'Bronze full helm',
    wiki_page: 'Module:Smithing profit calculator',
    skill: 'Smithing',
    outputs: [{ name: 'Bronze full helm' }]
  };
  const methodOnThatPage = {
    source: 'wiki-mmg',
    slug: 'mmg-smithing-profit-calculator',
    name: 'Smithing profit calculator',
    skill: 'Smithing',
    outputs: JSON.stringify([{ id: 1, name: 'Bronze full helm', quantity: 1 }]),
    wiki_page: 'Module:Smithing profit calculator'
  };

  it('flags a shared wiki page, naming both sides', () => {
    const collisions = findPageCollisions([smithingRow], [methodOnThatPage]);
    expect(collisions).toHaveLength(1);
    expect(collisions[0]).toMatchObject({
      check: 'wiki page',
      calculator: 'smithing row "Bronze full helm"',
      method: expect.stringContaining('mmg-smithing-profit-calculator')
    });
  });

  it('flags a seed-shaped method citing a calculator page through its wiki_url', () => {
    // Seed rows store the URL alone (methods.wiki_page stays null for them),
    // so the comparator decodes the title from the URL: the recorded
    // alchemiser row meets a seed citing the Alchemiser page.
    const alchemiserRow = inventionMachines.listRows().find((row) => row.label === 'Alchemiser');
    const seedOnThatPage = {
      source: 'seed',
      slug: 'seed-on-the-alchemiser-page',
      name: 'A seed citing the machine page',
      skill: 'Invention',
      outputs: JSON.stringify([{ id: 1, name: 'Something', quantity: 1 }]),
      wiki_page: null,
      wiki_url: 'https://runescape.wiki/w/Alchemiser'
    };
    const collisions = findPageCollisions([alchemiserRow], [seedOnThatPage]);
    expect(collisions).toHaveLength(1);
    expect(collisions[0]).toMatchObject({
      check: 'wiki page',
      calculator: 'machines row "Alchemiser"',
      calculator_wiki_page: 'Alchemiser',
      method_wiki_page: 'Alchemiser'
    });
  });

  it('flags a shared output item + skill pair, naming both sides', () => {
    const collisions = findItemSkillCollisions([smithingRow], [methodOnThatPage]);
    expect(collisions).toHaveLength(1);
    expect(collisions[0]).toMatchObject({
      check: 'output item + skill',
      calculator_output: 'Bronze full helm',
      calculator_skill: 'Smithing',
      method_output: 'Bronze full helm',
      method_skill: 'Smithing'
    });
  });

  it('does not flag the same item under a different skill', () => {
    // The live near-miss: the seed "Guam potion (unfinished)" (Herblore) and
    // the partial potion producer's same-named output (Invention) are two
    // money-makers — the player's hands versus the machine.
    const machineRow = {
      calculator: 'machines',
      label: 'Partial potion producer',
      wiki_page: 'Partial potion producer',
      skill: 'Invention',
      outputs: [{ name: 'Guam potion (unfinished)' }]
    };
    const seedRow = {
      source: 'seed',
      slug: 'guam-potion-unfinished',
      name: 'Guam potion (unfinished)',
      skill: 'Herblore',
      outputs: JSON.stringify([{ id: 91, name: 'Guam potion (unfinished)', quantity: 1 }]),
      wiki_page: 'Money making guide/Making guam potions'
    };
    expect(findItemSkillCollisions([machineRow], [seedRow])).toEqual([]);
  });
});
