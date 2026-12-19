// Verifies src/data/item-nicknames.json against the live RS3 item catalogue
// (the same merged catalogue the app uses, through the backend client):
// every nickname must be unique and its item_name must exist in the catalogue
// (compared case-insensitively, because item names are). Exits 1 listing every
// problem so CI/dev can gate on it.

const path = require('path');
const { getItemMapping } = require('../src/services/weirdgloop');

const nicknamesPath = path.join(__dirname, '..', 'src', 'data', 'item-nicknames.json');

async function main() {
  const nicknames = require(nicknamesPath);
  const items = await getItemMapping();
  const catalogueNames = new Set(
    items.filter((item) => item && item.name).map((item) => item.name.toLowerCase())
  );

  const problems = [];
  const seenNicknames = new Set();

  nicknames.forEach((entry, index) => {
    const label = `entry ${index} ${entry && entry.nickname} -> ${entry && entry.item_name}`;
    if (!entry || typeof entry.nickname !== 'string' || entry.nickname.trim() === '') {
      problems.push(`${label}: nickname is missing`);
      return;
    }
    const nickname = entry.nickname.trim().toLowerCase();
    if (seenNicknames.has(nickname)) {
      problems.push(`${label}: duplicate nickname "${entry.nickname}"`);
    }
    seenNicknames.add(nickname);

    if (typeof entry.item_name !== 'string' || entry.item_name.trim() === '') {
      problems.push(`${label}: item_name is missing`);
      return;
    }
    if (!catalogueNames.has(entry.item_name.toLowerCase())) {
      problems.push(`${label}: item name missing from the live item catalogue`);
    }
  });

  if (problems.length > 0) {
    console.error(`verify:nicknames FAILED - ${problems.length} problem(s) across ${nicknames.length} nicknames:`);
    for (const problem of problems) {
      console.error(`  - ${problem}`);
    }
    process.exit(1);
  }

  console.log(`verify:nicknames OK - ${nicknames.length} nicknames all resolve in the live item catalogue.`);
}

main().catch((err) => {
  console.error('verify:nicknames FAILED - could not load the live item catalogue:', err.message);
  process.exit(1);
});
