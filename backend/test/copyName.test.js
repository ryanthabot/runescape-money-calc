const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const fs = require('fs');
const path = require('path');
const { SRC, sourceFiles, relative } = require('./sourceScan');
const { copyName } = require('../src/services/copyName');
const { parseName, NAME_MAX } = require('../src/middleware/validate');

// A string is well-formed when code-point iteration (Array.from) never yields
// a lone surrogate: a paired surrogate comes back as one two-unit element, a
// lone one as a single unit in 0xD800-0xDFFF.
function loneSurrogates(str) {
  return Array.from(str).filter(
    (ch) => ch.length === 1 && ch.codePointAt(0) >= 0xd800 && ch.codePointAt(0) <= 0xdfff
  );
}

describe('copyName (the shared duplicate-name builder)', () => {
  it('appends " (copy)" to a short name unchanged', () => {
    expect(copyName('Smelting steel bars')).toBe('Smelting steel bars (copy)');
    expect(copyName('')).toBe(' (copy)');
  });

  it('reserves the suffix before truncating, so a name at the limit stays distinguishable (#1147)', () => {
    const name = 'Collecting blue feathers'.padEnd(NAME_MAX, 'x');
    const copy = copyName(name);
    expect(copy).toHaveLength(NAME_MAX);
    expect(copy.endsWith(' (copy)')).toBe(true);
    expect(copy.startsWith(name.slice(0, NAME_MAX - 7))).toBe(true);
    expect(copy).not.toBe(name);
  });

  it('keeps a name of exactly NAME_MAX - 7 units whole — no truncation, suffix still fits', () => {
    const name = 'x'.repeat(NAME_MAX - 7);
    expect(copyName(name)).toBe(`${name} (copy)`);
    expect(copyName(name)).toHaveLength(NAME_MAX);
  });

  it('backs off a surrogate pair straddling the cut instead of splitting it (#1185)', () => {
    // The astral character sits across the cut at NAME_MAX - 7: its high
    // surrogate is the last code unit the slice keeps, its low one the first
    // it drops. The old formula stored that lone high surrogate.
    const name = 'a'.repeat(NAME_MAX - 8) + '\uD83D\uDD25' + 'b'.repeat(6);
    expect(name).toHaveLength(NAME_MAX);
    const copy = copyName(name);
    expect(copy).toBe(`${'a'.repeat(NAME_MAX - 8)} (copy)`);
    expect(copy).toHaveLength(NAME_MAX - 1);
    expect(loneSurrogates(copy)).toEqual([]);
  });

  it('keeps a pair that ends ON the last kept unit whole, suffix at exactly NAME_MAX', () => {
    // The mirror of the straddling pin above: the astral character's high
    // surrogate sits at keep - 2 and its low one at keep - 1, so the slice
    // keeps the character whole and the kept region ends on a LOW surrogate.
    // The drop-any-surrogate mutant — backing off when the last kept unit is
    // any surrogate, not only a high one — drops that low surrogate, strands
    // the lone high one at the end of the name and emits ill-formed output;
    // on every other input these suites seed it matches the real backoff.
    const name = 'a'.repeat(NAME_MAX - 9) + '\uD83D\uDD25';
    expect(name).toHaveLength(NAME_MAX - 7); // exactly `keep`; the slice drops nothing
    const copy = copyName(name);
    expect(copy).toBe(`${name} (copy)`);
    expect(copy).toHaveLength(NAME_MAX);
    expect(loneSurrogates(copy)).toEqual([]);
  });

  it('leaves a surrogate pair wholly inside the kept text untouched', () => {
    const name = 'a'.repeat(100) + '\uD83D\uDD25' + 'b'.repeat(98);
    expect(name).toHaveLength(NAME_MAX);
    const copy = copyName(name);
    expect(copy).toBe(`${'a'.repeat(100)}\uD83D\uDD25${'b'.repeat(91)} (copy)`);
    expect(loneSurrogates(copy)).toEqual([]);
  });

  it('drops a lone high surrogate at the cut rather than storing it', () => {
    // Ill-formed input the pair-backoff also cleans up: a name that ends its
    // kept region on a high surrogate with no low surrogate after it.
    const name = 'a'.repeat(NAME_MAX - 8) + '\uD83D';
    expect(name).toHaveLength(NAME_MAX - 8 + 1);
    const copy = copyName(name);
    expect(copy).toBe(`${'a'.repeat(NAME_MAX - 8)} (copy)`);
    expect(loneSurrogates(copy)).toEqual([]);
  });

  it('answers names that pass parseName for every input the routes can hold', () => {
    const inputs = [
      'Smelting steel bars',
      'x'.repeat(NAME_MAX),
      'x'.repeat(NAME_MAX - 8) + '\uD83D\uDD25' + 'b'.repeat(6),
      'a'.repeat(NAME_MAX - 9) + '\uD83D\uDD25', // a pair ending ON the last kept unit
      '\uD83D\uDD25'.repeat(100) // an all-astral name at the limit
    ];
    for (const input of inputs) {
      const parsed = parseName(copyName(input), 'name');
      expect(parsed.ok).toBe(true);
      expect(parsed.value.length).toBeLessThanOrEqual(NAME_MAX);
    }
  });

  it('stringifies non-string input as the old formula did', () => {
    expect(copyName(null)).toBe('null (copy)');
    expect(copyName(undefined)).toBe('undefined (copy)');
    expect(copyName(42)).toBe('42 (copy)');
  });
});

// Consolidation guard (issue #1185): the helper is the one definition, and the
// two routers that carried byte-identical copies reach it through the shared
// module — a re-derived truncation formula cannot quietly return.
describe('one copyName implementation (issue #1185)', () => {
  const SHARED_MODULE = path.join(SRC, 'services', 'copyName.js');

  it('defines copyName only in services/copyName.js', () => {
    const definition = /function copyName\s*\(|(?:const|let)\s+copyName\s*=/;
    const offenders = sourceFiles()
      .filter((file) => file !== SHARED_MODULE)
      .filter((file) => definition.test(fs.readFileSync(file, 'utf8')));
    expect(offenders.map((file) => relative(file))).toEqual([]);
  });

  it.each([
    { file: ['routes', 'methods.js'], requirePath: "require('../services/copyName')" },
    { file: ['routes', 'guides.js'], requirePath: "require('../services/copyName')" }
  ])('%p duplicates through the shared helper', ({ file, requirePath }) => {
    const text = fs.readFileSync(path.join(SRC, ...file), 'utf8');
    expect(text).toContain(requirePath);
  });
});
