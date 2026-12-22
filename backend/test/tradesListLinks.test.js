const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { run } = require('../src/models/database');

// The Trades page links each row's item to the wiki. The link is the
// catalogue's page for the item id (the official mapping's exact name), as the
// saved, frequent and collection lists answer it — never the stored name and
// never a guessed slug — and the list is a GET, so it never fetches for it.
const WIKI_URL = 'https://runescape.wiki/w/Abyssal%20whip';
const STORED_NAME = 'Stored alias';

// Insert straight into the table: these tests are about the read side.
function addTrade(itemId, name = STORED_NAME) {
  run(
    `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at)
     VALUES (?, ?, 'buy', 1, 100, '2026-05-01T10:00:00Z')`,
    [name, String(itemId)]
  );
}

addTrade(4151);
addTrade('04151', 'Zero-padded legacy');
addTrade(999999, 'Unknown item');
addTrade('abc', 'Non-numeric');

const rowOf = (res, name) => res.body.trades.find((trade) => trade.item_name === name);

describe('GET /api/trades item links', () => {
  it('answers the catalogue wiki_url for the canonical item id, whatever the stored name', async () => {
    const res = await request(app).get('/api/trades');
    expect(res.status).toBe(200);
    expect(rowOf(res, STORED_NAME).item_name).toBe(STORED_NAME);
    expect(rowOf(res, STORED_NAME).wiki_url).toBe(WIKI_URL);
  });

  it('reads a legacy leading-zero id as the same item', async () => {
    const res = await request(app).get('/api/trades');
    expect(rowOf(res, 'Zero-padded legacy').wiki_url).toBe(WIKI_URL);
  });

  it('answers null for an id the catalogue does not hold and for a non-numeric id', async () => {
    const res = await request(app).get('/api/trades');
    expect(rowOf(res, 'Unknown item').wiki_url).toBeNull();
    expect(rowOf(res, 'Non-numeric').wiki_url).toBeNull();
  });

  it('never fetches: a cold catalogue answers null and starts no catalogue read', async () => {
    weirdgloop.getItemIndexCached.mockReturnValue(null);
    try {
      weirdgloop.getItemMapping.mockClear();
      const res = await request(app).get('/api/trades');
      expect(res.status).toBe(200);
      expect(res.body.trades.length).toBeGreaterThan(0);
      expect(res.body.trades.every((trade) => trade.wiki_url === null)).toBe(true);
      expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
    } finally {
      weirdgloop.getItemIndexCached.mockReturnValue(weirdgloop.FIXTURE_INDEX);
    }
  });

  it('keeps the other fields of a listed trade as they were', async () => {
    const res = await request(app).get('/api/trades?api_item_id=4151');
    const row = rowOf(res, STORED_NAME);
    expect(row).toEqual(
      expect.objectContaining({
        item_name: STORED_NAME,
        api_item_id: '4151',
        direction: 'buy',
        quantity: 1,
        price_each: 100,
        traded_at: '2026-05-01T10:00:00Z',
        traded_at_iso: true,
        wiki_url: WIKI_URL
      })
    );
    // The export is unchanged: its columns are the record's own.
    const csv = await request(app).get('/api/trades/export?api_item_id=4151');
    expect(csv.text.split('\r\n')[0]).not.toMatch(/wiki_url/);
  });
});
