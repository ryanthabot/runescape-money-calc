const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');

describe('GET /api/prices', () => {
  it('returns batched prices preferring /latest with dump fallback', async () => {
    const res = await request(app).get('/api/prices').query({ ids: '4151,995' });
    expect(res.status).toBe(200);

    const whip = res.body.prices['4151'];
    expect(whip).toBeDefined();
    expect(whip.price).toBe(1600000); // live latest
    expect(whip.source).toBe('latest');
    expect(whip.name).toBe('Abyssal whip');
    expect(whip.highalch).toBe(72000);
    expect(whip.lowalch).toBe(48000);
    expect(whip.limit).toBe(4);
    expect(whip.volume).toBe(1234);

    const coins = res.body.prices['995'];
    expect(coins).toBeDefined();
    expect(coins.price).toBe(1); // dump fallback
    expect(coins.source).toBe('dump');
  });

  it('supports a single id', async () => {
    const res = await request(app).get('/api/prices').query({ ids: '4151' });
    expect(res.status).toBe(200);
    expect(res.body.prices['4151'].price).toBe(1600000);
  });

  it('omits unknown item ids', async () => {
    const res = await request(app).get('/api/prices').query({ ids: '4151,987654' });
    expect(res.status).toBe(200);
    expect(res.body.prices['987654']).toBeUndefined();
    expect(res.body.prices['4151']).toBeDefined();
  });

  it('returns 400 when ids is missing', async () => {
    const res = await request(app).get('/api/prices');
    expect(res.status).toBe(400);
  });

  it('returns 400 when ids is empty', async () => {
    const res = await request(app).get('/api/prices').query({ ids: '  ' });
    expect(res.status).toBe(400);
  });

  it('returns 400 for more than 100 ids', async () => {
    const ids = Array.from({ length: 101 }, (_, i) => 1000 + i).join(',');
    const res = await request(app).get('/api/prices').query({ ids });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/maximum is 100/i);
  });

  it('returns 400 for non-numeric ids', async () => {
    const res = await request(app).get('/api/prices').query({ ids: '4151,abc' });
    expect(res.status).toBe(400);
  });
});
