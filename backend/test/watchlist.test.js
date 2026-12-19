const { useThrowawayDataDir } = require('./setup');

// Throwaway database before the app is required (see setup.js).
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloopMock = require('./weirdgloopMock');
const { getDatabase } = require('../src/models/database');

const WHIP = 4151;
const SWORD = 1342;
const LOGS = 1513;
const UNPRICED = 901;

// Deterministic clock: the catalogue mock was fetched at 00:00 and /latest at
// 00:01, the request runs five minutes later.
const NOW = Date.parse('2026-12-18T00:05:00Z');

function addItem(api_item_id, note) {
  return request(app).post('/api/watchlist').send(note === undefined ? { api_item_id } : { api_item_id, note });
}

describe('watchlist', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    getDatabase().prepare('DELETE FROM watchlist').run();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('adds an item with an optional note and answers 201', async () => {
    const res = await addItem(WHIP, 'flip target');

    expect(res.status).toBe(201);
    expect(res.body.item).toMatchObject({
      api_item_id: String(WHIP),
      note: 'flip target',
      position: 1
    });
    expect(res.body.item.created_at).toBeTruthy();
  });

  it('answers 404 for an item the catalogue does not know', async () => {
    const res = await addItem(987654);
    expect(res.status).toBe(404);
    expect(res.body.error.status).toBe(404);
  });

  it('answers 409 when the item is already watched', async () => {
    await addItem(WHIP);
    const res = await addItem(WHIP);
    expect(res.status).toBe(409);
    expect(res.body.error.status).toBe(409);
  });

  it('answers 422 with {error:{message}} for malformed input', async () => {
    const missing = await request(app).post('/api/watchlist').send({});
    expect(missing.status).toBe(422);
    expect(missing.body.error.message).toBeTruthy();

    const nonNumeric = await addItem('abc');
    expect(nonNumeric.status).toBe(422);

    const longNote = await addItem(WHIP, 'x'.repeat(5001));
    expect(longNote.status).toBe(422);
    expect(longNote.body.error.status).toBe(422);
  });

  it('removes an item and answers 404 once it is gone', async () => {
    await addItem(WHIP);

    const removed = await request(app).delete(`/api/watchlist/${WHIP}`);
    expect(removed.status).toBe(200);
    expect(removed.body.api_item_id).toBe(String(WHIP));

    const again = await request(app).delete(`/api/watchlist/${WHIP}`);
    expect(again.status).toBe(404);
    expect(again.body.error.status).toBe(404);
  });

  it('updates the note and position, clearing a note with null', async () => {
    await addItem(WHIP, 'first note');

    const updated = await request(app)
      .patch(`/api/watchlist/${WHIP}`)
      .send({ note: 'second note', position: 7 });
    expect(updated.status).toBe(200);
    expect(updated.body.item).toMatchObject({ note: 'second note', position: 7 });

    const cleared = await request(app).patch(`/api/watchlist/${WHIP}`).send({ note: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.item.note).toBeNull();
  });

  it('answers 404 for an unknown watchlist id and 422 for a bad field', async () => {
    const missing = await request(app).patch('/api/watchlist/999999').send({ note: 'x' });
    expect(missing.status).toBe(404);

    await addItem(WHIP);
    const badPosition = await request(app).patch(`/api/watchlist/${WHIP}`).send({ position: 0 });
    expect(badPosition.status).toBe(422);

    const badNote = await request(app).patch(`/api/watchlist/${WHIP}`).send({ note: 42 });
    expect(badNote.status).toBe(422);

    const noFields = await request(app).patch(`/api/watchlist/${WHIP}`).send({});
    expect(noFields.status).toBe(400);
  });

  it('lists several items by position with their count and notes', async () => {
    await addItem(WHIP, 'whip note');
    await addItem(SWORD, 'sword note');
    await addItem(LOGS, 'logs note');

    // Manual reorder: logs to the front, whip to the back.
    await request(app).patch(`/api/watchlist/${LOGS}`).send({ position: 1 });
    await request(app).patch(`/api/watchlist/${WHIP}`).send({ position: 3 });

    const res = await request(app).get('/api/watchlist');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(3);
    expect(res.body.items.map((item) => item.api_item_id)).toEqual([
      String(LOGS),
      String(SWORD),
      String(WHIP)
    ]);
    expect(res.body.items.map((item) => item.note)).toEqual([
      'logs note',
      'sword note',
      'whip note'
    ]);
  });

  it('decorates every price with its kind and age, and keeps an unknown price null', async () => {
    await addItem(WHIP);
    await addItem(SWORD);
    await addItem(UNPRICED);

    const res = await request(app).get('/api/watchlist');
    expect(res.status).toBe(200);

    const whip = res.body.items.find((item) => item.api_item_id === String(WHIP)).price;
    // /latest wins; its age is the /latest cache time (00:01), not the catalogue's.
    expect(whip).toMatchObject({
      price: 1600000,
      source: 'latest',
      kind: 'live price',
      name: 'Abyssal whip',
      fetched_at: '2026-12-18T00:01:00.000Z',
      age_seconds: 240
    });

    const sword = res.body.items.find((item) => item.api_item_id === String(SWORD)).price;
    // Catalogue fallback; its age is the catalogue snapshot (00:00).
    expect(sword).toMatchObject({
      price: 18724,
      source: 'dump',
      kind: 'guide price (daily)',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: 300
    });

    const unpriced = res.body.items.find((item) => item.api_item_id === String(UNPRICED)).price;
    // Catalogued but priced nowhere: null with an honest unknown kind, never 0.
    expect(unpriced).toMatchObject({
      price: null,
      source: 'unknown',
      kind: 'unknown',
      fetched_at: null,
      age_seconds: null
    });
  });

  it('makes no upstream call on a repeated GET beyond the normal price path', async () => {
    await addItem(WHIP);

    weirdgloopMock.getItemMapping.mockClear();
    weirdgloopMock.getLatestPricesMeta.mockClear();

    await request(app).get('/api/watchlist');
    expect(weirdgloopMock.getItemMapping).toHaveBeenCalledTimes(1);
    expect(weirdgloopMock.getLatestPricesMeta).toHaveBeenCalledTimes(1);

    await request(app).get('/api/watchlist');
    // One catalogue read and one price read per GET - the same path as
    // /api/prices - and nothing else.
    expect(weirdgloopMock.getItemMapping).toHaveBeenCalledTimes(2);
    expect(weirdgloopMock.getLatestPricesMeta).toHaveBeenCalledTimes(2);

    expect(weirdgloopMock.getLatestEntries).not.toHaveBeenCalled();
    expect(weirdgloopMock.getLast90d).not.toHaveBeenCalled();

    // A read never starts a harvest or a wiki refresh.
    const harvest = getDatabase()
      .prepare("SELECT value FROM harvest_meta WHERE key = 'methods_stage'")
      .get();
    expect(harvest).toBeUndefined();
  });
});
