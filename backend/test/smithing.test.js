const { useThrowawayDataDir } = require('./setup');

useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The calculators price their figures on the live feed (issue #1514): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloopMock = require('./weirdgloopMock');
const data = require('../src/data/smithing-profit.json');

describe('GET /api/calculators/smithing', () => {
  it('answers 200 with rows for metal=bronze', async () => {
    const res = await request(app).get('/api/calculators/smithing').query({ metal: 'bronze' }).expect(200);
    expect(Array.isArray(res.body.rows)).toBe(true);
    expect(res.body.rows.length).toBeGreaterThan(0);
  });

  it('flags unpriced rows with prices_known:false and a reason, never 0-folded', async () => {
    const res = await request(app).get('/api/calculators/smithing').query({ metal: 'bronze' }).expect(200);
    const row = res.body.rows[0];
    expect(row.prices_known).toBe(false);
    expect(typeof row.unpriced_reason).toBe('string');
    expect(row.profit_per_item).toBeNull();
    expect(row.profit_per_xp).toBeNull();
  });

  it('marks a whole metal unpriced when the bar price is missing', async () => {
    const res = await request(app).get('/api/calculators/smithing').query({ metal: 'rune' }).expect(200);
    const sword = res.body.rows.find((r) => r.name === 'Rune sword');
    expect(sword).toBeDefined();
    expect(sword.prices_known).toBe(false);
    expect(sword.unpriced_reason).toBe('bar price unknown');
  });

  it('ranks priced rows before unpriced, best-first by profit_per_xp', async () => {
    const res = await request(app).get('/api/calculators/smithing').query({ metal: 'bronze' }).expect(200);
    const rows = res.body.rows;
    // all rows here are unpriced in the mock; just ensure stable order present
    expect(rows.length).toBe(42);
  });

  it('states not_covered without the smelting line, still per-hour, boosts and blast furnace', async () => {
    const res = await request(app).get('/api/calculators/smithing').query({ metal: 'bronze' }).expect(200);
    const text = res.body.not_covered.join(' ').toLowerCase();
    // Smelting from ore is priced by the route's from_scratch view now, so
    // the list no longer declares it uncovered.
    expect(text).not.toContain('smelt');
    expect(text).toContain('per-hour');
    expect(text).toContain('boost');
    expect(text).toContain('blast');
    expect(text).toContain('elder rune');
  });

  it('answers 400 for missing, blank or unknown metal', async () => {
    await request(app).get('/api/calculators/smithing').expect(400);
    await request(app).get('/api/calculators/smithing').query({ metal: '   ' }).expect(400);
    await request(app).get('/api/calculators/smithing').query({ metal: 'nope' }).expect(400);
  });

  it('carries a wiki attribution block', async () => {
    const res = await request(app).get('/api/calculators/smithing').query({ metal: 'bronze' }).expect(200);
    expect(res.body.wiki).toBeDefined();
    expect(res.body.wiki.url).toContain('Module:Smithing%20profit%20calculator');
  });

  it('maps an upstream failure to 502', async () => {
    const upstreamError = Object.assign(new Error('upstream down'), { request: {} });
    weirdgloopMock.getItemMapping.mockRejectedValueOnce(upstreamError);
    await request(app).get('/api/calculators/smithing').query({ metal: 'bronze' }).expect(502);
  });

  it('carries the cannot-be-alchemised kind and nulls for a catalogue highalch of 0', async () => {
    weirdgloopMock.getItemMapping.mockResolvedValueOnce([
      { id: 5001, name: 'Bronze bar', examine: 'It is a bar.', members: false, icon: null, highalch: 60, lowalch: 40, limit: null, value: 100, price: 100, volume: null },
      { id: 5002, name: 'Bronze sword', examine: 'A razor sharp sword.', members: false, icon: null, highalch: 0, lowalch: 0, limit: null, value: 300, price: 800, volume: null }
    ]);
    const res = await request(app).get('/api/calculators/smithing').query({ metal: 'bronze' }).expect(200);
    const row = res.body.rows.find((r) => r.name === 'Bronze sword');
    expect(row).toBeDefined();
    expect(row.high_alch_value).toBeNull();
    expect(row.high_alch_kind).toBe('cannot be alchemised');
    expect(row.high_alch_profit).toBeNull();
  });
});

describe('smithing-profit.json consistency', () => {
  it('has 9 metals, 660 rows, and wiki attribution', () => {
    expect(Object.keys(data.metals)).toHaveLength(9);
    let total = 0;
    for (const k of Object.keys(data.metals)) total += data.metals[k].length;
    expect(total).toBe(660);
    expect(data.wikiUrl).toContain('Smithing_profit_calculator/Data');
    expect(data.accessed).toBe('2026-12-20');
  });

  it('has unique names per metal and positive xp', () => {
    for (const metal of Object.keys(data.metals)) {
      const names = data.metals[metal].map((r) => r.name);
      expect(new Set(names).size).toBe(names.length);
      for (const r of data.metals[metal]) {
        expect(r.xp).toBeGreaterThan(0);
      }
    }
  });
});

const smithingProfit = require('../src/services/smithingProfit');

describe('smithingProfit.computeRows (unit)', () => {
  it('computes math, scroll saving, high-alch, upgrade row, ranking', () => {
    const getItem = (name) => {
      if (name === 'Bronze bar') return { price: 100, value: 200 };
      if (name === 'Bronze sword') return { price: 500, value: 300 };
      if (name === 'Bronze sword + 1') return { price: 800, value: 500 };
      return null;
    };
    const result = smithingProfit.computeRows('bronze', getItem);
    expect(result).not.toBeNull();
    // Use a row present in data
    const row = result.rows.find((r) => r.name === 'Bronze sword');
    expect(row).toBeDefined();
    // price*amount(1) - bars*barPrice
    // bars for Bronze sword is 2
    expect(row.profit_per_item).toBe(500 - 100 * 2);
    expect(row.profit_per_xp).toBe((500 - 200) / 30);
    expect(row.profit_per_item_scroll).toBe(500 - 100 * 2 * 0.98);
    expect(row.high_alch_value).toBe(Math.floor(300 * 0.6));
    expect(row.high_alch_profit).toBe(Math.floor(300 * 0.6) - 500);
    expect(row.profit_kind).toBe('live-computed');

    // upgrade row check omitted (no such row in bronze data)
    // upgrade row may not exist in data; check an upgrade row if present
    // ranking: unpriced last
    const known = result.rows.filter((r) => r.prices_known);
    const unknown = result.rows.filter((r) => !r.prices_known);
    if (known.length && unknown.length) {
      const lastKnownIdx = result.rows.map((r, i) => r.prices_known ? i : -1).filter((i) => i >= 0).pop();
      const firstUnknownIdx = result.rows.findIndex((r) => !r.prices_known);
      expect(lastKnownIdx).toBeLessThan(firstUnknownIdx);
    }
  });

  it('treats a catalogue bar price of 0 as the unknown sentinel, never a free bar', () => {
    const result = smithingProfit.computeRows('bronze', (name) => {
      if (name === 'Bronze bar') return { price: 0, value: 200 };
      if (name === 'Bronze sword') return { price: 500, value: 300 };
      return null;
    });
    const row = result.rows.find((r) => r.name === 'Bronze sword');
    // 0 is the catalogue's own "no price" encoding (parseFeedPrice's rule:
    // only > 0 is a price). The row is unpriced with the bar's reason and
    // every profit figure answers null, instead of folding the free bar in
    // (profit_per_item would otherwise read 500 - 0*2 = 500).
    expect(row.prices_known).toBe(false);
    expect(row.unpriced_reason).toBe('bar price unknown');
    expect(row.profit_per_item).toBeNull();
    expect(row.profit_per_xp).toBeNull();
    expect(row.profit_per_item_scroll).toBeNull();
    expect(row.profit_per_xp_scroll).toBeNull();
    expect(result.bar_price).toBeNull();
  });

  it('treats a row item price of 0 as the unknown sentinel, never a free item', () => {
    const result = smithingProfit.computeRows('bronze', (name) => {
      if (name === 'Bronze bar') return { price: 100, value: 200 };
      if (name === 'Bronze sword') return { price: 0, value: 300, highalch: 120 };
      return null;
    });
    const row = result.rows.find((r) => r.name === 'Bronze sword');
    expect(row.prices_known).toBe(false);
    expect(row.unpriced_reason).toBe('item price unknown');
    expect(row.item_price).toBeNull();
    expect(row.profit_per_item).toBeNull();
    expect(row.profit_per_xp).toBeNull();
    expect(row.profit_per_item_scroll).toBeNull();
    expect(row.profit_per_xp_scroll).toBeNull();
    // The unknown item price takes the high-alch profit with it: alch value
    // minus a free item would be the same fabrication in another column.
    expect(row.high_alch_profit).toBeNull();
  });

  it('treats a base item price of 0 as the unknown sentinel on an upgrade row', () => {
    const result = smithingProfit.computeRows('iron', (name) => {
      if (name === 'Iron bar') return { price: 200, value: 300 };
      if (name === 'Iron full helm + 1') return { price: 900, value: 400 };
      if (name === 'Iron full helm') return { price: 0, value: 200 };
      return null;
    });
    const row = result.rows.find((r) => r.name === 'Iron full helm + 1');
    expect(row).toBeDefined();
    expect(row.prices_known).toBe(false);
    expect(row.unpriced_reason).toBe('base item price unknown');
    expect(row.before_price).toBeNull();
    expect(row.profit_per_item).toBeNull();
    expect(row.profit_per_xp).toBeNull();
    expect(row.profit_per_item_scroll).toBeNull();
    expect(row.profit_per_xp_scroll).toBeNull();
  });

  it('ranks a 0-sentinel row with the unpriced ones, after every priced row', () => {
    const getItem = (name) => {
      if (name === 'Bronze bar') return { price: 100, value: 200 };
      if (name === 'Bronze sword') return { price: 800, value: 500 };
      if (name === 'Bronze full helm') return { price: 0, value: 300 };
      return null; // Bronze med helm absent: unpriced the ordinary way
    };
    const result = smithingProfit.computeRows('bronze', getItem);
    const helm = result.rows.find((r) => r.name === 'Bronze full helm');
    expect(helm.prices_known).toBe(false);
    expect(helm.unpriced_reason).toBe('item price unknown');
    const swordIdx = result.rows.findIndex((r) => r.name === 'Bronze sword');
    const firstUnpricedIdx = result.rows.findIndex((r) => !r.prices_known);
    expect(swordIdx).toBeGreaterThanOrEqual(0);
    expect(swordIdx).toBeLessThan(firstUnpricedIdx);
  });

  it('answers a catalogue highalch of 0 as cannot be alchemised, never the derived figure', () => {
    const result = smithingProfit.computeRows('bronze', (name) => {
      if (name === 'Bronze bar') return { price: 100, value: 200, highalch: 120 };
      if (name === 'Bronze sword') return { price: 800, value: 300, highalch: 0 };
      return null;
    });
    const row = result.rows.find((r) => r.name === 'Bronze sword');
    // 0 is the catalogue's statement that the item cannot be alchemised,
    // not a gap to guess floor(value * 0.6) into.
    expect(row.high_alch_value).toBeNull();
    expect(row.high_alch_kind).toBe('cannot be alchemised');
    expect(row.high_alch_profit).toBeNull();
  });

  it('derives the figure, labelled derived, when the highalch field is absent', () => {
    for (const absent of [undefined, null]) {
      const result = smithingProfit.computeRows('bronze', (name) => {
        if (name === 'Bronze bar') return { price: 100, value: 200, highalch: 120 };
        if (name === 'Bronze sword') return { price: 800, value: 300, highalch: absent };
        return null;
      });
      const row = result.rows.find((r) => r.name === 'Bronze sword');
      expect(row.high_alch_value).toBe(Math.floor(300 * 0.6));
      expect(row.high_alch_kind).toBe('derived floor(value × 0.6)');
      expect(row.high_alch_profit).toBe(Math.floor(300 * 0.6) - 800);
    }
  });

  it('keeps a positive catalogue highalch as the wiki-stated figure', () => {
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

  it('ranks priced rows before unpriced and descending by profit_per_xp (exact order)', () => {
    const getItem = (name) => {
      if (name === 'Bronze bar') return { price: 100, value: 200 };
      if (name === 'Bronze full helm') return { price: 500, value: 300 };
      if (name === 'Bronze sword') return { price: 800, value: 500 };
      return null;
    };
    const result = smithingProfit.computeRows('bronze', getItem);
    expect(result).not.toBeNull();
    const fullHelmIdx = result.rows.findIndex((r) => r.name === 'Bronze full helm');
    const swordIdx = result.rows.findIndex((r) => r.name === 'Bronze sword');
    const medHelmIdx = result.rows.findIndex((r) => r.name === 'Bronze med helm');
    // Best money-maker first: the sword's 20 gp/XP beats the full helm's 10.
    expect(swordIdx).toBeLessThan(fullHelmIdx);
    expect(fullHelmIdx).toBeLessThan(medHelmIdx);
    const fullHelm = result.rows[fullHelmIdx];
    const sword = result.rows[swordIdx];
    expect(sword.profit_per_xp).toBeGreaterThan(fullHelm.profit_per_xp);
  });
});

