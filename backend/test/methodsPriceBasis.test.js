// The methods and guides routes on the price basis (issue #1513): the real
// live-prices service (services/livePrices.js) fed from the recorded feed
// fixture (fixtures/rs-live-latest.json) through a stubbed axios, the clock
// pinned to the fixture's own evening so its trades are fresh as the app's
// clock would see them minutes after the feed spoke. No live network.
const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// Keep the suite offline: the bucket client is stubbed to empty result sets.
jest.mock('../src/services/wikiBucket', () => ({
  fetchAllRows: jest.fn().mockResolvedValue([]),
  buildQuery: jest.fn(),
  API_URL: 'https://example.invalid'
}));
// The one transport the live-prices client and the wiki client share: the
// feed's bulk /latest endpoint answers the recorded fixture, anything the
// wiki API would answer is the empty page list the title pass expects.
jest.mock('axios', () => {
  const get = jest.fn();
  const client = { get };
  return { __esModule: true, default: { get, create: () => client }, get, create: () => client };
});

const request = require('supertest');
const LATEST_FIXTURE = require('./fixtures/rs-live-latest.json');
const LATEST_URL = 'https://prices.runescape.wiki/api/v2/rs/latest';

// The fixture's own evening (2026-12-17T22:28Z): Magic logs (1513) bought at
// 22:24:50 and sold at 22:26:50, the whip (4151) bought at 22:15:09 and sold
// at 22:22:39 — every trade inside the 15-minute window.
const FIXTURE_NOW = Date.parse('2026-12-17T22:28:00.000Z');
// The next morning: every trade in the fixture is hours old, none fresh.
const NEXT_MORNING = Date.parse('2026-12-18T10:00:00.000Z');

// Every registry a test opened, so the debounced title pass each one may
// have scheduled is cancelled before Jest tears the environment down.
const registries = [];

// A fresh registry per test: the live-prices service's snapshot slot and the
// axios mock's history start cold, so "one upstream request" counts from
// nothing. The database file is the suite's throwaway one throughout.
function setup({ feed = 'ok' } = {}) {
  const context = {};
  jest.isolateModules(() => {
    context.axiosMock = require('axios').default;
    context.db = require('../src/models/database');
    context.wikiTitles = require('../src/services/wikiTitles');
    context.app = require('../src/index');
  });
  registries.push(context);
  context.axiosMock.get.mockImplementation(async (url) => {
    if (url === LATEST_URL) {
      if (feed === 'down') {
        throw Object.assign(new Error('upstream down'), { response: { status: 503 } });
      }
      return { data: LATEST_FIXTURE };
    }
    return { data: { query: { pages: [] } } };
  });
  context.latestCalls = () =>
    context.axiosMock.get.mock.calls.filter(([url]) => url === LATEST_URL).length;
  return context;
}

const clock = (now) => jest.spyOn(Date, 'now').mockReturnValue(now);

// The suite's one throwaway database outlives its registries, so each test
// starts from the seeds alone: the custom methods and guides a test wrote go.
afterEach(() => {
  for (const { wikiTitles } of registries) wikiTitles.cancelPendingTitlesResolution();
  const { db } = registries[registries.length - 1];
  db.run("DELETE FROM methods WHERE source IN ('custom', 'wiki-mmg')");
  db.run('DELETE FROM guides');
});
afterAll(() => jest.restoreAllMocks());

// Mock catalogue (test/weirdgloopMock.js): Magic logs' guide price 211, the
// whip's 1,523,456, iron ore 545, the steel bar 1,324. The recorded feed
// prices the logs at 736 to buy and 721 to sell, the whip at 69,841 and 75,000.
const LOGS = { id: 1513, quantity: 2 };
const WHIP = { id: 4151, quantity: 1 };
const IRON_ORE = { id: 440, quantity: 1 };
const STEEL_BAR = { id: 2353, quantity: 1 };

async function createMixedMethod(app) {
  const res = await request(app)
    .post('/api/methods')
    .send({
      name: 'Whip from logs',
      inputs: [LOGS, IRON_ORE],
      outputs: [WHIP, STEEL_BAR],
      iterations_per_hour: 10
    });
  expect(res.status).toBe(201);
  return res.body;
}

// The rows a wiki page leaves: its guide row and the money-making setup the
// harvest stores for the same page as a wiki-mmg method.
function seedPageWithMethod(db, name) {
  const page = `Money making guide/${name}`;
  const wikiUrl = 'https://runescape.wiki/w/Money_making_guide/Whip_from_logs';
  const guide = db.run(
    `INSERT INTO guides (wiki_key, origin, name, category, members, profit_per_hour_stated, requirements, description, wiki_url)
     VALUES (?, 'wiki', ?, 'Combat', 1, 500000, '[]', 'Buy logs, sell a whip.', ?)`,
    [page, name, wikiUrl]
  );
  const method = db.run(
    `INSERT INTO methods (slug, name, skill, category, members, description, requirements, inputs, outputs,
       base_xp, iterations_per_hour, wiki_url, intensity, source, stated_profit, wiki_page, variant_key)
     VALUES (?, ?, 'Woodcutting', 'gathering', 1, 'Buy logs, sell a whip.', '[]', ?, ?, 0, 10, ?, 'Low',
       'wiki-mmg', 500000, ?, '')`,
    [`mmg-${name.toLowerCase().replace(/\s+/g, '-')}`, name, JSON.stringify([LOGS]), JSON.stringify([WHIP]), wikiUrl, page]
  );
  return { guideId: Number(guide.lastInsertRowid), methodId: Number(method.lastInsertRowid) };
}

describe('the methods routes on the price basis', () => {
  it('prices inputs at instant-buy and outputs at instant-sell, each figure with its kind and age', async () => {
    clock(FIXTURE_NOW);
    const { app } = setup();
    const { method } = await createMixedMethod(app);

    expect(method.inputs[0]).toEqual({
      id: 1513,
      name: 'Magic logs',
      quantity: 2,
      price: 736,
      price_kind: 'instant-buy',
      price_time: '2026-12-17T22:24:50.000Z',
      price_age_seconds: 190,
      guide_price: 211,
      total: 1472,
      wiki_url: 'https://runescape.wiki/w/Magic%20logs'
    });
    expect(method.outputs[0]).toEqual({
      id: 4151,
      name: 'Abyssal whip',
      quantity: 1,
      price: 75000,
      price_kind: 'instant-sell',
      price_time: '2026-12-17T22:22:39.000Z',
      price_age_seconds: 321,
      guide_price: 1523456,
      total: 75000,
      wiki_url: 'https://runescape.wiki/w/Abyssal%20whip',
      // The sale tax is worked on the price the sale actually fetches: 2% of
      // 75,000, rounded down per item.
      tax: 1500,
      totalAfterTax: 73500
    });

    // The honest two-sided profit: (75,000 + 1,324) - (2 × 736 + 545).
    expect(method.profitPerIteration).toBe(74307);
    expect(method.profitPerHour).toBe(743070);
    // After tax: (73,500 + 1,298) - 2,017.
    expect(method.profitPerIterationAfterTax).toBe(72781);
    expect(method.profitPerHourAfterTax).toBe(727810);
    expect(method.prices_known).toBe(true);
  });

  it('an item with no fresh quote falls back to the guide price and says so; the counts match', async () => {
    clock(FIXTURE_NOW);
    const { app } = setup();
    const { method, price_basis } = await createMixedMethod(app);

    // Iron ore and the steel bar are not in the recorded feed: the guide
    // price prices them, labelled as the guide price, never mixed in silently.
    expect(method.inputs[1]).toMatchObject({
      id: 440,
      price: 545,
      price_kind: 'guide',
      guide_price: 545,
      total: 545
    });
    expect(method.outputs[1]).toMatchObject({
      id: 2353,
      price: 1324,
      price_kind: 'guide',
      guide_price: 1324,
      tax: 26,
      totalAfterTax: 1298
    });
    // The guide prices age by the catalogue's own fetch.
    expect(method.inputs[1].price_time).toBe('2026-12-18T00:00:00.000Z');

    // One instant-buy, one instant-sell, two on the guide price — on the
    // method and on the response alike.
    const counted = { 'instant-buy': 1, 'instant-sell': 1, guide: 2, 'fixed-cost': 0, unknown: 0 };
    expect(method.price_basis).toEqual({
      basis: 'realtime',
      assumptions:
        'Inputs are priced at the instant-buy price (what a buyer paid) and outputs at the ' +
        'instant-sell price (what a seller received); an item with no trade in the last 15 ' +
        'minutes uses its guide price.',
      fetched_at: '2026-12-17T22:28:00.000Z',
      guide_fetched_at: '2026-12-18T00:00:00.000Z',
      counts: counted
    });
    expect(price_basis).toEqual(method.price_basis);
  });

  it('the list carries the basis over every row it priced, and the detail beside its one method', async () => {
    clock(FIXTURE_NOW);
    const { app } = setup();
    const { method } = await createMixedMethod(app);

    const list = await request(app).get('/api/methods?search=Whip%20from%20logs');
    expect(list.status).toBe(200);
    expect(list.body.methods).toHaveLength(1);
    expect(list.body.price_basis).toMatchObject({ basis: 'realtime', fetched_at: '2026-12-17T22:28:00.000Z' });
    expect(list.body.price_basis.counts).toEqual({ 'instant-buy': 1, 'instant-sell': 1, guide: 2, 'fixed-cost': 0, unknown: 0 });

    const detail = await request(app).get(`/api/methods/${method.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.price_basis).toEqual(detail.body.method.price_basis);
    expect(detail.body.method.inputs[0].price_kind).toBe('instant-buy');
  });

  it('makes ONE upstream request to the feed across every decoration request', async () => {
    clock(FIXTURE_NOW);
    const { app, latestCalls } = setup();
    expect(latestCalls()).toBe(0);

    const { method } = await createMixedMethod(app);
    await request(app).get('/api/methods?limit=200');
    await request(app).get('/api/methods?limit=200&offset=0&sort=profit_iter');
    await request(app).get(`/api/methods/${method.id}`);
    await request(app).post(`/api/methods/${method.id}/duplicate`);

    // Five requests that decorate (hundreds of entries between them), one
    // bulk read of /latest: the service's snapshot is shared, never per item.
    expect(latestCalls()).toBe(1);
  });

  it('a feed whose trades are all older than the window prices everything on the guide price and says so', async () => {
    clock(NEXT_MORNING);
    const { app } = setup();
    const { method, price_basis } = await createMixedMethod(app);

    for (const entry of [...method.inputs, ...method.outputs]) {
      expect(entry.price_kind).toBe('guide');
      expect(entry.price).toBe(entry.guide_price);
    }
    expect(price_basis).toMatchObject({
      basis: 'guide',
      // The feed answered: its instant is stated, and the figures are still
      // the guide price's.
      fetched_at: '2026-12-18T10:00:00.000Z',
      counts: { 'instant-buy': 0, 'instant-sell': 0, guide: 4, 'fixed-cost': 0, unknown: 0 }
    });
    expect(method.profitPerIteration).toBe(1324 + 1523456 - (2 * 211 + 545));
  });

  it('an unavailable feed answers the guide basis, never an error, and holds off retrying', async () => {
    clock(FIXTURE_NOW);
    const { app, latestCalls } = setup({ feed: 'down' });
    const { method } = await createMixedMethod(app);
    expect(method.price_basis).toMatchObject({ basis: 'guide', fetched_at: null });

    const list = await request(app).get('/api/methods?limit=200');
    expect(list.status).toBe(200);
    expect(list.body.price_basis).toMatchObject({ basis: 'guide', fetched_at: null });
    expect(list.body.methods.length).toBeGreaterThan(0);
    for (const row of list.body.methods) {
      expect(row.price_basis.basis).toBe('guide');
      for (const entry of [...row.inputs, ...row.outputs]) {
        expect(entry.price_kind === 'guide' || entry.price_kind === null).toBe(true);
      }
    }
    // One attempt for the feed, then the service's failure hold-off: the
    // second request makes none.
    expect(latestCalls()).toBe(1);
    await request(app).get('/api/methods?limit=200');
    expect(latestCalls()).toBe(1);
  });

  it('keeps an unknown price null with prices_known: false, on any basis', async () => {
    clock(FIXTURE_NOW);
    const { app, db } = setup();
    const info = db.run(
      `INSERT INTO methods (slug, name, requirements, inputs, outputs, iterations_per_hour, source)
       VALUES ('ghost-basis', 'Ghost basis', '[]', ?, '[]', 10, 'custom')`,
      [JSON.stringify([{ id: 31337, name: 'Vanished item', quantity: 1 }])]
    );
    const detail = await request(app).get(`/api/methods/${Number(info.lastInsertRowid)}`);
    expect(detail.status).toBe(200);
    const method = detail.body.method;
    expect(method.inputs[0]).toMatchObject({
      price: null,
      price_kind: null,
      price_time: null,
      price_age_seconds: null,
      guide_price: null,
      total: null
    });
    expect(method.prices_known).toBe(false);
    expect(method.profitPerIteration).toBeNull();
    expect(method.profitPerHour).toBeNull();
    expect(method.price_basis.counts).toEqual({ 'instant-buy': 0, 'instant-sell': 0, guide: 0, 'fixed-cost': 0, unknown: 1 });
  });
});

describe("the guides' stated-profit cross-check on the same basis", () => {
  it("stands the live figure of the page's method beside the wiki's stated one, with one feed read", async () => {
    clock(FIXTURE_NOW);
    const { app, db, latestCalls } = setup();
    const { guideId, methodId } = seedPageWithMethod(db, 'Whip from logs');
    // A guide whose page has no harvested setup, and a player's copy.
    db.run(
      `INSERT INTO guides (wiki_key, origin, name, requirements) VALUES ('Money making guide/No such setup', 'wiki', 'No such setup', '[]')`
    );
    db.run(
      `INSERT INTO guides (wiki_key, origin, parent_id, name, requirements, profit_per_hour_stated)
       VALUES (NULL, 'copy', ?, 'Whip from logs (copy)', '[]', 500000)`,
      [guideId]
    );

    const list = await request(app).get('/api/guides?sort=name&limit=200');
    expect(list.status).toBe(200);
    expect(list.body.guides).toHaveLength(3);
    const byName = (name) => list.body.guides.find((guide) => guide.name === name);

    expect(byName('Whip from logs').profit_per_hour_stated).toBe(500000);
    expect(byName('Whip from logs').cross_check).toEqual({
      variants: [
        {
          method_id: methodId,
          name: 'Whip from logs',
          version: null,
          stated_profit: 500000,
          // 75,000 - 2 × 736 at the live quotes, ten times an hour; after
          // the whip's 1,500 tax.
          profit_per_hour: 735280,
          profit_per_hour_after_tax: 720280,
          prices_known: true,
          price_basis: expect.objectContaining({ basis: 'realtime' })
        }
      ]
    });
    expect(byName('No such setup').cross_check).toBeNull();
    expect(byName('Whip from logs (copy)').cross_check).toBeNull();
    // The response's basis covers the cross-checked variants: one instant-buy
    // and one instant-sell.
    expect(list.body.price_basis).toMatchObject({
      basis: 'realtime',
      counts: { 'instant-buy': 1, 'instant-sell': 1, guide: 0, 'fixed-cost': 0, unknown: 0 }
    });

    const detail = await request(app).get(`/api/guides/${guideId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.cross_check.variants[0].method_id).toBe(methodId);
    expect(detail.body.cross_check.variants[0].profit_per_hour).toBe(735280);

    // Two requests that cross-check, one bulk read of the feed.
    expect(latestCalls()).toBe(1);
  });

  it('a list with nothing to cross-check carries no basis and makes no feed read', async () => {
    clock(FIXTURE_NOW);
    const { app, latestCalls } = setup();
    const list = await request(app).get('/api/guides');
    expect(list.status).toBe(200);
    expect(list.body.guides).toHaveLength(0);
    expect(list.body.price_basis).toBeNull();
    expect(latestCalls()).toBe(0);
  });
});
