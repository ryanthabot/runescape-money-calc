// Every harvest-status read serves the latest run's lifecycle only, with the
// last success's figures under last_success (#857; the shape the seasonal
// refresh read has had since #835). A failed run used to answer status
// 'error' beside the previous success's counters and stamp, so a client read
// the failure as having produced them.
const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const { getDatabase } = require('../src/models/database');
const harvestStatus = require('../src/services/harvestStatus');
const shopHarvest = require('../src/services/shopHarvest');
const bonusesHarvest = require('../src/services/bonusesHarvest');
const farmingSeedHarvest = require('../src/services/farmingSeedHarvest');
const dropHarvest = require('../src/services/dropHarvest');
const wikiHarvest = require('../src/services/wikiHarvest');
const updateHarvest = require('../src/services/updateHarvest');
const archaeologyHarvest = require('../src/services/archaeologyHarvest');
const disassemblyHarvest = require('../src/services/disassemblyHarvest');
const geCatalogueHarvest = require('../src/services/geCatalogueHarvest');
const newsHarvest = require('../src/services/newsHarvest');

const STAMP = '2026-12-20T10:00:00.000Z';
const FAILED_AT = '2026-12-21T11:00:00.000Z';

// The state a failed run leaves: the lifecycle says error, its own stamp is
// recorded, and every figure below belongs to the previous success.
function seedFailure(prefix, counters) {
  const db = getDatabase();
  const put = db.prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)');
  put.run(`${prefix}_status`, 'error');
  put.run(`${prefix}_failed_at`, FAILED_AT);
  put.run(`${prefix}_last_harvest`, STAMP);
  for (const [key, value] of Object.entries(counters)) put.run(key, String(value));
}

const CASES = [
  {
    name: 'shop',
    read: () => shopHarvest.getShopHarvestStatus(),
    prefix: 'shops',
    meta: { shops_imported: 7, shops_skipped: 2 },
    lastSuccess: { imported: 7, skipped: 2 }
  },
  {
    name: 'equipment bonuses',
    read: () => bonusesHarvest.getBonusesHarvestStatus(),
    prefix: 'bonuses',
    meta: { bonuses_imported: 3, bonuses_unresolved: 1, bonuses_skipped: 2, bonuses_progress: 4 },
    lastSuccess: { imported: 3, unresolved: 1, skipped: 2, progress: 4 }
  },
  {
    name: 'farming seeds',
    read: () => farmingSeedHarvest.getFarmingSeedHarvestStatus(),
    prefix: 'farming_seeds',
    meta: {
      farming_seeds_imported: 3,
      farming_seeds_unresolved_crops: 1,
      farming_seeds_skipped: 2,
      farming_seeds_progress: 4
    },
    lastSuccess: { imported: 3, unresolved_crops: 1, skipped: 2, progress: 4 }
  },
  {
    name: 'drops',
    read: () => dropHarvest.getDropsHarvestStatus(),
    prefix: 'drops',
    meta: {
      drops_monsters: 2,
      drops_imported: 3,
      drops_unresolved: 1,
      drops_skipped: 2,
      drops_monsters_progress: 2,
      drops_progress: 3
    },
    lastSuccess: {
      monsters: 2,
      imported: 3,
      unresolved: 1,
      skipped: 2,
      progress: { monsters: 2, drops: 3 }
    }
  },
  {
    name: 'methods',
    read: () => wikiHarvest.getMethodsHarvestStatus(),
    prefix: 'methods',
    meta: { methods_imported_recipes: 3, methods_imported_mmg: 7, methods_skipped: 5 },
    lastSuccess: { imported_recipes: 3, imported_mmg: 7, skipped: 5 }
  },
  {
    name: 'updates',
    read: () => updateHarvest.getUpdateHarvestStatus(),
    prefix: 'wiki_updates',
    meta: { wiki_updates_imported: 4, wiki_updates_progress: 4 },
    lastSuccess: { imported: 4, progress: 4 }
  },
  {
    name: 'archaeology',
    read: () => archaeologyHarvest.getArchaeologyHarvestStatus(),
    prefix: 'archaeology',
    meta: {
      archaeology_collections: 1,
      archaeology_artefacts: 2,
      archaeology_materials: 3,
      archaeology_unresolved: 1,
      archaeology_skipped: 1,
      archaeology_progress_collections: 1,
      archaeology_progress_artefacts: 2,
      archaeology_progress_recipes: 3
    },
    lastSuccess: {
      collections: 1,
      artefacts: 2,
      materials: 3,
      unresolved: 1,
      skipped: 1,
      progress: { collections: 1, artefacts: 2, recipes: 3 }
    }
  },
  {
    name: 'disassembly',
    read: () => disassemblyHarvest.getDisassemblyHarvestStatus(),
    prefix: 'disassembly',
    meta: {
      disassembly_imported: 2,
      disassembly_unresolved: 1,
      disassembly_skipped: 1,
      disassembly_progress: 2
    },
    lastSuccess: { imported: 2, unresolved: 1, skipped: 1, progress: 2 }
  },
  {
    name: 'GE catalogue',
    read: () => geCatalogueHarvest.getGeCatalogueHarvestStatus(),
    prefix: 'ge_catalogue',
    meta: {
      ge_catalogue_items: 5,
      ge_catalogue_skipped: 1,
      ge_catalogue_requests: 2,
      ge_catalogue_progress_requests: 2
    },
    lastSuccess: { items: 5, skipped: 1, requests: 2, progress: { requests: 2 } }
  },
  {
    name: 'news',
    read: () => newsHarvest.getNewsHarvestStatus(),
    prefix: 'news',
    meta: { news_imported: 3, news_progress: 3 },
    lastSuccess: { imported: 3, progress: 3 }
  }
];

describe.each(CASES)('$name harvest status', ({ read, prefix, meta, lastSuccess }) => {
  beforeEach(() => {
    getDatabase().prepare('DELETE FROM harvest_meta').run();
    seedFailure(prefix, meta);
  });

  it('keeps the last success apart from a failed run', () => {
    const status = read();
    expect(status.last_success).toEqual({ status: 'done', harvested_at: STAMP, ...lastSuccess });
    expect(status.status).toBe('error');
    expect(status.failed_at).toBe(FAILED_AT);
    // Nothing the last success wrote is served as the failed run's own.
    expect(status).not.toHaveProperty('last_harvest');
    for (const key of Object.keys(lastSuccess)) {
      expect(status).not.toHaveProperty(key);
    }
  });
});

describe('the shared harvest-status helper', () => {
  const CONFIG = {
    prefix: 'probe',
    counters: { imported: 'probe_imported', progress: { drops: 'probe_progress_drops' } },
    progress: { rows: 'probe_rows' }
  };

  const put = (key, value) =>
    getDatabase()
      .prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)')
      .run(key, String(value));

  beforeEach(() => {
    getDatabase().prepare('DELETE FROM harvest_meta').run();
  });

  it('serves a running run its own progress, never as the last success', () => {
    const db = getDatabase();
    harvestStatus.beginHarvest(db, CONFIG);
    put('probe_rows', 7);

    expect(harvestStatus.readHarvestStatus(db, CONFIG, true)).toEqual({
      status: 'running',
      failed_at: null,
      progress: { rows: 7 },
      last_success: null
    });

    // The same stored 'running' with no live run is a crash: an error with no
    // progress, and no failure stamp was ever recorded.
    expect(harvestStatus.readHarvestStatus(db, CONFIG, false)).toEqual({
      status: 'error',
      failed_at: null,
      last_success: null
    });
  });

  it('a failed run never leaks its partial counters into the last success', () => {
    const db = getDatabase();
    harvestStatus.beginHarvest(db, CONFIG);
    put('probe_imported', 4);
    put('probe_progress_drops', 2);
    harvestStatus.finishHarvest(db, CONFIG, STAMP);

    const success = harvestStatus.readHarvestStatus(db, CONFIG, false);
    expect(success).toEqual({
      status: 'done',
      failed_at: null,
      last_success: {
        status: 'done',
        harvested_at: STAMP,
        imported: 4,
        progress: { drops: 2 }
      }
    });

    // The next run overwrites a live counter mid-way, then fails.
    harvestStatus.beginHarvest(db, CONFIG);
    put('probe_imported', 99);
    put('probe_rows', 7);
    harvestStatus.failHarvest(db, CONFIG);

    const failed = harvestStatus.readHarvestStatus(db, CONFIG, false);
    expect(failed.status).toBe('error');
    expect(failed.failed_at).toEqual(expect.any(String));
    expect(failed).not.toHaveProperty('progress');
    expect(failed.last_success).toEqual(success.last_success);
    expect(failed.last_success.imported).toBe(4);
  });

  it('the snapshot and the closing status commit together: a mid-finish crash leaves the previous success whole', () => {
    const db = getDatabase();
    const PREVIOUS_STAMP = '2026-12-20T09:00:00.000Z';
    const previousSnapshot = {
      status: 'done',
      harvested_at: PREVIOUS_STAMP,
      imported: 4,
      progress: { drops: 2 }
    };
    const meta = (key) => {
      const row = db.prepare('SELECT value FROM harvest_meta WHERE key = ?').get(key);
      return row ? row.value : null;
    };

    // A previous success, closed whole.
    harvestStatus.beginHarvest(db, CONFIG);
    put('probe_imported', 4);
    put('probe_progress_drops', 2);
    harvestStatus.finishHarvest(db, CONFIG, PREVIOUS_STAMP);
    expect(harvestStatus.readHarvestStatus(db, CONFIG, false).last_success).toEqual(previousSnapshot);

    // The next run began, its counters moved, and the process died while the
    // finish wrote its closing status. The finish is all-or-nothing: nothing
    // it wrote commits, so the one record last_success is read from stays the
    // previous success, and no fresh stamp appears under a status that never
    // closed.
    harvestStatus.beginHarvest(db, CONFIG);
    put('probe_imported', 9);
    put('probe_progress_drops', 5);

    const realPrepare = db.prepare.bind(db);
    db.prepare = (sql) => {
      const statement = realPrepare(sql);
      if (sql.includes('harvest_meta')) {
        const realRun = statement.run.bind(statement);
        statement.run = (...args) => {
          if (args[0] === `${CONFIG.prefix}_status`) throw new Error('simulated crash mid-finish');
          return realRun(...args);
        };
      }
      return statement;
    };
    try {
      expect(() => harvestStatus.finishHarvest(db, CONFIG, STAMP)).toThrow('simulated crash mid-finish');
    } finally {
      delete db.prepare; // drop the shadow, restore the prototype method
    }

    expect(meta('probe_last_harvest')).toBe(PREVIOUS_STAMP);
    const read = harvestStatus.readHarvestStatus(db, CONFIG, false);
    // The dead run is read as the error it is; the last success under it is
    // still the previous one, never the crashed run's torn figures.
    expect(read.status).toBe('error');
    expect(read.last_success).toEqual(previousSnapshot);
  });

  it('a crash mid-begin leaves the previous failure whole, never a dead run over its stamp', () => {
    const db = getDatabase();
    const meta = (key) => {
      const row = db.prepare('SELECT value FROM harvest_meta WHERE key = ?').get(key);
      return row ? row.value : null;
    };

    // A previous failure, recorded whole.
    harvestStatus.beginHarvest(db, CONFIG);
    harvestStatus.failHarvest(db, CONFIG);
    const failedAt = meta('probe_failed_at');
    expect(failedAt).toEqual(expect.any(String));

    // The next run begins and the process dies between the lifecycle writes.
    const realPrepare = db.prepare.bind(db);
    db.prepare = (sql) => {
      const statement = realPrepare(sql);
      if (sql.includes('harvest_meta')) {
        const realRun = statement.run.bind(statement);
        statement.run = (...args) => {
          if (args[0] === `${CONFIG.prefix}_failed_at`) throw new Error('simulated crash mid-begin');
          return realRun(...args);
        };
      }
      return statement;
    };
    try {
      expect(() => harvestStatus.beginHarvest(db, CONFIG)).toThrow('simulated crash mid-begin');
    } finally {
      delete db.prepare; // drop the shadow, restore the prototype method
    }

    // All-or-nothing: the store still holds the previous failure's whole
    // record, never a dead run's 'running' beside the older failure's stamp.
    expect(meta(`${CONFIG.prefix}_status`)).toBe('error');
    expect(meta(`${CONFIG.prefix}_failed_at`)).toBe(failedAt);
  });

  it('a crash mid-fail leaves the running run, not an error with no stamp', () => {
    const db = getDatabase();
    const meta = (key) => {
      const row = db.prepare('SELECT value FROM harvest_meta WHERE key = ?').get(key);
      return row ? row.value : null;
    };

    harvestStatus.beginHarvest(db, CONFIG);

    // The run failed and the process died between the two lifecycle writes.
    const realPrepare = db.prepare.bind(db);
    db.prepare = (sql) => {
      const statement = realPrepare(sql);
      if (sql.includes('harvest_meta')) {
        const realRun = statement.run.bind(statement);
        statement.run = (...args) => {
          if (args[0] === `${CONFIG.prefix}_failed_at`) throw new Error('simulated crash mid-fail');
          return realRun(...args);
        };
      }
      return statement;
    };
    try {
      expect(() => harvestStatus.failHarvest(db, CONFIG)).toThrow('simulated crash mid-fail');
    } finally {
      delete db.prepare; // drop the shadow, restore the prototype method
    }

    // All-or-nothing: neither write commits, so the store still reads as the
    // running run that died (served as the error it is, with no stamp) -
    // never 'error' recorded beside no failed_at.
    expect(meta(`${CONFIG.prefix}_status`)).toBe('running');
    expect(meta(`${CONFIG.prefix}_failed_at`)).toBe(null);
  });

  it('a database from before the snapshot reads its flat counters as the last success', () => {
    put('probe_last_harvest', STAMP);
    put('probe_imported', 3);
    put('probe_progress_drops', 1);
    put('probe_status', 'error');

    expect(harvestStatus.readHarvestStatus(getDatabase(), CONFIG, false)).toEqual({
      status: 'error',
      failed_at: null,
      last_success: {
        status: 'done',
        harvested_at: STAMP,
        imported: 3,
        progress: { drops: 1 }
      }
    });
  });
});
