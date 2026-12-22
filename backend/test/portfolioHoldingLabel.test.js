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

  it('keeps the stored name when the catalogue lacks the item', async () => {
    seedTrade(999999, 'My mystery item', 'buy', 1, 100, '2026-01-01T00:00:00Z');

    const pos = await positionFor('999999');
    expect(pos.item_name).toBe('My mystery item');
  });
});
