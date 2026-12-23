const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { run } = require('../src/models/database');

// The holding label the priced snapshot serves (issue #932): for a resolved
// api_item_id the catalogue's current name wins - a stored trade name is a
// typo, an old name or a rename that would otherwise stick to the label
// forever. The newest trade's stored name stays the fallback for an unresolved
// id or a catalogue miss (legacy name-only trades keep working); its own
// precedence rules (equal instants, empty names, legacy spellings) are pinned
// in portfolioHeldItemName.test.js. The networth series (GET
// /api/portfolio/networth) serves no item labels - its rows are day aggregates
// - so the snapshot is the one labelled surface; the two replay the same
// trades, an agreement portfolioConsistency.test.js pins including for
// renamed holdings.

function seedTrade(rawId, name, direction, quantity, priceEach, tradedAt) {
  run(
    'INSERT INTO trades (api_item_id, item_name, direction, quantity, price_each, traded_at) VALUES (?, ?, ?, ?, ?, ?)',
    [String(rawId), name, direction, quantity, priceEach, tradedAt]
  );
}

async function positionFor(id) {
  const res = await request(app).get('/api/portfolio').expect(200);
  return res.body.positions.find((p) => p.api_item_id === id);
}

describe('GET /api/portfolio holding label', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    weirdgloop.getItemMapping.mockResolvedValue([...weirdgloop.FIXTURE_ITEMS]);
    weirdgloop.getCatalogueFetchedAt.mockReturnValue(weirdgloop.CATALOG_FETCHED_AT);
    run('DELETE FROM trades', []);
  });

  it('serves the catalogue name for a resolved id, not the newest trade\'s stored spelling', async () => {
    // 4151 is 'Abyssal whip' in the fixture catalogue; the logged name is the
    // spelling a rename or a typo left behind.
    seedTrade(4151, 'Abyssal whip (old)', 'buy', 1, 100, '2026-01-01T00:00:00Z');

    const pos = await positionFor('4151');
    expect(pos.item_name).toBe('Abyssal whip');
    // Label and wiki link agree on the catalogue's current name.
    expect(pos.wiki_url).toBe('https://runescape.wiki/w/Abyssal%20whip');
  });

  it('a newest trade stored with an empty name falls through to the catalogue (resolved id)', async () => {
    seedTrade(4151, '', 'buy', 1, 100, '2026-01-02T00:00:00Z');

    const pos = await positionFor('4151');
    expect(pos.item_name).toBe('Abyssal whip');
  });

  it('keeps the stored name for a legacy name-only trade (no id to resolve)', async () => {
    seedTrade('', 'Mystery relic', 'buy', 1, 100, '2026-01-01T00:00:00Z');

    const pos = await positionFor('');
    expect(pos.item_name).toBe('Mystery relic');
    expect(pos.wiki_url).toBe('https://runescape.wiki/w/Mystery%20relic');
  });

  it('keeps the stored name, and its wiki link, when the catalogue lacks the item', async () => {
    seedTrade(999999, 'My mystery item', 'buy', 1, 100, '2026-01-01T00:00:00Z');

    const pos = await positionFor('999999');
    expect(pos.item_name).toBe('My mystery item');
    // A stored real item name is a page title even when the id never
    // resolves: the legitimate fallback case keeps its link.
    expect(pos.wiki_url).toBe('https://runescape.wiki/w/My%20mystery%20item');
  });

  it('serves no wiki link for a stored bare-digit name (a stored id, not a page title)', async () => {
    // The offer-reader ingest route stores the bare item id as item_name when
    // the catalogue was cold at capture time (routes/trades.js): a trade
    // whose id the catalogue never resolves then holds a name made only of
    // digits, and a link built from it would be a page that does not exist.
    seedTrade(204, '204', 'buy', 1, 100, '2026-01-01T00:00:00Z');

    const pos = await positionFor('204');
    // The label stays the honest fallback - the id is all the app knows.
    expect(pos.item_name).toBe('204');
    // The link half refuses it exactly as an unresolved id with no stored
    // name does.
    expect(pos.wiki_url).toBeNull();
  });

  it('serves no wiki link for the bare-digit name the offer-reader ingest stored from a cold catalogue', async () => {
    // The full pipeline the issue reports: a cold catalogue at capture time
    // stores the bare id as the name; the priced snapshot must not turn it
    // into a wiki link.
    weirdgloop.getItemMappingCached.mockReturnValue(null);
    await request(app)
      .post('/api/trades/ingest')
      .send({
        api_item_id: 204,
        direction: 'buy',
        quantity: 1,
        price_each: 100,
        offer_placed_at: '2026-01-01T00:00:00Z'
      })
      .expect(201);

    const pos = await positionFor('204');
    expect(pos.item_name).toBe('204');
    expect(pos.wiki_url).toBeNull();
  });
});
