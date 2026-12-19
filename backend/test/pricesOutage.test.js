// Route-level regression for the cold-catalogue outage: the FIRST request
// rethrows the upstream error (classified 502 by err.request), and every
// request inside CATALOG_FAILURE_TTL (5 min) hits the negative-cache throw in
// services/weirdgloop.js. That error carries status 502, so the shared
// classifier answers upstream-unavailable — before the fix it was a plain
// Error and the outage's second request onward answered 500
// 'Internal server error', hiding both the failure class and its message.
//
// axios and the wiki client are mocked; the real weirdgloop service runs so
// the negative cache and the app's error classifier are both exercised.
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

describe('GET /api/prices during an upstream outage with a cold catalogue', () => {
  it('answers 502 on the first request and again inside the failure TTL', async () => {
    // A connection-level failure like ECONNREFUSED: axios sets err.request
    // and no response, which the classifier maps to 502.
    axiosMock.get.mockRejectedValue(
      Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), { request: {} })
    );
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const first = await request(app).get('/api/prices').query({ ids: '4151' });
      expect(first.status).toBe(502);
      expect(first.body.error.message).toMatch(/upstream service unavailable/i);

      const second = await request(app).get('/api/prices').query({ ids: '4151' });
      expect(second.status).toBe(502);
      expect(second.body.error.message).toMatch(/item data unavailable/i);
    } finally {
      errorSpy.mockRestore();
    }
  });
});
