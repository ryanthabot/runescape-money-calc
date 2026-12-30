const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const { loadCommunityNicknames, normalizeNickname, COMMUNITY_FILE } = require('../src/services/itemNicknames');
const { isWikiPageUrl } = require('../../shared/wikiUrl');

async function postNickname(body) {
  return request(app).post('/api/item_nicknames').send(body);
}

describe('POST /api/item_nicknames', () => {
  it('stores a nickname (201) with the item id as text', async () => {
    const res = await postNickname({ api_item_id: 4151, nickname: 'abyssal' });
    expect(res.status).toBe(201);
    expect(res.body.message).toBe('Nickname saved');
    expect(res.body.nickname).toEqual(
      expect.objectContaining({ api_item_id: '4151', nickname: 'abyssal' })
    );
    expect(res.body.nickname.id).toBeDefined();
    expect(res.body.nickname.created_at).toBeDefined();
  });

  it('answers a repeated pair idempotently with the stored row (200)', async () => {
    const first = await postNickname({ api_item_id: 4151, nickname: 'whippy' });
    expect(first.status).toBe(201);

    const repeat = await postNickname({ api_item_id: 4151, nickname: 'whippy' });
    expect(repeat.status).toBe(200);
    expect(repeat.body.message).toBe('Nickname already saved');
    expect(repeat.body.nickname.id).toBe(first.body.nickname.id);
  });

  it('treats a repeated pair as duplicate case-insensitively', async () => {
    await postNickname({ api_item_id: 1513, nickname: 'logs' });
    const repeat = await postNickname({ api_item_id: 1513, nickname: '  LOGS  ' });
    expect(repeat.status).toBe(200);
    expect(repeat.body.nickname.id).toBeDefined();
  });

  it('lets the same nickname point at a different item (both resolve in search)', async () => {
    const other = await postNickname({ api_item_id: 453, nickname: 'whippy' });
    expect(other.status).toBe(201);
    expect(other.body.nickname.api_item_id).toBe('453');
  });

  it('rejects an unknown item id with 404', async () => {
    const res = await postNickname({ api_item_id: 999999999, nickname: 'nothing' });
    expect(res.status).toBe(404);
    expect(res.body.error.message).toBe('Item not found');
  });

  it('rejects invalid input with 422', async () => {
    const cases = [
      { api_item_id: 'abc', nickname: 'x' }, // non-numeric id
      { api_item_id: 0, nickname: 'x' }, // ids start at 1
      { api_item_id: 1.5, nickname: 'x' }, // float
      { api_item_id: 4151, nickname: '' }, // empty nickname
      { api_item_id: 4151, nickname: '   ' }, // blank nickname
      { api_item_id: 4151, nickname: 42 }, // non-string nickname
      { api_item_id: 4151, nickname: 'x'.repeat(201) } // over 200 chars
    ];
    for (const body of cases) {
      const res = await postNickname(body);
      expect(res.status).toBe(422);
      expect(res.body.error.message).toEqual(expect.any(String));
    }
  });

  it('rejects a missing api_item_id with 422', async () => {
    const res = await postNickname({ nickname: 'orphan' });
    expect(res.status).toBe(422);
  });
});

describe('PUT /api/item_nicknames/:id', () => {
  async function rename(id, body) {
    return request(app).put(`/api/item_nicknames/${id}`).send(body);
  }

  it('renames a nickname and keeps the row id and its item', async () => {
    const created = await postNickname({ api_item_id: 4151, nickname: 'whippy' });
    const id = created.body.nickname.id;

    const res = await rename(id, { nickname: 'flail' });
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Nickname renamed');
    expect(res.body.nickname).toEqual(
      expect.objectContaining({ id, api_item_id: '4151', nickname: 'flail' })
    );

    const list = await request(app).get('/api/item_nicknames');
    const rows = list.body.nicknames.filter((row) => row.id === id);
    expect(rows).toHaveLength(1);
    expect(rows[0].nickname).toBe('flail');
  });

  it('trims the new name like POST does', async () => {
    const created = await postNickname({ api_item_id: 1513, nickname: 'logs' });
    const res = await rename(created.body.nickname.id, { nickname: '  magic logs  ' });
    expect(res.status).toBe(200);
    expect(res.body.nickname.nickname).toBe('magic logs');
  });

  it('answers a rename onto the row’s own name (any spelling) with the row', async () => {
    const created = await postNickname({ api_item_id: 453, nickname: 'yew' });
    const id = created.body.nickname.id;

    const same = await rename(id, { nickname: 'yew' });
    expect(same.status).toBe(200);
    expect(same.body.nickname.id).toBe(id);

    const respelt = await rename(id, { nickname: '  YEW  ' });
    expect(respelt.status).toBe(200);
    expect(respelt.body.nickname.id).toBe(id);
  });

  it('rejects a rename onto another row’s name for the same item with 422', async () => {
    const first = await postNickname({ api_item_id: 4151, nickname: 'whippy' });
    const second = await postNickname({ api_item_id: 4151, nickname: 'tenty' });

    const res = await rename(second.body.nickname.id, { nickname: 'WHIPPY' });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toBe('Nickname already saved for this item');

    // The refused row keeps its own name.
    const list = await request(app).get('/api/item_nicknames');
    expect(list.body.nicknames.find((row) => row.id === second.body.nickname.id).nickname).toBe(
      'tenty'
    );
    expect(list.body.nicknames.find((row) => row.id === first.body.nickname.id).nickname).toBe(
      'whippy'
    );
  });

  it('still allows the same name on a different item', async () => {
    const whip = await postNickname({ api_item_id: 4151, nickname: 'whippy' });
    const logs = await postNickname({ api_item_id: 1513, nickname: 'logs' });
    const res = await rename(logs.body.nickname.id, { nickname: 'whippy' });
    expect(res.status).toBe(200);
    expect(res.body.nickname.nickname).toBe('whippy');
    expect(res.body.nickname.api_item_id).toBe('1513');
    expect(res.body.nickname.id).not.toBe(whip.body.nickname.id);
  });

  it('rejects a bad name with 422', async () => {
    const created = await postNickname({ api_item_id: 4151, nickname: 'whippy' });
    const id = created.body.nickname.id;
    const cases = ['', '   ', 42, null, 'x'.repeat(201)];
    for (const nickname of cases) {
      const res = await rename(id, { nickname });
      expect(res.status).toBe(422);
      expect(res.body.error.message).toEqual(expect.any(String));
    }
    // A body with no nickname field at all is a bad name too.
    const missing = await rename(id, {});
    expect(missing.status).toBe(422);
  });

  it('answers 404 for an unknown or malformed id', async () => {
    const missing = await rename(99999, { nickname: 'nothing' });
    expect(missing.status).toBe(404);
    expect(missing.body.error.message).toBe('Nickname not found');

    const malformed = await rename('abc', { nickname: 'nothing' });
    expect(malformed.status).toBe(404);
  });

  it('the renamed name is the one search matches from', async () => {
    const created = await postNickname({ api_item_id: 4151, nickname: 'whippy' });
    const id = created.body.nickname.id;
    const renamed = await rename(id, { nickname: 'tenth whip' });
    expect(renamed.status).toBe(200);

    const found = await request(app).get('/api/search').query({ query: 'tenth whip' });
    expect(found.status).toBe(200);
    const match = found.body.items.find((item) => item.id === 4151);
    expect(match).toBeDefined();
    expect(match.matched_by).toBe('nickname');

    const oldName = await request(app).get('/api/search').query({ query: 'whippy' });
    expect(oldName.body.items.find((item) => item.id === 4151)).toBeUndefined();
  });
});

describe('GET /api/item_nicknames and DELETE /api/item_nicknames/:id', () => {
  it('lists every stored nickname (local read)', async () => {
    const res = await request(app).get('/api/item_nicknames');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(res.body.nicknames.length);
    for (const row of res.body.nicknames) {
      expect(row).toEqual(
        expect.objectContaining({
          id: expect.any(Number),
          api_item_id: expect.any(String),
          nickname: expect.any(String)
        })
      );
    }
  });

  it('deletes a nickname and answers 404 for a missing one', async () => {
    const created = await postNickname({ api_item_id: 1513, nickname: 'temporary' });
    const id = created.body.nickname.id;

    const deleted = await request(app).delete(`/api/item_nicknames/${id}`);
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({ message: 'Nickname deleted', id });

    const gone = await request(app).get('/api/item_nicknames');
    expect(gone.body.nicknames.find((row) => row.id === id)).toBeUndefined();

    const repeat = await request(app).delete(`/api/item_nicknames/${id}`);
    expect(repeat.status).toBe(404);
    expect(repeat.body.error.message).toBe('Nickname not found');
  });
});

describe('the shipped community nickname file', () => {
  const entries = loadCommunityNicknames();

  it('is a non-empty array of attributed entries', () => {
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(Number.isInteger(entry.id)).toBe(true);
      expect(typeof entry.name).toBe('string');
      expect(Array.isArray(entry.nicknames)).toBe(true);
      expect(entry.nicknames.length).toBeGreaterThan(0);
      expect(isWikiPageUrl(entry.wiki_url)).toBe(true);
    }
  });

  it('ships canonical nicknames that are unique across the whole file', () => {
    const seen = new Set();
    for (const entry of entries) {
      for (const nickname of entry.nicknames) {
        const normalized = normalizeNickname(nickname);
        expect(nickname).toBe(normalized); // stored canonical, lowercase
        expect(seen.has(normalized)).toBe(false);
        seen.add(normalized);
      }
    }
  });

  it('includes the three nicknames the vision names', () => {
    const all = entries.flatMap((entry) => entry.nicknames);
    expect(all).toEqual(expect.arrayContaining(['sgs', 'fsoa', 'ezk']));
  });

  it('loads from the repository data folder', () => {
    expect(COMMUNITY_FILE).toMatch(/item-nicknames\.json$/);
  });
});
