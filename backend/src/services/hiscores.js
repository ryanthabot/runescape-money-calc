const axios = require('axios').default;
const upstreamLimiter = require('./upstreamLimiter');

// Jagex's documented hiscores endpoint for RuneScape 3. Returns a CSV body
// with one row per skill (Overall first), each row "rank,level,xp".
const BASE_URL = 'https://services.runescape.com/m=hiscore';
const PATH = '/index_lite.ws';

// Same etiquette as the other clients: descriptive User-Agent with a contact.
const USER_AGENT = `RS3-MoneyCalc/2.0 (${process.env.RS_CALC_CONTACT || 'local-desktop-app'})`;

const REQUEST_TIMEOUT = 15000;
const MAX_RETRIES = 4;
const BACKOFF_BASE_MS = 2000;
const BACKOFF_MAX_MS = 60000;
const CACHE_TTL_MS = 5 * 60 * 1000;

// RS3 skill order as returned by index_lite.ws (Overall first).
const SKILLS = [
  'Overall', 'Attack', 'Strength', 'Defence', 'Ranged', 'Prayer', 'Magic',
  'Runecrafting', 'Hitpoints', 'Crafting', 'Mining', 'Smithing', 'Fishing',
  'Cooking', 'Firemaking', 'Woodcutting', 'Agility', 'Herblore', 'Thieving',
  'Fletching', 'Slayer', 'Farming', 'Construction', 'Hunter', 'Summoning',
  'Dungeoneering', 'Divination', 'Invention', 'Archaeology', 'Necromancy'
];

// In-memory response cache keyed by the lower-cased name.
const cache = new Map();

function axiosOptions() {
  return {
    headers: { 'User-Agent': USER_AGENT },
    timeout: REQUEST_TIMEOUT
  };
}

async function politeGet(url) {
  for (let attempt = 0; ; attempt++) {
    await upstreamLimiter.reserve();
    try {
      return await axios.get(url, axiosOptions());
    } catch (err) {
      const response = err.response;
      if (!response || response.status !== 429 || attempt >= MAX_RETRIES) throw err;
      const retryAfter = Number(response.headers && response.headers['retry-after']);
      const backoff = Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter * 1000
        : BACKOFF_BASE_MS * 2 ** attempt;
      upstreamLimiter.slowDown(Math.min(backoff, BACKOFF_MAX_MS));
    }
  }
}

function parseCsv(text) {
  const lines = String(text || '').trim().split(/\r?\n/).filter((l) => l.trim() !== '');
  const skills = [];
  let totalLevel = null;
  let totalXp = null;
  lines.forEach((line, index) => {
    const parts = line.split(',').map((s) => s.trim());
    if (parts.length < 3) return;
    const rank = parseInt(parts[0], 10);
    const level = parseInt(parts[1], 10);
    const xp = parseInt(parts[2], 10);
    const skillName = SKILLS[index] || `Skill ${index}`;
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
  return data;
}

function clearCache() {
  cache.clear();
}

module.exports = {
  fetchProfile,
  parseCsv,
  SKILLS,
  clearCache,
  BASE_URL
};