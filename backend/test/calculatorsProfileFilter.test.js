const { useThrowawayDataDir } = require('./setup');

// Throwaway database before the app is required (see setup.js).
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The calculators price their figures on the live feed (issue #1514): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const { run, getDatabase } = require('../src/models/database');
const weirdgloopMock = require('./weirdgloopMock');
const wikiHarvest = require('../src/services/wikiHarvest');
const dropHarvest = require('../src/services/dropHarvest');
const machines = require('../src/data/invention-machines.json');
const smithingProfit = require('../src/services/smithingProfit');

// Deterministic clock: the catalogue mock was fetched at 00:00, the request
// runs five minutes later.
const NOW = Date.parse('2026-12-18T00:05:00Z');

function seedProfile(name, inventionLevel) {
  run('INSERT INTO player_profiles (name) VALUES (?)', [name]);
  run(
    `INSERT INTO player_profile_skills (profile_name, skill, level, xp, rank)
     VALUES (?, 'Invention', ?, 0, 0)`,
    [name, inventionLevel]
  );
}

// One below / at / above profile per machine, so every level gate is pinned
// on all three sides.
const LEVELS = {};
for (const [key, machine] of Object.entries(machines)) {
  const level = machine.inventionLevel;
  LEVELS[key] = {
    below: `Below ${key} ${level - 1}`,
    at: `At ${key} ${level}`,
    above: `Above ${key} ${level + 1}`
  };
}

beforeAll(() => {
  for (const [key, machine] of Object.entries(machines)) {
    const level = machine.inventionLevel;
    seedProfile(LEVELS[key].below, level - 1);
    seedProfile(LEVELS[key].at, level);
    seedProfile(LEVELS[key].above, level + 1);
  }
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(() => jest.restoreAllMocks());

function machineByName(res, key) {
  return res.body.machines.find((machine) => machine.machine === key);
}

describe('the machine calculators without a profile', () => {
  it('lists every machine with no profile fields', async () => {
    const res = await request(app).get('/api/calculators/machines').expect(200);
    expect(res.body.count).toBe(Object.keys(machines).length);
    expect(res.body.machines.map((machine) => machine.machine).sort()).toEqual(
      Object.keys(machines).sort()
    );
    expect(res.body).not.toHaveProperty('profile');
    for (const machine of res.body.machines) {
      expect(machine).not.toHaveProperty('requirements');
      expect(machine.invention_level).toBe(machines[machine.machine].inventionLevel);
    }
  });

  it('keeps the single-machine answer exactly as before', async () => {
    const res = await request(app).get('/api/calculators/machines/plank-maker').expect(200);
    expect(res.body.invention_level).toBe(99);
    expect(res.body).not.toHaveProperty('profile');
    expect(res.body).not.toHaveProperty('requirements');
  });

  it('keeps the alchemiser answer exactly as before (no requirement fields)', async () => {
    const res = await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 1342 })
      .expect(200);
    expect(res.body).not.toHaveProperty('profile');
    expect(res.body).not.toHaveProperty('requirements');
    expect(res.body).not.toHaveProperty('invention_level');
  });
});

describe('?profile= annotates the machines', () => {
  it('pins below, at and above each machine level', async () => {
    for (const [key, machine] of Object.entries(machines)) {
      const level = machine.inventionLevel;

      const below = await request(app)
        .get('/api/calculators/machines')
        .query({ profile: LEVELS[key].below })
        .expect(200);
      expect(machineByName(below, key).requirements).toEqual({
        met: false,
        missing: [{ type: 'skill', skill: 'Invention', needed: level, have: level - 1 }]
      });

      for (const which of ['at', 'above']) {
        const res = await request(app)
          .get('/api/calculators/machines')
          .query({ profile: LEVELS[key][which] })
          .expect(200);
        expect(machineByName(res, key).requirements).toEqual({ met: true, missing: [] });
      }
    }
  });

  it('matches the profile name case-insensitively and serves its stored spelling', async () => {
    const res = await request(app)
      .get('/api/calculators/machines')
      .query({ profile: LEVELS.alchemiser.at.toLowerCase() })
      .expect(200);
    expect(res.body.profile).toEqual({ name: LEVELS.alchemiser.at });
  });

  it('annotates a single machine and the alchemiser', async () => {
    const res = await request(app)
      .get('/api/calculators/machines/plank-maker')
      .query({ profile: LEVELS['plank-maker'].below })
      .expect(200);
    expect(res.body.profile).toEqual({ name: LEVELS['plank-maker'].below });
    expect(res.body.requirements).toEqual({
      met: false,
      missing: [{ type: 'skill', skill: 'Invention', needed: 99, have: 98 }]
    });

    const alchemiser = await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 1342, profile: LEVELS.alchemiser.below })
      .expect(200);
    expect(alchemiser.body.invention_level).toBe(72);
    expect(alchemiser.body.requirements).toEqual({
      met: false,
      missing: [{ type: 'skill', skill: 'Invention', needed: 72, have: 71 }]
    });
  });
});

describe('?profile=&can_do=1', () => {
  it('keeps only the machines a level 90 profile can build', async () => {
    const res = await request(app)
      .get('/api/calculators/machines')
      .query({ profile: LEVELS['partial-potion-producer'].at, can_do: '1' })
      .expect(200);
    expect(res.body.machines.map((machine) => machine.machine).sort()).toEqual([
      'alchemiser',
      'partial-potion-producer'
    ]);
    expect(res.body.machines.every((machine) => machine.requirements.met)).toBe(true);
  });

  it('can_do=0 keeps every machine (annotation only)', async () => {
    const res = await request(app)
      .get('/api/calculators/machines')
      .query({ profile: LEVELS.alchemiser.below, can_do: '0' })
      .expect(200);
    expect(res.body.count).toBe(Object.keys(machines).length);
  });

  it('hides a single machine the profile cannot build', async () => {
    const res = await request(app)
      .get('/api/calculators/machines/plank-maker')
      .query({ profile: LEVELS['plank-maker'].below, can_do: '1' })
      .expect(404);
    expect(res.body.error).toEqual({ message: 'Machine not available to this profile', status: 404 });

    await request(app)
      .get('/api/calculators/machines/plank-maker')
      .query({ profile: LEVELS['plank-maker'].at, can_do: '1' })
      .expect(200);
  });

  it('hides the alchemiser below level 72 and serves it at 72', async () => {
    await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 1342, profile: LEVELS.alchemiser.below, can_do: '1' })
      .expect(404);
    await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 1342, profile: LEVELS.alchemiser.at, can_do: '1' })
      .expect(200);
  });
});

describe('profile errors', () => {
  it('answers 404 for an unknown profile on every machine endpoint', async () => {
    const cases = [
      ['/api/calculators/machines', {}],
      ['/api/calculators/machines/plank-maker', {}],
      ['/api/calculators/alchemiser', { itemId: 1342 }]
    ];
    for (const [path, query] of cases) {
      const res = await request(app)
        .get(path)
        .query({ ...query, profile: 'Nobody Here' })
        .expect(404);
      expect(res.body.error).toEqual({ message: 'Profile not found', status: 404 });
    }
  });

  it('answers 422 for malformed profile/can_do params', async () => {
    const cases = [
      { can_do: '1' },
      { profile: '' },
      { profile: 'x'.repeat(201) },
      { profile: LEVELS.alchemiser.at, can_do: 'maybe' },
      { profile: ['a', 'b'] }
    ];
    for (const path of ['/api/calculators/machines', '/api/calculators/machines/plank-maker']) {
      for (const query of cases) {
        const res = await request(app).get(path).query(query).expect(422);
        expect(res.body.error.status).toBe(422);
        expect(typeof res.body.error.message).toBe('string');
      }
    }
    const alchemiser = await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 1342, can_do: '1' })
      .expect(422);
    expect(alchemiser.body.error.status).toBe(422);
  });
});

describe('the reads start no upstream work', () => {
  it('lists machines and rejects profiles without touching the catalogue', async () => {
    const harvestSpy = jest.spyOn(wikiHarvest, 'runMethodsHarvest');
    try {
      await request(app)
        .get('/api/calculators/machines')
        .query({ profile: LEVELS.alchemiser.at })
        .expect(200);
      await request(app).get('/api/calculators/machines').query({ profile: 'Nobody Here' }).expect(404);
      await request(app)
        .get('/api/calculators/machines/plank-maker')
        .query({ profile: LEVELS['plank-maker'].below, can_do: '1' })
        .expect(404);
      expect(weirdgloopMock.getItemMapping).not.toHaveBeenCalled();
      expect(harvestSpy).not.toHaveBeenCalled();
    } finally {
      harvestSpy.mockRestore();
    }
  });

  it('a priced request uses only the normal catalogue path', async () => {
    await request(app)
      .get('/api/calculators/machines/plank-maker')
      .query({ profile: LEVELS['plank-maker'].at })
      .expect(200);
    expect(weirdgloopMock.getItemMapping).toHaveBeenCalledTimes(1);
  });
});

// --- the four skill money-makers ---------------------------------------------
//
// The same ?profile=&can_do= guard over the row stores that already carry one
// skill level each: the monsters' per-version Slayer level (a members-only
// flag is the one player requirement the profile cannot check), the seed's
// Farming level, the collection's Archaeology level and the smithing row's
// Smithing level. The monster's own combat level and life points are its
// stats, never a player requirement.

function seedSkillProfile(name, skill, level) {
  run('INSERT INTO player_profiles (name) VALUES (?)', [name]);
  run(
    `INSERT INTO player_profile_skills (profile_name, skill, level, xp, rank)
     VALUES (?, ?, ?, 0, 0)`,
    [name, skill, level]
  );
}

function seedSkilllessProfile(name) {
  run('INSERT INTO player_profiles (name) VALUES (?)', [name]);
}

// The malformed-profile param set every skill money-maker must reject, shared
// by the four suites below.
const BAD_PROFILE_PARAMS = [
  { can_do: '1' },
  { profile: '' },
  { profile: 'x'.repeat(201) },
  { profile: 'slayer70', can_do: 'maybe' }
];

describe('the drops calculator with a profile', () => {
  beforeAll(() => {
    seedSkillProfile('slayer69', 'Slayer', 69);
    seedSkillProfile('slayer70', 'Slayer', 70);
    seedSkilllessProfile('noslayer');
  });

  beforeEach(() => {
    getDatabase().exec('DELETE FROM monsters; DELETE FROM monster_drops;');
    // An upgraded database gains drop_value on its next harvest; the route
    // tolerates its absence, so the suite adds it the way the drops suite does.
    dropHarvest.ensureDropValueColumn(getDatabase());
    // Two versions of one page: Brown at Slayer 1 (free to play), White at
    // Slayer 70 (members only) with stats only a monster owns.
    const stmt = getDatabase().prepare(
      `INSERT INTO monsters
         (page_name, version_anchor, name, combat_level, life_points,
          slayer_category, slayer_level, is_members_only)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    stmt.run('Profile chicken', 'Brown', 'Profile chicken', 2, 500, '["birds"]', 1, 0);
    stmt.run('Profile chicken', 'White', 'Profile chicken', 200, 5000, '["birds"]', 70, 1);
  });

  function dropsCalc(query) {
    return request(app).get('/api/calculators/drops').query(query);
  }

  it('serves the answer with no verdict fields when no profile is given', async () => {
    const res = await dropsCalc({ monster: 'Profile chicken' }).expect(200);
    expect(res.body).not.toHaveProperty('profile');
    expect(res.body.monster.versions.map((v) => v.version_anchor)).toEqual(['Brown', 'White']);
    for (const version of res.body.monster.versions) {
      expect(version).not.toHaveProperty('can_do');
      expect(version).not.toHaveProperty('missing_requirements');
      expect(version).not.toHaveProperty('uncheckable_requirements');
    }
  });

  it('annotates each version below and at its Slayer level', async () => {
    const below = await dropsCalc({ monster: 'Profile chicken', profile: 'slayer69' }).expect(200);
    expect(below.body.profile).toEqual({ name: 'slayer69' });
    const [brownBelow, whiteBelow] = below.body.monster.versions;
    expect(brownBelow.can_do).toBe(true);
    expect(brownBelow.missing_requirements).toEqual([]);
    expect(whiteBelow.can_do).toBe(false);
    expect(whiteBelow.missing_requirements).toEqual([
      {
        type: 'skill',
        skill: 'Slayer',
        label: 'Slayer 70',
        needed: 70,
        have: 69,
        recommended: false
      }
    ]);

    const at = await dropsCalc({ monster: 'Profile chicken', profile: 'slayer70' }).expect(200);
    for (const version of at.body.monster.versions) {
      expect(version.can_do).toBe(true);
      expect(version.missing_requirements).toEqual([]);
    }
  });

  it('reports a members-only version as uncheckable, never as met or missing', async () => {
    const res = await dropsCalc({ monster: 'Profile chicken', profile: 'slayer70' }).expect(200);
    const [brown, white] = res.body.monster.versions;
    // The free-to-play version has nothing the profile cannot check.
    expect(brown.uncheckable_requirements).toEqual([]);
    // The members flag is a requirement, but one the profile cannot check -
    // so it never blocks, and the version survives can_do=1.
    expect(white.can_do).toBe(true);
    expect(white.uncheckable_requirements).toEqual([
      { type: 'members', label: 'Members-only monster' }
    ]);
  });

  it('never treats the monster stats as player requirements', async () => {
    const res = await dropsCalc({ monster: 'Profile chicken', profile: 'noslayer' }).expect(200);
    for (const version of res.body.monster.versions) {
      const labels = [
        ...version.missing_requirements.map((entry) => entry.label),
        ...version.uncheckable_requirements.map((entry) => entry.label)
      ];
      // Only the Slayer label and the members flag: no combat-level or
      // life-point entry anywhere in either verdict.
      expect(labels.every((label) => /^Slayer \d+$/.test(label) || label === 'Members-only monster')).toBe(true);
    }
  });

  it('reports the Slayer requirement uncheckable for a profile without a Slayer row', async () => {
    const res = await dropsCalc({ monster: 'Profile chicken', profile: 'noslayer' }).expect(200);
    const [brown, white] = res.body.monster.versions;
    expect(brown.can_do).toBe(true);
    expect(white.can_do).toBe(true);
    expect(brown.uncheckable_requirements).toEqual([
      { type: 'skill', label: 'Slayer 1', skill: 'Slayer', reason: 'unknown skill' }
    ]);
    expect(white.uncheckable_requirements).toEqual([
      { type: 'skill', label: 'Slayer 70', skill: 'Slayer', reason: 'unknown skill' },
      { type: 'members', label: 'Members-only monster' }
    ]);
  });

  it('can_do=1 keeps only the versions the character can fight', async () => {
    const res = await dropsCalc({
      monster: 'Profile chicken',
      profile: 'slayer69',
      can_do: '1'
    }).expect(200);
    expect(res.body.monster.versions.map((version) => version.version_anchor)).toEqual(['Brown']);

    // Slayer met: both versions survive - the members flag never filters.
    const all = await dropsCalc({
      monster: 'Profile chicken',
      profile: 'slayer70',
      can_do: '1'
    }).expect(200);
    expect(all.body.monster.versions).toHaveLength(2);
  });

  it('answers 404 when can_do=1 leaves no version, before the catalogue is read', async () => {
    const stmt = getDatabase().prepare(
      `INSERT INTO monsters
         (page_name, version_anchor, name, combat_level, life_points,
          slayer_category, slayer_level, is_members_only)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    stmt.run('Profile imp', '', 'Profile imp', 71, 2000, '[]', 70, 0);
    const res = await dropsCalc({
      monster: 'Profile imp',
      profile: 'slayer69',
      can_do: '1'
    }).expect(404);
    expect(res.body.error).toEqual({ message: 'Monster not available to this profile', status: 404 });
    expect(weirdgloopMock.getItemMapping).not.toHaveBeenCalled();
  });

  it('serves a drops-only store (no versions) under can_do=1', async () => {
    getDatabase()
      .prepare(
        `INSERT INTO monster_drops
           (page_name, dropped_from, line_key, item_name, item_id, quantity_low,
            quantity_high, rolls, rarity_raw, rarity_fraction, rare_drop_table,
            needs_exact_rarity, drop_value)
         VALUES ('Profile drops-only', NULL, 'profile-line-1', 'Coins', 995,
                 1, 1, 1, 'Always', 1, 0, NULL, 1)`
      )
      .run();
    const res = await dropsCalc({
      monster: 'Profile drops-only',
      profile: 'slayer69',
      can_do: '1'
    }).expect(200);
    expect(res.body.monster.versions).toEqual([]);
    expect(res.body.drops).toHaveLength(1);
    expect(res.body.profile).toEqual({ name: 'slayer69' });
  });

  it('answers 404 for an unknown profile before the catalogue is read', async () => {
    const res = await dropsCalc({ monster: 'Profile chicken', profile: 'Nobody Here' }).expect(404);
    expect(res.body.error).toEqual({ message: 'Profile not found', status: 404 });
    expect(weirdgloopMock.getItemMapping).not.toHaveBeenCalled();
  });

  it('answers 422 for malformed profile/can_do params', async () => {
    for (const bad of BAD_PROFILE_PARAMS) {
      const res = await dropsCalc({ monster: 'Profile chicken', ...bad }).expect(422);
      expect(res.body.error.status).toBe(422);
      expect(typeof res.body.error.message).toBe('string');
    }
  });
});

describe('the farming calculator with a profile', () => {
  beforeAll(() => {
    seedSkillProfile('farming50', 'Farming', 50);
    seedSkillProfile('farming70', 'Farming', 70);
    seedSkilllessProfile('nofarming');
  });

  beforeEach(() => {
    getDatabase().exec('DELETE FROM farming_seeds;');
    getDatabase()
      .prepare(
        `INSERT INTO farming_seeds
           (page_name, seed_name, level, patches_json, seed_amount, growth_cycles,
            cycle_minutes, yield_per_harvest_raw, plant_xp, check_xp, harvest_xp,
            patch_xp, crop_names_json, crop_item_ids_json, protections_json,
            crop_json, updated_at)
         VALUES ('Profile seed', 'Profile seed', 60, '[]', 4, 1, 40, NULL,
                 NULL, NULL, NULL, NULL, '[]', '[]', '[]', NULL, NULL)`
      )
      .run();
  });

  function farmingCalc(query) {
    return request(app).get('/api/calculators/farming').query(query);
  }

  it('keeps the seed-requirement level and no verdict fields without a profile', async () => {
    const res = await farmingCalc({ seed: 'Profile seed' }).expect(200);
    expect(res.body.inputs).toMatchObject({
      level: 60,
      level_kind: 'wiki-stated (seed requirement)'
    });
    expect(res.body).not.toHaveProperty('profile');
    expect(res.body).not.toHaveProperty('can_do');
    expect(res.body).not.toHaveProperty('missing_requirements');
    expect(res.body).not.toHaveProperty('uncheckable_requirements');
  });

  it("defaults the yield input to the character's own level, labelled", async () => {
    const res = await farmingCalc({ seed: 'Profile seed', profile: 'farming70' }).expect(200);
    expect(res.body.profile).toEqual({ name: 'farming70' });
    expect(res.body.can_do).toBe(true);
    expect(res.body.missing_requirements).toEqual([]);
    expect(res.body.inputs).toMatchObject({ level: 70, level_kind: 'profile' });
  });

  it("reports a seed above the character's level as missing with needed and have", async () => {
    const res = await farmingCalc({ seed: 'Profile seed', profile: 'farming50' }).expect(200);
    expect(res.body.can_do).toBe(false);
    expect(res.body.missing_requirements).toEqual([
      {
        type: 'skill',
        skill: 'Farming',
        label: 'Farming 60',
        needed: 60,
        have: 50,
        recommended: false
      }
    ]);
    expect(res.body.uncheckable_requirements).toEqual([]);
    // The yield still answers at the character's own level, labelled as such.
    expect(res.body.inputs).toMatchObject({ level: 50, level_kind: 'profile' });
  });

  it("an explicit ?level= wins over the profile's own level", async () => {
    const res = await farmingCalc({
      seed: 'Profile seed',
      profile: 'farming70',
      level: '88'
    }).expect(200);
    expect(res.body.inputs).toMatchObject({ level: 88, level_kind: 'user-entered' });
    // The verdict still reads the seed's stored requirement, not the override.
    expect(res.body.can_do).toBe(true);
    expect(res.body.missing_requirements).toEqual([]);
  });

  it('a profile without a Farming row: uncheckable verdict, seed-requirement fallback', async () => {
    const res = await farmingCalc({ seed: 'Profile seed', profile: 'nofarming' }).expect(200);
    expect(res.body.can_do).toBe(true);
    expect(res.body.uncheckable_requirements).toEqual([
      { type: 'skill', label: 'Farming 60', skill: 'Farming', reason: 'unknown skill' }
    ]);
    expect(res.body.inputs).toMatchObject({
      level: 60,
      level_kind: 'wiki-stated (seed requirement)'
    });
  });

  it('can_do=1 hides a seed the character cannot grow, before the catalogue is read', async () => {
    const res = await farmingCalc({
      seed: 'Profile seed',
      profile: 'farming50',
      can_do: '1'
    }).expect(404);
    expect(res.body.error).toEqual({ message: 'Seed not available to this profile', status: 404 });
    expect(weirdgloopMock.getItemMapping).not.toHaveBeenCalled();

    await farmingCalc({ seed: 'Profile seed', profile: 'farming70', can_do: '1' }).expect(200);
  });

  it('answers 404 for an unknown profile before the catalogue is read', async () => {
    const res = await farmingCalc({ seed: 'Profile seed', profile: 'Nobody Here' }).expect(404);
    expect(res.body.error).toEqual({ message: 'Profile not found', status: 404 });
    expect(weirdgloopMock.getItemMapping).not.toHaveBeenCalled();
  });

  it('answers 422 for malformed profile/can_do params', async () => {
    for (const bad of BAD_PROFILE_PARAMS) {
      const res = await farmingCalc({ seed: 'Profile seed', ...bad }).expect(422);
      expect(res.body.error.status).toBe(422);
      expect(typeof res.body.error.message).toBe('string');
    }
  });
});

describe('the archaeology calculator with a profile', () => {
  beforeAll(() => {
    seedSkillProfile('arch60', 'Archaeology', 60);
    seedSkillProfile('arch70', 'Archaeology', 70);
    seedSkilllessProfile('noarch');
  });

  beforeEach(() => {
    getDatabase().exec(
      'DELETE FROM archaeology_collections; DELETE FROM archaeology_collection_artefacts;' +
        ' DELETE FROM archaeology_artefacts; DELETE FROM archaeology_artefact_materials;'
    );
    const stmt = getDatabase().prepare(
      'INSERT INTO archaeology_collections (page_name, name, level, chronotes) VALUES (?, ?, ?, ?)'
    );
    stmt.run('Arch low', 'Arch low', 50, 100);
    stmt.run('Arch high', 'Arch high', 70, 100);
  });

  function archaeologyCalc(query) {
    return request(app).get('/api/calculators/archaeology').query(query);
  }

  function collectionByName(res, name) {
    return res.body.collections.find((row) => row.collection.name === name);
  }

  it('serves every collection with no verdict fields when no profile is given', async () => {
    const res = await archaeologyCalc({}).expect(200);
    expect(res.body.count).toBe(2);
    expect(res.body).not.toHaveProperty('profile');
    for (const row of res.body.collections) {
      expect(row).not.toHaveProperty('can_do');
      expect(row).not.toHaveProperty('missing_requirements');
      expect(row).not.toHaveProperty('uncheckable_requirements');
    }
  });

  it('annotates each collection below and at its Archaeology level', async () => {
    const res = await archaeologyCalc({ profile: 'arch60' }).expect(200);
    expect(res.body.profile).toEqual({ name: 'arch60' });
    const low = collectionByName(res, 'Arch low');
    expect(low.can_do).toBe(true);
    expect(low.missing_requirements).toEqual([]);
    const high = collectionByName(res, 'Arch high');
    expect(high.can_do).toBe(false);
    expect(high.missing_requirements).toEqual([
      {
        type: 'skill',
        skill: 'Archaeology',
        label: 'Archaeology 70',
        needed: 70,
        have: 60,
        recommended: false
      }
    ]);
  });

  it('can_do=1 keeps only the collections the character can make, recounting', async () => {
    const res = await archaeologyCalc({ profile: 'arch60', can_do: '1' }).expect(200);
    expect(res.body.count).toBe(1);
    expect(res.body.collections.map((row) => row.collection.name)).toEqual(['Arch low']);
    // The top-level answer recomputes over the survivors.
    expect(res.body.prices_known).toBe(false);
  });

  it('a profile without an Archaeology row: uncheckable, never filtered', async () => {
    const res = await archaeologyCalc({ profile: 'noarch', can_do: '1' }).expect(200);
    expect(res.body.count).toBe(2);
    for (const row of res.body.collections) {
      expect(row.can_do).toBe(true);
      expect(row.uncheckable_requirements).toEqual([
        {
          type: 'skill',
          label: `Archaeology ${row.collection.level}`,
          skill: 'Archaeology',
          reason: 'unknown skill'
        }
      ]);
    }
  });

  it('answers 404 for an unknown profile before the store or catalogue is read', async () => {
    const res = await archaeologyCalc({ profile: 'Nobody Here' }).expect(404);
    expect(res.body.error).toEqual({ message: 'Profile not found', status: 404 });
    expect(weirdgloopMock.getItemMapping).not.toHaveBeenCalled();
  });

  it('answers 422 for malformed profile/can_do params', async () => {
    for (const bad of BAD_PROFILE_PARAMS) {
      const res = await archaeologyCalc(bad).expect(422);
      expect(res.body.error.status).toBe(422);
      expect(typeof res.body.error.message).toBe('string');
    }
  });
});

describe('the smithing calculator with a profile', () => {
  // The rune table is the one metal whose rows all share a level above 1
  // (level 50), so below/at/above profiles have three distinct sides to pin.
  const RUNE_ROWS = smithingProfit.getRows('rune').length;

  beforeAll(() => {
    seedSkillProfile('smith49', 'Smithing', 49);
    seedSkillProfile('smith51', 'Smithing', 51);
    seedSkilllessProfile('nosmith');
  });

  function smithingCalc(query) {
    return request(app).get('/api/calculators/smithing').query(query);
  }

  it('serves every row with no verdict fields when no profile is given', async () => {
    const res = await smithingCalc({ metal: 'rune' }).expect(200);
    expect(res.body.rows).toHaveLength(RUNE_ROWS);
    expect(res.body).not.toHaveProperty('profile');
    for (const row of res.body.rows) {
      expect(row.level).toBe(50);
      expect(row).not.toHaveProperty('can_do');
      expect(row).not.toHaveProperty('missing_requirements');
      expect(row).not.toHaveProperty('uncheckable_requirements');
    }
  });

  it('annotates every row below and above the Smithing level', async () => {
    const below = await smithingCalc({ metal: 'rune', profile: 'smith49' }).expect(200);
    expect(below.body.profile).toEqual({ name: 'smith49' });
    expect(below.body.rows).toHaveLength(RUNE_ROWS);
    for (const row of below.body.rows) {
      expect(row.can_do).toBe(false);
      expect(row.missing_requirements).toEqual([
        {
          type: 'skill',
          skill: 'Smithing',
          label: 'Smithing 50',
          needed: 50,
          have: 49,
          recommended: false
        }
      ]);
    }

    const above = await smithingCalc({ metal: 'rune', profile: 'smith51' }).expect(200);
    for (const row of above.body.rows) {
      expect(row.can_do).toBe(true);
      expect(row.missing_requirements).toEqual([]);
    }
  });

  it('can_do=1 keeps only the rows the character can smith', async () => {
    const below = await smithingCalc({ metal: 'rune', profile: 'smith49', can_do: '1' }).expect(200);
    expect(below.body.rows).toEqual([]);

    const above = await smithingCalc({ metal: 'rune', profile: 'smith51', can_do: '1' }).expect(200);
    expect(above.body.rows).toHaveLength(RUNE_ROWS);
    expect(above.body.rows.every((row) => row.can_do)).toBe(true);
  });

  it('a profile without a Smithing row: uncheckable, never filtered', async () => {
    const res = await smithingCalc({ metal: 'rune', profile: 'nosmith', can_do: '1' }).expect(200);
    expect(res.body.rows).toHaveLength(RUNE_ROWS);
    for (const row of res.body.rows) {
      expect(row.can_do).toBe(true);
      expect(row.uncheckable_requirements).toEqual([
        { type: 'skill', label: 'Smithing 50', skill: 'Smithing', reason: 'unknown skill' }
      ]);
    }
  });

  it('answers 404 for an unknown profile before the catalogue is read', async () => {
    const res = await smithingCalc({ metal: 'rune', profile: 'Nobody Here' }).expect(404);
    expect(res.body.error).toEqual({ message: 'Profile not found', status: 404 });
    expect(weirdgloopMock.getItemMapping).not.toHaveBeenCalled();
  });

  it('answers 422 for malformed profile/can_do params', async () => {
    for (const bad of BAD_PROFILE_PARAMS) {
      const res = await smithingCalc({ metal: 'rune', ...bad }).expect(422);
      expect(res.body.error.status).toBe(422);
      expect(typeof res.body.error.message).toBe('string');
    }
  });
});
