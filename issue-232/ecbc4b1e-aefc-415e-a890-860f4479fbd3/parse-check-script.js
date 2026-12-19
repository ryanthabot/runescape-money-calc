// One-off review check: run PR #237's hiscores.parseCsv against the CSV body
// captured live from the documented endpoint for player "Zezima" on 2026-12-19,
// and compare the labels it assigns against the official hiscores table for the
// same player (the ground-truth order from m=hiscore/personal?user1=Zezima).
const path = require('path');
const hiscores = require(path.resolve(
  'C:/Users/ourde/.codeden/wt/runescape-calc/ecbc4b1e/backend/src/services/hiscores.js'
));

const csv = [
  '6861,3232,5709998811',
  '365,120,200000000',
  '711,99,200000000',
  '388,120,200000000',
  '319,99,200000000',
  '538,120,200000000',
  '177,99,200000000',
  '471,120,200000000',
  '2,99,200000000',
  '164,110,200000000',
  '66,110,200000000',
  '333,99,200000000',
  '194,110,200000000',
  '173,110,200000000',
  '201,110,200000000',
  '320,110,200000000',
  '272,120,200000000',
  '103,99,200000000',
  '3,120,200000000',
  '336,120,200000000',
  '292,120,200000000',
  '150,110,200000000',
  '166,110,200000000',
  '156,120,200000000',
  '142,99,200000000',
  '492,120,200000000',
  '147,99,200000000',
  '135,120,200000000',
  '7638,120,200000000',
  '47236,120,109998811',
  '-1,27',
  '-1,96',
  '155,26445855',
  '-1,0',
  '-1,277',
  '2021,4504',
  '1735,4463',
  '1565,4364',
  '2694,4415',
  '858,1944',
  '311,552',
  '15492,1258',
  '-1,0',
  '2745,631',
  '9916,605',
  '28552,563812',
  '-1,0',
  '-1,0',
  '-1,0',
  '-1,0',
  '-1,0',
  '504,169',
  '-1,0',
  '-1,0',
  '5353,32380',
  '3271,997',
  '19328,49',
  '14568,607',
  '16961,355',
  '18509,123',
  '-1,0',
  '-1,0'
].join('\n');

// Ground truth: the skill names in CSV row order, from the official hiscores
// table for the same player (verified 2026-12-19).
const actual = [
  'Overall', 'Attack', 'Defence', 'Strength', 'Constitution', 'Ranged',
  'Prayer', 'Magic', 'Cooking', 'Woodcutting', 'Fletching', 'Fishing',
  'Firemaking', 'Crafting', 'Smithing', 'Mining', 'Herblore', 'Agility',
  'Thieving', 'Slayer', 'Farming', 'Runecrafting', 'Hunter', 'Construction',
  'Summoning', 'Dungeoneering', 'Divination', 'Invention', 'Archaeology',
  'Necromancy'
];

const parsed = hiscores.parseCsv(csv);
console.log(`parsed skill rows: ${parsed.skills.length} (actual endpoint rows: ${actual.length})`);
console.log(`totalLevel=${parsed.totalLevel} totalXp=${parsed.totalXp}`);
console.log('\nrow | stored label        | actual skill      | verdict');
console.log('----+---------------------+-------------------+---------');
let mismatches = 0;
parsed.skills.forEach((s, i) => {
  const ok = s.skill === actual[i];
  if (!ok) mismatches++;
  console.log(
    `${String(i).padStart(3)} | ${String(s.skill).padEnd(19)} | ${actual[i].padEnd(17)} | ${ok ? 'ok' : 'MISLABELED'}`
  );
});
console.log(`\n${mismatches} of ${parsed.skills.length} rows mislabeled`);
