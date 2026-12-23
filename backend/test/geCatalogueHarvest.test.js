const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/geCatalogue', () => ({ fetchWholeCatalogue: jest.fn() }));
// The tables routes join the item catalogue per request; the mock keeps the
// offline guard silent (no suite reaches the network).
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const geCatalogue = require('../src/services/geCatalogue');
const geCatalogueHarvest = require('../src/services/geCatalogueHarvest');
const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');

// The client's rows: category_id/item_id/name/members exactly as the walk
// yields them (members still a boolean — the store writes 1/0).
const SWEEP_ROWS = [
  { category_id: 1, item_id: 4798, name: 'Adamant brutal', members: true },
  { category_id: 1, item_id: 810, name: 'Adamant dart', members: false },
  { category_id: 41, item_id: 53176, name: 'White stone fragment', members: true }
];

function primeSweep(rows = SWEEP_ROWS, requests = 7, skipped = 0) {
  geCatalogue.fetchWholeCatalogue.mockResolvedValue({ rows, requests, skipped });
}

function clearStore() {
  const db = getDatabase();
  db.exec('DELETE FROM ge_category_items; DELETE FROM item_exchange_status; DELETE FROM harvest_meta;');
}

function storedStatuses() {
  return getDatabase()
    .prepare('SELECT item_id, status, reason, sweep_at FROM item_exchange_status ORDER BY item_id')
    .all();
}

beforeEach(() => {
  clearStore();
  geCatalogue.fetchWholeCatalogue.mockReset();
});

describe('GE catalogue harvest lifecycle', () => {
  it('starts idle with no counters', async () => {
    const res = await request(app).get('/api/market/tables/harvest-status');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'idle', failed_at: null, last_success: null });
  });

  it("reports a stored 'running' with no live run as 'error' (crash restart)", () => {
    const db = getDatabase();
    db.prepare("INSERT OR REPLACE INTO harvest_meta (key, value) VALUES ('ge_catalogue_status', 'running')").run();
    expect(geCatalogueHarvest.getGeCatalogueHarvestStatus().status).toBe('error');
  });

  it('does not start a harvest when a tables route is read', async () => {
    await request(app).get('/api/market/tables');
    await request(app).get('/api/market/tables/1');
    await request(app).get('/api/market/tables/harvest-status');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(geCatalogue.fetchWholeCatalogue).not.toHaveBeenCalled();
  });

  it('accepts a start, returns 409 while one is running, then completes', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    geCatalogue.fetchWholeCatalogue.mockImplementation(() => gate);

    const first = await request(app).post('/api/market/tables/harvest');
    expect(first.status).toBe(202);
    expect(first.body).toEqual({ status: 'running' });

    const second = await request(app).post('/api/market/tables/harvest');
    expect(second.status).toBe(409);
    expect(second.body.error.status).toBe(409);

    const mid = await request(app).get('/api/market/tables/harvest-status');
    expect(mid.body.status).toBe('running');

    release({ rows: [], requests: 0, skipped: 0 });
    let body;
    for (let i = 0; i < 100; i++) {
      body = (await request(app).get('/api/market/tables/harvest-status')).body;
      if (body.status === 'done') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(body.status).toBe('done');

    // The walk reported its own progress through the harvest's callback.
    expect(geCatalogue.fetchWholeCatalogue).toHaveBeenCalledWith(expect.any(Function));
  });
});

describe('GE catalogue harvest store rules', () => {
  it('stores one row per (category, item) membership with 1/0 members flags', async () => {
    primeSweep();
    await geCatalogueHarvest.runGeCatalogueHarvest();

    const db = getDatabase();
    const rows = db
      .prepare('SELECT * FROM ge_category_items ORDER BY category_id, item_id')
      .all();
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ category_id: 1, item_id: 810, name: 'Adamant dart', members: 0 });
    expect(rows[1]).toMatchObject({ category_id: 1, item_id: 4798, name: 'Adamant brutal', members: 1 });
    expect(rows[2]).toMatchObject({ category_id: 41, item_id: 53176, name: 'White stone fragment', members: 1 });

    expect(geCatalogueHarvest.getGeCatalogueHarvestStatus()).toMatchObject({
      status: 'done',
      last_success: { items: 3, skipped: 0, requests: 7 }
    });
    expect(typeof geCatalogueHarvest.getGeCatalogueHarvestStatus().last_success.harvested_at).toBe('string');
  });

  // The walking note on the market home says the category tables appear when
  // the walk finishes: the store is written in one transaction after the walk,
  // never category by category while it runs (#1027).
  it('lands the whole sweep only when the walk finishes: nothing is written while it runs', async () => {
    let release;
    geCatalogue.fetchWholeCatalogue.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ rows: SWEEP_ROWS, requests: 7, skipped: 0 });
        })
    );
    const run = geCatalogueHarvest.runGeCatalogueHarvest();
    // Let the harvest reach the walk's await.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM ge_category_items').get().n).toBe(0);

    release();
    await run;
    expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM ge_category_items').get().n).toBe(
      SWEEP_ROWS.length
    );
  });

  it('re-running upserts instead of duplicating and keeps row ids stable', async () => {
    primeSweep();
    await geCatalogueHarvest.runGeCatalogueHarvest();
    const db = getDatabase();
    const snapshot = () =>
      db.prepare('SELECT id, category_id, item_id, name, members FROM ge_category_items ORDER BY id').all();
    const before = snapshot();

    await geCatalogueHarvest.runGeCatalogueHarvest();

    expect(snapshot()).toEqual(before);
  });

  it('sweeps rows absent from a later successful harvest', async () => {
    primeSweep();
    await geCatalogueHarvest.runGeCatalogueHarvest();

    primeSweep([SWEEP_ROWS[1]]);
    await geCatalogueHarvest.runGeCatalogueHarvest();

    const db = getDatabase();
    expect(db.prepare('SELECT COUNT(*) AS n FROM ge_category_items').get().n).toBe(1);
    expect(db.prepare('SELECT item_id FROM ge_category_items').get().item_id).toBe(810);
  });

  it('leaves the store untouched and records an error when the walk fails', async () => {
    primeSweep();
    await geCatalogueHarvest.runGeCatalogueHarvest();
    const before = getDatabase().prepare('SELECT COUNT(*) AS n FROM ge_category_items').get().n;

    geCatalogue.fetchWholeCatalogue.mockRejectedValue(new Error('walk down'));
    // The run promise always resolves: the failure is recorded, not thrown.
    await expect(geCatalogueHarvest.runGeCatalogueHarvest()).resolves.toBeUndefined();

    expect(geCatalogueHarvest.getGeCatalogueHarvestStatus().status).toBe('error');
    expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM ge_category_items').get().n).toBe(before);

    // Recover: a later successful run flips the status back to done.
    primeSweep();
    await geCatalogueHarvest.runGeCatalogueHarvest();
    expect(geCatalogueHarvest.getGeCatalogueHarvestStatus().status).toBe('done');
  });

  it('never clears the store when the walk resolves after the sweep was rejected mid-write', async () => {
    // The malformed-but-200 contract: the walk rejects INSTEAD of resolving
    // with fewer rows, so a partial or unreadable upstream never sweeps.
    primeSweep();
    await geCatalogueHarvest.runGeCatalogueHarvest();

    geCatalogue.fetchWholeCatalogue.mockRejectedValue(
      Object.assign(new Error('Malformed catalogue items page (category 1, alpha a, page 3)'), {
        name: 'UnreadableCatalogueResponse'
      })
    );
    await geCatalogueHarvest.runGeCatalogueHarvest();

    const db = getDatabase();
    expect(geCatalogueHarvest.getGeCatalogueHarvestStatus().status).toBe('error');
    expect(db.prepare('SELECT COUNT(*) AS n FROM ge_category_items').get().n).toBe(SWEEP_ROWS.length);
  });

  it('leaves the store untouched when category.json omitted a documented letter', async () => {
    // The walk rejects an incomplete letter inventory instead of resolving
    // under-filled, so the harvest records the error and keeps the last
    // complete sweep rather than replacing it with a subset.
    primeSweep();
    await geCatalogueHarvest.runGeCatalogueHarvest();

    geCatalogue.fetchWholeCatalogue.mockRejectedValue(
      Object.assign(
        new Error('Malformed catalogue category page (category 48): alpha is missing letters: m'),
        { name: 'UnreadableCatalogueResponse' }
      )
    );
    await geCatalogueHarvest.runGeCatalogueHarvest();

    const db = getDatabase();
    expect(geCatalogueHarvest.getGeCatalogueHarvestStatus().status).toBe('error');
    expect(db.prepare('SELECT COUNT(*) AS n FROM ge_category_items').get().n).toBe(SWEEP_ROWS.length);
  });
});

describe('GE catalogue removal labelling (exchange_status)', () => {
  // The mocked catalogue (weirdgloopMock.FIXTURE_ITEMS) holds 4151, 1342,
  // 995, ... — a sweep containing only 4151 makes it 'active' and the rest
  // 'removed'.
  const WHIP_PRESENT = [{ category_id: 1, item_id: 4151, name: 'Abyssal whip', members: true }];

  it("labels catalogue items the fresh membership lacks 'removed' and keeps present ones 'active' at the sweep's age", async () => {
    primeSweep(WHIP_PRESENT);
    await geCatalogueHarvest.runGeCatalogueHarvest();

    const lastHarvest = geCatalogueHarvest.getGeCatalogueHarvestStatus().last_success.harvested_at;
    const rows = storedStatuses();
    // One row per catalogue item: 4151 present, every other fixture item absent.
    expect(rows.filter((row) => row.status === 'active').map((row) => row.item_id)).toEqual([4151]);
    const removed = rows.filter((row) => row.status === 'removed');
    expect(removed.map((row) => row.item_id)).toContain(1342);
    expect(removed.map((row) => row.item_id)).toContain(995);
    for (const row of removed) {
      expect(row.reason).toBe(`absent from Jagex's catalogue walk of ${lastHarvest}`);
    }
    // Every row's age is the sweep itself — the same stamp the status
    // endpoint reports under last_success.
    for (const row of rows) expect(row.sweep_at).toBe(lastHarvest);
  });

  it('a failed walk writes nothing: old statuses keep their original sweep age', async () => {
    primeSweep(WHIP_PRESENT);
    await geCatalogueHarvest.runGeCatalogueHarvest();
    const before = storedStatuses();
    expect(before.length).toBeGreaterThan(0);

    geCatalogue.fetchWholeCatalogue.mockRejectedValue(new Error('walk down'));
    await geCatalogueHarvest.runGeCatalogueHarvest();

    expect(geCatalogueHarvest.getGeCatalogueHarvestStatus().status).toBe('error');
    expect(storedStatuses()).toEqual(before);
  });

  it('a good walk with a failing catalogue read stores the membership but skips the labelling', async () => {
    primeSweep(WHIP_PRESENT);
    await geCatalogueHarvest.runGeCatalogueHarvest();
    const statusesBefore = storedStatuses();

    weirdgloop.getItemMapping.mockRejectedValueOnce(new Error('catalogue down'));
    primeSweep([{ category_id: 1, item_id: 810, name: 'Adamant dart', members: false }]);
    await geCatalogueHarvest.runGeCatalogueHarvest();

    // The walk's data is good regardless: the membership store moved and
    // the harvest reads done — but the labelling was skipped, so the
    // status table keeps its previous ages untouched.
    expect(geCatalogueHarvest.getGeCatalogueHarvestStatus().status).toBe('done');
    expect(
      getDatabase().prepare('SELECT item_id FROM ge_category_items').all()
    ).toEqual([{ item_id: 810 }]);
    expect(storedStatuses()).toEqual(statusesBefore);
  });

  it('an item returning to the walk flips removed back to active at the new sweep age', async () => {
    primeSweep([{ category_id: 1, item_id: 810, name: 'Adamant dart', members: false }]);
    await geCatalogueHarvest.runGeCatalogueHarvest();
    expect(storedStatuses().find((row) => row.item_id === 4151).status).toBe('removed');

    primeSweep(WHIP_PRESENT);
    await geCatalogueHarvest.runGeCatalogueHarvest();
    const whip = storedStatuses().find((row) => row.item_id === 4151);
    expect(whip.status).toBe('active');
    expect(whip.reason).toBeNull();
    expect(whip.sweep_at).toBe(geCatalogueHarvest.getGeCatalogueHarvestStatus().last_success.harvested_at);
  });
});

describe('GE catalogue harvest staleness', () => {
  afterEach(() => {
    delete process.env.RS_CALC_GE_CATALOGUE_MAX_AGE_MS;
  });

  function stampLastHarvest(ageMs) {
    getDatabase()
      .prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)')
      .run('ge_catalogue_last_harvest', new Date(Date.now() - ageMs).toISOString());
  }

  it('is stale without a stamp (a fresh install must populate)', () => {
    expect(geCatalogueHarvest.isStale()).toBe(true);
  });

  it('is fresh just inside the default week and stale just outside', () => {
    stampLastHarvest(geCatalogueHarvest.DEFAULT_MAX_AGE_MS - 60 * 1000);
    expect(geCatalogueHarvest.isStale()).toBe(false);

    stampLastHarvest(geCatalogueHarvest.DEFAULT_MAX_AGE_MS + 60 * 1000);
    expect(geCatalogueHarvest.isStale()).toBe(true);
  });

  it('treats an unparseable stamp as stale', () => {
    getDatabase()
      .prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)')
      .run('ge_catalogue_last_harvest', 'not-a-date');
    expect(geCatalogueHarvest.isStale()).toBe(true);
  });

  it('honours the env override and falls back to the default on junk', () => {
    process.env.RS_CALC_GE_CATALOGUE_MAX_AGE_MS = '1000';
    expect(geCatalogueHarvest.getRefreshMaxAgeMs()).toBe(1000);
    stampLastHarvest(2000);
    expect(geCatalogueHarvest.isStale()).toBe(true);

    process.env.RS_CALC_GE_CATALOGUE_MAX_AGE_MS = 'not-a-number';
    expect(geCatalogueHarvest.getRefreshMaxAgeMs()).toBe(geCatalogueHarvest.DEFAULT_MAX_AGE_MS);
    stampLastHarvest(geCatalogueHarvest.DEFAULT_MAX_AGE_MS - 60 * 1000);
    expect(geCatalogueHarvest.isStale()).toBe(false);
  });
});
