const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/geCatalogue', () => ({ fetchWholeCatalogue: jest.fn() }));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const rares = require('../src/data/rares');
const dyes = require('../src/data/dyes');
const MAPPING = require('./fixtures/rs-mapping.json');

// One rare and one dye the shared mock catalogue does not hold: the priced
// path below needs both, so it resolves them from this extended mapping.
const RARE = {
  id: 1038,
  name: 'Red partyhat',
  examine: 'A rare red hat.',
  members: false,
  icon: null,
  highalch: 0,
  lowalch: 0,
  limit: 0,
  value: 1,
  price: 1500000000,
  volume: 3
};
const DYE = {
  id: 36274,
  name: 'Blood dye',
  examine: 'A deep red dye.',
  members: true,
  icon: null,
  highalch: 0,
  lowalch: 0,
  limit: 0,
  value: 1,
  price: 8000000000,
  volume: 2
};

// The shape every entry must keep: a malformed entry (a missing field, a
// string id, a duplicate) fails here instead of surfacing at runtime.
function expectAttributedEnvelope(file) {
  expect(typeof file.source).toBe('string');
  expect(file.source.trim()).not.toBe('');
  expect(file.sourceUrl).toMatch(/^https:\/\/runescape\.wiki\/w\/\S+$/);
  expect(file.accessed).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(file.licence).toBe('CC BY-NC-SA 3.0');
  expect(file.attribution).toBe('Data from the RuneScape Wiki');
  expect(Array.isArray(file.items)).toBe(true);
  expect(file.items.length).toBeGreaterThan(0);

  const ids = new Set();
  const names = new Set();
  for (const item of file.items) {
    expect(Object.keys(item).sort()).toEqual(['item_id', 'name']);
    expect(Number.isInteger(item.item_id)).toBe(true);
    expect(item.item_id).toBeGreaterThan(0);
    expect(typeof item.name).toBe('string');
    expect(item.name.trim()).not.toBe('');
    expect(ids.has(item.item_id)).toBe(false);
    expect(names.has(item.name)).toBe(false);
    ids.add(item.item_id);
    names.add(item.name);
  }
}

describe('curated rares and dyes data', () => {
  it('keeps the attributed envelope shape', () => {
    expectAttributedEnvelope(rares);
    expectAttributedEnvelope(dyes);
    expect(rares.sourceUrl).toBe('https://runescape.wiki/w/Discontinued_items');
    expect(dyes.sourceUrl).toBe('https://runescape.wiki/w/Dyes');
  });

  it('rejects a malformed entry', () => {
    const wrongType = { ...rares, items: [...rares.items, { item_id: '1038', name: '' }] };
    expect(() => expectAttributedEnvelope(wrongType)).toThrow();
    const duplicate = { ...dyes, items: [...dyes.items, { ...dyes.items[0] }] };
    expect(() => expectAttributedEnvelope(duplicate)).toThrow();
    const empty = { ...dyes, items: [] };
    expect(() => expectAttributedEnvelope(empty)).toThrow();
  });

  it('resolves every entry the shipped mapping fixture covers', () => {
    // The shipped mapping fixture records at least one rare and one dye, so
    // every id it covers is checked here for the catalogue's own name. The
    // counts must stay above zero: a fixture edit that drops the coverage
    // fails here instead of silently making this check vacuous again.
    const resolved = { rares: 0, dyes: 0 };
    for (const [kind, entries] of [['rares', rares.items], ['dyes', dyes.items]]) {
      for (const entry of entries) {
        const match = MAPPING.find((item) => item.id === entry.item_id);
        if (!match) continue;
        expect(match.name).toBe(entry.name);
        resolved[kind] += 1;
      }
    }
    expect(resolved.rares).toBeGreaterThan(0);
    expect(resolved.dyes).toBeGreaterThan(0);
  });
});

describe('GET /api/market/tables prices the curated rares and dyes', () => {
  beforeEach(() => {
    weirdgloop.getItemMapping.mockResolvedValue([...weirdgloop.FIXTURE_ITEMS, RARE, DYE]);
    weirdgloop.getCatalogueFetchedAt.mockReturnValue(weirdgloop.CATALOG_FETCHED_AT);
  });

  it('lists their counts from the enveloped items', async () => {
    const res = await request(app).get('/api/market/tables');
    expect(res.status).toBe(200);
    const byId = new Map(res.body.tables.map((table) => [table.id, table]));
    expect(byId.get('rares').item_count).toBe(rares.items.length);
    expect(byId.get('dyes').item_count).toBe(dyes.items.length);
  });

  it.each([
    ['rares', RARE],
    ['dyes', DYE]
  ])('serves a priced %s member with its kind and age', async (slug, fixture) => {
    const res = await request(app).get('/api/market/tables/' + slug);
    expect(res.status).toBe(200);
    expect(res.body.table).toMatchObject({ id: slug });

    const item = res.body.items.find((row) => row.item_id === fixture.id);
    expect(item).toMatchObject({
      item_id: fixture.id,
      name: fixture.name,
      members: fixture.members,
      price: fixture.price,
      prices_known: true
    });
    expect(res.body.price_meta).toEqual({
      kind: 'guide price (daily)',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
    expect(res.body.price_meta.age_seconds).toBeGreaterThanOrEqual(0);
  });
});
