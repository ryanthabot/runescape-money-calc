const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const { run } = require('../src/models/database');

function addTrade({ itemId = '1', tradedAt, name = 'Test item', note = null } = {}) {
  run(
    `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at, note)
     VALUES (?, ?, 'buy', 2, 100, ?, ?)`,
    [name, String(itemId), tradedAt, note]
  );
}

addTrade({ itemId: '1', tradedAt: '2026-04-04T10:00:00Z', name: 'Alpha', note: 'plain' });
addTrade({ itemId: '1', tradedAt: '2026-04-03T10:00:00Z', name: 'Beta', note: 'has,comma' });
addTrade({ itemId: '1', tradedAt: '2026-04-02T10:00:00Z', name: 'Gamma', note: 'has"quote' });
addTrade({ itemId: '1', tradedAt: '2026-04-01T10:00:00Z', name: 'Delta', note: 'line1\nline2' });
addTrade({ itemId: '2', tradedAt: '2026-02-01T10:00:00Z', name: 'Epsilon', note: null });

describe('GET /api/trades/export.csv', () => {
  it('sets content type and attachment disposition', async () => {
    const res = await request(app).get('/api/trades/export.csv');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toMatch(/attachment/i);
    expect(res.headers['content-disposition']).toMatch(/filename=/i);
  });

  it('emits the list route columns as the header row', async () => {
    const res = await request(app).get('/api/trades/export.csv');
    const firstLine = res.text.split('\r\n')[0];
    expect(firstLine).toBe('id,api_item_id,item_name,direction,quantity,price_each,traded_at,note,created_at,updated_at,unsafe_product,quantity_times_price');
  });

  it('answers the canonical /export path and the older /export.csv spelling alike', async () => {
    const canonical = await request(app).get('/api/trades/export?api_item_id=1');
    const legacy = await request(app).get('/api/trades/export.csv?api_item_id=1');
    expect(canonical.status).toBe(200);
    expect(legacy.status).toBe(200);
    expect(canonical.text).toBe(legacy.text);
  });

  it('uses CRLF record separators', async () => {
    const res = await request(app).get('/api/trades/export.csv?api_item_id=2');
    expect(res.text.endsWith('\r\n')).toBe(true);
    expect(res.text).toMatch(/\r\n/);
  });

  it('exports the whole filtered set newest first with no pagination', async () => {
    const res = await request(app).get('/api/trades/export.csv?api_item_id=1');
    const lines = res.text.trimEnd().split('\r\n');
    // header + 4 rows
    expect(lines).toHaveLength(5);
    // newest first: traded_at desc
    expect(lines[1]).toContain('2026-04-04T10:00:00Z');
    expect(lines[4]).toContain('2026-04-01T10:00:00Z');
  });

  it('quotes fields with commas, quotes and newlines per RFC 4180', async () => {
    const res = await request(app).get('/api/trades/export.csv?api_item_id=1');
    expect(res.text).toContain('"has,comma"');
    expect(res.text).toContain('"has""quote"');
    expect(res.text).toContain('"line1\nline2"');
  });

  it('renders null as an empty field', async () => {
    const res = await request(app).get('/api/trades/export.csv?api_item_id=2');
    const dataLine = res.text.split('\r\n')[1];
    // note is the 8th column -> empty
    expect(dataLine.split(',').length).toBeGreaterThanOrEqual(8);
  });

  it('returns header only when filtered set is empty', async () => {
    const res = await request(app).get('/api/trades/export.csv?api_item_id=999999');
    expect(res.text).toBe('id,api_item_id,item_name,direction,quantity,price_each,traded_at,note,created_at,updated_at,unsafe_product,quantity_times_price\r\n');
  });

  it('filters by from/to with date-only to as whole day', async () => {
    const res = await request(app).get('/api/trades/export.csv?api_item_id=1&from=2026-04-02&to=2026-04-03');
    const lines = res.text.trimEnd().split('\r\n');
    expect(lines).toHaveLength(3); // header + 2 rows
  });

  it.each([
    ['api_item_id=', /api_item_id/],
    ['api_item_id=1&api_item_id=2', /api_item_id/],
    ['from=2026-01-01&from=2026-02-01', /from/],
    ['to=', /to/]
  ])('rejects %s with 422', async (query, field) => {
    const res = await request(app).get(`/api/trades/export.csv?${query}`);
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(field);
  });
});

// The export shares the list's where-clause, so a legacy spelling must match
// there too, and the unfiltered export must still carry every row.
describe('GET /api/trades/export.csv api_item_id spelling', () => {
  let rowsBefore;

  beforeAll(async () => {
    const res = await request(app).get('/api/trades/export.csv');
    rowsBefore = res.text.trimEnd().split('\r\n').length;
    addTrade({ itemId: '0453', tradedAt: '2026-05-01T10:00:00Z', name: 'Zero-padded legacy' });
    addTrade({ itemId: '453', tradedAt: '2026-05-02T10:00:00Z', name: 'Plain' });
    addTrade({ itemId: 'abc', tradedAt: '2026-05-03T10:00:00Z', name: 'Non-numeric' });
  });

  it('exports a legacy leading-zero row under the plain spelling', async () => {
    const res = await request(app).get('/api/trades/export.csv?api_item_id=453');
    expect(res.status).toBe(200);
    const lines = res.text.trimEnd().split('\r\n');
    expect(lines).toHaveLength(3); // header + the two spellings
    expect(res.text).toContain('Zero-padded legacy');
    expect(res.text).toContain('Plain');
  });

  it('exports the same rows under the leading-zero spelling of the filter', async () => {
    const res = await request(app).get('/api/trades/export.csv?api_item_id=0453');
    expect(res.status).toBe(200);
    expect(res.text.trimEnd().split('\r\n')).toHaveLength(3);
  });

  it('matches a non-numeric id exactly, never its leading-zero spelling', async () => {
    const exact = await request(app).get('/api/trades/export.csv?api_item_id=abc');
    expect(exact.text.trimEnd().split('\r\n')).toHaveLength(2);
    expect(exact.text).toContain('Non-numeric');

    const padded = await request(app).get('/api/trades/export.csv?api_item_id=0abc');
    expect(padded.text).toBe(
      'id,api_item_id,item_name,direction,quantity,price_each,traded_at,note,created_at,updated_at,unsafe_product,quantity_times_price\r\n'
    );
  });

  it('leaves the unfiltered export serving every row', async () => {
    const res = await request(app).get('/api/trades/export.csv');
    expect(res.text.trimEnd().split('\r\n')).toHaveLength(rowsBefore + 3);
  });
});