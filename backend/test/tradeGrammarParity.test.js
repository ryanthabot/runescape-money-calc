const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const { getDatabase } = require('../src/models/database');
const { isIso8601Timestamp, ISO_TRADED_AT_SQL } = require('../src/services/tradeIngest');

// Characterization suite for #604: the read classifies traded_at grammar in
// SQL (ISO_TRADED_AT_SQL) instead of materialising every row, so the SQL form
// has to answer exactly what isIso8601Timestamp answers. A disagreement would
// put a row in the wrong section, or count a real ISO row as legacy.
const db = getDatabase();
const classifySql = db.prepare(`SELECT (${ISO_TRADED_AT_SQL}) AS iso FROM (SELECT ? AS traded_at)`);

function sqlSaysIso(value) {
  return classifySql.get(value).iso ? true : false;
}

const CORPUS = [
  '2026-01-01',
  '2026-12-31',
  '2028-02-29',
  '2026-02-29',
  '2100-02-29',
  '2000-02-29',
  '0000-02-29',
  '0000-01-01',
  '9999-12-31',
  '2026-13-01',
  '2026-00-01',
  '2026-01-00',
  '2026-01-32',
  '2026-04-31',
  '2026-02-30',
  '2026-1-01',
  '26-01-01',
  '2026-01-01T00:00:00',
  '2026-01-01T23:59:59',
  '2026-01-01T24:00:00',
  '2026-01-01T00:60:00',
  '2026-01-01T00:00:60',
  '2026-01-01T00:00:00Z',
  '2026-01-01T00:00:00+01:00',
  '2026-01-01T00:00:00-01:00',
  '2026-01-01T00:00:00+23:59',
  '2026-01-01T00:00:00+24:00',
  '2026-01-01T00:00:00+00:60',
  '2026-01-01T00:00:00.1',
  '2026-01-01T00:00:00.123456789',
  '2026-01-01T00:00:00.1Z',
  '2026-01-01T00:00:00.123+01:00',
  '2026-01-01T00:00:00.',
  '2026-01-01T00:00:00.Z',
  '2026-01-01T00:00:00.1+01:0',
  '2026-01-01T00:00:00.1+01:00x',
  '2026-01-01T00:00:00.1+01:00',
  '2026-01-01T00:00:00.12a',
  '2026-01-01T00:00:00.12Z',
  '2026-01-01T00:00:00Zx',
  '2026-01-01T00:00:00+1:00',
  '2026-01-01 00:00:00',
  '2026-01-01T00:00',
  'December 19, 2026',
  '01/02/2026',
  '',
  'junk',
  '2026-01-01T00:00:00.000Z',
  '2026-01-01T00:00:00+00:00',
  '2026-01-01T00:00:00-23:59',
  '2026-01-01T00:00:00.1-23:59',
  '2026-01-01T00:00:00.1+24:00',
  '2026-01-01T00:00:00.1Zx',
  '2026-01-01T00:00:00.1ZZ',
  '2026-01-01T00:00:00..1',
  '2026-01-01T00:00:00.1.2',
  '2026-01-01T00:00:00+01:00.1',
  '2026-01-01T00:00:00Z+01:00',
  '2026-01-01T00:00:00+01:00Z',
  '2026-01-01T1:00:00',
  '2026-01-01T00:0:00',
  '2026-01-01T00:00:0',
  ' 2026-01-01',
  '2026-01-01 ',
  '2026-01-01T00:00:00 '
];

describe('ISO_TRADED_AT_SQL matches isIso8601Timestamp', () => {
  it.each(CORPUS)('agrees on %j', (value) => {
    expect(sqlSaysIso(value)).toBe(isIso8601Timestamp(value));
  });

  it('agrees on mutated and random spellings', () => {
    // A small seeded generator keeps the fuzz corpus the same on every run.
    let state = 604;
    const next = () => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return state / 2147483648;
    };
    const seeds = [
      '2026-01-01',
      '2026-01-01T00:00:00',
      '2026-01-01T00:00:00Z',
      '2026-01-01T00:00:00.123+01:00',
      '2028-02-29T23:59:59.9-23:59'
    ];
    const alphabet = '0123456789-:T.Z+ ab';
    const mismatches = [];
    for (let i = 0; i < 5000; i++) {
      let value;
      if (i % 2 === 0) {
        const chars = seeds[i % seeds.length].split('');
        const edits = 1 + Math.floor(next() * 3);
        for (let e = 0; e < edits; e++) {
          const at = Math.floor(next() * chars.length);
          const op = Math.floor(next() * 3);
          if (op === 0) chars[at] = alphabet[Math.floor(next() * alphabet.length)];
          else if (op === 1) chars.splice(at, 1);
          else chars.splice(at, 0, alphabet[Math.floor(next() * alphabet.length)]);
        }
        value = chars.join('');
      } else {
        const length = Math.floor(next() * 32);
        value = '';
        for (let j = 0; j < length; j++) value += alphabet[Math.floor(next() * alphabet.length)];
      }
      if (sqlSaysIso(value) !== isIso8601Timestamp(value)) mismatches.push(value);
    }
    expect(mismatches).toEqual([]);
  });
});
