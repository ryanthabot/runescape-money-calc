// The wiki module's arithmetic, pinned exactly: services/archaeologyCost.js
// is the transcription of Module:Archaeology collection costs, and every
// figure here is either the wiki's own rendered number (accessed 2026-12-20,
// the Chronotes page and the Collections page) or the module's expression
// evaluated by hand.
const archaeologyCost = require('../src/services/archaeologyCost');

describe('buffedArtefactXp (the module outfit buff)', () => {
  it('transcribes floor(experience * 10 * 1.06) / 10 exactly', () => {
    // The wiki's rendered Zarosian IV artefacts (Chronotes page, 2026-12-20):
    // 36,666.7 XP renders as 38,866.7 with outfit, 43,333.3 as 45,933.2.
    expect(archaeologyCost.buffedArtefactXp(36666.7)).toBe(38866.7);
    expect(archaeologyCost.buffedArtefactXp(43333.3)).toBe(45933.2);
    // The +6% is inside the floor: 24500 * 10 * 1.06 = 259700 exactly.
    expect(archaeologyCost.buffedArtefactXp(24500)).toBe(25970);
    expect(archaeologyCost.buffedArtefactXp(0)).toBe(0);
  });

  it('answers null when the store has no experience', () => {
    expect(archaeologyCost.buffedArtefactXp(null)).toBeNull();
    expect(archaeologyCost.buffedArtefactXp(undefined)).toBeNull();
  });
});

describe('lampXpForLevel (Module:Lamp/data with the module clamp)', () => {
  it('reads the transcribed table', () => {
    expect(archaeologyCost.lampXpForLevel(118)).toBe(12592.2);
    expect(archaeologyCost.lampXpForLevel(25)).toBe(391.3);
    expect(archaeologyCost.lampXpForLevel(1)).toBe(66.3);
    expect(archaeologyCost.lampXpForLevel(120)).toBe(12891.5);
  });

  it('clamps into 1..120 and floors the level, as the module does', () => {
    expect(archaeologyCost.lampXpForLevel(0)).toBe(66.3);
    expect(archaeologyCost.lampXpForLevel(-40)).toBe(66.3);
    expect(archaeologyCost.lampXpForLevel(121)).toBe(12891.5);
    expect(archaeologyCost.lampXpForLevel(999)).toBe(12891.5);
    expect(archaeologyCost.lampXpForLevel(118.9)).toBe(12592.2);
  });

  it('answers null without a usable level', () => {
    expect(archaeologyCost.lampXpForLevel(null)).toBeNull();
    expect(archaeologyCost.lampXpForLevel(undefined)).toBeNull();
  });
});

describe('recurringXp (pylon battery / rex skeleton fragments)', () => {
  const xpFor = (level, names, quantities) =>
    archaeologyCost.recurringXp(level, names, quantities);

  it('keeps the stored item name case in the note (the wiki renders it capitalised)', () => {
    // The bucket's stored value is 'Kharid-et pylon battery': only the needle
    // matching is case-insensitive, the note shows the name as stored.
    const answer = xpFor(118, ['Kharid-et pylon battery'], [100]);
    expect(answer.note).toBe(' Includes XP from Kharid-et pylon batteries at level 118.');
  });

  it('reproduces the wiki-recorded Zarosian IV component', () => {
    // The bucket's raw value is singular ('battery'): the rendered note's
    // 'batteries' is the module's own gsub. 0.1 * floor(0.5 * lamp_xp(118))
    // * (100 * 1.2) = 629.6 * 120 = 75552; the rendered row's XP with outfit
    // is 75552 + 254399.7 = 329951.7.
    const answer = xpFor(118, ['Kharid-et pylon battery'], [100]);
    expect(answer.xp).toBe(75552);
    // The module's own footnote, battery pluralised by its gsub.
    expect(answer.note).toBe(' Includes XP from Kharid-et pylon batteries at level 118.');
    expect(answer.known).toBe(true);
  });

  it('applies the module quantity steps: raw, x1.1 at 10+, x1.2 at 100+', () => {
    // Level 25 lamp 391.3 -> xp_per = 0.1 * floor(195.65) = 19.5. The
    // expected values use the module's own expression shapes (the quantity
    // is multiplied first), so the pins are bit-for-bit.
    expect(xpFor(25, ['pylon battery'], [9]).xp).toBe(19.5 * 9); // below 10: raw
    expect(xpFor(25, ['pylon battery'], [10]).xp).toBe(19.5 * (10 * 1.1)); // x1.1
    expect(xpFor(25, ['pylon battery'], [99]).xp).toBe(19.5 * (99 * 1.1)); // x1.1
    expect(xpFor(25, ['pylon battery'], [100]).xp).toBe(19.5 * (100 * 1.2)); // x1.2
    // Dragonkin IV: 150 rex skeleton fragments at level 120 (lamp 12891.5,
    // xp_per 644.5) -> 644.5 * 180, the rendered row's recurring part.
    expect(xpFor(120, ['rex skeleton fragments'], [150]).xp).toBe(644.5 * (150 * 1.2));
  });

  it('treats a missing quantity as 0', () => {
    expect(xpFor(25, ['pylon battery'], []).xp).toBe(0);
    expect(xpFor(25, ['pylon battery'], [null]).xp).toBe(0);
    expect(xpFor(25, ['pylon battery'], [undefined]).xp).toBe(0);
  });

  it('matches the needles as substring finds on the lowercased name', () => {
    expect(archaeologyCost.isRecurringXpItem('Kharid-et Pylon Battery')).toBe(true);
    expect(archaeologyCost.isRecurringXpItem('rex skeleton fragments')).toBe(true);
    expect(archaeologyCost.isRecurringXpItem('Tetracompass piece')).toBe(false);
    expect(archaeologyCost.isRecurringXpItem(null)).toBe(false);

    const answer = xpFor(25, ['robust glass'], [50]);
    expect(answer.xp).toBe(0);
    expect(answer.note).toBe('');
  });

  it('assigns the last matching entry (the module assigns) while notes accumulate', () => {
    // Level 105 lamp 10187.3 -> xp_per = 0.1 * floor(5093.65) = 509.3. The
    // battery entry (qty 10 -> x1.1) computes 5602.3 but the module assigns
    // total_xp again for the rex entry (qty 5, raw) -> 2546.5.
    const answer = xpFor(105, ['pylon battery', 'rex skeleton fragments'], [10, 5]);
    expect(answer.xp).toBe(509.3 * 5);
    expect(answer.note).toBe(
      ' Includes XP from pylon batteries at level 105.' +
        ' Includes XP from rex skeleton fragments at level 105.'
    );
  });

  it('reports the XP unknown when the collection has no level', () => {
    const answer = xpFor(null, ['pylon battery'], [10]);
    expect(answer.xp).toBeNull();
    expect(answer.known).toBe(false);
    expect(answer.note).toContain('Includes XP from pylon batteries at level unknown.');
  });
});

describe('computeCollectionTotals (the module per-collection totals)', () => {
  // The fixture's unit prices: solved from the wiki's recorded per-artefact
  // material costs for Zarosian IV (Collections page, accessed 2026-12-20).
  const PRICES = {
    'Ancient vis': 2115,
    'Samite silk': 2145,
    'Zarosian insignia': 3780,
    'Death rune': 96,
    'Imperial steel': 2378,
    'White oak': 2230,
    'Tyrian purple': 6674,
    Vellum: 2223
  };
  const priceForName = (name) => (name in PRICES ? PRICES[name] : null);

  function totals(collection, artefacts, chronotesPrice = 282) {
    return archaeologyCost.computeCollectionTotals(
      collection,
      artefacts,
      priceForName,
      chronotesPrice
    );
  }

  it('excludes materials whose name starts with the artefact own name', () => {
    const answer = totals(
      { page_name: 'Praetorian hood', name: 'Praetorian hood', level: 114, chronotes: 1096 },
      [
        {
          page_name: 'Praetorian hood',
          chronotes: 1096,
          experience: 36666.7,
          materials: [
            { name: 'Praetorian hood (damaged)', quantity: 1 },
            { name: 'Death rune', quantity: 30 }
          ]
        }
      ]
    );
    expect(answer.materials.map((m) => m.name)).toEqual(['Death rune']);
    expect(answer.materialsCost).toBe(30 * 96);
  });

  it('applies the exclusion literally: any name starting with the artefact name is excluded', () => {
    // The wiki module's starts_with is a plain prefix match, so a material
    // that merely begins with the artefact's name is excluded too.
    const answer = totals(
      { page_name: 'Ancient globe', name: 'Ancient globe', level: 118, chronotes: 1174 },
      [
        {
          page_name: 'Ancient globe',
          chronotes: 1174,
          experience: 43333.3,
          materials: [
            { name: 'Ancient globe shards', quantity: 4 },
            { name: 'White oak', quantity: 20 }
          ]
        }
      ]
    );
    expect(answer.materials.map((m) => m.name)).toEqual(['White oak']);
  });

  it('aggregates quantities by name across artefacts and prices each name once', () => {
    const artefact = (pageName, deathRunes) => ({
      page_name: pageName,
      chronotes: 1096,
      experience: 36666.7,
      materials: [{ name: 'Death rune', quantity: deathRunes }]
    });
    const answer = totals(
      { page_name: 'Aggregation', name: 'Aggregation', level: 114, chronotes: 0 },
      [artefact('Artefact A', 30), artefact('Artefact B', 50)]
    );
    expect(answer.materials).toEqual([{ name: 'Death rune', quantity: 80, price: 96 }]);
    expect(answer.materialsCost).toBe(80 * 96);
  });

  it('sums chronotes with the module own `or 0` for missing values', () => {
    const answer = totals(
      { page_name: 'C', name: 'C', level: 118, chronotes: 6810 },
      [
        { page_name: 'A1', chronotes: 1096, experience: 36666.7, materials: [] },
        { page_name: 'A2', chronotes: null, experience: 36666.7, materials: [] }
      ]
    );
    expect(answer.totalChronotes).toBe(6810 + 1096); // null chronotes folds as 0
    // A collection with no chronotes at all starts from 0, as the module does.
    const empty = totals(
      { page_name: 'D', name: 'D', level: 118, chronotes: null },
      [{ page_name: 'A1', chronotes: null, experience: 36666.7, materials: [] }]
    );
    expect(empty.totalChronotes).toBe(0);
    expect(empty.chronotesValue).toBe(0);
  });

  it('reproduces the recorded Zarosian IV row end-to-end', () => {
    const collection = {
      page_name: 'Zarosian IV',
      name: 'Zarosian IV',
      level: 118,
      chronotes: 6810,
      recurring: ['Kharid-et pylon battery'],
      recurring_quantity: [100]
    };
    const artefacts = [
      {
        page_name: 'Praetorian hood',
        chronotes: 1096,
        experience: 36666.7,
        materials: [
          { name: 'Ancient vis', quantity: 36 },
          { name: 'Samite silk', quantity: 48 },
          { name: 'Zarosian insignia', quantity: 40 },
          { name: 'Death rune', quantity: 30 }
        ]
      },
      {
        page_name: 'Praetorian robes',
        chronotes: 1096,
        experience: 36666.7,
        materials: [
          { name: 'Ancient vis', quantity: 30 },
          { name: 'Samite silk', quantity: 54 },
          { name: 'Zarosian insignia', quantity: 40 },
          { name: 'Death rune', quantity: 50 }
        ]
      },
      {
        page_name: 'Praetorian staff',
        chronotes: 1096,
        experience: 36666.7,
        materials: [
          { name: 'Imperial steel', quantity: 36 },
          { name: 'Ancient vis', quantity: 58 },
          { name: 'Zarosian insignia', quantity: 30 },
          { name: 'Death rune', quantity: 100 }
        ]
      },
      {
        page_name: 'Ancient globe',
        chronotes: 1174,
        experience: 43333.3,
        materials: [
          { name: 'White oak', quantity: 20 },
          { name: 'Tyrian purple', quantity: 54 },
          { name: 'Ancient vis', quantity: 60 }
        ]
      },
      {
        page_name: 'Battle plans',
        chronotes: 1174,
        experience: 43333.3,
        materials: [
          { name: 'Vellum', quantity: 40 },
          { name: 'Tyrian purple', quantity: 60 },
          { name: 'Ancient vis', quantity: 34 }
        ]
      },
      {
        page_name: "'Prima Legio' painting",
        chronotes: 1174,
        experience: 43333.3,
        materials: [
          { name: 'White oak', quantity: 20 },
          { name: 'Samite silk', quantity: 20 },
          { name: 'Tyrian purple', quantity: 74 },
          { name: 'Zarosian insignia', quantity: 20 }
        ]
      }
    ];
    const answer = totals(collection, artefacts);
    // The wiki's rendered row (Chronotes page, 2026-12-20).
    expect(answer.materialsCost).toBe(2749880);
    expect(answer.totalChronotes).toBe(13620);
    expect(answer.chronotesValue).toBe(13620 * 282);
    expect(answer.profit).toBe(3840840 - 2749880);
    expect(answer.xp).toBe(329951.7);
    expect(answer.costPerXp).toBe(-8.33);
    expect(answer.profitPerXp).toBe(3.31);
    expect(answer.xpNote).toBe(' Includes XP from Kharid-et pylon batteries at level 118.');
    expect(answer.unpricedMaterials).toEqual([]);
  });

  it('answers null figures for an unknown price, never a folded 0', () => {
    const answer = totals(
      { page_name: 'C', name: 'C', level: 118, chronotes: 100 },
      [
        {
          page_name: 'A1',
          chronotes: 50,
          experience: 1000,
          materials: [
            { name: 'Death rune', quantity: 10 },
            { name: 'Ghost ink', quantity: 5 }
          ]
        }
      ]
    );
    expect(answer.unpricedMaterials).toEqual(['Ghost ink']);
    expect(answer.materialsCost).toBeNull();
    expect(answer.profit).toBeNull();
    expect(answer.profitPerXp).toBeNull();
    // Chronotes is priced on its own: its figures stay honest.
    expect(answer.totalChronotes).toBe(150);
    expect(answer.chronotesValue).toBe(150 * 282);
    expect(answer.xp).toBe(1060);
    // Cost per XP needs only the materials price, which is unknown too.
    expect(answer.costPerXp).toBeNull();
  });

  it('keeps the materials-only figures when only the Chronotes price is unknown', () => {
    const answer = totals(
      { page_name: 'C', name: 'C', level: 118, chronotes: 100 },
      [{ page_name: 'A1', chronotes: 50, experience: 1000, materials: [{ name: 'Death rune', quantity: 10 }] }],
      null
    );
    expect(answer.materialsCost).toBe(960);
    expect(answer.chronotesValue).toBeNull();
    expect(answer.profit).toBeNull();
    // -960 / 1060 rounds to the wiki table's two decimals.
    expect(answer.costPerXp).toBe(-0.91);
    expect(answer.profitPerXp).toBeNull();
  });

  it('answers null per-XP figures when the collection carries no XP', () => {
    const answer = totals(
      { page_name: 'C', name: 'C', level: 118, chronotes: 100 },
      []
    );
    expect(answer.xp).toBe(0);
    expect(answer.costPerXp).toBeNull();
    expect(answer.profitPerXp).toBeNull();
  });

  it('flags artefacts with no stored experience instead of folding them', () => {
    const answer = totals(
      { page_name: 'C', name: 'C', level: 118, chronotes: 100 },
      [
        { page_name: 'Known', chronotes: 50, experience: 1000, materials: [] },
        { page_name: 'Mystery', chronotes: 50, experience: null, materials: [] }
      ]
    );
    expect(answer.xpKnown).toBe(false);
    expect(answer.xp).toBeNull(); // the sum would be short; the route says why
    expect(answer.xpMissingArtefacts).toEqual(['Mystery']);
    expect(answer.costPerXp).toBeNull();
    expect(answer.profitPerXp).toBeNull();
  });

  it('answers null materials when a stored quantity is missing', () => {
    const answer = totals(
      { page_name: 'C', name: 'C', level: 118, chronotes: 100 },
      [
        {
          page_name: 'A1',
          chronotes: 50,
          experience: 1000,
          materials: [{ name: 'Death rune', quantity: null }]
        }
      ]
    );
    expect(answer.quantityUnknownMaterials).toEqual(['Death rune']);
    expect(answer.materialsCost).toBeNull();
    expect(answer.profit).toBeNull();
  });
});

describe('rankCollections', () => {
  const row = (name, profitPerXp) => ({
    collection: { name },
    profit_per_xp: profitPerXp
  });

  it('ranks by profit per XP, best first, nulls last, ties by name', () => {
    const ranked = archaeologyCost.rankCollections([
      row('Zeta', null),
      row('Mid', 3.31),
      row('Alpha', 6.18),
      row('Beta', null),
      row('Tie B', 3.31),
      row('Tie A', 3.31)
    ]);
    expect(ranked.map((r) => r.collection.name)).toEqual([
      'Alpha',
      'Mid',
      'Tie A',
      'Tie B',
      'Beta',
      'Zeta'
    ]);
  });

  it('breaks ties and the null block in code-unit order, not the machine locale (#879)', () => {
    // 'B' sorts before 'a' as UTF-16 code units, but every locale-aware
    // collation orders the lowercase word first at primary strength, so
    // localeCompare would flip this pair depending on the machine's locale.
    const ranked = archaeologyCost.rankCollections([
      row('alpha ruin', null),
      row('Banana cache', null),
      row('Tie a', 3.31),
      row('Tie B', 3.31)
    ]);
    expect(ranked.map((r) => r.collection.name)).toEqual([
      'Tie B',
      'Tie a',
      'Banana cache',
      'alpha ruin'
    ]);
  });
});
