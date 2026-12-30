const { useThrowawayDataDir } = require('./setup');

// Throwaway database before the app is required (see setup.js).
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The calculators price their figures on the live feed (issue #1514): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloopMock = require('./weirdgloopMock');
const machines = require('../src/data/invention-machines.json');

// Deterministic clock: the catalogue mock was fetched at 00:00, the request
// runs five minutes later.
const NOW = Date.parse('2026-12-18T00:05:00Z');

describe('GET /api/calculators/alchemiser', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('computes per-item and per-hour profit from the documented constants', async () => {
    const res = await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 1342 })
      .expect(200);

    // Rune sword: high alch 12,480, bought at its guide price 18,724 (the
    // recorded feed has no trade of it, nor of the runes — all on the guide
    // price, saying so); nature 214, fire 4.
    expect(res.body.item).toMatchObject({ id: 1342, name: 'Rune sword' });
    expect(res.body.high_alch).toEqual({ value: 12480, kind: 'wiki-stated' });
    expect(res.body.ge_price).toMatchObject({
      value: 18724,
      kind: 'guide',
      guide_price: 18724,
      age_seconds: 300
    });
    expect(res.body.nature_rune).toMatchObject({ id: 562, value: 214, kind: 'guide', age_seconds: 300 });
    expect(res.body.fire_rune).toMatchObject({ id: 554, value: 4 });
    expect(res.body.price_basis).toMatchObject({ basis: 'guide', counts: { guide: 3 } });

    // 65 charges/hour over 8 items/hour = 8.125 charges per item.
    expect(res.body.charges.per_item).toBe(8.125);
    expect(res.body.charges.per_hour).toBe(65);
    expect(res.body.charges.items_per_hour).toBe(8);
    expect(res.body.charges.cost).toBe(162.5); // 8.125 x 20 gp default
    expect(res.body.charges.cost_kind).toBe('wiki-stated');
    expect(res.body.charges.wiki_stated_cost_per_item).toBe(161.9);

    expect(res.body.costs).toEqual({
      item: 18724,
      nature: 214,
      fire: 20, // 5 fire runes at 4 gp
      charges: 162.5,
      total: 19120.5
    });
    expect(res.body.profit_per_item).toBe(-6640.5);
    expect(res.body.profit_per_hour).toBe(-53124);
    expect(res.body.profit_kind).toBe('live-computed');
    expect(res.body.machine_usable).toBe(true);
    expect(res.body.warnings).toEqual([]);
    expect(res.body.wiki).toEqual({
      page: 'Alchemiser',
      url: 'https://runescape.wiki/w/Alchemiser',
      accessed: '2026-12-18'
    });
  });

  it('defaults the charge cost and reports a supplied one as user-entered', async () => {
    const defaulted = await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 1342 })
      .expect(200);
    expect(defaulted.body.charges.cost_kind).toBe('wiki-stated');

    const supplied = await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 1342, charge_cost: '0' })
      .expect(200);
    expect(supplied.body.charges.cost_kind).toBe('user-entered');
    expect(supplied.body.charges.cost).toBe(0);
    expect(supplied.body.profit_per_item).toBe(12480 - 18724 - 234);

    const fractional = await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 1342, charge_cost: '19.5' })
      .expect(200);
    expect(fractional.body.charges.cost).toBe(158.44); // 8.125 x 19.5, rounded
  });

  it('flags an item above the alchemiser’s 500,000 gp Grand Exchange cap', async () => {
    const res = await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 4151 }) // Abyssal whip, GE price 1,523,456
      .expect(200);
    expect(res.body.machine_usable).toBe(false);
    expect(res.body.warnings[0]).toMatch(/500000/);
  });

  it('rejects a malformed itemId with 400', async () => {
    for (const query of [{}, { itemId: 'abc' }, { itemId: '1.5' }, { itemId: '0' }, { itemId: '-3' }]) {
      const res = await request(app).get('/api/calculators/alchemiser').query(query).expect(400);
      expect(res.body.error.status).toBe(400);
    }
  });

  it('rejects a malformed charge cost with 400', async () => {
    for (const chargeCost of ['abc', '-1', '1.2.3']) {
      const res = await request(app)
        .get('/api/calculators/alchemiser')
        .query({ itemId: 1342, charge_cost: chargeCost })
        .expect(400);
      expect(res.body.error.status).toBe(400);
    }
  });

  it('answers 404 for an item the catalogue does not know', async () => {
    const res = await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 999999 })
      .expect(404);
    expect(res.body.error.status).toBe(404);
  });

  it('answers 422 for an item with no High Alch value', async () => {
    const res = await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 995 }) // Coins: highalch 0
      .expect(422);
    expect(res.body.error.message).toMatch(/High Alch/);
  });

  it('answers 422 when the item has no Grand Exchange price', async () => {
    const catalogue = [
      ...weirdgloopMock.FIXTURE_ITEMS,
      { id: 1, name: 'Unpriced thing', highalch: 100, price: null, members: false }
    ];
    weirdgloopMock.getItemMapping.mockResolvedValueOnce(catalogue);
    weirdgloopMock.getItemIndexCached.mockReturnValueOnce(weirdgloopMock.buildIndex(catalogue));
    const res = await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 1 })
      .expect(422);
    expect(res.body.error.message).toMatch(/price/i);
  });

  it('answers 422 when a rune price is missing', async () => {
    weirdgloopMock.getItemMapping.mockResolvedValueOnce(
      weirdgloopMock.FIXTURE_ITEMS.filter((item) => item.id !== 562)
    );
    const res = await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 1342 })
      .expect(422);
    expect(res.body.error.message).toMatch(/rune/i);
  });

  it('maps an upstream failure to 502', async () => {
    const upstreamError = Object.assign(new Error('upstream down'), { request: {} });
    weirdgloopMock.getItemMapping.mockRejectedValueOnce(upstreamError);
    const res = await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 1342 })
      .expect(502);
    expect(res.body.error.status).toBe(502);
  });

  it('keeps the documented constants internally consistent and attributed', () => {
    const machine = machines.alchemiser;
    expect(machine.itemsPerHour).toBe(8);
    expect(machine.machineChargesPerHour).toBe(65);
    expect(machine.natureRunesPerItem).toBe(1);
    expect(machine.fireRunesPerItem).toBe(5);
    expect(machine.maxGePrice).toBe(500000);
    // 8 items/hour x 8.125 charges = the 65 charges/hour the wiki documents.
    expect(machine.itemsPerHour * (machine.machineChargesPerHour / machine.itemsPerHour)).toBe(
      machine.machineChargesPerHour
    );
    expect(machine.wikiUrl).toBe('https://runescape.wiki/w/Alchemiser');
    expect(machine.accessed).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('states what it does not cover, like every calculator route', async () => {
    const res = await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 1342 })
      .expect(200);
    expect(Array.isArray(res.body.not_covered)).toBe(true);
    expect(res.body.not_covered.length).toBeGreaterThan(0);
    for (const note of res.body.not_covered) {
      expect(typeof note).toBe('string');
    }
    // The page's own statement of the machine's limits, served from the route.
    expect(res.body.not_covered).toContain(
      'Alchemiser mk. II (108 Invention, no fire runes, a different charge cost).'
    );
  });
});

describe('GET /api/calculators/machines not_covered', () => {
  it('carries the list\'s limits like the other calculator routes', async () => {
    const res = await request(app).get('/api/calculators/machines').expect(200);
    expect(Array.isArray(res.body.not_covered)).toBe(true);
    expect(res.body.not_covered.length).toBeGreaterThan(0);
    for (const note of res.body.not_covered) {
      expect(typeof note).toBe('string');
    }
    // The list prices nothing: that is the first thing it does not cover.
    expect(res.body.not_covered[0]).toContain('prices nothing');
  });

  it('carries the single machine answer\'s limits too', async () => {
    const res = await request(app).get('/api/calculators/machines/plank-maker').expect(200);
    expect(Array.isArray(res.body.not_covered)).toBe(true);
    expect(res.body.not_covered.length).toBeGreaterThan(0);
    for (const note of res.body.not_covered) {
      expect(typeof note).toBe('string');
    }
  });
});

describe('GET /api/calculators/machines/:machine', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
  });
  afterEach(() => jest.restoreAllMocks());

  it('returns 11 conversions for plank-maker', async () => {
    const res = await request(app).get('/api/calculators/machines/plank-maker').expect(200);
    expect(res.body.conversions).toHaveLength(11);
  });
  it('returns 11 conversions for hide-tanner', async () => {
    const res = await request(app).get('/api/calculators/machines/hide-tanner').expect(200);
    expect(res.body.conversions).toHaveLength(11);
  });
  it('returns 19 conversions for partial-potion-producer with vial of water', async () => {
    const res = await request(app).get('/api/calculators/machines/partial-potion-producer').expect(200);
    expect(res.body.conversions).toHaveLength(19);
    expect(res.body.secondary_input).toBe('Vial of water');
  });
  it('ranks conversions by profit_per_hour with unknowns last', async () => {
    const res = await request(app).get('/api/calculators/machines/partial-potion-producer').expect(200);
    const profits = res.body.conversions.map((c) => c.profit_per_hour);
    const known = profits.filter((p) => p !== null);
    expect(known.length).toBeGreaterThan(0);
    expect(known).toEqual([...known].sort((a, b) => b - a));
    const firstNull = profits.findIndex((p) => p === null);
    if (firstNull !== -1) {
      expect(profits.slice(firstNull).every((p) => p === null)).toBe(true);
    }
  });
  it('validates charge_cost', async () => {
    const supplied = await request(app)
      .get('/api/calculators/machines/plank-maker')
      .query({ charge_cost: '0' })
      .expect(200);
    expect(supplied.body.conversions[0].charges.cost_kind).toBe('user-entered');
    const bad = await request(app)
      .get('/api/calculators/machines/plank-maker')
      .query({ charge_cost: 'abc' })
      .expect(400);
    expect(bad.body.error.status).toBe(400);
  });
  it('answers 404 for an unknown machine', async () => {
    await request(app).get('/api/calculators/machines/nope').expect(404);
  });

  // An unknown cost component is an honest unknown, never a fabricated 0
  // folded into the total (#256, #377): the vial is not free, its price is
  // unknown, so the secondary and total cost figures must not be numbers.
  it('nulls profit, the secondary and total cost when the secondary input is unpriced', async () => {
    weirdgloopMock.getItemMapping.mockResolvedValueOnce(
      weirdgloopMock.FIXTURE_ITEMS.map((item) =>
        item.id === 227 ? { ...item, price: null } : item
      )
    );
    const res = await request(app)
      .get('/api/calculators/machines/partial-potion-producer')
      .expect(200);
    const guam = res.body.conversions.find((c) => c.input && c.input.name === 'Clean guam');
    expect(guam.prices_known).toBe(false);
    expect(guam.profit_per_item).toBeNull();
    expect(guam.profit_per_hour).toBeNull();
    expect(guam.secondary_input).toBeNull();
    expect(guam.costs.secondary).toBeNull();
    expect(guam.costs.total).toBeNull();
    // The input, charges and output sides are still known and stay figures.
    expect(guam.costs.input).toBe(474);
    expect(guam.costs.charges).toEqual(expect.any(Number));
    expect(guam.costs.tax).toBe(17);
  });

  // The same fabrication with the output price unknown: the sale tax cannot be
  // computed, so the tax and the total that includes it are unknown too.
  it('nulls the tax and total cost when the output price is unknown', async () => {
    weirdgloopMock.getItemMapping.mockResolvedValueOnce(
      weirdgloopMock.FIXTURE_ITEMS.map((item) => (item.id === 91 ? { ...item, price: null } : item))
    );
    const res = await request(app)
      .get('/api/calculators/machines/partial-potion-producer')
      .expect(200);
    const guam = res.body.conversions.find((c) => c.input && c.input.name === 'Clean guam');
    expect(guam.prices_known).toBe(false);
    expect(guam.costs.tax).toBeNull();
    expect(guam.costs.total).toBeNull();
    // Everything that does not depend on the output price is still a figure.
    expect(guam.costs.input).toBe(474);
    expect(guam.costs.secondary).toBe(20);
    expect(guam.costs.charges).toEqual(expect.any(Number));
  });

  it('keeps a fully-priced conversion’s costs a complete, consistent sum', async () => {
    const res = await request(app)
      .get('/api/calculators/machines/partial-potion-producer')
      .expect(200);
    const guam = res.body.conversions.find((c) => c.input && c.input.name === 'Clean guam');
    expect(guam.prices_known).toBe(true);
    expect(guam.costs.input).toBe(474);
    expect(guam.costs.secondary).toBe(20);
    expect(guam.costs.tax).toBe(17); // 2% of 882, rounded down
    expect(guam.costs.total).toBe(
      guam.costs.input + guam.costs.secondary + guam.costs.charges + guam.costs.tax
    );
    expect(guam.profit_per_item).toBe(882 - guam.costs.total);
  });
  it('maps an upstream failure to 502', async () => {
    weirdgloopMock.getItemMapping.mockRejectedValueOnce(Object.assign(new Error('upstream down'), { request: {} }));
    const res = await request(app).get('/api/calculators/machines/plank-maker').expect(502);
    expect(res.body.error.status).toBe(502);
  });
});

describe('GET /api/calculators/smithing with a 0 catalogue price', () => {
  it('answers no fabricated profit when the bar price is the 0 sentinel', async () => {
    weirdgloopMock.getItemMapping.mockResolvedValueOnce([
      { id: 5001, name: 'Bronze bar', examine: 'It is a bar.', members: false, icon: null, highalch: 60, lowalch: 40, limit: null, value: 100, price: 0, volume: null },
      { id: 5002, name: 'Bronze sword', examine: 'A razor sharp sword.', members: false, icon: null, highalch: 400, lowalch: 180, limit: null, value: 300, price: 800, volume: null }
    ]);
    const res = await request(app)
      .get('/api/calculators/smithing')
      .query({ metal: 'bronze' })
      .expect(200);
    // 0 is the catalogue's "no price" encoding, so the bar is unknown and no
    // row may rank as priced with a profit folded from the free bar.
    expect(res.body.rows.every((r) => r.prices_known === false)).toBe(true);
    const sword = res.body.rows.find((r) => r.name === 'Bronze sword');
    expect(sword).toBeDefined();
    expect(sword.unpriced_reason).toBe('bar price unknown');
    expect(sword.profit_per_item).toBeNull();
    expect(sword.profit_per_xp).toBeNull();
  });
});

describe('GET /api/calculators/machines/:machine with a 0 catalogue price', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
  });
  afterEach(() => jest.restoreAllMocks());

  // 0 is the catalogue's "no price" encoding (the live feed's own rule,
  // #1129/#1140), never a free item: an input priced at the sentinel must
  // not drop its cost from the total and inflate the conversion's profit
  // (#1280), the same fabrication the smithing rows shed in #1271.
  it('answers the honest unpriced shape when the input price is the 0 sentinel', async () => {
    weirdgloopMock.getItemMapping.mockResolvedValueOnce(
      weirdgloopMock.FIXTURE_ITEMS.map((item) => (item.id === 249 ? { ...item, price: 0 } : item))
    );
    const res = await request(app)
      .get('/api/calculators/machines/partial-potion-producer')
      .expect(200);
    const guam = res.body.conversions.find((c) => c.input && c.input.name === 'Clean guam');
    expect(guam).toBeDefined();
    expect(guam.prices_known).toBe(false);
    expect(guam.input.price).toBeNull();
    expect(guam.costs.input).toBeNull();
    expect(guam.costs.total).toBeNull();
    expect(guam.profit_per_item).toBeNull();
    expect(guam.profit_per_hour).toBeNull();
    // The output's sale is still priced, so its tax stays a figure, and the
    // output and secondary sides keep theirs.
    expect(guam.costs.tax).toBe(17);
    expect(guam.costs.secondary).toBe(20);
    expect(guam.costs.charges).toEqual(expect.any(Number));
  });

  // A 0 output price must not make the sale's tax known and fabricate a full
  // loss (0 - totalCost, #1280): with no sale price there is no tax and no
  // profit figure, only the honest unknown.
  it('answers the honest unpriced shape when the output price is the 0 sentinel', async () => {
    weirdgloopMock.getItemMapping.mockResolvedValueOnce(
      weirdgloopMock.FIXTURE_ITEMS.map((item) => (item.id === 91 ? { ...item, price: 0 } : item))
    );
    const res = await request(app)
      .get('/api/calculators/machines/partial-potion-producer')
      .expect(200);
    const guam = res.body.conversions.find((c) => c.input && c.input.name === 'Clean guam');
    expect(guam).toBeDefined();
    expect(guam.prices_known).toBe(false);
    expect(guam.output.price).toBeNull();
    expect(guam.costs.tax).toBeNull();
    expect(guam.costs.total).toBeNull();
    expect(guam.profit_per_item).toBeNull();
    expect(guam.profit_per_hour).toBeNull();
    // Everything that does not depend on the output price is still a figure.
    expect(guam.costs.input).toBe(474);
    expect(guam.costs.secondary).toBe(20);
    expect(guam.costs.charges).toEqual(expect.any(Number));
    // The existing null-profit sort keeps the unpriced conversion last.
    const profits = res.body.conversions.map((c) => c.profit_per_hour);
    expect(profits[profits.length - 1]).toBeNull();
  });
});
