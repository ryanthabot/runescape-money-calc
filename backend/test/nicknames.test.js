const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');

const postNickname = (body) => request(app).post('/api/nicknames').send(body);

describe('POST /api/nicknames', () => {
  it('creates a nickname for a known item (201)', async () => {
    const res = await postNickname({ api_item_id: 4151, nickname: 'abbys' });
    expect(res.status).toBe(201);
    expect(res.body.message).toBe('Nickname saved successfully');
    expect(res.body.item.api_item_id).toBe('4151');
    expect(res.body.item.nickname).toBe('abbys');
    expect(res.body.item.id).toBeDefined();
    expect(res.body.item.created_at).toBeDefined();
  });

  it('accepts a numeric-string api_item_id and trims the nickname', async () => {
    const res = await postNickname({ api_item_id: '453', nickname: '  coalrocks  ' });
    expect(res.status).toBe(201);
    expect(res.body.item.api_item_id).toBe('453');
    expect(res.body.item.nickname).toBe('coalrocks');
  });

  it('rejects a missing api_item_id with 422', async () => {
    const res = await postNickname({ nickname: 'no-item' });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(/api_item_id/);
  });

  it('rejects a malformed api_item_id with 422', async () => {
    for (const api_item_id of ['abc', 0, -1, 1.5]) {
      const res = await postNickname({ api_item_id, nickname: `bad-${String(api_item_id)}` });
      expect(res.status).toBe(422);
      expect(res.body.error.message).toMatch(/api_item_id/);
    }
  });

  it('rejects a missing or blank nickname with 422', async () => {
    expect((await postNickname({ api_item_id: 4151 })).status).toBe(422);
    const blank = await postNickname({ api_item_id: 4151, nickname: '   ' });
    expect(blank.status).toBe(422);
    expect(blank.body.error.message).toMatch(/nickname/);
  });

  it('rejects an unknown api_item_id with 404', async () => {
    const res = await postNickname({ api_item_id: 999999, nickname: 'ghost-item' });
    expect(res.status).toBe(404);
    expect(res.body.error.status).toBe(404);
  });

  it('rejects a duplicate nickname with 422 naming the conflict', async () => {
    await postNickname({ api_item_id: 4151, nickname: 'dupe' });
    const res = await postNickname({ api_item_id: 453, nickname: 'dupe' });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(/dupe/);
  });

  it('rejects a duplicate nickname that differs only by case', async () => {
    await postNickname({ api_item_id: 4151, nickname: 'CaseOnly' });
    const res = await postNickname({ api_item_id: 453, nickname: 'caseonly' });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(/caseonly/i);
  });
});

describe('GET /api/nicknames', () => {
  it('lists the player nickname rows', async () => {
    const res = await request(app).get('/api/nicknames');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(res.body.items.length);
    expect(res.body.count).toBeGreaterThan(0);
    expect(res.body.items[0]).toEqual(
      expect.objectContaining({
        id: expect.any(Number),
        api_item_id: expect.any(String),
        nickname: expect.any(String),
        created_at: expect.any(String)
      })
    );
  });
});

describe('DELETE /api/nicknames/:nicknameId', () => {
  it('deletes a nickname and removes it from the list', async () => {
    const created = await postNickname({ api_item_id: 4151, nickname: 'deleteme' });
    expect(created.status).toBe(201);
    const id = created.body.item.id;

    const res = await request(app).delete(`/api/nicknames/${id}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(id);

    const list = await request(app).get('/api/nicknames');
    expect(list.body.items.map((item) => item.id)).not.toContain(id);
  });

  it('returns 404 for an unknown id', async () => {
    const res = await request(app).delete('/api/nicknames/999999');
    expect(res.status).toBe(404);
    expect(res.body.error.status).toBe(404);
  });

  it('rejects a non-numeric id with 422', async () => {
    const res = await request(app).delete('/api/nicknames/abc');
    expect(res.status).toBe(422);
  });
});
