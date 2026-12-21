// In-process mock of the live-prices service — no live network in tests.
// Loaded via jest.mock('../src/services/livePrices', () => require('./livePricesMock')).
// Mirrors the fixture data in fixtures/rs-live-*.json: the whip (4151) and
// Magic logs (1513) trade on both sides; 2227 has never been instant-bought;
// 4151 traded in the last hour but not in the last 5-minute block.
const fetchedAt = {
  latest: '2026-12-17T22:00:00.000Z',
  '5m': '2026-12-17T22:02:00.000Z',
  '1h': '2026-12-17T22:01:00.000Z'
};

const LATEST_ITEMS = {
  '4151': { buy: 69841, buyTime: '2026-12-17T22:15:09.000Z', sell: 75000, sellTime: '2026-12-17T22:22:39.000Z' },
  '1513': { buy: 736, buyTime: '2026-12-17T22:24:50.000Z', sell: 721, sellTime: '2026-12-17T22:26:50.000Z' },
  '2227': { buy: null, buyTime: null, sell: 152, sellTime: '2026-12-17T08:36:29.000Z' }
};

const FIVE_MIN = {
  fetchedAt: fetchedAt['5m'],
  blockTime: '2026-12-17T22:20:00.000Z',
  items: {
    '1513': { buy: 736, sell: 722, buyVolume: 10, sellVolume: 173 }
  }
};

const ONE_HOUR = {
  fetchedAt: fetchedAt['1h'],
  blockTime: '2026-12-17T20:00:00.000Z',
  items: {
    '4151': { buy: 77808.94, sell: 74313.38, buyVolume: 34, sellVolume: 13 },
    '1513': { buy: 738.24, sell: 725.12, buyVolume: 127138, sellVolume: 88515 }
  }
};

const getLatest = jest.fn().mockResolvedValue({ fetchedAt: fetchedAt.latest, items: LATEST_ITEMS });

const getAverages = jest.fn().mockImplementation(async (step) => {
  if (step === '5m') return FIVE_MIN;
  if (step === '1h') return ONE_HOUR;
  throw new Error(`Unknown averages step: ${step}`);
});

const IN_USE_INTERVAL_MS = { latest: 60 * 1000, '5m': 5 * 60 * 1000, '1h': 5 * 60 * 1000 };

function isStale(kind, at) {
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return true;
  return Date.now() - ms >= IN_USE_INTERVAL_MS[kind];
}

module.exports = {
  getLatest,
  getAverages,
  isStale,
  IN_USE_INTERVAL_MS,
  REFRESH_INTERVAL_MS: 15 * 60 * 1000,
  LATEST_ITEMS,
  FIVE_MIN,
  ONE_HOUR
};
