const { collectProblems } = require('../scripts/verify-nicknames');
const { normalizeNickname } = require('../src/services/itemNicknames');

// A miniature catalogue standing in for the live one: same fields the checks
// read (id, name).
const CATALOGUE = [
  { id: 11698, name: 'Saradomin godsword' },
  { id: 51772, name: 'Fractured Staff of Armadyl' },
  { id: 52511, name: 'Ek-ZekKil' }
];

const VALID_ENTRY = {
  id: 11698,
  name: 'Saradomin godsword',
  nicknames: ['sgs'],
  wiki_url: 'https://runescape.wiki/w/Saradomin_godsword'
};

describe('verify-nicknames collectProblems', () => {
  it('passes the shipped-shape data', () => {
    expect(collectProblems([VALID_ENTRY], CATALOGUE)).toEqual([]);
  });

  it('requires a JSON array', () => {
    expect(collectProblems({}, CATALOGUE)).toEqual(['the file must contain a JSON array of entries']);
  });

  it('flags an id missing from the catalogue', () => {
    const problems = collectProblems([{ ...VALID_ENTRY, id: 12345, name: 'Ghost item' }], CATALOGUE);
    expect(problems).toEqual([expect.stringMatching(/item id missing from the live item catalogue/)]);
  });

  it('flags catalogue-name drift (the wiki rename check)', () => {
    const problems = collectProblems([{ ...VALID_ENTRY, name: 'Saradomin godsword 2' }], CATALOGUE);
    expect(problems).toEqual([
      expect.stringMatching(/catalogue name is "Saradomin godsword", file says "Saradomin godsword 2"/)
    ]);
  });

  it('flags non-integer ids', () => {
    const problems = collectProblems([{ ...VALID_ENTRY, id: '11698' }], CATALOGUE);
    expect(problems).toEqual([expect.stringMatching(/id is not an integer/)]);
  });

  it('flags entries without nicknames', () => {
    const problems = collectProblems([{ ...VALID_ENTRY, nicknames: [] }], CATALOGUE);
    expect(problems).toEqual([expect.stringMatching(/has no nicknames/)]);
  });

  it('flags empty nicknames', () => {
    const problems = collectProblems([{ ...VALID_ENTRY, nicknames: ['   '] }], CATALOGUE);
    expect(problems).toEqual([expect.stringMatching(/is empty/)]);
  });

  it('flags nicknames that are not canonical', () => {
    const problems = collectProblems([{ ...VALID_ENTRY, nicknames: ['  SGS '] }], CATALOGUE);
    expect(problems).toEqual([
      expect.stringMatching(/nickname " {2}SGS " is not canonical \(should be "sgs"\)/)
    ]);
    expect(normalizeNickname('  SGS ')).toBe('sgs');
  });

  it('flags the same nickname claimed twice, across and within entries', () => {
    const across = collectProblems(
      [VALID_ENTRY, { ...VALID_ENTRY, id: 51772, name: 'Fractured Staff of Armadyl' }],
      CATALOGUE
    );
    expect(across).toEqual([
      expect.stringMatching(/nickname "sgs" is already claimed by .*entry\[0\].*ambiguous/)
    ]);

    const within = collectProblems([{ ...VALID_ENTRY, nicknames: ['sgs', 'sgs'] }], CATALOGUE);
    expect(within).toEqual([expect.stringMatching(/already claimed by .*entry\[0\].*ambiguous/)]);
  });

  it('flags a missing or non-wiki wiki_url', () => {
    for (const wiki_url of [undefined, 'https://example.com/w/Saradomin_godsword', 'not a url']) {
      const problems = collectProblems([{ ...VALID_ENTRY, wiki_url }], CATALOGUE);
      expect(problems).toEqual([expect.stringMatching(/wiki_url is missing or not a runescape\.wiki page address/)]);
    }
  });

  it('collects every problem, not just the first', () => {
    const problems = collectProblems(
      [{ id: 12345, name: 'Ghost item', nicknames: ['Bad Name'], wiki_url: null }],
      CATALOGUE
    );
    expect(problems).toHaveLength(3); // unknown id, non-canonical nickname, bad wiki_url
  });
});
