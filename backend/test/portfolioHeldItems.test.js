const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const weirdgloop = require('../src/services/weirdgloop');
const { listHeldItems } = require('../src/services/portfolioSnapshot');
const { run } = require('../src/models/database');

// The held set the update warnings read: the trades replay alone, with no
// catalogue and no price read. The priced snapshot stays the net-worth
// surfaces' path, and its own suites pin its figures.

function seedTrade(rawId, name, direction, quantity, priceEach, tradedAt) {
  run(
    'INSERT INTO trades (api_item_id, item_name, direction, quantity, price_each, traded_at) VALUES (?, ?, ?, ?, ?, ?)',
    [String(rawId), name, direction, quantity, priceEach, tradedAt]
  );
}

describe('portfolioSnapshot.listHeldItems', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    run('DELETE FROM trades', []);
  });

  it('answers an honest empty list with no trades', () => {
    expect(listHeldItems()).toEqual([]);
  });

  it('lists only still-held positions, deduped by canonical id with the newest stored name', () => {
    // '019' and 19 are one holding: the canonical spelling is the key.
    seedTrade('019', 'Coal', 'buy', 10, 100, '2026-01-01T00:00:00Z');
    seedTrade(19, 'Coal ore', 'buy', 5, 200, '2026-01-02T00:00:00Z');
    // A partial sale leaves a holding of what remains, not the buys.
    seedTrade(1513, 'Magic logs', 'buy', 10, 100, '2026-01-01T00:00:00Z');
    seedTrade(1513, 'Magic logs', 'sell', 4, 200, '2026-01-02T00:00:00Z');
    // Fully sold: holds nothing.
    seedTrade(453, 'Coal', 'buy', 3, 100, '2026-01-01T00:00:00Z');
    seedTrade(453, 'Coal', 'sell', 3, 200, '2026-01-02T00:00:00Z');
    // Oversold (negative): not a holding either.
    seedTrade(4151, 'Abyssal whip', 'buy', 2, 100, '2026-01-01T00:00:00Z');
    seedTrade(4151, 'Abyssal whip', 'sell', 3, 200, '2026-01-02T00:00:00Z');

    expect(listHeldItems()).toEqual([
      { api_item_id: '19', item_name: 'Coal ore', quantity_held: 15 },
      { api_item_id: '1513', item_name: 'Magic logs', quantity_held: 6 }
    ]);
  });

  it('reads the trades store only: no catalogue and no price call', () => {
    seedTrade(4151, 'Abyssal whip', 'buy', 1, 100, '2026-01-01T00:00:00Z');

    listHeldItems();

    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
    expect(weirdgloop.getLatestPrices).not.toHaveBeenCalled();
    expect(weirdgloop.getLatestTimestamps).not.toHaveBeenCalled();
  });
});
