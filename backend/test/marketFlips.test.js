const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const livePricesMock = require('./livePricesMock');

// Frozen clock: every trade time below is built relative to NOW, so ages and
// staleness are deterministic (the shared livePricesMock's own times are
// absolute and land 22:00–22:27 on this clock).
const NOW = Date.parse('2026-12-17T22:30:00.000Z');
let dateNowSpy;
beforeAll(() => {
  dateNowSpy = jest.spyOn(Date, 'now').mockImplementation(() => NOW);
});
afterAll(() => {
  dateNowSpy.mockRestore();
});

function ago(seconds) {
  return new Date(NOW - seconds * 1000).toISOString();
}

function item(id, name, { members = false, limit = 10 } = {}) {
  return {
    id,
    name,
    examine: 'fixture',
    members,
    icon: null,
    highalch: 0,
    lowalch: 0,
    limit,
    value: 1,
    price: 1,
    volume: null
  };
}

function latestFor(id, { buy, sell, buyAge = 60, sellAge = 60 }) {
  const entry = { buy, sell };
  if (buy === undefined) {
    entry.buy = null;
    entry.buyTime = null;
  } else {
    entry.buyTime = ago(buyAge);
  }
  if (sell === undefined) {
    entry.sell = null;
    entry.sellTime = null;
  } else {
    entry.sellTime = ago(sellAge);
  }
  return [String(id), entry];
}

// Block averages equal to the instant quotes (deviation 0 → never erratic)
// with big volumes (→ never thin) unless a test overrides them.
function blocksFor(id, { buy, sell, buyVolume = 100000, sellVolume = 100000 } = {}) {
  return [
    String(id),
    { buy, sell, buyVolume, sellVolume }
  ];
}

function snap(fetchedAt, items, blockTime) {
  return { fetchedAt, items, blockTime };
}

const SNAPSHOT_TIME = '2026-12-17T22:29:00.000Z'; // 1 min before NOW → stale false
const BLOCK_TIME = '2026-12-17T22:25:00.000Z';
const BLOCK_TIME_1H = '2026-12-17T21:30:00.000Z';

// Queue one request's worth of snapshots (Promise.all calls getLatest, then
// getAverages('5m'), then getAverages('1h'), in that order).
function queueSnapshots({ latest, fiveMin, oneHour }) {
  livePricesMock.getLatest.mockResolvedValueOnce(latest);
  livePricesMock.getAverages.mockResolvedValueOnce(fiveMin).mockResolvedValueOnce(oneHour);
}

describe('GET /api/market/flips — ranking from the recorded snapshot mock', () => {
  it('ranks the flippable catalogue by after-tax window profit with exact figures', async () => {
    // Default mocks: the whip (4151) and Magic logs (1513) trade on both
    // sides; every other catalogue item lacks a /latest entry.
    const res = await request(app).get('/api/market/flips');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);

    // Magic logs: buy at 721 (instant-sell), sell at 736 (instant-buy),
    // tax floor(736 × 0.02) = 14 → margin 1; limit 12,000 → window 12,000.
    const logs = res.body.items[0];
    expect(logs).toMatchObject({
      id: 1513,
      name: 'Magic logs',
      members: true,
      instant_buy: {
        price: 736,
        time: '2026-12-17T22:24:50.000Z',
        age_seconds: 310,
        kind: 'reported-trade'
      },
      instant_sell: {
        price: 721,
        time: '2026-12-17T22:26:50.000Z',
        age_seconds: 190,
        kind: 'reported-trade'
      },
      buy_limit: { value: 12000, kind: 'wiki-stated', source: 'RuneScape Wiki item mapping' },
      tax: { per_item: 14, exempt: false, kind: 'live-computed' },
      margin_per_item: 1,
      margin_pct: 0.14,
      quantity: 12000,
      window_profit: 12000,
      fill: {
        buy: { hours: 0.14, per_hour: 88515 }, // 12000 / 88515 sellers' rate
        sell: { hours: 0.09, per_hour: 127138 } // 12000 / 127138 buyers' rate
      },
      risks: [],
      wiki_url: 'https://runescape.wiki/w/Magic%20logs',
      icon: 'https://runescape.wiki/w/Special:FilePath/Magic_logs.png'
    });

    // The whip is a negative-margin flip on this snapshot (instant-buy 69,841
    // sits below instant-sell 75,000) — ranked last, honest, not hidden.
    const whip = res.body.items[1];
    expect(whip.id).toBe(4151);
    expect(whip.margin_per_item).toBe(-6555); // 69,841 − 1,396 tax − 75,000
    expect(whip.window_profit).toBe(-26220); // × limit 4
    expect(whip.margin_pct).toBe(-8.74);
    expect(whip.risks).toEqual([]);
  });

  it('is deterministic: the same recorded snapshot answers the same body twice', async () => {
    const first = await request(app).get('/api/market/flips');
    const second = await request(app).get('/api/market/flips');
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
  });

  it('carries snapshot kind+age at the top level (fetchedAt, stale, block times)', async () => {
    const res = await request(app).get('/api/market/flips');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('reported-trades');
    // The stalest of the mock's three snapshots is /latest at 22:00, which on
    // the frozen clock is a full refresh interval old → stale.
    expect(res.body.fetchedAt).toBe('2026-12-17T22:00:00.000Z');
    expect(res.body.stale).toBe(true);
    expect(res.body.asOf).toBe(new Date(NOW).toISOString());
    expect(res.body.blocks).toEqual({
      '5m': { block_time: '2026-12-17T22:20:00.000Z', fetched_at: '2026-12-17T22:02:00.000Z' },
      '1h': { block_time: '2026-12-17T20:00:00.000Z', fetched_at: '2026-12-17T22:01:00.000Z' }
    });
  });

  it('answers stale false when every snapshot is inside its own interval', async () => {
    queueSnapshots({
      latest: snap(ago(30), {}),
      fiveMin: snap(ago(30), {}, BLOCK_TIME),
      oneHour: snap(ago(30), {}, BLOCK_TIME_1H)
    });
    const res = await request(app).get('/api/market/flips');
    expect(res.status).toBe(200);
    expect(res.body.stale).toBe(false);
  });

  it('answers stale true when only /latest is past its one-minute interval', async () => {
    queueSnapshots({
      latest: snap(ago(61), {}),
      fiveMin: snap(ago(30), {}, BLOCK_TIME),
      oneHour: snap(ago(30), {}, BLOCK_TIME_1H)
    });
    const res = await request(app).get('/api/market/flips');
    expect(res.status).toBe(200);
    expect(res.body.stale).toBe(true);
  });

  it('answers stale true when only an average is past its five-minute interval', async () => {
    queueSnapshots({
      latest: snap(ago(30), {}),
      fiveMin: snap(ago(301), {}, BLOCK_TIME),
      oneHour: snap(ago(30), {}, BLOCK_TIME_1H)
    });
    const res = await request(app).get('/api/market/flips');
    expect(res.status).toBe(200);
    expect(res.body.stale).toBe(true);
  });
});

describe('GET /api/market/flips — exclusions with labelled reasons', () => {
  // Items covering every exclusion reason plus one ranked flip.
  const EXCLUSION_ITEMS = [
    item(401, 'Flip blade'),
    item(406, 'No limit charm', { limit: null }),
    item(407, 'Half quoted'), // sell side missing below
    item(408, 'Zero price'), // sell price 0 below
    item(412, 'Ghost item') // no /latest entry at all
  ];

  function queueExclusionSnapshots() {
    queueSnapshots({
      latest: snap(
        SNAPSHOT_TIME,
        Object.fromEntries([
          latestFor(401, { buy: 10000, sell: 8000 }),
          latestFor(407, { buy: 10000 }), // sell side never seen
          latestFor(408, { buy: 10000, sell: 0 })
        ])
      ),
      fiveMin: snap(SNAPSHOT_TIME, Object.fromEntries([blocksFor(401, { buy: 10000, sell: 8000 })]), BLOCK_TIME),
      oneHour: snap(SNAPSHOT_TIME, Object.fromEntries([blocksFor(401, { buy: 10000, sell: 8000 })]), BLOCK_TIME_1H)
    });
  }

  it('excludes unflippable items with their reason; counts stay exact', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(EXCLUSION_ITEMS);
    queueExclusionSnapshots();
    const res = await request(app).get('/api/market/flips');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.items.map((i) => i.id)).toEqual([401]);
    expect(res.body.excluded_counts).toEqual({
      no_limit: 1,
      no_buy_quote: 1,
      no_sell_quote: 1,
      no_known_price: 1
    });
    expect(res.body.excluded_total).toBe(4);
    // Mapping order, each with its labelled reason.
    expect(res.body.excluded).toEqual([
      { id: 406, name: 'No limit charm', reason: 'no_limit' },
      { id: 407, name: 'Half quoted', reason: 'no_sell_quote' },
      { id: 408, name: 'Zero price', reason: 'no_known_price' },
      { id: 412, name: 'Ghost item', reason: 'no_buy_quote' }
    ]);
  });

  it('caps the excluded list at 50 names while the counts stay exact', async () => {
    const many = [item(1000, 'Flippable one')];
    for (let i = 0; i < 60; i += 1) many.push(item(2000 + i, `Unlimited thing ${i}`, { limit: null }));
    weirdgloop.getItemMapping.mockResolvedValueOnce(many);
    queueSnapshots({
      latest: snap(SNAPSHOT_TIME, Object.fromEntries([latestFor(1000, { buy: 10000, sell: 8000 })])),
      fiveMin: snap(SNAPSHOT_TIME, Object.fromEntries([blocksFor(1000, { buy: 10000, sell: 8000 })]), BLOCK_TIME),
      oneHour: snap(SNAPSHOT_TIME, Object.fromEntries([blocksFor(1000, { buy: 10000, sell: 8000 })]), BLOCK_TIME_1H)
    });
    const res = await request(app).get('/api/market/flips');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.excluded_counts.no_limit).toBe(60);
    expect(res.body.excluded_total).toBe(60);
    expect(res.body.excluded).toHaveLength(50);
    expect(res.body.excluded[0]).toEqual({ id: 2000, name: 'Unlimited thing 0', reason: 'no_limit' });
    expect(res.body.excluded[49]).toEqual({ id: 2049, name: 'Unlimited thing 49', reason: 'no_limit' });
  });
});

describe('GET /api/market/flips — risk labels', () => {
  const RISK_ITEMS = [
    item(401, 'Flip blade'), // healthy
    item(402, 'Stale shard'), // buy side traded 1000s ago
    item(403, 'Thin relic', { members: true, limit: 100 }), // 20/hour against limit 100
    item(404, 'Erratic orb', { members: true }), // 1h average 100% off the instant quote
    item(409, 'All risks', { members: true, limit: 20000 }) // thin + erratic + stale
  ];

  function queueRiskSnapshots() {
    queueSnapshots({
      latest: snap(
        SNAPSHOT_TIME,
        Object.fromEntries([
          latestFor(401, { buy: 10000, sell: 8000 }),
          latestFor(402, { buy: 10000, sell: 8000, buyAge: 1000 }),
          latestFor(403, { buy: 10000, sell: 8000 }),
          latestFor(404, { buy: 10000, sell: 8000 }),
          latestFor(409, { buy: 10000, sell: 8000, buyAge: 1000, sellAge: 1000 })
        ])
      ),
      fiveMin: snap(
        SNAPSHOT_TIME,
        Object.fromEntries([
          blocksFor(401, { buy: 10000, sell: 8000 }),
          blocksFor(402, { buy: 10000, sell: 8000 }),
          // 403 has no 5m block: its only volume evidence is the slow 1h block
          blocksFor(404, { buy: 10000, sell: 8000 })
        ]),
        BLOCK_TIME
      ),
      oneHour: snap(
        SNAPSHOT_TIME,
        Object.fromEntries([
          blocksFor(401, { buy: 10000, sell: 8000 }),
          blocksFor(402, { buy: 10000, sell: 8000 }),
          // 20/hour → limit 100 fills in 5 hours on both sides → thin
          blocksFor(403, { buy: 10000, sell: 8000, buyVolume: 20, sellVolume: 20 }),
          // 1h buy average 20,000 vs instant 10,000 → erratic
          blocksFor(404, { buy: 20000, sell: 8000 }),
          // volume 1 → hours in the thousands → thin; 200%/62.5% off → erratic
          blocksFor(409, { buy: 30000, sell: 3000, buyVolume: 1, sellVolume: 1 })
        ]),
        BLOCK_TIME_1H
      )
    });
  }

  it('labels stale, thin and erratic items, healthy ones unlabeled, in canonical order', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(RISK_ITEMS);
    queueRiskSnapshots();
    const res = await request(app).get('/api/market/flips');
    expect(res.status).toBe(200);
    const byId = new Map(res.body.items.map((record) => [record.id, record]));
    expect(res.body.total).toBe(5);
    expect(byId.get(401).risks).toEqual([]);
    expect(byId.get(402).risks).toEqual(['stale']);
    expect(byId.get(403).risks).toEqual(['thin']);
    expect(byId.get(404).risks).toEqual(['erratic']);
    expect(byId.get(409).risks).toEqual(['thin', 'erratic', 'stale']);
  });

  it('states the thresholds in the response assumptions', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(RISK_ITEMS);
    queueRiskSnapshots();
    const res = await request(app).get('/api/market/flips');
    expect(res.body.assumptions.risks).toContain('4 hours');
    expect(res.body.assumptions.risks).toContain('20%');
    expect(res.body.assumptions.risks).toContain('15 minutes');
    expect(res.body.assumptions.window).toContain('4 hours');
  });
});

describe('GET /api/market/flips — sort, direction, members, pagination', () => {
  // Three flips with distinct window profits, and A/C tying on every key.
  const SORT_ITEMS = [
    item(501, 'Sort blade'), // margin 780 (11,000 − 220 tax − 10,000), limit 10 → window 7,800
    item(502, 'Sort plate', { limit: 200 }), // margin 58 (2,100 − 42 − 2,000) → window 11,600
    item(503, 'Sort orb') // same as blade: tie, resolved by id
  ];

  function queueSortSnapshots() {
    const quotes = Object.fromEntries([
      latestFor(501, { buy: 11000, sell: 10000 }),
      latestFor(502, { buy: 2100, sell: 2000 }),
      latestFor(503, { buy: 11000, sell: 10000 })
    ]);
    const blocks = Object.fromEntries([
      blocksFor(501, { buy: 11000, sell: 10000 }),
      blocksFor(502, { buy: 2100, sell: 2000 }),
      blocksFor(503, { buy: 11000, sell: 10000 })
    ]);
    queueSnapshots({
      latest: snap(SNAPSHOT_TIME, quotes),
      fiveMin: snap(SNAPSHOT_TIME, blocks, BLOCK_TIME),
      oneHour: snap(SNAPSHOT_TIME, blocks, BLOCK_TIME_1H)
    });
  }

  it('defaults to window_profit desc with id breaking ties', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SORT_ITEMS);
    queueSortSnapshots();
    const res = await request(app).get('/api/market/flips');
    expect(res.status).toBe(200);
    expect(res.body.sort).toBe('window_profit');
    expect(res.body.direction).toBe('desc');
    expect(res.body.items.map((i) => i.id)).toEqual([502, 501, 503]); // 11600, then 7800 tie by id
  });

  it('sorts by margin and margin_pct, flipping direction', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SORT_ITEMS);
    queueSortSnapshots();
    const byMargin = await request(app).get('/api/market/flips').query({ sort: 'margin', direction: 'asc' });
    expect(byMargin.status).toBe(200);
    // margin 58 first, then the 780 tie by id
    expect(byMargin.body.items.map((i) => i.id)).toEqual([502, 501, 503]);

    weirdgloop.getItemMapping.mockResolvedValueOnce(SORT_ITEMS);
    queueSortSnapshots();
    const byPct = await request(app).get('/api/market/flips').query({ sort: 'margin_pct' });
    expect(byPct.status).toBe(200);
    // pct: plate 2.9, blade/orb 7.8 → desc
    expect(byPct.body.items.map((i) => i.id)).toEqual([501, 503, 502]);
  });

  it('paginates the ranked list without losing total', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SORT_ITEMS);
    queueSortSnapshots();
    const res = await request(app).get('/api/market/flips').query({ limit: 2, offset: 1 });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    expect(res.body.limit).toBe(2);
    expect(res.body.offset).toBe(1);
    expect(res.body.items.map((i) => i.id)).toEqual([501, 503]);
  });

  it('filters by members on both the ranked list and the excluded counts', async () => {
    const MIXED = [
      item(401, 'Flip blade'), // f2p flip
      item(403, 'Thin relic', { members: true }),
      item(404, 'Erratic orb', { members: true }),
      item(409, 'All risks', { members: true, limit: 20000 }),
      item(406, 'No limit charm', { limit: null }), // f2p exclusion
      item(412, 'Ghost item') // f2p exclusion
    ];
    const quotes = Object.fromEntries([
      latestFor(401, { buy: 10000, sell: 8000 }),
      latestFor(403, { buy: 10000, sell: 8000 }),
      latestFor(404, { buy: 10000, sell: 8000 }),
      latestFor(409, { buy: 10000, sell: 8000, buyAge: 1000, sellAge: 1000 })
    ]);
    const blocks = Object.fromEntries([
      blocksFor(401, { buy: 10000, sell: 8000 }),
      blocksFor(403, { buy: 10000, sell: 8000, buyVolume: 20, sellVolume: 20 }),
      blocksFor(404, { buy: 20000, sell: 8000 }),
      blocksFor(409, { buy: 30000, sell: 3000, buyVolume: 1, sellVolume: 1 })
    ]);

    weirdgloop.getItemMapping.mockResolvedValueOnce(MIXED);
    queueSnapshots({
      latest: snap(SNAPSHOT_TIME, quotes),
      fiveMin: snap(SNAPSHOT_TIME, blocks, BLOCK_TIME),
      oneHour: snap(SNAPSHOT_TIME, blocks, BLOCK_TIME_1H)
    });
    const members = await request(app).get('/api/market/flips').query({ members: 'members' });
    expect(members.status).toBe(200);
    expect(members.body.items.map((i) => i.id)).toEqual([409, 403, 404]);
    // The f2p items were filtered, not excluded: nothing counts against them.
    expect(members.body.excluded_counts).toEqual({ no_limit: 0, no_buy_quote: 0, no_sell_quote: 0, no_known_price: 0 });
    expect(members.body.excluded).toEqual([]);

    weirdgloop.getItemMapping.mockResolvedValueOnce(MIXED);
    queueSnapshots({
      latest: snap(SNAPSHOT_TIME, quotes),
      fiveMin: snap(SNAPSHOT_TIME, blocks, BLOCK_TIME),
      oneHour: snap(SNAPSHOT_TIME, blocks, BLOCK_TIME_1H)
    });
    const f2p = await request(app).get('/api/market/flips').query({ members: 'f2p' });
    expect(f2p.status).toBe(200);
    expect(f2p.body.items.map((i) => i.id)).toEqual([401]);
    expect(f2p.body.excluded.map((e) => e.id)).toEqual([406, 412]);
  });
});

describe('GET /api/market/flips — validation and upstream failure', () => {
  it('rejects Object.prototype names as sort keys', async () => {
    // `sort in FLIP_SORTS` walks the prototype chain, so these used to pass
    // validation and answer 200 in insertion order instead of naming the sorts.
    for (const name of [
      'constructor',
      'toString',
      'hasOwnProperty',
      'valueOf',
      'isPrototypeOf',
      'propertyIsEnumerable',
      'toLocaleString',
      '__proto__',
      '__defineGetter__'
    ]) {
      const res = await request(app).get('/api/market/flips').query({ sort: name });
      expect(res.status).toBe(400);
    }
  });

  it('answers 400 for junk params', async () => {
    expect((await request(app).get('/api/market/flips').query({ sort: 'junk' })).status).toBe(400);
    expect((await request(app).get('/api/market/flips').query({ direction: 'up' })).status).toBe(400);
    expect((await request(app).get('/api/market/flips').query({ members: 'some' })).status).toBe(400);
    expect((await request(app).get('/api/market/flips').query({ limit: 0 })).status).toBe(400);
    expect((await request(app).get('/api/market/flips').query({ offset: -1 })).status).toBe(400);
    expect((await request(app).get('/api/market/flips').query({ limit: 'lots' })).status).toBe(400);
  });

  it('propagates a failed snapshot as 502 instead of answering an empty ranking', async () => {
    livePricesMock.getLatest.mockRejectedValueOnce(
      Object.assign(new Error('Live prices unavailable (upstream failed recently)'), { status: 502 })
    );
    const res = await request(app).get('/api/market/flips');
    expect(res.status).toBe(502);
    expect(res.body.error.message).toBe('Live prices unavailable (upstream failed recently)');
  });
});
