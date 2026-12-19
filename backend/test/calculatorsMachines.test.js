const { useThrowawayDataDir } = require('./setup');

// Throwaway database before the app is required (see setup.js).
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloopMock = require('./weirdgloopMock');
const machines = require('../src/data/invention-machines.json');
const inventionMachines = require('../src/services/inventionMachines');

// Deterministic clock: the catalogue mock was fetched at 00:00, the request
// runs five minutes later.
const NOW = Date.parse('2026-12-18T00:05:00Z');

// The catalogue with the given items replaced by name, so a test can supply
// the wiki's own prices for a machine's inputs and outputs.
function catalogueWith(items) {
  const names = new Set(items.map((item) => item.name.toLowerCase()));
  return [
    ...weirdgloopMock.FIXTURE_ITEMS.filter((item) => !names.has(item.name.toLowerCase())),
    ...items
  ];
}

function priced(id, name, price) {
  return { id, name, price, highalch: 1, members: true, icon: null };
}

describe('Invention machine conversion calculators', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('documents each machine’s verified constants and every conversion pair', () => {
    expect(machines.alchemiser.inventionLevel).toBe(72);

    const plankMaker = machines['plank-maker'];
    expect(plankMaker).toMatchObject({
      name: 'Plank maker',
      wikiUrl: 'https://runescape.wiki/w/Plank_maker_(machine)',
      accessed: '2026-12-19',
      inventionLevel: 99,
      itemsPerHour: 13,
      machineChargesPerHour: 225,
      wikiStatedChargeCostPerItemGp: 344.8
    });
    expect(plankMaker.conversions).toHaveLength(11);
    expect(plankMaker.conversions).toEqual(
      expect.arrayContaining([{ input: 'Mahogany logs', output: 'Mahogany plank' }])
    );

    const hideTanner = machines['hide-tanner'];
    expect(hideTanner).toMatchObject({
      name: 'Automatic hide tanner',
      wikiUrl: 'https://runescape.wiki/w/Automatic_hide_tanner',
      accessed: '2026-12-19',
      inventionLevel: 93,
      itemsPerHour: 45,
      machineChargesPerHour: 225,
      wikiStatedChargeCostPerItemGp: 99.6
    });
    expect(hideTanner.conversions).toHaveLength(11);
    expect(hideTanner.conversions).toEqual(
      expect.arrayContaining([{ input: 'Green dragonhide', output: 'Green dragon leather' }])
    );

    const potionProducer = machines['potion-producer'];
    expect(potionProducer).toMatchObject({
      name: 'Partial potion producer',
      wikiUrl: 'https://runescape.wiki/w/Partial_potion_producer',
      accessed: '2026-12-19',
      inventionLevel: 90,
      itemsPerHour: 13,
      machineChargesPerHour: 75,
      wikiStatedChargeCostPerItemGp: 114.9,
      secondaryInput: { name: 'Vial of water', perItem: 1 }
    });
    expect(potionProducer.conversions).toHaveLength(19);
    expect(potionProducer.conversions).toEqual(
      expect.arrayContaining([{ input: 'Clean guam', output: 'Guam potion (unfinished)' }])
    );
  });

  it('pins chargesPerItem from the hourly charge budget for every machine', () => {
    expect(inventionMachines.getMachine('plank-maker').chargesPerItem).toBe(225 / 13);
    expect(inventionMachines.getMachine('hide-tanner').chargesPerItem).toBe(5);
    expect(inventionMachines.getMachine('potion-producer').chargesPerItem).toBe(75 / 13);
    // Slugs fold case, spaces and underscores.
    expect(inventionMachines.getMachine('Plank maker').id).toBe('plank-maker');
    expect(inventionMachines.getMachine('nope')).toBeNull();
  });

  it('reproduces the wiki’s mahogany plank number at the default 20 gp per charge', async () => {
    weirdgloopMock.getItemMapping.mockResolvedValueOnce(
      catalogueWith([
        priced(1, 'Mahogany logs', 372),
        priced(2, 'Mahogany plank', 993)
      ])
    );

    const res = await request(app).get('/api/calculators/machines/plank-maker').expect(200);
    expect(res.body.machine).toMatchObject({
      id: 'plank-maker',
      name: 'Plank maker',
      invention_level: 99,
      items_per_hour: 13,
      machine_charges_per_hour: 225
    });
    expect(res.body.machine.wiki).toEqual({
      page: 'Plank maker',
      url: 'https://runescape.wiki/w/Plank_maker_(machine)',
      accessed: '2026-12-19'
    });

    const mahogany = res.body.conversions.find((entry) => entry.input.name === 'Mahogany logs');
    // 13 x (993 - 372 - (225/13) x 20).
    expect(mahogany.profit_per_hour).toBe(3573);
    expect(mahogany.profit_per_item).toBe(274.85);
    expect(mahogany.profit_kind).toBe('live-computed');
    expect(mahogany.prices_known).toBe(true);
    expect(mahogany.rank).toBe(1);
    expect(mahogany.charges).toMatchObject({
      per_item: 225 / 13,
      per_hour: 225,
      items_per_hour: 13,
      cost: 346.15,
      cost_kind: 'wiki-stated',
      wiki_stated_cost_per_item: { value: 344.8, kind: 'wiki-stated' }
    });
    expect(mahogany.costs).toEqual({
      input: 372,
      secondary: 0,
      charges: 346.15,
      total: 718.15
    });
    // Every price figure carries its kind and age.
    expect(mahogany.input).toMatchObject({
      id: 1,
      price: 372,
      kind: 'guide price (daily)',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: 300
    });
    expect(mahogany.output).toMatchObject({ id: 2, price: 993, kind: 'guide price (daily)' });
    expect(res.body.not_covered.join(' ')).toMatch(/#72/);
    expect(res.body.not_covered.join(' ')).toMatch(/19\.9 gp/);
  });

  it('reproduces the wiki’s green dragonhide number at the default 20 gp per charge', async () => {
    weirdgloopMock.getItemMapping.mockResolvedValueOnce(
      catalogueWith([
        priced(3, 'Green dragonhide', 606),
        priced(4, 'Green dragon leather', 922)
      ])
    );

    const res = await request(app).get('/api/calculators/machines/hide-tanner').expect(200);
    expect(res.body.machine.invention_level).toBe(93);
    const green = res.body.conversions.find((entry) => entry.input.name === 'Green dragonhide');
    // 45 x (922 - 606 - 5 x 20).
    expect(green.profit_per_hour).toBe(9720);
    expect(green.charges.cost).toBe(100);
    expect(green.charges.wiki_stated_cost_per_item).toEqual({ value: 99.6, kind: 'wiki-stated' });
    expect(res.body.not_covered.join(' ')).toMatch(/sale tax|trade tariff/);
  });

  it('prices the potion producer’s vial of water as a secondary input', async () => {
    weirdgloopMock.getItemMapping.mockResolvedValueOnce(
      catalogueWith([
        priced(5, 'Clean guam', 279),
        priced(6, 'Guam potion (unfinished)', 572),
        priced(7, 'Vial of water', 18)
      ])
    );

    const res = await request(app).get('/api/calculators/machines/potion-producer').expect(200);
    expect(res.body.machine).toMatchObject({
      invention_level: 90,
      secondary_input: { name: 'Vial of water', per_item: 1 }
    });
    const guam = res.body.conversions.find((entry) => entry.input.name === 'Clean guam');
    // 13 x (572 - 279 - 18 - (75/13) x 20).
    expect(guam.profit_per_hour).toBe(2075);
    expect(guam.secondary_input).toMatchObject({ name: 'Vial of water', price: 18, per_item: 1 });
    expect(guam.costs).toEqual({
      input: 279,
      secondary: 18,
      charges: 115.38,
      total: 412.38
    });
  });

  it('lists an unpriceable pair with prices_known false and the reason, never as 0', async () => {
    weirdgloopMock.getItemMapping.mockResolvedValueOnce(
      catalogueWith([
        // Blue dragonhide is absent from this catalogue entirely.
        priced(10, 'Cowhide', 400),
        priced(8, 'Red dragonhide', null),
        priced(9, 'Red dragon leather', 1000)
      ])
    );

    const res = await request(app).get('/api/calculators/machines/hide-tanner').expect(200);
    expect(res.body.conversions).toHaveLength(11);

    const blue = res.body.conversions.find((entry) => entry.input.name === 'Blue dragonhide');
    expect(blue.prices_known).toBe(false);
    expect(blue.rank).toBeNull();
    expect(blue.profit_per_hour).toBeNull();
    expect(blue.profit_per_item).toBeNull();
    expect(blue.profit_kind).toBeNull();
    expect(blue.reason).toMatch(/Blue dragonhide is not in the item catalogue/);

    const red = res.body.conversions.find((entry) => entry.input.name === 'Red dragonhide');
    expect(red.prices_known).toBe(false);
    expect(red.profit_per_hour).toBeNull();
    expect(red.reason).toMatch(/No Grand Exchange price for Red dragonhide/);

    // The priced pairs are ranked first, best first, and the unpriceable
    // pairs stay at the end, unranked.
    const known = res.body.conversions.filter((entry) => entry.prices_known);
    expect(known.length).toBeGreaterThan(0);
    expect(res.body.conversions.slice(0, known.length)).toEqual(known);
    known.forEach((entry, index) => {
      expect(entry.rank).toBe(index + 1);
      if (index > 0) expect(entry.profit_per_hour).toBeLessThanOrEqual(known[index - 1].profit_per_hour);
    });
    expect(res.body.ranking.map((entry) => entry.rank)).toEqual(known.map((entry) => entry.rank));
  });

  it('leaves a pair out of the ranking when the vial of water is missing', async () => {
    weirdgloopMock.getItemMapping.mockResolvedValueOnce(
      weirdgloopMock.FIXTURE_ITEMS.filter((item) => item.name !== 'Vial of water')
    );

    const res = await request(app).get('/api/calculators/machines/potion-producer').expect(200);
    const guam = res.body.conversions.find((entry) => entry.input.name === 'Clean guam');
    expect(guam.prices_known).toBe(false);
    expect(guam.reason).toMatch(/Vial of water is not in the item catalogue/);
  });

  it('defaults charge_cost and labels a supplied one as user-entered', async () => {
    const defaulted = await request(app)
      .get('/api/calculators/machines/plank-maker')
      .expect(200);
    expect(defaulted.body.charge_cost).toEqual({
      value: 20,
      default: 20,
      kind: 'wiki-stated',
      wiki_stated_cost_per_item: { value: 344.8, kind: 'wiki-stated' }
    });

    const supplied = await request(app)
      .get('/api/calculators/machines/plank-maker')
      .query({ charge_cost: '19.5' })
      .expect(200);
    expect(supplied.body.charge_cost.kind).toBe('user-entered');
    expect(supplied.body.conversions[0].charges.cost_kind).toBe('user-entered');
    expect(supplied.body.conversions[0].charges.cost).toBe(337.5);

    const zero = await request(app)
      .get('/api/calculators/machines/plank-maker')
      .query({ charge_cost: '0' })
      .expect(200);
    expect(zero.body.conversions[0].charges.cost).toBe(0);
  });

  it('rejects a malformed charge cost with 422 and an unknown machine with 404', async () => {
    for (const chargeCost of ['abc', '-1', '1.2.3', '1000000001']) {
      const res = await request(app)
        .get('/api/calculators/machines/plank-maker')
        .query({ charge_cost: chargeCost })
        .expect(422);
      expect(res.body.error.message).toBeTruthy();
    }

    const unknown = await request(app).get('/api/calculators/machines/auto-disassembler').expect(404);
    expect(unknown.body.error.status).toBe(404);
    expect(unknown.body.error.message).toMatch(/machine/i);
  });

  it('starts no harvest or upstream work beyond the catalogue price path', async () => {
    await request(app).get('/api/calculators/machines/hide-tanner').expect(200);

    expect(weirdgloopMock.getItemMapping).toHaveBeenCalledTimes(1);
    expect(weirdgloopMock.getItemMappingCached).not.toHaveBeenCalled();
    expect(weirdgloopMock.getLatestPrices).not.toHaveBeenCalled();
    expect(weirdgloopMock.getLatestEntries).not.toHaveBeenCalled();
    expect(weirdgloopMock.getLast90d).not.toHaveBeenCalled();
  });

  it('maps an upstream failure to 502', async () => {
    const upstreamError = Object.assign(new Error('upstream down'), { request: {} });
    weirdgloopMock.getItemMapping.mockRejectedValueOnce(upstreamError);
    const res = await request(app)
      .get('/api/calculators/machines/plank-maker')
      .expect(502);
    expect(res.body.error.status).toBe(502);
  });
});
