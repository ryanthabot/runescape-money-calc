// Verifies src/data/item-nicknames.json against the live RS3 item catalogue
// (the same merged catalogue the app uses, through the backend client):
// every referenced item id must exist, its catalogue name must match the
// entry name exactly (case-insensitive), every nickname must be canonical
// (normalizeNickname-shaped: lowercase, trimmed, single spaces) and unique
// across the whole file (a nickname shared by two items would be ambiguous
// in search), and every entry carries a runescape.wiki page address for
// attribution. Exits 1 listing every problem so CI/dev can gate on it —
// the check that stops a wiki rename from silently stranding one.

const path = require('path');
const { getItemMapping } = require('../src/services/weirdgloop');
const { normalizeNickname } = require('../src/services/itemNicknames');
const { isWikiPageUrl } = require('../../shared/wikiUrl');

const nicknamesPath = path.join(__dirname, '..', 'src', 'data', 'item-nicknames.json');

// Offline-testable core: entries vs a catalogue array -> list of problems.
function collectProblems(entries, catalogue) {
  if (!Array.isArray(entries)) {
    return ['the file must contain a JSON array of entries'];
  }

  const byId = new Map(
    (Array.isArray(catalogue) ? catalogue : [])
      .filter((item) => item && item.id != null)
      .map((item) => [Number(item.id), item])
  );
  const seenNicknames = new Map(); // canonical nickname -> entry that claimed it first
  const problems = [];

  entries.forEach((entry, index) => {
    const label = `entry[${index}] id ${entry && entry.id} (${entry && entry.name})`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      problems.push(`${label}: entry is not an object`);
      return;
    }
    if (!Number.isInteger(entry.id)) {
      problems.push(`${label}: id is not an integer`);
      return; // without a usable id the other checks would mislabel the entry
    }

    const item = byId.get(Number(entry.id));
    if (!item) {
      problems.push(`${label}: item id missing from the live item catalogue`);
    } else if (!item.name || item.name.toLowerCase() !== String(entry.name || '').toLowerCase()) {
      problems.push(`${label}: catalogue name is "${item.name}", file says "${entry.name}"`);
    }

    if (!Array.isArray(entry.nicknames) || entry.nicknames.length === 0) {
      problems.push(`${label}: has no nicknames`);
    }

    if (!isWikiPageUrl(entry.wiki_url)) {
      problems.push(`${label}: wiki_url is missing or not a runescape.wiki page address`);
    }

    for (const nickname of Array.isArray(entry.nicknames) ? entry.nicknames : []) {
      const normalized = normalizeNickname(nickname);
      if (normalized === '') {
        problems.push(`${label}: nickname ${JSON.stringify(nickname)} is empty`);
        continue;
      }
      if (nickname !== normalized) {
        problems.push(`${label}: nickname "${nickname}" is not canonical (should be "${normalized}")`);
      }
      if (seenNicknames.has(normalized)) {
        problems.push(
          `${label}: nickname "${nickname}" is already claimed by ${seenNicknames.get(normalized)} — ambiguous in search`
        );
      } else {
        seenNicknames.set(normalized, label);
      }
    }
  });

  return problems;
}

async function main() {
  const entries = require(nicknamesPath);
  const items = await getItemMapping();

  const problems = collectProblems(entries, items);
  if (problems.length > 0) {
    console.error(`verify:nicknames FAILED - ${problems.length} problem(s) across ${entries.length} items:`);
    for (const problem of problems) {
      console.error(`  - ${problem}`);
    }
    process.exit(1);
  }

  const nicknameCount = entries.reduce((sum, entry) => sum + (entry.nicknames || []).length, 0);
  console.log(`verify:nicknames OK - ${entries.length} items, ${nicknameCount} nicknames all valid in the live item catalogue.`);
}

module.exports = { collectProblems };

if (require.main === module) {
  main().catch((err) => {
    console.error('verify:nicknames FAILED - could not load the live item catalogue:', err.message);
    process.exit(1);
  });
}
