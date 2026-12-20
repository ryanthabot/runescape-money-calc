// Jagex's documented Player Data API (Adventurer's Log module), the quest
// half of the player profile (Vision Goal 8, part 2): quest statuses, per-
// quest details and the top-level quest points, imported by name on the
// explicit POST /api/profile. Skills stay part 1's hiscores client
// (services/hiscores.js); this client requests quest data only.
//
// House conventions: every HTTP GET goes through upstreamPolite's politeGet
// (the shared politeness budget, the identifying User-Agent, the 429 and
// Retry-After back-off, the request timeout). Responses are cached in
// memory for ten minutes — the Adventurer's Log itself syncs on logout and
// caches responses up to ten minutes, so asking sooner cannot produce
// fresher data. Failures classify like every upstream client: an upstream
// 404 becomes 404, a malformed-but-200 body becomes 502, timeouts surface
// as ECONNABORTED (the shared handler answers 504).
//
// Privacy: only the character name ever leaves the machine, and only on an
// explicit import POST — no GET route reaches this module.
const { politeGet: sharedPoliteGet } = require('./upstreamPolite');

const BASE_URL = 'https://secure.runescape.com/m=adventurers-log';
const PATH = '/api/v1/playerData';

// Jagex's documented quest status values (the quests map's `status` field).
const QUEST_STATUSES = ['NOT_STARTED', 'STARTED', 'COMPLETED'];

// The quests map's `difficulty` is 0 (Novice) to 4 (Grandmaster); the parent
// nodes of grouped quests carry 250 instead of a band.
const PARENT_DIFFICULTY = 250;

// The Adventurer's Log caches responses for up to ten minutes (it syncs on
// logout), so a shorter client cache only adds requests.
const CACHE_TTL_MS = 10 * 60 * 1000;
const cache = new Map();

const politeGet = sharedPoliteGet;

// The freshness note every quest answer carries: the sync and cache
// behaviour of the upstream source, stated on the answer's face.
const FRESHNESS_NOTE =
  "Quest data comes from Jagex's Adventurer's Log, which syncs on logout and caches responses for up to ten minutes.";

function questUrl(name) {
  return `${BASE_URL}${PATH}/${encodeURIComponent(name)}?includeQuests=true`;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function finiteInteger(value) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : null;
}

function textOrNull(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function flagOrNull(value) {
  return typeof value === 'boolean' ? (value ? 1 : 0) : null;
}

function malformedError() {
  const err = new Error('Upstream player data was malformed');
  err.status = 502;
  return err;
}

// Validate one quests-map entry against the documented shape. Anything
// outside it (a non-object entry, an unknown status string) is malformed:
// the import rejects and writes nothing rather than storing a guess.
function parseQuestEntry(questId, entry) {
  if (!isPlainObject(entry)) {
    throw malformedError();
  }
  if (!QUEST_STATUSES.includes(entry.status)) {
    throw malformedError();
  }
  return {
    questId: String(questId),
    title: textOrNull(entry.title),
    difficulty: finiteInteger(entry.difficulty),
    members: flagOrNull(entry.members),
    qp: finiteInteger(entry.qp),
    eligible: flagOrNull(entry.eligible),
    status: entry.status
  };
}

// Pure: a 200 body -> { qp, qpMax, quests }. Quest points come from the
// API's top-level qp and qp_max — never summed from completed quests,
// because Jagex documents in-game special cases that break summing.
// Throws (status 502) when the body is not the documented shape; a missing
// or non-numeric top-level qp stores as null, never zero.
function parsePlayerData(body) {
  if (!isPlainObject(body) || !isPlainObject(body.quests)) {
    throw malformedError();
  }
  const quests = Object.entries(body.quests).map(([questId, entry]) =>
    parseQuestEntry(questId, entry)
  );
  quests.sort((a, b) => (a.questId < b.questId ? -1 : a.questId > b.questId ? 1 : 0));
  return {
    qp: finiteInteger(body.qp),
    qpMax: finiteInteger(body.qp_max),
    quests
  };
}

async function fetchQuests(name, options = {}) {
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

  let response;
  try {
    response = await politeGet(questUrl(trimmed));
  } catch (err) {
    if (err && err.response && err.response.status === 404) {
      const notFound = new Error('Character not found');
      notFound.status = 404;
      throw notFound;
    }
    throw err;
  }

  const parsed = parsePlayerData(response.data);
  const data = {
    name: trimmed,
    qp: parsed.qp,
    qpMax: parsed.qpMax,
    fetchedAt: new Date().toISOString(),
    quests: parsed.quests
  };
  cache.set(key, { cachedAt: Date.now(), data });
  return data;
}

function clearCache() {
  cache.clear();
}

module.exports = {
  FRESHNESS_NOTE,
  PARENT_DIFFICULTY,
  QUEST_STATUSES,
  BASE_URL,
  PATH,
  CACHE_TTL_MS,
  clearCache,
  fetchQuests,
  parsePlayerData,
  questUrl
};
