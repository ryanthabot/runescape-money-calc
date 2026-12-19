// Tests for the shared politeness core (services/upstreamPolite.js): the
// identifying User-Agent is defined once and every client imports it, and
// politeGet honours 200 / 429 + Retry-After / the retry limit while routing
// every request through the shared upstream limiter. No live network: axios
// and the limiter are stubbed.
jest.mock('axios', () => {
  const get = jest.fn();
  return { __esModule: true, default: { get }, get };
});
jest.mock('../src/services/upstreamLimiter', () => ({
  reserve: jest.fn().mockResolvedValue(undefined),
  slowDown: jest.fn(),
  penalizeUntil: jest.fn()
}));

const fs = require('fs');
const path = require('path');

describe('upstreamPolite (shared politeness core)', () => {
  let service;
  let axiosMock;
  let limiter;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.isolateModules(() => {
      axiosMock = require('axios').default;
      limiter = require('../src/services/upstreamLimiter');
      service = require('../src/services/upstreamPolite');
    });
  });

  test('USER_AGENT names the product and is the single shared copy imported by all clients', () => {
    expect(service.USER_AGENT).toMatch(/^RS3-MoneyCalc\/2\.0 /);
    const dir = path.join(__dirname, '..', 'src', 'services');
    for (const file of ['weirdgloop.js', 'livePrices.js', 'wiki.js', 'wikiBucket.js']) {
      const src = fs.readFileSync(path.join(dir, file), 'utf8');
      expect(src).toMatch(/require\(['"]\.\/upstreamPolite['"]\)/);
      expect(src).not.toMatch(/RS3-MoneyCalc\/2\.0 \(/);
    }
  });

  test('politeGet returns the response on a 200 and routes through the shared limiter', async () => {
    axiosMock.get.mockResolvedValue({ status: 200, data: 'ok' });
    const res = await service.politeGet('http://example.test/x', { params: { a: 1 } });
    expect(res.data).toBe('ok');
    expect(axiosMock.get).toHaveBeenCalledWith(
      'http://example.test/x',
      expect.objectContaining({
        headers: expect.objectContaining({ 'User-Agent': service.USER_AGENT }),
        timeout: 15000
      })
    );
    expect(limiter.reserve).toHaveBeenCalled();
  });

  test('politeGet retries a 429 honouring Retry-After and then succeeds', async () => {
    axiosMock.get
      .mockRejectedValueOnce(Object.assign(new Error('429'), {
        response: { status: 429, headers: { 'retry-after': '0.01' } }
      }))
      .mockResolvedValueOnce({ data: 'ok' });
    const res = await service.politeGet('http://example.test/x');
    expect(res.data).toBe('ok');
    expect(axiosMock.get).toHaveBeenCalledTimes(2);
    expect(limiter.slowDown).toHaveBeenCalledWith(10);
  });

  test('politeGet gives up after its retry limit', async () => {
    axiosMock.get.mockRejectedValue(
      Object.assign(new Error('429'), { response: { status: 429, headers: {} } })
    );
    await expect(service.politeGet('http://example.test/x')).rejects.toThrow('429');
    expect(axiosMock.get).toHaveBeenCalledTimes(5);
  });
});