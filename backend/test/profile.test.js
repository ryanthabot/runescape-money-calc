const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

jest.mock('../src/services/hiscores', () => ({
  fetchProfile: jest.fn(async (name) => ({
    name,
    fetchedAt: '2024-01-01T00:00:00.000Z',
    totalLevel: 10,
    totalXp: 1000,
    skills: [
      { skill: 'Overall', rank: 1, level: 10, xp: 1000 },
      { skill: 'Attack', rank: 2, level: 5, xp: 500 }
    ]
  })),
  parseCsv: jest.fn(),
  SKILLS: [],
  clearCache: jest.fn(),
  BASE_URL: 'https://services.runescape.com/m=hiscore'
}));

const request = require('supertest');
const app = require('../src/index');

describe('profile import and read', () => {
  it('POST /api/profile imports and stores, then GET serves stored', async () => {
    const post = await request(app).post('/api/profile').send({ name: 'Test Char' });
    expect(post.status).toBe(201);
    expect(post.body.profile.name).toBe('Test Char');
    expect(post.body.profile.skills).toHaveLength(2);

    const getOne = await request(app).get('/api/profile/Test%20Char');
    expect(getOne.status).toBe(200);
    expect(getOne.body.profile.name).toBe('Test Char');

    const list = await request(app).get('/api/profile');
    expect(list.status).toBe(200);
    expect(list.body.count).toBe(1);
  });

  it('GET /api/profile/:name returns 404 when not stored', async () => {
    const res = await request(app).get('/api/profile/Nope');
    expect(res.status).toBe(404);
  });

  it('POST /api/profile validates name', async () => {
    const res = await request(app).post('/api/profile').send({ name: '' });
    expect(res.status).toBe(422);
  });
});