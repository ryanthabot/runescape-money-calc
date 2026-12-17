const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const DB_FILENAME = 'runescape_calc.db';
const SCHEMA_DIR = path.join(__dirname, '..', 'schema');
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

// Apply every schema file in filename order. Later phases add new numbered
// .sql files (e.g. 002_money_making.sql) without touching this loader.
function loadSchema(database) {
  const files = fs
    .readdirSync(SCHEMA_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const file of files) {
    const sql = fs.readFileSync(path.join(SCHEMA_DIR, file), 'utf8');
    database.exec(sql);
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
  run,
  getAll,
  getOne
};
