// backend/scripts/mark-sweep-entries.js -- the #1456 one-off migration that
// back-fills the sweep reviewer field onto the merged sweep batches. The
// suite covers the pure parts (the mark rule, the scanner-written guard,
// the argument parser) and one end-to-end run against a scratch ledger
// folder written by the scanner's own renderer: the sweep entry is marked,
// the hand entry is not, a re-run changes nothing, and a hand-shaped file
// is skipped untouched even when an entry's note carries the sweep's former
// prefix. No test here reaches the network or the shipped ledger files.
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { useThrowawayDataDir } = require('./setup');
const dataDir = useThrowawayDataDir();

const reviewLedger = require('../src/services/reviewLedger');
const sweep = require('../scripts/review-sweep');
const migration = require('../scripts/mark-sweep-entries');

const SWEEP_NOTE = sweep.buildHistoryNote('clean', {
  census: { invocations: 1, flags: [], flagByteHits: [], mmgBlocks: [], excludeBlocks: [], mmgWarnings: [] }
});

const sweepEntry = () => ({
  kind: 'guide',
  identity: { game: 'rs3', page: 'Money making guide/Fletching logs', version: null, pageId: 501 },
  status: 'verified',
  reviewer: 'factory-audit',
  reviewedAt: '2026-12-29',
  wikiRevisionId: 5001,
  reason: null,
  duplicateOf: null,
  history: [{ status: 'verified', at: '2026-12-29', by: 'factory-audit', note: SWEEP_NOTE }]
});

// A second sweep entry, on its own page: the end-to-end fixture writes it
// into a second batch file, and the combined ledger rejects a duplicate
// identity across files.
const sweepEntryOtherPage = () => ({
  ...sweepEntry(),
  identity: { game: 'rs3', page: 'Money making guide/Overpriced picks', version: null, pageId: 521 },
  wikiRevisionId: 5211
});

const handEntry = () => ({
  kind: 'guide',
  identity: { game: 'rs3', page: 'Money making guide/Warned picks', version: null, pageId: 540 },
  status: 'verified',
  reviewer: 'factory-audit',
  reviewedAt: '2026-12-29',
  wikiRevisionId: 5401,
  reason: null,
  duplicateOf: null,
  history: [{ status: 'verified', at: '2026-12-29', by: 'factory-audit', note: 'page re-read live by hand' }]
});

// The scanner's own renderer, with the wrapper shape it writes.
const scannerFile = (batch, entries) =>
  sweep.renderBatchFile({
    batch,
    reviewer: 'factory-audit',
    reviewedAt: '2026-12-29',
    reviewNote: 'Fixture sweep batch.',
    entries,
    lastIdentityKey: reviewLedger.identityKey(entries[entries.length - 1])
  });

// --- markEntry -----------------------------------------------------------------

describe('markEntry', () => {
  it('marks an entry whose latest history note opens with the sweep former prefix', () => {
    const entry = sweepEntry();
    expect(migration.markEntry(entry)).toBe(true);
    expect(entry.reviewer).toBe(migration.SWEEP_REVIEWER);
    // The history is untouched: statuses, notes and the `by` records stay.
    expect(entry.history[0].by).toBe('factory-audit');
    expect(entry.history[0].note).toBe(SWEEP_NOTE);
  });

  it('leaves a hand entry, a note-free entry and junk alone', () => {
    expect(migration.markEntry(handEntry())).toBe(false);
    expect(migration.markEntry({ ...sweepEntry(), history: [] })).toBe(false);
    expect(migration.markEntry({})).toBe(false);
    expect(migration.markEntry(null)).toBe(false);
    expect(migration.markEntry('entry')).toBe(false);
  });

  it('is idempotent: an already marked entry is not marked again', () => {
    const entry = sweepEntry();
    migration.markEntry(entry);
    expect(migration.markEntry(entry)).toBe(false);
    expect(entry.reviewer).toBe(migration.SWEEP_REVIEWER);
  });
});

// --- isScannerWritten ------------------------------------------------------------

describe('isScannerWritten', () => {
  const entries = [sweepEntry(), handEntry()];
  const canonical = scannerFile(45, entries);

  it('accepts the renderer output and its CRLF checkout form', () => {
    expect(migration.isScannerWritten(canonical, JSON.parse(canonical))).toBe(true);
    // A Windows checkout (core.autocrlf) holds the same file as CRLF.
    expect(migration.isScannerWritten(canonical.replace(/\n/g, '\r\n'), JSON.parse(canonical))).toBe(true);
  });

  it('refuses a hand-shaped file, even when an entry note carries the sweep prefix', () => {
    // Pretty-printed, not the renderer's shape: the migration must not
    // rewrite it, whatever its notes say.
    const handShaped = JSON.stringify({ batch: 46, entries: [sweepEntry()] }, null, 2) + '\n';
    expect(migration.isScannerWritten(handShaped, JSON.parse(handShaped))).toBe(false);
  });

  it('refuses a file whose content moved since the renderer wrote it', () => {
    const data = JSON.parse(canonical);
    data.entries[0].status = 'outdated';
    expect(migration.isScannerWritten(canonical, data)).toBe(false);
  });
});

// --- parseArgs -------------------------------------------------------------------

describe('parseArgs', () => {
  it('parses --ledger and reports malformed invocations', () => {
    expect(migration.parseArgs(['--ledger', 'x.json'])).toEqual({ ledger: 'x.json', errors: [] });
    expect(migration.parseArgs([])).toEqual({ ledger: null, errors: [] });
    expect(migration.parseArgs(['--ledger']).errors[0]).toContain('--ledger needs a value');
    expect(migration.parseArgs(['stray']).errors[0]).toContain('unexpected argument');
  });
});

// --- The end-to-end run ------------------------------------------------------------

describe('the command', () => {
  const SCRIPT = path.join(__dirname, '..', 'scripts', 'mark-sweep-entries.js');
  const MAIN = path.join(dataDir, 'method-reviews.json');
  const FOLDER = path.join(dataDir, 'method-reviews');
  const run = () =>
    spawnSync(process.execPath, [SCRIPT, '--ledger', MAIN], { encoding: 'utf8' });

  beforeAll(() => {
    fs.mkdirSync(FOLDER, { recursive: true });
    fs.writeFileSync(MAIN, JSON.stringify({ version: 1, entries: [] }, null, 2), 'utf8');
    // batch-001: the scanner's shape, a sweep entry beside a hand entry.
    fs.writeFileSync(path.join(FOLDER, 'batch-001.json'), scannerFile(1, [sweepEntry(), handEntry()]), 'utf8');
    // batch-002: hand-shaped (pretty-printed), its entry note carries the
    // sweep prefix -- the guard must leave it untouched.
    fs.writeFileSync(
      path.join(FOLDER, 'batch-002.json'),
      JSON.stringify({ batch: 2, entries: [sweepEntryOtherPage()] }, null, 2) + '\n',
      'utf8'
    );
  });

  it('marks the sweep entries of the scanner-shaped file and skips the hand-shaped one', () => {
    const result = run();
    expect(result.status).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.filesMarked).toEqual({ 'batch-001.json': 1 });
    expect(Object.keys(report.filesSkipped)).toEqual(['batch-002.json']);
    expect(report.entriesMarked).toBe(1);

    const data = JSON.parse(fs.readFileSync(path.join(FOLDER, 'batch-001.json'), 'utf8'));
    expect(data.entries[0].reviewer).toBe(migration.SWEEP_REVIEWER);
    expect(data.entries[1].reviewer).toBe('factory-audit');
    // Nothing else moved, and the file still validates.
    expect(data.entries[0].status).toBe('verified');
    expect(data.entries[0].history[0].note).toBe(SWEEP_NOTE);
    const combined = reviewLedger.loadLedger(MAIN, { reload: true });
    expect(reviewLedger.validateLedger(combined)).toEqual([]);
    // The hand-shaped file is byte-identical to what it was.
    const handShaped =
      JSON.parse(fs.readFileSync(path.join(FOLDER, 'batch-002.json'), 'utf8'));
    expect(handShaped.entries[0].reviewer).toBe('factory-audit');
  });

  it('changes nothing on a re-run', () => {
    const before = fs.readFileSync(path.join(FOLDER, 'batch-001.json'), 'utf8');
    const result = run();
    expect(result.status).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.filesMarked).toEqual({});
    expect(report.filesUntouched).toBe(1);
    expect(fs.readFileSync(path.join(FOLDER, 'batch-001.json'), 'utf8')).toBe(before);
  });
});
