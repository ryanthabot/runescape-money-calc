// Resolves item nicknames for search: the community list ships as a repository
// data file (item-nicknames.json), the player's own live in the item_nicknames
// table. Read-only: it never starts upstream work, and the caller passes the
// catalogue it already fetched.

const communityNicknames = require('../data/item-nicknames.json');
const { getAll } = require('../models/database');

function normalizeNickname(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function communityNicknameEntries() {
  return communityNicknames.map((entry) => ({
    nickname: entry.nickname,
    itemName: entry.item_name
  }));
}

function playerNicknameEntries() {
  return getAll('SELECT nickname, api_item_id FROM item_nicknames ORDER BY id').map((row) => ({
    nickname: row.nickname,
    apiItemId: row.api_item_id
  }));
}

// Community entries first, then the player's own, so a player nickname wins
// when it repeats a shipped one.
function allNicknameEntries() {
  return [...communityNicknameEntries(), ...playerNicknameEntries()];
}

// Lower-case nickname -> catalogue item. Entries whose item is not in the
// catalogue are skipped, never guessed.
function resolveNicknameItems(mapping, entries = allNicknameEntries()) {
  const byId = new Map();
  const byName = new Map();
  for (const item of mapping) {
    if (!item || item.id == null) continue;
    byId.set(Number(item.id), item);
    if (item.name) byName.set(item.name.toLowerCase(), item);
  }

  const resolved = new Map();
  for (const entry of entries) {
    const item = entry.apiItemId != null
      ? byId.get(Number(entry.apiItemId))
      : byName.get(String(entry.itemName).toLowerCase());
    if (item) resolved.set(normalizeNickname(entry.nickname), item);
  }
  return resolved;
}

// Search order: an exact nickname first, then name matches, then nicknames the
// query is a prefix of. Each item appears once; matchedBy is 'nickname' only
// when a nickname is what put it there.
function orderItemsForSearch(mapping, query, { limit, entries } = {}) {
  const needle = normalizeNickname(query);
  if (!needle) return [];

  const nicknameItems = resolveNicknameItems(mapping, entries || allNicknameEntries());
  const ordered = [];
  const seen = new Set();

  const push = (item, matchedBy) => {
    if (!item || seen.has(item.id)) return;
    seen.add(item.id);
    ordered.push({ item, matchedBy: matchedBy || null });
  };

  const exact = nicknameItems.get(needle);
  if (exact) push(exact, 'nickname');

  for (const item of mapping) {
    if (item && item.name && item.name.toLowerCase().includes(needle)) push(item, null);
  }

  for (const [nickname, item] of nicknameItems) {
    if (nickname !== needle && nickname.startsWith(needle)) push(item, 'nickname');
  }

  return limit ? ordered.slice(0, limit) : ordered;
}

module.exports = {
  normalizeNickname,
  communityNicknameEntries,
  playerNicknameEntries,
  allNicknameEntries,
  resolveNicknameItems,
  orderItemsForSearch
};
