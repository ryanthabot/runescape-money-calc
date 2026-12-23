// Source-scan guard for issue #947: services/compareCodeUnits.js is the
// backend's one deterministic string order (UTF-16 code-unit order, issue
// #879), and its header's rule — "never with a bare localeCompare at a call
// site" (compareCodeUnits.js:18; wikiHarvest.js:195) — lived only in comments.
// String.prototype.localeCompare collates by the machine's default locale, so
// a bare call answers in a different order under another OS locale or ICU
// build. This reads backend/src through the shared ./sourceScan blanker (so a
// mention in a comment, a string or template text never trips it) and fails on
// every `.localeCompare(` outside the allow-list below, naming file, line and
// call, so a new locale-coupled sort cannot land without a word. Nothing here
// touches a database or the app: it reads source files only.
const fs = require('fs');
const { codeOnly, sourceFiles, relative } = require('./sourceScan');

// Bare localeCompare call sites allowed to stand, each anchored by its path
// and the call line's own code text (never the line number, which any
// unrelated edit above moves), compared against the code-only source so a
// trailing comment on the line need not match. Exactly the two sites open PR
// #934 holds in services/seasonalPatterns.js — that PR owns the file and
// converts both to compareCodeUnits. When one lands, its entry no longer
// matches a call site and the guard fails until the entry is removed, so the
// list cannot outlive its sites.
const ALLOWED_SITES = [
  {
    // listCalendar's byStart (held for PR #934).
    file: 'backend/src/services/seasonalPatterns.js',
    code: 'const byStart = (a, b) => a.start.localeCompare(b.start) || a.type_id.localeCompare(b.type_id);'
  },
  {
    // The occurrence sort (held for PR #934).
    file: 'backend/src/services/seasonalPatterns.js',
    code: 'occurrences.sort((a, b) => b.start.localeCompare(a.start) || b.end.localeCompare(a.end));'
  }
];

const siteKey = (site) => `${site.file}\n${site.code}`;

// Every line of `source` whose code carries a bare `.localeCompare(`: one
// problem per line, naming the file, the 1-based line and the line's code text.
function scanSource(source, file = '<source>') {
  const problems = [];
  codeOnly(source).split('\n').forEach((line, index) => {
    if (line.includes('.localeCompare(')) {
      problems.push({ file, line: index + 1, code: line.trim() });
    }
  });
  return problems;
}

function scanTree() {
  return sourceFiles().flatMap((file) => scanSource(fs.readFileSync(file, 'utf8'), relative(file)));
}

const describeSite = ({ file, line, code }) =>
  `${file}:${line}: '${code}' sorts with a bare localeCompare, whose answer moves with the machine's ` +
  'locale and ICU build — sort through services/compareCodeUnits.js instead; only the seasonalPatterns ' +
  'sites held for PR #934 may stand (ALLOWED_SITES in this file)';

function countBy(items, key) {
  const counts = new Map();
  for (const item of items) counts.set(key(item), (counts.get(key(item)) || 0) + 1);
  return counts;
}

describe('the compareCodeUnits guard (one sort order)', () => {
  describe('scanSource', () => {
    it('finds a bare call, naming the file, the line and the call line', () => {
      const problems = scanSource(
        'const ordered = names.sort((a, b) => a.localeCompare(b));\n',
        'backend/src/routes/example.js'
      );
      expect(problems.map(describeSite)).toEqual([
        "backend/src/routes/example.js:1: 'const ordered = names.sort((a, b) => a.localeCompare(b));' sorts " +
          'with a bare localeCompare, whose answer moves with the machine\'s locale and ICU build — sort ' +
          'through services/compareCodeUnits.js instead; only the seasonalPatterns sites held for PR #934 ' +
          'may stand (ALLOWED_SITES in this file)'
      ]);
    });

    it('passes the named comparator and any other ordering', () => {
      expect(scanSource('names.sort((a, b) => compareCodeUnits(a, b));\n')).toEqual([]);
      expect(scanSource('rows.sort((a, b) => a.id - b.id);\n')).toEqual([]);
    });

    it('passes a mention in a comment, a string or template text', () => {
      const source = [
        '// never write a.localeCompare(b) at a call site',
        "const note = 'the old a.localeCompare(b) order';",
        'const hint = `a bare a.localeCompare(b) fails the guard`;'
      ].join('\n');
      expect(scanSource(`${source}\n`)).toEqual([]);
    });

    it('scans a call inside a template interpolation', () => {
      expect(scanSource('const label = `${a.localeCompare(b)}`;\n')).toHaveLength(1);
    });

    it('keeps line numbers across a template interpolation', () => {
      const problems = scanSource('const label = `\ntext ${a.localeCompare(b)}\n`;\n');
      expect(problems.map((problem) => problem.line)).toEqual([2]);
    });

    it('anchors a call shared with a trailing comment by its code text alone', () => {
      const [problem] = scanSource('rows.sort((a, b) => a.name.localeCompare(b.name)); // legacy order\n');
      expect(problem.code).toBe('rows.sort((a, b) => a.name.localeCompare(b.name));');
    });
  });

  describe('backend/src', () => {
    it('holds no bare localeCompare outside the two seasonalPatterns sites held for PR #934', () => {
      const sites = scanTree();
      const siteCounts = countBy(sites, siteKey);
      const allowedCounts = countBy(ALLOWED_SITES, siteKey);
      const unexpected = [];
      siteCounts.forEach((count, key) => {
        const allowed = allowedCounts.get(key) || 0;
        sites
          .filter((site) => siteKey(site) === key)
          .slice(allowed)
          .forEach((site) => unexpected.push(describeSite(site)));
      });
      expect(unexpected).toEqual([]);
    });

    it('keeps the allow-list honest: every entry still matches a live call site', () => {
      const sites = scanTree();
      const siteCounts = countBy(sites, siteKey);
      const allowedCounts = countBy(ALLOWED_SITES, siteKey);
      const stale = [];
      allowedCounts.forEach((count, key) => {
        const live = siteCounts.get(key) || 0;
        ALLOWED_SITES.filter((entry) => siteKey(entry) === key)
          .slice(live)
          .forEach((entry) =>
            stale.push(
              `${entry.file}: '${entry.code}' matches no call site any more — remove the entry ` +
                '(the call became compareCodeUnits or moved)'
            )
          );
      });
      expect(stale).toEqual([]);
    });
  });
});
