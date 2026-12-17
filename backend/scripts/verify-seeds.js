// Verifies src/data/seed-methods.json against the live WeirdGloop RS3 item
// dump: every referenced item id must exist, its dump name must match the
// seed name exactly (case-insensitive), and its price must be > 0.
// Exits 1 listing every problem so CI/dev can gate on it.

const path = require('path');
const axios = require('axios').default;

const RS3_DUMP_URL = 'https://chisel.weirdgloop.org/gazproj/gazbot/rs_dump.json';
const USER_AGENT = `RS3-MoneyCalc/2.0 (${process.env.RS_CALC_CONTACT || 'local-desktop-app'})`;

const seedsPath = path.join(__dirname, '..', 'src', 'data', 'seed-methods.json');

async function main() {
  const seeds = require(seedsPath);
  const response = await axios.get(RS3_DUMP_URL, {
    headers: { 'User-Agent': USER_AGENT },
    timeout: 30000
  });
  const byId = new Map(
    Object.values(response.data)
      .filter((item) => item && item.id != null)
      .map((item) => [Number(item.id), item])
  );

  const problems = [];
  const seenItemIds = new Set();

  for (const method of seeds) {
    for (const [listName, list] of [['inputs', method.inputs || []], ['outputs', method.outputs || []]]) {
      list.forEach((entry, index) => {
        const label = `${method.slug} ${listName}[${index}] id ${entry.id} (${entry.name})`;
        if (!Number.isInteger(entry.id)) {
          problems.push(`${label}: id is not an integer`);
          return;
        }
        seenItemIds.add(entry.id);
        const item = byId.get(entry.id);
        if (!item) {
          problems.push(`${label}: item id missing from live dump`);
          return;
        }
        if (!item.name || item.name.toLowerCase() !== String(entry.name).toLowerCase()) {
          problems.push(`${label}: dump name is "${item.name}", seed says "${entry.name}"`);
        }
        if (!(item.price > 0)) {
          problems.push(`${label}: dump price is ${item.price} (must be > 0)`);
        }
      });
    }
  }

  if (problems.length > 0) {
    console.error(`verify:seeds FAILED - ${problems.length} problem(s) across ${seeds.length} methods:`);
    for (const problem of problems) {
      console.error(`  - ${problem}`);
    }
    process.exit(1);
  }

  console.log(`verify:seeds OK - ${seeds.length} methods, ${seenItemIds.size} unique item ids all valid in the live dump.`);
}

main().catch((err) => {
  console.error('verify:seeds FAILED - could not load the live dump:', err.message);
  process.exit(1);
});
