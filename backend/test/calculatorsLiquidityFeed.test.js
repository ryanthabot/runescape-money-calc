const { useThrowawayDataDir } = require('./setup');

// Throwaway database before the app is required (see setup.js).
useThrowawayDataDir();

// The calculators' volume reads go through the real live-prices client
// (services/livePrices.js) here, with only axios stubbed by the recorded
// feed fixtures, so this suite pins the politeness rule at the socket's door:
// one upstream request per block endpoint per calculator request, whatever
// the number of rows, and no request at all inside the endpoint's in-use
// interval - the same cache the item page reads, never a request per item.
// The offline guard's counters stay at zero: nothing reached past axios.
jest.mock('axios', () => {
  const get = jest.fn();
  const client = { get };
  return { __esModule: true, default: { get, create: () => client }, get, create: () => client };
});
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const axiosMock = require('axios').default;
const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const offlineGuard = require('./offlineGuard');
const dropHarvest = require('../src/services/dropHarvest');
const { getDatabase } = require('../src/models/database');

const LATEST = require('./fixtures/rs-live-latest.json');
const FIVE_MIN = require('./fixtures/rs-live-5m.json');
const ONE_HOUR = require('./fixtures/rs-live-1h.json');

const BASE_URL = 'https://prices.runescape.wiki/api/v2/rs';
const FIVE_MIN_URL = `${BASE_URL}/5m`;
const ONE_HOUR_URL = `${BASE_URL}/1h`;

const item = (id, name, price) => ({
  id,
  name,
  examine: '',
  members: false,
  icon: null,
  highalch: 0,
  lowalch: 0,
  limit: 100,
  value: price,
  price,
  volume: null
});

// The recorded feed lists Cannonball (2), Magic logs (1513) and the whip
// (4151) in its hour; a catalogue that prices a smithing table over them and
// a drop table of many lines.
const CATALOGUE = [
  ...weirdgloop.FIXTURE_ITEMS,
  item(5001, 'Bronze bar', 100),
  item(5002, 'Bronze sword', 800),
  item(5003, 'Bronze med helm', 5000),
  item(2138, 'Raw chicken', 36)
];

function seedChicken(lines) {
  const db = getDatabase();
  db.exec('DELETE FROM monsters; DELETE FROM monster_drops;');
  dropHarvest.ensureDropValueColumn(db);
  db.prepare(
    `INSERT INTO monsters
       (page_name, version_anchor, name, combat_level, life_points,
        slayer_category, slayer_level, is_members_only)
     VALUES ('Chicken', '', 'Chicken', 1, 50, '["birds"]', 1, 0)`
  ).run();
  const insert = db.prepare(
    `INSERT INTO monster_drops
       (page_name, dropped_from, line_key, item_name, item_id, quantity_low,
        quantity_high, rolls, rarity_raw, rarity_fraction, rare_drop_table,
        needs_exact_rarity, drop_value)
     VALUES ('Chicken', 'Chicken', ?, 'Magic logs', 1513, 1, 1, 1, 'Always', 1, 0, NULL, 0)`
  );
  for (let i = 0; i < lines; i += 1) insert.run(`line-${i}`);
}

const liveCalls = () => axiosMock.get.mock.calls.map((call) => call[0]).filter((url) => url.startsWith(BASE_URL));

// A manual clock: the real client keeps its snapshots for the module's
// lifetime, so each test starts ten minutes on - past the block endpoints'
// five-minute in-use interval - and its first calculator request refreshes.
let clock = Date.parse('2026-12-29T12:00:00Z');
let nowSpy;

beforeEach(() => {
  clock += 10 * 60 * 1000;
  nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
  axiosMock.get.mockReset();
  offlineGuard.resetOfflineGuardViolations();
  axiosMock.get.mockImplementation(async (url) => {
    if (url === `${BASE_URL}/latest`) return { data: LATEST };
    if (url === FIVE_MIN_URL) return { data: FIVE_MIN };
    if (url === ONE_HOUR_URL) return { data: ONE_HOUR };
    throw new Error(`unexpected URL ${url}`);
  });
  weirdgloop.getItemMapping.mockResolvedValue(CATALOGUE);
  weirdgloop.getLatestPrices.mockResolvedValue({});
});

afterEach(() => {
  nowSpy.mockRestore();
});

describe('one upstream request per block endpoint per calculator request', () => {
  it('a smithing table of 42 rows costs one /1h and one /5m request, and serves the recorded volume', async () => {
    const res = await request(app).get('/api/calculators/smithing').query({ metal: 'bronze' }).expect(200);
    expect(res.body.rows).toHaveLength(42);
    expect(liveCalls().filter((url) => url === ONE_HOUR_URL)).toHaveLength(1);
    expect(liveCalls().filter((url) => url === FIVE_MIN_URL)).toHaveLength(1);
    // The identifying User-Agent rides on each (the shared politeness core).
    for (const call of axiosMock.get.mock.calls) {
      if (call[0].startsWith(BASE_URL)) {
        expect(call[1].headers['User-Agent']).toMatch(/^RS3-MoneyCalc\/2\.0 /);
      }
    }
    // Every row carries the fields, read from the one snapshot.
    for (const row of res.body.rows) expect(Object.prototype.hasOwnProperty.call(row, 'volume')).toBe(true);
    expect(offlineGuard.blockedConnectionsCount()).toBe(0);
  });

  it('a drop table of 30 lines costs one /1h and one /5m request, never one per line', async () => {
    seedChicken(30);
    const res = await request(app)
      .get('/api/calculators/drops')
      .query({ monster: 'Chicken', kills_per_hour: 100 })
      .expect(200);
    expect(res.body.drops).toHaveLength(30);
    expect(liveCalls().filter((url) => url === ONE_HOUR_URL)).toHaveLength(1);
    expect(liveCalls().filter((url) => url === FIVE_MIN_URL)).toHaveLength(1);
    // The recorded hour: Magic logs traded 127,138 + 88,515.
    for (const line of res.body.drops) {
      expect(line.volume).toEqual({ one_hour: 215653, five_minute: 183, fetched_at: expect.any(String) });
      expect(line.liquidity).toBe('liquid'); // 100 an hour against 215,653 traded
      expect(line.sell_through_minutes).toBe(0.03);
    }
    expect(offlineGuard.blockedConnectionsCount()).toBe(0);
  });

  it('a second calculator request inside the in-use interval makes no upstream request', async () => {
    await request(app).get('/api/calculators/smithing').query({ metal: 'bronze' }).expect(200);
    const afterFirst = liveCalls().length;
    expect(afterFirst).toBe(2);

    await request(app).get('/api/calculators/smithing').query({ metal: 'iron' }).expect(200);
    seedChicken(3);
    await request(app).get('/api/calculators/drops').query({ monster: 'Chicken' }).expect(200);
    await request(app).get('/api/calculators/machines/plank-maker').expect(200);

    expect(liveCalls()).toHaveLength(afterFirst);
    expect(offlineGuard.blockedConnectionsCount()).toBe(0);
  });
});
