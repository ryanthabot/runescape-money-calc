// Source-scan guard for issue #947, widened by issue #1002: services/compareCodeUnits.js is the
// backend's one deterministic string order (UTF-16 code-unit order, issue
// #879), and its header's rule — "never with a bare localeCompare at a call
// site" (compareCodeUnits.js:18; wikiHarvest.js:195) — lived only in comments
// until this guard landed (#992). String.prototype.localeCompare collates by
// the machine's default locale, so a bare call answers in a different order
// under another OS locale or ICU build. This reads backend/src through the
// shared ./sourceScan blanker (so a mention in a comment, a string or
// template text never trips it) and fails on every localeCompare the code
// reads — the bare dot call, a rename through .call, a bare binding such as
// String.prototype.localeCompare, a bracket-access key (a['localeCompare'](b),
// whose name a string literal would otherwise hide) — naming file, line and
// call, so a new locale-coupled sort cannot land, under a rename either.
//
// It is a text scan, not a proof of that rule: a comparator bound elsewhere and
// then used under another name (const cmp = a.localeCompare, later sort(cmp))
// is seen only on the line that names localeCompare, and a key read at runtime
// (Reflect.get(a, 'localeCompare'), a[methodName]) is never seen, because the
// name is then a string or absent entirely. It catches the direct shapes
// cheaply; a review still has to catch the rest.
//
// Nothing here touches a database or the app: it reads source files only.
const fs = require('fs');
const { codeOnly, sourceFiles, relative } = require('./sourceScan');

const NAME = 'localeCompare';

// Bare localeCompare call sites allowed to stand, each anchored by its path
// and the call line's code (never the line number, which any unrelated edit
// above moves). Empty since #1002 converted the last two sites
// (services/seasonalPatterns.js): no bare localeCompare stands under
// backend/src, and an entry returns only while an open PR owns a new site's
// conversion. The test below fails while an entry matches no call site, so
// the list cannot outlive its sites.
const ALLOWED_SITES = [];

const siteKey = (site) => `${site.file}\n${site.code}`;

// Whether the code line reads the comparator's name as a live identifier: the
// dot call (a.localeCompare(b)), a rename through .call (localeCompare.call(a, b)),
// a binding (String.prototype.localeCompare). Runs on the blanked line, so a
// mention in a comment, a string or template text never reaches here; a
// longer name that merely contains this one (localeCompareStrict) does not
// match. `$` is a valid identifier character, but a name decorated with it
// ($localeCompare, localeCompare$) still binds this comparator, so `$` stays a
// boundary here and the tests below pin both shapes.
function namesTheComparator(line) {
  let at = line.indexOf(NAME);
  while (at !== -1) {
    const before = line[at - 1] || '';
    const after = line[at + NAME.length] || '';
    if (!/\w/.test(before) && !/\w/.test(after)) return true;
    at = line.indexOf(NAME, at + 1);
  }
  return false;
}

// A computed member key that names the comparator: a['localeCompare'](b). The
// name hides inside a string literal, which the blanker reduces to a blank of
// the name's own width, so the shape is matched on the blanked line and then
// confirmed against the raw line, where the name is still readable. A quoted
// blank of any other width cannot match, and the shape inside a comment,
// string or regex is blanked in the raw line too, so it fails the check.
function bracketsTheComparator(line, rawLine) {
  const shape = new RegExp(`\\[\\s*(['"\`]) {${NAME.length}}\\1\\s*\\]`, 'g');
  let match = shape.exec(line);
  while (match) {
    if (rawLine.slice(match.index, match.index + match[0].length).includes(NAME)) return true;
    match = shape.exec(line);
  }
  return false;
}

// Every line of `source` whose code calls or names localeCompare, in any of
// the shapes above: one problem per line, naming the file, the 1-based line
// and the line's own text.
function scanSource(source, file = '<source>') {
  const problems = [];
  const code = codeOnly(source);
  const rawLines = source.split('\n');
  code.split('\n').forEach((line, index) => {
    if (namesTheComparator(line) || bracketsTheComparator(line, rawLines[index] || '')) {
      problems.push({ file, line: index + 1, code: (rawLines[index] || '').trim() });
    }
  });
  return problems;
}

function scanTree() {
  return sourceFiles().flatMap((file) => scanSource(fs.readFileSync(file, 'utf8'), relative(file)));
}

// The allow-list as a failure message states it, derived from the list itself
// so the message cannot claim an empty list while an entry stands.
const heldSites = (sites) => sites.map(({ file, code }) => `${file}: '${code}'`).join('; ');
const allowListNote = (sites = ALLOWED_SITES) =>
  sites.length === 0
    ? 'no site may stand (ALLOWED_SITES in this file is empty)'
    : `no site may stand beyond ALLOWED_SITES (held: ${heldSites(sites)})`;

const describeSite = ({ file, line, code }) =>
  `${file}:${line}: '${code}' sorts with a bare localeCompare, whose answer moves with the machine's ` +
  `locale and ICU build — sort through services/compareCodeUnits.js instead; ${allowListNote()}`;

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
      expect(problems.map((problem) => problem.line)).toEqual([1]);
      expect(describeSite(problems[0])).toBe(
        "backend/src/routes/example.js:1: 'const ordered = names.sort((a, b) => a.localeCompare(b));' sorts " +
          'with a bare localeCompare, whose answer moves with the machine\'s locale and ICU build — sort ' +
          'through services/compareCodeUnits.js instead; no site may stand (ALLOWED_SITES in this file is ' +
          'empty)'
      );
    });

    it('finds a rename through .call', () => {
      const problems = scanSource('rows.sort(localeCompare.call(a, b));\n');
      expect(problems).toHaveLength(1);
      expect(problems[0].code).toBe('rows.sort(localeCompare.call(a, b));');
    });

    it('finds a bare binding off the prototype', () => {
      expect(scanSource('const cmp = String.prototype.localeCompare;\n')).toHaveLength(1);
    });

    it('finds a bracket-access key', () => {
      const problems = scanSource("rows.sort((a, b) => a['localeCompare'](b));\n");
      expect(problems).toHaveLength(1);
      expect(problems[0].code).toBe("rows.sort((a, b) => a['localeCompare'](b));");
    });

    it('finds a bracket-access key across whitespace and other quotes', () => {
      expect(scanSource('rows.sort((a, b) => a[ "localeCompare" ](b));\n')).toHaveLength(1);
      expect(scanSource('rows.sort((a, b) => a[`localeCompare`](b));\n')).toHaveLength(1);
    });

    it('passes the named comparator and any other ordering', () => {
      expect(scanSource('names.sort((a, b) => compareCodeUnits(a, b));\n')).toEqual([]);
      expect(scanSource('rows.sort((a, b) => a.id - b.id);\n')).toEqual([]);
    });

    it('passes a longer name that only contains this one', () => {
      expect(scanSource('rows.sort((a, b) => a.localeCompareStrict(b));\n')).toEqual([]);
    });

    it('flags a $ in front of the name, which still binds the comparator', () => {
      expect(scanSource('const cmp = $localeCompare;\n')).toHaveLength(1);
    });

    it('flags a $ after the name, which still binds the comparator', () => {
      expect(scanSource('const cmp = localeCompare$;\n')).toHaveLength(1);
    });

    it('passes a quoted word of the name\'s width that is not the name', () => {
      expect(scanSource("rows.sort((a, b) => keys[a['comparePrices']](b));\n")).toEqual([]);
    });

    it('passes a mention in a comment, a string or template text', () => {
      const source = [
        '// never write a.localeCompare(b) at a call site',
        "const note = 'the old a.localeCompare(b) order';",
        'const hint = `a bare a.localeCompare(b) fails the guard`;',
        'if (/\\[\'localeCompare\'\\]/.test(line)) report(line);'
      ].join('\n');
      expect(scanSource(`${source}\n`)).toEqual([]);
    });

    it('passes the bracket-access shape inside a string', () => {
      expect(scanSource('const hint = "never write a[\'localeCompare\'](b)";\n')).toEqual([]);
    });

    it('scans a call inside a template interpolation', () => {
      expect(scanSource('const label = `${a.localeCompare(b)}`;\n')).toHaveLength(1);
    });

    it('keeps line numbers across a template interpolation', () => {
      const problems = scanSource('const label = `\ntext ${a.localeCompare(b)}\n`;\n');
      expect(problems.map((problem) => problem.line)).toEqual([2]);
    });

    it('reports the call line with its own text', () => {
      const [problem] = scanSource(
        'rows.sort((a, b) => a.name.localeCompare(b.name)); // legacy order\n'
      );
      expect(problem.code).toBe('rows.sort((a, b) => a.name.localeCompare(b.name)); // legacy order');
    });
  });

  describe('describeSite', () => {
    const site = {
      file: 'backend/src/routes/example.js',
      line: 7,
      code: 'rows.sort((a, b) => a.localeCompare(b));'
    };

    it('states the allow-list as it stands, empty or held', () => {
      expect(describeSite(site)).toContain('(ALLOWED_SITES in this file is empty)');
      const held = {
        file: 'backend/src/services/held.js',
        code: 'rows.sort((a, b) => a.localeCompare(b));'
      };
      ALLOWED_SITES.push(held);
      try {
        const message = describeSite(site);
        expect(message).not.toContain('is empty');
        expect(message).toContain(`backend/src/services/held.js: '${held.code}'`);
      } finally {
        ALLOWED_SITES.pop();
      }
    });
  });

  describe('backend/src', () => {
    it('holds no bare localeCompare under any name or key', () => {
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
