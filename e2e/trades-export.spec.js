const { test, expect } = require('./fixtures');
const { request: apiRequest } = require('@playwright/test');
const { resolvePorts } = require('./ports');
const { deleteSeededTrades } = require('./tradesCleanup');

// The backend this run started; the config pins the probed ports into the
// environment before workers fork, so resolving here agrees with it.
const API = resolvePorts().backendUrl;

const HEADER = 'id,api_item_id,item_name,direction,quantity,price_each,traded_at,note,created_at,updated_at,unsafe_product,quantity_times_price';

const TRADE_A = {
  item_name: 'E2E Export Alpha',
  api_item_id: 900001,
  direction: 'buy',
  quantity: 2,
  price_each: 100,
  traded_at: '2026-04-04T10:00:00Z',
  note: 'has,comma'
};

const TRADE_B = {
  item_name: 'E2E Export Beta',
  api_item_id: 900002,
  direction: 'sell',
  quantity: 3,
  price_each: 200,
  traded_at: '2026-04-01T10:00:00Z',
  note: 'has"quote'
};

const seededIds = [];

test.beforeAll(async () => {
  const request = await apiRequest.newContext();
  try {
    for (const trade of [TRADE_A, TRADE_B]) {
      const created = await request.post(`${API}/api/trades`, { data: trade });
      expect(created.status()).toBe(201);
      const body = await created.json();
      seededIds.push(body.trade.id);
    }
  } finally {
    await request.dispose();
  }
});

// Every cleanup DELETE is asserted (e2e/tradesCleanup.js): one answered a
// failure status, or one that cannot be sent, fails the run instead of
// warning and leaving this suite's trades in the shared throwaway database
// (#945). 404 passes — the trade was already gone.
test.afterAll(async () => {
  const request = await apiRequest.newContext();
  try {
    await deleteSeededTrades({ request, ids: seededIds, baseUrl: API, label: 'trades-export' });
  } finally {
    await request.dispose();
  }
});

test('sets the csv content type, attachment disposition and excluded-non-iso header', async () => {
  const request = await apiRequest.newContext();
  try {
    const res = await request.get(`${API}/api/trades/export.csv?api_item_id=900001`);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers()['content-disposition']).toMatch(/attachment/i);
    expect(res.headers()['content-disposition']).toMatch(/filename=/i);
    expect(res.headers()['x-trades-excluded-non-iso']).toBe('0');
  } finally {
    await request.dispose();
  }
});

test('emits the list columns as the header row', async () => {
  const request = await apiRequest.newContext();
  try {
    const res = await request.get(`${API}/api/trades/export.csv?api_item_id=900001`);
    const text = await res.text();
    expect(text.split('\r\n')[0]).toBe(HEADER);
  } finally {
    await request.dispose();
  }
});

test('answers the canonical /export path and the /export.csv spelling alike', async () => {
  const request = await apiRequest.newContext();
  try {
    const canonical = await request.get(`${API}/api/trades/export?api_item_id=900001`);
    const legacy = await request.get(`${API}/api/trades/export.csv?api_item_id=900001`);
    expect(canonical.status()).toBe(200);
    expect(legacy.status()).toBe(200);
    expect(await canonical.text()).toBe(await legacy.text());
  } finally {
    await request.dispose();
  }
});

test('uses CRLF record separators', async () => {
  const request = await apiRequest.newContext();
  try {
    const res = await request.get(`${API}/api/trades/export.csv?api_item_id=900002`);
    const text = await res.text();
    expect(text.endsWith('\r\n')).toBe(true);
    expect(text).toMatch(/\r\n/);
  } finally {
    await request.dispose();
  }
});

test('quotes fields with commas and quotes per RFC 4180', async () => {
  const request = await apiRequest.newContext();
  try {
    const res = await request.get(`${API}/api/trades/export.csv`);
    const text = await res.text();
    expect(text).toContain('"has,comma"');
    expect(text).toContain('"has""quote"');
  } finally {
    await request.dispose();
  }
});

test('exports the filtered set newest first with no pagination', async () => {
  const request = await apiRequest.newContext();
  try {
    const res = await request.get(`${API}/api/trades/export.csv`);
    const text = await res.text();
    expect(text).toContain('E2E Export Alpha');
    expect(text).toContain('E2E Export Beta');
    expect(text.indexOf('E2E Export Alpha')).toBeLessThan(text.indexOf('E2E Export Beta'));
  } finally {
    await request.dispose();
  }
});

test('filters by api_item_id', async () => {
  const request = await apiRequest.newContext();
  try {
    const res = await request.get(`${API}/api/trades/export.csv?api_item_id=900001`);
    const lines = (await res.text()).trimEnd().split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('E2E Export Alpha');
  } finally {
    await request.dispose();
  }
});

test('filters by from/to with date-only to as a whole day', async () => {
  const request = await apiRequest.newContext();
  try {
    const inRange = await request.get(
      `${API}/api/trades/export.csv?from=2026-04-02&to=2026-04-04`
    );
    const inRangeText = await inRange.text();
    expect(inRangeText).toContain('E2E Export Alpha');
    expect(inRangeText).not.toContain('E2E Export Beta');

    const outOfRange = await request.get(
      `${API}/api/trades/export.csv?api_item_id=900001&from=2026-04-02&to=2026-04-03`
    );
    expect((await outOfRange.text()).trimEnd()).toBe(HEADER);
  } finally {
    await request.dispose();
  }
});

test('returns the header only when the filtered set is empty', async () => {
  const request = await apiRequest.newContext();
  try {
    const res = await request.get(`${API}/api/trades/export.csv?api_item_id=999999`);
    expect((await res.text()).trimEnd()).toBe(HEADER);
  } finally {
    await request.dispose();
  }
});

test('rejects invalid filters with 422', async () => {
  const request = await apiRequest.newContext();
  try {
    const emptyItem = await request.get(`${API}/api/trades/export.csv?api_item_id=`);
    expect(emptyItem.status()).toBe(422);

    const badFrom = await request.get(
      `${API}/api/trades/export.csv?from=not-a-date`
    );
    expect(badFrom.status()).toBe(422);
  } finally {
    await request.dispose();
  }
});
