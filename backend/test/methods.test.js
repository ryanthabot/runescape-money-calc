const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The methods and guides routes price their figures on the live feed (issue #1513): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));
// Keep the suite offline: no test here may reach the wiki, so the bucket
// client is stubbed to empty result sets (and a read starting a harvest
// would show up as a failure the moment one of these tests asserts on it).
jest.mock('../src/services/wikiBucket', () => ({
  fetchAllRows: jest.fn().mockResolvedValue([]),
  buildQuery: jest.fn(),
  API_URL: 'https://example.invalid'
}));
// Saving a method triggers a background pending-titles pass through the real
// wiki client — answer it from this stub instead of the network.
jest.mock('axios', () => {
  const get = jest.fn().mockResolvedValue({ data: { query: { pages: [] } } });
  const client = { get };
  return { __esModule: true, default: { get, create: () => client }, get, create: () => client };
});

const request = require('supertest');
const app = require('../src/index');
const wikiTitles = require('../src/services/wikiTitles');
const { NAME_MAX } = require('../src/middleware/validate');
const weirdgloop = require('../src/services/weirdgloop');

// Method writes schedule the debounced pending-titles pass; cancel it so no
// pass fires after Jest tears the environment down.
afterAll(() => wikiTitles.cancelPendingTitlesResolution());

// Mock prices (test/weirdgloopMock.js) make seed economics deterministic:
// steel bar = 1324 - (iron ore 545 + 2x coal 167) = 445/iteration.
const SEED_COUNT = 25;
const STEEL = {
  inputTotal: 545 + 2 * 167,
  profitPerIteration: 1324 - (545 + 2 * 167),
  profitPerHour: (1324 - (545 + 2 * 167)) * 2500,
  xpPerHour: 17.5 * 2500
};

async function listMethods(query = '') {
  return request(app).get(`/api/methods${query}`);
}

async function findSeedBySlug(slug) {
  const res = await listMethods('?limit=200');
  return res.body.methods.find((m) => m.slug === slug);
}

describe('GET /api/methods (seeding + decoration)', () => {
  it('seeds methods on the first request', async () => {
    const res = await listMethods();
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(SEED_COUNT);
    expect(res.body.methods).toHaveLength(SEED_COUNT);
    expect(res.body.limit).toBe(50);
    expect(res.body.offset).toBe(0);
  });

  it('decorates methods with live economics (steel bars math)', async () => {
    const steel = await findSeedBySlug('steel-bars');
    expect(steel).toBeDefined();
    expect(steel.name).toBe('Smelting steel bars');
    expect(steel.skill).toBe('Smithing');
    expect(steel.category).toBe('processing');
    expect(steel.members).toBe(false);
    expect(steel.source).toBe('seed');
    // Every entry carries its price with its kind and age, and the guide
    // price beside: with no fresh trade in the feed (the recorded fixture's
    // trades are days old) each one is the guide price, labelled so.
    expect(steel.inputs).toEqual([
      {
        id: 440,
        name: 'Iron ore',
        quantity: 1,
        price: 545,
        price_kind: 'guide',
        price_time: '2026-12-18T00:00:00.000Z',
        price_age_seconds: expect.any(Number),
        guide_price: 545,
        total: 545,
        wiki_url: 'https://runescape.wiki/w/Iron%20ore'
      },
      {
        id: 453,
        name: 'Coal',
        quantity: 2,
        price: 167,
        price_kind: 'guide',
        price_time: '2026-12-18T00:00:00.000Z',
        price_age_seconds: expect.any(Number),
        guide_price: 167,
        total: 334,
        wiki_url: 'https://runescape.wiki/w/Coal'
      }
    ]);
    expect(steel.outputs).toEqual([
      {
        id: 2353,
        name: 'Steel bar',
        quantity: 1,
        price: 1324,
        price_kind: 'guide',
        price_time: '2026-12-18T00:00:00.000Z',
        price_age_seconds: expect.any(Number),
        guide_price: 1324,
        total: 1324,
        wiki_url: 'https://runescape.wiki/w/Steel%20bar',
        tax: 26,
        totalAfterTax: 1298
      }
    ]);
    expect(steel.price_basis).toMatchObject({ basis: 'guide', fetched_at: '2026-12-17T22:00:00.000Z' });
    expect(steel.profitPerIteration).toBe(STEEL.profitPerIteration);
    expect(steel.profitPerHour).toBe(STEEL.profitPerHour);
    expect(steel.xpPerHour).toBe(STEEL.xpPerHour);
    expect(steel.base_xp).toBe(17.5);
    expect(steel.iterations_per_hour).toBe(2500);
  });

  it('decorates requirement lists', async () => {
    const gold = await findSeedBySlug('gold-bars');
    expect(gold.requirements).toEqual(
      expect.arrayContaining([
        { type: 'skill', label: 'Smithing 40', wiki: null },
        { type: 'quest', label: 'Family Crest', wiki: null },
        { type: 'item', label: 'Goldsmith gauntlets', wiki: null }
      ])
    );
  });

  it('seeds carry intensity and resolved guide wiki_urls', async () => {
    const steel = await findSeedBySlug('steel-bars');
    expect(steel.intensity).toBe('Low');
    expect(steel.wiki_url).toContain('Money%20making%20guide/Smelting%20steel%20bars');

    // Seeds with no honest guide equivalent keep the skill-page fallback
    const fallback = await findSeedBySlug('iron-arrows');
    expect(fallback.intensity).toBe('Low');
    expect(fallback.wiki_url).toBe('https://runescape.wiki/w/Fletching');
  });
});

describe('GET /api/methods (filters, sorting, pagination)', () => {
  it('filters by skill case-insensitively', async () => {
    const res = await listMethods('?skill=fletching');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(5);
    expect(res.body.methods.every((m) => m.skill === 'Fletching')).toBe(true);
  });

  it('filters members=f2p and members=members', async () => {
    const f2p = await listMethods('?members=f2p');
    expect(f2p.body.total).toBe(11);
    expect(f2p.body.methods.every((m) => m.members === false)).toBe(true);

    const mem = await listMethods('?members=members');
    expect(mem.body.total).toBe(SEED_COUNT - 11);
    expect(mem.body.methods.every((m) => m.members === true)).toBe(true);
  });

  it('searches names case-insensitively', async () => {
    const res = await listMethods('?search=STEEL');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.methods[0].slug).toBe('steel-bars');
  });

  it('sorts by profit_hr descending by default and keeps nulls last', async () => {
    // Create a custom method with no rate: its profitPerHour must sort last.
    await request(app).post('/api/methods').send({
      name: 'No rate method',
      inputs: [{ id: 995, quantity: 1 }],
      outputs: [{ id: 1342, quantity: 1 }],
      iterations_per_hour: null
    });

    const res = await listMethods('?limit=200');
    const profits = res.body.methods.map((m) => m.profitPerHour);
    const last = profits[profits.length - 1];
    expect(last).toBeNull();
    const nonNull = profits.slice(0, -1);
    for (let i = 1; i < nonNull.length; i++) {
      expect(nonNull[i - 1]).toBeGreaterThanOrEqual(nonNull[i]);
    }
  });

  it('sorts by profit_iter and by name', async () => {
    const byIter = await listMethods('?sort=profit_iter&limit=200');
    const iters = byIter.body.methods.map((m) => m.profitPerIteration);
    for (let i = 1; i < iters.length; i++) {
      expect(iters[i - 1]).toBeGreaterThanOrEqual(iters[i]);
    }

    const byName = await listMethods('?sort=name&direction=asc&limit=200');
    const names = byName.body.methods.map((m) => m.name);
    // Against code-unit order (services/compareCodeUnits.js), not this test
    // machine's own localeCompare — the very locale coupling this PR removes.
    const sorted = [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(names).toEqual(sorted);
  });

  it('orders the name sort in code-unit order, not the machine locale (#879)', async () => {
    // Two custom methods whose names differ in case at the first letter.
    // 'B' sorts before 'a' as UTF-16 code units, but every locale-aware
    // collation orders the lowercase word first at primary strength, so
    // localeCompare would flip this pair depending on the machine's locale.
    for (const name of ['apple bar method', 'Banana bar method']) {
      await request(app).post('/api/methods').send({
        name,
        inputs: [{ id: 995, quantity: 1 }],
        outputs: [{ id: 1342, quantity: 1 }],
        iterations_per_hour: null
      });
    }

    const res = await listMethods('?sort=name&direction=asc&limit=200');
    expect(res.status).toBe(200);
    const names = res.body.methods.map((m) => m.name);
    expect(names.indexOf('Banana bar method')).toBeLessThan(names.indexOf('apple bar method'));
  });

  it('breaks equal-numeric-key ties by name, then id (DOCUMENTATION.md), in code-unit order (#879)', async () => {
    // The numeric sorts tie-break on the name before the id. Each pair is
    // created so that name order differs from id order, which is what makes
    // the assertions bite: without the name tie-break the rows fall back to
    // id, answering the opposite order.
    const sameEconomics = {
      // 2963 - 2133 = 830 per iteration for both, so profitPerIteration and
      // profitPerHour tie exactly.
      inputs: [{ id: 99, quantity: 1 }],
      outputs: [{ id: 139, quantity: 1 }],
      iterations_per_hour: 2000
    };
    // Created Zulu then Aaa: on an ascending sort the id order (Zulu first)
    // is the opposite of the name tie-break (Aaa first).
    for (const name of ['Zulu tied method', 'Aaa tied method']) {
      await request(app).post('/api/methods').send({ name, ...sameEconomics });
    }
    // Created Aaa then Zulu, so on the default descending sort the id order
    // (Aaa first) is the opposite of the negated name tie-break (Zulu first).
    for (const name of ['Aaa null method', 'Zulu null method']) {
      await request(app).post('/api/methods').send({
        name,
        inputs: [{ id: 99, quantity: 1 }],
        outputs: [{ id: 139, quantity: 1 }],
        iterations_per_hour: null
      });
    }

    // Ascending: the tied pair answers by name, Aaa before Zulu — not by id.
    const asc = await listMethods('?sort=profit_iter&direction=asc&limit=200');
    expect(asc.status).toBe(200);
    const ascNames = asc.body.methods.map((m) => m.name);
    expect(ascNames.indexOf('Aaa tied method')).toBeLessThan(ascNames.indexOf('Zulu tied method'));

    // Default profit_hr (descending): the name tie-break follows the
    // direction, so within the null block Zulu answers before Aaa — not id
    // order. DOCUMENTATION.md: rows with equal sort keys fall back to name
    // then id so results reproduce.
    const desc = await listMethods('?limit=200');
    expect(desc.status).toBe(200);
    const descNames = desc.body.methods.map((m) => m.name);
    expect(descNames.indexOf('Zulu null method')).toBeLessThan(descNames.indexOf('Aaa null method'));
    // And the tied pair on the same default sort answers name-descending too.
    expect(descNames.indexOf('Zulu tied method')).toBeLessThan(descNames.indexOf('Aaa tied method'));
  });

  it('paginates with limit and offset', async () => {
    const full = await listMethods('?limit=200');
    const page1 = await listMethods('?limit=5&offset=0');
    const page2 = await listMethods('?limit=5&offset=5');

    expect(page1.body.total).toBe(full.body.total);
    expect(page1.body.methods).toHaveLength(5);
    expect(page2.body.methods).toHaveLength(5);
    expect(page1.body.methods[0].id).not.toBe(page2.body.methods[0].id);
    expect(page1.body.methods.map((m) => m.id)).toEqual(
      full.body.methods.slice(0, 5).map((m) => m.id)
    );
  });

  it('applies the 50/0 defaults when limit/offset are absent', async () => {
    const res = await listMethods('');
    expect(res.status).toBe(200);
    expect(res.body.limit).toBe(50);
    expect(res.body.offset).toBe(0);
  });

  // Regression for #264: malformed limit/offset used to be silently clamped
  // (bare parseInt + clamp); they now answer 422 like the guides list does.
  it('rejects malformed limit/offset with 422 instead of clamping', async () => {
    for (const bad of [
      { limit: 'abc' },
      { limit: '50abc' },
      { limit: 0 },
      { limit: 201 },
      { limit: 1.5 },
      { offset: -1 },
      { offset: 'nope' }
    ]) {
      const res = await request(app).get('/api/methods').query(bad);
      expect(res.status).toBe(422);
      expect(res.body.error.status).toBe(422);
      expect(typeof res.body.error.message).toBe('string');
    }
  });
});

describe('GET /api/methods/:id', () => {
  it('returns a single decorated method', async () => {
    const steel = await findSeedBySlug('steel-bars');
    const res = await request(app).get(`/api/methods/${steel.id}`);
    expect(res.status).toBe(200);
    expect(res.body.method.slug).toBe('steel-bars');
    expect(res.body.method.profitPerIteration).toBe(STEEL.profitPerIteration);
  });

  it('returns 404 for unknown and non-numeric ids', async () => {
    expect((await request(app).get('/api/methods/999999')).status).toBe(404);
    expect((await request(app).get('/api/methods/abc')).status).toBe(404);
  });
});

describe('POST /api/methods', () => {
  const validBody = {
    name: 'Prayer potion mixing (custom)',
    skill: 'Herblore',
    category: 'processing',
    members: true,
    description: 'Custom test method',
    requirements: [{ type: 'skill', label: 'Herblore 38' }],
    inputs: [{ id: 99, quantity: 1 }, { id: 231, name: 'Snape grass', quantity: 1 }],
    outputs: [{ id: 139, quantity: 1 }],
    base_xp: 87.5,
    iterations_per_hour: 2000,
    wiki_url: 'https://runescape.wiki/w/Herblore',
    intensity: 'Medium'
  };

  it('creates a custom method (201) with dump names filled in', async () => {
    const res = await request(app).post('/api/methods').send(validBody);
    expect(res.status).toBe(201);
    expect(res.body.message).toBe('Method created successfully');
    expect(res.body.method.source).toBe('custom');
    expect(res.body.method.name).toBe('Prayer potion mixing (custom)');
    // Ranarr potion (unfinished) name defaulted from the dump
    expect(res.body.method.inputs[0].name).toBe('Ranarr potion (unfinished)');
    // Provided name kept
    expect(res.body.method.inputs[1].name).toBe('Snape grass');
    // 2963 - (2133 + 330) = 500 per iteration
    expect(res.body.method.profitPerIteration).toBe(500);
    expect(res.body.method.profitPerHour).toBe(1000000);
    expect(res.body.method.members).toBe(true);
    expect(res.body.method.intensity).toBe('Medium');

    const list = await listMethods('?limit=200');
    expect(list.body.total).toBe(SEED_COUNT + 8); // + 'No rate method', the #879 name-sort pair and the #879 tie-break quartet from sorting tests
  });

  it('allows a null iterations_per_hour and reports null economics', async () => {
    const res = await request(app).post('/api/methods').send({
      name: 'Slow research method',
      iterations_per_hour: null
    });
    expect(res.status).toBe(201);
    expect(res.body.method.iterations_per_hour).toBeNull();
    expect(res.body.method.profitPerHour).toBeNull();
    expect(res.body.method.xpPerHour).toBeNull();
  });

  it('rejects a bad quantity with 422', async () => {
    for (const quantity of [0, -1, 1.5, 'abc']) {
      const res = await request(app).post('/api/methods').send({
        name: 'Bad quantity',
        inputs: [{ id: 995, quantity }]
      });
      expect(res.status).toBe(422);
      expect(res.body.error.message).toMatch(/quantity/);
    }
  });

  it('rejects an unknown item id with 422', async () => {
    const res = await request(app).post('/api/methods').send({
      name: 'Unknown item',
      inputs: [{ id: 999999, quantity: 1 }]
    });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(/not a known item/);
  });

  it('rejects bad name, category, requirements and non-array inputs with 422', async () => {
    expect((await request(app).post('/api/methods').send({ name: '' })).status).toBe(422);
    expect((await request(app).post('/api/methods').send({ name: 'x'.repeat(201) })).status).toBe(422);
    expect(
      (await request(app).post('/api/methods').send({ name: 'Bad category', category: 'chaos' })).status
    ).toBe(422);
    expect(
      (await request(app).post('/api/methods').send({
        name: 'Bad requirement',
        requirements: [{ type: 'nonsense', label: 'x' }]
      })).status
    ).toBe(422);
    expect(
      (await request(app).post('/api/methods').send({ name: 'Bad inputs', inputs: 'nope' })).status
    ).toBe(422);
  });

  it('rejects a non-wiki wiki_url with 422 and leaves it unsaved', async () => {
    for (const value of [
      'javascript:alert(1)',
      'https://example.com/x',
      'https://runescape.wiki:8080/w/X',
      '//runescape.wiki/w/X',
      'runescape.wiki/w/X',
      42
    ]) {
      const res = await request(app).post('/api/methods').send({ name: 'Bad wiki', wiki_url: value });
      expect(res.status).toBe(422);
      expect(res.body.error.message).toBe(
        'wiki_url must be a runescape.wiki page address, like https://runescape.wiki/w/Fletching'
      );
    }
  });

  it('stores a valid wiki_url trimmed and clears it with empty or null', async () => {
    const created = await request(app).post('/api/methods').send({
      name: 'Wiki ok',
      wiki_url: '  https://runescape.wiki/w/Fletching  '
    });
    expect(created.status).toBe(201);
    expect(created.body.method.wiki_url).toBe('https://runescape.wiki/w/Fletching');
    const id = created.body.method.id;

    const clearedEmpty = await request(app).put(`/api/methods/${id}`).send({ wiki_url: '' });
    expect(clearedEmpty.status).toBe(200);
    expect(clearedEmpty.body.method.wiki_url).toBeNull();

    await request(app).put(`/api/methods/${id}`).send({ wiki_url: 'https://runescape.wiki/w/Fletching' });
    const clearedNull = await request(app).put(`/api/methods/${id}`).send({ wiki_url: null });
    expect(clearedNull.status).toBe(200);
    expect(clearedNull.body.method.wiki_url).toBeNull();
  });
});

describe('PUT /api/methods/:id', () => {
  it('returns 403 for seed methods', async () => {
    const steel = await findSeedBySlug('steel-bars');
    const res = await request(app).put(`/api/methods/${steel.id}`).send({ name: 'Hacked' });
    expect(res.status).toBe(403);
    expect(res.body.error.message).toMatch(/read-only/i);
  });

  it('updates only provided fields on custom methods', async () => {
    const created = await request(app).post('/api/methods').send({
      name: 'Editable method',
      skill: 'Cooking',
      iterations_per_hour: 100
    });
    const id = created.body.method.id;

    const res = await request(app).put(`/api/methods/${id}`).send({ iterations_per_hour: 500 });
    expect(res.status).toBe(200);
    expect(res.body.method.iterations_per_hour).toBe(500);
    // Untouched field survives
    expect(res.body.method.skill).toBe('Cooking');
    expect(res.body.method.name).toBe('Editable method');
  });

  it('rejects invalid updates with 422 and unknown ids with 404', async () => {
    const created = await request(app).post('/api/methods').send({ name: 'Validate me' });
    const id = created.body.method.id;
    expect((await request(app).put(`/api/methods/${id}`).send({ base_xp: -5 })).status).toBe(422);
    expect((await request(app).put('/api/methods/999999').send({ name: 'Nope' })).status).toBe(404);
  });

  // Regression for #1148: a body with no recognised field used to answer
  // 200 "Method updated successfully" without writing anything.
  it('rejects an update carrying no recognised field with 400 and leaves the row unchanged', async () => {
    const created = await request(app).post('/api/methods').send({
      name: 'Untouched method',
      skill: 'Cooking',
      iterations_per_hour: 100
    });
    expect(created.status).toBe(201);
    const id = created.body.method.id;

    for (const body of [{}, { nonsense: 'x', another: 42 }]) {
      const res = await request(app).put(`/api/methods/${id}`).send(body);
      expect(res.status).toBe(400);
      expect(res.body.error.status).toBe(400);
      // The message names what is accepted
      expect(res.body.error.message).toMatch(/name, skill, category/);
      expect(res.body.error.message).toMatch(/iterations_per_hour/);
    }

    const after = (await request(app).get(`/api/methods/${id}`)).body.method;
    expect(after.name).toBe('Untouched method');
    expect(after.skill).toBe('Cooking');
    expect(after.iterations_per_hour).toBe(100);
  });

  // The 400 is decided from the body's own keys (#1186): a no-op PUT must not
  // pay the item-catalogue read the validator needs, so the index stays
  // untouched when the answer is the no-field 400.
  it('answers the no-field 400 without reading the item catalogue', async () => {
    const created = await request(app).post('/api/methods').send({ name: 'Cheap reject' });
    expect(created.status).toBe(201);
    const id = created.body.method.id;

    weirdgloop.getItemMapping.mockClear();
    const res = await request(app).put(`/api/methods/${id}`).send({ nonsense: 'x' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/No fields to update/);
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
  });

  // The swept twelve, hand-kept here on purpose: it is the independent
  // reference the route's one field table must equal. Shared with the two
  // pins below (#1261).
  const sweepCases = [
    ['name', { name: 'Swept name' }, (m) => expect(m.name).toBe('Swept name')],
    ['skill', { skill: 'Smithing' }, (m) => expect(m.skill).toBe('Smithing')],
    ['category', { category: 'combat' }, (m) => expect(m.category).toBe('combat')],
    ['members', { members: false }, (m) => expect(m.members).toBe(false)],
    ['description', { description: 'Swept description' }, (m) => expect(m.description).toBe('Swept description')],
    ['wiki_url', { wiki_url: 'https://runescape.wiki/w/Fletching' }, (m) => expect(m.wiki_url).toBe('https://runescape.wiki/w/Fletching')],
    ['intensity', { intensity: 'High' }, (m) => expect(m.intensity).toBe('High')],
    ['requirements', { requirements: [{ type: 'skill', label: 'Smithing 40' }] }, (m) => {
      expect(m.requirements).toHaveLength(1);
      expect(m.requirements[0].label).toBe('Smithing 40');
    }],
    ['inputs', { inputs: [{ id: 440, quantity: 2 }] }, (m) => {
      expect(m.inputs).toHaveLength(1);
      expect(m.inputs[0].id).toBe(440);
      expect(m.inputs[0].quantity).toBe(2);
    }],
    ['outputs', { outputs: [{ id: 2353, quantity: 1 }] }, (m) => {
      expect(m.outputs).toHaveLength(1);
      expect(m.outputs[0].id).toBe(2353);
      expect(m.outputs[0].quantity).toBe(1);
    }],
    ['base_xp', { base_xp: 100 }, (m) => expect(m.base_xp).toBe(100)],
    ['iterations_per_hour', { iterations_per_hour: 700 }, (m) => expect(m.iterations_per_hour).toBe(700)]
  ];

  // The field list the no-field 400 advertises, parsed from the message
  // itself so the pins watch the contract the route actually sends.
  function messageFieldList(noFieldMessage) {
    const marker = 'send at least one of: ';
    const start = noFieldMessage.indexOf(marker) + marker.length;
    return noFieldMessage.slice(start).split(', ').map((field) => field.trim());
  }

  // The no-field 400 and the write loop must key off the same field set
  // (#1186): one PUT per accepted field proves each one the route names is
  // one the loop writes — a list drift answers 400 (or a silent success)
  // here instead of writing nothing and saying "Method updated successfully".
  it('writes every field the no-field message names, one PUT each', async () => {
    const created = await request(app).post('/api/methods').send({ name: 'Sweep method' });
    expect(created.status).toBe(201);
    const id = created.body.method.id;

    // The message names exactly the fields the route accepts: every field
    // the sweep below writes must be named here (#1186).
    const noFieldMessage = (await request(app).put(`/api/methods/${id}`).send({}))
      .body.error.message;
    expect(noFieldMessage).toMatch(/No fields to update/);
    for (const [field] of sweepCases) {
      expect(noFieldMessage).toContain(field);
    }

    for (const [, body, landed] of sweepCases) {
      const res = await request(app).put(`/api/methods/${id}`).send(body);
      expect(res.status).toBe(200);
      landed(res.body.method);
    }
  });

  // fu-c8ddf688-2's sweep pin, folded into #1261: after the one-table
  // refactor the only drift partner left is the validator. The field list is
  // parsed out of the 400 message itself and must equal the swept set
  // exactly — a field the table gains or loses turns the contract message
  // red here instead of advertising a write the route cannot do.
  it('names exactly the swept field set in the no-field message', async () => {
    const created = await request(app).post('/api/methods').send({ name: 'Contract method' });
    expect(created.status).toBe(201);
    const id = created.body.method.id;

    const noFieldMessage = (await request(app).put(`/api/methods/${id}`).send({}))
      .body.error.message;
    expect(noFieldMessage).toMatch(/No fields to update/);
    const named = messageFieldList(noFieldMessage);
    const swept = sweepCases.map(([field]) => field);

    expect(new Set(named)).toEqual(new Set(swept));
    expect(named).toHaveLength(swept.length);
  });

  // The early no-field guard and the write loop must stay one set: a PUT
  // carrying only a field the message names passes the guard and lands the
  // write, so the route can never advertise a field it cannot update (#1261).
  it('lands a write for a body carrying only each named field', async () => {
    const created = await request(app).post('/api/methods').send({ name: 'Guard method' });
    expect(created.status).toBe(201);
    const id = created.body.method.id;

    const noFieldMessage = (await request(app).put(`/api/methods/${id}`).send({}))
      .body.error.message;
    expect(noFieldMessage).toMatch(/No fields to update/);
    for (const field of messageFieldList(noFieldMessage)) {
      const [, body, landed] = sweepCases.find(([name]) => name === field) || [];
      expect(body).toBeDefined();
      const res = await request(app).put(`/api/methods/${id}`).send(body);
      expect(res.status).toBe(200);
      landed(res.body.method);
    }
  });

  it('a rejected PUT leaves wiki_url unchanged', async () => {
    const created = await request(app).post('/api/methods').send({
      name: 'Keep wiki',
      wiki_url: 'https://runescape.wiki/w/Herblore'
    });
    const id = created.body.method.id;
    const before = (await request(app).get(`/api/methods/${id}`)).body.method.wiki_url;
    const res = await request(app).put(`/api/methods/${id}`).send({ wiki_url: 'javascript:alert(1)' });
    expect(res.status).toBe(422);
    const after = (await request(app).get(`/api/methods/${id}`)).body.method.wiki_url;
    expect(after).toBe(before);
  });
});

describe('POST /api/methods/:id/duplicate', () => {
  it('duplicates a seed into an editable custom copy (201)', async () => {
    const steel = await findSeedBySlug('steel-bars');
    const res = await request(app).post(`/api/methods/${steel.id}/duplicate`);
    expect(res.status).toBe(201);
    expect(res.body.method.name).toBe('Smelting steel bars (copy)');
    expect(res.body.method.source).toBe('custom');
    expect(res.body.method.profitPerIteration).toBe(STEEL.profitPerIteration);
    expect(res.body.method.id).not.toBe(steel.id);

    // The copy is editable, unlike its seed parent
    const put = await request(app).put(`/api/methods/${res.body.method.id}`).send({ iterations_per_hour: 1000 });
    expect(put.status).toBe(200);
    expect(put.body.method.iterations_per_hour).toBe(1000);
  });

  it('returns 404 for unknown and non-numeric ids', async () => {
    expect((await request(app).post('/api/methods/999999/duplicate')).status).toBe(404);
    expect((await request(app).post('/api/methods/abc/duplicate')).status).toBe(404);
  });

  // Regression (issue #1185): the copy name truncates at NAME_MAX - 7 code
  // units to reserve ' (copy)'. A surrogate pair straddling that cut used to
  // be split, storing a lone surrogate — mojibake in the app. The copy must
  // stay well-formed text that passes the name ceiling.
  it('duplicating a name whose astral character straddles the truncation cut keeps the name well-formed', async () => {
    // Exactly NAME_MAX code units, the astral character (2 code units)
    // sitting across the cut at NAME_MAX - 7: its high surrogate lands at
    // index NAME_MAX - 8 and its low surrogate at index NAME_MAX - 7.
    const name = 'a'.repeat(NAME_MAX - 8) + '\uD83D\uDD25' + 'b'.repeat(6);
    expect(name).toHaveLength(NAME_MAX);
    const created = await request(app).post('/api/methods').send({ name });
    expect(created.status).toBe(201);

    const res = await request(app).post(`/api/methods/${created.body.method.id}/duplicate`);
    expect(res.status).toBe(201);
    const copy = res.body.method.name;
    expect(copy.endsWith(' (copy)')).toBe(true);
    expect(copy).toHaveLength(NAME_MAX - 1); // the pair backed off, suffix kept
    // Well-formed text: code-point iteration finds no half of a pair alone.
    const loneSurrogates = Array.from(copy).filter(
      (ch) => ch.length === 1 && ch.codePointAt(0) >= 0xd800 && ch.codePointAt(0) <= 0xdfff
    );
    expect(loneSurrogates).toEqual([]);
  });
});

describe('DELETE /api/methods/:id', () => {
  it('returns 403 for seed methods', async () => {
    const steel = await findSeedBySlug('steel-bars');
    const res = await request(app).delete(`/api/methods/${steel.id}`);
    expect(res.status).toBe(403);
    expect(res.body.error.message).toMatch(/read-only/i);
  });

  it('deletes custom methods', async () => {
    const before = await listMethods('?limit=200');
    const created = await request(app).post('/api/methods').send({ name: 'Delete me' });
    const id = created.body.method.id;

    const res = await request(app).delete(`/api/methods/${id}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(id);

    const after = await listMethods('?limit=200');
    expect(after.body.total).toBe(before.body.total);
    expect((await request(app).get(`/api/methods/${id}`)).status).toBe(404);
  });

  it('returns 404 for unknown ids', async () => {
    expect((await request(app).delete('/api/methods/999999')).status).toBe(404);
  });
});

describe('intensity field (custom methods)', () => {
  it('creates a custom method with intensity and round-trips it through list/detail', async () => {
    const created = await request(app).post('/api/methods').send({
      name: 'Intense method',
      intensity: 'High'
    });
    expect(created.status).toBe(201);
    expect(created.body.method.intensity).toBe('High');

    const detail = await request(app).get(`/api/methods/${created.body.method.id}`);
    expect(detail.body.method.intensity).toBe('High');

    const list = await listMethods('?search=Intense method');
    expect(list.body.methods[0].intensity).toBe('High');
  });

  it('defaults intensity to null when omitted', async () => {
    const created = await request(app).post('/api/methods').send({ name: 'Calm method' });
    expect(created.status).toBe(201);
    expect(created.body.method.intensity).toBeNull();
  });

  it('updates and clears intensity via PUT', async () => {
    const created = await request(app).post('/api/methods').send({
      name: 'Retunable method',
      intensity: 'Low'
    });
    const id = created.body.method.id;

    const changed = await request(app).put(`/api/methods/${id}`).send({ intensity: 'Medium' });
    expect(changed.status).toBe(200);
    expect(changed.body.method.intensity).toBe('Medium');

    const cleared = await request(app).put(`/api/methods/${id}`).send({ intensity: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.method.intensity).toBeNull();
  });

  it('duplicates carry the seed intensity into the copy', async () => {
    const steel = await findSeedBySlug('steel-bars');
    const res = await request(app).post(`/api/methods/${steel.id}/duplicate`);
    expect(res.status).toBe(201);
    expect(res.body.method.intensity).toBe('Low');
  });

  it('rejects non-string and over-long intensity values with 422', async () => {
    const badNumber = await request(app).post('/api/methods').send({ name: 'Bad intensity A', intensity: 3 });
    expect(badNumber.status).toBe(422);
    expect(badNumber.body.error.message).toMatch(/intensity/);

    const badLength = await request(app).post('/api/methods').send({
      name: 'Bad intensity B',
      intensity: 'x'.repeat(51)
    });
    expect(badLength.status).toBe(422);
    expect(badLength.body.error.message).toMatch(/at most 50/);
  });
});

describe('seed self-update (methodsSeed upsert)', () => {
  const seedFile = require('../src/data/seed-methods.json');
  const { seedMethods } = require('../src/services/methodsSeed');
  const { getDatabase } = require('../src/models/database');

  function seedBySlug(slug) {
    return seedFile.find((method) => method.slug === slug);
  }

  it('corrects drifted seed rows (wiki_url, intensity) on re-seed', () => {
    const db = getDatabase();
    db.prepare(
      "UPDATE methods SET wiki_url = 'https://runescape.wiki/w/Oops', intensity = 'Banana', updated_at = '2020-01-01 00:00:00' WHERE slug = 'steel-bars'"
    ).run();

    seedMethods();

    const row = db
      .prepare('SELECT wiki_url, intensity, updated_at FROM methods WHERE slug = ?')
      .get('steel-bars');
    expect(row.wiki_url).toBe(seedBySlug('steel-bars').wiki_url);
    expect(row.intensity).toBe(seedBySlug('steel-bars').intensity);
    expect(row.updated_at).not.toBe('2020-01-01 00:00:00');
  });

  it('does not churn updated_at when no seed field differs', () => {
    const db = getDatabase();
    db.prepare("UPDATE methods SET updated_at = '2020-01-01 00:00:00' WHERE slug = 'steel-bars'").run();

    seedMethods();

    const row = db.prepare('SELECT updated_at FROM methods WHERE slug = ?').get('steel-bars');
    expect(row.updated_at).toBe('2020-01-01 00:00:00');
  });

  it('never touches custom rows, even ones squatting a seed slug', () => {
    const db = getDatabase();
    // Legacy-database collision: a custom row occupies the seed's slug, so
    // the seed's INSERT OR IGNORE is a no-op for it too.
    db.prepare("DELETE FROM methods WHERE slug = 'gold-bars'").run();
    db.prepare(
      `INSERT INTO methods (slug, name, skill, category, members, description, requirements,
         inputs, outputs, base_xp, iterations_per_hour, wiki_url, intensity, source)
       VALUES ('gold-bars', 'My own gold method', 'Smithing', 'processing', 1, NULL, '[]',
         '[]', '[]', 0, NULL, 'https://example.com/mine', 'High', 'custom')`
    ).run();

    seedMethods();

    const squatter = db
      .prepare('SELECT name, wiki_url, intensity, source FROM methods WHERE slug = ?')
      .get('gold-bars');
    expect(squatter.source).toBe('custom');
    expect(squatter.name).toBe('My own gold method');
    expect(squatter.wiki_url).toBe('https://example.com/mine');
    expect(squatter.intensity).toBe('High');

    // Other seeds are still corrected in the same pass
    const steel = db.prepare('SELECT wiki_url FROM methods WHERE slug = ?').get('steel-bars');
    expect(steel.wiki_url).toBe(seedBySlug('steel-bars').wiki_url);
  });

  it('re-adds the intensity column on databases created before it existed', () => {
    const db = getDatabase();
    db.prepare('ALTER TABLE methods DROP COLUMN intensity').run();

    seedMethods();

    const columns = db.prepare('PRAGMA table_info(methods)').all().map((c) => c.name);
    expect(columns).toContain('intensity');
    const steel = db.prepare('SELECT intensity FROM methods WHERE slug = ?').get('steel-bars');
    expect(steel.intensity).toBe(seedBySlug('steel-bars').intensity);
  });
});

describe('wiki_url decoration source', () => {
  const { getDatabase } = require('../src/models/database');
  const { pageUrl } = require('../src/services/wiki');

  it('builds wiki_url from the catalogue name, not the stored entry text', async () => {
    const res = await request(app).post('/api/methods').send({
      name: 'Catalogue name test',
      inputs: [{ id: 440, name: 'Custom label', quantity: 1 }],
      outputs: [{ id: 2353, name: 'Another label', quantity: 1 }]
    });
    expect(res.status).toBe(201);
    expect(res.body.method.inputs[0].name).toBe('Custom label');
    expect(res.body.method.inputs[0].wiki_url).toBe(pageUrl('Iron ore'));
    expect(res.body.method.outputs[0].wiki_url).toBe(pageUrl('Steel bar'));
  });

  it('returns null wiki_url for an id absent from the catalogue', async () => {
    const db = getDatabase();
    const info = db.prepare("INSERT INTO methods (slug, name, skill, category, members, description, requirements, inputs, outputs, base_xp, iterations_per_hour, wiki_url, intensity, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'custom')").run(
      'null-wiki-url-test', 'Null wiki url test', null, null, 0, null, '[]',
      JSON.stringify([{ id: 999999, name: 'Ghost item', quantity: 1 }]), '[]', 0, null, null, null
    );
    const id = Number(info.lastInsertRowid);
    const detail = await request(app).get('/api/methods/' + id);
    expect(detail.status).toBe(200);
    expect(detail.body.method.inputs[0].wiki_url).toBeNull();
    expect(detail.body.method.inputs[0].price).toBeNull();
  });
});
