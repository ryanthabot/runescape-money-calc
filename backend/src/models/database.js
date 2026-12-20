const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const DB_FILENAME = 'runescape_calc.db';
const SCHEMA_DIR = path.join(__dirname, '..', 'schema');

// The migration ledger: one row per schema file this database has had.
// `name` is the file name, `checksum` the SHA-256 of its text (line endings
// normalized) as it was when it was applied, `applied_at` a UTC timestamp
// from SQLite's own clock.
const SCHEMA_MIGRATIONS_SQL = `CREATE TABLE IF NOT EXISTS schema_migrations (
  name TEXT PRIMARY KEY,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

const RECORD_MIGRATION_SQL = 'INSERT INTO schema_migrations (name, checksum) VALUES (?, ?)';

// Pre-rebuild location of the sql.js database (inside the OneDrive-synced repo).
const LEGACY_DB_PATH = path.join(__dirname, '..', '..', 'data', DB_FILENAME);

let db = null;
let resolvedDbPath = null;

// Resolve where the SQLite file lives, in priority order:
// 1. RS_CALC_DATA_DIR env var (tests and explicit overrides)
// 2. %APPDATA%/runescape-calc/data on Windows — outside OneDrive, sync locks
//    corrupted the old whole-file-write database
// 3. backend/data fallback
function resolveDataDir() {
  if (process.env.RS_CALC_DATA_DIR) {
    return path.resolve(process.env.RS_CALC_DATA_DIR);
  }
  if (process.platform === 'win32' && process.env.APPDATA) {
    return path.join(process.env.APPDATA, 'runescape-calc', 'data');
  }
  return path.join(__dirname, '..', '..', 'data');
}

// One-time migration: if the old backend/data DB exists and the resolved
// location has no database yet, copy it over. The sql.js file is a valid
// SQLite file, so a byte copy is enough. Never runs when RS_CALC_DATA_DIR
// is set — an explicit dir is a deliberate target (tests use throwaway
// dirs and must start empty).
function migrateLegacyDatabase(dataDir, dbPath) {
  try {
    if (process.env.RS_CALC_DATA_DIR) return;
    if (
      LEGACY_DB_PATH !== dbPath &&
      fs.existsSync(LEGACY_DB_PATH) &&
      !fs.existsSync(dbPath)
    ) {
      fs.copyFileSync(LEGACY_DB_PATH, dbPath);
      console.log(`Migrated legacy database from ${LEGACY_DB_PATH} to ${dbPath}`);
    }
  } catch (err) {
    console.error('Legacy database migration failed:', err.message);
  }
}

// What `checksum` holds for a schema file: the SHA-256 of its text with every
// line ending made LF (CRLF and a bare CR alike), not of the bytes on disk.
// Git checks the same file out with CRLF on Windows and with LF elsewhere, so
// over the raw bytes a checkout setting that differs between two builds would
// report every file of every database as edited, at every start, with nothing
// wrong. The checksum exists to catch an applied migration that was edited,
// which changes the text, and that it still catches.
function migrationChecksum(sql) {
  return crypto
    .createHash('sha256')
    .update(sql.replace(/\r\n?/g, '\n'), 'utf8')
    .digest('hex');
}

// Apply the schema files in filename order, each exactly once per database:
// a file without a row in schema_migrations runs, a file with one does not.
// Later phases add new numbered .sql files without touching this runner.
//
// Each file runs inside one transaction together with the insert that
// records it, so it either applies completely and is recorded, or applies
// nothing, is not recorded, and its error is thrown (which stops the run, as
// it always has). The runner owns the transaction: a file must not open one
// of its own.
//
// A database from before the ledger existed has no rows. There is nothing to
// detect and nothing to sniff: its files are simply the unrecorded ones, so
// they run once more and are recorded. Every file is re-runnable (CREATE ...
// IF NOT EXISTS), so on a database that already has its tables that is a
// no-op which touches no data.
//
// A recorded file whose checksum no longer matches its row was edited after
// it was applied. It is not re-run (that could change or destroy data); the
// mismatch is logged and the database still opens. A fix is a new numbered
// file, never an edit.
function loadSchema(database, schemaDir = SCHEMA_DIR) {
  database.exec(SCHEMA_MIGRATIONS_SQL);

  const applied = new Map(
    database
      .prepare('SELECT name, checksum FROM schema_migrations')
      .all()
      .map((row) => [row.name, row.checksum])
  );
  const record = database.prepare(RECORD_MIGRATION_SQL);

  const files = fs
    .readdirSync(schemaDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const file of files) {
    const sql = fs.readFileSync(path.join(schemaDir, file), 'utf8');
    const checksum = migrationChecksum(sql);
    const recorded = applied.get(file);

    if (recorded !== undefined) {
      if (recorded !== checksum) {
        console.error(
          `Schema file ${file} was edited after it was applied ` +
            `(checksum ${recorded.slice(0, 12)} on record, ${checksum.slice(0, 12)} in the file) ` +
            'and was not re-run: an applied migration is immutable, so add a new numbered file instead.'
        );
      }
      continue;
    }

    database.transaction(() => {
      database.exec(sql);
      record.run(file, checksum);
    })();
  }
}

function getDatabase() {
  if (db) return db;

  const dataDir = resolveDataDir();
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, DB_FILENAME);

  migrateLegacyDatabase(dataDir, dbPath);

  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  loadSchema(db);

  resolvedDbPath = dbPath;
  console.log(`Database initialized at ${dbPath}`);
  return db;
}

function initializeDatabase() {
  getDatabase();
}

function getDbPath() {
  getDatabase();
  return resolvedDbPath;
}

function run(sql, params = []) {
  return getDatabase().prepare(sql).run(params);
}

function getAll(sql, params = []) {
  return getDatabase().prepare(sql).all(params);
}

function getOne(sql, params = []) {
  return getDatabase().prepare(sql).get(params);
}

module.exports = {
  getDatabase,
  initializeDatabase,
  getDbPath,
  loadSchema,
  run,
  getAll,
  getOne
};
