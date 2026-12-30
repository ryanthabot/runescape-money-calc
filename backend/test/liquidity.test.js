const { useThrowawayDataDir } = require('./setup');

useThrowawayDataDir();

// The liquidity helper (services/liquidity.js) is pure: these tests hand it
// the recorded feed snapshots (fixtures/rs-live-1h.json and rs-live-5m.json,
// parsed by the real client's parser) and plain figures, and pin the rule the
// issue states (#1515): the volume from the feed's block averages, the
// sell-through time at the player's rate, and the Liquid / Slow / Thin
// verdict with its thresholds. No live network: nothing here calls the feed.

const livePrices = require('../src/services/livePrices');
const liquidity = require('../src/services/liquidity');

const ONE_HOUR = {
  ...livePrices.parseAverages(require('./fixtures/rs-live-1h.json')),
  fetchedAt: '2026-12-17T22:01:00.000Z'
};
const FIVE_MINUTE = {
  ...livePrices.parseAverages(require('./fixtures/rs-live-5m.json')),
  fetchedAt: '2026-12-17T22:02:00.000Z'
};
const FEED = { oneHour: ONE_HOUR, fiveMinute: FIVE_MINUTE };

// A snapshot shaped like the recorded ones, over a chosen id map.
function snapshot(items, fetchedAt = '2026-12-29T12:00:00.000Z') {
  return { fetchedAt, blockTime: null, items };
}

describe('liquidity: the rule', () => {
  test('states the thresholds the issue names: the hour, then the day', () => {
    expect(liquidity.LIQUIDITY).toEqual({ liquid: 'liquid', slow: 'slow', thin: 'thin' });
    expect(liquidity.LIQUID_WITHIN_MINUTES).toBe(60);
    expect(liquidity.SLOW_WITHIN_MINUTES).toBe(24 * 60);
  });
});

describe('liquidity.volumeFor', () => {
  test('reads the recorded 1-hour and 5-minute volumes of an item, both sides summed', () => {
    // Magic logs (1513): 127,138 instant-buy and 88,515 instant-sell trades
    // in the hour; 10 and 173 in the 5-minute block.
    expect(liquidity.volumeFor(1513, FEED)).toEqual({
      volume: { one_hour: 215653, five_minute: 183, fetched_at: '2026-12-17T22:01:00.000Z' },
      reason: null
    });
    // The id may arrive as a string.
    expect(liquidity.volumeFor('1513', FEED).volume.one_hour).toBe(215653);
  });

  test('answers a null 5-minute figure for an item that traded in the hour but not in the block', () => {
    // The whip (4151) is in the recorded 1-hour snapshot; against the
    // recorded 5-minute block it traded 4 on the sell side alone.
    const read = liquidity.volumeFor(4151, FEED);
    expect(read.volume).toEqual({ one_hour: 47, five_minute: 4, fetched_at: '2026-12-17T22:01:00.000Z' });
    expect(read.reason).toBeNull();
    // Absent from the 5-minute snapshot: the hour's volume stands, the
    // block's is the feed's documented "no trades", never a 0 in disguise.
    const blockWithout = { oneHour: ONE_HOUR, fiveMinute: { ...FIVE_MINUTE, items: { '2': FIVE_MINUTE.items['2'] } } };
    expect(liquidity.volumeFor(4151, blockWithout).volume).toEqual({
      one_hour: 47,
      five_minute: null,
      fetched_at: '2026-12-17T22:01:00.000Z'
    });
  });

  test('counts a side the feed left null as nothing traded, not as missing', () => {
    // Cannonball (2) in the recorded 5-minute block: 10,000 bought, the sell
    // side null with its 0 volume.
    expect(liquidity.volumeFor(2, FEED).volume).toEqual({
      one_hour: 225364,
      five_minute: 10000,
      fetched_at: '2026-12-17T22:01:00.000Z'
    });
  });

  test('answers null with the reason for an item the feed did not list', () => {
    // The feed lists only the items that traded in the block.
    expect(liquidity.volumeFor(1342, FEED)).toEqual({
      volume: null,
      reason: liquidity.VOLUME_REASONS.notTraded
    });
    expect(liquidity.VOLUME_REASONS.notTraded).toBe('not traded in the last hour');
  });

  test('answers null with the reason when the feed is unavailable', () => {
    expect(liquidity.volumeFor(1513, { oneHour: null, fiveMinute: FIVE_MINUTE })).toEqual({
      volume: null,
      reason: liquidity.VOLUME_REASONS.unavailable
    });
    expect(liquidity.volumeFor(1513, { oneHour: ONE_HOUR, fiveMinute: null }).volume).toBeNull();
    expect(liquidity.volumeFor(1513, null).volume).toBeNull();
  });

  test('answers null with the reason for an output the catalogue cannot name', () => {
    for (const id of [null, undefined, NaN, '', 'abc']) {
      expect(liquidity.volumeFor(id, FEED)).toEqual({
        volume: null,
        reason: liquidity.VOLUME_REASONS.noItem
      });
    }
  });

  test('never answers a 0 volume: an entry with nothing traded is no volume', () => {
    const feed = {
      oneHour: snapshot({ '7': { buy: 5, sell: 5, buyVolume: 0, sellVolume: 0 } }),
      fiveMinute: snapshot({})
    };
    expect(liquidity.volumeFor(7, feed)).toEqual({
      volume: null,
      reason: liquidity.VOLUME_REASONS.notTraded
    });
  });
});

describe('liquidity.verdict (the acceptance figures)', () => {
  const withVolume = (oneHourVolume, fiveMinute = null) => ({
    volume: { one_hour: oneHourVolume, five_minute: fiveMinute, fetched_at: '2026-12-29T12:00:00.000Z' },
    reason: null
  });

  test('a 1-hour volume of 12,000 and an output of 10,000/h is liquid, sold through in 50 minutes', () => {
    expect(liquidity.verdict(withVolume(12000), 10000)).toEqual({
      sell_through_minutes: 50,
      liquidity: 'liquid',
      liquidity_reason: null
    });
  });

  test('a volume of 5 and an output of 10,000/h is thin, with its minutes', () => {
    const judged = liquidity.verdict(withVolume(5), 10000);
    expect(judged.liquidity).toBe('thin');
    expect(judged.sell_through_minutes).toBe(120000); // 60 x 10,000 / 5: 83 days
  });

  test('the thresholds: absorbed within the hour is liquid, to a day slow, past it thin', () => {
    // minutes = 60 x rate / volume.
    expect(liquidity.verdict(withVolume(10000), 10000).sell_through_minutes).toBe(60); // exactly the hour
    expect(liquidity.verdict(withVolume(10000), 10000).liquidity).toBe('liquid');
    expect(liquidity.verdict(withVolume(1000), 1001).sell_through_minutes).toBeCloseTo(60.06);
    expect(liquidity.verdict(withVolume(1000), 1001).liquidity).toBe('slow');
    expect(liquidity.verdict(withVolume(1000), 24000).sell_through_minutes).toBe(1440); // a day
    expect(liquidity.verdict(withVolume(1000), 24000).liquidity).toBe('slow');
    expect(liquidity.verdict(withVolume(1000), 24001).liquidity).toBe('thin');
    // The 5-minute figure never moves the verdict: the rule is the hour's.
    expect(liquidity.verdict(withVolume(12000, 0), 10000).liquidity).toBe('liquid');
  });

  test('an item with no feed data answers the verdict thin, with no minutes', () => {
    const judged = liquidity.verdict({ volume: null, reason: liquidity.VOLUME_REASONS.notTraded }, 10000);
    expect(judged).toEqual({ sell_through_minutes: null, liquidity: 'thin', liquidity_reason: null });
    // With no rate either: still thin - an item that did not trade is thin
    // whatever the player makes of it.
    expect(liquidity.verdict({ volume: null, reason: liquidity.VOLUME_REASONS.notTraded }, null).liquidity).toBe(
      'thin'
    );
  });

  test('an unavailable feed or an unnamed output answers no verdict, with the reason', () => {
    expect(liquidity.verdict({ volume: null, reason: liquidity.VOLUME_REASONS.unavailable }, 10000)).toEqual({
      sell_through_minutes: null,
      liquidity: null,
      liquidity_reason: liquidity.VOLUME_REASONS.unavailable
    });
    expect(liquidity.verdict({ volume: null, reason: liquidity.VOLUME_REASONS.noItem }, 10000).liquidity).toBeNull();
  });

  test('a volume with no rate states no verdict and no minutes: none is invented', () => {
    expect(liquidity.verdict(withVolume(12000), null)).toEqual({
      sell_through_minutes: null,
      liquidity: null,
      liquidity_reason: liquidity.LIQUIDITY_REASONS.noRate
    });
    expect(liquidity.LIQUIDITY_REASONS.noRate).toBe('no actions-per-hour rate');
    for (const rate of [undefined, NaN, Infinity, -5]) {
      expect(liquidity.verdict(withVolume(12000), rate).liquidity).toBeNull();
    }
  });
});

describe('liquidity.assess and decorate', () => {
  test('answers the row fields together, naming the item and the rate', () => {
    const feed = {
      oneHour: snapshot({ '8778': { buy: 400, sell: 390, buyVolume: 7000, sellVolume: 5000 } }),
      fiveMinute: snapshot({ '8778': { buy: 400, sell: 390, buyVolume: 600, sellVolume: 500 } })
    };
    const row = liquidity.assess({ item: { id: 8778, name: 'Oak plank' }, outputPerHour: 10000, feed });
    expect(row).toEqual({
      volume: { one_hour: 12000, five_minute: 1100, fetched_at: '2026-12-29T12:00:00.000Z' },
      volume_reason: null,
      volume_item: { id: 8778, name: 'Oak plank' },
      output_per_hour: 10000,
      sell_through_minutes: 50,
      liquidity: 'liquid',
      liquidity_reason: null
    });
  });

  test('spreads the fields over each row from the row itself', () => {
    const feed = {
      oneHour: snapshot({
        '1': { buy: 10, sell: 9, buyVolume: 12000, sellVolume: 0 },
        '2': { buy: 10, sell: 9, buyVolume: 5, sellVolume: 0 }
      }),
      fiveMinute: snapshot({})
    };
    const rows = liquidity.decorate(
      [{ id: 1, name: 'A' }, { id: 2, name: 'B' }, { id: 3, name: 'C' }],
      { itemOf: (row) => row, rateOf: () => 10000, feed }
    );
    expect(rows.map((row) => row.liquidity)).toEqual(['liquid', 'thin', 'thin']);
    expect(rows[2].volume).toBeNull();
    expect(rows[2].volume_reason).toBe(liquidity.VOLUME_REASONS.notTraded);
    expect(rows[0].name).toBe('A'); // the row's own fields stay
  });
});

describe('liquidity.leadOutput', () => {
  test('picks the output that carries the most value', () => {
    const lead = liquidity.leadOutput([
      { item: { id: 1, name: 'Small share' }, quantity: 1, unit_price: 100 },
      { item: { id: 2, name: 'Lead' }, quantity: 4, unit_price: 900 },
      { item: { id: 3, name: 'Mid' }, quantity: 2, unit_price: 500 }
    ]);
    expect(lead.item.id).toBe(2);
  });

  test('never leads with an output whose value is unknown', () => {
    const lead = liquidity.leadOutput([
      { item: { id: 1, name: 'Unpriced' }, quantity: 100, unit_price: null },
      { item: { id: 2, name: 'Known' }, quantity: 1, unit_price: 1 }
    ]);
    expect(lead.item.id).toBe(2);
  });

  test('with no valued output, names the first item the catalogue knows', () => {
    const lead = liquidity.leadOutput([
      { item: null, quantity: 5, unit_price: 10 },
      { item: { id: 9, name: 'Only named' }, quantity: null, unit_price: null }
    ]);
    expect(lead.item.id).toBe(9);
    expect(liquidity.leadOutput([])).toBeNull();
    expect(liquidity.leadOutput([{ item: null, quantity: 1, unit_price: 1 }])).toBeNull();
  });
});

describe('liquidity.thinLast', () => {
  test('ranks the thin rows after the others, each group keeping its order', () => {
    const ordered = [
      { name: 'a', liquidity: 'thin' },
      { name: 'b', liquidity: 'liquid' },
      { name: 'c', liquidity: null },
      { name: 'd', liquidity: 'thin' },
      { name: 'e', liquidity: 'slow' }
    ];
    expect(liquidity.thinLast(ordered).map((row) => row.name)).toEqual(['b', 'c', 'e', 'a', 'd']);
    // The input is not mutated.
    expect(ordered[0].name).toBe('a');
  });

  test('reads the verdict through its own accessor', () => {
    const rows = [{ v: 'thin' }, { v: 'liquid' }];
    expect(liquidity.thinLast(rows, (row) => row.v).map((row) => row.v)).toEqual(['liquid', 'thin']);
  });

  test('keeps a row with no profit figure last, thin or not: it cannot be ranked', () => {
    const ordered = [
      { name: 'a', liquidity: 'liquid', profit: 5 },
      { name: 'b', liquidity: null, profit: null },
      { name: 'c', liquidity: 'thin', profit: 9 },
      { name: 'd', liquidity: 'liquid', profit: 3 },
      { name: 'e', liquidity: 'thin', profit: null }
    ];
    expect(liquidity.thinLast(ordered, undefined, (row) => row.profit === null).map((row) => row.name)).toEqual([
      'a', 'd', 'c', 'b', 'e'
    ]);
  });
});

describe('liquidity.readFeed', () => {
  const livePricesMock = require('./livePricesMock');
  let service;

  beforeEach(() => {
    jest.doMock('../src/services/livePrices', () => livePricesMock);
    jest.resetModules();
    service = require('../src/services/liquidity');
    livePricesMock.getAverages.mockClear();
  });

  afterEach(() => {
    jest.dontMock('../src/services/livePrices');
  });

  test('reads each block endpoint once, in parallel, and answers both snapshots', async () => {
    const feed = await service.readFeed();
    expect(feed.oneHour).toBe(livePricesMock.ONE_HOUR);
    expect(feed.fiveMinute).toBe(livePricesMock.FIVE_MIN);
    expect(livePricesMock.getAverages.mock.calls).toEqual([['1h'], ['5m']]);
  });

  test('never throws: an endpoint that cannot answer is null', async () => {
    livePricesMock.getAverages.mockImplementation(async (step) => {
      if (step === '1h') return livePricesMock.ONE_HOUR;
      throw Object.assign(new Error('upstream down'), { status: 502 });
    });
    const feed = await service.readFeed();
    expect(feed.oneHour).toBe(livePricesMock.ONE_HOUR);
    expect(feed.fiveMinute).toBeNull();
    expect(liquidity.volumeFor(1513, feed).reason).toBe(liquidity.VOLUME_REASONS.unavailable);
  });
});
