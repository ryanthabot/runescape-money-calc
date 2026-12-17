// Seeds the skilling money-making methods table from src/data/seed-methods.json
// on first use. Insertion is keyed on slug; when a seed row already exists its
// canonical fields are updated to match the seed file, so fixes to seeds
// (corrected wiki links, new columns) reach existing databases. Custom user
// rows are never touched, and updated_at only moves when something actually
// changed.

const fs = require('fs');
const path = require('path');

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

// Databases created before the intensity column existed need it added; fresh
// ones get it from 003_methods.sql directly.
function ensureIntensityColumn(db) {
  const columns = db.prepare('PRAGMA table_info(methods)').all();
  if (!columns.some((column) => column.name === 'intensity')) {
    db.prepare('ALTER TABLE methods ADD COLUMN intensity TEXT').run();
  }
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

function seedMethods() {
  const db = getDatabase();
  ensureIntensityColumn(db);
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

  return seeds.length;
}

module.exports = { seedMethods };
