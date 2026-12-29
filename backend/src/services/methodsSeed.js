// Seeds the skilling money-making methods table from src/data/seed-methods.json
// on first use. Insertion is keyed on slug; when a seed row already exists its
// canonical fields are updated to match the seed file, so fixes to seeds
// (corrected wiki links, new columns) reach existing databases. Custom user
// rows are never touched, and updated_at only moves when something actually
// changed.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { getDatabase } = require('../models/database');

const SEED_FILE = path.join(__dirname, '..', 'data', 'seed-methods.json');

// Columns the seed file owns. is_seed_visible, source, slug, timestamps and
// ids are not in this list: they are runtime concerns, not seed content.
const SEED_FIELDS = [
  'name',
  'skill',
  'category',
  'members',
  'description',
  'requirements',
  'inputs',
  'outputs',
  'base_xp',
  'iterations_per_hour',
  'wiki_url',
  'intensity'
];

// Databases created before the wiki-identity columns existed need them added;
// fresh ones get `intensity` from 003_methods.sql, the rest from here. SQLite
// has no ADD COLUMN IF NOT EXISTS, so each column is guarded by a PRAGMA check
// (idempotent, re-runnable on every start).
function columnNames(db) {
  return db.prepare('PRAGMA table_info(methods)').all().map((c) => c.name);
}

function ensureColumn(db, name, ddl) {
  if (!columnNames(db).includes(name)) {
    db.prepare(`ALTER TABLE methods ADD COLUMN ${name} ${ddl}`).run();
  }
}

function normalizeEntriesJson(raw) {
  let arr = [];
  try { arr = JSON.parse(raw); } catch { arr = []; }
  if (!Array.isArray(arr)) arr = [];
  return arr
    .map((e) => ({ id: Number(e && e.id), q: Number(e && e.quantity) }))
    .filter((e) => Number.isFinite(e.id))
    .sort((a, b) => a.id - b.id || a.q - b.q);
}

function identityHash(inputsJson, outputsJson) {
  const payload = JSON.stringify({ i: normalizeEntriesJson(inputsJson), o: normalizeEntriesJson(outputsJson) });
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

function decodeWikiPageFromUrl(url) {
  if (!url || typeof url !== 'string') return null;
  try {
    const u = new URL(url);
    const idx = u.pathname.indexOf('/w/');
    if (idx < 0) return null;
    return decodeURIComponent(u.pathname.slice(idx + 3));
  } catch {
    return null;
  }
}

function backfillWikiIdentity(db) {
  const rows = db
    .prepare(
      "SELECT id, source, wiki_url, wiki_page, inputs, outputs, variant_key, version FROM methods " +
        "WHERE source IN ('wiki-recipe', 'wiki-mmg')"
    )
    .all();
  const update = db.prepare(
    'UPDATE methods SET wiki_page = COALESCE(wiki_page, @wiki_page), ' +
      'variant_key = COALESCE(variant_key, @variant_key), version = COALESCE(version, @version), ' +
      'version_label = COALESCE(version_label, @version_label), variant_label = COALESCE(variant_label, @variant_label) ' +
      'WHERE id = @id'
  );
  for (const r of rows) {
    const wikiPage = r.wiki_page || decodeWikiPageFromUrl(r.wiki_url);
    const variantKey = r.variant_key || identityHash(r.inputs, r.outputs);
    update.run({
      id: r.id,
      wiki_page: wikiPage,
      variant_key: variantKey,
      version: r.version,
      version_label: r.version_label,
      variant_label: r.variant_label
    });
  }
}

function dedupeIdentities(db) {
  // Guarantee the unique index can be created even on legacy data where two
  // rows collapsed onto the same (source, wiki_page, variant_key).
  const rows = db
    .prepare(
      "SELECT id, source, wiki_page, variant_key FROM methods " +
        "WHERE wiki_page IS NOT NULL ORDER BY id"
    )
    .all();
  const seen = new Set();
  for (const r of rows) {
    const key = `${r.source}\u0000${r.wiki_page}\u0000${r.variant_key}`;
    if (seen.has(key)) {
      db.prepare('UPDATE methods SET variant_key = ? WHERE id = ?').run(`${r.variant_key}-${r.id}`, r.id);
    } else {
      seen.add(key);
    }
  }
}

function ensureMethodColumns(db) {
  ensureColumn(db, 'intensity', 'TEXT');
  ensureColumn(db, 'stated_profit', 'REAL');
  ensureColumn(db, 'wiki_page', 'TEXT');
  ensureColumn(db, 'wiki_page_id', 'INTEGER');
  ensureColumn(db, 'variant_key', 'TEXT');
  ensureColumn(db, 'version', 'TEXT');
  ensureColumn(db, 'version_label', 'TEXT');
  ensureColumn(db, 'variant_label', 'TEXT');
  ensureColumn(db, 'wiki_revision_id', 'INTEGER');

  backfillWikiIdentity(db);
  dedupeIdentities(db);

  try {
    db.prepare(
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_methods_identity ON methods(source, wiki_page, variant_key)'
    ).run();
  } catch {
    // Ignore if legacy data still collides; uniqueness is enforced on new upserts.
  }
}

// Back-compat alias used by older callers/tests.
function ensureIntensityColumn(db) {
  ensureMethodColumns(db);
}

// Seed-file row normalized to the exact shapes stored in the table, so the
// drift comparison below is apples-to-apples (JSON strings, 0/1 members).
function seedValues(method) {
  return {
    name: method.name,
    skill: method.skill || null,
    category: method.category || null,
    members: method.members ? 1 : 0,
    description: method.description || null,
    requirements: JSON.stringify(method.requirements || []),
    inputs: JSON.stringify(method.inputs || []),
    outputs: JSON.stringify(method.outputs || []),
    base_xp: method.base_xp || 0,
    iterations_per_hour: Number.isFinite(method.iterations_per_hour) ? method.iterations_per_hour : null,
    wiki_url: method.wiki_url || null,
    intensity: method.intensity || null
  };
}

// Lazy-run seeding on first use. A module-level promise keeps concurrent first
// requests from double-seeding; INSERT OR IGNORE makes that safe anyway. On
// failure the promise resets so a later request retries. Shared by the methods
// and search routes so the seed set is the same wherever it is read.
let seedPromise = null;
function ensureSeeded() {
  if (!seedPromise) {
    seedPromise = Promise.resolve()
      .then(() => seedMethods())
      .catch((err) => {
        seedPromise = null;
        throw err;
      });
  }
  return seedPromise;
}

function seedMethods() {
  const db = getDatabase();
  ensureMethodColumns(db);
  const seeds = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));

  const insert = db.prepare(`
    INSERT OR IGNORE INTO methods (
      slug, name, skill, category, members, description, requirements,
      inputs, outputs, base_xp, iterations_per_hour, wiki_url, intensity, source
    ) VALUES (
      @slug, @name, @skill, @category, @members, @description, @requirements,
      @inputs, @outputs, @base_xp, @iterations_per_hour, @wiki_url, @intensity, 'seed'
    )
  `);
  const selectBySlug = db.prepare('SELECT * FROM methods WHERE slug = ?');

  const transaction = db.transaction(() => {
    for (const method of seeds) {
      const values = seedValues(method);
      insert.run({ slug: method.slug, ...values });

      const row = selectBySlug.get(method.slug);
      if (!row || row.source !== 'seed') continue; // never touch custom rows

      const changed = SEED_FIELDS.filter((field) => row[field] !== values[field]);
      if (changed.length === 0) continue;

      const params = { id: row.id };
      for (const field of changed) {
        params[field] = values[field];
      }
      const sets = changed.map((field) => `${field} = @${field}`).join(', ');
      db.prepare(
        `UPDATE methods SET ${sets}, updated_at = CURRENT_TIMESTAMP WHERE id = @id`
      ).run(params);
    }
  });
  transaction();

  // The review ledger is applied after the seeds are inserted (Goal 2): a
  // seed entry can carry a review, and a seed without one is unreviewed.
  // Loaded lazily so the seed module keeps no dependency on the ledger's
  // database helpers; a ledger problem is logged, never thrown, so it can
  // never stop the seeds from being served.
  try {
    require('./reviewLedger').applyReviewLedger({ db });
  } catch (error) {
    console.error('Review ledger could not be applied after seeding:', error && error.message);
  }

  return seeds.length;
}

module.exports = {
  seedMethods,
  ensureSeeded,
  ensureMethodColumns,
  ensureIntensityColumn,
  // The one wiki-URL → canonical title decoder; the structural checks reuse it
  // for the seed rows that store the URL alone.
  decodeWikiPageFromUrl
};
