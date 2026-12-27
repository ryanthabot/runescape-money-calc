const { useThrowawayDataDir } = require('./setup');
const dataDir = useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const path = require('path');
const fs = require('fs');
const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const livePrices = require('../src/services/livePrices');
const { getDbPath } = require('../src/models/database');

// GET /api/storage answers the folder the player's database lives in, for the
// Settings page's backup note: the one field, read from the path the process
// already resolved, with no upstream call and nothing written.
describe('GET /api/storage', () => {
  let liveSpies;

  beforeEach(() => {
    jest.clearAllMocks();
    // The live client is the real one in this suite; its read is watched, so
    // a route that reached an upstream would be seen here and not only by
    // the offline guard.
    liveSpies = [jest.spyOn(livePrices, 'getLatest'), jest.spyOn(livePrices, 'getAverages')];
  });

  afterEach(() => {
    liveSpies.forEach((spy) => spy.mockRestore());
  });

  it('answers the data folder, and nothing else', async () => {
    const res = await request(app).get('/api/storage');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data_dir: path.resolve(dataDir) });
  });

  it('is the folder the database file is in, as an absolute path', async () => {
    const res = await request(app).get('/api/storage');
    expect(res.body.data_dir).toBe(path.dirname(getDbPath()));
    expect(path.isAbsolute(res.body.data_dir)).toBe(true);
    expect(path.basename(getDbPath())).toBe('runescape_calc.db');
    expect(fs.existsSync(path.join(res.body.data_dir, 'runescape_calc.db'))).toBe(true);
  });

  it('is a read: it makes no upstream call and the folder holds what it held', async () => {
    const before = fs.readdirSync(path.resolve(dataDir)).sort();
    const res = await request(app).get('/api/storage');
    expect(res.status).toBe(200);
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
    expect(weirdgloop.getLatestPrices).not.toHaveBeenCalled();
    for (const spy of liveSpies) expect(spy).not.toHaveBeenCalled();
    // SQLite's own side files (-wal, -shm) may come and go with a connection;
    // the listing the route could have changed is the folder's own entries.
    expect(fs.readdirSync(path.resolve(dataDir)).sort()).toEqual(before);
  });

  it('answers the same folder on a second read, and takes no other method', async () => {
    const first = await request(app).get('/api/storage');
    const second = await request(app).get('/api/storage');
    expect(second.body).toEqual(first.body);

    // The route answers reads only: nothing here changes where data lives.
    const post = await request(app).post('/api/storage').send({});
    expect(post.status).toBe(404);
  });
});
