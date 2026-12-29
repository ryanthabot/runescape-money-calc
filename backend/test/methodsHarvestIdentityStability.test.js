// Goal 2's done-when (issue #1468): "two consecutive harvests leave every
// row's identity unchanged". A harvest upserts by the stable identity
// (source, wiki_page, variant_key) and sweeps rows absent from the bucket, so
// anything that re-keys or renames an identity between runs does not add a
// row — it silently moves the player's methods and, worse, orphans their
// review-ledger entries (a re-keyed row matches no entry, drops to
// unreviewed, and the review is lost). This suite pins that offline: the
// recorded wiki fixture is harvested twice into one scratch database, the
// second pass feeding the identical bucket rows in a different order (the
// Cargo cache pins no row order — wikiBucket.js:81 — so the wiki is free to
// return them permuted on any given day), and asserts the stored identity set,
// the id/slug binding and the ledger's matching are all unchanged.
//
// What the recorded fixtures cover, and what they cannot (issue #1468):
// fixtures/mmg-abyssal-beasts.json records the money_making_guide bucket of
// one live page (issue #1419's recording, 2026-12-28), so the mmg path runs
// for real — including its same-figures/different-label variants, the exact
// rows whose keys the unpinned bucket order used to shuffle (#1419). One
// synthetic fifth row reduces the #1448 live case to a line: an input nothing
// can price (no catalogue entry, no wiki-cached value) stores through the
// stable pseudo item id instead of dropping the variant — the restoration that
// produced the 62 ledger-less rows this issue ships. There is no recorded
// recipe-bucket fixture, so the recipe path runs empty here, and the guides
// sync (a separate service over hand-built page objects in
// reviewSourceState.test.js) does not run at all: covering both needs
// recorded recipe-bucket and guide-page fixtures. Follow-up: record those and
// pin their identities in this suite the same way.
const fs = require('fs');
const path = require('path');

const { useThrowawayDataDir } = require('./setup');
const dataDir = useThrowawayDataDir();

// The ledger the harvests apply starts empty (harvest 1 applies silently),
// then the suite pins one verified entry per stored row to harvest 1's own
// fingerprints — the merged audit ledger's real shape — before harvest 2 runs.
const LEDGER_PATH = path.join(dataDir, 'method-reviews.json');
fs.writeFileSync(LEDGER_PATH, JSON.stringify({ version: 1, entries: [] }, null, 2));
process.env.RS_CALC_REVIEW_LEDGER = LEDGER_PATH;

jest.mock('../src/services/weirdgloop', () => {
  const base = require('./weirdgloopMock');
  return {
    ...base,
    // Empty catalogue: every fixture input resolves through the wiki's cached
    // value (the valued fallback) or, for the porter row, through the stable
    // pseudo item id — the offline replay methodsHarvestVariantCollapse uses.
    getItemMapping: jest.fn().mockResolvedValue([])
  };
});
jest.mock('../src/services/wikiBucket', () => ({
  fetchAllRows: jest.fn(),
  buildQuery: jest.fn(),
  API_URL: 'https://example.invalid'
}));
// Page-id resolution and the background pending-titles pass go through the
// real wiki client: answer both from this stub, deterministically, so both
// harvests join the same page id instead of a network's whim.
jest.mock('axios', () => {
  const get = jest.fn().mockResolvedValue({
    data: { query: { pages: [{ title: 'Money making guide/Killing abyssal beasts', pageid: 4321987 }] } }
  });
  const client = { get };
  return { __esModule: true, default: { get, create: () => client }, get, create: () => client };
});

const { fetchAllRows } = require('../src/services/wikiBucket');
const wikiHarvest = require('../src/services/wikiHarvest');
const reviewLedger = require('../src/services/reviewLedger');
const wikiTitles = require('../src/services/wikiTitles');
const { getAll } = require('../src/models/database');

afterAll(() => wikiTitles.cancelPendingTitlesResolution());

// The recorded four {{Mmgtable}} rows of the live page (issue #1419,
// recorded 2026-12-28 from the money_making_guide bucket).
const RECORDED_ROWS = require('./fixtures/mmg-abyssal-beasts.json');

// The #1448 live case in one row: the runite-ore low-intensity variant's
// "Sign of the porter V" consumable — an item the catalogue cannot price and
// whose wiki entry carries no cached value. Before #1448 the harvest dropped
// such a row; since, it stores with a pseudo item id, and this suite pins
// that its stored identity survives the second harvest too.
function porterRow() {
  const row = JSON.parse(JSON.stringify(RECORDED_ROWS[0]));
  const data = JSON.parse(row.json);
  data.version = 'Unpriced porter';
  data.inputs = [{ name: 'Sign of the porter V', qty: 30, isph: false, pricetype: 'gemw' }];
  data.outputs = [{ name: 'Coins', qty: 100000, isph: false, pricetype: 'gemw' }];
  row.json = JSON.stringify(data);
  return row;
}

// The bucket as run 1 feeds it: the recorded rows plus the porter row.
const RUN_ONE_ROWS = [RECORDED_ROWS[0], porterRow(), RECORDED_ROWS[1], RECORDED_ROWS[2], RECORDED_ROWS[3]];
// Run 2 feeds the identical rows, order reversed — the wiki's free choice.
const RUN_TWO_ROWS = [...RUN_ONE_ROWS].reverse();

// Every wiki-sourced method row, by its stored identity fields.
function storedRows() {
  return getAll(
    `SELECT id, slug, name, source, wiki_page, wiki_page_id, version, version_label,
            variant_label, variant_key, wiki_revision_id, review_status, reviewed_at,
            review_reason
       FROM methods WHERE source IN ('wiki-mmg', 'wiki-recipe') ORDER BY id`
  );
}

const identityOf = (row) => `${row.source}|${row.wiki_page}|${row.variant_key ?? ''}`;

async function harvestWith(rows) {
  fetchAllRows.mockImplementation((bucket) => (bucket === 'money_making_guide' ? rows : []));
  await wikiHarvest.runMethodsHarvest();
  const status = wikiHarvest.getMethodsHarvestStatus();
  if (status.status !== 'done') {
    throw new Error(`harvest did not succeed: ${JSON.stringify(status)}`);
  }
  return status;
}

// The ledger entry that pins one stored row, exactly as the audit's batches
// name rows: the version label when the stored key is that label, the stored
// key itself when it is not (a hash key or an occurrence suffix), with the
// fingerprint the harvest recorded.
function entryForRow(row) {
  const labelled = row.version_label != null && row.variant_key === row.version_label;
  return {
    kind: 'method',
    identity: {
      game: 'rs3',
      page: row.wiki_page,
      version: labelled ? row.version_label : null,
      variantKey: labelled ? null : row.variant_key,
      pageId: row.wiki_page_id
    },
    status: 'verified',
    reviewer: 'identity-stability-test',
    reviewedAt: '2026-12-29',
    wikiRevisionId: row.wiki_revision_id,
    reason: null,
    duplicateOf: null,
    history: [
      {
        status: 'verified',
        at: '2026-12-29',
        by: 'identity-stability-test',
        note: 'pinned to the first harvest of the recorded fixture'
      }
    ]
  };
}

describe('two consecutive harvests leave every row identity unchanged (#1468)', () => {
  let first;
  let pinnedEntries;

  it('harvest 1 stores the recorded page and the ledger pins its rows', async () => {
    const status = await harvestWith(RUN_ONE_ROWS);
    // The recorded four labelled setups plus the porter variant.
    expect(status.last_success.imported_mmg).toBe(5);

    first = storedRows();
    expect(first).toHaveLength(5);
    // The porter row stores (issue #1448) on its pseudo item id.
    const porter = first.find((r) => r.version_label === 'Unpriced porter');
    expect(porter).toBeDefined();
    expect(porter.wiki_revision_id).toBeGreaterThan(0);

    // The ledger takes harvest 1's shape: one verified entry per row, pinned
    // to the fingerprint that harvest recorded.
    pinnedEntries = first.map(entryForRow);
    expect(pinnedEntries).toHaveLength(5);
    fs.writeFileSync(
      LEDGER_PATH,
      JSON.stringify({ version: 1, entries: pinnedEntries }, null, 2)
    );
  });

  it('harvest 2 over the same rows in another order moves no identity', async () => {
    await harvestWith(RUN_TWO_ROWS);
    const second = storedRows();

    // No row gained, lost or renumbered: the same records, same ids, slugs
    // and display names — an identity that re-keys would sweep its old row
    // and insert a new one with a fresh id.
    expect(second).toHaveLength(first.length);
    const byIdentity = new Map(first.map((row) => [identityOf(row), row]));
    expect(byIdentity.size).toBe(first.length);
    for (const row of second) {
      const before = byIdentity.get(identityOf(row));
      expect(before).toBeDefined();
      expect(row.id).toBe(before.id);
      expect(row.slug).toBe(before.slug);
      expect(row.name).toBe(before.name);
      expect(row.wiki_page_id).toBe(before.wiki_page_id);
      expect(row.version).toBe(before.version);
      expect(row.version_label).toBe(before.version_label);
      expect(row.variant_label).toBe(before.variant_label);
      // The recorded source state is content, and the content did not move:
      // the page-grain fingerprint must be byte-identical across the runs.
      expect(row.wiki_revision_id).toBe(before.wiki_revision_id);
    }
    // And no identity appeared that was not stored before.
    const secondIdentities = new Set(second.map(identityOf));
    expect(secondIdentities.size).toBe(second.length);
    for (const key of byIdentity.keys()) expect(secondIdentities.has(key)).toBe(true);
  });

  it('the second harvest leaves the ledger matching every row it pinned', async () => {
    // The harvest re-applied the ledger itself: every pinned row still reads
    // verified, with its review date and no decay reason.
    const rows = storedRows();
    expect(rows).toHaveLength(pinnedEntries.length);
    for (const row of rows) {
      expect(row.review_status).toBe('verified');
      expect(row.review_reason).toBeNull();
      expect(row.reviewed_at).toBe('2026-12-29');
    }
    // Re-applying is idempotent and loses nothing: every entry still matches
    // exactly the row it pinned (a re-keyed or renamed identity would land
    // here as an unmatched entry and leave its row unreviewed).
    const result = reviewLedger.applyReviewLedger();
    expect(result.applied).toBe(true);
    expect(result.entries).toBe(pinnedEntries.length);
    expect(result.matched).toBe(pinnedEntries.length);
    expect(result.unmatched).toEqual([]);
    const stillVerified = storedRows();
    for (const row of stillVerified) {
      expect(row.review_status).toBe('verified');
      expect(row.review_reason).toBeNull();
    }
  });
});
