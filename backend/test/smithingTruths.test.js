const { useThrowawayDataDir } = require('./setup');

useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The calculators price their figures on the live feed (issue #1514): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloopMock = require('./weirdgloopMock');
const smithingProfit = require('../src/services/smithingProfit');

// A bronze catalogue with a priced bar and two priced products whose profit
// per XP differs (sword 600/30 = 20 gp/XP, full helm 300/30 = 10 gp/XP);
// every other bronze row stays unpriced. The sword's stated highalch (400)
// deliberately differs from floor(value * 0.6) = 180 so the two paths cannot
// silently re-merge.
function bronzeCatalogue() {
  return [
    { id: 5001, name: 'Bronze bar', examine: 'It is a bar.', members: false, icon: null, highalch: 60, lowalch: 40, limit: null, value: 100, price: 100, volume: null },
    { id: 5002, name: 'Bronze sword', examine: 'A razor sharp sword.', members: false, icon: null, highalch: 400, lowalch: 180, limit: null, value: 300, price: 800, volume: null },
    { id: 5003, name: 'Bronze full helm', examine: 'A full helm.', members: false, icon: null, highalch: 180, lowalch: 120, limit: null, value: 300, price: 500, volume: null }
  ];
}

describe('GET /api/calculators/smithing truths', () => {
  it('ranks priced rows best-first by profit_per_xp, unpriced rows last', async () => {
    weirdgloopMock.getItemMapping.mockResolvedValueOnce(bronzeCatalogue());
    const res = await request(app)
      .get('/api/calculators/smithing')
      .query({ metal: 'bronze' })
      .expect(200);

    const rows = res.body.rows;
    const swordIdx = rows.findIndex((r) => r.name === 'Bronze sword');
    const helmIdx = rows.findIndex((r) => r.name === 'Bronze full helm');
    expect(swordIdx).toBeGreaterThanOrEqual(0);
    expect(helmIdx).toBeGreaterThanOrEqual(0);
    // The sword earns 20 gp/XP, the full helm 10: best money-maker first.
    expect(rows[swordIdx].profit_per_xp).toBeCloseTo(20);
    expect(rows[helmIdx].profit_per_xp).toBeCloseTo(10);
    expect(swordIdx).toBeLessThan(helmIdx);

    // Priced rows before unpriced ones, as today.
    const lastPricedIdx = rows
      .map((r, i) => (r.prices_known ? i : -1))
      .filter((i) => i >= 0)
      .pop();
    const firstUnpricedIdx = rows.findIndex((r) => !r.prices_known);
    expect(lastPricedIdx).toBeLessThan(firstUnpricedIdx);

    expect(res.body.ranked_by).toBe('profit_per_xp');
  });

  it('answers the catalogue mapping’s own highalch where it differs from floor(value * 0.6)', async () => {
    const catalogue = bronzeCatalogue();
    const sword = catalogue.find((item) => item.name === 'Bronze sword');
    // The pin: stated and derived disagree for this item, so this test fails
    // the moment the row falls back to the derived multiplier.
    expect(sword.highalch).not.toBe(Math.floor(sword.value * 0.6));

    weirdgloopMock.getItemMapping.mockResolvedValueOnce(catalogue);
    const res = await request(app)
      .get('/api/calculators/smithing')
      .query({ metal: 'bronze' })
      .expect(200);

    const row = res.body.rows.find((r) => r.name === 'Bronze sword');
    expect(row.high_alch_value).toBe(400);
    expect(row.high_alch_kind).toBe('wiki-stated');
    expect(row.high_alch_profit).toBe(400 - 800);

    // An item whose stated value agrees with the derived one is still labelled.
    const helm = res.body.rows.find((r) => r.name === 'Bronze full helm');
    expect(helm.high_alch_value).toBe(180);
    expect(helm.high_alch_kind).toBe('wiki-stated');
  });

  it('falls back to floor(value * 0.6), labelled derived, only when the catalogue states no highalch', async () => {
    const catalogue = bronzeCatalogue().map((item) =>
      item.name === 'Bronze sword' ? { ...item, highalch: null } : item
    );
    weirdgloopMock.getItemMapping.mockResolvedValueOnce(catalogue);
    const res = await request(app)
      .get('/api/calculators/smithing')
      .query({ metal: 'bronze' })
      .expect(200);

    const row = res.body.rows.find((r) => r.name === 'Bronze sword');
    expect(row.high_alch_value).toBe(Math.floor(300 * 0.6));
    expect(row.high_alch_kind).toBe('derived floor(value × 0.6)');
    expect(row.high_alch_profit).toBe(Math.floor(300 * 0.6) - 800);
  });

  it('answers a catalogue highalch of 0 as cannot be alchemised at the route level', async () => {
    const catalogue = bronzeCatalogue().map((item) =>
      item.name === 'Bronze sword' ? { ...item, highalch: 0 } : item
    );
    weirdgloopMock.getItemMapping.mockResolvedValueOnce(catalogue);
    const res = await request(app)
      .get('/api/calculators/smithing')
      .query({ metal: 'bronze' })
      .expect(200);

    const row = res.body.rows.find((r) => r.name === 'Bronze sword');
    expect(row.high_alch_value).toBeNull();
    expect(row.high_alch_kind).toBe('cannot be alchemised');
    expect(row.high_alch_profit).toBeNull();
  });
});

describe('smithingProfit.computeRows high-alch kinds (unit)', () => {
  it('prefers the catalogue’s stated highalch over the derived figure', () => {
    const result = smithingProfit.computeRows('bronze', (name) => {
      if (name === 'Bronze bar') return { price: 100, value: 200, highalch: 120 };
      if (name === 'Bronze sword') return { price: 800, value: 300, highalch: 400 };
      return null;
    });
    const row = result.rows.find((r) => r.name === 'Bronze sword');
    expect(row.high_alch_value).toBe(400);
    expect(row.high_alch_kind).toBe('wiki-stated');
    expect(row.high_alch_profit).toBe(400 - 800);
  });

  it('falls back to the derived figure with its kind when no highalch is stated', () => {
    const result = smithingProfit.computeRows('bronze', (name) => {
      if (name === 'Bronze bar') return { price: 100, value: 200, highalch: 120 };
      if (name === 'Bronze sword') return { price: 800, value: 300, highalch: null };
      return null;
    });
    const row = result.rows.find((r) => r.name === 'Bronze sword');
    expect(row.high_alch_value).toBe(180);
    expect(row.high_alch_kind).toBe('derived floor(value × 0.6)');
    expect(row.high_alch_profit).toBe(180 - 800);
  });
});
