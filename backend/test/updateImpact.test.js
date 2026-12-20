const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const updateImpact = require('../src/services/updateImpact');
const { getDatabase } = require('../src/models/database');
const weirdgloop = require('../src/services/weirdgloop');

// Update impact (Vision Goal 9), the pure service half: the window math, the
// ranking and its cutoff, and the honest coverage/unavailable shapes, from
// hand-seeded archive and daily rows. The route is pinned in newsImpact.test.js.

const DAY = 86400000;
const PUB = Date.parse('2026-03-10T12:00:00.000Z');
const PRE_START = PUB - 7 * DAY;
const POST_END = PUB + 7 * DAY;
const NOW = Date.parse('2026-04-01T00:00:00Z');

const db = () => getDatabase();

function iso(ms) {
  return new Date(ms).toISOString();
}

function seedArchive(itemId, rows) {
  const stmt = db().prepare(
    "INSERT OR REPLACE INTO live_price_archive (item_id, captured_at, kind, buy, buy_time, sell, sell_time) VALUES (?, ?, 'latest', ?, ?, ?, ?)"
  );
  for (const row of rows) {
    stmt.run(itemId, row.at, row.buy === undefined ? null : row.buy, null, row.sell === undefined ? null : row.sell, null);
  }
}

function seedDaily(itemId, rows) {
  const stmt = db().prepare(
    'INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)'
  );
  for (const row of rows) stmt.run(itemId, row.day, row.price, row.volume === undefined ? 10 : row.volume);
}

function announcement(pubDate = iso(PUB)) {
  return {
    id: 1,
    guid: 'news-1',
    title: 'A rebalance',
    category: 'Game Updates',
    link: 'https://www.runescape.com/news/1',
    pub_date: pubDate,
    enclosure_url: null,
    created_at: '2026-03-01 00:00:00'
  };
}

// A covered item whose price runs from `pre` at the pre boundary, `at` at
// publication and `post` at the post boundary.
function seedItem(itemId, { pre, at, post }) {
  seedArchive(itemId, [
    { at: iso(PRE_START), buy: pre },
    { at: iso(PUB), buy: at },
    { at: iso(POST_END), buy: post }
  ]);
}

function impact(options = {}) {
  return updateImpact.computeImpact(db(), announcement(options.pubDate), {
    now: options.now === undefined ? NOW : options.now,
    limit: options.limit
  });
}

beforeEach(() => {
  db().prepare('DELETE FROM live_price_archive').run();
  db().prepare('DELETE FROM price_history').run();
  weirdgloop.getItemMappingCached.mockReturnValue([
    { id: 1, name: 'Bolt one' },
    { id: 2, name: 'Bolt two' },
    { id: 3, name: 'Bolt three' }
  ]);
});

describe('windows', () => {
  test('the named constants are seven days either side', () => {
    expect(updateImpact.PRE_WINDOW_DAYS).toBe(7);
    expect(updateImpact.POST_WINDOW_DAYS).toBe(7);
    expect(updateImpact.windowsFor(PUB)).toEqual({
      pre_days: 7,
      post_days: 7,
      pre: { from: '2026-03-03T12:00:00.000Z', to: '2026-03-10T12:00:00.000Z' },
      post: { from: '2026-03-10T12:00:00.000Z', to: '2026-03-17T12:00:00.000Z' },
      from: '2026-03-03T12:00:00.000Z',
      to: '2026-03-17T12:00:00.000Z'
    });
  });
});

describe('windowed moves', () => {
  test('the pre-window run-up and the post-window move carry their figure, kind, age and direction', () => {
    seedItem(1, { pre: 100, at: 120, post: 150 });
    const answer = impact();

    expect(answer.status).toBe(updateImpact.OK);
    expect(answer.windows.from).toBe(iso(PRE_START));
    expect(answer.windows.to).toBe(iso(POST_END));
    expect(answer.total).toBe(1);
    const [item] = answer.items;
    expect(item).toMatchObject({ rank: 1, item_id: 1, name: 'Bolt one', direction: 'up' });
    expect(item.pre_window_move).toMatchObject({
      pct: 20,
      direction: 'up',
      kind: updateImpact.FIGURE_KINDS.pre_window_move,
      from: { at: iso(PRE_START), price: 100, kind: 'latest' },
      to: { at: iso(PUB), price: 120, kind: 'latest' }
    });
    expect(item.post_window_move).toMatchObject({
      pct: 25,
      direction: 'up',
      kind: updateImpact.FIGURE_KINDS.post_window_move,
      from: { at: iso(PUB), price: 120, kind: 'latest' },
      to: { at: iso(POST_END), price: 150, kind: 'latest' }
    });
    expect(item.post_window_move.age).toEqual({
      at: iso(POST_END),
      age_seconds: Math.round((NOW - POST_END) / 1000)
    });
    expect(item.window).toEqual({ from: iso(PRE_START), to: iso(POST_END) });
  });

  it('ranks by absolute post-window move and breaks ties by item id', () => {
    seedItem(3, { pre: 100, at: 100, post: 110 }); // +10
    seedItem(2, { pre: 100, at: 100, post: 120 }); // +20
    seedItem(1, { pre: 100, at: 100, post: 80 }); // -20

    const answer = impact();
    expect(answer.items.map((item) => item.item_id)).toEqual([1, 2, 3]);
    expect(answer.items.map((item) => item.direction)).toEqual(['down', 'up', 'up']);
    expect(answer.items.map((item) => item.rank)).toEqual([1, 2, 3]);
  });

  it('cutoffs: just under the threshold is excluded, the threshold itself is kept', () => {
    seedItem(1, { pre: 100, at: 100, post: 104.99 });
    seedItem(2, { pre: 100, at: 100, post: 105 });

    const answer = impact();
    expect(answer.threshold_pct).toBe(updateImpact.MOVE_THRESHOLD_PCT);
    expect(answer.items.map((item) => item.item_id)).toEqual([2]);
    expect(answer.items[0].post_window_move.pct).toBe(5);
  });

  it('caps the list at limit while total still counts every mover', () => {
    seedItem(1, { pre: 100, at: 100, post: 110 });
    seedItem(2, { pre: 100, at: 100, post: 120 });
    seedItem(3, { pre: 100, at: 100, post: 130 });

    const answer = impact({ limit: 2 });
    expect(answer.total).toBe(3);
    expect(answer.limit).toBe(2);
    expect(answer.items.map((item) => item.item_id)).toEqual([3, 2]);
  });

  test('an item with no post-window price is omitted, never a 0 move', () => {
    seedArchive(1, [
      { at: iso(PRE_START), buy: 100 },
      { at: iso(PUB), buy: 120 },
      { at: iso(POST_END), buy: 150 }
    ]);
    // Item 2 has a publication price but nothing in the post window.
    seedArchive(2, [
      { at: iso(PRE_START), buy: 100 },
      { at: iso(PUB), buy: 120 }
    ]);

    const answer = impact();
    expect(answer.items.map((item) => item.item_id)).toEqual([1]);
  });

  test('an archive row with neither side priced is skipped', () => {
    seedArchive(1, [
      { at: iso(PRE_START), buy: 100 },
      { at: iso(PUB), buy: 100 },
      { at: iso(POST_END), buy: 150 }
    ]);
    seedArchive(2, [
      { at: iso(PRE_START) },
      { at: iso(PUB) },
      { at: iso(POST_END) }
    ]);

    const answer = impact();
    expect(answer.items.map((item) => item.item_id)).toEqual([1]);
  });

  test('both stored sides are read at their midpoint', () => {
    seedArchive(1, [
      { at: iso(PRE_START), buy: 100, sell: 200 },
      { at: iso(PUB), buy: 200, sell: 300 },
      { at: iso(POST_END), buy: 300, sell: 400 }
    ]);
    const [item] = impact().items;
    expect(item.pre_window_move.pct).toBe(66.67);
    expect(item.post_window_move.pct).toBe(40);
  });

  test('a baseline before the window still prices the pre boundary', () => {
    seedArchive(1, [
      { at: '2026-02-01T00:00:00.000Z', buy: 100 },
      { at: iso(PUB), buy: 120 },
      { at: iso(POST_END), buy: 130 }
    ]);
    const [item] = impact().items;
    expect(item.pre_window_move).toMatchObject({ pct: 20, from: { price: 100 } });
  });

  test('the daily store answers boundaries, and an archive row wins the same instant', () => {
    seedDaily(1, [
      { day: '2026-03-03', price: 100 },
      { day: '2026-03-10', price: 110 },
      { day: '2026-03-17', price: 130 }
    ]);
    // Same publication instant as the daily row: the archive figure wins.
    seedArchive(1, [{ at: iso(PUB), buy: 120 }]);

    const [item] = impact().items;
    expect(item.pre_window_move).toMatchObject({ pct: 20, to: { price: 120, kind: 'latest' } });
    expect(item.post_window_move).toMatchObject({ pct: 8.33, from: { price: 120 } });
    expect(item.post_window_move.to).toMatchObject({ price: 130, kind: 'daily' });
  });
});

describe('answer states', () => {
  test('a future announcement is impact unavailable with its reason and no item list', () => {
    const answer = updateImpact.computeImpact(db(), announcement('2026-03-25T00:00:00.000Z'), {
      now: Date.parse('2026-03-20T00:00:00Z')
    });
    expect(answer.status).toBe(updateImpact.IMPACT_UNAVAILABLE);
    expect(answer.reason).toBe('the announcement is not published yet');
    expect(answer.items).toBeNull();
    expect(answer.windows.post.to).toBe('2026-04-01T00:00:00.000Z');
  });

  test('a published announcement whose post window is still open is impact unavailable', () => {
    const answer = updateImpact.computeImpact(db(), announcement(), {
      now: PUB + 2 * DAY
    });
    expect(answer.status).toBe(updateImpact.IMPACT_UNAVAILABLE);
    expect(answer.reason).toBe('the post window has not elapsed yet');
    expect(answer.post_window_ends_at).toBe(iso(POST_END));
    expect(answer.items).toBeNull();
  });

  test('an announcement without a publication date is impact unavailable', () => {
    const answer = updateImpact.computeImpact(db(), announcement(null), { now: NOW });
    expect(answer.status).toBe(updateImpact.IMPACT_UNAVAILABLE);
    expect(answer.reason).toBe('the announcement has no publication date');
    expect(answer.items).toBeNull();
  });

  test('an announcement older than the stored coverage is insufficient coverage with the range named', () => {
    seedArchive(1, [
      { at: '2026-03-05T00:00:00.000Z', buy: 100 },
      { at: iso(POST_END), buy: 110 }
    ]);
    const answer = impact();
    expect(answer.status).toBe(updateImpact.INSUFFICIENT_COVERAGE);
    expect(answer.coverage).toEqual({ from: '2026-03-05T00:00:00.000Z', to: iso(POST_END) });
    expect(answer.reason).toContain('2026-03-05T00:00:00.000Z');
    expect(answer.reason).toContain(iso(POST_END));
    expect(answer.items).toBeNull();
  });

  test('with no stored history at all the coverage range is empty, never a figure', () => {
    const answer = impact();
    expect(answer.status).toBe(updateImpact.INSUFFICIENT_COVERAGE);
    expect(answer.coverage).toEqual({ from: null, to: null });
    expect(answer.reason).toContain('covers nothing yet');
    expect(answer.items).toBeNull();
  });

  test('an announcement whose post window reaches past the coverage is insufficient coverage', () => {
    seedArchive(1, [
      { at: iso(PRE_START), buy: 100 },
      { at: iso(PUB), buy: 110 }
    ]);
    const answer = impact();
    expect(answer.status).toBe(updateImpact.INSUFFICIENT_COVERAGE);
    expect(answer.coverage.to).toBe(iso(PUB));
  });
});
