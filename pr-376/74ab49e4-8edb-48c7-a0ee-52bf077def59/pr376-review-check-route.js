// Reviewer scratch verification for PR #376 (untracked, not part of the PR).
// Seeds a throwaway DB with live-shaped disassembly rows and calls the new route.
process.env.RS_CALC_DATA_DIR = 'C:/Users/ourde/AppData/Local/Temp/opencode/rs376-review-data';

const BACKEND = 'C:/Users/ourde/.codeden/wt/runescape-calc/74ab49e4/backend';

const weirdgloop = require(`${BACKEND}/src/services/weirdgloop`);
// Stub the catalogue: no network.
const CATALOGUE = [
  { id: 1217, name: 'Black dagger', price: 240, value: 240, members: false, limit: 100 },
  { id: 555, name: 'Air rune', price: 4, value: 4, members: false, limit: 12000 },
  { id: 4151, name: 'Augmented Armadyl godsword', price: 1000, value: 1000, members: true, limit: 2 }
];
weirdgloop.getItemMapping = async () => CATALOGUE;
weirdgloop.getCatalogueFetchedAt = () => Date.now() - 300000;

const { getDatabase } = require(`${BACKEND}/src/models/database`);
const db = getDatabase();

// Verbatim raw_json from the live bucket (2026-12-20) for Black dagger,
// plus part-1 fixture shapes for Air rune / Augmented Armadyl godsword.
db.prepare(`DELETE FROM disassembly_items`).run();
const insert = db.prepare(`INSERT INTO disassembly_items
  (name, level, category, normal_materials, special_materials, augmented,
   required_quantity, normal_material_quantity, item_id, raw_json, profile_key)
  VALUES (@name, @level, @category, @normal_materials, @special_materials, @augmented,
   @required_quantity, @normal_material_quantity, @item_id, @raw_json, @profile_key)`);

insert.run({
  name: 'Black dagger', level: 25, category: 'dagger',
  normal_materials: JSON.stringify(['Base parts', 'Blade parts', 'Spiked parts', 'Precise components', 'Light components']),
  special_materials: JSON.stringify(['Knightly components']),
  augmented: 0, required_quantity: 1, normal_material_quantity: 8, item_id: 1217,
  raw_json: JSON.stringify({
    totalweight: 100, mat_quantity: 8,
    special: { 'Knightly components': { chance: 100, quantity: 1 } },
    xp: '7.5', base_cost_method: 'gemw',
    junk: [72.5, 71.775, 70.325, 68.875, 67.425, 65.975, 63.8, 62.35, 60.175, 58],
    materials: { 'Precise components': 3, 'Spiked parts': 30, 'Light components': 2, 'Base parts': 35, 'Blade parts': 30 },
    category: 'dagger', mastermod: 0.9894736842105263, level: 25, item_quantity: 1
  }),
  profile_key: 'black-dagger'
});

insert.run({
  name: 'Air rune', level: 1, category: 'runes',
  normal_materials: JSON.stringify(['Magic parts', 'Crafted parts', 'Powerful components']),
  special_materials: null,
  augmented: 0, required_quantity: 50, normal_material_quantity: 8, item_id: 555,
  raw_json: JSON.stringify({
    totalweight: 100, xp: '0.1',
    junk: [98.9, 97.911, 95.933, 93.955, 91.977, 89.999, 87.032, 85.054, 82.087, 79.12],
    materials: { 'Crafted parts': 13, 'Magic parts': 85, 'Powerful components': 2 },
    category: 'runes', mastermod: 0.9959183673469387, level: 1, item_quantity: 5
  }),
  profile_key: 'air-rune'
});

insert.run({
  name: 'Augmented Armadyl godsword', level: 75, category: '2h sword',
  normal_materials: JSON.stringify(['Base parts', 'Blade parts', 'Cover parts', 'Deflecting parts']),
  special_materials: null,
  augmented: 1, required_quantity: 1, normal_material_quantity: 8, item_id: 4151,
  raw_json: JSON.stringify({
    totalweight: 100, mat_quantity: 8, xp: '21.0',
    junk: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    materials: { 'Blade parts': 30, 'Base parts': 35, 'Cover parts': 5, 'Deflecting parts': 30 },
    category: '2h sword', level: 75, item_quantity: 1, version: 'agodsword'
  }),
  profile_key: 'agodsword'
});

const request = require(`${BACKEND}/node_modules/supertest`);
const app = require(`${BACKEND}/src/index`);

async function show(label, query) {
  const res = await request(app).get('/api/calculators/disassembly').query(query).expect(200);
  console.log(`\n=== ${label} ===`);
  console.log('component:', res.body.component, 'invention_level:', res.body.invention_level,
    'count:', res.body.count, 'prices_known:', res.body.prices_known);
  for (const r of res.body.results) {
    console.log(JSON.stringify({
      name: r.item.name, kind: r.kind, profile_level: r.profile.level, augmented: r.profile.augmented,
      junk: r.junk, quantity: r.quantity,
      expected: r.expected_materials_per_disassembly,
      cost_per_material: r.cost_per_material,
      materials_per_hour: r.materials_per_hour,
      prices_known: r.prices_known
    }));
  }
}

(async () => {
  await show('special material (Knightly components), price known', { component: 'Knightly components' });
  await show('normal material (Base parts), default level', { component: 'Base parts' });
  await show('normal material (Base parts), level 25', { component: 'Base parts', invention_level: '25' });
  await show('normal material (Magic parts), level 90', { component: 'Magic parts', invention_level: '90' });

  // Wiki reference numbers:
  const cost = require(`${BACKEND}/src/services/disassemblyCost`);
  console.log('\n=== wiki reference (Module:Disassembly material calculator) ===');
  console.log('Black dagger junk at own level 25 (wiki junk(25)):', cost.junkChance(25, false), '(bucket row states 72.5)');
  console.log('expected base parts, wiki junk 72.5:', cost.expectedMaterials({ junk: 72.5, chance: 35 / 100, quantity: 8 }));
  console.log('parseSpecialEntry on the live object shape:',
    cost.parseSpecialEntry({ 'Knightly components': { chance: 100, quantity: 1 } }, 'Knightly components'));
  console.log('parseSpecialEntry on the template string shape:',
    JSON.stringify(cost.parseSpecialEntry('Knightly[1]', 'Knightly components')));
  console.log('chanceForCategory fallback via raw materials (display-name keys):',
    cost.chanceForCategory('unlisted-category', 'crafted', { 'Crafted parts': 13, 'Magic parts': 85 }));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
