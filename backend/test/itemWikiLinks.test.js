const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');

const WIKI_URL = 'https://runescape.wiki/w/Abyssal%20whip';

// The stored item_name is deliberately not the catalogue's name: the link must
// come from the official mapping for api_item_id, never from stored text.
const STORED_ALIAS = 'Stored alias';

describe('wiki links on stored item lists', () => {
  it('a saved item answers the catalogue wiki_url, not its stored name', async () => {
    const created = await request(app)
      .post('/api/saved_items')
      .send({ item_name: STORED_ALIAS, api_item_id: 4151, quantity: 1 });
    expect(created.status).toBe(201);

    const res = await request(app).get('/api/saved_items');
    expect(res.status).toBe(200);
    const row = res.body.items.find((item) => item.id === created.body.item.id);
    expect(row.item_name).toBe(STORED_ALIAS);
    expect(row.wiki_url).toBe(WIKI_URL);
  });

  it('a frequent item answers the catalogue wiki_url', async () => {
    await request(app).post('/api/frequent_items/4151/view');

    const res = await request(app).get('/api/frequent_items');
    expect(res.status).toBe(200);
    const row = res.body.items.find((item) => item.api_item_id === '4151');
    expect(row.wiki_url).toBe(WIKI_URL);
  });

  it('a collection item answers the catalogue wiki_url', async () => {
    const collection = await request(app)
      .post('/api/collections')
      .send({ collection_name: 'Links' });
    const collectionId = collection.body.collection.id;

    const added = await request(app)
      .post(`/api/collections/${collectionId}/items`)
      .send({ item_name: STORED_ALIAS, api_item_id: 4151, quantity: 2 });
    expect(added.status).toBe(201);

    const res = await request(app).get(`/api/collections/${collectionId}`);
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].item_name).toBe(STORED_ALIAS);
    expect(res.body.items[0].wiki_url).toBe(WIKI_URL);
  });

  it('an id the catalogue does not hold answers null', async () => {
    await request(app)
      .post('/api/saved_items')
      .send({ item_name: 'Mystery item', api_item_id: 999999 });

    const res = await request(app).get('/api/saved_items');
    const row = res.body.items.find((item) => item.api_item_id === '999999');
    expect(row).toBeDefined();
    expect(row.wiki_url).toBeNull();
  });

  it('a failing catalogue still answers the stored rows, with wiki_url null', async () => {
    weirdgloop.getItemMapping.mockRejectedValueOnce(new Error('catalogue offline'));

    const res = await request(app).get('/api/saved_items');
    expect(res.status).toBe(200);
    expect(res.body.items.length).toBeGreaterThan(0);
    expect(res.body.items.every((item) => item.wiki_url === null)).toBe(true);
  });
});
