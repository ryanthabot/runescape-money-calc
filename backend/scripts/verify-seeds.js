// Verifies src/data/seed-methods.json against the live RS3 item catalogue
// (the same merged catalogue the app uses, through the backend client):
// every referenced item id must exist, its catalogue name must match the
// seed name exactly (case-insensitive), and its price must be > 0.
// Exits 1 listing every problem so CI/dev can gate on it.

const path = require('path');
const { getItemMapping } = require('../src/services/weirdgloop');

const seedsPath = path.join(__dirname, '..', 'src', 'data', 'seed-methods.json');

async function main() {
  const seeds = require(seedsPath);
  const items = await getItemMapping();
  const byId = new Map(
    items.filter((item) => item && item.id != null).map((item) => [Number(item.id), item])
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
          problems.push(`${label}: item id missing from the live item catalogue`);
          return;
        }
        if (!item.name || item.name.toLowerCase() !== String(entry.name).toLowerCase()) {
          problems.push(`${label}: catalogue name is "${item.name}", seed says "${entry.name}"`);
        }
        if (!(item.price > 0)) {
          problems.push(`${label}: catalogue price is ${item.price} (must be > 0)`);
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

  console.log(`verify:seeds OK - ${seeds.length} methods, ${seenItemIds.size} unique item ids all valid in the live item catalogue.`);
}

main().catch((err) => {
  console.error('verify:seeds FAILED - could not load the live item catalogue:', err.message);
  process.exit(1);
});
