const { test, expect } = require('@playwright/test');
const { request: apiRequest } = require('@playwright/test');
const net = require('net');
const { resolvePorts } = require('./ports');
const { deleteSeededTrades } = require('./tradesCleanup');

const API = resolvePorts().backendUrl;

// Regression test for #945: the cleanup e2e/trades-export.spec.js's afterAll
// relies on must fail the run when a cleanup DELETE fails, not warn and stay
// green. Playwright's API request context resolves whatever the status code
// is, so a failure status is invisible unless the cleanup asserts it — before
// the fix, a refused or errored cleanup DELETE left the suite's trades in the
// shared throwaway database, where they leak into later specs and the next
// run's export fixtures, and the suite stayed green.
//
// The forced failure is deterministic on the real backend: a write with a
// non-allow-listed Origin is answered 403 by the local API guard
// (backend/src/index.js) before any route runs — same shape as a 500, a
// failure status on exactly the URL the cleanup must delete. It reaches the
// helper through the `request` seam it already takes (a wrapper adding the
// header), which is also how a spec would pass any request of its own.

const REGRESSION_A = {
  item_name: 'E2E Cleanup Regression Alpha',
  api_item_id: 900005,
  direction: 'buy',
  quantity: 1,
  price_each: 1,
  traded_at: '2026-04-04T10:00:00Z'
};

const REGRESSION_B = {
  item_name: 'E2E Cleanup Regression Beta',
  api_item_id: 900006,
  direction: 'sell',
  quantity: 2,
  price_each: 2,
  traded_at: '2026-04-01T10:00:00Z'
};

// Seeds a trade the way trades-export.spec.js's beforeAll does and returns
// its id.
async function seedTrade(trade) {
  const request = await apiRequest.newContext();
  try {
    const created = await request.post(`${API}/api/trades`, { data: trade });
    expect(created.status()).toBe(201);
    return (await created.json()).trade.id;
  } finally {
    await request.dispose();
  }
}

// Wraps a request context so every DELETE carries a cross-site Origin: the
// local API guard refuses such a write with 403 before any route runs.
function withCrossSiteOrigin(request) {
  return {
    delete: (url) => request.delete(url, { headers: { Origin: 'http://cross-site.example' } })
  };
}

// Leftover check against the shared database: the trades this spec seeded
// must be gone by the end of each test.
async function countTradesFor(apiItemId) {
  const request = await apiRequest.newContext();
  try {
    const res = await request.get(`${API}/api/trades?api_item_id=${apiItemId}`);
    return (await res.json()).count;
  } finally {
    await request.dispose();
  }
}

// A loopback port nothing listens on: bound once, captured, released.
function deadPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

test('a cleanup DELETE answered a failure status fails the run with the failed URL in the message', async () => {
  const warnCalls = [];
  const warn = (...args) => warnCalls.push(args);
  const id = await seedTrade(REGRESSION_A);
  const url = `${API}/api/trades/${id}`;

  let error = null;
  const request = await apiRequest.newContext();
  try {
    try {
      await deleteSeededTrades({
        request: withCrossSiteOrigin(request),
        ids: [id],
        baseUrl: API,
        label: 'trades-export',
        warn
      });
    } catch (caught) {
      error = caught;
    }
  } finally {
    await request.dispose();
  }

  // Every regression assertion sits inside the try whose finally cleans the
  // trade up: when the regression this test pins happens again (the helper
  // swallows a refused DELETE, `error` null), the first failing assertion
  // must still reach the real delete, or this spec would leak the very trade
  // its DELETE refused to remove — the shape tests 2 and 3 use too (#1159).
  try {
    expect(error, 'the failed cleanup DELETE must fail the run').not.toBeNull();
    expect(error.message).toContain(url);
    expect(error.message).toContain('403');
    // The failure detail stays visible through the existing warn before the
    // throw, under the spec's own prefix.
    expect(warnCalls.length).toBe(1);
    expect(warnCalls[0][0]).toBe('trades-export: cleanup failed:');
    // The trade is still there (its DELETE was refused).
    expect(await countTradesFor(REGRESSION_A.api_item_id)).toBe(1);
  } finally {
    // The real delete, in a finally: this spec must not itself leak into the
    // rest of the run, whatever the assertions above found.
    const real = await apiRequest.newContext();
    try {
      const res = await real.delete(url);
      expect(res.status()).toBe(200);
    } finally {
      await real.dispose();
    }
    expect(await countTradesFor(REGRESSION_A.api_item_id)).toBe(0);
  }
});

test('a failure on one id does not stop the cleanup: every id is still attempted', async () => {
  const warnCalls = [];
  const warn = (...args) => warnCalls.push(args);
  const idA = await seedTrade(REGRESSION_A);
  const idB = await seedTrade(REGRESSION_B);
  const urlA = `${API}/api/trades/${idA}`;

  let error = null;
  const request = await apiRequest.newContext();
  try {
    try {
      await deleteSeededTrades({
        // Only idA's DELETE is refused (cross-site Origin, as above); idB's
        // goes through untouched.
        request: {
          delete: (url) =>
            url === urlA
              ? request.delete(url, { headers: { Origin: 'http://cross-site.example' } })
              : request.delete(url)
        },
        ids: [idA, idB],
        baseUrl: API,
        label: 'trades-export',
        warn
      });
    } catch (caught) {
      error = caught;
    }
  } finally {
    await request.dispose();
  }

  // Captured before this spec's own cleanup: trade B must already be gone,
  // proving the helper attempted it after trade A's failed DELETE (#1159).
  const betaCountAfterCleanup = await countTradesFor(REGRESSION_B.api_item_id);

  try {
    expect(error, 'the failed DELETE must still fail the cleanup').not.toBeNull();
    expect(error.message).toContain(urlA);
    expect(error.message).toContain('403');
    // One warn: only idA's DELETE failed.
    expect(warnCalls.length).toBe(1);
    expect(betaCountAfterCleanup, 'the second id must still be attempted after the first failed').toBe(0);
    // idA is still there (its DELETE was refused).
    expect(await countTradesFor(REGRESSION_A.api_item_id)).toBe(1);
  } finally {
    // Clean both up for real, in a finally, so a failing assertion above
    // cannot leak this spec's own trades into the rest of the run.
    const real = await apiRequest.newContext();
    try {
      await deleteSeededTrades({ request: real, ids: [idA, idB], baseUrl: API, label: 'trades-cleanup-spec' });
    } finally {
      await real.dispose();
    }
    expect(await countTradesFor(REGRESSION_A.api_item_id)).toBe(0);
    expect(await countTradesFor(REGRESSION_B.api_item_id)).toBe(0);
  }
});

test('a cleanup whose DELETEs all fail names every failed URL in the one error', async () => {
  const warnCalls = [];
  const warn = (...args) => warnCalls.push(args);
  const idA = await seedTrade(REGRESSION_A);
  const idB = await seedTrade(REGRESSION_B);
  const urlA = `${API}/api/trades/${idA}`;
  const urlB = `${API}/api/trades/${idB}`;

  let error = null;
  const request = await apiRequest.newContext();
  try {
    try {
      await deleteSeededTrades({
        request: withCrossSiteOrigin(request),
        ids: [idA, idB],
        baseUrl: API,
        label: 'trades-export',
        warn
      });
    } catch (caught) {
      error = caught;
    }
  } finally {
    await request.dispose();
  }

  try {
    expect(error, 'the failed cleanup DELETEs must fail the run').not.toBeNull();
    // Both failed DELETEs are named, not just the first (#1159).
    expect(error.message).toContain(`cleanup DELETE ${urlA} answered 403`);
    expect(error.message).toContain(`cleanup DELETE ${urlB} answered 403`);
    expect(warnCalls, 'one warn per failed DELETE').toHaveLength(2);
  } finally {
    // Both trades are still there; clean them up for real, in a finally.
    const real = await apiRequest.newContext();
    try {
      await deleteSeededTrades({ request: real, ids: [idA, idB], baseUrl: API, label: 'trades-cleanup-spec' });
    } finally {
      await real.dispose();
    }
    expect(await countTradesFor(REGRESSION_A.api_item_id)).toBe(0);
    expect(await countTradesFor(REGRESSION_B.api_item_id)).toBe(0);
  }
});

test('a cleanup DELETE that cannot be sent fails the run with the failed URL in the message', async () => {
  const warnCalls = [];
  const warn = (...args) => warnCalls.push(args);
  const deadBaseUrl = `http://127.0.0.1:${await deadPort()}`;
  const url = `${deadBaseUrl}/api/trades/1`;

  let error = null;
  const request = await apiRequest.newContext();
  try {
    try {
      await deleteSeededTrades({
        request,
        ids: [1],
        baseUrl: deadBaseUrl,
        label: 'trades-export',
        warn
      });
    } catch (caught) {
      error = caught;
    }
  } finally {
    await request.dispose();
  }

  expect(error, 'the unsendable cleanup DELETE must fail the run').not.toBeNull();
  expect(error.message).toContain(url);
  expect(warnCalls.length).toBe(1);
  expect(warnCalls[0][0]).toBe('trades-export: cleanup failed:');
});

test('200 and 404 both pass, warn nothing and leave no trades behind', async () => {
  const warnCalls = [];
  const warn = (...args) => warnCalls.push(args);
  const idA = await seedTrade(REGRESSION_A);
  const idB = await seedTrade(REGRESSION_B);

  const request = await apiRequest.newContext();
  try {
    // 200: both trades deleted.
    await deleteSeededTrades({
      request,
      ids: [idA, idB],
      baseUrl: API,
      label: 'trades-export',
      warn
    });
    // 404: the same ids again — already gone, still no failure.
    await deleteSeededTrades({
      request,
      ids: [idA, idB],
      baseUrl: API,
      label: 'trades-export',
      warn
    });
  } finally {
    await request.dispose();
  }

  expect(warnCalls, 'a passing cleanup warns nothing').toHaveLength(0);
  expect(await countTradesFor(REGRESSION_A.api_item_id)).toBe(0);
  expect(await countTradesFor(REGRESSION_B.api_item_id)).toBe(0);
});
