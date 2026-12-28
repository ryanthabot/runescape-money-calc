const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

// Freeze the released 2.0.0 schema as a text fixture: the test reads ONLY this
// directory, never the live backend/src/schema directory, so it stays pinned to
// the old release even after new migrations are added.
const FIXTURE_SCHEMA_DIR = path.join(__dirname, 'fixtures', 'upgrade');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rscalc-upgrade-'));
process.env.RS_CALC_DATA_DIR = dataDir;

const dbPath = path.join(dataDir, 'runescape_calc.db');

// --- Build a 2.0.0 database holding every kind of user data -----------------
const builder = new Database(dbPath);
const schemaFiles = fs
  .readdirSync(FIXTURE_SCHEMA_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort();
for (const file of schemaFiles) {
  builder.exec(fs.readFileSync(path.join(FIXTURE_SCHEMA_DIR, file), 'utf8'));
}

builder.transaction(() => {
  // saved items (with group name and quantities)
  builder
    .prepare(
      `INSERT INTO saved_items (id, item_name, api_item_id, quantity, group_name) VALUES (?, ?, ?, ?, ?)`
    )
    .run(1, 'Abyssal whip', '4151', 2, 'Gear');
  builder
    .prepare(
      `INSERT INTO saved_items (id, item_name, api_item_id, quantity, group_name) VALUES (?, ?, ?, ?, ?)`
    )
    .run(2, 'Coal', '453', 50, 'Ores');

  // frequent items (pinned and unpinned)
  builder
    .prepare(
      `INSERT INTO frequent_items (id, item_name, api_item_id, last_searched, is_pinned, search_count) VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(1, 'Abyssal whip', '4151', '2024-01-01 00:00:00', 1, 3);
  builder
    .prepare(
      `INSERT INTO frequent_items (id, item_name, api_item_id, last_searched, is_pinned, search_count) VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(2, 'Coal', '453', '2024-01-02 00:00:00', 0, 1);

  // a collection with several ordered items
  builder.prepare(`INSERT INTO collections (id, collection_name, notes) VALUES (?, ?, ?)`).run(1, 'My collection', 'notes here');
  builder
    .prepare(
      `INSERT INTO collection_items (id, collection_id, item_name, api_item_id, quantity, sort_order) VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(1, 1, 'Abyssal whip', '4151', 1, 1);
  builder
    .prepare(
      `INSERT INTO collection_items (id, collection_id, item_name, api_item_id, quantity, sort_order) VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(2, 1, 'Coal', '453', 25, 2);
  builder
    .prepare(
      `INSERT INTO collection_items (id, collection_id, item_name, api_item_id, quantity, sort_order) VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(3, 1, 'Rune platebody', '1127', 1, 3);

  // methods: seed-, wiki- and custom-sourced
  const inputsJson = JSON.stringify([
    { id: 99, name: 'Ranarr potion (unfinished)', quantity: 1 },
    { id: 231, name: 'Snape grass', quantity: 1 }
  ]);
  const outputsJson = JSON.stringify([{ id: 139, name: 'Prayer potion (3)', quantity: 1 }]);
  const requirementsJson = JSON.stringify([{ type: 'skill', label: 'Herblore 38' }]);

  builder
    .prepare(
      `INSERT INTO methods (id, slug, name, skill, category, members, description, requirements, inputs, outputs, base_xp, iterations_per_hour, wiki_url, intensity, source, is_seed_visible) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      1,
      'steel-bars',
      'Smelting steel bars',
      'Smithing',
      'processing',
      0,
      null,
      '[]',
      '[]',
      '[]',
      17.5,
      2500,
      'https://runescape.wiki/w/Money_making_guide/Smelting_steel_bars',
      'Low',
      'seed',
      1
    );

  builder
    .prepare(
      `INSERT INTO methods (id, slug, name, skill, category, members, description, requirements, inputs, outputs, base_xp, iterations_per_hour, wiki_url, intensity, source, is_seed_visible) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      2,
      'wr-foo-recipe',
      'Foo recipe',
      'Cooking',
      'production',
      1,
      null,
      '[]',
      '[]',
      '[]',
      0,
      null,
      'https://runescape.wiki/w/Foo',
      null,
      'wiki-recipe',
      1
    );

  builder
    .prepare(
      `INSERT INTO methods (id, slug, name, skill, category, members, description, requirements, inputs, outputs, base_xp, iterations_per_hour, wiki_url, intensity, source, is_seed_visible) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      3,
      'mmg-foo-guide',
      'Foo guide',
      'Cooking',
      'processing',
      1,
      'Foo description',
      '[]',
      '[]',
      '[]',
      0,
      100,
      'https://runescape.wiki/w/Money_making_guide/Foo',
      'Medium',
      'wiki-mmg',
      1
    );

  builder
    .prepare(
      `INSERT INTO methods (id, slug, name, skill, category, members, description, requirements, inputs, outputs, base_xp, iterations_per_hour, wiki_url, intensity, source, is_seed_visible) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      4,
      'prayer-potion-mixing-custom',
      'Prayer potion mixing (custom)',
      'Herblore',
      'processing',
      1,
      'Custom test method',
      requirementsJson,
      inputsJson,
      outputsJson,
      87.5,
      2000,
      'https://runescape.wiki/w/Herblore',
      'Medium',
      'custom',
      1
    );

  // guides: a plain wiki guide, a modified guide, and a copied guide
  builder
    .prepare(
      `INSERT INTO guides (id, wiki_key, origin, parent_id, name, category, members, profit_per_hour_stated, requirements, description, wiki_url, raw_wikitext, wiki_fetched_at, is_modified, original_snapshot) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      1,
      'Money making guide/Buying feathers',
      'wiki',
      null,
      'Buying feathers',
      'Collecting',
      1,
      4204000,
      JSON.stringify([{ type: 'skill', label: 'Fishing 68' }]),
      'Feathers are always in demand.',
      'https://runescape.wiki/w/Money_making_guide/Buying_feathers',
      '{{Mmgtable recurring|Activity=Buying feathers}}',
      '2024-01-01T00:00:00.000Z',
      0,
      null
    );

  const originalSnapshot = JSON.stringify({
    name: 'Turning extra fine sand into blessed sand',
    category: 'Processing',
    members: 1,
    profit_per_hour_stated: 3852800,
    requirements: [
      { type: 'skill', label: 'Prayer 20' },
      { type: 'other', label: 'First age outfit' }
    ],
    description: 'Blessed sand is extra fine sand that has been blessed.'
  });

  builder
    .prepare(
      `INSERT INTO guides (id, wiki_key, origin, parent_id, name, category, members, profit_per_hour_stated, requirements, description, wiki_url, raw_wikitext, wiki_fetched_at, is_modified, original_snapshot) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      2,
      'Money making guide/Blessing extra fine sand',
      'wiki',
      null,
      'My sand method',
      'Custom',
      0,
      111222,
      JSON.stringify([{ type: 'item', label: 'Bucket of sand' }]),
      'My own notes',
      'https://runescape.wiki/w/Money_making_guide/Blessing_extra_fine_sand',
      '{{Mmgtable|Activity=Turning extra fine sand into blessed sand}}',
      '2024-01-01T00:00:00.000Z',
      1,
      originalSnapshot
    );

  builder
    .prepare(
      `INSERT INTO guides (id, wiki_key, origin, parent_id, name, category, members, profit_per_hour_stated, requirements, description, wiki_url, raw_wikitext, wiki_fetched_at, is_modified, original_snapshot) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      3,
      null,
      'copy',
      1,
      'Buying feathers (copy)',
      'Collecting',
      1,
      4204000,
      JSON.stringify([{ type: 'skill', label: 'Fishing 68' }]),
      'Feathers are always in demand.',
      'https://runescape.wiki/w/Money_making_guide/Buying_feathers',
      '{{Mmgtable recurring|Activity=Buying feathers}}',
      '2024-01-01T00:00:00.000Z',
      0,
      null
    );

  // guides_sync state
  builder.prepare(`INSERT INTO guides_sync (key, value) VALUES (?, ?)`).run('last_sync', '2024-01-01T00:00:00.000Z');
  builder.prepare(`INSERT INTO guides_sync (key, value) VALUES (?, ?)`).run('sync_status', 'done');
  builder.prepare(`INSERT INTO guides_sync (key, value) VALUES (?, ?)`).run('sync_cursor', '0');
})();

// --- Record the 2.0.0 rows exactly as the fixture database stores them ------
// This is the data-loss guard (criterion 2 of #9). It runs while the fixture
// database is still open and before the current database module is loaded, so
// what gets recorded is the 2.0.0 state and nothing the upgrade could have
// influenced. Every column is read (SELECT *), so a migration that nulls or
// rewrites a column nobody spelled out by hand fails here as well.
//
// Each table's column list is recorded from the fixture (PRAGMA table_info) and
// is exactly what the check after the upgrade selects. A later migration that
// only ADDS columns therefore stays green, while any change to the value of an
// old column - or the loss of an old column - fails.
const RECORDED_TABLES = [
  { table: 'saved_items', orderBy: 'id' },
  { table: 'frequent_items', orderBy: 'id' },
  { table: 'collections', orderBy: 'id' },
  { table: 'collection_items', orderBy: 'id' },
  { table: 'methods', orderBy: 'id' },
  { table: 'guides', orderBy: 'id' },
  { table: 'guides_sync', orderBy: 'key' }
];

const beforeUpgrade = {};
for (const { table, orderBy } of RECORDED_TABLES) {
  beforeUpgrade[table] = {
    columns: builder.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name),
    rows: builder.prepare(`SELECT * FROM ${table} ORDER BY ${orderBy}`).all()
  };
}

builder.close();

// --- Require the current module fresh and open the upgraded database -------
jest.resetModules();
const { getDatabase } = require('../src/models/database');
const { ensureTradeIngestColumns } = require('../src/services/tradeIngest');
const { ensureReviewColumns } = require('../src/services/reviewLedger');
const { encodeMethod, decodeMethod } = require('../../shared/methodCodec');

const upgraded = getDatabase();

// Identifiers below come from the fixture's own column list; quote them anyway.
const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;

// A real RS3M1 share link for the fixture's custom method (id 4). It was
// generated ONCE from the 2.0.0 fixture with the encoder as released in 2.0.0
// (shared/methodCodec.js, unchanged since) and pasted here verbatim, so it is
// exactly the kind of link a 2.0.0 user published before upgrading.
//
// NEVER regenerate this string to make the test pass. It exists to turn red
// when a codec change breaks decoding of links that are already out there,
// which a round trip through the current encoder cannot notice. Breaking RS3M1
// decoding, or changing what a link means, is out of scope and needs the owner
// (.codeden/vision.md): a failure here is the signal to stop and escalate, not
// to re-freeze the link.
const LEGACY_SHARE_LINK =
  'RS3M1.eyJ2IjoxLCJuIjoiUHJheWVyIHBvdGlvbiBtaXhpbmcgKGN1c3RvbSkiLCJkIjoiQ3VzdG9tIHRlc3QgbWV0aG9kIiwiayI6IkhlcmJsb3JlIiwibSI6MSwidCI6Ik1lZGl1bSIsInIiOlt7InR5cGUiOiJza2lsbCIsImxhYmVsIjoiSGVyYmxvcmUgMzgifV0sImkiOlt7ImlkIjo5OSwibiI6IlJhbmFyciBwb3Rpb24gKHVuZmluaXNoZWQpIiwicSI6MX0seyJpZCI6MjMxLCJuIjoiU25hcGUgZ3Jhc3MiLCJxIjoxfV0sIm8iOlt7ImlkIjoxMzksIm4iOiJQcmF5ZXIgcG90aW9uICgzKSIsInEiOjF9XSwieCI6ODcuNSwiaCI6MjAwMCwidSI6Imh0dHBzOi8vcnVuZXNjYXBlLndpa2kvdy9IZXJibG9yZSJ9';

// Fixture values written out by hand, for the semantic checks that sit on top
// of the full-row comparison.
const expectedSaved = [
  { id: 1, item_name: 'Abyssal whip', api_item_id: '4151', quantity: 2, group_name: 'Gear' },
  { id: 2, item_name: 'Coal', api_item_id: '453', quantity: 50, group_name: 'Ores' }
];
const expectedFrequent = [
  { id: 1, item_name: 'Abyssal whip', api_item_id: '4151', last_searched: '2024-01-01 00:00:00', is_pinned: 1, search_count: 3 },
  { id: 2, item_name: 'Coal', api_item_id: '453', last_searched: '2024-01-02 00:00:00', is_pinned: 0, search_count: 1 }
];

describe('upgrade: previous-release database opens without data loss', () => {
  afterAll(() => {
    try {
      upgraded.close();
    } catch {
      // ignore
    }
  });

  it('current schema tables exist', () => {
    const tables = upgraded
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all()
      .map((r) => r.name);
    for (const t of [
      'saved_items',
      'frequent_items',
      'collections',
      'collection_items',
      'price_history',
      'price_alerts',
      'market_meta',
      'live_price_archive',
      'methods',
      'guides',
      'guides_sync',
      'shop_lines',
      'harvest_meta',
      'monsters',
      'monster_drops',
      'equipment_bonuses',
      'farming_seeds',
      'wiki_titles',
      'trades',
      'archaeology_collections',
      'archaeology_collection_artefacts',
      'archaeology_artefacts',
      'archaeology_artefact_materials',
      'disassembly_items',
      'ge_category_items',
      'news_items',
      'wiki_updates',
      'announcement_updates',
      'player_profiles',
      'player_profile_skills',
      'player_profile_quest_syncs',
      'player_profile_quests'
    ]) {
      expect(tables).toContain(t);
    }
  });

  // Issue #34: the schema runner records every file it applies in
  // schema_migrations, and applies a recorded file never again. The 2.0.0
  // fixture has no rows, so the first start under the runner baselines it:
  // the five released files, all CREATE ... IF NOT EXISTS, run once more as
  // no-ops and are recorded. The names are spelled out by hand, like the
  // table list above, so this test stays pinned to the old release and never
  // reads the live schema directory.
  it('records the applied schema files in schema_migrations, the 2.0.0 files among them', () => {
    const columns = upgraded
      .prepare('PRAGMA table_info(schema_migrations)')
      .all()
      .map((c) => c.name);
    expect(columns).toEqual(['name', 'checksum', 'applied_at']);

    const rows = upgraded.prepare('SELECT name, checksum, applied_at FROM schema_migrations').all();
    const names = rows.map((r) => r.name);
    for (const file of [
      '001_core.sql',
      '002_market.sql',
      '003_methods.sql',
      '004_guides.sql',
      '005_wiki_harvest.sql'
    ]) {
      expect(names).toContain(file);
    }
    for (const row of rows) {
      expect(row.checksum).toMatch(/^[0-9a-f]{64}$/);
      expect(row.applied_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    }
  });

  // Additive columns are not in the frozen 2.0.0 fixture: an upgraded database
  // gains them the first time the feature that owns them runs, through the
  // same idempotent PRAGMA guard every start uses (020_offer_reader_ingest.sql
  // records this one). The 2.0.0 rows must survive that step untouched.
  it('gains the offer-reader trade columns and partial index on first use', () => {
    ensureTradeIngestColumns(upgraded);
    ensureTradeIngestColumns(upgraded); // re-runnable, like every schema step

    const columns = upgraded.prepare('PRAGMA table_info(trades)').all().map((c) => c.name);
    expect(columns).toEqual(expect.arrayContaining(['source', 'dedupe_key']));

    const index = upgraded.prepare('PRAGMA index_list(trades)').all().find((i) => i.name === 'idx_trades_dedupe_key');
    expect(index).toBeDefined();
    expect(index.partial).toBe(1);

    // Partial: NULL keys (hand-entered trades) are unconstrained, one offer
    // key is not.
    const insert = (dedupeKey) =>
      upgraded
        .prepare(
          `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at, source, dedupe_key)
           VALUES ('Coal', '453', 'buy', 1, 100, '2026-01-01T00:00:00Z', 'offer_reader', ?)`
        )
        .run(dedupeKey);
    expect(() => insert(null)).not.toThrow();
    expect(() => insert(null)).not.toThrow();
    insert('offer_reader:453:buy:1:100:1');
    expect(() => insert('offer_reader:453:buy:1:100:1')).toThrow(/UNIQUE/);
  });

  it('gains the method review columns on methods and guides (schema 026)', () => {
    // The 2.0.0 fixture predates the review ledger; the columns arrive through
    // the same idempotent PRAGMA-guarded step every start uses
    // (026_method_reviews.sql records it).
    ensureReviewColumns(upgraded);
    ensureReviewColumns(upgraded); // re-runnable, like every schema step

    for (const table of ['methods', 'guides']) {
      const byName = new Map(
        upgraded.prepare(`PRAGMA table_info(${table})`).all().map((c) => [c.name, c])
      );
      expect([...byName.keys()]).toEqual(
        expect.arrayContaining(['review_status', 'reviewed_at', 'review_reason', 'duplicate_of'])
      );
      expect(byName.get('review_status').notnull).toBe(1);
      expect(byName.get('review_status').dflt_value).toBe("'unreviewed'");
    }

    // Every 2.0.0 row survives and starts unreviewed, never relabelled.
    expect(
      upgraded.prepare("SELECT COUNT(*) AS n FROM methods WHERE review_status = 'unreviewed'").get().n
    ).toBe(4);
    expect(
      upgraded.prepare("SELECT COUNT(*) AS n FROM guides WHERE review_status = 'unreviewed'").get().n
    ).toBe(3);
  });

  it('gains the wiki page id columns on methods and guides (schema 028)', () => {
    // The 2.0.0 fixture predates page-id identities; the columns arrive through
    // the same idempotent PRAGMA-guarded step every start uses
    // (028_wiki_page_identity.sql records it).
    ensureReviewColumns(upgraded);
    ensureReviewColumns(upgraded); // re-runnable, like every schema step

    for (const table of ['methods', 'guides']) {
      const byName = new Map(
        upgraded.prepare(`PRAGMA table_info(${table})`).all().map((c) => [c.name, c])
      );
      expect([...byName.keys()]).toEqual(expect.arrayContaining(['wiki_page_id']));
      expect(byName.get('wiki_page_id')).toMatchObject({
        type: 'INTEGER',
        notnull: 0,
        dflt_value: null
      });
      expect(
        upgraded.prepare(`PRAGMA index_list(${table})`).all().map((i) => i.name)
      ).toContain(`idx_${table}_wiki_page_id`);
    }

    // Every 2.0.0 row survives with a null identity until a harvest or sync
    // knows its page: nothing is guessed.
    expect(
      upgraded.prepare('SELECT COUNT(*) AS n FROM methods WHERE wiki_page_id IS NOT NULL').get().n
    ).toBe(0);
    expect(
      upgraded.prepare('SELECT COUNT(*) AS n FROM guides WHERE wiki_page_id IS NOT NULL').get().n
    ).toBe(0);
  });

  it('gains the live-price archive table (schema 013), empty and writable', () => {
    // The 2.0.0 fixture predates the archive; the upgrade applies migration
    // 013 additively. The table must exist, start empty (no history is
    // fabricated) and accept the capture's insert shape.
    const columns = upgraded.prepare('PRAGMA table_info(live_price_archive)').all().map((c) => c.name);
    expect(columns).toEqual([
      'item_id',
      'captured_at',
      'kind',
      'buy',
      'buy_time',
      'sell',
      'sell_time'
    ]);
    expect(upgraded.prepare('SELECT COUNT(*) AS n FROM live_price_archive').get().n).toBe(0);
    upgraded
      .prepare(
        "INSERT OR REPLACE INTO live_price_archive (item_id, captured_at, kind, buy, buy_time, sell, sell_time) VALUES (?, ?, 'latest', ?, ?, ?, ?)"
      )
      .run(4151, '2026-12-20T13:00:00.000Z', 69841, '2026-12-20T12:59:01.000Z', 75000, '2026-12-20T12:58:33.000Z');
    expect(upgraded.prepare('SELECT COUNT(*) AS n FROM live_price_archive').get().n).toBe(1);
  });

  it('gains the player-profile quest tables (schema 023), empty and writable', () => {
    // The 2.0.0 fixture predates the quest snapshot; the upgrade applies
    // migration 023 additively. The tables must exist, start empty (no
    // quest history is fabricated for a part-1 profile) and accept the
    // import's upsert shapes.
    expect(
      upgraded.prepare('PRAGMA table_info(player_profile_quest_syncs)').all().map((c) => c.name)
    ).toEqual(['profile_name', 'qp', 'qp_max', 'fetched_at']);
    expect(
      upgraded.prepare('PRAGMA table_info(player_profile_quests)').all().map((c) => c.name)
    ).toEqual(['profile_name', 'quest_id', 'title', 'difficulty', 'members', 'qp', 'eligible', 'status']);
    expect(upgraded.prepare('SELECT COUNT(*) AS n FROM player_profile_quest_syncs').get().n).toBe(0);
    expect(upgraded.prepare('SELECT COUNT(*) AS n FROM player_profile_quests').get().n).toBe(0);

    upgraded
      .prepare('INSERT INTO player_profiles (name) VALUES (?)')
      .run('UpgradeChar');
    upgraded
      .prepare(
        `INSERT INTO player_profile_quest_syncs (profile_name, qp, qp_max, fetched_at)
         VALUES ('UpgradeChar', 471, 477, '2026-12-20T12:00:00.000Z')`
      )
      .run();
    upgraded
      .prepare(
        `INSERT INTO player_profile_quests (profile_name, quest_id, title, difficulty, members, qp, eligible, status)
         VALUES ('UpgradeChar', '373', 'Dimension of Disaster: Shield of Arrav', 0, 1, 1, 0, 'NOT_STARTED')
         ON CONFLICT(profile_name, quest_id) DO UPDATE SET status = excluded.status`
      )
      .run();
    // Re-running the import's upsert stays one row per quest id.
    upgraded
      .prepare(
        `INSERT INTO player_profile_quests (profile_name, quest_id, title, difficulty, members, qp, eligible, status)
         VALUES ('UpgradeChar', '373', 'Dimension of Disaster: Shield of Arrav', 0, 1, 1, 0, 'STARTED')
         ON CONFLICT(profile_name, quest_id) DO UPDATE SET status = excluded.status`
      )
      .run();
    expect(
      upgraded.prepare('SELECT status FROM player_profile_quests WHERE profile_name = ? AND quest_id = ?')
        .get('UpgradeChar', '373').status
    ).toBe('STARTED');
  });

  it('gains the wiki-update tables (schema 024), empty and writable', () => {
    // The 2.0.0 fixture predates the Update index; the upgrade applies
    // migration 024 additively. The tables must exist, start empty (no index
    // rows or joins are fabricated) and accept both the harvest's upsert
    // shape and the join's insert shape.
    expect(
      upgraded.prepare('PRAGMA table_info(wiki_updates)').all().map((c) => c.name)
    ).toEqual([
      'page_name',
      'title',
      'type',
      'update_date',
      'wiki_url',
      'page_text',
      'official_urls_json',
      'text_fetched_at',
      'created_at'
    ]);
    expect(
      upgraded.prepare('PRAGMA table_info(announcement_updates)').all().map((c) => c.name)
    ).toEqual(['guid', 'page_name', 'matched_url', 'joined_at']);
    expect(upgraded.prepare('SELECT COUNT(*) AS n FROM wiki_updates').get().n).toBe(0);
    expect(upgraded.prepare('SELECT COUNT(*) AS n FROM announcement_updates').get().n).toBe(0);

    // The index sweep's upsert by page_name, then the join's cache update and
    // its insert, exactly as services/updateHarvest.js writes them.
    const upsert = upgraded.prepare(
      `INSERT INTO wiki_updates (page_name, title, type, update_date, wiki_url)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(page_name) DO UPDATE SET
         title = excluded.title,
         type = excluded.type,
         update_date = excluded.update_date,
         wiki_url = excluded.wiki_url`
    );
    upsert.run(
      'Update:Upgraded Bolts',
      'Upgraded Bolts',
      'Game update',
      1797249600,
      'https://runescape.wiki/w/Update:Upgraded_Bolts'
    );
    upsert.run(
      'Update:Upgraded Bolts',
      'Upgraded Bolts (edited)',
      'Patch notes',
      1797249600,
      'https://runescape.wiki/w/Update:Upgraded_Bolts'
    );
    expect(upgraded.prepare('SELECT COUNT(*) AS n FROM wiki_updates').get().n).toBe(1);
    upgraded
      .prepare('UPDATE wiki_updates SET page_text = ?, official_urls_json = ?, text_fetched_at = ? WHERE page_name = ?')
      .run('rendered text', '[]', '2026-12-20T00:00:00.000Z', 'Update:Upgraded Bolts');
    upgraded
      .prepare('INSERT INTO announcement_updates (guid, page_name, matched_url) VALUES (?, ?, ?)')
      .run(
        'https://secure.runescape.com/m=news/upgraded-bolts',
        'Update:Upgraded Bolts',
        'https://rs.runescape.com/news/1-upgraded-bolts'
      );
    expect(upgraded.prepare('SELECT title, page_text FROM wiki_updates').get()).toEqual({
      title: 'Upgraded Bolts (edited)',
      page_text: 'rendered text'
    });
    expect(
      upgraded.prepare('SELECT COUNT(*) AS n FROM announcement_updates WHERE guid = ?').get(
        'https://secure.runescape.com/m=news/upgraded-bolts'
      ).n
    ).toBe(1);
  });

  // The data-loss guard: every 2.0.0 column of every row, compared with
  // toEqual against the rows recorded from the fixture database above.
  it.each(RECORDED_TABLES)('preserves every 2.0.0 column of every row of $table', ({ table, orderBy }) => {
    const { columns, rows } = beforeUpgrade[table];
    // Only meaningful if the fixture really holds rows in this table.
    expect(rows.length).toBeGreaterThan(0);
    const after = upgraded
      .prepare(`SELECT ${columns.map(quoteIdent).join(', ')} FROM ${table} ORDER BY ${orderBy}`)
      .all();
    expect(after).toEqual(rows);
  });

  // Semantic checks on top of the guard: what the fixture holds, written out
  // by hand rather than read back.

  it('preserves the saved items with their quantities and groups', () => {
    const rows = upgraded.prepare('SELECT id, item_name, api_item_id, quantity, group_name FROM saved_items ORDER BY id').all();
    expect(rows).toHaveLength(expectedSaved.length);
    for (let i = 0; i < expectedSaved.length; i++) {
      expect(rows[i]).toEqual(expectedSaved[i]);
    }
  });

  it('preserves the frequent searches with their pinned state and last_searched', () => {
    const rows = upgraded
      .prepare('SELECT id, item_name, api_item_id, last_searched, is_pinned, search_count FROM frequent_items ORDER BY id')
      .all();
    expect(rows).toHaveLength(expectedFrequent.length);
    for (let i = 0; i < expectedFrequent.length; i++) {
      expect(rows[i]).toEqual(expectedFrequent[i]);
    }
  });

  it('preserves the collection and its ordered collection_items', () => {
    const collections = upgraded.prepare('SELECT id, collection_name, notes FROM collections ORDER BY id').all();
    expect(collections).toEqual([{ id: 1, collection_name: 'My collection', notes: 'notes here' }]);

    const items = upgraded
      .prepare('SELECT id, collection_id, item_name, api_item_id, quantity, sort_order FROM collection_items ORDER BY id')
      .all();
    expect(items).toEqual([
      { id: 1, collection_id: 1, item_name: 'Abyssal whip', api_item_id: '4151', quantity: 1, sort_order: 1 },
      { id: 2, collection_id: 1, item_name: 'Coal', api_item_id: '453', quantity: 25, sort_order: 2 },
      { id: 3, collection_id: 1, item_name: 'Rune platebody', api_item_id: '1127', quantity: 1, sort_order: 3 }
    ]);
  });

  it('preserves what the methods are: source per row, custom inputs/outputs JSON', () => {
    const rows = upgraded
      .prepare('SELECT id, slug, name, skill, category, members, source, is_seed_visible FROM methods ORDER BY id')
      .all();
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => r.id)).toEqual([1, 2, 3, 4]);
    expect(rows[0].source).toBe('seed');
    expect(rows[1].source).toBe('wiki-recipe');
    expect(rows[2].source).toBe('wiki-mmg');
    expect(rows[3].source).toBe('custom');
    expect(rows[3].name).toBe('Prayer potion mixing (custom)');
    expect(rows[3].skill).toBe('Herblore');
    // inputs/outputs json preserved
    const custom = upgraded.prepare('SELECT inputs, outputs, requirements, base_xp, iterations_per_hour, wiki_url, intensity FROM methods WHERE id = 4').get();
    expect(JSON.parse(custom.inputs)).toEqual([
      { id: 99, name: 'Ranarr potion (unfinished)', quantity: 1 },
      { id: 231, name: 'Snape grass', quantity: 1 }
    ]);
    expect(JSON.parse(custom.outputs)).toEqual([{ id: 139, name: 'Prayer potion (3)', quantity: 1 }]);
    expect(JSON.parse(custom.requirements)).toEqual([{ type: 'skill', label: 'Herblore 38' }]);
    expect(custom.base_xp).toBe(87.5);
    expect(custom.iterations_per_hour).toBe(2000);
    expect(custom.wiki_url).toBe('https://runescape.wiki/w/Herblore');
    expect(custom.intensity).toBe('Medium');
  });

  it('preserves what the guides are: plain, modified and copied', () => {
    const rows = upgraded
      .prepare('SELECT id, wiki_key, origin, parent_id, name, is_modified, original_snapshot FROM guides ORDER BY id')
      .all();
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ id: 1, wiki_key: 'Money making guide/Buying feathers', origin: 'wiki', parent_id: null, name: 'Buying feathers', is_modified: 0, original_snapshot: null });
    expect(rows[1].id).toBe(2);
    expect(rows[1].origin).toBe('wiki');
    expect(rows[1].is_modified).toBe(1);
    expect(rows[1].name).toBe('My sand method');
    expect(JSON.parse(rows[1].original_snapshot)).toEqual({
      name: 'Turning extra fine sand into blessed sand',
      category: 'Processing',
      members: 1,
      profit_per_hour_stated: 3852800,
      requirements: [
        { type: 'skill', label: 'Prayer 20' },
        { type: 'other', label: 'First age outfit' }
      ],
      description: 'Blessed sand is extra fine sand that has been blessed.'
    });
    expect(rows[2]).toMatchObject({ id: 3, wiki_key: null, origin: 'copy', parent_id: 1, name: 'Buying feathers (copy)', is_modified: 0 });
  });

  it('preserves guides_sync state', () => {
    const rows = upgraded.prepare('SELECT key, value FROM guides_sync ORDER BY key').all();
    expect(rows).toEqual([
      { key: 'last_sync', value: '2024-01-01T00:00:00.000Z' },
      { key: 'sync_cursor', value: '0' },
      { key: 'sync_status', value: 'done' }
    ]);
  });

  // Backward compatibility: the frozen link above must decode to the fixture's
  // custom method with the codec as it is NOW. The round trip below cannot
  // stand in for this, because it encodes with the same codec that decodes.
  it('still decodes a share link published before the upgrade', () => {
    // `version` is the codec's own label, not part of the method, and is not compared.
    // eslint-disable-next-line no-unused-vars -- destructured only to drop it.
    const { version, ...method } = decodeMethod(LEGACY_SHARE_LINK);
    expect(method).toEqual({
      name: 'Prayer potion mixing (custom)',
      description: 'Custom test method',
      skill: 'Herblore',
      members: true,
      intensity: 'Medium',
      requirements: [{ type: 'skill', label: 'Herblore 38' }],
      inputs: [
        { id: 99, n: 'Ranarr potion (unfinished)', q: 1 },
        { id: 231, n: 'Snape grass', q: 1 }
      ],
      outputs: [{ id: 139, n: 'Prayer potion (3)', q: 1 }],
      base_xp: 87.5,
      iterations_per_hour: 2000,
      wiki_url: 'https://runescape.wiki/w/Herblore'
    });
  });

  it('still round-trips a share link built from the upgraded custom method', () => {
    const row = upgraded.prepare('SELECT * FROM methods WHERE id = 4').get();
    const payload = {
      name: row.name,
      description: row.description || '',
      skill: row.skill || '',
      members: !!row.members,
      intensity: row.intensity || '',
      requirements: JSON.parse(row.requirements),
      inputs: JSON.parse(row.inputs),
      outputs: JSON.parse(row.outputs),
      base_xp: row.base_xp,
      iterations_per_hour: row.iterations_per_hour,
      wiki_url: row.wiki_url || ''
    };
    const code = encodeMethod(payload);
    const decoded = decodeMethod(code);
    expect(decoded.name).toBe('Prayer potion mixing (custom)');
    expect(decoded.inputs).toEqual([{ id: 99, n: 'Ranarr potion (unfinished)', q: 1 }, { id: 231, n: 'Snape grass', q: 1 }]);
    expect(decoded.outputs).toEqual([{ id: 139, n: 'Prayer potion (3)', q: 1 }]);
  });
});
