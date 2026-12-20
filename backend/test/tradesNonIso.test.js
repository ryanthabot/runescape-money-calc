const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const { run, getOne } = require('../src/models/database');
const { isIso8601Timestamp } = require('../src/services/tradeIngest');

// Regression suite for issue #401. Rows written before #387's strict grammar
// can still hold Date.parse spellings SQLite cannot read. They are never
// rewritten: the list flags and counts them, sorts them after the ISO rows,
// excludes them from a from/to range while reporting how many, and the export
// names how many a date filter dropped.
function addTrade(itemId, tradedAt, name = 'Test item') {
  const result = run(
    `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at)
     VALUES (?, ?, 'buy', 1, 100, ?)`,
    [name, String(itemId), tradedAt]
  );
  return Number(result.lastInsertRowid);
}

// Item 7001: two ISO rows around three loose spellings. The December spelling
// sorts above every digit as text, and '2026-02-30' passes a text range even
// though it is not a real day.
const isoOld = addTrade(7001, '2026-04-01T10:00:00Z');
const looseDecember = addTrade(7001, 'December 19, 2026');
const isoNew = addTrade(7001, '2026-04-02T10:00:00Z');
const looseAmbiguous = addTrade(7001, '01/02/2026');
const looseRolledOver = addTrade(7001, '2026-02-30');

// Item 7002 stays clean, so the non-ISO count is per item filter.
addTrade(7002, '2026-01-01T10:00:00Z');

// Item 7003 for the export.
const exportIsoOld = addTrade(7003, '2026-05-01T10:00:00Z');
const exportLooseDecember = addTrade(7003, 'December 19, 2026');
const exportIsoNew = addTrade(7003, '2026-05-03T10:00:00Z');
const exportLooseAmbiguous = addTrade(7003, '01/02/2026');

const LOOSE = [looseDecember, looseAmbiguous, looseRolledOver];
const LOOSE_VALUES = new Map([
  [looseDecember, 'December 19, 2026'],
  [looseAmbiguous, '01/02/2026'],
  [looseRolledOver, '2026-02-30']
]);

describe('GET /api/trades with non-ISO traded_at rows', () => {
  it('flags them and serves them after every ISO row, newest id first', async () => {
    const res = await request(app).get('/api/trades?api_item_id=7001');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(5);
    expect(res.body.non_iso_count).toBe(3);
    expect(res.body.trades.map((t) => t.traded_at)).toEqual([
      '2026-04-02T10:00:00Z',
      '2026-04-01T10:00:00Z',
      '2026-02-30',
      '01/02/2026',
      'December 19, 2026'
    ]);
    expect(res.body.trades.map((t) => t.traded_at_iso)).toEqual([true, true, false, false, false]);
    expect(res.body.trades.map((t) => t.id)).toEqual([
      isoNew,
      isoOld,
      looseRolledOver,
      looseAmbiguous,
      looseDecember
    ]);
  });

  it('reports zero for an item with only ISO rows', async () => {
    const res = await request(app).get('/api/trades?api_item_id=7002');
    expect(res.status).toBe(200);
    expect(res.body.non_iso_count).toBe(0);
    expect(res.body.trades.every((t) => t.traded_at_iso)).toBe(true);
  });

  it('excludes them from a from/to range and reports how many were dropped', async () => {
    const res = await request(app).get('/api/trades?api_item_id=7001&from=2026-01-01&to=2026-12-31');
    expect(res.status).toBe(200);
    // '2026-02-30' and 'December 19, 2026' both pass a raw text comparison on
    // at least one side; only the ISO rows may answer.
    expect(res.body.count).toBe(2);
    expect(res.body.trades.map((t) => t.traded_at)).toEqual([
      '2026-04-02T10:00:00Z',
      '2026-04-01T10:00:00Z'
    ]);
    expect(res.body.non_iso_count).toBe(3);
    expect(res.body.trades.every((t) => t.traded_at_iso)).toBe(true);
  });

  it('keeps the ISO range semantics: date-only to covers the day, full to is exact', async () => {
    const day = await request(app).get('/api/trades?api_item_id=7001&from=2026-04-01&to=2026-04-01');
    expect(day.body.count).toBe(1);
    expect(day.body.trades[0].traded_at).toBe('2026-04-01T10:00:00Z');

    const exact = await request(app).get('/api/trades?api_item_id=7001&to=2026-04-01T10:00:00Z');
    expect(exact.body.count).toBe(1);
    expect(exact.body.trades[0].traded_at).toBe('2026-04-01T10:00:00Z');
  });

  it('paginates the combined order with the loose rows last', async () => {
    const res = await request(app).get('/api/trades?api_item_id=7001&limit=2&offset=2');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(5);
    expect(res.body.trades.map((t) => t.id)).toEqual([looseRolledOver, looseAmbiguous]);
  });

  it('pages across the ISO/legacy boundary in one response', async () => {
    const res = await request(app).get('/api/trades?api_item_id=7001&limit=3&offset=1');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(5);
    expect(res.body.trades.map((t) => t.id)).toEqual([isoOld, looseRolledOver, looseAmbiguous]);
    expect(res.body.trades.map((t) => t.traded_at_iso)).toEqual([true, false, false]);
  });

  it('returns an empty page past the end while count stays the total', async () => {
    const res = await request(app).get('/api/trades?api_item_id=7001&limit=2&offset=5');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(5);
    expect(res.body.non_iso_count).toBe(3);
    expect(res.body.trades).toEqual([]);
  });

  it('never rewrites a stored value', async () => {
    for (const id of LOOSE) {
      const row = getOne('SELECT traded_at FROM trades WHERE id = ?', [id]);
      expect(row.traded_at).toBe(LOOSE_VALUES.get(id));
    }
  });

  it('writes the omitted-traded_at default in strict ISO, so a new trade is not flagged', async () => {
    const created = await request(app)
      .post('/api/trades')
      .send({ item_name: 'Coal', api_item_id: 7004, direction: 'buy', price_each: 100 });
    expect(created.status).toBe(201);
    expect(isIso8601Timestamp(created.body.trade.traded_at)).toBe(true);

    const res = await request(app).get('/api/trades?api_item_id=7004');
    expect(res.body.non_iso_count).toBe(0);
    expect(res.body.trades[0].traded_at_iso).toBe(true);
  });
});

describe('GET /api/trades/export.csv with non-ISO traded_at rows', () => {
  function lineIndex(text, needle) {
    return text.split('\r\n').findIndex((line) => line.includes(needle));
  }

  it('exports them after the ISO rows when no date filter is set, naming zero dropped', async () => {
    const res = await request(app).get('/api/trades/export.csv?api_item_id=7003');
    expect(res.status).toBe(200);
    expect(res.headers['x-trades-excluded-non-iso']).toBe('0');
    expect(lineIndex(res.text, '2026-05-03T10:00:00Z')).toBeLessThan(
      lineIndex(res.text, '2026-05-01T10:00:00Z')
    );
    expect(lineIndex(res.text, '2026-05-01T10:00:00Z')).toBeLessThan(
      lineIndex(res.text, '01/02/2026')
    );
    // Newest id first among the loose rows: the ambiguous one was inserted last.
    expect(lineIndex(res.text, '01/02/2026')).toBeLessThan(
      lineIndex(res.text, 'December 19, 2026')
    );
  });

  it('drops them from a from/to range and names how many in a header', async () => {
    const res = await request(app).get(
      '/api/trades/export.csv?api_item_id=7003&from=2026-01-01&to=2026-12-31'
    );
    expect(res.status).toBe(200);
    expect(res.headers['x-trades-excluded-non-iso']).toBe('2');
    expect(res.text).toContain('2026-05-01T10:00:00Z');
    expect(res.text).toContain('2026-05-03T10:00:00Z');
    expect(res.text).not.toContain('December 19, 2026');
    expect(res.text).not.toContain('01/02/2026');
  });

  it('keeps the header on an empty export and never rewrites a stored value', async () => {
    const res = await request(app).get('/api/trades/export.csv?api_item_id=999999');
    expect(res.status).toBe(200);
    expect(res.headers['x-trades-excluded-non-iso']).toBe('0');

    for (const [id, value] of [
      [exportIsoOld, '2026-05-01T10:00:00Z'],
      [exportLooseDecember, 'December 19, 2026'],
      [exportIsoNew, '2026-05-03T10:00:00Z'],
      [exportLooseAmbiguous, '01/02/2026']
    ]) {
      expect(getOne('SELECT traded_at FROM trades WHERE id = ?', [id]).traded_at).toBe(value);
    }
  });
});
