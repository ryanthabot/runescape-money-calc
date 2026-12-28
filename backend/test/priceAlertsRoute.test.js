// Route tests for GET/POST /api/price_alerts, DELETE /api/price_alerts/:id and
// POST /api/price_alerts/:id/rearm (issue #81, re-entered by #1291): the list
// shape, the 404/422 answers, the re-arm, and the local API guard's Origin
// check on the writes. The catalogue comes from the shared mock; the database
// is the throwaway per-file one.
const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase, getOne, run } = require('../src/models/database');

// The shared mock's guide price for the Abyssal whip (4151): what the
// catalogue merge answers for item.price, and so what base_price records.
const WHIP_GUIDE_PRICE = 1523456;

// A real calendar day far in the future, so no clock dependence.
const TARGET_DAY = '2027-06-01';

function listAlerts() {
  return getDatabase().prepare('SELECT * FROM price_alerts ORDER BY id').all();
}

async function createAlert(body) {
  const res = await request(app).post('/api/price_alerts').send(body);
  expect(res.status).toBe(201);
  return res.body.alert;
}

describe('/api/price_alerts', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getDatabase().prepare('DELETE FROM price_alerts').run();
  });

  describe('GET /', () => {
    it('starts empty', async () => {
      const res = await request(app).get('/api/price_alerts');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ count: 0, alerts: [] });
    });

    it('lists newest first with the full alert shape', async () => {
      const first = await createAlert({ item_id: 4151, kind: 'above', threshold: 2000000 });
      const second = await createAlert({ item_id: 995, kind: 'below', threshold: 2 });

      const res = await request(app).get('/api/price_alerts');
      expect(res.status).toBe(200);
      expect(res.body.count).toBe(2);
      expect(res.body.alerts.map((a) => a.id)).toEqual([second.id, first.id]);

      const alert = res.body.alerts[0];
      expect(Object.keys(alert).sort()).toEqual(
        [
          'id',
          'item_id',
          'item_name',
          'wiki_url',
          'kind',
          'threshold',
          'direction',
          'target_date',
          'state',
          'base_price',
          'created_at',
          'triggered_at',
          'trigger_price'
        ].sort()
      );
      expect(alert).toMatchObject({
        item_id: 995,
        item_name: 'Coins',
        kind: 'below',
        threshold: 2,
        direction: null,
        target_date: null,
        state: 'active',
        base_price: 1,
        triggered_at: null,
        trigger_price: null
      });
      expect(typeof alert.created_at).toBe('string');
    });

    it('filters by ?state=active and ?state=triggered', async () => {
      const active = await createAlert({ item_id: 4151, kind: 'above', threshold: 2000000 });
      const triggered = await createAlert({ item_id: 995, kind: 'below', threshold: 2 });
      run("UPDATE price_alerts SET state = 'triggered', triggered_at = ?, trigger_price = ? WHERE id = ?", [
        '2026-12-20T10:00:00.000Z',
        1,
        triggered.id
      ]);

      const activeRes = await request(app).get('/api/price_alerts?state=active');
      expect(activeRes.status).toBe(200);
      expect(activeRes.body.count).toBe(1);
      expect(activeRes.body.alerts[0].id).toBe(active.id);

      const triggeredRes = await request(app).get('/api/price_alerts?state=triggered');
      expect(triggeredRes.status).toBe(200);
      expect(triggeredRes.body.alerts.map((a) => a.id)).toEqual([triggered.id]);
    });

    it('answers 400 for a state that is neither active nor triggered', async () => {
      const res = await request(app).get('/api/price_alerts?state=archived');
      expect(res.status).toBe(400);
      expect(res.body.error.message).toMatch(/state/i);
    });

    it('serves item names from the cached catalogue and starts no fetch (reads stay read-only)', async () => {
      await createAlert({ item_id: 4151, kind: 'above', threshold: 2000000 });
      jest.clearAllMocks();

      const res = await request(app).get('/api/price_alerts');
      expect(res.status).toBe(200);
      expect(res.body.alerts[0].item_name).toBe('Abyssal whip');
      // The wiki page rides beside the name, by the one rule every route
      // uses: the catalogue's current name is the page title, encoded once.
      expect(res.body.alerts[0].wiki_url).toBe('https://runescape.wiki/w/Abyssal%20whip');
      expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
    });
  });

  describe('POST /', () => {
    it('creates an alert with the item\'s guide price as base_price (201)', async () => {
      const res = await request(app)
        .post('/api/price_alerts')
        .send({ item_id: 4151, kind: 'above', threshold: 2000000 });

      expect(res.status).toBe(201);
      expect(res.body.message).toBe('Price alert created');
      expect(res.body.alert).toMatchObject({
        id: expect.any(Number),
        item_id: 4151,
        item_name: 'Abyssal whip',
        kind: 'above',
        threshold: 2000000,
        direction: null,
        target_date: null,
        state: 'active',
        base_price: WHIP_GUIDE_PRICE,
        triggered_at: null,
        trigger_price: null
      });
      expect(typeof res.body.alert.created_at).toBe('string');
      expect(listAlerts()).toHaveLength(1);
    });

    it('stores a percent threshold as a number and coerces numeric strings', async () => {
      const move = await createAlert({
        item_id: 4151,
        kind: 'percent_move',
        threshold: '12.5',
        direction: 'down'
      });
      expect(move.threshold).toBe(12.5);
      expect(move.direction).toBe('down');

      const fall = await createAlert({
        item_id: 4151,
        kind: 'stops_falling',
        threshold: 10
      });
      expect(fall.threshold).toBe(10);
      expect(fall.direction).toBeNull();
    });

    it('creates an on_date alert with a real calendar day', async () => {
      const alert = await createAlert({ item_id: 4151, kind: 'on_date', target_date: TARGET_DAY });
      expect(alert).toMatchObject({
        kind: 'on_date',
        target_date: TARGET_DAY,
        threshold: null,
        base_price: WHIP_GUIDE_PRICE
      });
    });

    it('rejects an unknown kind with 422 { error: { message } }', async () => {
      const res = await request(app)
        .post('/api/price_alerts')
        .send({ item_id: 4151, kind: 'sometime', threshold: 5 });
      expect(res.status).toBe(422);
      expect(res.body.error.status).toBe(422);
      expect(typeof res.body.error.message).toBe('string');
      expect(listAlerts()).toHaveLength(0);
    });

    it.each([
      ['missing', { item_id: 4151, kind: 'above' }],
      ['zero', { item_id: 4151, kind: 'above', threshold: 0 }],
      ['negative', { item_id: 4151, kind: 'above', threshold: -5 }],
      ['not a number', { item_id: 4151, kind: 'above', threshold: 'lots' }],
      ['above the highest Grand Exchange price', { item_id: 4151, kind: 'above', threshold: 2147483648 }],
      ['missing for percent_move', { item_id: 4151, kind: 'percent_move', direction: 'up' }]
    ])('rejects a %s threshold with 422', async (_name, body) => {
      const res = await request(app).post('/api/price_alerts').send(body);
      expect(res.status).toBe(422);
      expect(res.body.error.status).toBe(422);
      expect(typeof res.body.error.message).toBe('string');
      expect(listAlerts()).toHaveLength(0);
    });

    it.each([
      ['missing', { item_id: 4151, kind: 'percent_move', threshold: 10 }],
      ['not up or down', { item_id: 4151, kind: 'percent_move', threshold: 10, direction: 'sideways' }]
    ])('rejects a %s direction for percent_move with 422', async (_name, body) => {
      const res = await request(app).post('/api/price_alerts').send(body);
      expect(res.status).toBe(422);
      expect(res.body.error.message).toMatch(/direction/i);
      expect(listAlerts()).toHaveLength(0);
    });

    it.each([
      ['missing', { item_id: 4151, kind: 'on_date' }],
      ['not a real calendar day', { item_id: 4151, kind: 'on_date', target_date: '2026-02-30' }],
      ['not YYYY-MM-DD', { item_id: 4151, kind: 'on_date', target_date: 'June 1st' }],
      ['not a full date', { item_id: 4151, kind: 'on_date', target_date: '2027-6-1' }]
    ])('rejects an on_date alert whose target_date is %s with 422', async (_name, body) => {
      const res = await request(app).post('/api/price_alerts').send(body);
      expect(res.status).toBe(422);
      expect(res.body.error.message).toMatch(/target_date/i);
      expect(listAlerts()).toHaveLength(0);
    });

    it('rejects a malformed item_id with 422', async () => {
      for (const item_id of [undefined, 'abc', 0, 1.5, -4]) {
        const res = await request(app)
          .post('/api/price_alerts')
          .send({ item_id, kind: 'above', threshold: 5 });
        expect(res.status).toBe(422);
      }
      expect(listAlerts()).toHaveLength(0);
    });

    it('answers 404 for an item the catalogue does not hold', async () => {
      const res = await request(app)
        .post('/api/price_alerts')
        .send({ item_id: 999999, kind: 'above', threshold: 5 });
      expect(res.status).toBe(404);
      expect(res.body.error.status).toBe(404);
      expect(listAlerts()).toHaveLength(0);
    });

    it('records base_price null for a catalogue item without a price', async () => {
      const alert = await createAlert({ item_id: 901, kind: 'above', threshold: 5 });
      expect(alert.item_name).toBe('Unpriced relic');
      expect(alert.base_price).toBeNull();
    });

    it('refuses a cross-site POST with 403 and writes nothing', async () => {
      const res = await request(app)
        .post('/api/price_alerts')
        .set('Origin', 'https://attacker.example')
        .send({ item_id: 4151, kind: 'above', threshold: 2000000 });
      expect(res.status).toBe(403);
      expect(res.body.error.status).toBe(403);
      expect(listAlerts()).toHaveLength(0);
    });
  });

  describe('DELETE /:id', () => {
    it('deletes an alert', async () => {
      const alert = await createAlert({ item_id: 4151, kind: 'above', threshold: 2000000 });

      const res = await request(app).delete(`/api/price_alerts/${alert.id}`);
      expect(res.status).toBe(200);
      expect(res.body.id).toBe(alert.id);
      expect(listAlerts()).toHaveLength(0);
    });

    it('answers 404 for a missing id', async () => {
      const res = await request(app).delete('/api/price_alerts/999999');
      expect(res.status).toBe(404);
      expect(res.body.error.status).toBe(404);
    });

    it('answers 404 for a malformed id', async () => {
      const res = await request(app).delete('/api/price_alerts/not-a-number');
      expect(res.status).toBe(404);
    });
  });

  describe('POST /:id/rearm', () => {
    it('returns a triggered alert to active with a new base price and no trigger fields', async () => {
      const alert = await createAlert({ item_id: 4151, kind: 'above', threshold: 100 });
      run("UPDATE price_alerts SET state = 'triggered', triggered_at = ?, trigger_price = ? WHERE id = ?", [
        '2026-12-20T10:00:00.000Z',
        150,
        alert.id
      ]);

      const res = await request(app).post(`/api/price_alerts/${alert.id}/rearm`);
      expect(res.status).toBe(200);
      expect(res.body.alert).toMatchObject({
        id: alert.id,
        state: 'active',
        base_price: WHIP_GUIDE_PRICE,
        triggered_at: null,
        trigger_price: null
      });
      expect(alertRow(alert.id).state).toBe('active');
    });

    it('answers 404 for a missing id', async () => {
      const res = await request(app).post('/api/price_alerts/999999/rearm');
      expect(res.status).toBe(404);
      expect(res.body.error.status).toBe(404);
    });
  });

  describe('POST /evaluate', () => {
    // No price_history row is seeded: runAlerts falls back to the cached
    // catalogue's guide price (the whip's 1,523,456), the same fallback the
    // hourly tick takes on a day the snapshot has not written yet.
    it('runs the poller\'s evaluation now: a crossing alert fires, its row carries the trigger', async () => {
      const alert = await createAlert({ item_id: 4151, kind: 'above', threshold: 1500000 });

      const res = await request(app).post('/api/price_alerts/evaluate');
      expect(res.status).toBe(200);
      expect(res.body.fired).toBe(1);
      expect(alertRow(alert.id)).toMatchObject({
        state: 'triggered',
        trigger_price: WHIP_GUIDE_PRICE
      });
      expect(typeof alertRow(alert.id).triggered_at).toBe('string');

      // A second pass is the same once-only guard the tick has: the fired
      // alert is never re-marked, and the answer says so.
      const again = await request(app).post('/api/price_alerts/evaluate');
      expect(again.status).toBe(200);
      expect(again.body.fired).toBe(0);
    });

    it('leaves an alert alone whose condition the prices do not meet', async () => {
      const alert = await createAlert({ item_id: 4151, kind: 'above', threshold: 2000000 });

      const res = await request(app).post('/api/price_alerts/evaluate');
      expect(res.status).toBe(200);
      expect(res.body.fired).toBe(0);
      expect(alertRow(alert.id).state).toBe('active');
      expect(alertRow(alert.id).triggered_at).toBeNull();
    });

    it('refuses a cross-site POST with 403 and evaluates nothing', async () => {
      const alert = await createAlert({ item_id: 4151, kind: 'above', threshold: 100 });

      const res = await request(app)
        .post('/api/price_alerts/evaluate')
        .set('Origin', 'https://attacker.example');
      expect(res.status).toBe(403);
      expect(alertRow(alert.id).state).toBe('active');
    });
  });
});

function alertRow(id) {
  return getOne('SELECT * FROM price_alerts WHERE id = ?', [id]);
}
