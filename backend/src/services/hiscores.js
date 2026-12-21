const { politeGet: sharedPoliteGet } = require('./upstreamPolite');

const BASE_URL = 'https://services.runescape.com/m=hiscore';
const PATH = '/index_lite.ws';

// The lite-ws protocol order: index_lite.ws lists one CSV row per slot, and
// slot i is the skill named here (the website display order labels 26 of the
// 29 skills with the wrong feed row). The full slot mapping, so a slot never
// has to be counted by hand:
//   0 Overall        1 Attack         2 Defence        3 Strength
//   4 Constitution   5 Ranged         6 Prayer         7 Magic
//   8 Cooking        9 Woodcutting   10 Fletching     11 Fishing
//  12 Firemaking    13 Crafting      14 Smithing      15 Mining
//  16 Herblore      17 Agility       18 Thieving      19 Slayer
//  20 Farming       21 Runecrafting  22 Hunter        23 Construction
//  24 Summoning     25 Dungeoneering 26 Divination    27 Invention
//  28 Archaeology   29 Necromancy
// Rows after these 30 are activity rows (rank,score) and never get a skill
// name. Slot 4 is RS3's official skill name — Constitution, the skill
// renamed from Hitpoints in 2011 — because the label is what the methods'
// profile filtering (issue #293) matches requirement labels against.
const SKILLS = [
  'Overall', 'Attack', 'Defence', 'Strength', 'Constitution', 'Ranged', 'Prayer',
  'Magic', 'Cooking', 'Woodcutting', 'Fletching', 'Fishing', 'Firemaking',
  'Crafting', 'Smithing', 'Mining', 'Herblore', 'Agility', 'Thieving', 'Slayer',
  'Farming', 'Runecrafting', 'Hunter', 'Construction', 'Summoning',
  'Dungeoneering', 'Divination', 'Invention', 'Archaeology', 'Necromancy'
];

// The website display order the client labelled with before the protocol-
// order fix (#472): lite-ws slot i's values were stored under this name at
// this position. A historical record only — never used to parse a response.
// Profiles imported under it carry these labels in this slot order, and the
// profile router (routes/profile.js) relabels them from the stored slot
// order on read. The two lists share most labels, so a bare in-order match
// proves nothing: the router relabels only on positive evidence, a pair the
// orders disagree on (Strength/Defence, Construction/Hunter) stored the
// legacy way round.
const LEGACY_DISPLAY_SKILLS = [
  'Overall', 'Attack', 'Strength', 'Defence', 'Ranged', 'Prayer', 'Magic',
  'Runecrafting', 'Hitpoints', 'Crafting', 'Mining', 'Smithing', 'Fishing',
  'Cooking', 'Firemaking', 'Woodcutting', 'Agility', 'Herblore', 'Thieving',
  'Fletching', 'Slayer', 'Farming', 'Construction', 'Hunter', 'Summoning',
  'Dungeoneering', 'Divination', 'Invention', 'Archaeology', 'Necromancy'
];

const CACHE_TTL_MS = 5 * 60 * 1000;
// The response cache's entry bound, so a long session importing many names
// cannot grow it forever: the TTL-only-on-refetch behaviour let expired
// entries pile up even though no name can hit them again. The oldest
// inserted entries go first (a Map iterates in insertion order).
const CACHE_MAX_ENTRIES = 100;
const cache = new Map();
const politeGet = sharedPoliteGet;

// The cache's housekeeping, run on every write: drop entries past the TTL
// (a read already skips them, but the memory should go too), then cap the
// size at CACHE_MAX_ENTRIES. Exported so the suite can pass its own `now`
// instead of waiting out the TTL.
function evictCache(now = Date.now()) {
  for (const [key, entry] of cache) {
    if (now - entry.cachedAt >= CACHE_TTL_MS) {
      cache.delete(key);
    }
  }
  while (cache.size > CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
}

function cacheSize() {
  return cache.size;
}

function parseCsv(text) {
  const lines = String(text || '').trim().split(/\r?\n/).filter((l) => l.trim() !== '');
  const skills = [];
  let totalLevel = null;
  let totalXp = null;
  lines.forEach((line, index) => {
    if (index >= SKILLS.length) return;
    const parts = line.split(',').map((s) => s.trim());
    if (parts.length < 3) return;
    const rank = parseInt(parts[0], 10);
    const level = parseInt(parts[1], 10);
    const xp = parseInt(parts[2], 10);
    const skillName = SKILLS[index];
    if (index === 0) {
      totalLevel = Number.isFinite(level) ? level : null;
      totalXp = Number.isFinite(xp) ? xp : null;
    }
    skills.push({
      skill: skillName,
      rank: Number.isFinite(rank) ? rank : null,
      level: Number.isFinite(level) ? level : null,
      xp: Number.isFinite(xp) ? xp : null
    });
  });
  return { skills, totalLevel, totalXp };
}

async function fetchProfile(name, options = {}) {
  const trimmed = String(name || '').trim();
  if (!trimmed) {
    const err = new Error('name is required');
    err.status = 422;
    throw err;
  }
  const key = trimmed.toLowerCase();
  const force = !!(options && options.force);
  const cached = cache.get(key);
  if (!force && cached && Date.now() - cached.cachedAt < CACHE_TTL_MS) {
    return cached.data;
  }

  const url = `${BASE_URL}${PATH}?player=${encodeURIComponent(trimmed)}`;
  let response;
  try {
    response = await politeGet(url);
  } catch (err) {
    if (err && err.response && err.response.status === 404) {
      const notFound = new Error('Character not found');
      notFound.status = 404;
      throw notFound;
    }
    throw err;
  }

  const parsed = parseCsv(response.data);
  const data = {
    name: trimmed,
    fetchedAt: new Date().toISOString(),
    totalLevel: parsed.totalLevel,
    totalXp: parsed.totalXp,
    skills: parsed.skills
  };
  cache.set(key, { cachedAt: Date.now(), data });
  evictCache();
  return data;
}

function clearCache() {
  cache.clear();
}

module.exports = {
  fetchProfile,
  parseCsv,
  SKILLS,
  LEGACY_DISPLAY_SKILLS,
  CACHE_TTL_MS,
  CACHE_MAX_ENTRIES,
  evictCache,
  cacheSize,
  clearCache,
  BASE_URL,
  PATH
};