const { test, expect } = require('@playwright/test');
const { request: apiRequest } = require('@playwright/test');
const { resolvePorts } = require('./ports');
const { deleteSeededTrades } = require('./tradesCleanup');
const { runNewsWarningsScenario } = require('./newsWarningsScenario');
const { dataDir } = require('./data-dir');

const API = resolvePorts().backendUrl;

// The news-warnings scenario's seeded trade item ids; the scenario cleans
// its own trades up through its finally block.
const SEEDED_ITEM_IDS = [11698, 4151];

async function tradeIdsFor(apiItemId) {
  const request = await apiRequest.newContext();
  try {
    const res = await request.get(`${API}/api/trades?api_item_id=${apiItemId}`);
    expect(res.status()).toBe(200);
    return (await res.json()).trades.map((trade) => trade.id);
  } finally {
    await request.dispose();
  }
}

// Regression test for #1159: the scenario's finally-block cleanup must fail
// the run when a cleanup DELETE fails, not warn and stay green. Before the
// fix the cleanup asserted no status and caught every failure with
// console.warn, so a refused cleanup DELETE left the scenario's trades in
// the shared throwaway database while the spec passed.
//
// The forced failure is deterministic on the real backend: a write with a
// non-allow-listed Origin is answered 403 by the local API guard
// (backend/src/index.js) before any route runs — the same trick
// trades-cleanup.spec.js uses. The scenario body itself passes (it is the
// body news-warnings.spec.js asserts), so a green body proves the failure
// this test pins comes from the cleanup alone.
test('the news-warnings scenario fails when its cleanup DELETE is refused', async () => {
  const request = await apiRequest.newContext();
  let scenarioError = null;
  try {
    try {
      await runNewsWarningsScenario(
        {
          get: (url, options) => request.get(url, options),
          post: (url, options) => request.post(url, options),
          delete: (url) => request.delete(url, { headers: { Origin: 'http://cross-site.example' } })
        },
        API,
        dataDir
      );
    } catch (caught) {
      scenarioError = caught;
    }
  } finally {
    await request.dispose();
    // The scenario's armed cleanup could not delete its trades: clean them
    // up for real, in a finally, so this spec never leaks into the rest of
    // the run even when an assertion below would fail.
    const real = await apiRequest.newContext();
    try {
      const ids = [];
      for (const apiItemId of SEEDED_ITEM_IDS) {
        ids.push(...(await tradeIdsFor(apiItemId)));
      }
      await deleteSeededTrades({ request: real, ids, baseUrl: API, label: 'news-warnings-cleanup' });
    } finally {
      await real.dispose();
    }
  }

  expect(scenarioError, 'the refused cleanup DELETE must fail the scenario').not.toBeNull();
  expect(scenarioError.message).toContain('cleanup DELETE');
  expect(scenarioError.message).toContain('403');
  expect(await tradeIdsFor(11698), 'the cleanup for real left no trades behind').toEqual([]);
  expect(await tradeIdsFor(4151), 'the cleanup for real left no trades behind').toEqual([]);
});
