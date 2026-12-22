// The shared comparator's own pins (issue #879): code-unit order is fixed
// forever, where String.prototype.localeCompare answers by the machine's
// default locale. The localeCompare assertions here pass an explicit locale,
// so they prove locale-dependence itself without depending on this
// machine's default.
const { compareCodeUnits } = require('../src/services/compareCodeUnits');

describe('compareCodeUnits', () => {
  it('orders by UTF-16 code units', () => {
    // 'B' (U+0042) sorts before 'a' (U+0061); every locale-aware collation
    // orders the lowercase word first at primary strength.
    expect(compareCodeUnits('Banana', 'apple')).toBe(-1);
    expect(compareCodeUnits('apple', 'Banana')).toBe(1);
    expect(compareCodeUnits('Apple quest', 'apple quest')).toBe(-1);
    // 'á' (U+00E1) sorts after ASCII, where collation folds it beside 'a'.
    expect(compareCodeUnits('ábrot charm', 'apple charm')).toBe(1);
    expect(compareCodeUnits('abc', 'abcd')).toBe(-1); // a prefix sorts first
    expect(compareCodeUnits('same', 'same')).toBe(0);
    // Lexicographic digits, not numeric collation: '10' before '2'.
    expect(compareCodeUnits('2', '10')).toBe(1);
  });

  it('stringifies its operands like the call sites did', () => {
    expect(compareCodeUnits(10, 9)).toBe(-1); // '10' < '9'
    expect(compareCodeUnits(null, 'a')).toBe(1); // 'null' > 'a'
    expect(compareCodeUnits('', '')).toBe(0);
  });

  it('does not answer to the runtime locale, unlike localeCompare', () => {
    // The same pair collates oppositely under two explicit locales — what a
    // bare localeCompare inherits from the machine's default locale, which
    // is the order instability this comparator removes. Both assertions
    // hold on every full-ICU Node, whatever this machine's locale is; the
    // comparator under test is none of those answers — it is code units,
    // the same on every machine.
    expect('Öland snow'.localeCompare('Zephyrium ore', 'en')).toBeLessThan(0);
    expect('Öland snow'.localeCompare('Zephyrium ore', 'sv')).toBeGreaterThan(0);
    // Ö (U+00D6) sorts after Z (U+005A) as code units.
    expect(compareCodeUnits('Öland snow', 'Zephyrium ore')).toBeGreaterThan(0);
  });
});
