// Item nicknames (Vision Goal 5): the community's short names ship as a
// repository data file beside the seed methods; the player's own live in the
// item_nicknames table. Both feed search: an exact nickname match ranks
// first, a nickname the query starts-after ranks next, and the catalogue
// name match stays last.

const fs = require('fs');
const path = require('path');

const COMMUNITY_FILE = path.join(__dirname, '..', 'data', 'item-nicknames.json');

// Canonical nickname shape: lowercase, trimmed, single internal spaces.
// The shipped community file must already be in this shape (verify:nicknames
// checks it); player nicknames are stored as typed and matched through here.
function normalizeNickname(value) {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

// The community file is repository data: read once per process, no network.
let communityCache = null;
function loadCommunityNicknames() {
  if (!communityCache) {
    communityCache = JSON.parse(fs.readFileSync(COMMUNITY_FILE, 'utf8'));
  }
  return communityCache;
}

// Pure resolution: which catalogue items does the query match by nickname?
// - exact: the whole query equals a nickname ("sgs" -> Saradomin godsword);
// - prefix: a nickname starts with the query ("fso" -> fsoa's item).
// Both lists hold catalogue items in ascending item-id order with no
// duplicates, so callers rank exact before prefix and stay deterministic.
function resolveNicknameMatches(searchTerm, mapping, communityEntries, playerRows) {
  const needle = normalizeNickname(searchTerm);
  const byId = new Map(
    (Array.isArray(mapping) ? mapping : [])
      .filter((item) => item && item.id != null)
      .map((item) => [Number(item.id), item])
  );

  const exactIds = new Set();
  const prefixIds = new Set();
  const addMatch = (set, itemId) => {
    const item = byId.get(Number(itemId));
    if (item) set.add(Number(item.id));
  };

  const consider = (itemId, nickname) => {
    const normalized = normalizeNickname(nickname);
    if (normalized === '') return;
    if (normalized === needle) addMatch(exactIds, itemId);
    else if (needle !== '' && normalized.startsWith(needle)) addMatch(prefixIds, itemId);
  };

  for (const entry of Array.isArray(communityEntries) ? communityEntries : []) {
    for (const nickname of Array.isArray(entry && entry.nicknames) ? entry.nicknames : []) {
      consider(entry.id, nickname);
    }
  }
  for (const row of Array.isArray(playerRows) ? playerRows : []) {
    consider(row && row.api_item_id, row && row.nickname);
  }

  return {
    exact: [...exactIds].sort((a, b) => a - b).map((id) => byId.get(id)).filter(Boolean),
    prefix: [...prefixIds].sort((a, b) => a - b).map((id) => byId.get(id)).filter(Boolean)
  };
}

module.exports = { normalizeNickname, loadCommunityNicknames, resolveNicknameMatches, COMMUNITY_FILE };
