const { useThrowawayDataDir } = require('./setup');

// Throwaway database before the app is required (see setup.js).
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The calculators price their figures on the live feed (issue #1514): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloopMock = require('./weirdgloopMock');
const { taxOnSale } = require('../src/services/geTax');

// The Invention machine calculators withhold the Grand Exchange sale tax on
// their output. The rule must live in services/geTax.js alone, so for a spread
// of prices the machine's tax equals taxOnSale exactly.
const PRICES = [1, 49, 50, 51, 4999, 123456, 25000000];

const PLANK = {
  id: 910001,
  name: 'Plank',
  examine: 'A plank.',
  members: false,
  icon: null,
  highalch: 0,
  lowalch: 0,
  limit: null,
  value: 1,
  price: 1,
  volume: 1
};

describe('machine calculator tax agrees with geTax', () => {
  it('matches taxOnSale across a spread of prices', async () => {
    for (const price of PRICES) {
      // Plank is the plank-maker's first conversion output; only its price
      // matters here, so it is added to the shared catalogue for one request.
      weirdgloopMock.getItemMapping.mockResolvedValueOnce([
        ...weirdgloopMock.FIXTURE_ITEMS,
        { ...PLANK, price }
      ]);

      const res = await request(app).get('/api/calculators/machines/plank-maker').expect(200);
      const conversion = res.body.conversions.find((c) => c.output && c.output.name === 'Plank');
      expect(conversion).toBeDefined();
      expect(conversion.costs.tax).toBe(
        taxOnSale({ unitPrice: price, quantity: 1, name: 'Plank' }).perItem
      );
    }
  });
});
