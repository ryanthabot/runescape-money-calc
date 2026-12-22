// Pure XP-calculator tests: no app, no database. The shared curve is the real
// one (#286); the simple curve keeps the arithmetic cases readable.
const xpCurve = require('../../shared/xpCurve');
const { buildXpPlan, NOT_COVERED } = require('../src/services/xpCalculator');

// level -> (level - 1) * 1000, so a range is easy to reason about by hand.
const SIMPLE_CURVE = {
  MAX_LEVEL: 10,
  xpForLevel(level) {
    return (level - 1) * 1000;
  }
};

const PRICE_META = {
  fetched_at: '2026-12-18T00:00:00.000Z',
  age_seconds: 300
};

function method(overrides = {}) {
  return {
    id: 1,
    name: 'A method',
    skill: 'Smithing',
    source: 'seed',
    members: false,
    wiki_url: 'https://runescape.wiki/w/Example',
    prices_known: true,
    profitPerIteration: 200,
    profitPerHour: 500000,
    iterations_per_hour: 2500,
    base_xp: 20,
    xpPerHour: 50000,
    stated_profit: null,
    ...overrides
  };
}

function plan(methods, options = {}) {
  return buildXpPlan({
    skill: 'Smithing',
    from: 1,
    to: 5,
    methods,
    curve: SIMPLE_CURVE,
    priceMeta: PRICE_META,
    now: Date.parse('2026-12-18T00:05:00Z'),
    ...options
  });
}

describe('buildXpPlan', () => {
  it('takes XP-to-target from the shared curve', () => {
    const real = buildXpPlan({
      skill: 'Smithing',
      from: 1,
      to: 99,
      methods: [],
      curve: xpCurve,
      priceMeta: PRICE_META
    });
    expect(real.xp_needed).toBe(13034431);
    expect(real.xp_curve).toEqual({
      kind: 'wiki-stated',
      source: 'RuneScape XP curve',
      max_level: xpCurve.MAX_LEVEL
    });

    const sameLevel = buildXpPlan({
      skill: 'Smithing',
      from: 99,
      to: 99,
      methods: [],
      curve: xpCurve
    });
    expect(sameLevel.xp_needed).toBe(0);
  });

  it('breaks cost-per-XP ties by name in code-unit order, not the machine locale (#879)', () => {
    // Identical economics, so the cost-per-XP ratio ties and the name
    // decides. 'B' sorts before 'a' as UTF-16 code units, but every
    // locale-aware collation orders the lowercase word first at primary
    // strength, so localeCompare would flip this pair by machine.
    const result = plan([method({ id: 2, name: 'apple herb' }), method({ id: 3, name: 'Banana herb' })]);
    expect(result.methods.map((entry) => entry.name)).toEqual(['Banana herb', 'apple herb']);
  });

  it('computes cost per XP, hours to target and total cost from the method economics', () => {
    const result = plan([method()]);
    const entry = result.methods[0];
    // 4000 XP between levels 1 and 5 on the simple curve.
    expect(result.xp_needed).toBe(4000);
    expect(entry.cost_per_xp).toBe(-10); // -500000 / 50000
    expect(entry.hours_to_target).toBe(4000 / 50000);
    expect(entry.estimated_total_cost).toBe(-10 * 4000);
  });

  it('makes a losing method’s cost per XP positive', () => {
    const result = plan([method({ profitPerHour: -100000, xpPerHour: 50000 })]);
    expect(result.methods[0].cost_per_xp).toBe(2);
    expect(result.methods[0].estimated_total_cost).toBe(2 * 4000);
  });

  it('ranks cheapest training first and breaks ties by name', () => {
    const result = plan([
      method({ id: 1, name: 'Costly', profitPerHour: -100000 }),
      method({ id: 2, name: 'B pays', profitPerHour: 500000 }),
      method({ id: 3, name: 'A pays', profitPerHour: 500000 }),
      method({ id: 4, name: 'Break-even', profitPerHour: 0 })
    ]);
    expect(result.methods.map((m) => m.name)).toEqual([
      'A pays',
      'B pays',
      'Break-even',
      'Costly'
    ]);
    expect(result.methods.map((m) => m.cost_per_xp)).toEqual([-10, -10, 0, 2]);
  });

  it('excludes unknown prices and no positive XP rate with their reason, never as 0', () => {
    const result = plan([
      method({ id: 1, name: 'No prices', prices_known: false, profitPerHour: null }),
      method({ id: 2, name: 'No rate', xpPerHour: null, iterations_per_hour: null }),
      method({ id: 3, name: 'Zero XP', xpPerHour: 0 }),
      method({ id: 4, name: 'Usable', profitPerHour: 0 })
    ]);

    expect(result.methods.map((m) => m.name)).toEqual(['Usable']);
    expect(result.excluded).toEqual([
      expect.objectContaining({ id: 1, reason: 'prices_unknown' }),
      expect.objectContaining({ id: 2, reason: 'no_xp_rate' }),
      expect.objectContaining({ id: 3, reason: 'no_xp_rate' })
    ]);
    expect(result.excluded.every((e) => typeof e.message === 'string' && e.message.length > 0)).toBe(true);
  });

  it('keeps only the requested skill, case-insensitively', () => {
    const result = plan(
      [
        method({ id: 1, name: 'Smith', skill: 'Smithing' }),
        method({ id: 2, name: 'Cook', skill: 'Cooking' }),
        method({ id: 3, name: 'No skill', skill: null })
      ],
      { skill: 'smithing' }
    );
    expect(result.methods.map((m) => m.name)).toEqual(['Smith']);
    expect(result.excluded).toEqual([]);
  });

  it('labels every figure with its kind and the price snapshot’s age', () => {
    const result = plan([
      method({ id: 1, name: 'Seed', source: 'seed' }),
      method({ id: 2, name: 'Custom', source: 'custom' })
    ]);

    expect(result.price_kind).toBe('guide price (daily)');
    expect(result.price_fetched_at).toBe(PRICE_META.fetched_at);
    expect(result.price_age_seconds).toBe(300);
    expect(result.as_of).toBe('2026-12-18T00:05:00.000Z');

    const [custom, seed] = result.methods;
    expect(seed.xp_rate_kind).toBe('wiki-stated');
    expect(seed.profit_kind).toBe('live-computed');
    expect(seed.price_age_seconds).toBe(300);
    expect(custom.xp_rate_kind).toBe('user-entered');
  });

  it('carries the wiki’s stated economics as a cross-check for wiki methods', () => {
    // A wiki money-making page: 125,000 XP/hour and 1,000,000 gp/hour stated.
    const wiki = method({
      source: 'wiki-mmg',
      base_xp: 50,
      iterations_per_hour: 2500,
      xpPerHour: 125000,
      stated_profit: 1000000,
      profitPerHour: 1000000
    });
    const entry = plan([wiki]).methods[0];

    expect(entry.wiki_stated).toEqual({
      kind: 'wiki-stated',
      profit_per_hour: 1000000,
      xp_per_hour: 125000,
      cost_per_xp: -8
    });
    // Within the wiki's own rounding: its stated XP/hour and profit are the
    // page's numbers, so the cost per XP is exactly -stated profit / stated XP.
    expect(entry.wiki_stated.cost_per_xp).toBeCloseTo(-1000000 / 125000, 10);
    expect(entry.wiki_stated.xp_per_hour).toBe(50 * 2500);
  });

  it('has no wiki cross-check for a seed without a stated profit', () => {
    expect(plan([method()]).methods[0].wiki_stated).toBeNull();
  });

  it('states what it does not cover', () => {
    const result = plan([]);
    expect(result.not_covered).toBe(NOT_COVERED);
    expect(result.not_covered.join(' ')).toMatch(/boost/i);
    expect(result.not_covered.join(' ')).toMatch(/wastage/i);
    expect(result.not_covered.join(' ')).toMatch(/tax/i);
    expect(result.not_covered.join(' ')).toMatch(/requirements/i);
  });
});
