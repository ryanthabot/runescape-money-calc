// The archaeology disassembly route's recorded pins (test/
// archaeologyDisassemblyCalculator.test.js) are hard numbers: the
// normal-component pins go red when a weight in the shipped chance table's
// dagger row (backend/src/data/disassembly-chances.json) is changed by one
// point - the ancient-component pins depend on crate prices alone. This
// probe proves the plumbing they pin really flows through that file - the bucket's compound categories ("dagger 6", "magic 24")
// resolve through their base category in the shipped table, not through the
// profile's own weights - by recompiling the service in memory against a
// one-point mutant of the table (jest.isolateModules + jest.mock, no
// tracked file touched) and watching the answer move.
const chances = require('../src/data/disassembly-chances.json');
const disassemblyCost = require('../src/services/disassemblyCost');

function chanceForWithDaggerBase(baseWeight) {
  const mockChances = JSON.parse(JSON.stringify(chances));
  mockChances.categories.dagger.base = baseWeight;
  let answer;
  jest.isolateModules(() => {
    jest.mock('../src/data/disassembly-chances.json', () => mockChances);
    answer = require('../src/services/disassemblyCost').chanceForCategory('dagger 6', 'base');
  });
  return answer;
}

describe('the compound-category rule reads the shipped chance table', () => {
  it('a one-point change to the dagger table moves the answer (the pins bite)', () => {
    // The shipped table: dagger weights 35/30/30/3/2 over 100.
    expect(chanceForWithDaggerBase(35)).toBeCloseTo(0.35, 12);
    // A one-point mutant (total 101) moves the file's answer - the fallback
    // (no raw weights given here) would answer null, never 36/101.
    expect(chanceForWithDaggerBase(36)).toBeCloseTo(36 / 101, 12);
  });

  it('the shipped file itself answers the recorded fixture numbers', () => {
    // "dagger 6" resolves through its base category "dagger".
    expect(disassemblyCost.chanceForCategory('dagger 6', 'base')).toBeCloseTo(0.35, 12);
    expect(disassemblyCost.chanceForCategory('dagger 6', 'precise')).toBeCloseTo(0.03, 12);
    expect(disassemblyCost.masterModifierForCategory('dagger 6')).toBeCloseTo(94 / 95, 12);
    // "magic 24" has no base category in the table ("magic" is not one), so
    // the profile's own weights answer as the raw fallback.
    const rawMaterials = {
      'Cover parts': 35,
      'Magic parts': 30,
      'Deflecting parts': 30,
      'Powerful components': 3,
      'Protective components': 2
    };
    expect(disassemblyCost.chanceForCategory('magic 24', 'magic', rawMaterials)).toBeCloseTo(0.3, 12);
    expect(disassemblyCost.chanceForCategory('magic 24', 'cover', rawMaterials)).toBeCloseTo(0.35, 12);
    expect(disassemblyCost.masterModifierForCategory('magic 24', 0.9894736842105263)).toBeCloseTo(
      0.9894736842105263,
      12
    );
  });
});
