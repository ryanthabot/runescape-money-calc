const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const livePricesMock = require('./livePricesMock');

describe('GET /api/prices', () => {
  it('returns batched prices preferring /latest with dump fallback', async () => {
    const res = await request(app).get('/api/prices').query({ ids: '4151,995' });
    expect(res.status).toBe(200);

    const whip = res.body.prices['4151'];
    expect(whip).toBeDefined();
    expect(whip.price).toBe(1600000); // live latest
    expect(whip.source).toBe('latest');
    expect(whip.name).toBe('Abyssal whip');
    expect(whip.highalch).toBe(72000);
    expect(whip.lowalch).toBe(48000);
    expect(whip.limit).toBe(4);
    expect(whip.volume).toBe(1234);

    const coins = res.body.prices['995'];
    expect(coins).toBeDefined();
    expect(coins.price).toBe(1); // dump fallback
    expect(coins.source).toBe('dump');
  });

  it('supports a single id', async () => {
    const res = await request(app).get('/api/prices').query({ ids: '4151' });
    expect(res.status).toBe(200);
    expect(res.body.prices['4151'].price).toBe(1600000);
  });

  it('carries the canonical wiki page address beside the name', async () => {
    // A list that resolves names here links them (item nicknames on
    // Settings), the way search answers carry wiki_url. The address is
    // pageUrl()'s, the app's one encoder.
    const res = await request(app).get('/api/prices').query({ ids: '4151' });
    expect(res.status).toBe(200);
    expect(res.body.prices['4151'].wiki_url).toBe('https://runescape.wiki/w/Abyssal%20whip');
  });

  it('omits unknown item ids', async () => {
    const res = await request(app).get('/api/prices').query({ ids: '4151,987654' });
    expect(res.status).toBe(200);
    expect(res.body.prices['987654']).toBeUndefined();
    expect(res.body.prices['4151']).toBeDefined();
  });

  it('answers price null and source unknown for a catalogued item priced nowhere', async () => {
    // The unpriced relic is in the catalogue but no source has a number: no
    // /latest entry, no dump price and no value. A fabricated 0 labelled
    // 'dump' would defeat the unknown-vs-zero distinction the frontend builds on.
    const res = await request(app).get('/api/prices').query({ ids: '901' });
    expect(res.status).toBe(200);
    const relic = res.body.prices['901'];
    expect(relic).toBeDefined();
    expect(relic.price).toBeNull();
    expect(relic.source).toBe('unknown');
    expect(relic.name).toBe('Unpriced relic');
    expect(relic.highalch).toBe(0);
    expect(relic.limit).toBeNull();
  });

  it('keeps the dump label for an item the catalogue prices by value alone', async () => {
    // value-only fallback is still the dump fallback, not 'unknown'.
    jest.spyOn(require('./weirdgloopMock'), 'getItemMapping').mockResolvedValueOnce([
      { id: 902, name: 'Valued trinket', examine: null, members: false, icon: null, highalch: 1, lowalch: 0, limit: null, value: 42, price: null, volume: null }
    ]);
    const res = await request(app).get('/api/prices').query({ ids: '902' });
    expect(res.status).toBe(200);
    const trinket = res.body.prices['902'];
    expect(trinket.price).toBe(42);
    expect(trinket.source).toBe('dump');
  });

  it('serves the age beside each figure: the feed timestamp and the catalogue fetch', async () => {
    // The vision: no price is shown without its kind and age. `source` names
    // the kind; the age is the per-item `timestamp` (the /latest feed's own
    // instant) and the top-level `fetchedAt` (the catalogue's fetch, the age
    // of the guide prices a dump fallback used).
    const res = await request(app).get('/api/prices').query({ ids: '4151,995,901' });
    expect(res.status).toBe(200);

    // A latest-priced figure carries the feed's own instant for it.
    expect(res.body.prices['4151'].timestamp).toBe('2026-12-19T12:00:00.000Z');
    // A dump-priced figure has no instant of its own: null — its age is the
    // response's fetchedAt.
    expect(res.body.prices['995'].timestamp).toBeNull();
    // An unpriced figure has nothing to age: null.
    expect(res.body.prices['901'].timestamp).toBeNull();

    // The response names when its guide prices (the catalogue) were fetched.
    expect(res.body.fetchedAt).toBe('2026-12-18T00:00:00.000Z');
  });

  it('carries the /latest block timestamp for a dump-priced item the block spoke for, and null when it did not', async () => {
    // The feed spoke for the coins (an entry with an instant) but gave no
    // usable number, so the price falls back to the catalogue ('dump'); the
    // timestamp still answers — it is the block's own fact about the item,
    // not a property of which source priced it. The rune sword has no block
    // entry at all: no timestamp is invented for it. The once-values are
    // queued on the mock directly (no spyOn: a spy's restore resets the
    // underlying jest.fn's default implementation for the tests after it)
    // and are consumed by this request.
    const weirdgloopMock = require('./weirdgloopMock');
    weirdgloopMock.getLatestPrices.mockResolvedValueOnce({ '995': null });
    weirdgloopMock.getLatestTimestamps.mockReturnValueOnce({ '995': '2026-12-19T09:30:00.000Z' });

    const res = await request(app).get('/api/prices').query({ ids: '995,1342' });
    expect(res.status).toBe(200);
    expect(res.body.prices['995'].price).toBe(1);
    expect(res.body.prices['995'].source).toBe('dump');
    expect(res.body.prices['995'].timestamp).toBe('2026-12-19T09:30:00.000Z');
    expect(res.body.prices['1342'].source).toBe('dump');
    expect(res.body.prices['1342'].timestamp).toBeNull();
  });

  it('answers fetchedAt null before the catalogue has ever fetched', async () => {
    // Before the first successful catalogue fetch of this process there is no
    // guide-price age to name: null, never a guessed one. The feed instants
    // still answer — they are the block's own.
    require('./weirdgloopMock').getCatalogueFetchedAt.mockReturnValueOnce(null);
    const res = await request(app).get('/api/prices').query({ ids: '4151' });
    expect(res.status).toBe(200);
    expect(res.body.fetchedAt).toBeNull();
    expect(res.body.prices['4151'].timestamp).toBe('2026-12-19T12:00:00.000Z');
  });

  it('returns 400 when ids is missing', async () => {
    const res = await request(app).get('/api/prices');
    expect(res.status).toBe(400);
  });

  it('returns 400 when ids is empty', async () => {
    const res = await request(app).get('/api/prices').query({ ids: '  ' });
    expect(res.status).toBe(400);
  });

  it('returns 400 for more than 100 ids', async () => {
    const ids = Array.from({ length: 101 }, (_, i) => 1000 + i).join(',');
    const res = await request(app).get('/api/prices').query({ ids });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/maximum is 100/i);
  });

  it('returns 400 for non-numeric ids', async () => {
    const res = await request(app).get('/api/prices').query({ ids: '4151,abc' });
    expect(res.status).toBe(400);
  });
});

describe('GET /api/prices/live', () => {
  it('returns reported-trade prices with kind and age for every figure', async () => {
    const res = await request(app).get('/api/prices/live').query({ ids: '4151,1513' });
    expect(res.status).toBe(200);

    // The response is as fresh as its stalest snapshot (latest: 22:00, 5m: 22:02, 1h: 22:01).
    expect(res.body.fetchedAt).toBe('2026-12-17T22:00:00.000Z');

    const whip = res.body.prices['4151'];
    expect(whip.buy).toBe(69841);
    expect(whip.buyTime).toBe('2026-12-17T22:15:09.000Z');
    expect(whip.sell).toBe(75000);
    expect(whip.sellTime).toBe('2026-12-17T22:22:39.000Z');
    expect(whip.source).toBe('reported-trades');
    expect(whip.avg5m).toBeNull(); // traded in the last hour, not in this 5-minute block
    expect(whip.avg1h).toEqual({
      buy: 77808.94,
      sell: 74313.38,
      buyVolume: 34,
      sellVolume: 13,
      blockTime: '2026-12-17T20:00:00.000Z'
    });

    const logs = res.body.prices['1513'];
    expect(logs.avg5m).toEqual({
      buy: 736,
      sell: 722,
      buyVolume: 10,
      sellVolume: 173,
      blockTime: '2026-12-17T22:20:00.000Z'
    });
  });

  it('keeps a never-instant-bought side null instead of inventing it', async () => {
    const res = await request(app).get('/api/prices/live').query({ ids: '2227' });
    expect(res.status).toBe(200);
    const entry = res.body.prices['2227'];
    expect(entry.buy).toBeNull();
    expect(entry.buyTime).toBeNull();
    expect(entry.sell).toBe(152);
    expect(entry.source).toBe('reported-trades');
  });

  it('omits ids the feed does not know', async () => {
    const res = await request(app).get('/api/prices/live').query({ ids: '4151,987654' });
    expect(res.status).toBe(200);
    expect(res.body.prices['4151']).toBeDefined();
    expect(res.body.prices['987654']).toBeUndefined();
  });

  it('returns 400 when ids is missing', async () => {
    const res = await request(app).get('/api/prices/live');
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/ids parameter is required/i);
  });

  it('returns 400 when ids is empty', async () => {
    const res = await request(app).get('/api/prices/live').query({ ids: '  ' });
    expect(res.status).toBe(400);
  });

  it('returns 400 for more than 100 ids', async () => {
    const ids = Array.from({ length: 101 }, (_, i) => 1000 + i).join(',');
    const res = await request(app).get('/api/prices/live').query({ ids });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/maximum is 100/i);
  });

  it('returns 400 for non-numeric ids', async () => {
    const res = await request(app).get('/api/prices/live').query({ ids: '4151,abc' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/numeric/i);
  });

  it('surfaces a failed refresh as 502 while snapshots are empty', async () => {
    livePricesMock.getLatest.mockRejectedValueOnce(
      Object.assign(new Error('Live prices unavailable (upstream failed recently)'), { status: 502 })
    );
    const res = await request(app).get('/api/prices/live').query({ ids: '4151' });
    expect(res.status).toBe(502);
    expect(res.body.error.message).toMatch(/live prices unavailable/i);
  });

  it('marks a fresh answer stale: false', async () => {
    // The mock's stalest snapshot is fetchedAt 22:00 (the /latest one); 30
    // seconds later every endpoint is inside its own interval.
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-17T22:00:30.000Z'));
    try {
      const res = await request(app).get('/api/prices/live').query({ ids: '4151' });
      expect(res.status).toBe(200);
      expect(res.body.fetchedAt).toBe('2026-12-17T22:00:00.000Z');
      expect(res.body.stale).toBe(false);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('marks the answer stale once /latest is past its one-minute interval', async () => {
    // Exactly one minute after the /latest snapshot: old enough to flag, while
    // the averages (22:02, 22:01) are still fresh.
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-17T22:01:00.000Z'));
    try {
      const res = await request(app).get('/api/prices/live').query({ ids: '4151' });
      expect(res.status).toBe(200);
      expect(res.body.fetchedAt).toBe('2026-12-17T22:00:00.000Z');
      expect(res.body.stale).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('marks the answer stale when a block average is past its five-minute interval, even with a fresh /latest', async () => {
    livePricesMock.getLatest.mockResolvedValueOnce({
      fetchedAt: '2026-12-17T22:07:00.000Z',
      items: {}
    });
    // /latest is brand new; /5m (22:02) is exactly five minutes old.
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-17T22:07:00.000Z'));
    try {
      const res = await request(app).get('/api/prices/live').query({ ids: '4151' });
      expect(res.status).toBe(200);
      expect(res.body.stale).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
