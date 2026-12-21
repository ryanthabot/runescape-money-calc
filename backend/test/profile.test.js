const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

jest.mock('axios', () => {
  const get = jest.fn();
  const create = jest.fn(() => ({ get: jest.fn(), interceptors: { response: { use: jest.fn() } } }));
  return { __esModule: true, default: { get, create }, get, create };
});
jest.mock('../src/services/upstreamLimiter', () => ({
  reserve: jest.fn().mockResolvedValue(undefined),
  slowDown: jest.fn(),
  penalizeUntil: jest.fn()
}));

const request = require('supertest');
const app = require('../src/index');
const { getDatabase } = require('../src/models/database');
const hiscores = require('../src/services/hiscores');
const playerData = require('../src/services/playerData');

const SKILL_COUNT = 30;

function makeCsv(levels) {
  return Array.from({ length: SKILL_COUNT }, (_, i) => {
    const lvl = (levels && levels[i] != null) ? levels[i] : 1 + i;
    const xp = lvl * 1000;
    return `${i + 1},${lvl},${xp}`;
  }).join('\n');
}

function axiosMock() {
  return require('axios').default;
}

// The import endpoint now also fetches the quest snapshot from Jagex's
// documented Player Data API (part 2, services/playerData.js). This suite
// pins the skills half, so every adventurers-log call is answered with a
// minimal well-formed quest body (empty quests map, no top-level qp) while
// the per-test stubs above keep driving the hiscores half.
axiosMock().get.mockImplementation(async (url) => {
  const target = String(url);
  if (target.includes('/m=adventurers-log/')) {
    return { status: 200, data: { name: 'TestChar', qp_max: 477, quests: {} } };
  }
  if (target.includes('/m=hiscore/')) {
    return { status: 200, data: makeCsv() };
  }
  throw new Error(`unexpected upstream URL in test: ${target}`);
});

describe('POST /api/profile', () => {
  it('imports a character by name and stores skills (201)', async () => {
    axiosMock().get.mockResolvedValueOnce({ status: 200, data: makeCsv() });
    const res = await request(app).post('/api/profile').send({ name: 'TestChar' });
    expect(res.status).toBe(201);
    expect(res.body.profile.name).toBe('TestChar');
    expect(Array.isArray(res.body.profile.skills)).toBe(true);
    expect(res.body.profile.skills.length).toBe(SKILL_COUNT);
    const overall = res.body.profile.skills.find((s) => s.skill === 'Overall');
    expect(overall).toBeDefined();
    expect(overall.level).toBe(1);
    // The lite-ws protocol order, pinned through the real store-and-serve path.
    // On the old website display order this fails: it lists Strength before
    // Defence, so Defence would get level 4 and Strength level 3.
    const levelsByName = Object.fromEntries(
      res.body.profile.skills.map((s) => [s.skill, s.level])
    );
    expect(levelsByName.Defence).toBe(3);
    expect(levelsByName.Strength).toBe(4);
    expect(levelsByName.Constitution).toBe(5);
    expect(levelsByName.Cooking).toBe(9);
    expect(levelsByName.Runecrafting).toBe(22);
    expect(levelsByName.Hunter).toBe(23);
    expect(levelsByName.Construction).toBe(24);
  });

  it('rejects missing name with 422', async () => {
    const res = await request(app).post('/api/profile').send({});
    expect(res.status).toBe(422);
  });

  it('returns 404 when the character is not found upstream', async () => {
    axiosMock().get.mockRejectedValueOnce(Object.assign(new Error('not found'), {
      response: { status: 404, headers: {} }
    }));
    const res = await request(app).post('/api/profile').send({ name: 'GhostChar' });
    expect(res.status).toBe(404);
  });
});

describe('GET /api/profile', () => {
  it('serves stored profiles without calling upstream', async () => {
    const before = axiosMock().get.mock.calls.length;
    const res = await request(app).get('/api/profile');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.profiles)).toBe(true);
    expect(res.body.profiles.length).toBeGreaterThanOrEqual(1);
    expect(axiosMock().get.mock.calls.length).toBe(before);
  });
});

describe('GET /api/profile/:name', () => {
  it('serves a stored profile by name', async () => {
    const res = await request(app).get('/api/profile/TestChar');
    expect(res.status).toBe(200);
    expect(res.body.profile.name).toBe('TestChar');
    // This route orders rows by skill name, so compare per-skill values, never
    // array positions. Same pin as the import above: the old display order
    // would give Defence level 4 and Strength level 3.
    const levelsByName = Object.fromEntries(
      res.body.profile.skills.map((s) => [s.skill, s.level])
    );
    expect(levelsByName.Defence).toBe(3);
    expect(levelsByName.Strength).toBe(4);
    expect(levelsByName.Constitution).toBe(5);
    expect(levelsByName.Cooking).toBe(9);
    expect(levelsByName.Runecrafting).toBe(22);
    expect(levelsByName.Hunter).toBe(23);
    expect(levelsByName.Construction).toBe(24);
  });

  it('returns 404 for an unknown profile', async () => {
    const res = await request(app).get('/api/profile/NoSuchChar');
    expect(res.status).toBe(404);
  });
});

describe('case-insensitive de-duplication', () => {
  it('does not create a duplicate profile for a case-variant name', async () => {
    axiosMock().get.mockResolvedValueOnce({ status: 200, data: makeCsv() });
    const res = await request(app).post('/api/profile').send({ name: 'testchar' });
    expect(res.status).toBe(201);

    const list = await request(app).get('/api/profile');
    const names = list.body.profiles.map((p) => p.name.toLowerCase());
    const count = names.filter((n) => n === 'testchar').length;
    expect(count).toBe(1);
  });
});

// --- Issue #543 -------------------------------------------------------------

describe('GET /api/profile/:name: names containing a percent', () => {
  it('answers 404 (never 500) for a name containing an encoded percent', async () => {
    // "100%25" is the properly encoded form of "100%". Express's route param
    // is already decoded to "100%", so the route's own decodeURIComponent
    // sees a trailing lone percent and throws URIError — answering 500.
    // An unstored name is simply "no such profile".
    const res = await request(app).get('/api/profile/100%25');
    expect(res.status).toBe(404);
    expect(res.body.error.message).toBe('Profile not found');
  });

  it('answers an app-worded 400 (never Express wording) for a raw unencoded percent in the path', async () => {
    // A client that forgets to encode the percent ("100%" raw in the URL)
    // cannot be decoded by Express before any route runs: its router throws
    // its own URIError ("Failed to decode param '100%'") with status 400, and
    // the shared error handler used to pass that framework wording through.
    // The answer stays 400 — the request path is malformed — but in the
    // app's own words.
    const res = await request(app).get('/api/profile/100%');
    expect(res.status).toBe(400);
    expect(res.body.error.status).toBe(400);
    expect(res.body.error.message).toBe('Malformed URL encoding in the request path');
  });

  it('serves a stored profile whose name contains a literal percent', async () => {
    // A dispatching stub (not a Once value): whatever earlier tests in this
    // file left on the mock, both upstream fetches answer correctly here.
    axiosMock().get.mockImplementation(async (url) => {
      const target = String(url);
      if (target.includes('/m=adventurers-log/')) {
        return { status: 200, data: { name: 'Zez%100', qp_max: 477, quests: {} } };
      }
      if (target.includes('/m=hiscore/')) {
        return { status: 200, data: makeCsv() };
      }
      throw new Error(`unexpected upstream URL in test: ${target}`);
    });
    const imported = await request(app).post('/api/profile').send({ name: 'Zez%100' });
    expect(imported.status).toBe(201);

    // The client encodes the name once; the route must read Express's
    // already-decoded param. Decoding again silently mis-reads "Zez%100"
    // ("%10" is a valid escape) and answers 404 for a stored profile.
    const res = await request(app).get(`/api/profile/${encodeURIComponent('Zez%100')}`);
    expect(res.status).toBe(200);
    expect(res.body.profile.name).toBe('Zez%100');
  });
});

describe('POST /api/profile: re-importing an existing profile', () => {
  it('keeps the original imported_at and bumps only refreshed_at', async () => {
    // A dispatching stub (not Once values): both imports answer correctly
    // whatever earlier tests in this file left on the mock.
    axiosMock().get.mockImplementation(async (url) => {
      const target = String(url);
      if (target.includes('/m=adventurers-log/')) {
        return { status: 200, data: { name: 'ReImportChar', qp_max: 477, quests: {} } };
      }
      if (target.includes('/m=hiscore/')) {
        return { status: 200, data: makeCsv() };
      }
      throw new Error(`unexpected upstream URL in test: ${target}`);
    });

    // Clear the upstream response caches so the first POST really reaches
    // the mocked HTTP (an earlier test in this file may have fetched a
    // name under the same cache key).
    hiscores.clearCache();
    playerData.clearCache();
    const first = await request(app).post('/api/profile').send({ name: 'ReImportChar' });
    expect(first.status).toBe(201);

    // Label both timestamps back to a known past instant, so the second
    // import's writes are distinguishable however fast the test runs.
    const db = getDatabase();
    db.prepare(
      `UPDATE player_profiles
         SET imported_at = '2026-01-01 00:00:00', refreshed_at = '2026-01-01 00:00:00'
       WHERE LOWER(name) = LOWER(?)`
    ).run('ReImportChar');

    // Re-import: clear the upstream response caches again so this POST also
    // really reaches the mocked HTTP.
    hiscores.clearCache();
    playerData.clearCache();
    const second = await request(app).post('/api/profile').send({ name: 'ReImportChar' });
    expect(second.status).toBe(201);

    const row = db.prepare(
      'SELECT imported_at, refreshed_at FROM player_profiles WHERE LOWER(name) = LOWER(?)'
    ).get('ReImportChar');
    // The first-import time survives; only the refresh moves.
    expect(row.imported_at).toBe('2026-01-01 00:00:00');
    expect(row.refreshed_at).not.toBe('2026-01-01 00:00:00');
    expect(second.body.profile.imported_at).toBe('2026-01-01 00:00:00');
  });
});

// The website display order the hiscores client used before the lite-ws
// protocol-order fix (#472): lite-ws slot i's values were stored under this
// name at this position. Historical record — the rows old code wrote look
// exactly like this, insertion order = slot order.
const LEGACY_DISPLAY_ORDER = [
  'Overall', 'Attack', 'Strength', 'Defence', 'Ranged', 'Prayer', 'Magic',
  'Runecrafting', 'Hitpoints', 'Crafting', 'Mining', 'Smithing', 'Fishing',
  'Cooking', 'Firemaking', 'Woodcutting', 'Agility', 'Herblore', 'Thieving',
  'Fletching', 'Slayer', 'Farming', 'Construction', 'Hunter', 'Summoning',
  'Dungeoneering', 'Divination', 'Invention', 'Archaeology', 'Necromancy'
];

// The lite-ws protocol order: slot i really is this skill. What #472 made the
// client label — with slot 4 still under the pre-#543 name Hitpoints.
const PROTOCOL_ORDER_OLD_NAMES = [
  'Overall', 'Attack', 'Defence', 'Strength', 'Hitpoints', 'Ranged', 'Prayer',
  'Magic', 'Cooking', 'Woodcutting', 'Fletching', 'Fishing', 'Firemaking',
  'Crafting', 'Smithing', 'Mining', 'Herblore', 'Agility', 'Thieving', 'Slayer',
  'Farming', 'Runecrafting', 'Hunter', 'Construction', 'Summoning',
  'Dungeoneering', 'Divination', 'Invention', 'Archaeology', 'Necromancy'
];

describe('GET /api/profile/:name: profiles imported before the slot-order fix (#472)', () => {
  // Writes the rows exactly the old code wrote them: lite-ws slot i's values
  // (level i + 1, xp (i + 1) × 1000) under label i, inserted in slot order —
  // the rowid order the table still carries.
  function insertStoredProfile(name, labels) {
    const db = getDatabase();
    db.prepare(
      `INSERT INTO player_profiles (name, imported_at, refreshed_at)
       VALUES (?, '2026-01-01 00:00:00', '2026-01-01 00:00:00')`
    ).run(name);
    const insert = db.prepare(
      `INSERT INTO player_profile_skills (profile_name, skill, level, xp, rank)
       VALUES (?, ?, ?, ?, NULL)`
    );
    labels.forEach((label, slot) => insert.run(name, label, slot + 1, (slot + 1) * 1000));
  }

  it('serves a pre-#472 profile with correctly labelled skills, without a re-import', async () => {
    insertStoredProfile('LegacyChar', LEGACY_DISPLAY_ORDER);

    const res = await request(app).get('/api/profile/LegacyChar');
    expect(res.status).toBe(200);
    expect(res.body.profile.skills.length).toBe(30);

    const byName = Object.fromEntries(res.body.profile.skills.map((s) => [s.skill, s.level]));
    // Slot 2's values (level 3): the old code labelled them Strength; the
    // protocol order calls that slot Defence. Slot 8's values (level 9):
    // old label Hitpoints, really Cooking.
    expect(byName.Defence).toBe(3);
    expect(byName.Strength).toBe(4);
    expect(byName.Cooking).toBe(9);
    // Slot 4's values (level 5) are the HP skill, under RS3's official name.
    expect(byName.Constitution).toBe(5);
    // No stale label survives where the two orders disagree.
    expect(res.body.profile.skills.some((s) => s.skill === 'Hitpoints')).toBe(false);
  });

  it('serves slot-4 rows stored under the old Hitpoints label as Constitution', async () => {
    // A profile imported between #472 and the official-name change: rows in
    // protocol order with slot 4 labelled Hitpoints. The values are correct;
    // only the label needs the official name on the way out.
    insertStoredProfile('MidEraChar', PROTOCOL_ORDER_OLD_NAMES);

    const res = await request(app).get('/api/profile/MidEraChar');
    expect(res.status).toBe(200);
    const byName = Object.fromEntries(res.body.profile.skills.map((s) => [s.skill, s.level]));
    expect(byName.Constitution).toBe(5);
    // And nothing else is relabelled: a protocol-order profile must never be
    // mistaken for a legacy one (the two orders disagree from slot 2), or
    // every value would move to the wrong name.
    expect(byName.Defence).toBe(3);
    expect(byName.Strength).toBe(4);
    expect(res.body.profile.skills.some((s) => s.skill === 'Hitpoints')).toBe(false);
  });

  it('serves a pre-#472 profile with one malformed upstream row (a mid-list gap) correctly labelled', async () => {
    // Legacy code labelled lite-ws slot i with LEGACY_DISPLAY_SKILLS[i] and
    // skipped a malformed upstream CSV row: slot 3's line was unparseable, so
    // its label and values are missing and every later row sits one place
    // early in the rowid order. A position-for-position check fails at the
    // gap and relabels nothing — the whole profile would serve website-display
    // labels over protocol-order values, wrong names from the gap onward.
    const GAP_SLOT = 3;
    const db = getDatabase();
    db.prepare(
      `INSERT INTO player_profiles (name, imported_at, refreshed_at)
       VALUES (?, '2026-01-01 00:00:00', '2026-01-01 00:00:00')`
    ).run('GappedLegacyChar');
    const insert = db.prepare(
      `INSERT INTO player_profile_skills (profile_name, skill, level, xp, rank)
       VALUES (?, ?, ?, ?, NULL)`
    );
    LEGACY_DISPLAY_ORDER.forEach((label, slot) => {
      if (slot === GAP_SLOT) return; // the malformed row the parser skipped
      insert.run('GappedLegacyChar', label, slot + 1, (slot + 1) * 1000);
    });

    const res = await request(app).get('/api/profile/GappedLegacyChar');
    expect(res.status).toBe(200);
    expect(res.body.profile.skills.length).toBe(29); // the gap slot is absent

    const byName = Object.fromEntries(res.body.profile.skills.map((s) => [s.skill, s.level]));
    // The gap must shift the match, not cancel it: every stored row keeps its
    // own slot's values under its slot's protocol name. The gap slot itself
    // (slot 3, protocol Strength) lost its values with the malformed row and
    // is simply absent.
    expect(byName.Defence).toBe(3);
    expect(byName.Strength).toBeUndefined();
    expect(byName.Constitution).toBe(5); // stored under the old label Ranged
    expect(byName.Cooking).toBe(9); // stored under the old label Hitpoints
    expect(byName.Ranged).toBe(6);
    expect(res.body.profile.skills.some((s) => s.skill === 'Hitpoints')).toBe(false);
  });
});

// --- Issue #743 -------------------------------------------------------------

describe('GET /api/profile/:name: sparse protocol-order profiles are not relabelled', () => {
  // Writes a profile as the current client stores it: SKILLS[slot] as the
  // label and slot + 1 as the level, for each slot present, in slot order.
  function insertProtocolProfile(name, slots) {
    const db = getDatabase();
    db.prepare(
      `INSERT INTO player_profiles (name, imported_at, refreshed_at)
       VALUES (?, '2026-01-01 00:00:00', '2026-01-01 00:00:00')`
    ).run(name);
    const insert = db.prepare(
      `INSERT INTO player_profile_skills (profile_name, skill, level, xp, rank)
       VALUES (?, ?, ?, ?, NULL)`
    );
    for (const slot of slots) {
      insert.run(name, hiscores.SKILLS[slot], slot + 1, (slot + 1) * 1000);
    }
  }

  it('serves protocol labels when the Strength row is missing', async () => {
    // [Overall, Attack, Defence, Ranged, Prayer] is an increasing subsequence
    // of the legacy display order, so order alone called it legacy and served
    // Defence's values under Strength's name. No evidence pair is complete.
    insertProtocolProfile('SparseProtocolChar', [0, 1, 2, 5, 6]);

    const res = await request(app).get('/api/profile/SparseProtocolChar');
    expect(res.status).toBe(200);
    const byName = Object.fromEntries(res.body.profile.skills.map((s) => [s.skill, s.level]));
    expect(byName.Defence).toBe(3);
    expect(byName.Strength).toBeUndefined();
    expect(byName.Ranged).toBe(6);
    expect(byName.Prayer).toBe(7);
  });

  it('serves Hunter under its own name when Construction is missing', async () => {
    // The same shape on the second ambiguous pair: [Overall, Attack, Defence,
    // Hunter] maps to legacy slots 0, 1, 3, 23 and used to serve Hunter's
    // values as Construction's.
    insertProtocolProfile('SparseHunterChar', [0, 1, 2, 22]);

    const res = await request(app).get('/api/profile/SparseHunterChar');
    expect(res.status).toBe(200);
    const byName = Object.fromEntries(res.body.profile.skills.map((s) => [s.skill, s.level]));
    expect(byName.Defence).toBe(3);
    expect(byName.Hunter).toBe(23);
    expect(byName.Construction).toBeUndefined();
  });
});

// --- Issue #860 -------------------------------------------------------------

describe('GET /api/profile/:name: every disagreeing pair is legacy evidence', () => {
  // Writes rows exactly as the old code wrote them: one row per stored label,
  // in slot order (rowid order), with the given values.
  function insertRows(name, rows) {
    const db = getDatabase();
    db.prepare(
      `INSERT INTO player_profiles (name, imported_at, refreshed_at)
       VALUES (?, '2026-01-01 00:00:00', '2026-01-01 00:00:00')`
    ).run(name);
    const insert = db.prepare(
      `INSERT INTO player_profile_skills (profile_name, skill, level, xp, rank)
       VALUES (?, ?, ?, ?, NULL)`
    );
    for (const [skill, level] of rows) insert.run(name, skill, level, level * 1000);
  }

  it('relabels when the only disagreeing pair is Runecrafting/Crafting', async () => {
    // [Runecrafting, Crafting] is an increasing subsequence of the legacy
    // display order (slots 7 and 9, Hitpoints' row missing), and the two
    // orders disagree on that pair: protocol has Crafting at 13 before
    // Runecrafting at 21. Neither Strength/Defence nor Construction/Hunter is
    // complete, so the old two-pair check called it ambiguous and served the
    // legacy labels as they were. The stored order is the legacy one, so the
    // pair proves the profile legacy: slot 7's values are Magic's, slot 9's
    // Woodcutting's.
    insertRows('LegacyRunecraftingCraftingChar', [['Runecrafting', 8], ['Crafting', 10]]);

    const res = await request(app).get('/api/profile/LegacyRunecraftingCraftingChar');
    expect(res.status).toBe(200);
    const byName = Object.fromEntries(res.body.profile.skills.map((s) => [s.skill, s.level]));
    expect(byName.Magic).toBe(8);
    expect(byName.Woodcutting).toBe(10);
    expect(byName.Runecrafting).toBeUndefined();
    expect(byName.Crafting).toBeUndefined();
  });

  it('compares the stored Hitpoints label as Constitution when deriving the evidence', async () => {
    // A protocol-order profile from between #472 and the official-name
    // change, missing Strength's row: [Overall, Attack, Defence, Hitpoints]
    // is protocol slots 0, 1, 2, 4 and an increasing legacy subsequence
    // (0, 1, 3, 8). Read as its own legacy slot, Hitpoints would make
    // Defence/Hitpoints look inverted; as Constitution (protocol 4) it is
    // not, so the profile stays protocol order and Hitpoints is only
    // renamed on the way out.
    insertRows('GappedProtocolHitpointsChar', [
      ['Overall', 1], ['Attack', 2], ['Defence', 3], ['Hitpoints', 5]
    ]);

    const res = await request(app).get('/api/profile/GappedProtocolHitpointsChar');
    expect(res.status).toBe(200);
    const byName = Object.fromEntries(res.body.profile.skills.map((s) => [s.skill, s.level]));
    expect(byName.Defence).toBe(3);
    expect(byName.Constitution).toBe(5);
    expect(byName.Strength).toBeUndefined();
    expect(res.body.profile.skills.some((s) => s.skill === 'Hitpoints')).toBe(false);
  });
});