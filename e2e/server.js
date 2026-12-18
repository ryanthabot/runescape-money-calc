// Starts the real backend for the end-to-end suite with every upstream
// request intercepted from fixtures: a test run must never reach
// runescape.wiki, weirdgloop.org or any other host.
const nock = require('nock');

const mapping = require('./fixtures/rs-mapping.json');
const gePrices = require('./fixtures/ge-prices-by-ids.json');
const geVolumes = require('./fixtures/ge-volumes.json');
const latestPrices = require('./fixtures/latest-prices.json');
const liveLatest = require('../backend/test/fixtures/rs-live-latest.json');
const live5m = require('../backend/test/fixtures/rs-live-5m.json');
const live1h = require('../backend/test/fixtures/rs-live-1h.json');
const marketIndexes = require('./fixtures/market-indexes.json');

const PRICE_MODULE = 'Module:GEPricesByIDs/data.json';
const VOLUME_MODULE = 'Module:GEVolumes/data.json';
const STORELINES = require('./fixtures/storelines.json');

// Any host without an interceptor below fails the request instead of
// letting it out of the machine.
nock.disableNetConnect();

// RS3 item catalogue: the mapping API carries the item fields.
nock('https://prices.runescape.wiki')
  .persist()
  .get('/api/v2/rs/mapping')
  .reply(200, mapping);

// Real-time reported-trade feed: the three bulk endpoints.
nock('https://prices.runescape.wiki')
  .persist()
  .get('/api/v2/rs/latest')
  .reply(200, liveLatest);
nock('https://prices.runescape.wiki')
  .persist()
  .get('/api/v2/rs/5m')
  .reply(200, live5m);
nock('https://prices.runescape.wiki')
  .persist()
  .get('/api/v2/rs/1h')
  .reply(200, live1h);

// The wiki API serves the GE bulk modules (prices and volumes), the methods
// harvest's Bucket queries and a guide sync: answer every shape from fixtures.
nock('https://runescape.wiki')
  .persist()
  .get('/api.php')
  .query(true)
  .reply((uri) => {
    const url = new URL(uri, 'https://runescape.wiki');
    const action = url.searchParams.get('action');
    const page = url.searchParams.get('page');
    if (page === PRICE_MODULE) {
      return [200, { parse: { wikitext: JSON.stringify(gePrices) } }];
    }
    if (page === VOLUME_MODULE) {
      return [200, { parse: { wikitext: JSON.stringify(geVolumes) } }];
    }
    if (action === 'bucket') {
      // The storeline harvest's dataset: two shop lines for Headless shaft
      // (finite and infinite stock) so the shop deals and the item page's
      // "Sold by" group have data. Every other bucket query is empty.
      if ((url.searchParams.get('query') || '').includes("bucket('storeline')")) {
        return [200, { bucket: STORELINES }];
      }
      return [200, { bucket: [] }];
    }
    if (url.searchParams.get('list') === 'embeddedin') {
      return [200, { query: { embeddedin: [] } }];
    }
    if (action === 'parse') return [200, { parse: { wikitext: '', text: '' } }];
    return [200, {}];
  });

// WeirdGloop exchange history: latest prices for items and market indexes,
// and the 90-day bootstrap series (index series are objects, item series []).
const exchange = nock('https://api.weirdgloop.org').persist();
exchange
  .get('/exchange/history/rs/latest')
  .query(true)
  .reply(200, (uri) => {
    const ids = (new URL(uri, 'https://api.weirdgloop.org').searchParams.get('id') || '').split(',');
    const body = {};
    for (const id of ids) {
      if (latestPrices[id] !== undefined) body[id] = { price: latestPrices[id] };
      else if (marketIndexes.latest[id] !== undefined) body[id] = marketIndexes.latest[id];
    }
    return body;
  });
exchange
  .get('/exchange/history/rs/last90d')
  .query(true)
  .reply(200, (uri) => {
    const id = new URL(uri, 'https://api.weirdgloop.org').searchParams.get('id') || '';
    return marketIndexes.series[id] ? { [id]: marketIndexes.series[id] } : {};
  });

const { startServer } = require('../backend/src/index');

startServer().catch((error) => {
  console.error('E2E backend failed to start:', error);
  process.exit(1);
});
