#!/usr/bin/env node
'use strict';

// The #1456 migration. review-sweep.js check used to identify the sweep's
// own ledger entries by a prefix in their latest history note's text
// ("sweep verdict (backend/scripts/review-sweep.js..."), the only marker the
// sweep batches merged by PR #1454 carried. A note prefix is a convention,
// not a fact: check now reads the explicit `reviewer: "review-sweep"` field
// the scanner writes on every entry it emits, and this script back-fills
// that field onto the already-merged sweep batches (045-162).
//
// For every numbered batch file of the ledger's folder it marks each entry
// whose latest history note opens with the sweep's former note prefix -- the
// same rule check applied until #1456, so the set of entries check
// re-judges mechanically is unchanged. Nothing else moves: statuses, notes,
// histories, wrapper fields and formatting stay byte-identical, because each
// rewritten file is re-rendered through review-sweep.js's own
// renderBatchFile -- the function that wrote it -- and a file the renderer
// cannot reproduce byte-for-byte (a hand-shaped file) is skipped untouched,
// so nothing is hand-edited and no hand batch can be re-marked by a copied
// note wording.
//
// Idempotent: an entry already carrying the field is left alone, a file with
// no marks is not written. Hand batches (001-044) hold no sweep-verdict
// note, so they are only read.
//
//   node backend/scripts/mark-sweep-entries.js [--ledger <main-file>]
//
// Exit 0 when every file was either marked, untouched or skipped with a
// reason; 2 on a usage error.

const fs = require('fs');
const path = require('path');

const reviewLedger = require('../src/services/reviewLedger');
const { numberedBatchFiles } = require('./review-batch');
const { renderBatchFile, SWEEP_REVIEWER } = require('./review-sweep');

// The note prefix check matched until #1456 -- the migration's identity
// oracle, and the fact the README's audit section records. The notes
// themselves are unchanged by this migration: they stay evidence.
const MIGRATION_NOTE_PREFIX = 'sweep verdict (backend/scripts/review-sweep.js';

/**
 * Parses the command line. Returns { ledger, errors }; errors is non-empty
 * when the invocation is malformed.
 *
 * @param {string[]} argv process.argv.slice(2)
 */
function parseArgs(argv) {
  const args = { ledger: null, errors: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--ledger') {
      const value = argv[i + 1];
      i += 1;
      if (typeof value !== 'string' || value.trim() === '') args.errors.push('--ledger needs a value');
      else args.ledger = value;
    } else {
      args.errors.push(`unexpected argument ${JSON.stringify(argv[i])}`);
    }
  }
  return args;
}

/**
 * Whether the entry is one the sweep wrote under the former rule: its latest
 * history note opens with the sweep's former note prefix. Marks it by
 * setting the entry-level `reviewer` to SWEEP_REVIEWER, in place, keeping
 * every other field and the key order. Returns whether it changed.
 *
 * @param {unknown} entry
 * @returns {boolean}
 */
function markEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  const history = Array.isArray(entry.history) ? entry.history : [];
  const last = history[history.length - 1];
  if (!last || typeof last.note !== 'string' || !last.note.startsWith(MIGRATION_NOTE_PREFIX)) {
    return false;
  }
  if (entry.reviewer === SWEEP_REVIEWER) return false;
  entry.reviewer = SWEEP_REVIEWER;
  return true;
}

/**
 * Whether renderBatchFile reproduces the file byte-for-byte from its parsed
 * form -- the proof the scanner's own writer produced it, so re-rendering it
 * with the marks applied changes nothing but the marks. Line endings are
 * normalised first: the renderer writes LF, and a Windows checkout
 * (core.autocrlf) holds the same file as CRLF in the working tree, so the
 * bytes on disk differ from the renderer's output without meaning the file
 * was edited by hand.
 *
 * @param {string} originalBody the file's text on disk
 * @param {object} data the parsed file
 * @returns {boolean}
 */
function isScannerWritten(originalBody, data) {
  const asWritten = renderBatchFile({
    batch: data.batch,
    reviewer: data.reviewer,
    reviewedAt: data.reviewedAt,
    reviewNote: data._review,
    entries: data.entries,
    lastIdentityKey: data.lastIdentityKey
  });
  const newline = (text) => text.replace(/\r\n/g, '\n');
  return newline(asWritten) === newline(originalBody);
}

function main(argv) {
  const args = parseArgs(argv);
  if (args.errors.length > 0) {
    for (const error of args.errors) console.error(`mark-sweep-entries: ${error}`);
    process.exitCode = 2;
    return;
  }
  const mainFile = path.resolve(args.ledger || reviewLedger.ledgerFile());
  const folder = reviewLedger.batchDirFor(mainFile);
  const report = { ledger: mainFile, filesRead: 0, filesMarked: {}, entriesMarked: 0, filesUntouched: 0, filesSkipped: {} };
  // numberedBatchFiles is the loader's own numbering filter, so a file it
  // skips (a worksheet, a stray .json) is never reported as read here.
  for (const file of numberedBatchFiles(folder)) {
    const name = path.basename(file.file);
    report.filesRead += 1;
    let originalBody;
    let data;
    try {
      originalBody = fs.readFileSync(file.file, 'utf8');
      data = JSON.parse(originalBody);
    } catch (error) {
      report.filesSkipped[name] = `unreadable: ${error.message}`;
      continue;
    }
    if (!isScannerWritten(originalBody, data)) {
      report.filesSkipped[name] = 'not byte-identical to the scanner renderer output; left untouched';
      continue;
    }
    let marked = 0;
    for (const entry of data.entries) if (markEntry(entry)) marked += 1;
    if (marked === 0) {
      report.filesUntouched += 1;
      continue;
    }
    fs.writeFileSync(
      file.file,
      renderBatchFile({
        batch: data.batch,
        reviewer: data.reviewer,
        reviewedAt: data.reviewedAt,
        reviewNote: data._review,
        entries: data.entries,
        lastIdentityKey: data.lastIdentityKey
      }),
      'utf8'
    );
    report.filesMarked[name] = marked;
    report.entriesMarked += marked;
  }
  console.log(JSON.stringify(report, null, 2));
}

module.exports = {
  MIGRATION_NOTE_PREFIX,
  SWEEP_REVIEWER,
  parseArgs,
  markEntry,
  isScannerWritten
};

if (require.main === module) main(process.argv.slice(2));
