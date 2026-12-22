const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const { listHeldItems } = require('../src/services/portfolioSnapshot');
const { run } = require('../src/models/database');

// The stored-name accumulation behind the holding label (issue #932, review
// note fu-b7339da3-1): which trade's stored item_name is the group's name -
// newest by traded_at then id, empty names falling through, legacy non-ISO
// spellings ordering after placed trades without throwing. This name is the
// held set's label (no catalogue read) and the priced snapshot's fallback; the
// served snapshot label's preference for the catalogue's current name is
// pinned in portfolioHoldingLabel.test.js.

function seedTrade(rawId, name, direction, quantity, priceEach, tradedAt) {
  run(
    'INSERT INTO trades (api_item_id, item_name, direction, quantity, price_each, traded_at) VALUES (?, ?, ?, ?, ?, ?)',
    [String(rawId), name, direction, quantity, priceEach, tradedAt]
  );
}

describe('portfolioSnapshot holding display name', () => {
  beforeEach(() => {
    run('DELETE FROM trades', []);
  });

  it('newest by traded_at wins even when inserted later has older traded_at', () => {
    seedTrade(19, 'New name', 'buy', 5, 100, '2026-01-02T00:00:00Z');
    seedTrade(19, 'Old name', 'buy', 5, 100, '2026-01-01T00:00:00Z');

    expect(listHeldItems()).toEqual([
      { api_item_id: '19', item_name: 'New name', quantity_held: 10 }
    ]);
  });

  it('equal traded_at instants: the higher id wins', () => {
    seedTrade(19, 'First name', 'buy', 5, 100, '2026-01-02T00:00:00Z');
    seedTrade(19, 'Second name', 'buy', 5, 100, '2026-01-02T00:00:00Z');

    expect(listHeldItems()).toEqual([
      { api_item_id: '19', item_name: 'Second name', quantity_held: 10 }
    ]);
  });

  it('a newest trade stored with an empty name falls through to the older stored name', () => {
    seedTrade(19, 'Old name', 'buy', 5, 100, '2026-01-01T00:00:00Z');
    seedTrade(19, '', 'buy', 5, 100, '2026-01-02T00:00:00Z');

    expect(listHeldItems()).toEqual([
      { api_item_id: '19', item_name: 'Old name', quantity_held: 10 }
    ]);
  });

  it('a legacy non-ISO traded_at orders after placed trades without throwing', () => {
    seedTrade(19, 'Placed name', 'buy', 5, 100, '2026-01-02T00:00:00Z');
    // CURRENT_TIMESTAMP's own spelling: not strict ISO-8601, unplaceable.
    seedTrade(19, 'Legacy name', 'buy', 5, 100, '2026-01-05 10:00:00');

    expect(listHeldItems()).toEqual([
      { api_item_id: '19', item_name: 'Legacy name', quantity_held: 10 }
    ]);
  });
});
