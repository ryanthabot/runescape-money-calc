const { test, expect } = require('./fixtures');
const { resolvePorts } = require('./ports');

// The backend this run started. The config pins the probed ports into the
// environment before workers fork, so resolving here agrees with it.
const API = resolvePorts().backendUrl;

// The startup refresh harvests Jagex's official news RSS feed. e2e/server.js
// answers that feed from a recorded fixture: without the interceptor the
// harvest fails in the background (nock refuses the unmocked host) and the
// news store stays empty, which this test pins.
test('the startup news harvest stores the mocked RSS feed', async ({ request }) => {
  // The harvest is fire-and-forget at startup: wait until it settles rather
  // than racing it. `idle` is the state before the refresh kicks it off.
  await expect
    .poll(
      async () => (await (await request.get(`${API}/api/news/harvest-status`)).json()).status,
      { timeout: 30_000 }
    )
    .toMatch(/^(done|error)$/);

  const status = await (await request.get(`${API}/api/news/harvest-status`)).json();
  expect(status.status).toBe('done');
  expect(status.last_success.imported).toBeGreaterThanOrEqual(2);

  const stored = await (await request.get(`${API}/api/news`)).json();
  const titles = stored.news.map((row) => row.title);
  expect(titles).toEqual(
    expect.arrayContaining(['Winter Update: The Frost Foundry', 'Double XP Weekend Returns'])
  );
});
