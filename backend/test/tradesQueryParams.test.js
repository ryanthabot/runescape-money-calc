const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const fs = require('fs');
const path = require('path');
const request = require('supertest');
const app = require('../src/index');

// The trades list/export query params now come from middleware/queryParams.js
// (issue #683, re-entry of #664): the route's private parseIntegerQuery and
// DATE_ONLY handling are gone, while the strict ISO grammar the from/to filters
// enforced survives as parseTimestampParam's strict option.
describe('GET /api/trades query params', () => {
  it('reads the shared queryParams helpers instead of private parsers', () => {
    const source = fs.readFileSync(path.join(__dirname, '../src/routes/trades.js'), 'utf8');
    expect(source).toContain("require('../middleware/queryParams')");
    expect(source).not.toMatch(/function parseIntegerQuery/);
    expect(source).not.toMatch(/DATE_ONLY/);
  });

  it('treats blank limit and offset as their defaults', async () => {
    const res = await request(app).get('/api/trades?limit=&offset=');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ count: 0, trades: [], non_iso_count: 0 });
  });

  it.each([
    ['limit=1&limit=2', /limit/],
    ['offset=1&offset=2', /offset/],
    ['limit=0', /limit/],
    ['limit=201', /limit/],
    ['offset=1000001', /offset/],
    ['offset=-1', /offset/],
    ['limit=abc', /limit/],
    ['limit=1.5', /limit/]
  ])('rejects %s with 422', async (query, field) => {
    const res = await request(app).get(`/api/trades?${query}`);
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(field);
  });

  it.each(['from', 'to'])('rejects a calendar-invalid %s=2026-02-30 with 422', async (param) => {
    const res = await request(app).get(`/api/trades?${param}=2026-02-30`);
    expect(res.status).toBe(422);
    expect(res.body.error.message).toBe(`${param} must be an ISO-8601 date or date-time`);
  });

  it.each(['from', 'to'])('rejects a blank %s with 422', async (param) => {
    const res = await request(app).get(`/api/trades?${param}=`);
    expect(res.status).toBe(422);
    expect(res.body.error.message).toBe(`${param} must be an ISO-8601 date or date-time`);
  });
});
