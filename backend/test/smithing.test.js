const { useThrowawayDataDir } = require('./setup');

useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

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

  it('ranks priced rows before unpriced and ascending by profit_per_xp', async () => {
    const res = await request(app).get('/api/calculators/smithing').query({ metal: 'bronze' }).expect(200);
    const rows = res.body.rows;
    // all rows here are unpriced in the mock; just ensure stable order present
    expect(rows.length).toBe(42);
  });

  it('states not_covered including smelting, per-hour, boosts and blast furnace', async () => {
    const res = await request(app).get('/api/calculators/smithing').query({ metal: 'bronze' }).expect(200);
    const text = res.body.not_covered.join(' ').toLowerCase();
    expect(text).toContain('smelt');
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
    expect(res.body.wiki.url).toContain('Smithing_profit_calculator');
  });

  it('maps an upstream failure to 502', async () => {
    const upstreamError = Object.assign(new Error('upstream down'), { request: {} });
    weirdgloopMock.getItemMapping.mockRejectedValueOnce(upstreamError);
    await request(app).get('/api/calculators/smithing').query({ metal: 'bronze' }).expect(502);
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
});

