const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const { listHeldItems } = require('../src/services/portfolioSnapshot');
const { run } = require('../src/models/database');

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
});
