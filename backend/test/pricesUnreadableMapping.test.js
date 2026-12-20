// Route-level regression: a cold first request whose mapping endpoint answers
// 200 with an unreadable body must classify 502 (upstream-unavailable), not 500
// 'Internal server error'. The guard in services/weirdgloop.js carries status 502.
jest.mock('axios', () => {
  const get = jest.fn();
  const client = { get };
  return { __esModule: true, default: { get, create: () => client }, get, create: () => client };
});
jest.mock('../src/services/wiki', () => ({ fetchRawPage: jest.fn() }));

const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const request = require('supertest');
const app = require('../src/index');
const axiosMock = require('axios').default;

describe('GET /api/prices with an unreadable item-mapping body (cold)', () => {
  it('answers 502 on the first request', async () => {
    axiosMock.get.mockImplementation(async (url) => {
      if (url === 'https://prices.runescape.wiki/api/v2/rs/mapping') {
        return { data: '<html>502 Service Unavailable</html>' };
      }
      throw new Error(`unexpected URL ${url}`);
    });
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await request(app).get('/api/prices').query({ ids: '4151' });
      expect(res.status).toBe(502);
      expect(res.body.error.message).toMatch(/item-mapping response shape/i);
    } finally {
      errorSpy.mockRestore();
    }
  });
});