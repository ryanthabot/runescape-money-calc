const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');

const FEED_AGE_SECONDS = 2 * 60 * 60;
const CATALOG_AGE_SECONDS = 38 * 60 * 60;
// Two hours after the feed's instant, so every price age is positive and exact.
const NOW = weirdgloop.LATEST_FETCHED_AT + FEED_AGE_SECONDS * 1000;
const FEED_INSTANT = weirdgloop.LATEST_TIMESTAMPS['4151'];
const CATALOG_INSTANT = new Date(weirdgloop.CATALOG_FETCHED_AT).toISOString();

describe('/api/watchlist', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    getDatabase().prepare('DELETE FROM watchlist').run();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('starts empty', async () => {
    const res = await request(app).get('/api/watchlist');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ count: 0, items: [] });
  });

  it('adds a catalogue item (201) with appended position and catalogue name', async () => {
    const res = await request(app)
      .post('/api/watchlist')
      .send({ api_item_id: 4151, note: 'watch this' });
    expect(res.status).toBe(201);
    expect(res.body.message).toBe('Item added to watchlist');
    expect(res.body.item).toMatchObject({
      api_item_id: '4151',
      item_name: 'Abyssal whip',
      note: 'watch this',
      position: 1
    });
    expect(res.body.item.id).toBeDefined();
  });

  it('appends positions in order for successive adds', async () => {
    await request(app).post('/api/watchlist').send({ api_item_id: 4151 }).expect(201);
    const second = await request(app).post('/api/watchlist').send({ api_item_id: 995 }).expect(201);
    expect(second.body.item.position).toBe(2);
  });

  it('lists items ordered by position with wiki_url and price (kind+age)', async () => {
    const coinsRes = await request(app).post('/api/watchlist').send({ api_item_id: 995 }).expect(201);
    const whipRes = await request(app).post('/api/watchlist').send({ api_item_id: 4151, note: 'n' }).expect(201);
    // move whip to position 1, coins to position 2 to assert ordering
    await request(app).patch('/api/watchlist/' + whipRes.body.item.id).send({ position: 1 }).expect(200);
    await request(app).patch('/api/watchlist/' + coinsRes.body.item.id).send({ position: 2 }).expect(200);

    const res = await request(app).get('/api/watchlist');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(2);
    expect(res.body.items.map((i) => i.api_item_id)).toEqual(['4151', '995']);

    const whip = res.body.items[0];
    expect(whip.wiki_url).toBe('https://runescape.wiki/w/Abyssal%20whip');
    // 4151 has a latest price in the mock -> kind latest, value from latest,
    // aged by the feed's own instant (not the catalogue's).
    expect(whip.price).toEqual({
      value: 1600000,
      kind: 'latest',
      fetched_at: FEED_INSTANT,
      age_seconds: FEED_AGE_SECONDS
    });

    const coins = res.body.items[1];
    // 995 has no latest entry but has a catalogue price (dump fallback)
    expect(coins.price).toEqual({
      value: 1,
      kind: 'dump',
      fetched_at: CATALOG_INSTANT,
      age_seconds: CATALOG_AGE_SECONDS
    });
  });

  it('returns price value null and kind unknown when no source prices the item (#257)', async () => {
    await request(app).post('/api/watchlist').send({ api_item_id: 901 }).expect(201);
    const res = await request(app).get('/api/watchlist');
    expect(res.status).toBe(200);
    const item = res.body.items[0];
    expect(item.item_name).toBe('Unpriced relic');
    expect(item.price.value).toBeNull();
    expect(item.price.kind).toBe('unknown');
    expect(item.price.fetched_at).toBe(CATALOG_INSTANT);
    expect(item.price.age_seconds).toBe(CATALOG_AGE_SECONDS);
  });

  it('keeps a row honest when its item is missing from the catalogue', async () => {
    await request(app).post('/api/watchlist').send({ api_item_id: 4151 }).expect(201);
    // Simulate the item vanishing from the catalogue on a later read.
    // withItemWikiUrls and the route each read the catalogue once.
    weirdgloop.getItemMapping.mockResolvedValueOnce([]);
    weirdgloop.getItemMapping.mockResolvedValueOnce([]);
    weirdgloop.getLatestPrices.mockResolvedValueOnce({});
    const res = await request(app).get('/api/watchlist');
    expect(res.status).toBe(200);
    const item = res.body.items[0];
    expect(item.api_item_id).toBe('4151');
    expect(item.price).toEqual({
      value: null,
      kind: 'unknown',
      fetched_at: CATALOG_INSTANT,
      age_seconds: CATALOG_AGE_SECONDS
    });
  });

  it('serves the stored list with unknown prices when the catalogue read rejects (no 502) (#1135)', async () => {
    await request(app).post('/api/watchlist').send({ api_item_id: 4151 }).expect(201);
    await request(app).post('/api/watchlist').send({ api_item_id: 901 }).expect(201);

    // Cold catalogue outage: every catalogue read rejects with the real
    // service's cold-failure error (the route reads it twice — once for the
    // wiki links, once for the prices), nothing speaks a price, and no
    // catalogue was ever fetched this process.
    const outage = Object.assign(
      new Error('Item data unavailable (upstream failed recently)'),
      { status: 502 }
    );
    weirdgloop.getItemMapping.mockRejectedValueOnce(outage);
    weirdgloop.getItemMapping.mockRejectedValueOnce(outage);
    weirdgloop.getLatestPrices.mockResolvedValueOnce({});
    weirdgloop.getCatalogueFetchedAt.mockReturnValueOnce(null);

    const res = await request(app).get('/api/watchlist');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(2);
    expect(res.body.items.map((i) => i.api_item_id)).toEqual(['4151', '901']);
    // The stored rows open with the names they were saved under, without a
    // wiki link (no catalogue to resolve one), and each price is unknown —
    // never 0, never a 502.
    expect(res.body.items[0].item_name).toBe('Abyssal whip');
    expect(res.body.items[0].wiki_url).toBeNull();
    expect(res.body.items[0].price).toEqual({
      value: null,
      kind: 'unknown',
      fetched_at: null,
      age_seconds: null
    });
    expect(res.body.items[1].item_name).toBe('Unpriced relic');
    expect(res.body.items[1].wiki_url).toBeNull();
    expect(res.body.items[1].price).toEqual({
      value: null,
      kind: 'unknown',
      fetched_at: null,
      age_seconds: null
    });
  });

  it('keeps a /latest quote the degraded answer holds when the catalogue read fails (#1168)', async () => {
    await request(app).post('/api/watchlist').send({ api_item_id: 4151 }).expect(201);
    await request(app).post('/api/watchlist').send({ api_item_id: 995 }).expect(201);

    // Cold catalogue outage: both catalogue reads the route makes reject with
    // the real service's cold-failure error (the wiki links read and the
    // prices read), nothing was fetched this process — but the /latest feed
    // is readable and holds a quote for 4151.
    const outage = Object.assign(
      new Error('Item data unavailable (upstream failed recently)'),
      { status: 502 }
    );
    weirdgloop.getItemMapping.mockRejectedValueOnce(outage);
    weirdgloop.getItemMapping.mockRejectedValueOnce(outage);
    weirdgloop.getLatestPrices.mockResolvedValueOnce({ '4151': 1600000 });
    weirdgloop.getCatalogueFetchedAt.mockReturnValueOnce(null);

    const res = await request(app).get('/api/watchlist');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(2);

    // 4151: the ladder's first rung (/latest) needs no catalogue — a row's id
    // maps to its /latest entry directly — so the degraded answer must serve
    // the quote, not discard it with the mapping. The quote keeps the feed's
    // own instant too (#634): the price cache that served it is warm even when
    // the catalogue read failed.
    expect(res.body.items[0].price).toEqual({
      value: 1600000,
      kind: 'latest',
      fetched_at: FEED_INSTANT,
      age_seconds: FEED_AGE_SECONDS
    });

    // 995: no /latest entry and no catalogue — the honest unknown, never 0.
    expect(res.body.items[1].price).toEqual({
      value: null,
      kind: 'unknown',
      fetched_at: null,
      age_seconds: null
    });
  });

  it('rejects POST with unknown item id (404)', async () => {
    const res = await request(app).post('/api/watchlist').send({ api_item_id: 999999 });
    expect(res.status).toBe(404);
    expect(res.body.error.status).toBe(404);
  });

  it('rejects POST with missing/invalid api_item_id (400) and invalid note (422)', async () => {
    const missing = await request(app).post('/api/watchlist').send({});
    expect(missing.status).toBe(400);

    const badId = await request(app).post('/api/watchlist').send({ api_item_id: 'abc' });
    expect(badId.status).toBe(400);

    const badNote = await request(app).post('/api/watchlist').send({ api_item_id: 4151, note: 123 });
    expect(badNote.status).toBe(422);
    expect(badNote.body.error.status).toBe(422);
  });

  it('rejects duplicate watch with 409', async () => {
    await request(app).post('/api/watchlist').send({ api_item_id: 4151 }).expect(201);
    const dup = await request(app).post('/api/watchlist').send({ api_item_id: 4151 });
    expect(dup.status).toBe(409);
    expect(dup.body.error.status).toBe(409);
  });

  it('PATCH updates note and position; can clear note with null', async () => {
    const created = await request(app).post('/api/watchlist').send({ api_item_id: 4151, note: 'hello' });
    const id = created.body.item.id;

    const moved = await request(app).patch(`/api/watchlist/${id}`).send({ position: 5 });
    expect(moved.status).toBe(200);
    expect(moved.body.item.position).toBe(5);
    expect(moved.body.item.note).toBe('hello');

    const cleared = await request(app).patch(`/api/watchlist/${id}`).send({ note: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.item.note).toBeNull();
    expect(cleared.body.item.position).toBe(5);
  });

  it('PATCH rejects empty body / invalid fields (400/422) and unknown id (404)', async () => {
    const created = await request(app).post('/api/watchlist').send({ api_item_id: 4151 });
    const id = created.body.item.id;

    const empty = await request(app).patch(`/api/watchlist/${id}`).send({});
    expect(empty.status).toBe(400);

    const badPos = await request(app).patch(`/api/watchlist/${id}`).send({ position: 0 });
    expect(badPos.status).toBe(422);

    const badNote = await request(app).patch(`/api/watchlist/${id}`).send({ note: 42 });
    expect(badNote.status).toBe(422);

    const missing = await request(app).patch('/api/watchlist/999999').send({ note: 'x' });
    expect(missing.status).toBe(404);
  });

  it('DELETE removes an existing row and returns 404 for unknown id', async () => {
    const created = await request(app).post('/api/watchlist').send({ api_item_id: 4151 });
    const id = created.body.item.id;

    const res = await request(app).delete(`/api/watchlist/${id}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: 'Item removed from watchlist', id });

    const after = await request(app).get('/api/watchlist');
    expect(after.body.count).toBe(0);

    const missing = await request(app).delete('/api/watchlist/999999');
    expect(missing.status).toBe(404);
  });

  it('list order reflects updated positions', async () => {
    const a = await request(app).post('/api/watchlist').send({ api_item_id: 4151 }).expect(201); // pos 1
    const b = await request(app).post('/api/watchlist').send({ api_item_id: 995 }).expect(201);  // pos 2
    const c = await request(app).post('/api/watchlist').send({ api_item_id: 901 }).expect(201);  // pos 3

    // move last to front (reassign all to avoid unique-position assumptions)
    await request(app).patch('/api/watchlist/' + c.body.item.id).send({ position: 1 }).expect(200);
    await request(app).patch('/api/watchlist/' + a.body.item.id).send({ position: 2 }).expect(200);
    await request(app).patch('/api/watchlist/' + b.body.item.id).send({ position: 3 }).expect(200);

    const res = await request(app).get('/api/watchlist');
    expect(res.body.items.map((i) => i.api_item_id)).toEqual(['901', '4151', '995']);
  });
});






