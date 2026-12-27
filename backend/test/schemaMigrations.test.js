const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const { useThrowawayDataDir } = require('./setup');
// Must run before the app's database module is required: the last group
// opens a database through getDatabase(), and that module reads the data
// directory when it opens. Every other test drives loadSchema() on a handle
// of its own.
useThrowawayDataDir();

const { loadSchema } = require('../src/models/database');

const CURRENT_SCHEMA_DIR = path.join(__dirname, '..', 'src', 'schema');
const FIXTURE_SCHEMA_DIR = path.join(__dirname, 'fixtures', 'upgrade');

// The schema files the released 2.0.0 shipped, by hand: the upgrade
// fixture's. A 2.0.0 database has their tables and no ledger rows.
const RELEASED_FILES = [
  '001_core.sql',
  '002_market.sql',
  '003_methods.sql',
  '004_guides.sql',
  '005_wiki_harvest.sql'
];

// SQLite's datetime('now'): UTC, second resolution.
const SQLITE_TIMESTAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

const ALPHA_SQL = [
  'CREATE TABLE IF NOT EXISTS alpha (id INTEGER PRIMARY KEY);',
  'CREATE INDEX IF NOT EXISTS idx_alpha_id ON alpha(id);'
].join('\n');
const BETA_SQL = 'CREATE TABLE IF NOT EXISTS beta (id INTEGER PRIMARY KEY);';
const GAMMA_SQL = 'CREATE TABLE IF NOT EXISTS gamma (id INTEGER PRIMARY KEY);';

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

// The text the ledger's checksum is taken over: the file's, with every line
// ending made LF.
const normalizedText = (bytes) => bytes.toString('utf8').replace(/\r\n?/g, '\n');

function sqlFilesIn(dir) {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

function writeSqlFiles(dir, files) {
  for (const [name, sql] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), sql);
  }
}

// A directory of this test's own in the throwaway temp folder: a schema
// directory holding `files`, or an empty data directory.
function tempDir(prefix, files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  writeSqlFiles(dir, files);
  return dir;
}

// A handle opened the way getDatabase() opens the app's database.
function openLikeTheApp(dbPath) {
  const handle = new Database(dbPath);
  handle.pragma('journal_mode = WAL');
  handle.pragma('foreign_keys = ON');
  return handle;
}

const hasObject = (db, type, name) =>
  Boolean(db.prepare('SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?').get(type, name));
const hasTable = (db, name) => hasObject(db, 'table', name);
const hasIndex = (db, name) => hasObject(db, 'index', name);

// The ledger in application order: each row is inserted in the transaction
// that applied its file, so rowid order is the order the files ran in.
const ledger = (db) =>
  db.prepare('SELECT name, checksum, applied_at FROM schema_migrations ORDER BY rowid').all();
const ledgerNames = (db) => ledger(db).map((row) => row.name);

// Every row of every table, as the database holds them.
function snapshot(db, tables) {
  const rows = {};
  for (const table of tables) {
    rows[table] = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
  }
  return rows;
}

function expectLedgerMatchesFiles(db, dir) {
  expect(ledgerNames(db)).toEqual(sqlFilesIn(dir));
  for (const row of ledger(db)) {
    expect(row.checksum).toBe(sha256(normalizedText(fs.readFileSync(path.join(dir, row.name)))));
    expect(row.applied_at).toMatch(SQLITE_TIMESTAMP);
  }
}

// The error lines the runner logs that name a schema file.
function errorsNaming(spy, file) {
  return spy.mock.calls.filter((call) => String(call[0]).includes(file));
}

// How every install before the ledger existed was built: each file plain-
// exec'd in name order, nothing recorded. `userRows` maps a table to the
// [sql, params] inserts that fill it. Returns what the user data held, per
// table, for the comparison after the new runner has opened the database.
function buildTheOldWay(dbPath, schemaDir, userRows) {
  const old = new Database(dbPath);
  for (const file of sqlFilesIn(schemaDir)) {
    old.exec(fs.readFileSync(path.join(schemaDir, file), 'utf8'));
  }
  const tables = Object.keys(userRows);
  old.transaction(() => {
    for (const table of tables) {
      for (const [sql, params] of userRows[table]) {
        old.prepare(sql).run(...params);
      }
    }
  })();
  const rows = snapshot(old, tables);
  old.close();
  return { tables, rows };
}

describe('the schema runner (issue #34)', () => {
  it('creates the ledger first, even when there is nothing to apply', () => {
    const dir = tempDir('rscalc-schema-empty-');
    const db = new Database(':memory:');

    loadSchema(db, dir);

    expect(
      db
        .prepare('PRAGMA table_info(schema_migrations)')
        .all()
        .map((c) => [c.name, c.type, c.notnull, c.pk, c.dflt_value])
    ).toEqual([
      ['name', 'TEXT', 0, 1, null],
      ['checksum', 'TEXT', 1, 0, null],
      ['applied_at', 'TEXT', 1, 0, "datetime('now')"]
    ]);
    expect(ledger(db)).toEqual([]);
    db.close();
  });

  it('applies every file of a fresh database in name order and records one row per file', () => {
    // Written out of order on purpose: the runner sorts by name. The third
    // file has no DDL at all, like 006_wiki_identity.sql.
    const dir = tempDir('rscalc-schema-fresh-', {
      '002_second.sql': BETA_SQL,
      '001_first.sql': ALPHA_SQL,
      '003_comments_only.sql': '-- A migration that only records a step.\n'
    });
    const db = new Database(':memory:');

    loadSchema(db, dir);

    expect(hasTable(db, 'alpha')).toBe(true);
    expect(hasIndex(db, 'idx_alpha_id')).toBe(true);
    expect(hasTable(db, 'beta')).toBe(true);
    expectLedgerMatchesFiles(db, dir);
    expect(ledgerNames(db)).toEqual(['001_first.sql', '002_second.sql', '003_comments_only.sql']);

    // applied_at is SQLite's own clock, in UTC. Kept as a wall-clock window
    // deliberately (issue #974's audit): the property under test IS two
    // clocks agreeing - SQLite's datetime('now') against Node's Date.now() -
    // and every cross-clock check needs a tolerance; this window is the
    // cheapest shape. Both clocks are read a statement apart, so it reds
    // only if the process freezes the full 60 s between loadSchema and this
    // line (the #927 verification measured 6-11x inflation on sub-second
    // stretches), while a wrong default - local time or epoch - misses by
    // at least 15 minutes. A loadSchema bracket could shrink the tolerance
    // to ~1 s, but the margin here already sits far past anything a CI box
    // does to a sub-second stretch.
    const appliedAt = new Date(`${ledger(db)[0].applied_at.replace(' ', 'T')}Z`);
    expect(Math.abs(Date.now() - appliedAt.getTime())).toBeLessThan(60000);
    db.close();
  });

  it('applies nothing on a second call', () => {
    const dir = tempDir('rscalc-schema-twice-', { '001_first.sql': ALPHA_SQL, '002_second.sql': BETA_SQL });
    const db = new Database(':memory:');
    loadSchema(db, dir);
    const first = ledger(db);

    // Remove something only 001 creates: a re-run would put it back.
    db.exec('DROP INDEX idx_alpha_id');
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      loadSchema(db, dir);

      expect(hasIndex(db, 'idx_alpha_id')).toBe(false);
      expect(ledger(db)).toEqual(first);
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
    db.close();
  });

  it('applies a file added later exactly once, after the earlier ones', () => {
    const dir = tempDir('rscalc-schema-later-', { '001_first.sql': ALPHA_SQL, '002_second.sql': BETA_SQL });
    const db = new Database(':memory:');
    loadSchema(db, dir);
    const first = ledger(db);

    writeSqlFiles(dir, { '003_later.sql': GAMMA_SQL });
    loadSchema(db, dir);

    expect(hasTable(db, 'gamma')).toBe(true);
    expect(ledger(db).slice(0, first.length)).toEqual(first);
    expect(ledgerNames(db)).toEqual(['001_first.sql', '002_second.sql', '003_later.sql']);

    // Exactly once: on the next start it is a recorded file.
    const second = ledger(db);
    db.exec('DROP TABLE gamma');
    loadSchema(db, dir);
    expect(hasTable(db, 'gamma')).toBe(false);
    expect(ledger(db)).toEqual(second);
    db.close();
  });

  it('records nothing and leaves no trace when a file throws, and rethrows its error', () => {
    const dir = tempDir('rscalc-schema-breaks-', {
      '001_first.sql': ALPHA_SQL,
      '002_breaks.sql': [
        'CREATE TABLE half_applied (id INTEGER PRIMARY KEY);',
        'INSERT INTO half_applied (id) VALUES (1);',
        'INSERT INTO no_such_table (id) VALUES (1);'
      ].join('\n'),
      '003_last.sql': GAMMA_SQL
    });
    const db = new Database(':memory:');

    expect(() => loadSchema(db, dir)).toThrow(/no such table: no_such_table/);

    // The statements before the failure are gone and the row was never
    // written; the run stopped there, as it always has, so 003 never ran.
    expect(hasTable(db, 'half_applied')).toBe(false);
    expect(ledgerNames(db)).toEqual(['001_first.sql']);
    expect(hasTable(db, 'alpha')).toBe(true);
    expect(hasTable(db, 'gamma')).toBe(false);
    expect(db.inTransaction).toBe(false);

    // Once the file is fixed, the next start resumes where it stopped.
    writeSqlFiles(dir, { '002_breaks.sql': 'CREATE TABLE fixed (id INTEGER PRIMARY KEY);' });
    loadSchema(db, dir);
    expect(hasTable(db, 'fixed')).toBe(true);
    expect(hasTable(db, 'gamma')).toBe(true);
    expect(ledgerNames(db)).toEqual(['001_first.sql', '002_breaks.sql', '003_last.sql']);
    db.close();
  });

  it('does not re-run a recorded file that was edited, and logs an error naming it', () => {
    const dir = tempDir('rscalc-schema-edited-', { '001_first.sql': ALPHA_SQL, '002_second.sql': BETA_SQL });
    const db = new Database(':memory:');
    loadSchema(db, dir);
    const first = ledger(db);

    // The file now creates more than it did when it was applied.
    writeSqlFiles(dir, { '001_first.sql': `${ALPHA_SQL}\nCREATE TABLE edited_in (id INTEGER PRIMARY KEY);` });
    db.exec('DROP INDEX idx_alpha_id'); // a re-run would put it back
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => loadSchema(db, dir)).not.toThrow();

      expect(hasTable(db, 'edited_in')).toBe(false);
      expect(hasIndex(db, 'idx_alpha_id')).toBe(false);
      // The row keeps the checksum of what was applied.
      expect(ledger(db)).toEqual(first);
      expect(error).toHaveBeenCalledTimes(1);
      expect(errorsNaming(error, '001_first.sql')).toHaveLength(1);
    } finally {
      error.mockRestore();
    }
    db.close();
  });

  it('hashes the text, not the bytes: line endings alone are not an edit', () => {
    const toCrlf = (sql) => sql.replace(/\r?\n/g, '\r\n');
    const toCr = (sql) => sql.replace(/\r?\n/g, '\r');
    const recordedChecksums = (db) => ledger(db).map((row) => [row.name, row.checksum]);

    // The same two files as three checkouts: LF, CRLF and bare CR.
    const lfDir = tempDir('rscalc-schema-lf-', { '001_first.sql': ALPHA_SQL, '002_second.sql': BETA_SQL });
    const crlfDir = tempDir('rscalc-schema-crlf-', {
      '001_first.sql': toCrlf(ALPHA_SQL),
      '002_second.sql': toCrlf(BETA_SQL)
    });
    const crDir = tempDir('rscalc-schema-cr-', {
      '001_first.sql': toCr(ALPHA_SQL),
      '002_second.sql': toCr(BETA_SQL)
    });
    const lfDb = new Database(':memory:');
    const crlfDb = new Database(':memory:');
    const crDb = new Database(':memory:');
    loadSchema(lfDb, lfDir);
    loadSchema(crlfDb, crlfDir);
    loadSchema(crDb, crDir);

    // A CRLF checkout and an LF checkout of the same file record the same value.
    expect(recordedChecksums(crlfDb)).toEqual(recordedChecksums(lfDb));
    expect(recordedChecksums(crDb)).toEqual(recordedChecksums(lfDb));

    // The recorded file's bytes are re-written with CRLF, same text. The
    // bytes differ, and the file is not reported as edited.
    const first = ledger(lfDb);
    writeSqlFiles(lfDir, { '001_first.sql': toCrlf(ALPHA_SQL) });
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      loadSchema(lfDb, lfDir);
      expect(error).not.toHaveBeenCalled();
      expect(ledger(lfDb)).toEqual(first);

      // A real text change of that file still is reported.
      writeSqlFiles(lfDir, {
        '001_first.sql': toCrlf(`${ALPHA_SQL}\nCREATE TABLE edited_again (id INTEGER PRIMARY KEY);`)
      });
      loadSchema(lfDb, lfDir);
      expect(error).toHaveBeenCalledTimes(1);
      expect(errorsNaming(error, '001_first.sql')).toHaveLength(1);
      expect(hasTable(lfDb, 'edited_again')).toBe(false);
      expect(ledger(lfDb)).toEqual(first);
    } finally {
      error.mockRestore();
    }
    lfDb.close();
    crlfDb.close();
    crDb.close();
  });
});

// Every install before the ledger existed has no rows: each of its files is
// simply unrecorded, so the runner runs them once more and records them.
// Every current file is CREATE ... IF NOT EXISTS, so on a database that
// already has its tables that is a no-op, and no data is touched.
describe('the baseline of a database from before the ledger existed', () => {
  it('opens a database that every current file built the old way, keeps its rows and records every file', () => {
    const dataDir = tempDir('rscalc-baseline-');
    const dbPath = path.join(dataDir, 'runescape_calc.db');
    const { tables, rows } = buildTheOldWay(dbPath, CURRENT_SCHEMA_DIR, {
      saved_items: [
        [
          'INSERT INTO saved_items (item_name, api_item_id, quantity, group_name) VALUES (?, ?, ?, ?)',
          ['Abyssal whip', '4151', 2, 'Gear']
        ]
      ],
      watchlist: [['INSERT INTO watchlist (api_item_id, item_name, position) VALUES (?, ?, ?)', ['4151', 'Abyssal whip', 1]]]
    });

    const db = openLikeTheApp(dbPath);

    // The default directory is the app's own.
    expect(() => loadSchema(db)).not.toThrow();

    expect(snapshot(db, tables)).toEqual(rows);
    expectLedgerMatchesFiles(db, CURRENT_SCHEMA_DIR);

    // Recorded means never run again: something only 001 creates stays gone.
    const first = ledger(db);
    db.exec('DROP INDEX idx_frequent_items_last_searched');
    loadSchema(db);
    expect(hasIndex(db, 'idx_frequent_items_last_searched')).toBe(false);
    expect(ledger(db)).toEqual(first);
    db.close();
  });

  it('opens a 2.0.0 database (the upgrade fixture) with user rows, keeps every row and records the 2.0.0 files', () => {
    const dataDir = tempDir('rscalc-baseline-200-');
    const dbPath = path.join(dataDir, 'runescape_calc.db');
    // A row in every table the 2.0.0 schema has.
    const { tables, rows } = buildTheOldWay(dbPath, FIXTURE_SCHEMA_DIR, {
      saved_items: [
        ['INSERT INTO saved_items (item_name, api_item_id, quantity, group_name) VALUES (?, ?, ?, ?)', ['Abyssal whip', '4151', 2, 'Gear']]
      ],
      frequent_items: [
        [
          'INSERT INTO frequent_items (item_name, api_item_id, last_searched, is_pinned, search_count) VALUES (?, ?, ?, ?, ?)',
          ['Coal', '453', '2024-01-02 00:00:00', 1, 3]
        ]
      ],
      collections: [['INSERT INTO collections (collection_name, notes) VALUES (?, ?)', ['My collection', 'notes here']]],
      collection_items: [
        ['INSERT INTO collection_items (collection_id, item_name, api_item_id, quantity, sort_order) VALUES (?, ?, ?, ?, ?)', [1, 'Coal', '453', 25, 1]]
      ],
      price_history: [['INSERT INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)', [453, '2024-01-01', 150, 1000]]],
      market_meta: [['INSERT INTO market_meta (key, value) VALUES (?, ?)', ['last_snapshot', '2024-01-01T00:00:00.000Z']]],
      methods: [
        [
          'INSERT INTO methods (slug, name, skill, category, members, requirements, inputs, outputs, base_xp, iterations_per_hour, wiki_url, source, is_seed_visible) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          ['steel-bars', 'Smelting steel bars', 'Smithing', 'processing', 0, '[]', '[]', '[]', 17.5, 2500, 'https://runescape.wiki/w/Money_making_guide/Smelting_steel_bars', 'seed', 1]
        ]
      ],
      guides: [
        [
          'INSERT INTO guides (wiki_key, origin, name, category, members, profit_per_hour_stated, requirements, description, wiki_url, raw_wikitext, wiki_fetched_at, is_modified) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [
            'Money making guide/Buying feathers',
            'wiki',
            'Buying feathers',
            'Collecting',
            1,
            4204000,
            '[]',
            'Feathers are always in demand.',
            'https://runescape.wiki/w/Money_making_guide/Buying_feathers',
            '{{Mmgtable recurring|Activity=Buying feathers}}',
            '2024-01-01T00:00:00.000Z',
            0
          ]
        ]
      ],
      guides_sync: [['INSERT INTO guides_sync (key, value) VALUES (?, ?)', ['last_sync', '2024-01-01T00:00:00.000Z']]],
      shop_lines: [
        [
          'INSERT INTO shop_lines (item_id, item_name, shop_page, store_sell_price, store_buy_price, store_stock, stock_infinite) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [453, 'Coal', 'Mining Guild', 30, 12, 20, 0]
        ]
      ],
      harvest_meta: [['INSERT INTO harvest_meta (key, value) VALUES (?, ?)', ['recipes_synced', '2024-01-01T00:00:00.000Z']]]
    });

    const db = openLikeTheApp(dbPath);

    expect(() => loadSchema(db)).not.toThrow();

    // `SELECT *`: the re-run added no column either, so the rows compare whole.
    expect(snapshot(db, tables)).toEqual(rows);
    for (const file of RELEASED_FILES) {
      expect(ledgerNames(db)).toContain(file);
    }
    // The files the 2.0.0 schema never had were applied for real.
    expectLedgerMatchesFiles(db, CURRENT_SCHEMA_DIR);
    expect(hasTable(db, 'watchlist')).toBe(true);
    db.close();
  });
});

// The same through the module's own open path: an edited file is a logged
// condition, not a failed start, and it stays one on every later start.
describe('the app opens a database whose applied file was edited', () => {
  it('logs the file, does not re-run it, keeps the data, and opens again on the next start', () => {
    const dataDir = tempDir('rscalc-app-opens-');
    const dbPath = path.join(dataDir, 'runescape_calc.db');
    buildTheOldWay(dbPath, CURRENT_SCHEMA_DIR, {
      saved_items: [
        ['INSERT INTO saved_items (item_name, api_item_id, quantity, group_name) VALUES (?, ?, ?, ?)', ['Abyssal whip', '4151', 2, 'Gear']]
      ]
    });

    // A ledger whose 001_core.sql row records a checksum the file's text does
    // not give: what an install has after an applied migration was edited.
    const edited = openLikeTheApp(dbPath);
    loadSchema(edited);
    edited.prepare('UPDATE schema_migrations SET checksum = ? WHERE name = ?').run('0'.repeat(64), '001_core.sql');
    edited.exec('DROP INDEX idx_frequent_items_last_searched'); // a re-run of 001 would put it back
    const expectedSavedItems = snapshot(edited, ['saved_items']).saved_items;
    const expectedLedger = ledger(edited);
    edited.close();

    const throwawayDataDir = process.env.RS_CALC_DATA_DIR;
    process.env.RS_CALC_DATA_DIR = dataDir;
    let opened = null;
    let error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      jest.resetModules();
      opened = require('../src/models/database').getDatabase();

      expect(snapshot(opened, ['saved_items']).saved_items).toEqual(expectedSavedItems);
      expect(hasIndex(opened, 'idx_frequent_items_last_searched')).toBe(false);
      expect(ledger(opened)).toEqual(expectedLedger);
      expect(error).toHaveBeenCalledTimes(1);
      expect(errorsNaming(error, '001_core.sql')).toHaveLength(1);

      // The next start finds every file recorded: nothing applies, and the
      // one condition is logged again, naming the same file.
      opened.close();
      opened = null;
      jest.resetModules();
      error.mockRestore();
      error = jest.spyOn(console, 'error').mockImplementation(() => {});
      opened = require('../src/models/database').getDatabase();

      expect(ledger(opened)).toEqual(expectedLedger);
      expect(snapshot(opened, ['saved_items']).saved_items).toEqual(expectedSavedItems);
      expect(hasIndex(opened, 'idx_frequent_items_last_searched')).toBe(false);
      expect(error).toHaveBeenCalledTimes(1);
      expect(errorsNaming(error, '001_core.sql')).toHaveLength(1);
    } finally {
      error.mockRestore();
      process.env.RS_CALC_DATA_DIR = throwawayDataDir;
      if (opened) opened.close();
    }
  });
});
