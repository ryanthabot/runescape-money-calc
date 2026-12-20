const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

// The shared mock's catalogue has no godswords: extend it in this file (the
// mock itself stays untouched for every other suite).
const NICKNAME_ITEMS = [
  { id: 11694, name: 'Armadyl godsword', examine: 'A powerful sword.', members: true, icon: null, highalch: 240000, lowalch: 160000, limit: 10, value: 400000, price: 98000000, volume: 210 },
  { id: 11696, name: 'Bandos godsword', examine: 'A powerful sword.', members: true, icon: null, highalch: 240000, lowalch: 160000, limit: 10, value: 400000, price: 63000000, volume: 180 },
  { id: 11698, name: 'Saradomin godsword', examine: 'A powerful sword.', members: true, icon: null, highalch: 240000, lowalch: 160000, limit: 10, value: 400000, price: 52000000, volume: 150 },
  { id: 11700, name: 'Zamorak godsword', examine: 'A powerful sword.', members: true, icon: null, highalch: 240000, lowalch: 160000, limit: 10, value: 400000, price: 61000000, volume: 190 },
  { id: 51772, name: 'Fractured Staff of Armadyl', examine: 'Its power is fractured.', members: true, icon: null, highalch: 400000, lowalch: 260000, limit: 2, value: 500000000, price: 700000000, volume: 4 },
  { id: 52511, name: 'Ek-ZekKil', examine: 'A spear of Zamorak.', members: true, icon: null, highalch: 300000, lowalch: 200000, limit: 2, value: 400000000, price: 550000000, volume: 6 }
];

jest.mock('../src/services/weirdgloop', () => {
  const mock = require('./weirdgloopMock');
  const items = [...mock.FIXTURE_ITEMS, ...NICKNAME_ITEMS];
  return {
    ...mock,
    getItemMapping: jest.fn().mockResolvedValue(items),
    // The shared catalogue index must cover the items this suite adds: the
    // matcher resolves nicknames through it, never by re-indexing the mapping.
    getItemIndexCached: jest.fn(() => ({
      byId: new Map(
        items.filter((item) => item && item.id != null).map((item) => [Number(item.id), item])
      )
    }))
  };
});

const request = require('supertest');
const app = require('../src/index');

const search = (query) => request(app).get('/api/search').query({ query });
const searchAll = (query) => request(app).get('/api/search/all').query({ query });

async function postNickname(api_item_id, nickname) {
  return request(app).post('/api/item_nicknames').send({ api_item_id, nickname });
}

describe('nickname resolution in GET /api/search', () => {
  it('finds an item by its community nickname and labels the entry', async () => {
    const res = await search('sgs');
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([
      expect.objectContaining({ id: 11698, name: 'Saradomin godsword', matched_by: 'nickname' })
    ]);
  });

  it('matches nicknames case-insensitively and tolerates surrounding whitespace', async () => {
    for (const query of ['SGS', ' sgs ', 'Sgs']) {
      const res = await search(query);
      expect(res.status).toBe(200);
      expect(res.body.items[0]).toEqual(
        expect.objectContaining({ id: 11698, matched_by: 'nickname' })
      );
    }
  });

  it('finds fsoa and ezk, the other nicknames the vision names', async () => {
    const fsoa = await search('fsoa');
    expect(fsoa.body.items[0]).toEqual(
      expect.objectContaining({ id: 51772, name: 'Fractured Staff of Armadyl', matched_by: 'nickname' })
    );

    const ezk = await search('ezk');
    expect(ezk.body.items[0]).toEqual(
      expect.objectContaining({ id: 52511, name: 'Ek-ZekKil', matched_by: 'nickname' })
    );
  });

  it('matches a nickname by prefix when no exact nickname equals the query', async () => {
    const res = await search('fso');
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([
      expect.objectContaining({ id: 51772, matched_by: 'nickname' })
    ]);
  });

  it('ranks an exact nickname before a nickname prefix', async () => {
    // A player nickname 'fso' (exact) must outrank the community prefix fsoa.
    const created = await postNickname(4151, 'fso');
    expect(created.status).toBe(201);

    const res = await search('fso');
    expect(res.body.items.map((item) => item.id)).toEqual([4151, 51772]);
    expect(res.body.items[0].matched_by).toBe('nickname');
    expect(res.body.items[1].matched_by).toBe('nickname');
  });

  it('labels plain name matches as name', async () => {
    const res = await search('whip');
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([
      expect.objectContaining({ id: 4151, name: 'Abyssal whip', matched_by: 'name' })
    ]);
  });

  it('ranks nickname matches before name matches and reports each item once', async () => {
    // 'sword' is both an exact player nickname (added here for 4151) and a
    // name substring of the godswords and the (raw) swordfish.
    const created = await postNickname(4151, 'sword');
    expect(created.status).toBe(201);

    const res = await search('sword');
    // 4151 first (exact player nickname), then every name match in catalogue
    // order: Rune sword, the swordfish, the godswords.
    expect(res.body.items.map((item) => item.id)).toEqual([
      4151, 1342, 371, 373, 11694, 11696, 11698, 11700
    ]);
    expect(res.body.items[0].matched_by).toBe('nickname'); // exact player nickname
    for (const item of res.body.items.slice(1)) {
      expect(item.matched_by).toBe('name');
    }
  });

  it('keeps answering 400 for a blank query', async () => {
    const res = await search('   ');
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe('Search query is required');
  });
});

describe('nickname resolution in GET /api/search/all (Ctrl+K)', () => {
  it('finds items by nickname and carries matched_by on the palette entry', async () => {
    const res = await searchAll('sgs');
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([
      { id: 11698, name: 'Saradomin godsword', matched_by: 'nickname' }
    ]);
    expect(res.body.methods).toEqual(expect.any(Array));
    expect(res.body.guides).toEqual(expect.any(Array));
  });

  it('resolves fsoa and ezk through the palette endpoint the same way', async () => {
    const fsoa = await searchAll('fsoa');
    expect(fsoa.status).toBe(200);
    expect(fsoa.body.items).toEqual([
      { id: 51772, name: 'Fractured Staff of Armadyl', matched_by: 'nickname' }
    ]);

    const ezk = await searchAll('ezk');
    expect(ezk.status).toBe(200);
    expect(ezk.body.items).toEqual([
      { id: 52511, name: 'Ek-ZekKil', matched_by: 'nickname' }
    ]);
  });

  it('still finds items by name and labels them', async () => {
    const res = await searchAll('Abyssal whip');
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([
      { id: 4151, name: 'Abyssal whip', matched_by: 'name' }
    ]);
  });

  it('answers 400 for a blank query, exactly like item search', async () => {
    const res = await searchAll('  ');
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe('Search query is required');
  });
});

describe('player nicknames resolve in search', () => {
  it('finds an item by a nickname the player added, including prefix matches', async () => {
    const created = await postNickname(1513, 'my logs');
    expect(created.status).toBe(201);

    const exact = await search('my logs');
    expect(exact.body.items[0]).toEqual(
      expect.objectContaining({ id: 1513, name: 'Magic logs', matched_by: 'nickname' })
    );

    const prefix = await search('my lo');
    expect(prefix.body.items[0]).toEqual(
      expect.objectContaining({ id: 1513, matched_by: 'nickname' })
    );
  });

  it('no longer resolves a nickname after it is deleted', async () => {
    const created = await postNickname(453, 'black gold');
    expect(created.status).toBe(201);
    const id = created.body.nickname.id;

    const before = await search('black gold');
    expect(before.body.items[0]).toEqual(
      expect.objectContaining({ id: 453, matched_by: 'nickname' })
    );

    const removed = await request(app).delete(`/api/item_nicknames/${id}`);
    expect(removed.status).toBe(200);

    const after = await search('black gold');
    expect(after.body.items).toEqual([]);
  });
});
