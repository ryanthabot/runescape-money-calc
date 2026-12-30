const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The methods and guides routes price their figures on the live feed (issue #1513): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const { run } = require('../src/models/database');

// Malformed route ids used to go through parseInt, which truncates: a URL like
// DELETE /api/collections/1abc acted on collection 1. Every route family here
// must answer 404 (the same answer its unknown-id branch gives) for a path id
// that is not a whole non-negative decimal integer, and never touch the row
// the truncated number would name.

// Frequent items are seeded by recording views (the tracking contract: the
// detail GET is read-only, the POST records the view).
async function recordView(itemId) {
  await request(app).get(`/api/search/${itemId}`);
  return request(app).post(`/api/frequent_items/${itemId}/view`);
}

describe('malformed route ids never act on a truncated row', () => {
  describe('frequent items', () => {
    it('POST /:itemId/view with a malformed api_item_id records nothing', async () => {
      // 4151abc must not record a view for item 4151.
      const res = await recordView('4151abc');
      expect(res.status).toBe(404);

      const list = await request(app).get('/api/frequent_items');
      expect(list.status).toBe(200);
      expect(list.body.count).toBe(0);
    });

    it('PUT /:id/pin with a malformed id answers 404 and pins nothing', async () => {
      await recordView('4151');
      const list = await request(app).get('/api/frequent_items');
      const whip = list.body.items.find((i) => i.api_item_id === '4151');

      const res = await request(app)
        .put(`/api/frequent_items/${whip.id}abc/pin`)
        .send({ is_pinned: true });
      expect(res.status).toBe(404);

      const after = await request(app).get('/api/frequent_items');
      const whipAfter = after.body.items.find((i) => i.api_item_id === '4151');
      expect(whipAfter).toBeDefined();
      expect(whipAfter.is_pinned).toBe(false);
    });

    it('DELETE /:id with a malformed id answers 404 and deletes nothing', async () => {
      await recordView('995');
      const list = await request(app).get('/api/frequent_items');
      const coins = list.body.items.find((i) => i.api_item_id === '995');

      const res = await request(app).delete(`/api/frequent_items/${coins.id}abc`);
      expect(res.status).toBe(404);

      const after = await request(app).get('/api/frequent_items');
      expect(after.body.items.find((i) => i.api_item_id === '995')).toBeDefined();
    });
  });

  describe('collections', () => {
    it('DELETE /:id with a malformed id answers 404 and keeps the collection', async () => {
      const created = await request(app)
        .post('/api/collections')
        .send({ collection_name: 'Keep me' });
      expect(created.status).toBe(201);
      const id = created.body.collection.id;

      const res = await request(app).delete(`/api/collections/${id}abc`);
      expect(res.status).toBe(404);

      const list = await request(app).get('/api/collections');
      expect(list.body.collections.find((c) => c.id === id)).toBeDefined();
    });

    it('PUT /:id with a malformed id answers 404 and renames nothing', async () => {
      const created = await request(app)
        .post('/api/collections')
        .send({ collection_name: 'Unrenamed' });
      const id = created.body.collection.id;

      const res = await request(app)
        .put(`/api/collections/${id}abc`)
        .send({ collection_name: 'Hijacked' });
      expect(res.status).toBe(404);

      const got = await request(app).get(`/api/collections/${id}`);
      expect(got.body.collection_name).toBe('Unrenamed');
    });

    it('every malformed shape answers 404 on GET /:id', async () => {
      const created = await request(app)
        .post('/api/collections')
        .send({ collection_name: 'Shapes' });
      const id = created.body.collection.id;

      for (const bad of [`${id}abc`, '0x10', '1.5', '-1']) {
        const res = await request(app).get(`/api/collections/${bad}`);
        expect(res.status).toBe(404);
      }

      // And none of them deleted it on the way.
      const list = await request(app).get('/api/collections');
      expect(list.body.collections.find((c) => c.id === id)).toBeDefined();
    });

    it('PUT /:id/items/:itemId with a malformed itemId answers 404 and updates nothing', async () => {
      const created = await request(app)
        .post('/api/collections')
        .send({ collection_name: 'With items' });
      const id = created.body.collection.id;
      const added = await request(app)
        .post(`/api/collections/${id}/items`)
        .send({ item_name: 'Coal', api_item_id: 453, quantity: 25 });
      expect(added.status).toBe(201);
      const itemId = added.body.item.id;

      const res = await request(app)
        .put(`/api/collections/${id}/items/${itemId}abc`)
        .send({ quantity: 1 });
      expect(res.status).toBe(404);

      const got = await request(app).get(`/api/collections/${id}`);
      expect(got.body.items.find((i) => i.id === itemId).quantity).toBe(25);
    });
  });

  describe('saved items', () => {
    it('DELETE /:id with a malformed id answers 404 and keeps the row', async () => {
      const created = await request(app)
        .post('/api/saved_items')
        .send({ item_name: 'Coal', api_item_id: 453, quantity: 25 });
      expect(created.status).toBe(201);
      const id = created.body.item.id;

      const res = await request(app).delete(`/api/saved_items/${id}abc`);
      expect(res.status).toBe(404);

      const list = await request(app).get('/api/saved_items');
      const row = list.body.items.find((i) => i.id === id);
      expect(row).toBeDefined();
      expect(row.quantity).toBe(25);
    });

    it('PUT /:id with a malformed id answers 404 and updates nothing', async () => {
      const created = await request(app)
        .post('/api/saved_items')
        .send({ item_name: 'Abyssal whip', api_item_id: 4151, quantity: 1 });
      const id = created.body.item.id;

      const res = await request(app)
        .put(`/api/saved_items/${id}.5`)
        .send({ quantity: 99 });
      expect(res.status).toBe(404);

      const list = await request(app).get('/api/saved_items');
      expect(list.body.items.find((i) => i.id === id).quantity).toBe(1);
    });
  });

  describe('item nicknames', () => {
    it('DELETE /:id with a malformed id answers 404 and keeps the nickname', async () => {
      const created = await request(app)
        .post('/api/item_nicknames')
        .send({ api_item_id: 4151, nickname: 'whip' });
      expect(created.status).toBe(201);

      const list = await request(app).get('/api/item_nicknames');
      const row = list.body.nicknames.find((n) => n.nickname === 'whip');
      expect(row).toBeDefined();

      const res = await request(app).delete(`/api/item_nicknames/${row.id}abc`);
      expect(res.status).toBe(404);

      const after = await request(app).get('/api/item_nicknames');
      expect(after.body.nicknames.find((n) => n.nickname === 'whip')).toBeDefined();
    });
  });

  describe('trades', () => {
    async function postTrade() {
      const res = await request(app)
        .post('/api/trades')
        .send({
          item_name: 'Abyssal whip',
          api_item_id: 4151,
          direction: 'buy',
          quantity: 2,
          price_each: 1000000,
          traded_at: '2026-01-01T00:00:00Z'
        });
      expect(res.status).toBe(201);
      return res.body.trade.id;
    }

    it('PUT /:id with a malformed id answers 404 and updates nothing', async () => {
      const id = await postTrade();

      const res = await request(app)
        .put(`/api/trades/${id}abc`)
        .send({ quantity: 7 });
      expect(res.status).toBe(404);

      const list = await request(app).get('/api/trades');
      const trade = list.body.trades.find((t) => t.id === id);
      expect(trade).toBeDefined();
      expect(trade.quantity).toBe(2);
    });

    it('DELETE /:id with a malformed id answers 404 and deletes nothing', async () => {
      const id = await postTrade();

      const res = await request(app).delete(`/api/trades/${id}abc`);
      expect(res.status).toBe(404);

      const list = await request(app).get('/api/trades');
      expect(list.body.trades.find((t) => t.id === id)).toBeDefined();
    });
  });

  describe('watchlist', () => {
    const { getDatabase } = require('../src/models/database');

    // api_item_id is unique, so each test starts from an empty watchlist.
    beforeEach(() => {
      getDatabase().prepare('DELETE FROM watchlist').run();
    });

    async function seedRow() {
      const created = await request(app)
        .post('/api/watchlist')
        .send({ api_item_id: 4151 });
      expect(created.status).toBe(201);
      return created.body.item.id;
    }

    // The watchlist kept a private id parser that trimmed the path id before
    // the digits test, so '%20' + id arrived as ' ' + id, was trimmed back to
    // id, and acted on that row — the exact class the shared parseIdParam
    // rejects on every other route.
    it('DELETE /:id with an encoded-space id answers 404 and deletes nothing', async () => {
      const id = await seedRow();

      const res = await request(app).delete(`/api/watchlist/%20${id}`);
      expect(res.status).toBe(404);

      const list = await request(app).get('/api/watchlist');
      expect(list.body.items.find((i) => i.id === id)).toBeDefined();
    });

    it('PATCH /:id with an encoded-space id answers 404 and edits nothing', async () => {
      const id = await seedRow();

      const res = await request(app)
        .patch(`/api/watchlist/%20${id}`)
        .send({ note: 'hijacked' });
      expect(res.status).toBe(404);

      const list = await request(app).get('/api/watchlist');
      const row = list.body.items.find((i) => i.id === id);
      expect(row).toBeDefined();
      expect(row.note).toBeNull();
    });

    it('every malformed shape answers 404 on both id routes', async () => {
      const id = await seedRow();

      for (const bad of [`%20${id}`, `${id}abc`, '0x10', '1.5', '-1']) {
        const del = await request(app).delete(`/api/watchlist/${bad}`);
        expect(del.status).toBe(404);
        const patch = await request(app).patch(`/api/watchlist/${bad}`).send({ note: 'x' });
        expect(patch.status).toBe(404);
      }

      // Nothing was removed or edited on the way.
      const list = await request(app).get('/api/watchlist');
      const row = list.body.items.find((i) => i.id === id);
      expect(row).toBeDefined();
      expect(row.note).toBeNull();
    });
  });

  describe('guides', () => {
    function seedGuide(name) {
      const result = run(
        "INSERT INTO guides (name, requirements, origin) VALUES (?, ?, 'wiki')",
        [name, '[]']
      );
      return Number(result.lastInsertRowid);
    }

    it('GET /:id with a malformed id answers 404, not the truncated guide', async () => {
      const id = seedGuide('Truncated target');

      const res = await request(app).get(`/api/guides/${id}abc`);
      expect(res.status).toBe(404);
    });

    it('PUT /:id with a malformed id answers 404 and renames nothing', async () => {
      const id = seedGuide('Unrenamed guide');

      const res = await request(app)
        .put(`/api/guides/${id}abc`)
        .send({ name: 'Hijacked guide' });
      expect(res.status).toBe(404);

      const got = await request(app).get(`/api/guides/${id}`);
      expect(got.status).toBe(200);
      expect(got.body.name).toBe('Unrenamed guide');
    });

    it('every malformed shape answers 404 on GET /:id', async () => {
      const id = seedGuide('Shape probe');

      for (const bad of [`${id}abc`, '0x10', '1.5', '-1']) {
        const res = await request(app).get(`/api/guides/${bad}`);
        expect(res.status).toBe(404);
      }
    });
  });

  describe('search item detail', () => {
    it('GET /api/search/:itemId with a malformed id answers 404, not the truncated item', async () => {
      const res = await request(app).get('/api/search/4151abc');
      expect(res.status).toBe(404);
      expect(res.body.error.message).toBe('Item not found');
    });

    it('GET /api/search/:itemId with every malformed shape answers 404', async () => {
      for (const bad of ['4151abc', '0x10', '1.5', '-1']) {
        const res = await request(app).get(`/api/search/${bad}`);
        expect(res.status).toBe(404);
      }
    });
  });

  describe('market history routes', () => {
    const weirdgloop = require('../src/services/weirdgloop');
    const { getDatabase } = require('../src/models/database');

    function seedHistory(itemId) {
      getDatabase()
        .prepare('INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)')
        .run(itemId, '2026-12-20', 1523456, 1234);
    }

    function seedArchive(itemId) {
      getDatabase()
        .prepare(
          "INSERT OR REPLACE INTO live_price_archive (item_id, captured_at, kind, buy, buy_time, sell, sell_time) VALUES (?, ?, 'latest', ?, ?, ?, ?)"
        )
        .run(itemId, '2026-12-20T12:00:00.000Z', 1500000, '2026-12-20T11:59:01.000Z', 1540000, '2026-12-20T11:58:33.000Z');
    }

    beforeAll(() => {
      // The routes read the display name from the warm catalogue; the mock
      // answers the same fixture items for both reads.
      weirdgloop.getItemMapping.mockResolvedValue(weirdgloop.FIXTURE_ITEMS);
      weirdgloop.getItemMappingCached.mockReturnValue(weirdgloop.FIXTURE_ITEMS);
    });

    it('GET /api/market/history/:itemId with a malformed id answers 404, not item 4151', async () => {
      seedHistory(4151);

      const res = await request(app).get('/api/market/history/4151abc');
      expect(res.status).toBe(404);
    });

    it('GET /api/market/archive/:itemId with a malformed id answers 404, not item 4151', async () => {
      seedArchive(4151);

      const res = await request(app).get('/api/market/archive/4151abc');
      expect(res.status).toBe(404);
    });

    it('every malformed shape answers 404 on both routes', async () => {
      seedHistory(4151);
      seedArchive(4151);

      for (const bad of ['4151abc', '0x10', '1.5', '-1']) {
        const history = await request(app).get(`/api/market/history/${bad}`);
        expect(history.status).toBe(404);
        const archive = await request(app).get(`/api/market/archive/${bad}`);
        expect(archive.status).toBe(404);
      }
    });

    it('the valid id still serves its stored series', async () => {
      seedHistory(4151);

      const res = await request(app).get('/api/market/history/4151');
      expect(res.status).toBe(200);
      expect(res.body.itemId).toBe(4151);
    });
  });
});
