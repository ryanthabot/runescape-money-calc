#!/usr/bin/env node
'use strict';

// The Goal 2 full audit's fast path (issue #1444). The audit's own procedure
// (README, "The wiki content audit") reviews about 30 entries per pull
// request against its wiki pages by hand; this script sweeps the same rows
// the same way in one pass, through the app's own wiki client and its
// politeness budget, and emits the wrapper-shaped batch files
// (backend/src/data/method-reviews/batch-<n>.json) that finish the audit.
// The classification rules are the audit's, unchanged:
//
//   - A page tagged with a wiki maintenance flag -- {{Obsolete}},
//     {{Outdated}}, {{Cleanup}}, {{Under construction}}, {{Incomplete}} or
//     {{Rfd}} -- files its rows outdated, with the flag quoted (the #1411
//     sweep rule; the batch-006 Cleanup precedent).
//   - A page whose {{Mmgtable}} block carries Exclude = Yes files its rows
//     outdated: the wiki itself excludes the method and files the page under
//     obsolete money-making guides (the batch-006/008 rule; every balanced
//     block is read, not only the first -- the tabbed-page revision, issue
//     #1415; the census walks past an invocation that never closes and
//     records it, issue #1459, so a malformed opening never blinds the sweep
//     to a block below it). {{MMGWarning}} alone is the wiki's risk caution, not a
//     maintenance flag: the row stays verified with the caution quoted (the
//     MMGWarning-alone rule).
//   - A page listed in the live Category:Obsolete money making guides with
//     no Exclude block rides the price branch: Template:Mmgtable files a page
//     there whenever its computed profit is not above zero as well as when
//     Exclude is set, so the listing is the price fact the app computes live,
//     and the row stays verified with the rendered stated figure recorded
//     (the batch-018 precedent). A listed page with no Exclude and a rendered
//     stated profit above zero is an unexplained listing: the row cannot
//     stand verified and files outdated.
//   - A page the wiki answers as missing files its rows outdated (pages that
//     are gone are one of the vision's out-of-date signals). A redirect is
//     not a problem: the canonical page is intact and only the title moved.
//
// Commands:
//
//   node backend/scripts/review-sweep.js scan [--out <dir>] [--size 30]
//        [--from <n>] [--exclude <file>] [--cache <file>] [--report <file>]
//
//     Sweeps every wiki-sourced row in the data directory (the same rows
//     review-batch.js lists, over a scratch RS_CALC_DATA_DIR built by hand
//     per the README's step 1) against its live wiki page: one resolveTitles
//     pass in batches of 50, then one raw-wikitext read per page through
//     services/wiki.js (the shared 5-requests-per-second politeness budget),
//     a byte-level census of every balanced template invocation for the six
//     flag words and of every balanced Mmgtable block for Exclude -- an
//     invocation that never closes is skipped and recorded (the page, the
//     position, the raw text up to a bounded length) in the scan report,
//     the census continuing past it to the end of the wikitext (issue
//     #1459), the live
//     category membership, and the rendered stated profit of the listed
//     pages. It then emits wrapper-shaped batch files for the rows the
//     shipped batches do not already own: the first --size rows after the
//     previous merged batch's boundary (the same ownership pin review-batch.js
//     applies, issue #1439), identityKeys named in --exclude skipped (the
//     in-flight batch pull requests' rows), one entry per row in the audit
//     list's order, each file recording its lastIdentityKey. A page the wiki
//     client cannot read stops the emission there (the rows behind it stay
//     unreviewed and are reported): a batch whose range held an unreviewed
//     row would fail review-batch.js validate --shipped. Nothing is written
//     outside --out and the cache/report files.
//
//   node backend/scripts/review-sweep.js check [--cache <file>]
//
//     The acceptance re-run: loads the shipped ledger (the main file plus
//     every batch file in the folder, the emitted ones included), validates
//     it holds together, and re-checks every `verified` entry against the
//     live page census. It fails -- exit 1, each violation named -- when a
//     verified row's page now carries a maintenance flag, an Exclude block,
//     an unexplained obsolete-category listing, or is gone or unreadable --
//     the last two whatever status wrote the entry, a hand review included:
//     a hand review of a page that no longer exists (or cannot be read) no
//     longer describes anything (issue #1455). A hand-verified entry whose
//     page still exists but carries one of the content marks keeps the hand
//     review standing: the disagreement is reported in the check report's
//     `handReviewStanding` list, never a violation and never a flip -- the
//     hand review stands until a hand review changes it. Only a status the
//     hand review stands until a hand review changes it. Only a status the
//     sweep itself wrote is re-judged mechanically: every entry the scan
//     emits carries `reviewer: "review-sweep"` (SWEEP_REVIEWER below,
//     issue #1456), and check identifies its own entries by that field
//     alone -- never by the history notes' text, which is evidence and can
//     be edited or echoed by a hand review.
//     The scan's --cache file is reused when given, and the re-run is then
//     offline: the recorded page states are the only evidence, and a
//     verified entry whose page the cache does not hold is named in the
//     report's `unchecked` list with a non-zero exit -- never fetched live,
//     never passed silently. A cache file that does not read leaves the live
//     run, the same answer an unreadable cache gets in the scan.
//
//   node backend/scripts/review-sweep.js compare [--report <file>]
//        [--cache <file>]
//
//     The field-by-field re-read the hand batches did against their
//     worksheet rows and the sweep's one-pass verification narrowed away
//     (issue #1458). For every sweep-verified METHOD entry in the combined
//     shipped ledger -- a status the sweep itself wrote; recipes, guides and
//     hand-written reviews are out of scope -- it finds the stored row in
//     the data directory through the review ledger's own matching, re-reads
//     the page live through the Bucket client the methods harvest itself
//     reads (one request per page under the shared politeness budget, the
//     identifying User-Agent, a previous run's rows reused from the --cache
//     file), and compares the stored row against the page field by field:
//     the page id (the row's own and the ledger identity's, a redirect's
//     target named beside it), the name, the category, the members flag, the
//     stated profit and the requirements -- the page side re-derived through
//     the harvest's own pure parsers, so both sides of every comparison are
//     the same derivation. A page that answers missing, a page read that
//     fails, a stored row the data directory no longer holds, and every
//     field disagreement land in the report as drift -- a queue for a hand
//     review. Nothing is flipped and no ledger file is written: the only
//     writes are the --report and --cache files, and a hand or sweep status
//     is never changed by a comparison. Exit 0 when the run completed
//     (drift is reported, not gated), 2 on a usage or load error.
//
// The scan writes no entry it cannot evidence: a verified entry carries the
// row's fresh fingerprint (the harvest's own wiki_revision_id) and the page
// census that justifies it; an outdated entry quotes the flag or the Exclude
// block or the category fact. Every row the emission does not cover is
// reported with the batch whose range owns it, so nothing is silently
// dropped.
//
// The pure parts (normalizeTemplateName, censusWikitext, pageVerdict,
// rowIdentity, buildEntry, buildReason, buildHistoryNote, renderBatchFile,
// buildReviewNote, parseArgs, chainStart, nextChunk, sweepWroteStatus,
// storedNameBase, deriveMmgRowFields, compareStoredRow) are exported for
// backend/test/reviewSweep.test.js and backend/test/reviewSweepCompare.test.js;
// requiring this file runs nothing.

const fs = require('fs');
const path = require('path');

const reviewLedger = require('../src/services/reviewLedger');
const wiki = require('../src/services/wiki');
// compare re-reads each page through the Bucket client the methods harvest
// itself reads -- the page side of its comparison must come from the same
// source the stored row came from, not from a second parser.
const wikiBucket = require('../src/services/wikiBucket');
const {
  MMG_SELECT,
  parseJsonColumn,
  toNumber,
  toMembersFlag,
  parseMmgRequirements,
  mapCategory,
  canonicalJson
} = require('../src/services/wikiHarvest');
const {
  DEFAULT_BATCH_SIZE,
  batchBoundary,
  compareRows,
  listRows,
  resolveDataDir,
  rowIdentityKey,
  batchRangeBounds,
  numberedBatchFiles
} = require('./review-batch');

const OBSOLETE_CATEGORY = 'Category:Obsolete money making guides';
// The six maintenance flags the audit reads (batch-044's census list, the
// #1411 sweep rule). Matched against normalized template names.
const FLAG_TEMPLATES = [
  'obsolete',
  'outdated',
  'cleanup',
  'under construction',
  'incomplete',
  'rfd'
];
// Byte-level backstop over the same words as template openings, so a flag
// the brace walk missed (a malformed or nested invocation) still surfaces.
// The word must end the name -- a pipe, brace or newline must follow -- so
// {{Outdated price}} and other prefixed templates never match.
const FLAG_BYTE_PATTERN =
  /\{\{\s*(?:Template:)?(obsolete|outdated|cleanup|under\s+construction|incomplete|rfd)\s*[\n|}]/i;
// The raw text a skipped invocation records, bounded: its opening is what
// names it, and an invocation that never closes runs to the end of the page.
const SKIPPED_INVOCATION_TEXT_LIMIT = 200;

// The explicit marker on every entry the scan emits: the entry-level
// `reviewer` field's value meaning "the standing status was written by this
// scanner" (issue #1456). `check` identifies the sweep's own entries by this
// field alone, so the identification is a fact on the entry, not a
// convention in its note text: a hand reviewer who writes a note that opens
// the same way is still hand, and editing a sweep entry's note changes
// nothing. A hand review that re-reviews a row the sweep owns writes its own
// reviewer into the field, which is what hands the row back to the
// hand-standing rule. The history record's `by` and the batch wrapper's
// `reviewer` keep the run's own reviewer (--reviewer, default
// "factory-audit"): they name who ran the sweep, as they do on a hand batch.
const SWEEP_REVIEWER = 'review-sweep';

const USAGE = `Usage:
  node backend/scripts/review-sweep.js scan [--out <dir>] [--size 30] [--from <n>]
        [--exclude <file>] [--cache <file>] [--report <file>] [--reviewer <name>]
  node backend/scripts/review-sweep.js check [--cache <file>]
  node backend/scripts/review-sweep.js compare [--report <file>] [--cache <file>]

The data directory comes from RS_CALC_DATA_DIR; build it by hand first per
README step 1 (a methods harvest and a guides sync on a scratch directory).
An unset RS_CALC_DATA_DIR refuses to run instead of falling through to the
default directory - the app's real database; RS_CALC_ALLOW_DEFAULT_DATA_DIR=1
marks a default-directory run as deliberate (issue #1490). The scan never
writes outside --out and
the cache/report files; check writes nothing; compare writes only its
--report and --cache files.

  scan     Sweep every wiki-sourced row against its live wiki page and emit
           the wrapper-shaped batch files that finish the audit, chained from
           the previous merged batch's boundary (default: the first batch
           number the shipped folder does not hold).
  check    Re-run the sweep over the combined shipped ledger: every verified
           entry must sit on a page with no maintenance flag, no Exclude
           block and no unexplained obsolete-category listing, and the page
           must still exist and be readable -- a gone or unreadable page
           violates whatever status wrote the entry, a hand review included.
           A status a hand batch wrote stands over the scanner on a page that
           still exists: a mechanical disagreement with one is named in the
           report's handReviewStanding list, never a violation. The sweep's
           own entries are the ones whose "reviewer" field reads
           "review-sweep"; check reads that field alone, never note text.
           Over --cache the re-run is offline, and a verified entry whose
           page the cache does not hold is named in the report's unchecked
           list. Exit 0 clean, 1 with violations or unchecked entries named,
           2 on a usage error.
  compare  Re-read every sweep-verified method entry's page live and compare
           the stored row against it field by field (page id, name, category,
           members, stated profit, requirements; recipes and hand-written
           reviews out of scope). Drifted rows are reported for a hand
           review -- never flipped, no ledger file written. Exit 0 when the
           run completed, 2 on a usage or load error.`;

// --- Argument parsing (pure) -------------------------------------------------

function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}

function parseIntFlag(value) {
  if (typeof value !== 'string' || value.trim() === '') return NaN;
  return Number(value);
}

/**
 * Parses the command line for either command. Returns { command, out, size,
 * from, exclude, cache, report, reviewer, errors }; errors is non-empty when
 * the invocation is malformed.
 *
 * @param {string[]} argv process.argv.slice(2)
 */
function parseArgs(argv) {
  const args = {
    command: null,
    out: null,
    size: DEFAULT_BATCH_SIZE,
    from: null,
    exclude: null,
    cache: null,
    report: null,
    reviewer: 'factory-audit',
    errors: []
  };
  const [first] = argv;
  if (first === '--help' || first === '-h') {
    args.help = true;
    return args;
  }
  if (first !== 'scan' && first !== 'check' && first !== 'compare') {
    args.errors.push(`unknown command ${JSON.stringify(first ?? '')}; expected scan, check or compare`);
    return args;
  }
  args.command = first;

  const valueFlags = {
    '--out': 'out',
    '--size': 'size',
    '--from': 'from',
    '--exclude': 'exclude',
    '--cache': 'cache',
    '--report': 'report',
    '--reviewer': 'reviewer'
  };
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    const key = valueFlags[arg];
    if (key) {
      const value = argv[i + 1];
      i += 1;
      if (key === 'size' || key === 'from') {
        const n = parseIntFlag(value);
        if (!isPositiveInteger(n)) args.errors.push(`${arg} must be a positive integer`);
        else args[key] = n;
      } else if (typeof value !== 'string' || value.trim() === '') {
        args.errors.push(`${arg} needs a value`);
      } else {
        args[key] = value;
      }
    } else {
      args.errors.push(`unexpected argument ${JSON.stringify(arg)}`);
    }
  }
  return args;
}

// --- Page census (pure) ------------------------------------------------------

// A template invocation's name, the way the census compares it: the text
// after the opening braces (an optional Template: namespace dropped), up to
// the first pipe, brace or newline, lowercased with whitespace collapsed.
function normalizeTemplateName(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/^Template:/i, '')
    .split(/[|\n<}]/)[0]
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

// Reads one balanced {{...}} invocation's top-level |name = value| pairs --
// the same brace and bracket discipline extractTemplateParams applies to the
// first Mmgtable of a page, here over a caller-chosen slice.
function parseTemplateParams(body) {
  const params = {};
  for (const part of wiki.splitTopLevel(body, '|')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    if (key && params[key] === undefined) {
      params[key] = part.slice(eq + 1).trim();
    }
  }
  return params;
}

/**
 * The page census: every balanced template invocation on the page, the six
 * maintenance flags among them (census plus the byte-level backstop), every
 * balanced {{Mmgtable}} / {{Mmgtable recurring}} block with its Exclude
 * verdict, and every {{MMGWarning}} with its quoted caution. An invocation
 * that never closes is skipped and recorded in `skipped` (its position and
 * raw text, bounded), the walk continuing past its opening braces to the end
 * of the wikitext, so every well-formed block after it is still classified
 * (issue #1459: the census used to stop at the first unbalanced `{{`).
 * Pure.
 *
 * @param {string} wikitext
 * @returns {{ invocations: number, flags: Array<{name: string, invocation: string}>,
 *   flagByteHits: string[], mmgBlocks: Array<{exclude: boolean}>,
 *   excludeBlocks: string[], mmgWarnings: string[],
 *   skipped: Array<{position: number, text: string}> }}
 */
function censusWikitext(wikitext) {
  const result = {
    invocations: 0,
    flags: [],
    flagByteHits: [],
    mmgBlocks: [],
    excludeBlocks: [],
    mmgWarnings: [],
    skipped: []
  };
  if (typeof wikitext !== 'string' || wikitext === '') return result;

  const seenFlagNames = new Set();
  let i = 0;
  while (i < wikitext.length - 1) {
    if (wikitext[i] === '{' && wikitext[i + 1] === '{') {
      const openIndex = i;
      const closeIndex = wiki.findBalancedEnd(wikitext, openIndex);
      if (closeIndex < 0) {
        // An invocation that never closes (issue #1459): record its opening
        // bounded and keep walking past it -- the census used to stop here,
        // classifying everything below the malformed opening on nothing.
        result.skipped.push({
          position: openIndex,
          text: wikitext.slice(openIndex, openIndex + SKIPPED_INVOCATION_TEXT_LIMIT)
        });
        i = openIndex + 2;
        continue;
      }
      const whole = wikitext.slice(openIndex, closeIndex);
      // Store the invocation bounded: a page's Mmgtable block can be tens of
      // kilobytes, and the census (and the cache file that records it) needs
      // the flag's name and its opening, not the whole table body.
      const invocation = whole.length > 2000 ? whole.slice(0, 2000) + ' …' : whole;
      const name = normalizeTemplateName(whole.slice(2));
      result.invocations += 1;
      if (FLAG_TEMPLATES.includes(name) && !seenFlagNames.has(name)) {
        seenFlagNames.add(name);
        result.flags.push({ name, invocation });
      }
      if (/^mmgtable( recurring)?$/.test(name)) {
        // Drop the opening braces and the template name itself, exactly the
        // way extractTemplateParams delimits the body. The balanced slice
        // still carries the whole block: only the stored quote is bounded.
        const startMatch = /\{\{\s*Mmgtable(\s+recurring)?\s*[\n|]/i.exec(whole);
        const body = startMatch
          ? whole.slice(2, whole.length - 2).slice(startMatch[0].length - 2)
          : '';
        const params = parseTemplateParams(body);
        const exclude = Object.keys(params).some(
          (key) => key === 'exclude' && String(params[key]).trim().toLowerCase() === 'yes'
        );
        result.mmgBlocks.push({ exclude });
        if (exclude) result.excludeBlocks.push(invocation);
      }
      if (name === 'mmgwarning') {
        result.mmgWarnings.push(invocation);
      }
      i = closeIndex;
      continue;
    }
    i += 1;
  }

  const byte = FLAG_BYTE_PATTERN.exec(wikitext);
  if (byte) {
    result.flagByteHits.push(byte[1].replace(/\s+/g, ' ').toLowerCase());
  }
  return result;
}

/**
 * The page-grain verdict the audit's rules produce from a census: flagged
 * beats an Exclude block, an Exclude block beats a listed page's price
 * branch, and a listed page where every rendered table states a readable
 * profit above zero, with no Exclude block, is an unexplained listing.
 * `renderedProfits` holds every rendered table's Profit figure in table
 * order (null where a table renders no readable figure).
 *
 * @param {ReturnType<censusWikitext>} census
 * @param {{ listed?: boolean, renderedProfits?: Array<number|null> }} live
 */
function pageVerdict(census, { listed = false, renderedProfits = [] } = {}) {
  if (census.flags.length > 0 || census.flagByteHits.length > 0) return 'flagged';
  if (census.excludeBlocks.length > 0) return 'exclude';
  if (listed) {
    const readable = renderedProfits.filter((value) => typeof value === 'number');
    if (readable.length > 0 && readable.length === renderedProfits.length && readable.every((value) => value > 0)) {
      return 'listed-unexplained';
    }
    return 'listed-price';
  }
  return 'clean';
}

// --- Rows and entries --------------------------------------------------------

// The identity object a ledger entry spells for an audit row: the same
// fields review-batch.js's rowIdentityKey derives its key from (a whole-page
// version spelled null, a repeated label's later row or a label-less row
// named by its variantKey, a guide with neither).
function rowIdentity(row, pageId) {
  const identity = { game: 'rs3', page: row.page, version: row.version == null ? null : String(row.version) };
  if (row.pageId != null || pageId != null) {
    const resolved = pageId != null ? pageId : row.pageId;
    if (isPositiveInteger(resolved)) identity.pageId = resolved;
  }
  if (
    row.kind !== 'guide' &&
    typeof row.variantKey === 'string' &&
    row.variantKey.trim() !== '' &&
    row.variantKey.trim() !== (row.version == null ? '' : String(row.version))
  ) {
    identity.variantKey = row.variantKey.trim();
  }
  return identity;
}

// The trimmed quote a note carries: long invocations are cut at 400 code
// units so a batch file stays readable.
function quoteInvocation(invocation) {
  const text = String(invocation).replace(/\s+/g, ' ').trim();
  return text.length > 400 ? text.slice(0, 400) + ' …' : text;
}

/**
 * The `outdated` reason a verdict produces, quoting its evidence.
 *
 * @param {string} verdict a pageVerdict result (flagged, exclude,
 *   listed-unexplained) or 'missing'
 */
function buildReason(verdict, { census, renderedProfits } = {}) {
  if (verdict === 'missing') {
    return 'The wiki answers the page as missing: the page is gone, one of the vision out-of-date signals, so the row cannot stand verified.';
  }
  if (verdict === 'flagged') {
    const flag = census.flags[0];
    const quoted = flag ? quoteInvocation(flag.invocation) : `a flag word (${census.flagByteHits.join(', ')})`;
    return `The wiki tags the page with a maintenance flag (${quoted}): the wiki itself marks the page's content unfinished or disputed, so the stored row cannot stand verified (the #1411 sweep rule).`;
  }
  if (verdict === 'exclude') {
    return `The page's {{Mmgtable}} block carries Exclude = Yes (${census.excludeBlocks.length} of ${census.mmgBlocks.length} block(s)) and the page is filed under ${OBSOLETE_CATEGORY}: the wiki itself excludes the method (the batch-006 rule).`;
  }
  if (verdict === 'listed-unexplained') {
    const figures = (renderedProfits || []).map((value) => (typeof value === 'number' ? value : 'no readable figure')).join(', ');
    return `The page is listed in ${OBSOLETE_CATEGORY} with no Exclude block and every one of its ${(renderedProfits || []).length} rendered tables states a profit above zero (${figures} gp/hour): the listing is unexplained, so the row cannot stand verified.`;
  }
  throw new Error(`buildReason: verdict ${JSON.stringify(verdict)} produces no reason`);
}

/**
 * The history note a verdict produces: the evidence the sweep saw, in the
 * shape the audit's hand-written notes use.
 */
function buildHistoryNote(verdict, { census, listed = false, renderedProfits = [], redirect = null } = {}) {
  const parts = [];
  parts.push(
    'sweep verdict (backend/scripts/review-sweep.js, runescape.wiki read live through services/wiki.js under the shared politeness budget):'
  );
  if (redirect) {
    parts.push(`the stored title redirects to ${JSON.stringify(redirect)} (canonical page intact, links follow it)`);
  }
  if (verdict === 'missing') {
    parts.push('the wiki API answers the page as missing');
    return parts.join(' ');
  }
  parts.push(
    `every balanced template invocation on the page censused (${census.invocations} invocations) for the six maintenance flags {{Obsolete}}, {{Outdated}}, {{Cleanup}}, {{Under construction}}, {{Incomplete}}, {{Rfd}} plus the byte-level backstop`
  );
  if (Array.isArray(census.skipped) && census.skipped.length > 0) {
    const first = census.skipped[0];
    parts.push(
      `${census.skipped.length} malformed invocation(s) never closed and were skipped with the census continuing past them (first at position ${first.position}: ${quoteInvocation(first.text)})`
    );
  }
  if (verdict === 'flagged') {
    const flag = census.flags[0];
    if (flag) parts.push(`the page carries ${quoteInvocation(flag.invocation)} - a wiki maintenance flag`);
    else parts.push(`the byte-level scan finds a flag word (${census.flagByteHits.join(', ')}) in a template opening`);
  } else {
    parts.push('no maintenance flag on the page');
  }
  parts.push(
    `${census.mmgBlocks.length} balanced {{Mmgtable}}/{{Mmgtable recurring}} block(s) censused${census.excludeBlocks.length > 0 ? `, ${census.excludeBlocks.length} carrying Exclude = Yes (${quoteInvocation(census.excludeBlocks[0])})` : ', none carrying Exclude'}`
  );
  if (verdict === 'exclude') {
    parts.push(`the page is filed under ${OBSOLETE_CATEGORY}, so the rows are outdated per the batch-006 rule`);
  } else if (listed) {
    const figures = renderedProfits.map((value) => (typeof value === 'number' ? value : 'no readable figure'));
    const readable = renderedProfits.filter((value) => typeof value === 'number');
    parts.push(
      `the page is listed in ${OBSOLETE_CATEGORY}, but no block carries Exclude and Template:Mmgtable also files pages whose computed profit is not above zero - the rendered stated profits across the page's ${renderedProfits.length} table(s) are ${figures.join(', ')} gp/hour${
        readable.length < renderedProfits.length || readable.length === 0
          ? ' (a table that renders no readable stated profit is itself not above zero, so the listing is the price fact)'
          : ''
      }, so the listing is the price fact the app computes live (the batch-018 precedent)`
    );
  }
  if (census.mmgWarnings.length > 0) {
    parts.push(
      `the page carries ${quoteInvocation(census.mmgWarnings[0])} - the wiki's risk caution, not a maintenance flag (the MMGWarning-alone rule)`
    );
  }
  if (verdict === 'clean' || verdict === 'listed-price') {
    parts.push('the row stays verified with the fresh harvest fingerprint recorded in wikiRevisionId');
  } else {
    parts.push('the row is flipped to outdated with the evidence quoted');
  }
  return parts.join('; ');
}

/**
 * The ledger entry for one swept row. `row` is an audit list row (the
 * review-batch.js listRows shape); `state` carries the page census and the
 * live facts; `today` is the reviewedAt day. A row with no positive
 * fingerprint cannot be verified -- the caller filters those out first.
 *
 * The entry-level `reviewer` is always SWEEP_REVIEWER -- the explicit marker
 * check identifies the sweep by (issue #1456); the run's own reviewer goes
 * on the history record's `by` and the batch wrapper, as on a hand batch.
 *
 * @returns {{ kind: string, identity: object, status: string, reviewer: string,
 *   reviewedAt: string, wikiRevisionId: number, reason: string|null,
 *   duplicateOf: null, history: Array }}
 */
function buildEntry(row, state, { reviewer, today }) {
  const verdict = state.verdict;
  const status = verdict === 'clean' || verdict === 'listed-price' ? 'verified' : 'outdated';
  const entry = {
    kind: row.kind,
    identity: rowIdentity(row, state.pageId),
    status,
    reviewer: SWEEP_REVIEWER,
    reviewedAt: today,
    wikiRevisionId: row.wikiRevisionId,
    reason: status === 'outdated' ? buildReason(verdict, state) : null,
    duplicateOf: null,
    history: [
      {
        status,
        at: today,
        by: reviewer,
        note: buildHistoryNote(verdict, state)
      }
    ]
  };
  return entry;
}

// --- Batch file rendering ----------------------------------------------------

/**
 * The wrapper shape on disk: the header fields, the entries one per line in
 * the worksheet's order, the recorded lastIdentityKey last.
 */
function renderBatchFile({ batch, reviewer, reviewedAt, reviewNote, entries, lastIdentityKey }) {
  let out = '{\n';
  out += `  "batch": ${JSON.stringify(batch)},\n`;
  out += `  "reviewer": ${JSON.stringify(reviewer)},\n`;
  out += `  "reviewedAt": ${JSON.stringify(reviewedAt)},\n`;
  out += `  "_review": ${JSON.stringify(reviewNote)},\n`;
  out += '  "entries": [\n';
  out += entries.map((entry) => '    ' + JSON.stringify(entry)).join(',\n');
  out += '\n  ]';
  if (typeof lastIdentityKey === 'string' && lastIdentityKey !== '') {
    out += `,\n  "lastIdentityKey": ${JSON.stringify(lastIdentityKey)}\n`;
  } else {
    out += '\n';
  }
  out += '}\n';
  return out;
}

// The UTC day the sweep ran, the ledger's reviewedAt grain.
function utcToday() {
  return new Date().toISOString().slice(0, 10);
}

// --- Emission chaining (pure) ------------------------------------------------

/**
 * Where the emission starts: the first batch number the shipped folder does
 * not hold, and the boundary it chains from -- the previous merged batch's
 * own end (its recorded lastIdentityKey when it pins one, else the greatest
 * identityKey among its entries), the same ownership pin review-batch.js
 * applies (issue #1439).
 *
 * @param {Array<{number: number, entries: unknown[], lastIdentityKey: string|null}>} folderFiles
 *   numberedBatchFiles(folder)'s result
 * @param {number} from the batch number to start at
 */
function chainStart(folderFiles, from) {
  const bounds = batchRangeBounds(folderFiles, from, null);
  return { batch: from, afterKey: bounds.afterKey };
}

/**
 * The next emission chunk: `size` rows strictly after `afterKey` whose
 * identityKeys are not excluded, ending before any hard stop. Returns the
 * rows, the chunk's end boundary (null when nothing is chunked), and the
 * start of what remains.
 *
 * @param {Array<object>} keyed rows with { row, key }
 * @param {string|null} afterKey
 * @param {number} size
 * @param {Set<string>} exclude identityKeys to skip (in-flight batches)
 * @param {Set<string>} stopAt identityKeys where the emission must stop
 *   (an unreadable page's rows)
 */
function nextChunk(keyed, afterKey, size, exclude, stopAt) {
  const rows = [];
  let lastKey = null;
  let stoppedAt = null;
  let i = 0;
  for (; i < keyed.length; i += 1) {
    const { row, key } = keyed[i];
    if (afterKey !== null && rowKeyCompare(key, afterKey) <= 0) continue;
    if (stopAt.has(key)) {
      stoppedAt = key;
      break;
    }
    if (exclude.has(key)) continue;
    if (rows.length >= size) break;
    rows.push({ row, key });
    lastKey = key;
  }
  return { rows, lastKey, stoppedAt, nextIndex: i };
}

// compareCodeUnits is review-batch's ordering through services; require it
// directly to keep the chunk walk's comparisons the list's own order.
const { compareCodeUnits } = require('../src/services/compareCodeUnits');
function rowKeyCompare(a, b) {
  return compareCodeUnits(a, b);
}

// --- Runtime: the sweep ------------------------------------------------------

// The script's own handle, deliberately not models/database's cached opener
// (its getDatabase() logs to stdout, which would corrupt the JSON output).
function openDatabase(dataDir) {
  const dbPath = path.join(dataDir, 'runescape_calc.db');
  if (!fs.existsSync(dbPath)) {
    throw new Error(
      `no database at ${dbPath}; run the methods harvest and the guides sync against this data directory first (README step 1)`
    );
  }
  const Database = require('better-sqlite3');
  return new Database(dbPath, { readonly: true });
}

// Every wiki-sourced row the ledger manages, whatever its review state --
// the sweep's own surface. Same row shape and order as review-batch's
// listRows, without the needs-review filter.
function allWikiRows(db) {
  const methods = db
    .prepare(
      `SELECT id, source, name, wiki_page, version, version_label, variant_label, variant_key,
              wiki_page_id, wiki_revision_id, review_status, review_reason
         FROM methods
        WHERE source IN ('wiki-mmg', 'wiki-recipe')
        ORDER BY id`
    )
    .all();
  const guides = db
    .prepare(
      `SELECT id, name, wiki_key, wiki_page_id, wiki_revision_id, review_status, review_reason
         FROM guides
        WHERE origin = 'wiki'
        ORDER BY id`
    )
    .all();
  const rows = [];
  for (const row of methods) {
    if (!row.wiki_page) continue;
    rows.push({
      table: 'methods',
      id: row.id,
      kind: row.source === 'wiki-recipe' ? 'recipe' : 'method',
      page: row.wiki_page,
      version: row.version != null || row.version_label != null || row.variant_label != null
        ? (row.version ?? row.version_label ?? row.variant_label)
        : null,
      variantKey: row.variant_key,
      pageId: row.wiki_page_id,
      wikiRevisionId: row.wiki_revision_id,
      title: row.name,
      reviewStatus: row.review_status,
      reviewReason: row.review_reason
    });
  }
  for (const row of guides) {
    if (!row.wiki_key) continue;
    rows.push({
      table: 'guides',
      id: row.id,
      kind: 'guide',
      page: row.wiki_key,
      version: null,
      variantKey: null,
      pageId: row.wiki_page_id,
      wikiRevisionId: row.wiki_revision_id,
      title: row.name,
      reviewStatus: row.review_status,
      reviewReason: row.review_reason
    });
  }
  return rows.sort(compareRows);
}

// The live members of the obsolete money-making-guides category, continues
// included. One or two requests through the shared client.
async function fetchObsoleteCategoryMembers() {
  const members = [];
  let continueParams = {};
  do {
    const data = await wiki.apiGet({
      action: 'query',
      list: 'categorymembers',
      cmtitle: OBSOLETE_CATEGORY,
      cmlimit: '500',
      cmnamespace: '0',
      ...continueParams
    });
    if (!data || !data.query || !Array.isArray(data.query.categorymembers)) {
      throw new Error(`Unexpected categorymembers response shape: ${wiki.describeBody(data)}`);
    }
    for (const member of data.query.categorymembers) members.push(member.title);
    continueParams = data.continue || null;
  } while (continueParams);
  return members;
}

// Every rendered stated profit on the page, in table order: the price
// branch's evidence. Template:Mmgtable files a page under the obsolete
// category whenever a block's computed profit is not above zero as well as
// when Exclude is set, so the page-grain listing can come from any block --
// a page whose first table renders a large profit can still be filed through
// a later block. Only a page where EVERY rendered table states a readable
// profit above zero is unexplained; a table that renders no readable profit
// is itself "not above zero" and explains the listing (the batch-018/044
// precedents).
function readRenderedProfits(html) {
  if (!html) return [];
  const values = [];
  const headerRe = /<th[^>]*>[^<]*\bProfit\b[^<]*<\/th>/gi;
  let headerMatch;
  while ((headerMatch = headerRe.exec(html)) !== null) {
    const after = html.slice(headerMatch.index + headerMatch[0].length);
    const cellMatch = /<td[^>]*>([\s\S]*?)<\/td>/i.exec(after);
    if (!cellMatch) continue;
    const text = cellMatch[1].replace(/<[^>]+>/g, ' ');
    const numberMatch = /[−-]?\d[\d,]*(?:\.\d+)?/.exec(text);
    values.push(
      numberMatch
        ? parseFloat(numberMatch[0].replace(/[−,]/g, (c) => (c === '−' ? '-' : '')))
        : null
    );
  }
  return values;
}

// The rendered stated profit of one page (the price branch's evidence): an
// action=parse prop=text read, every rendered table's Profit figure.
async function fetchRenderedProfits(title) {
  const data = await wiki.apiGet({ action: 'parse', page: title, prop: 'text', redirects: 1 });
  if (!data || !data.parse || typeof data.parse.text !== 'string') return [];
  return readRenderedProfits(data.parse.text);
}

// The raw wikitext of one page; an error the client already retried is
// rethrown for the caller to record.
async function fetchWikitext(title) {
  return wiki.fetchRawPage(title);
}

/**
 * Sweeps the data directory and emits the batch files.
 *
 * @param {{ dataDir: string, out?: string, size?: number, from?: number,
 *   exclude?: string, cache?: string, report?: string, reviewer?: string }} options
 * @returns {{ code: number, report?: object, error?: string }}
 */
async function runScan(options) {
  const {
    dataDir,
    size = DEFAULT_BATCH_SIZE,
    from = null,
    exclude = null,
    cache = null,
    report = null,
    reviewer = 'factory-audit'
  } = options;
  const today = utcToday();

  const mainFile = path.resolve(reviewLedger.ledgerFile());
  const folder = reviewLedger.batchDirFor(mainFile);
  const outDir = options.out ? path.resolve(options.out) : folder;
  const folderFiles = numberedBatchFiles(folder);
  const maxShipped = folderFiles.reduce((max, file) => Math.max(max, file.number), 0);
  const startBatch = from != null ? from : maxShipped + 1;
  const { afterKey } = chainStart(folderFiles, startBatch);

  // The in-flight identities: never emitted here, whatever their position.
  const excludeKeys = new Set();
  let excludeSource = null;
  if (exclude) {
    const raw = JSON.parse(fs.readFileSync(path.resolve(exclude), 'utf8'));
    const keys = Array.isArray(raw) ? raw : Array.isArray(raw.identityKeys) ? raw.identityKeys : null;
    if (!keys) {
      return { code: 2, error: `the exclude file ${exclude} must be an identityKey array or { identityKeys: [...] }` };
    }
    for (const key of keys) excludeKeys.add(String(key));
    excludeSource = raw.branches || null;
  }

  let db;
  try {
    db = openDatabase(dataDir);
    const everyRow = allWikiRows(db);
    const needingReview = listRows(db); // the audit list: unreviewed or changed

    // The unique pages of the whole surface, in list order.
    const pageTitles = [...new Set(everyRow.map((row) => row.page))].sort(compareCodeUnits);

    // The pages' live identity: page id, missing, redirect target.
    const resolved = await wiki.resolveTitles(pageTitles);

    // The live category membership, fetched once.
    const categoryMembers = await fetchObsoleteCategoryMembers();
    const memberSet = new Set(categoryMembers);

    // The census per page, through the politeness budget; the cache file
    // (when given) records it for the check re-run -- and a cache the scan
    // itself wrote earlier the same day is reused, so a re-scan after a
    // classification fix costs no second read of the pages.
    const cachedScan = cache ? readCache(cache) : null;
    const cachedPages = (cachedScan && cachedScan.pages) || {};
    const pages = new Map();
    let unreadable = [];
    let reusedPages = 0;
    for (const title of pageTitles) {
      const info = resolved.get(title) || { pageId: null, missing: true, title: null };
      if (info.missing) {
        pages.set(title, { pageId: info.pageId ?? null, missing: true, redirect: null, census: null, listed: memberSet.has(title), renderedProfits: [] });
        continue;
      }
      const cached = cachedPages[title];
      if (cached && cached.census) {
        const page = { ...cached, listed: memberSet.has(title) };
        if (page.listed && !Array.isArray(page.renderedProfits)) {
          page.renderedProfits = await fetchRenderedProfits(title);
        }
        reusedPages += 1;
        pages.set(title, page);
        continue;
      }
      let wikitext;
      try {
        wikitext = await fetchWikitext(title);
      } catch (error) {
        unreadable.push({ page: title, error: error.message });
        pages.set(title, { pageId: info.pageId ?? null, missing: false, redirect: info.title || null, census: null, unreadable: true, listed: memberSet.has(title), renderedProfits: [] });
        continue;
      }
      const census = censusWikitext(wikitext);
      const listed = memberSet.has(title);
      const page = {
        pageId: info.pageId ?? null,
        missing: false,
        redirect: info.title && info.title !== title ? info.title : null,
        census,
        listed,
        renderedProfits: []
      };
      if (listed) page.renderedProfits = await fetchRenderedProfits(title);
      pages.set(title, page);
    }

    // The sweep report's facts per needing-review row, then the emission.
    // The emission walks the keys in their own code-unit order, not the
    // list's row order: the ownership rule and review-batch.js's sliceRange
    // are key-range defined, and the row order (kind, page, version, id) is
    // not monotone in identityKey -- a label-less hash row sorts before a
    // labelled row of the same page in the list but after it by key. Walking
    // the list order would skip keys that sort behind a chunk's boundary and
    // re-emit keys that sort ahead of it.
    const keyed = needingReview
      .map((row) => ({
        row,
        key: rowIdentityKey(row.kind, row.page, row.version, row.variantKey)
      }))
      .sort((a, b) => compareCodeUnits(a.key, b.key));
    const stopAt = new Set(
      keyed.filter(({ row }) => pages.get(row.page)?.unreadable).map(({ key }) => key)
    );

    const batches = [];
    let cursor = afterKey;
    let batchNumber = startBatch;
    let stopped = null;
    while (stopped === null) {
      const chunk = nextChunk(keyed, cursor, size, excludeKeys, stopAt);
      if (chunk.rows.length === 0) {
        if (chunk.stoppedAt) stopped = chunk.stoppedAt;
        break;
      }
      const entries = [];
      const perPage = new Map();
      let verified = 0;
      let outdated = 0;
      let emittedAny = false;
      let blocked = false;
      for (const { row, key } of chunk.rows) {
        const page = pages.get(row.page);
        const verdict =
          page && page.unreadable
            ? null
            : page && page.missing
              ? 'missing'
              : pageVerdict(page.census, { listed: page.listed, renderedProfits: page.renderedProfits });
        // A row without a positive fingerprint cannot carry a verified
        // entry (validateLedger: verified needs a positive wikiRevisionId);
        // treat it as a stop, like an unreadable page.
        if (verdict === null || !isPositiveInteger(row.wikiRevisionId)) {
          blocked = true;
          stopped = key;
          break;
        }
        const state = {
          verdict,
          pageId: page && page.pageId != null ? page.pageId : null,
          census: verdict === 'missing' ? { invocations: 0, flags: [], flagByteHits: [], mmgBlocks: [], excludeBlocks: [], mmgWarnings: [] } : page.census,
          listed: Boolean(page && page.listed),
          renderedProfits: page ? page.renderedProfits : [],
          redirect: page ? page.redirect : null
        };
        entries.push(buildEntry(row, state, { reviewer, today }));
        if (entries[entries.length - 1].status === 'verified') verified += 1;
        else outdated += 1;
        perPage.set(row.page, (perPage.get(row.page) || 0) + 1);
        emittedAny = true;
      }
      if (!emittedAny && blocked) break;
      batches.push({ batch: batchNumber, entries, verified, outdated, pages: perPage });
      batchNumber += 1;
      cursor = chunk.lastKey;
      if (chunk.lastKey === null) break;
    }

    // Write the batch files.
    fs.mkdirSync(outDir, { recursive: true });
    const written = [];
    for (const batch of batches) {
      const file = path.join(outDir, `batch-${String(batch.batch).padStart(3, '0')}.json`);
      const reviewNote = buildReviewNote(batch, pages, { startBatch: batch.batch, reviewer, today, excludeSource, categoryMembers: categoryMembers.length });
      const lastKey = batch.entries.length > 0
        ? reviewLedger.identityKey(batch.entries[batch.entries.length - 1])
        : null;
      const body = renderBatchFile({
        batch: batch.batch,
        reviewer,
        reviewedAt: today,
        reviewNote,
        entries: batch.entries,
        lastIdentityKey: lastKey
      });
      fs.writeFileSync(file, body, 'utf8');
      written.push({ file: path.basename(file), batch: batch.batch, entries: batch.entries.length, verified: batch.verified, outdated: batch.outdated, lastIdentityKey: lastKey });
    }

    // What the emission left behind, and whose range owns it.
    const emittedKeys = new Set(
      batches.flatMap((batch) => batch.entries.map((entry) => reviewLedger.identityKey(entry)))
    );
    const leftForBatchRevisions = {};
    let leftAboveStop = 0;
    let excludedInFlight = 0;
    for (const { key } of keyed) {
      if (emittedKeys.has(key)) continue;
      if (excludeKeys.has(key)) {
        excludedInFlight += 1;
        continue;
      }
      const owner = owningBatch(folderFiles, key);
      if (owner !== null) {
        (leftForBatchRevisions[owner] = leftForBatchRevisions[owner] || []).push(key);
      } else {
        leftAboveStop += 1;
      }
    }

    // The invocations that never closed, named per page (issue #1459): the
    // census skipped them and continued, and the report carries the openings
    // so a hand review can read the malformed region itself.
    const skippedInvocations = [];
    for (const title of pageTitles) {
      const page = pages.get(title);
      if (!page || !page.census || !Array.isArray(page.census.skipped)) continue;
      for (const skip of page.census.skipped) {
        skippedInvocations.push({ page: title, position: skip.position, text: skip.text });
      }
    }

    const scanReport = {
      ranAt: new Date().toISOString(),
      dataDir: path.resolve(dataDir),
      ledger: mainFile,
      out: outDir,
      rowsTotal: everyRow.length,
      rowsNeedingReview: needingReview.length,
      pagesTotal: pageTitles.length,
      pagesFetched: [...pages.values()].filter((p) => p.census).length,
      pagesReusedFromCache: reusedPages,
      pagesMissing: [...pages.values()].filter((p) => p.missing).length,
      pagesUnreadable: unreadable,
      skippedInvocations,
      categoryMembers: categoryMembers.length,
      startBatch,
      afterIdentityKey: afterKey,
      batchesWritten: written,
      totals: {
        entries: written.reduce((sum, b) => sum + b.entries, 0),
        verified: written.reduce((sum, b) => sum + b.verified, 0),
        outdated: written.reduce((sum, b) => sum + b.outdated, 0)
      },
      excludedInFlight,
      excludeSource,
      leftForBatchRevisions,
      leftAboveStop,
      stoppedAt: stopped
    };
    if (cache) writeCache(cache, pages, categoryMembers);
    if (report) fs.writeFileSync(path.resolve(report), JSON.stringify(scanReport, null, 2) + '\n', 'utf8');
    return { code: 0, report: scanReport };
  } finally {
    if (db) db.close();
  }
}

// The shipped batch whose (after, own-end] range owns an identityKey, or
// null. The file's own end is its recorded lastIdentityKey when it pins one,
// else the greatest identityKey among its entries -- the same derivation
// review-batch.js applies.
function owningBatch(folderFiles, key) {
  for (const file of folderFiles) {
    const ownEnd = file.lastIdentityKey ?? batchBoundary(file.entries);
    const bounds = batchRangeBounds(folderFiles, file.number, ownEnd);
    const after = bounds.afterKey;
    if (after !== null && rowKeyCompare(key, after) <= 0) continue;
    if (ownEnd !== null && rowKeyCompare(key, ownEnd) > 0) continue;
    return file.number;
  }
  return null;
}

// The listed-page clause a batch note carries for one listed page: whether a
// maintenance flag or an Exclude block also stands on the page, and the
// status rule that follows -- a listing beside a signal files the rows
// outdated under that signal's rule, a listing from the price branch alone
// stays verified per the batch-018 precedent with the figures recorded, and
// a listed page with neither signal whose every rendered table states a
// profit above zero is an unexplained listing that files outdated. Derived
// from the census and pageVerdict so the wording cannot drift from the
// classification.
function listedPageClause(census, renderedProfits) {
  const withFlag = census.flags.length > 0 || census.flagByteHits.length > 0;
  const withExclude = census.excludeBlocks.length > 0;
  if (withFlag && withExclude) {
    return 'a maintenance flag and an Exclude block also stand - the rows file outdated under those rules';
  }
  if (withFlag) {
    return 'a maintenance flag also stands - the rows file outdated under the flag rule';
  }
  if (withExclude) {
    return 'an Exclude block also stands - the rows file outdated per the batch-006 rule';
  }
  if (pageVerdict(census, { listed: true, renderedProfits }) === 'listed-unexplained') {
    return 'no flag, no Exclude block, but every rendered table states a profit above zero - an unexplained listing, the rows file outdated';
  }
  return 'no flag, no Exclude block - the listing is the price fact, the row stays verified per the batch-018 precedent';
}

// The batch file's _review note: the sweep's evidence for exactly this
// batch's pages, in the shape the hand-written batches use.
function buildReviewNote(batch, pages, { reviewer, today, excludeSource, categoryMembers }) {
  const pageNames = [...batch.pages.keys()].sort(compareCodeUnits);
  const flagged = [];
  const excluded = [];
  const listed = [];
  let invocations = 0;
  for (const pageName of pageNames) {
    const page = pages.get(pageName);
    if (!page || !page.census) continue;
    invocations += page.census.invocations;
    if (page.census.flags.length > 0 || page.census.flagByteHits.length > 0) {
      flagged.push(`${pageName} (${page.census.flags[0] ? page.census.flags[0].name : page.census.flagByteHits.join(', ')})`);
    }
    if (page.census.excludeBlocks.length > 0) excluded.push(pageName);
    if (page.listed) {
      const figures = page.renderedProfits.map((value) => (typeof value === 'number' ? value : 'no readable figure'));
      listed.push(
        `${pageName} (rendered stated profits ${figures.join(', ')} gp/hour; ${listedPageClause(page.census, page.renderedProfits)})`
      );
    }
  }
  const parts = [];
  parts.push(
    `Sweep batch ${batch.batch} of the Goal 2 full audit (issue #1444), written by backend/scripts/review-sweep.js and reviewed by ${reviewer} on ${today}: the scanner swept the audit list's rows after the previous merged batch's boundary and emitted this file in the wrapper shape.`
  );
  parts.push(
    `${pageNames.length} page(s) re-read live through services/wiki.js under the shared politeness budget (${invocations} balanced template invocations censused for the six maintenance flags {{Obsolete}}, {{Outdated}}, {{Cleanup}}, {{Under construction}}, {{Incomplete}}, {{Rfd}}, plus the byte-level backstop; every balanced {{Mmgtable}}/{{Mmgtable recurring}} block read for Exclude); the live ${OBSOLETE_CATEGORY} (${categoryMembers} members) checked per page, its price branch read from the rendered stated profit where a page is listed.`
  );
  const skipped = [];
  for (const pageName of pageNames) {
    const page = pages.get(pageName);
    if (!page || !page.census || !Array.isArray(page.census.skipped)) continue;
    for (const skip of page.census.skipped) {
      skipped.push(`${pageName} (position ${skip.position}: ${quoteInvocation(skip.text)})`);
    }
  }
  parts.push(
    skipped.length > 0
      ? `Malformed invocations that never closed, skipped and recorded with the census continuing past them: ${skipped.join('; ')}.`
      : 'No malformed invocation stands on any page of this batch.'
  );
  parts.push(
    flagged.length > 0
      ? `Flagged pages in this batch: ${flagged.join('; ')}.`
      : 'No maintenance flag stands on any page of this batch.'
  );
  parts.push(
    excluded.length > 0
      ? `Pages with an Exclude block: ${excluded.join('; ')} - their rows are outdated per the batch-006 rule.`
      : 'No block on any page of this batch carries Exclude.'
  );
  parts.push(
    listed.length > 0
      ? `Pages the live ${OBSOLETE_CATEGORY} lists (Template:Mmgtable files a page there whenever a block's computed profit is not above zero as well as when Exclude is set): ${listed.join('; ')} - a listing that comes from the price branch alone, with no flag and no Exclude block, stays verified per the batch-018 precedent, while a listing beside a flag or an Exclude block files the page's rows outdated under that signal's rule.`
      : 'No page of this batch rides the category price branch.'
  );
  parts.push(
    `Entries: ${batch.verified} verified, ${batch.outdated} outdated, 0 duplicate; the file records its lastIdentityKey and chains from the previous merged batch's boundary${
      excludeSource ? `; the identityKeys of the in-flight batch pull requests (${excludeSource.join(', ')}) are excluded from ownership` : ''
    }.`
  );
  return parts.join(' ');
}

// --- Runtime: the check ------------------------------------------------------

/**
 * Whether the entry's standing status was written by the sweep: its
 * entry-level `reviewer` field carries SWEEP_REVIEWER -- the explicit marker
 * every entry the scan emits carries (issue #1456). Never the note text: a
 * hand-written note that happens to open with the sweep's former prefix is a
 * hand review, and a sweep entry whose note is edited is still the sweep's.
 * A hand-written review outranks the scanner: the check reports a mechanical
 * disagreement with one as standing, never a violation -- the hand review
 * stands until a hand review changes it, and re-reviewing a sweep-owned row
 * writes the hand reviewer into this field.
 *
 * @param {{ reviewer?: string }} entry
 * @returns {boolean}
 */
function sweepWroteStatus(entry) {
  return Boolean(entry && entry.reviewer === SWEEP_REVIEWER);
}

function readCache(cacheFile) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.resolve(cacheFile), 'utf8'));
    if (raw && typeof raw === 'object' && raw.pages && typeof raw.pages === 'object') return raw;
    return null;
  } catch {
    return null;
  }
}

function writeCache(cacheFile, pages, categoryMembers) {
  const payload = {
    fetchedAt: new Date().toISOString(),
    category: { title: OBSOLETE_CATEGORY, members: categoryMembers },
    pages: {}
  };
  for (const [title, page] of pages) payload.pages[title] = page;
  fs.writeFileSync(path.resolve(cacheFile), JSON.stringify(payload) + '\n', 'utf8');
}

/**
 * The acceptance re-run over the combined shipped ledger: every verified
 * entry must sit on a page with no maintenance flag, no Exclude block and no
 * unexplained obsolete-category listing, and the page must still exist. A
 * gone or unreadable page violates whatever status wrote it, a hand review
 * included (issue #1455); over a readable cache the re-run is offline and a
 * verified entry whose page the cache does not hold is reported unchecked.
 *
 * @param {{ cache?: string, dataDir?: string }} options
 * @returns {{ code: number, report?: object, error?: string }}
 */
async function runCheck(options) {
  const cacheFile = options.cache || null;
  const mainFile = path.resolve(reviewLedger.ledgerFile());
  let ledger;
  try {
    ledger = reviewLedger.loadLedger(mainFile, { reload: true });
  } catch (error) {
    return { code: 2, error: error.message };
  }
  const problems = reviewLedger.validateLedger(ledger);
  const verified = ledger.entries.filter((entry) => entry && entry.status === 'verified');

  const cached = cacheFile ? readCache(cacheFile) : null;
  // Over a cache that reads, the re-run is offline: the scan's recorded page
  // states are the only evidence, and a verified entry whose page the cache
  // does not hold is reported unchecked -- named, and the run fails -- rather
  // than fetched live or passed silently (issue #1455). A cache that does not
  // read (a missing or malformed file) leaves the live run of today: there is
  // nothing to reuse, the same answer an unreadable cache gets in the scan.
  const offline = Boolean(cacheFile && cached);
  const pages = (cached && cached.pages) || {};
  let fetchedPages = 0;
  const violations = [];
  // Mechanical disagreements with hand-written reviews about a page that
  // still exists: named, never violations, never flips (the hand review
  // stands until a hand review changes it). A page that is gone or unreadable
  // is not a disagreement -- it is reported below as a violation whatever the
  // hand review said (issue #1455).
  const handReviewStanding = [];
  // The verified entries this run could not check: offline over a cache that
  // does not hold their page, or a resolve that could not run. Named, and the
  // run fails -- never a silent pass (issue #1455).
  const unchecked = [];

  // The live category membership: cached when the sweep recorded it.
  let memberSet = new Set();
  if (cached && Array.isArray(cached.category && cached.category.members)) {
    memberSet = new Set(cached.category.members);
  } else if (!offline) {
    const members = await fetchObsoleteCategoryMembers();
    memberSet = new Set(members);
  }

  // The pages the verified entries sit on, censused (cache first).
  const pageTitles = [...new Set(verified.map((entry) => entry.identity && entry.identity.page))]
    .filter(Boolean)
    .sort(compareCodeUnits);
  const states = new Map();
  for (const title of pageTitles) {
    const cachedState = pages[title] || null;
    if (offline) {
      // The cache is the only evidence here: a usable recorded state (a
      // census, or the recorded missing/unreadable fact) is taken as it
      // stands, and a page the cache does not hold is never fetched -- the
      // entries naming it land in `unchecked` below.
      if (cachedState && (cachedState.census || cachedState.missing || cachedState.unreadable)) {
        states.set(title, cachedState);
      }
      continue;
    }
    let state = cachedState;
    if (!state || !state.census) {
      let info;
      try {
        const resolvedMap = await wiki.resolveTitles([title]);
        info = resolvedMap.get(title) || { missing: true, pageId: null, title: null };
      } catch (error) {
        // A resolve that could not run (a transport failure, a response the
        // client rejects) is not a missing page: the entries naming this
        // title are reported unchecked with the failure named, never judged
        // on a faked answer.
        state = {
          pageId: null,
          missing: false,
          redirect: null,
          census: null,
          listed: memberSet.has(title),
          renderedProfits: [],
          resolveError: error.message
        };
        fetchedPages += 1;
        pages[title] = state;
        states.set(title, state);
        continue;
      }
      state = { pageId: info.pageId ?? null, missing: Boolean(info.missing), redirect: info.title && info.title !== title ? info.title : null, census: null, listed: memberSet.has(title), renderedProfits: [] };
      if (!state.missing) {
        try {
          const wikitext = await fetchWikitext(title);
          state.census = censusWikitext(wikitext);
          if (state.listed) state.renderedProfits = await fetchRenderedProfits(title);
        } catch (error) {
          state.unreadable = true;
          state.error = error.message;
        }
      }
      fetchedPages += 1;
      pages[title] = state;
    }
    states.set(title, state);
  }

  // The invocations that never closed on the checked pages (issue #1459),
  // recorded the same way the scan records them: named, never a violation --
  // the census continued past them, so the classification stands on every
  // well-formed block.
  const skippedInvocations = [];
  for (const title of pageTitles) {
    const state = states.get(title);
    const census = state && state.census;
    if (!census || !Array.isArray(census.skipped)) continue;
    for (const skip of census.skipped) {
      skippedInvocations.push({ page: title, position: skip.position, text: skip.text });
    }
  }

  for (const entry of verified) {
    const title = entry.identity && entry.identity.page;
    const page = states.get(title);
    const key = reviewLedger.identityKey(entry);
    if (!page) {
      // Offline over a cache that does not hold this entry's page (or, live,
      // an entry that names no page at all): unchecked -- named, and the run
      // fails -- never a silent pass (issue #1455).
      unchecked.push({
        identityKey: key,
        page: title || null,
        rule: 'page-not-in-cache',
        evidence: title
          ? 'the check is running offline over its cache and the cache holds no state for this entry\'s page'
          : 'the entry names no wiki page to check'
      });
      continue;
    }
    if (page.resolveError) {
      unchecked.push({
        identityKey: key,
        page: title,
        rule: 'page-unresolved',
        evidence: page.resolveError || 'the wiki resolve could not run'
      });
      continue;
    }
    const record = (rule, evidence) => ({ identityKey: key, page: title, rule, evidence });
    // A gone or unreadable page is a violation whatever the hand review said
    // (issue #1455): the hand review was of a page that no longer exists or
    // cannot be read, so its standing status no longer describes anything.
    // Only a content disagreement about a page that still exists keeps the
    // hand review standing (below).
    if (page.missing) {
      violations.push(record('page-missing', 'the wiki answers the page as missing'));
      continue;
    }
    if (page.unreadable) {
      violations.push(record('page-unreadable', page.error || 'the wiki client could not read the page'));
      continue;
    }
    const handReview = !sweepWroteStatus(entry);
    // A hand-verified entry pins the page id it reviewed. A rename keeps the
    // id (the canonical page is intact, only the title moved); a redirect to
    // a DIFFERENT page means the reviewed page is gone and its old title now
    // leads somewhere the hand review never read. A sweep-written entry keeps
    // the scan's own redirect rule: the census runs over the canonical page.
    if (
      handReview &&
      page.redirect &&
      isPositiveInteger(page.pageId) &&
      isPositiveInteger(entry.identity && entry.identity.pageId) &&
      page.pageId !== entry.identity.pageId
    ) {
      violations.push(
        record(
          'page-redirected',
          `the stored title redirects to ${JSON.stringify(page.redirect)} (page ${page.pageId}), not the page the entry reviewed (page ${entry.identity.pageId})`
        )
      );
      continue;
    }
    const report = (rule, evidence) => {
      const item = record(rule, evidence);
      if (handReview) handReviewStanding.push(item);
      else violations.push(item);
    };
    const verdict = pageVerdict(page.census, { listed: Boolean(page.listed), renderedProfits: page.renderedProfits });
    if (verdict === 'flagged') {
      const flag = page.census.flags[0];
      report(
        'maintenance-flag',
        flag ? quoteInvocation(flag.invocation) : `flag word in a template opening (${page.census.flagByteHits.join(', ')})`
      );
    } else if (verdict === 'exclude') {
      report('exclude-block', quoteInvocation(page.census.excludeBlocks[0]));
    } else if (verdict === 'listed-unexplained') {
      report(
        'unexplained-listing',
        `listed in ${OBSOLETE_CATEGORY} with no Exclude block and a stated profit above zero on every one of the ${(page.renderedProfits || []).length} rendered tables (${(page.renderedProfits || []).join(', ')} gp/hour)`
      );
    }
  }

  const checkReport = {
    ranAt: new Date().toISOString(),
    ledger: mainFile,
    mode: offline ? 'cache' : 'live',
    ledgerProblems: problems,
    entriesTotal: ledger.entries.length,
    verifiedChecked: verified.length,
    handReviewedChecked: verified.filter((entry) => !sweepWroteStatus(entry)).length,
    handReviewStanding,
    unchecked,
    pagesChecked: pageTitles.length,
    pagesFromCache: states.size - fetchedPages,
    pagesFetched: fetchedPages,
    categoryMembers: memberSet.size,
    skippedInvocations,
    violations,
    ok: problems.length === 0 && violations.length === 0 && unchecked.length === 0
  };
  if (cacheFile && fetchedPages > 0) writeCache(cacheFile, new Map(Object.entries(pages)), [...memberSet]);
  return { code: checkReport.ok ? 0 : 1, report: checkReport };
}

// --- Runtime: the compare ----------------------------------------------------

// The Bucket and columns the methods harvest reads: the page side of a
// comparison must come from the same source and shape the stored row came
// from. One page's rows fit one request (an mmg page holds a handful of
// variant rows), so a compare is one request per page.
const COMPARE_BUCKET = 'money_making_guide';

// The harvest suffixes a variant's disambiguation as one trailing
// parenthetical ("Kwuarm incense sticks (Kwuarm)"); the base is the page's
// own title tail, the only name fact the page itself carries. A suffix that
// changed because the sibling set changed is the harvest's own cosmetics,
// not page drift, and is not reported. The strip is two-sided: a page whose
// own title ends in a parenthetical ("Smithing rune bolts (unf)") stores
// that tail verbatim, so both the stored name and the page tail lose one
// trailing parenthetical before the fallback comparison -- only a base that
// really changed (a rename) drifts.
function storedNameBase(name) {
  return String(name || '')
    .replace(/\s*\([^()]*\)\s*$/, '')
    .trim();
}

// One re-read Bucket row's compared fields, through the harvest's own pure
// parsers -- the same derivation that wrote the stored row. Returns null for
// a row the harvest would skip (marked obsolete in the Bucket, or json that
// does not parse): it offers no variant a stored row could match.
function deriveMmgRowFields(row) {
  if (!row || row.obsolete) return null;
  const data = parseJsonColumn(row.json);
  if (!data) return null;
  const statedRaw = toNumber(data.prices && data.prices.default_value);
  return {
    versionLabel:
      typeof data.version === 'string' && data.version.trim() !== '' ? data.version.trim() : null,
    name: String(row.page_name)
      .split('/')
      .pop()
      .trim(),
    category: mapCategory(data.category),
    members: toMembersFlag(data.members),
    statedProfit: statedRaw != null && statedRaw > 0 ? Math.round(statedRaw) : null,
    requirements: parseMmgRequirements(data)
  };
}

function safeParseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// The stored row's requirements as one comparable string; null when the
// column does not parse (its drift item then carries the raw text).
function storedRequirementsJson(row) {
  const parsed = safeParseJson(row.requirements);
  return parsed === null ? null : canonicalJson(parsed);
}

/**
 * The drift items one stored row produces against a page's re-derived rows.
 * Pure. The row is unchanged only when some re-derived variant of its page
 * carries the same version label and the same category, members flag,
 * stated profit and requirements -- the page still offers this row's
 * variant with these facts -- and the row's name base, page id and the
 * ledger identity's page id all still agree with the live resolution.
 * Missing and unreadable pages are the caller's findings; this compares
 * fields only.
 *
 * @param {object} row a stored methods row (matchingRows' shape)
 * @param {Array<ReturnType<deriveMmgRowFields>>} derivedRows the page's
 *   re-derived variants, harvest-skipped rows dropped
 * @param {{ livePageId: number|null, identityPageId: number|null, redirect: string|null }} live
 * @returns {Array<{field: string, stored: unknown, page: unknown, detail?: string}>}
 */
function compareStoredRow(row, derivedRows, { livePageId, identityPageId, redirect } = {}) {
  const drifts = [];
  const redirectDetail = redirect
    ? `the stored title now redirects to ${JSON.stringify(redirect)}`
    : null;
  const withDetail = (item) => (redirectDetail ? { ...item, detail: redirectDetail } : item);

  if (
    row.wiki_page_id != null &&
    livePageId != null &&
    Number(row.wiki_page_id) !== Number(livePageId)
  ) {
    drifts.push(withDetail({ field: 'pageId', stored: row.wiki_page_id, page: livePageId }));
  }
  if (
    identityPageId != null &&
    livePageId != null &&
    Number(identityPageId) !== Number(livePageId)
  ) {
    drifts.push(withDetail({ field: 'identityPageId', stored: identityPageId, page: livePageId }));
  }

  const storedVersion = row.version == null ? null : String(row.version);
  const candidates = derivedRows.filter((d) =>
    d.versionLabel == null ? storedVersion == null : d.versionLabel === storedVersion
  );
  if (candidates.length === 0) {
    const offered = [...new Set(derivedRows.map((d) => (d.versionLabel == null ? '(no version label)' : d.versionLabel)))];
    drifts.push({
      field: 'variant',
      stored: storedVersion == null ? 'the row\u2019s label-less variant' : storedVersion,
      page: offered.length > 0 ? offered.join(', ') : 'no variant rows',
      detail: 'no variant row with this row\u2019s version label remains on the page'
    });
    return drifts;
  }

  const storedCategory = row.category == null ? null : String(row.category);
  const storedMembers = Boolean(row.members);
  const storedProfit = row.stated_profit == null ? null : Number(row.stated_profit);
  const storedRequirements = storedRequirementsJson(row);
  const storedFacts = {
    category: storedCategory,
    members: storedMembers,
    statedProfit: storedProfit,
    requirements: storedRequirements
  };
  const factsOf = (d) => ({
    category: d.category,
    members: d.members,
    statedProfit: d.statedProfit,
    requirements: canonicalJson(d.requirements)
  });
  const matchesOf = (d) => {
    const facts = factsOf(d);
    let score = 0;
    for (const key of Object.keys(storedFacts)) {
      // A stored requirements column that does not parse matches nothing: it
      // carries its own drift item below.
      if (key === 'requirements' && storedFacts.requirements === null) continue;
      if (facts[key] === storedFacts[key]) score += 1;
    }
    return score;
  };
  // The nearest candidate carries the page side of each mismatched field:
  // the same-label variant with the most facts in common (first on a tie).
  let best = null;
  for (const d of candidates) {
    if (!best || matchesOf(d) > matchesOf(best)) best = d;
  }

  if (
    storedNameBase(row.name) !== best.name &&
    storedNameBase(row.name) !== storedNameBase(best.name)
  ) {
    drifts.push(withDetail({ field: 'name', stored: row.name, page: best.name }));
  }
  if (storedCategory !== best.category) {
    drifts.push({ field: 'category', stored: storedCategory, page: best.category });
  }
  if (storedMembers !== best.members) {
    drifts.push({ field: 'members', stored: storedMembers, page: best.members });
  }
  if (storedProfit !== best.statedProfit) {
    drifts.push({ field: 'statedProfit', stored: storedProfit, page: best.statedProfit });
  }
  if (storedRequirements === null) {
    drifts.push({
      field: 'requirements',
      stored: String(row.requirements).slice(0, 200),
      page: best.requirements,
      detail: 'the stored requirements column is not valid JSON'
    });
  } else if (storedRequirements !== canonicalJson(best.requirements)) {
    drifts.push({ field: 'requirements', stored: safeParseJson(row.requirements), page: best.requirements });
  }
  return drifts;
}

function readCompareCache(cacheFile) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.resolve(cacheFile), 'utf8'));
    if (raw && typeof raw === 'object' && raw.pages && typeof raw.pages === 'object') return raw;
    return null;
  } catch {
    return null;
  }
}

function writeCompareCache(cacheFile, rowsByTarget) {
  const payload = { fetchedAt: new Date().toISOString(), bucket: COMPARE_BUCKET, pages: {} };
  for (const [target, read] of rowsByTarget) {
    if (Array.isArray(read.rows)) payload.pages[target] = { rows: read.rows };
  }
  fs.writeFileSync(path.resolve(cacheFile), JSON.stringify(payload) + '\n', 'utf8');
}

// The stored row as the report carries it: the compared fields' stored side.
function storedRowSnapshot(row) {
  return {
    id: row.id,
    name: row.name,
    category: row.category == null ? null : String(row.category),
    members: Boolean(row.members),
    statedProfit: row.stated_profit == null ? null : Number(row.stated_profit),
    requirements: safeParseJson(row.requirements),
    version: row.version == null ? null : String(row.version),
    wikiPageId: row.wiki_page_id == null ? null : Number(row.wiki_page_id),
    wikiRevisionId: row.wiki_revision_id == null ? null : Number(row.wiki_revision_id)
  };
}

/**
 * The field-by-field re-read over the combined shipped ledger (issue #1458).
 * Reads only the sweep-verified METHOD entries; recipes, guides and
 * hand-written reviews are never requested. One Bucket request per page
 * under the shared politeness budget; the only writes are the --report and
 * --cache files -- never a ledger file, never a status change.
 *
 * @param {{ dataDir: string, report?: string, cache?: string }} options
 * @returns {{ code: number, report?: object, error?: string }}
 */
async function runCompare(options) {
  const { report = null, cache = null, dataDir } = options;
  const mainFile = path.resolve(reviewLedger.ledgerFile());
  let ledger;
  try {
    ledger = reviewLedger.loadLedger(mainFile, { reload: true });
  } catch (error) {
    return { code: 2, error: error.message };
  }
  const problems = reviewLedger.validateLedger(ledger);
  if (problems.length > 0) {
    const first = problems[0];
    return {
      code: 2,
      error: `the combined ledger does not validate (${problems.length} problem(s); first: ${first.path || '<ledger>'}: ${first.message})`
    };
  }

  // The issue's scope: what the sweep itself verified, on methods only. A
  // recipe entry, a guide entry, a sweep-written `outdated` and a
  // hand-written review are all out -- none of their pages is ever read.
  const selected = ledger.entries.filter(
    (entry) =>
      entry && entry.kind === 'method' && entry.status === 'verified' && sweepWroteStatus(entry)
  );

  let db;
  try {
    db = openDatabase(dataDir);
  } catch (error) {
    return { code: 2, error: error.message };
  }

  try {
    // The stored row per entry, matched the review ledger's own way.
    const entriesUnmatched = [];
    const matched = [];
    const pages = new Set();
    for (const entry of selected) {
      const rows = reviewLedger.matchingRows(db, entry);
      if (rows.length === 0) {
        entriesUnmatched.push(reviewLedger.identityKey(entry));
        continue;
      }
      matched.push({ entry, rows });
      pages.add(entry.identity.page);
    }

    // One batched resolve pass: live page ids, redirect targets, missing.
    const titles = [...pages].sort(compareCodeUnits);
    const resolved = new Map();
    if (titles.length > 0) {
      try {
        const map = await wiki.resolveTitles(titles);
        for (const [title, info] of map) {
          resolved.set(title, info || { title: null, pageId: null, missing: true });
        }
      } catch (error) {
        return { code: 2, error: `the wiki title resolve failed: ${error.message}` };
      }
    }

    // The page actually read: a redirect target is the page the harvest
    // would read today (the sweep's own rule -- a redirect is not itself a
    // problem; the row is compared against where the page now lives).
    const readTargets = new Map();
    let pagesMissing = 0;
    for (const title of titles) {
      const info = resolved.get(title);
      if (!info || info.missing) {
        pagesMissing += 1;
        continue;
      }
      readTargets.set(title, info.title && info.title !== title ? info.title : title);
    }

    // One Bucket request per page; the cache file carries a previous run's
    // rows so a re-run costs no request. A failed read is recorded, not
    // fatal: its rows land in the report as an unreadable page.
    const compareCache = cache ? readCompareCache(cache) : null;
    const cachedPages = (compareCache && compareCache.pages) || {};
    const rowsByTarget = new Map();
    let pagesRead = 0;
    for (const target of [...new Set(readTargets.values())].sort(compareCodeUnits)) {
      const cached = cachedPages[target];
      if (cached && Array.isArray(cached.rows)) {
        rowsByTarget.set(target, { rows: cached.rows, fromCache: true });
        continue;
      }
      let rows = null;
      let error = null;
      try {
        rows = await wikiBucket.fetchAllRows(COMPARE_BUCKET, MMG_SELECT, {
          where: { column: 'page_name', value: target }
        });
        pagesRead += 1;
      } catch (readError) {
        error = readError.message;
      }
      rowsByTarget.set(target, { rows, error });
    }

    // The comparison, per stored row.
    const drifted = [];
    let rowsCompared = 0;
    let rowsUnchanged = 0;
    for (const { entry, rows: storedRows } of matched) {
      const key = reviewLedger.identityKey(entry);
      const page = entry.identity.page;
      const info = resolved.get(page) || { title: null, pageId: null, missing: true };
      const live = {
        title: info.missing ? null : info.title || page,
        redirect: !info.missing && info.title && info.title !== page ? info.title : null,
        pageId: info.pageId != null ? Number(info.pageId) : null,
        missing: Boolean(info.missing)
      };
      const target = readTargets.get(page);
      const read = target ? rowsByTarget.get(target) : null;
      for (const row of storedRows) {
        rowsCompared += 1;
        const base = { identityKey: key, page, row: storedRowSnapshot(row), live };
        if (live.missing) {
          drifted.push({
            ...base,
            drifts: [
              { field: 'page', stored: page, page: 'missing', detail: 'the wiki answers the page as missing' }
            ]
          });
          continue;
        }
        if (!read || !Array.isArray(read.rows)) {
          drifted.push({
            ...base,
            drifts: [
              {
                field: 'page',
                stored: page,
                page: 'unreadable',
                detail: (read && read.error) || 'the Bucket read failed'
              }
            ]
          });
          continue;
        }
        const derivedRows = read.rows.map(deriveMmgRowFields).filter(Boolean);
        const drifts = compareStoredRow(row, derivedRows, {
          livePageId: live.pageId,
          identityPageId: entry.identity && entry.identity.pageId != null ? Number(entry.identity.pageId) : null,
          redirect: live.redirect
        });
        if (drifts.length > 0) drifted.push({ ...base, drifts });
        else rowsUnchanged += 1;
      }
    }

    const compareReport = {
      ranAt: new Date().toISOString(),
      mode: 'compare',
      ledger: mainFile,
      dataDir: path.resolve(dataDir),
      entriesTotal: ledger.entries.length,
      entriesSelected: selected.length,
      entriesMatched: matched.length,
      entriesUnmatched,
      pagesSelected: titles.length,
      pagesRead,
      pagesFromCache: [...rowsByTarget.values()].filter((r) => r.fromCache).length,
      pagesMissing,
      rowsCompared,
      rowsUnchanged,
      drifted,
      driftedCount: drifted.length,
      clean: drifted.length === 0 && entriesUnmatched.length === 0
    };
    if (cache) writeCompareCache(cache, rowsByTarget);
    if (report) fs.writeFileSync(path.resolve(report), JSON.stringify(compareReport, null, 2) + '\n', 'utf8');
    return { code: 0, report: compareReport };
  } finally {
    db.close();
  }
}

// --- main --------------------------------------------------------------------

async function main(argv) {
  const args = parseArgs(argv);
  if (args.help || args.errors.length > 0) {
    for (const error of args.errors) console.error(`review-sweep: ${error}`);
    console.error(USAGE);
    process.exitCode = args.errors.length > 0 ? 2 : 0;
    return;
  }
  // The issue #1490 guard (review-batch.js's resolveDataDir) answers before
  // any command runs: an unset RS_CALC_DATA_DIR without the deliberate
  // override is a refusal (exit 2), never a fall-through to the default
  // data directory.
  let dataDir;
  try {
    dataDir = resolveDataDir();
  } catch (error) {
    console.error(`review-sweep: ${error.message}`);
    process.exitCode = 2;
    return;
  }
  if (args.command === 'scan') {
    const { code, report, error } = await runScan({ ...args, dataDir });
    if (error) {
      console.error(`review-sweep: ${error}`);
      process.exitCode = 2;
      return;
    }
    if (!args.report) console.log(JSON.stringify(report, null, 2));
    process.exitCode = code;
    return;
  }
  if (args.command === 'compare') {
    const { code, report, error } = await runCompare({ ...args, dataDir });
    if (error) {
      console.error(`review-sweep: ${error}`);
      process.exitCode = 2;
      return;
    }
    if (!args.report) console.log(JSON.stringify(report, null, 2));
    process.exitCode = code;
    return;
  }
  const { code, report, error } = await runCheck({ cache: args.cache, dataDir });
  if (error) {
    console.error(`review-sweep: ${error}`);
    process.exitCode = 2;
    return;
  }
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = code;
}

module.exports = {
  OBSOLETE_CATEGORY,
  FLAG_TEMPLATES,
  FLAG_BYTE_PATTERN,
  SWEEP_REVIEWER,
  SKIPPED_INVOCATION_TEXT_LIMIT,
  USAGE,
  parseArgs,
  normalizeTemplateName,
  censusWikitext,
  pageVerdict,
  rowIdentity,
  buildEntry,
  buildReason,
  buildHistoryNote,
  quoteInvocation,
  renderBatchFile,
  buildReviewNote,
  chainStart,
  nextChunk,
  sweepWroteStatus,
  allWikiRows,
  readRenderedProfits,
  runScan,
  runCheck,
  runCompare,
  COMPARE_BUCKET,
  storedNameBase,
  deriveMmgRowFields,
  compareStoredRow,
  utcToday
};

if (require.main === module) main(process.argv.slice(2));
