const fs = require('fs');
const path = require('path');

const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

// Issue #1415: batch-008's guide entry for 'Money making guide/Generating
// compost with a compost mound familiar' (pageId 899155) stayed verified
// although the page's SECOND balanced {{Mmgtable}} block (the tabbed page's
// Ironman variant table) carries |Exclude = Yes, filing the page under
// Category: Obsolete money making guides. Every audit's Exclude check — and
// services/wiki.js fetchGuidePage itself — reads only the FIRST balanced
// block, whose table (Version: Normal account) carries no Exclude and whose
// parsed fields the recorded guideContentFingerprint hashes, so the entry
// passed the apply gate forever and no banner scan saw anything either.
//
// Batch-006's rule (issue #1316), applied to batches 001-005 by PR #1410, is
// page-scoped: a money-making guide whose page's Mmgtable carries Exclude is
// outdated, not verified — so the page-wide guide entry (version null) is
// outdated whatever its sibling variant's own table says. (The page's
// Normal-account method row is batch-032's own decision and stays untouched
// here; method-side hits are issue #1411's territory.)
//
// The data file is the shipped ledger, so this suite reads it directly — no
// database, no network (the live premise was confirmed by a one-off manual
// scan dated 2026-12-28: 2 balanced Mmgtable blocks, Exclude = Yes on the
// second, no top-of-page maintenance banner).

const BATCH_FILE = path.join(__dirname, '..', 'src', 'data', 'method-reviews', 'batch-008.json');
const PAGE = 'Money making guide/Generating compost with a compost mound familiar';
const PAGE_ID = 899155;
const REVISION_DATE = '2026-12-28';
// The fingerprint the audit recorded for the guide's reviewed content (the
// first block's parsed fields): the revision must not re-key it.
const FINGERPRINT = 2105637106;
// The audit's own verified note, kept verbatim as the history's first entry.
const AUDIT_NOTE =
  'page re-read live (runescape.wiki): page id, activity name, category, members flag, ' +
  'stated profit/hour, requirements and description equal the stored row; the recomputed ' +
  'source fingerprint equals the recorded one and the live wikitext is byte-identical to ' +
  'the stored copy, so the page neither redirects nor has moved since the harvest';

const batch = JSON.parse(fs.readFileSync(BATCH_FILE, 'utf8'));

describe('batch-008 after the issue #1415 revision', () => {
  const entry = batch.entries.find(
    (candidate) => candidate.kind === 'guide' && candidate.identity && candidate.identity.pageId === PAGE_ID
  );

  test('holds exactly one entry for the compost mound familiar page', () => {
    const hits = batch.entries.filter(
      (candidate) =>
        candidate.identity && candidate.identity.pageId === PAGE_ID &&
        candidate.identity.page === PAGE
    );
    expect(hits).toHaveLength(1);
    expect(entry.identity).toEqual({ game: 'rs3', page: PAGE, version: null, pageId: PAGE_ID });
  });

  test('the guide entry is outdated on the wiki Exclude flag, not verified', () => {
    // The bug: the entry was shipped verified while the page's second
    // Mmgtable carries |Exclude = Yes. This is the assertion that bites.
    expect(entry.status).toBe('outdated');
    expect(entry.reviewer).toBeNull();
    expect(entry.reviewedAt).toBe(REVISION_DATE);
    expect(entry.reason).toBe(
      'The wiki\'s money-making guide table marks this guide Exclude (Category: Obsolete money making guides).'
    );
    // The revision re-records only the decision: identity and the reviewed
    // source state stay the audit's own.
    expect(entry.wikiRevisionId).toBe(FINGERPRINT);
    expect(entry.duplicateOf).toBeNull();
  });

  test('the history keeps the audit\'s verified entry and gains the revision note', () => {
    expect(entry.history).toHaveLength(2);
    expect(entry.history[0]).toEqual({
      status: 'verified',
      at: REVISION_DATE,
      by: 'factory-audit',
      note: AUDIT_NOTE
    });
    const note = entry.history[1].note;
    expect(entry.history[1]).toMatchObject({
      status: 'outdated',
      at: REVISION_DATE,
      by: 'factory-audit'
    });
    // The revision note says why: the scan read every balanced block, the
    // second one (the Ironman variant's table) carries the flag, and the
    // first-block-only check is why the audit missed it.
    expect(note).toContain('#1415');
    expect(note).toContain('Exclude = Yes');
    expect(note).toContain('second');
    expect(note).toContain('Ironman');
    expect(note).toContain('Category: Obsolete money making guides');
    expect(note).toContain('fetchGuidePage');
  });

  test('every other entry of the batch is untouched by the revision', () => {
    expect(batch.entries).toHaveLength(30);
    // The revision is the only multi-step history in the file: the other 29
    // entries keep the audit's own single-entry histories, so the flip moved
    // exactly one decision.
    const revised = batch.entries.filter((candidate) => candidate.history.length !== 1);
    expect(revised).toEqual([entry]);
    // The audit's counts move by exactly this one entry: 20 verified - 1 and
    // 10 outdated + 1.
    const counts = batch.entries.reduce((acc, candidate) => {
      acc[candidate.status] += 1;
      return acc;
    }, { verified: 0, outdated: 0, duplicate: 0, unreviewed: 0 });
    expect(counts).toEqual({ verified: 19, outdated: 11, duplicate: 0, unreviewed: 0 });
    // The batch header is the audit's own; a revision appends to _review.
    expect(batch.batch).toBe(8);
    expect(batch.reviewer).toBe('factory-audit');
    expect(batch.reviewedAt).toBe(REVISION_DATE);
    expect(batch._review).toContain('#1334'); // the re-key paragraph is kept
    expect(batch._review).toContain('#1415'); // and the revision paragraph gained
  });
});
